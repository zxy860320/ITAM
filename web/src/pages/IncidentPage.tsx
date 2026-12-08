import React from 'react';
import { api, usePoll } from '../api';

type Incident = {
  id: string;
  title: string;
  eventId: string;
  domain: string;
  severity: string;
  source: string;
  assignee: string;
  status: string;
  recoveredAt: number | null;
  history: { at: number; action: string; actor: string; note: string }[];
};

const time = (at: number) => new Date(at).toLocaleString('zh-CN');

export default function IncidentPage({ auth }: { auth: { user: { id: string; role: string } } }) {
  const { data, err, reload } = usePoll(api.incidents);
  const [selected, setSelected] = React.useState('');
  const [mine, setMine] = React.useState(true);
  const [assignee, setAssignee] = React.useState('');
  const [note, setNote] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const current: Incident | undefined = data?.data.find((item: Incident) => item.id === selected);
  const listed: Incident[] = (data?.data || []).filter((item: Incident) =>
    !data.canDispatch || !mine || item.assignee === auth.user.id);

  function open(id: string) {
    setSelected(id);
    setAssignee('');
    setNote('');
    setError('');
  }

  async function run(task: () => Promise<unknown>) {
    setError('');
    setBusy(true);
    try {
      await task();
      reload();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="workbench">
      <header className="workbench-heading"><h1>我的待办与告警处置</h1></header>
      {err && <p role="alert">处置数据读取失败。<button className="btn" onClick={reload}>重试</button></p>}
      {error && <p role="alert">{error}</p>}
      {data && <div role="status">
        {data.degraded || !data.lastSync ? '采集未就绪，真实告警认领暂停' :
          data.mode === 'mock' ? '模拟数据' : 'Zabbix 数据'}
        {data.lastSync ? ' · 最近成功采集 ' + time(data.lastSync) : ''}
      </div>}
      <div className="workbench-grid">
        <section className="card workbench-queue">
          <div className="workbench-queue-head"><h2>{mine ? '我的工单' : '团队工单'}</h2>
            {data?.canDispatch && <button className="btn" onClick={() => setMine(value => !value)}>
              {mine ? '查看团队工单' : '查看我的工单'}
            </button>}
          </div>
          <ul>{listed.map(item => <li key={item.id}>
            <button className="btn" onClick={() => open(item.id)}>{item.title}</button>
            <span>{item.status === 'closed' ? '已结束' : item.recoveredAt ? '待确认恢复' : '处理中'}</span>
          </li>)}</ul>
          {data && listed.length === 0 && <p>暂无工单</p>}
        </section>
        {data?.canDispatch && <section className="card workbench-queue">
          <div className="workbench-queue-head"><h2>待认领告警</h2></div>
          <ul>{data.queue.map((event: { id: string; title: string; severity: string }) => <li key={event.id}>
            <span>{event.title}</span>
            <button className="btn" disabled={busy} onClick={() => run(async () => {
              const incident = await api.incidentClaim(event.id);
              open(incident.id);
            })}>认领</button>
          </li>)}</ul>
          {!data.queue.length && <p>暂无可认领的告警</p>}
        </section>}
      </div>
      {current && <section className="card workbench-queue">
        <div className="workbench-queue-head"><h2>{current.title}</h2><button className="btn" onClick={() => open('')}>关闭详情</button></div>
        <p>关联告警 {current.eventId} · {current.domain} · {current.severity}
          {current.recoveredAt && ' · 恢复于 ' + time(current.recoveredAt)}</p>
        {current.domain === 'network' && ['admin', 'network-engineer'].includes(auth.user.role) &&
          <p><a href="#/network">打开网络监控</a> · <a href="#/topology">打开网络拓扑</a></p>}
        {data.canDispatch && current.status !== 'closed' && <div className="toolbar">
          <label>负责人 <select value={assignee || current.assignee} onChange={event => setAssignee(event.target.value)}>
            {data.people.map((person: { id: string; name: string }) => <option key={person.id} value={person.id}>{person.name}</option>)}
          </select></label>
          <button className="btn" disabled={!assignee || busy} onClick={() => run(() =>
            api.incidentUpdate(current.id, { action: 'assign', assignee }))}>派单</button>
        </div>}
        {current.status !== 'closed' && <div className="toolbar">
          <input value={note} placeholder="填写处理记录" aria-label="处理记录" maxLength={2000} onChange={event => setNote(event.target.value)} />
          <button className="btn" disabled={!note.trim() || busy} onClick={() => run(async () => {
            await api.incidentUpdate(current.id, { action: 'note', note });
            setNote('');
          })}>保存记录</button>
          {!!current.recoveredAt && <button className="btn" disabled={busy} onClick={() => run(() =>
            api.incidentUpdate(current.id, { action: 'close', note }))}>确认结束</button>}
        </div>}
        <ul>{current.history.map((entry, index) => <li key={index}>
          <span>{entry.action} · {entry.actor}{entry.note && ' · ' + entry.note}</span><time>{time(entry.at)}</time>
        </li>)}</ul>
      </section>}
    </div>
  );
}
