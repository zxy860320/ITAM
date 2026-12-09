import React from 'react';
import { api, usePoll } from '../api';
import { fmtTime } from '../components/common';
import EntityPage from './EntityPage';

type Target = { id: string; label: string; databases: string[]; archive?: { lastArchived?: string; activeLog?: string; error?: string } };
type Job = { id: string; targetId: string; label: string; status: 'running' | 'success' | 'failed'; startedAt: number; bytes?: number; error?: string; binlog?: { file: string; position: number } };
type Overview = { targets: Target[]; jobs: Job[] };
const labels = { running: '执行中', success: '备份成功', failed: '备份失败' };

function MysqlBackups() {
  const { data, err, reload } = usePoll<Overview>(api.mysqlBackups, 5000);
  const [targetId, setTargetId] = React.useState('');
  const [starting, setStarting] = React.useState(false);
  const [error, setError] = React.useState('');
  const [adding, setAdding] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const targets = data?.targets || [];
  const target = targets.find(item => item.id === targetId);
  const running = data?.jobs.some(job => job.status === 'running' && job.targetId === target?.id);

  async function addTarget(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    setSaving(true);
    setError('');
    try {
      const result = await api.createMysqlBackupTarget({
        label: String(values.get('label')).trim(), host: String(values.get('host')).trim(),
        port: Number(values.get('port')), username: values.get('username'), password: values.get('password'),
        databases: String(values.get('databases')).split(/[,，\s]+/).filter(Boolean),
      });
      setTargetId(result.id);
      setAdding(false);
      reload();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function start(event: React.FormEvent) {
    event.preventDefault();
    if (!target || starting || running) return;
    setStarting(true);
    setError('');
    try { await api.startMysqlBackup(target.id); reload(); }
    catch (failure) { setError((failure as Error).message); }
    finally { setStarting(false); }
  }

  return <section className="card workbench-queue">
    <h2>MySQL 备份</h2>
    {(err || error) && <p role="alert">{error || err}</p>}
    {!data && !err && <p>正在读取备份记录…</p>}
    {data && !targets.length && <p>新增一个 MySQL 实例后即可开始备份。</p>}
    <button type="button" className="btn" onClick={() => setAdding(!adding)} disabled={saving}>
      {adding ? '取消新增' : '新增备份实例'}
    </button>
    {adding && <form className="toolbar" onSubmit={addTarget}>
      <label>实例名称 <input name="label" required /></label>
      <label>主机地址 <input name="host" required /></label>
      <label>端口 <input name="port" type="number" min="1" max="65535" defaultValue="3306" required /></label>
      <label>备份账号 <input name="username" autoComplete="off" required /></label>
      <label>密码 <input name="password" type="password" autoComplete="new-password" required /></label>
      <label>数据库 <input name="databases" placeholder="多个库用逗号分隔" required /></label>
      <button className="btn primary" disabled={saving}>{saving ? '保存中…' : '保存实例'}</button>
    </form>}
    {!!targets.length && <form className="toolbar" onSubmit={start}>
      <label>备份实例 <select value={targetId} onChange={event => setTargetId(event.target.value)}>
        <option value="">选择实例</option>
        {targets.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select></label>
      {target && <span>{target.databases.join('、')}</span>}
      <button className="btn primary" disabled={!target || starting || running}>{running ? '备份中' : '立即备份'}</button>
    </form>}
    {target?.archive && <p role={target.archive.error ? 'alert' : undefined}>
      {target.archive.error || (target.archive.lastArchived
        ? '最近已归档 ' + target.archive.lastArchived
        : '等待首个已轮转的 binlog')}
      {target.archive.activeLog && ' · 源库当前日志 ' + target.archive.activeLog}
    </p>}
    {data && !data.jobs.length && <p>暂无备份记录。</p>}
    <ul>{data?.jobs.map(job => <li key={job.id}>
      <span>{job.label} · {fmtTime(job.startedAt)}</span>
      <span>{labels[job.status]}{job.bytes != null && ' · ' + Math.ceil(job.bytes / 1024) + ' KB'}
        {job.error && ' · ' + job.error}
        {job.status === 'success' && job.binlog && ` · binlog 起点 ${job.binlog.file} @ ${job.binlog.position}`}
        {job.status === 'success' && <> · <a href={'/api/mysql-backups/' + encodeURIComponent(job.id) + '/download'}>下载</a></>}
      </span>
    </li>)}</ul>
  </section>;
}

export default function DatabasePage({ summary, auth }: { summary: any; auth?: { perms?: string[] } }) {
  return <div className="workbench">
    {auth?.perms?.includes('platform.config') && <MysqlBackups />}
    <EntityPage domain="database" summary={summary} />
  </div>;
}
