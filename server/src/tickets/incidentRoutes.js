import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export function mountIncidents(app, { dataDir, collector, userStore }) {
  const file = path.join(dataDir, 'incidents.json');
  let incidents = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
  const pending = new Set();
  const sourceKey = () => collector.mode === 'zabbix'
    ? createHash('sha256').update(collector.endpoint).digest('hex')
    : 'mock';
  const dispatch = user => userStore.hasPerm(user, 'incident.dispatch');
  const canHandle = user => dispatch(user) || userStore.hasPerm(user, 'incident.handle');
  const canRead = (user, incident) => dispatch(user) || incident.assignee === user.id;
  const fail = (res, status, error) => res.status(status).json({ error });

  function save(next) {
    const updated = incidents.some(item => item.id === next.id)
      ? incidents.map(item => item.id === next.id ? next : item)
      : [...incidents, next];
    fs.writeFileSync(file + '.tmp', JSON.stringify(updated, null, 2));
    fs.renameSync(file + '.tmp', file);
    incidents = updated;
  }

  function record(incident, action, actor, note = '') {
    const at = Date.now();
    save({ ...incident, updatedAt: at, history: [...incident.history, { at, action, actor, note }] });
  }

  app.get('/api/incidents', (req, res) => {
    const user = req.auth.user;
    if (!canHandle(user)) return fail(res, 403, '无处置权限');
    const people = dispatch(user) ? userStore.users.filter(person => person.enabled && canHandle(person))
      .map(person => ({ id: person.id, name: person.displayName || person.username })) : [];
    const data = incidents.filter(item => canRead(user, item)).sort((a, b) => b.updatedAt - a.updatedAt);
    const active = collector.lastSync && !collector.lastError
      ? (collector.dataset?.events || []).filter(event => event.status !== 'resolved') : [];
    const claimed = new Set(incidents.map(item => item.sourceKey + ':' + item.eventId));
    const queue = dispatch(user) ? active.filter(event => !claimed.has(sourceKey() + ':' + event.eventid))
      .slice(0, 50).map(event => ({ id: event.eventid, title: event.message, domain: event.domain, severity: event.severity })) : [];
    res.json({ data, people, queue, canDispatch: dispatch(user), mode: collector.mode, lastSync: collector.lastSync, degraded: !!collector.lastError });
  });

  app.post('/api/incidents/claim', async (req, res) => {
    const user = req.auth.user;
    if (!dispatch(user)) return fail(res, 403, '无认领权限');
    const id = String(req.body?.eventId || '');
    const source = collector.mode;
    const origin = sourceKey();
    const key = origin + ':' + id;
    const existing = incidents.find(item => item.sourceKey === origin && item.eventId === id);
    if (existing) return res.json({ id: existing.id });
    if (pending.has(key)) return fail(res, 409, '认领正在进行');
    if (!collector.lastSync || collector.lastError) return fail(res, 503, '告警采集未就绪');
    const event = collector.dataset?.events.find(item => item.eventid === id && item.status !== 'resolved');
    if (!event) return fail(res, 404, '活动告警不存在');
    pending.add(key);
    try {
      if (source === 'zabbix' && event.status !== 'acked') {
        await collector.rpc('event.acknowledge', { eventids: [id], action: 2 });
      }
      if (event.status !== 'resolved') event.status = 'acked';
      const incident = {
        id: randomUUID(), source, sourceKey: origin, eventId: id, title: event.message, domain: event.domain,
        severity: event.severity, assignee: user.id, status: 'working', history: [],
        createdAt: Date.now(), recoveredAt: null,
      };
      record(incident, '认领', user.username);
      res.status(201).json({ id: incident.id });
    } catch (error) {
      fail(res, 502, '认领未完成：' + error.message);
    } finally {
      pending.delete(key);
    }
  });

  app.post('/api/incidents/:id/update', (req, res) => {
    const user = req.auth.user;
    const incident = incidents.find(item => item.id === req.params.id);
    if (!incident || !canHandle(user) || !canRead(user, incident)) return fail(res, 404, '处置工单不存在');
    if (incident.status === 'closed') return fail(res, 409, '工单已结束');

    const { action, assignee, note } = req.body || {};
    const message = typeof note === 'string' ? note.trim().slice(0, 2000) : '';
    if (action === 'assign') {
      if (!dispatch(user)) return fail(res, 403, '无派单权限');
      const person = userStore.users.find(item => item.id === assignee && item.enabled && canHandle(item));
      if (!person) return fail(res, 400, '负责人无处置权限');
      record({ ...incident, assignee }, '派单', user.username, person.displayName || person.username);
    } else if (action === 'note' && message) {
      record(incident, '处理记录', user.username, message);
    } else if (action === 'close' && incident.recoveredAt) {
      record({ ...incident, status: 'closed' }, '确认结束', user.username, message);
    } else {
      return fail(res, 400, '请填写处理记录，或等待监控确认恢复后结束工单');
    }
    res.json({ ok: true });
  });

  return {
    observeRecovery() {
      if (collector.mode !== 'zabbix' || !collector.lastSync || collector.lastError) return;
      const recovered = new Map((collector.dataset?.events || []).filter(event => event.status === 'resolved')
        .map(event => [event.eventid, event.rclock || Date.now()]));
      for (const incident of incidents) {
        if (incident.sourceKey === sourceKey() && !incident.recoveredAt && recovered.has(incident.eventId)) {
          record({ ...incident, recoveredAt: recovered.get(incident.eventId) }, '监控恢复', 'Zabbix');
        }
      }
    },
  };
}
