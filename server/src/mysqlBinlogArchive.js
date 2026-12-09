import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const logName = /^[a-zA-Z0-9_-]+\.\d+$/;
const clientOptions = { windowsHide: true, timeout: 10 * 60 * 1000 };

export function startMysqlBinlogArchive(targets) {
  const status = new Map();
  let running = false;

  async function archive(target) {
    const defaults = '--defaults-file=' + target.defaultsFile;
    const { stdout } = await execute(process.env.ITYW_MYSQL || 'mysql', [
      defaults, '--batch', '--skip-column-names',
      '--execute=SELECT @@GLOBAL.server_uuid; SHOW BINARY LOGS',
    ], { ...clientOptions, maxBuffer: 4 * 1024 * 1024 });
    const [uuid, ...rows] = stdout.trim().split(/\r?\n/);
    if (!/^[a-f0-9-]{36}$/i.test(uuid) || !rows.length) throw new Error('无法读取源库标识或 binlog 列表');
    const logs = rows.map(row => {
      const [name, bytes] = row.split('\t');
      const size = Number(bytes);
      if (!logName.test(name) || !Number.isSafeInteger(size) || size < 4) throw new Error('binlog 列表格式无效');
      return { name, size };
    });
    const directory = path.join(target.binlogArchiveDir, target.id, uuid);
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const archived = (await fs.readdir(directory)).filter(name => logName.test(name)).sort();
    const last = archived.at(-1);
    const firstNew = last ? logs.findIndex(log => log.name === last) + 1 : 0;
    if (last && !firstNew) {
      const [prefix, sequence] = last.split('.');
      const [nextPrefix, nextSequence] = logs[0].name.split('.');
      if (prefix !== nextPrefix || Number(nextSequence) !== Number(sequence) + 1) {
        throw new Error('归档与源库日志无法衔接，请检查是否已清理未归档的日志');
      }
    }
    let previous = last;
    for (const { name, size } of logs.slice(firstNew, -1)) {
      const temporary = await fs.mkdtemp(path.join(directory, '.download-'));
      try {
        await execute(process.env.ITYW_MYSQLBINLOG || 'mysqlbinlog', [
          defaults, '--read-from-remote-server', '--raw',
          '--result-file=' + temporary + path.sep, name,
        ], clientOptions);
        const file = path.join(temporary, name);
        if ((await fs.stat(file)).size !== size) throw new Error('归档文件大小与源库记录不符');
        await fs.chmod(file, 0o600);
        await fs.link(file, path.join(directory, name));
        previous = name;
        status.set(target.id, { lastArchived: previous, activeLog: logs.at(-1).name });
      } finally {
        await fs.rm(temporary, { recursive: true, force: true });
      }
    }
    status.set(target.id, { lastArchived: previous, activeLog: logs.at(-1).name, checkedAt: Date.now() });
  }

  async function check() {
    if (running) return;
    running = true;
    try {
      for (const target of targets().filter(item => item.binlogArchiveDir)) {
        try {
          await archive(target);
        } catch (error) {
          status.set(target.id, { ...status.get(target.id), checkedAt: Date.now(),
            error: error.cmd ? '读取或下载 binlog 失败，请检查客户端、连通性和账号权限' : error.message });
        }
      }
    } catch (error) {
      console.error('[mysql-binlog] 配置读取失败', error.code || error.name);
    } finally {
      running = false;
    }
  }

  setInterval(() => void check(), 60_000).unref();
  void check();
  return status;
}
