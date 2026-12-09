import React from 'react';

const BASE = '/api';

async function get<T = any>(path: string): Promise<T> {
  const r = await fetch(BASE + path);
  if (!r.ok) throw new Error(`${path} -> ${r.status}`);
  return r.json();
}
async function post<T = any>(path: string, body?: any): Promise<T> {
  const r = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) {
    // 带上服务端 JSON 错误体（如"通道不存在"），否则界面只能看到裸状态码
    const j = await r.json().catch(() => ({} as any));
    throw new Error(j?.error || `${path} -> ${r.status}`);
  }
  return r.json();
}
export const api = {
  mysqlBackups: () => get('/mysql-backups'),
  createMysqlBackupTarget: (body: unknown) => post('/mysql-backups/targets', body),
  startMysqlBackup: (targetId: string) => post('/mysql-backups', { targetId }),
  publishedTopology: () => get('/published-topology'),
  publishTopology: (body: unknown) => post('/published-topology', body),
  // 认证：全站门禁（大屏 /api/summary、/api/dashboard 匿名可读，其余需登录）
  me: () => get('/auth/me'),
  login: (username: string, password: string) => post('/auth/login', { username, password }),
  logout: () => post('/auth/logout'),
  changePassword: (newPassword: string) => post('/auth/change-password', { newPassword }),
  users: () => get('/users'),
  userCreate: (body: any) => post('/users/create', body),
  userUpdate: (body: any) => post('/users/update', body),
  userDelete: (id: string) => post('/users/delete', { id }),
  userResetPass: (id: string, newPassword: string) => post('/users/reset-password', { id, newPassword }),
  roleCreate: (body: any) => post('/roles/create', body),
  roleUpdate: (body: any) => post('/roles/update', body),
  roleDelete: (id: string) => post('/roles/delete', { id }),
  adConfig: () => get('/auth/ad-config'),
  adConfigSave: (body: any) => post('/auth/ad-config/save', body),
  adConfigTest: (body: any = {}) => post('/auth/ad-config/test', body),
  // 工单（个人工作台）：录入→邮件给确认人→确认→结束；确认端点免登录（token 承载能力）
  tickets: (qs: Record<string, any> = {}) =>
    get('/tickets?' + new URLSearchParams(Object.entries(qs).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)]))),
  monitorHealth: () => get('/monitor-health'),
  incidents: () => get('/incidents'),
  incidentClaim: (eventId: string) => post('/incidents/claim', { eventId }),
  incidentUpdate: (id: string, body: { action: string; assignee?: string; note?: string }) =>
    post('/incidents/' + encodeURIComponent(id) + '/update', body),
  ticketAssignments: () => get('/ticket-assignments'),
  ticketAssignmentCreate: (body: { title: string; content: string; assignee: string }) => post('/ticket-assignments', body),
  ticketAssignmentUpdate: (id: string, body: { action: string; note: string; assignee: string }) =>
    post('/ticket-assignments/' + encodeURIComponent(id) + '/update', body),
  ticketCreate: (body: any) => post('/tickets/create', body),
  ticketResend: (id: string) => post('/tickets/resend', { id }),
  ticketCancel: (id: string) => post('/tickets/cancel', { id }),
  ticketConfirmInfo: (token: string) => get('/ticket-confirm/info?token=' + encodeURIComponent(token)),
  ticketConfirm: (token: string) => post('/ticket-confirm', { token }),
  summary: () => get('/summary'),  dashboard: () => get('/dashboard'),
  entities: (qs: Record<string, any>) =>
    get('/entities?' + new URLSearchParams(Object.entries(qs).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)]))),
  entity: (id: string) => get(`/entities/${id}`),
  entityDetail: (id: string) => get(`/entities/${id}/detail`),
  entitySeries: (id: string, qs: Record<string, any>) =>
    get(`/entities/${id}/series?` + new URLSearchParams(Object.entries(qs).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)]))),
  events: (qs: Record<string, any>) =>
    get('/events?' + new URLSearchParams(Object.entries(qs).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)]))),
  ack: (id: string, user: string) => post(`/events/${id}/ack`, { user }),
  source: () => get('/source'),
  sourceTest: () => post('/source/test'),
  sourceSave: (body: any) => post('/source/save', body),
  notify: () => get('/notify'),
  notifySave: (body: any) => post('/notify/save', body),
  notifyTest: (id: string) => post('/notify/test', { id }),
  // 邮件服务（SMTP 单一配置源，系统管理页编辑；告警/工单只消费）
  mail: () => get('/mail'),
  mailSave: (body: any) => post('/mail/save', body),
  mailTest: (to: string) => post('/mail/test', { to }),
  system: () => get('/system'),
  // 设备操作（经跳板机 JumpServer MCP）
  opsConfig: () => get('/ops/config'),
  opsConfigSave: (body: any) => post('/ops/config/save', body),
  opsConfigTest: () => post('/ops/config/test'),
  opsAssets: (qs: Record<string, any>) =>
    get('/ops/assets?' + new URLSearchParams(Object.entries(qs).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)]))),
  opsExec: (body: any) => post('/ops/exec', body),
  opsBackupNow: (body: { asset: string; tpl?: string }) => post('/ops/backup', body),
  opsBackupsMeta: () => get('/ops/backups/meta'),
  opsDiff: (a: string, b: string) => get(`/ops/diff?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`),
  opsBackups: (qs: Record<string, any>) =>
    get('/ops/backups?' + new URLSearchParams(Object.entries(qs).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)]))),
  opsBackup: (id: string) => get(`/ops/backups/${id}`),
  opsChanges: (qs: Record<string, any> = {}) =>
    get('/ops/changes?' + new URLSearchParams(Object.entries(qs).map(([k, v]) => [k, String(v)]))),
  opsSessions: (qs: Record<string, any> = {}) =>
    get('/ops/sessions?' + new URLSearchParams(Object.entries(qs).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)]))),
  aiConfig: () => get('/ai/config'),
  // 资产管理（台账+加密凭据；接口永不返回密码，reveal 显式获取并服务端审计）
  assetsStats: () => get('/assets/stats'),
  assets: (qs: Record<string, any>) =>
    get('/assets?' + new URLSearchParams(Object.entries(qs).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)]))),
  asset: (id: string) => get(`/assets/${id}`),
  assetCheckout: (body: { id: string; action: 'checkout' | 'return'; owner?: string; ticketNo?: string }) => post('/assets/checkout', body),
  assetSave: (body: any) => post('/assets/save', body),
  assetDelete: (id: string) => post('/assets/delete', { id }),
  assetCredDelete: (assetId: string, credId: string) => post('/assets/cred/delete', { assetId, credId }),
  assetCredReveal: (assetId: string, credId: string) => post('/assets/cred/reveal', { assetId, credId }),
  assetsImportMonitor: () => post('/assets/import-monitor'),
  // AI agent（LangGraph 服务，经 server 代理 /api/agent/*）
  agentHealth: () => get('/agent/health'),
  agentReset: (thread_id: string) => post('/agent/reset', { thread_id }),
  agentLlmSettings: () => get('/agent/llm-settings'),
  agentLlmSave: (d: { base_url: string; api_key: string; model: string }) => post('/agent/llm-settings', d),
  agentLlmTest: (d: { base_url?: string; api_key?: string; model?: string }) => post('/agent/llm-test', d),
  // 告警 AI 诊断（server 组装真实上下文 → agent /diagnose；按 eventid 缓存）
  aiDiagGet: (eventid: string) => get(`/ai/diagnosis/${eventid}`),
  aiDiagRun: (eventid: string, force = false) => post('/ai/diagnose', { eventid, force }),
};

