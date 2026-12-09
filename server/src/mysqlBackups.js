import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { startMysqlBinlogArchive } from './mysqlBinlogArchive.js';

const identifier = /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}$/;

export function mountMysqlBackups(app, { dataDir, authorize }) {
  const directory = path.join(dataDir, 'mysql-backups');
  const configFile = path.join(dataDir, 'mysql-backup-targets.json');
  const jobs = new Map();
  const active = new Set();

  function targets() {
    if (!fs.existsSync(configFile)) return [];
    const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    if (!Array.isArray(config)) throw new Error('MySQL 备份配置必须为数组');
    const ids = new Set();
    for (const target of config) {
      if (!target || !identifier.test(target.id || '') || ids.has(target.id) ||
          typeof target.defaultsFile !== 'string' || !path.isAbsolute(target.defaultsFile) ||
          (target.binlogArchiveDir != null && (typeof target.binlogArchiveDir !== 'string' ||
            !path.isAbsolute(target.binlogArchiveDir) || target.captureBinlogPosition !== true)) ||
          !Array.isArray(target.databases) || !target.databases.length ||
          target.databases.some(name => typeof name !== 'string' || !identifier.test(name))) {
        throw new Error('MySQL 备份目标配置无效');
      }
      ids.add(target.id);
    }
    return config;
  }

  const archives = startMysqlBinlogArchive(targets);

  function persist(job) {
    const file = path.join(directory, job.id + '.json');
    fs.writeFileSync(file + '.tmp', JSON.stringify(job), { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
  }

  function history() {
    if (!fs.existsSync(directory)) return [];
    return fs.readdirSync(directory).filter(name => /^[a-f0-9-]{36}\.json$/.test(name)).map(name => {
      const job = JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8'));
      return jobs.get(job.id) || (job.status === 'running'
        ? { ...job, status: 'failed', error: '服务重启，备份未完成' } : job);
    }).sort((a, b) => b.startedAt - a.startedAt);
  }

  async function run(job, target) {
    const file = path.join(directory, job.id + '.sql.gz');
    const tmp = file + '.tmp';
    let child;
    let stderr = '';
    try {
      child = spawn(process.env.ITYW_MYSQLDUMP || 'mysqldump', [
        '--defaults-file=' + target.defaultsFile,
        '--single-transaction', '--quick', '--no-tablespaces',
        '--routines', '--events', '--triggers', '--set-gtid-purged=OFF',
        ...(target.captureBinlogPosition === true ? ['--source-data=2'] : []),
        '--databases', ...target.databases,
      ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], signal: AbortSignal.timeout(2 * 60 * 60 * 1000) });
      child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4096); });
      let sourceBytes = 0;
      let header = '';
      child.stdout.on('data', chunk => {
        sourceBytes += chunk.length;
        if (target.captureBinlogPosition === true && header.length < 65536) {
          header += chunk.subarray(0, 65536 - header.length).toString('utf8');
        }
      });
      const exit = new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('close', code => resolve(code));
      });
      const [code] = await Promise.all([exit, pipeline(child.stdout, createGzip(), fs.createWriteStream(tmp, { flags: 'wx', mode: 0o600 }))]);
      if (code !== 0 || !sourceBytes) throw new Error(
        /Access denied/i.test(stderr) ? '数据库认证或权限不足' :
          /Can.t connect|Unknown MySQL server host|Lost connection/i.test(stderr) ? 'MySQL 连接失败或中断' :
          code !== 0 ? 'mysqldump 执行失败（退出码 ' + code + '），请核对客户端版本、配置文件和数据库权限' : '备份输出为空');
      if (target.captureBinlogPosition === true) {
        const coordinate = /^-- CHANGE (?:REPLICATION SOURCE TO SOURCE|MASTER TO MASTER)_LOG_FILE='([^'\r\n]+)', (?:SOURCE|MASTER)_LOG_POS=(\d+);\r?$/m.exec(header);
        const position = Number(coordinate?.[2]);
        if (!coordinate || !Number.isSafeInteger(position) || position < 4) {
          throw new Error('未找到有效的 binlog 起点，请检查实例是否启用了 binlog');
        }
        job.binlog = { file: coordinate[1], position };
      }
      const bytes = fs.statSync(tmp).size;
      fs.renameSync(tmp, file);
      Object.assign(job, { status: 'success', bytes, finishedAt: Date.now() });
      persist(job);
    } catch (error) {
      child?.kill();
      fs.rmSync(tmp, { force: true });
      Object.assign(job, { status: 'failed', bytes: undefined, binlog: undefined, finishedAt: Date.now(),
        error: error.code === 'ENOENT' ? '找不到 mysqldump 或备份路径' :
          error.name === 'AbortError' ? '备份超时' : error.code ? '备份文件写入失败：' + error.code : error.message });
      persist(job);
    } finally {
      jobs.delete(job.id);
      active.delete(target.id);
    }
  }

  app.get('/api/mysql-backups', authorize, (_req, res) => {
    res.json({ targets: targets().map(({ id, label, databases, binlogArchiveDir }) => ({
      id, label: label || id, databases,
      archive: binlogArchiveDir ? archives.get(id) || {} : undefined,
    })), jobs: history().slice(0, 100) });
  });

  app.post('/api/mysql-backups/targets', authorize, (req, res) => {
    const { label, host, port, username, password, databases } = req.body || {};
    const field = value => typeof value === 'string' && value.length > 0 &&
      value.length <= 1024 && !/[\x00-\x1f\x7f]/.test(value);
    if (![label, host, username, password].every(field) || !/^[a-zA-Z0-9.:-]+$/.test(host) ||
        !Number.isInteger(port) || port < 1 || port > 65535 || !Array.isArray(databases) ||
        !databases.length || databases.length > 100 ||
        databases.some(name => typeof name !== 'string' || !identifier.test(name))) {
      return res.status(400).json({ error: '请填写有效的实例名称、地址、端口、账号、密码和数据库名' });
    }
    const config = targets();
    const id = randomUUID();
    const defaultsFile = path.join(directory, id + '.cnf');
    const option = value => '"' + value.replace(/[\\"]/g, '\\$&') + '"';
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    fs.writeFileSync(defaultsFile, [
      '[client]', 'protocol=TCP', 'host=' + option(host), 'port=' + port,
      'user=' + option(username), 'password=' + option(password), '',
    ].join('\n'), { flag: 'wx', mode: 0o600 });
    const temp = path.join(directory, id + '.target.tmp');
    try {
      config.push({ id, label, defaultsFile, databases: [...new Set(databases)] });
      fs.writeFileSync(temp, JSON.stringify(config, null, 2), { flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, configFile);
    } catch (error) {
      fs.rmSync(temp, { force: true });
      fs.rmSync(defaultsFile, { force: true });
      throw error;
    }
    res.status(201).json({ id });
  });

  app.post('/api/mysql-backups', authorize, (req, res) => {
    const target = targets().find(item => item.id === req.body?.targetId);
    if (!target) return res.status(400).json({ error: '请选择已配置的 MySQL 备份目标' });
    if (active.has(target.id)) return res.status(409).json({ error: '该实例已有备份任务在运行' });
    const job = { id: randomUUID(), targetId: target.id, label: target.label || target.id, status: 'running',
      startedAt: Date.now(), operator: req.auth.user.username };
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    persist(job);
    active.add(target.id);
    jobs.set(job.id, job);
    void run(job, target).catch(error => console.error('[mysql-backup] 状态保存失败', error.code || error.name));
    res.status(202).json(job);
  });

  app.get('/api/mysql-backups/:id/download', authorize, (req, res) => {
    const job = history().find(item => item.id === req.params.id && item.status === 'success');
    if (!job) return res.status(404).json({ error: '未找到可下载的备份' });
    res.set('Cache-Control', 'no-store');
    res.download(path.join(directory, job.id + '.sql.gz'), job.targetId + '-' + job.id + '.sql.gz');
  });
}
