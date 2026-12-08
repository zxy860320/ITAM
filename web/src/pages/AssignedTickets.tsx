import React from 'react';
import { api, usePoll } from '../api';
import { fmtTime } from '../components/common';

type Person = { id: string; name: string };
type History = { action: string; at: number; by: string; note: string };
type Assignment = {
  id: string; title: string; content: string; assignee: string; assigneeName: string;
  createdBy: string; createdByName: string; status: string; history: History[];
};
const empty = { title: '', content: '', assignee: '' };
const statusLabels: Record<string, string> = { assigned: '待处理', working: '处理中', review: '待验收', closed: '已完成' };
const actions: Record<string, string> = { assign: '指派', start: '开始处理', submit: '提交结果', close: '验收完成', return: '退回处理' };

export default function AssignedTickets({ auth }: { auth: { user: { id: string; role: string } } }) {
  const { data, err, reload } = usePoll(api.ticketAssignments);
  const [form, setForm] = React.useState(empty);
  const [selected, setSelected] = React.useState('');
  const [note, setNote] = React.useState('');
  const [newOwner, setNewOwner] = React.useState('');
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const people: Person[] = data?.people || [];
  const tickets: Assignment[] = data?.data || [];
  const current = tickets.find(item => item.id === selected);
  const owner = current?.assignee === auth.user.id;
  const manager = data?.canManage && (current?.createdBy === auth.user.id || auth.user.role === 'admin');

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await action(); reload(); }
    catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  function update(action: string) {
    if (!current) return;
    void run(async () => {
      await api.ticketAssignmentUpdate(current.id, { action, note, assignee: newOwner });
      setNote('');
      setNewOwner('');
    });
  }

  return (
    <div className="workbench">
      {(err || error) && <p role="alert">{error || '内部工单加载失败'} {err && <button className="btn" onClick={reload}>重试</button>}</p>}
      {data?.canManage && <section className="card">
        <div className="card-title">指派内部工单</div>
        <form onSubmit={event => {
          event.preventDefault();
          void run(async () => {
            const item = await api.ticketAssignmentCreate(form);
            setForm(empty);
            setSelected(item.id);
            setNote('');
            setNewOwner('');
          });
        }}>
          <div className="field"><label htmlFor="assignment-title">任务标题</label>
            <input id="assignment-title" required maxLength={200} value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} />
          </div>
          <div className="field"><label htmlFor="assignment-content">任务说明</label>
            <textarea id="assignment-content" required rows={3} maxLength={5000} value={form.content} onChange={e => setForm({ ...form, content: e.target.value })} />
          </div>
          <div className="field"><label htmlFor="assignment-owner">负责人</label>
            <select id="assignment-owner" required value={form.assignee} onChange={e => setForm({ ...form, assignee: e.target.value })}>
              <option value="">选择负责人</option>
              {people.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
            </select>
          </div>
          <button className="btn primary" disabled={busy || !form.assignee || !form.title.trim() || !form.content.trim()}>创建并指派</button>
        </form>
      </section>}
      <div className="workbench-grid">
        <section className="card workbench-queue">
          <h2>{data?.canManage ? '指派工单' : '派给我的工单'}</h2>
          {!tickets.length && <p>{data ? '暂无指派工单' : '正在加载…'}</p>}
          <ul>{tickets.map(item => <li key={item.id}>
            <button className="btn" aria-pressed={selected === item.id} disabled={busy} onClick={() => {
              setSelected(item.id); setNote(''); setNewOwner(''); setError('');
            }}>{item.title}</button>
            <span>{item.assigneeName} · {statusLabels[item.status]}</span>
          </li>)}</ul>
        </section>
        {current && <section className="card workbench-queue">
          <h2>{current.title}</h2>
          <p>{statusLabels[current.status]} · {current.createdByName} 指派给 {current.assigneeName}</p>
          <p style={{ whiteSpace: 'pre-wrap' }}>{current.content}</p>
          {((owner && current.status === 'working') || (manager && current.status === 'review')) &&
            <div className="field"><label htmlFor="assignment-note">{current.status === 'working' ? '处理结果' : '验收或退回说明'}</label>
              <textarea id="assignment-note" rows={3} maxLength={5000} value={note} onChange={e => setNote(e.target.value)} />
            </div>}
          <div className="toolbar">
            {owner && current.status === 'assigned' && <button className="btn primary" disabled={busy} onClick={() => update('start')}>开始处理</button>}
            {owner && current.status === 'working' && <button className="btn primary" disabled={busy || !note.trim()} onClick={() => update('submit')}>提交结果</button>}
            {manager && current.status === 'review' && <>
              <button className="btn primary" disabled={busy} onClick={() => update('close')}>验收完成</button>
              <button className="btn" disabled={busy || !note.trim()} onClick={() => update('return')}>退回处理</button>
            </>}
            {manager && ['assigned', 'working'].includes(current.status) && <>
              <select aria-label="转派负责人" value={newOwner} onChange={e => setNewOwner(e.target.value)}>
                <option value="">选择转派负责人</option>
                {people.filter(person => person.id !== current.assignee).map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
              </select>
              <button className="btn" disabled={busy || !newOwner} onClick={() => update('assign')}>转派</button>
            </>}
          </div>
          <ul>{current.history.map((entry, index) => <li key={index}>
            <span>{actions[entry.action]} · {entry.by}{entry.note && ' · ' + entry.note}</span>
            <time>{fmtTime(entry.at)}</time>
          </li>)}</ul>
        </section>}
      </div>
    </div>
  );
}