/** 与 agent 服务通信的 SSE（POST /api/agent/chat，逐事件回调）。返回 abort 函数。 */
export function agentChat(
  threadId: string,
  message: string,
  onEvent: (ev: any) => void,
): () => void {
  const ac = new AbortController();
  (async () => {
    try {
      const r = await fetch('/api/agent/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ thread_id: threadId, message }),
        signal: ac.signal,
      });
      if (!r.ok || !r.body) {
        const j = await r.json().catch(() => ({}) as any);
        onEvent({ type: 'error', message: j?.error || `agent -> ${r.status}` });
        onEvent({ type: 'done' });
        return;
      }
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx: number;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const raw = buf.slice(0, idx); buf = buf.slice(idx + 2);
          const line = raw.split('\n').find(l => l.startsWith('data: '));
          if (line) { try { onEvent(JSON.parse(line.slice(6))); } catch { /* 半截包忽略 */ } }
        }
      }
    } catch (e: any) {
      if (e?.name !== 'AbortError') onEvent({ type: 'error', message: String(e?.message || e) });
    }
  })();
  return () => ac.abort();
}

/* ---------- topology-svc（:8790，经 vite 代理 /topo-api → /api） ---------- */
const TBASE = '/topo-api';
// 注意：不能用上面的 get()——它会再加 '/api' 前缀变成 /api/topo-api/...（404）
async function tget<T = any>(path: string): Promise<T> {
  const r = await fetch(TBASE + path);
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error(j?.error || `${path} -> ${r.status}`);
  }
  return r.json();
}
async function tpost<T = any>(path: string, body?: any): Promise<T> {
  const r = await fetch(TBASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error || `${path} -> ${r.status}`);
  return j;
}
export const topoApi = {
  graph: (include = '') => tget(`/topology/graph${include ? '?include=' + include : ''}`),
  nodes: (qs: Record<string, any>) =>
    tget('/topology/nodes?' + new URLSearchParams(Object.entries(qs).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)]))),
  node: (id: number) => tget(`/topology/nodes/${id}`),
  links: (qs: Record<string, any>) =>
    tget('/topology/links?' + new URLSearchParams(Object.entries(qs).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)]))),
  pending: (qs: Record<string, any> = {}) =>
    tget('/topology/links/pending?' + new URLSearchParams(Object.entries(qs).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)]))),
  confirmLink: (id: number, operator: string) => tpost(`/topology/links/${id}/confirm`, { operator }),
  rejectLink: (id: number, operator: string, reason?: string) => tpost(`/topology/links/${id}/reject`, { operator, reason }),
  bulkConfirm: (body: { link_ids?: number[]; match?: any; operator: string; note?: string }) => tpost('/topology/links/bulk-confirm', body),
  bulkReject: (body: { link_ids?: number[]; match?: any; operator: string; reason?: string }) => tpost('/topology/links/bulk-reject', body),
  traffic: (id: number, range: string) => tget(`/topology/links/${id}/traffic?range=${range}`),
  ifaceTraffic: (id: number, range: string) => tget(`/topology/interfaces/${id}/traffic?range=${range}`),
  sync: () => tpost('/topology/sync'),
  discoveryRun: (node_ids?: string[]) => tpost('/topology/discovery/run', node_ids ? { node_ids } : {}),
  discoverySummary: () => tget('/topology/discovery/summary'),
  pathtrace: (src: string, dst: string) => tget(`/topology/pathtrace?src=${encodeURIComponent(src)}&dst=${encodeURIComponent(dst)}`),
  rtStatus: () => tget('/topology/pathtrace/status'),
  rtRefresh: (node_ids?: string[]) => tpost('/topology/pathtrace/refresh', node_ids ? { node_ids } : {}),
};

/** 通用轮询 hook；key 变化（筛选/翻页/搜索）立即重新拉取，不必等轮询周期 */
export function usePoll<T>(fn: () => Promise<T>, ms = 15000, key = ''): { data: T | null; err: string | null; reload: () => void } {
  const [data, setData] = React.useState<T | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const [tick, setTick] = React.useState(0);
  const fnRef = React.useRef(fn);
  fnRef.current = fn;
  React.useEffect(() => {
    let alive = true;
    const run = () => fnRef.current().then(d => { if (alive) { setData(d); setErr(null); } }).catch(e => { if (alive) setErr(String(e.message || e)); });
    run();
    const t = setInterval(run, ms);
    return () => { alive = false; clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick]);
  return { data, err, reload: () => setTick(x => x + 1) };
}
