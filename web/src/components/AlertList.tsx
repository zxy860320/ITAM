import React from 'react';
import { api, usePoll } from '../api';
import { Badge, fmtTime, Pager } from './common';
import AiDiagnosis from './AiDiagnosis';

export default function AlertList({ domain }: { domain?: string }) {
  const [status, setStatus] = React.useState<'ongoing' | 'resolved'>('ongoing');
  return (
    <section className="card">
      <div className="card-title">{domain ? '域内告警' : '告警信息'}</div>
      <div className="toolbar">
        <div className="seg" role="group" aria-label="告警状态">
          <button aria-pressed={status === 'ongoing'} className={status === 'ongoing' ? 'on' : ''} onClick={() => setStatus('ongoing')}>正在告警</button>
          <button aria-pressed={status === 'resolved'} className={status === 'resolved' ? 'on' : ''} onClick={() => setStatus('resolved')}>历史告警</button>
        </div>
      </div>
      <AlertRows key={(domain || 'all') + ':' + status} domain={domain} status={status} />
    </section>
  );
}

type Alert = { eventid: string; severity: string; status: string; message: string; clock: number; rclock?: number };

function AlertRows({ domain, status }: { domain?: string; status: 'ongoing' | 'resolved' }) {
  const [page, setPage] = React.useState(1);
  const { data, err, reload } = usePoll(() => api.events({ domain, status, page, size: domain ? 8 : 20 }), 20000, String(page));
  const current = data?.page === page ? data : null;
  if (err) return <p role="alert">告警加载失败。<button className="btn" onClick={reload}>重试</button></p>;
  if (!current) return <p role="status">正在加载告警…</p>;
  return (
    <>
      {status === 'resolved' && <p>显示 Zabbix 返回的近期已恢复告警。</p>}
      {!current.total && <p>{status === 'resolved' ? '暂无近期已恢复告警' : '当前没有正在告警的事件'}</p>}
      {current.rows.map((event: Alert) => (
        <React.Fragment key={event.eventid}>
          <div className="ev-row">
            <Badge sev={event.severity} />
            <span className="ev-msg" title={event.message}>{event.message}</span>
            <span>{status === 'resolved' ? '已恢复' : event.status === 'acked' ? '已确认 · 未恢复' : '未确认 · 未恢复'}</span>
            <span className="ev-time">触发 {fmtTime(event.clock)}{status === 'resolved' && (event.rclock ? ' · 恢复 ' + fmtTime(event.rclock) : ' · 恢复时间未知')}</span>
          </div>
          <AiDiagnosis eventid={event.eventid} />
        </React.Fragment>
      ))}
      <Pager page={page} size={current.size} total={current.total} onPage={setPage} />
    </>
  );
}
