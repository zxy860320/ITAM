import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { ZabbixCollector } from './collector/zabbixClient.js';
import { DbmpClient } from './collector/dbmpClient.js';
import { summary, topProblems, eventTrend, listFilter, paginate, byDomain, DOMAIN_LABEL, sortEntities, groupOptions } from './collector/aggregate.js';
import { GROUP_MAPPING } from './collector/mockData.js';
import { Notifier } from './alerter/alerter.js';
import { mountOps } from './ops/opsRoutes.js';
import { mountMcp } from './ai/mcpServer.js';
import { AssetStore } from './assets/assetStore.js';
import { mountAssets } from './assets/assetRoutes.js';
import { UserStore } from './auth/userStore.js';
import { mountAuth, requirePerm } from './auth/authRoutes.js';
import { TicketStore } from './tickets/ticketStore.js';
import { mountMysqlBackups } from './mysqlBackups.js';
import { mountPublishedTopology } from './publishedTopology.js';
import { mountIncidents } from './tickets/incidentRoutes.js';
import { mountTickets } from './tickets/ticketRoutes.js';

const PORT = process.env.PORT || 8787;
// 数据源开关：mock | zabbix（真实 Zabbix JSON-RPC 2.0）
// 持久化：data/source.json 保存对接页配置（含 token），重启后自动恢复，不再丢配置
const SRC_CFG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'source.json');
const DS = {
  mode: process.env.DS_MODE || 'mock',
  endpoint: process.env.ZBX_ENDPOINT || 'http://10.0.0.10/zabbix/api_jsonrpc.php',
  token: process.env.ZBX_TOKEN || '',
  freq: Number(process.env.COLLECT_FREQ || 60),
};
// zCloud(dbmp) 北向API 数据源配置 —— 补齐「数据库」域（Zabbix 现网无 DB 模板）
// 实测通道：GET :8023/dbaasInfrastructure/customApi/getDbInfo|getCustomInfo（免鉴权，见 tmp/dbmp_integration_analysis.md）
const DBMP = {
  enabled: (process.env.DBMP_ENABLED || '1') !== '0',
  base: process.env.DBMP_BASE || 'http://10.70.0.94:8023',
};
try {
  const c = JSON.parse(fs.readFileSync(SRC_CFG, 'utf-8'));
  Object.assign(DS, { mode: c.mode ?? DS.mode, endpoint: c.endpoint ?? DS.endpoint, token: c.token ?? DS.token, freq: c.freq ?? DS.freq });
  if (c.dbmp) Object.assign(DBMP, { enabled: c.dbmp.enabled ?? DBMP.enabled, base: c.dbmp.base ?? DBMP.base });
  console.log(`[ityw-server] 已加载持久化数据源配置: mode=${DS.mode} endpoint=${DS.endpoint} dbmp=${DBMP.enabled ? DBMP.base : 'off'}`);
} catch { /* 首次运行无配置文件 */ }
function persistSource() {
  try {
    fs.mkdirSync(path.dirname(SRC_CFG), { recursive: true });
    fs.writeFileSync(SRC_CFG, JSON.stringify({ mode: DS.mode, endpoint: DS.endpoint, token: DS.token, freq: DS.freq, dbmp: DBMP }, null, 2));
  } catch (e) { console.warn('[ityw-server] source.json 持久化失败:', e.message); }
}

const collector = new ZabbixCollector(DS);
// 告警出口：钉钉/飞书/企业微信/邮件。配置持久化 data/notify.json，差分状态 data/notify_state.json
const NOTIFY_CFG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'notify.json');
const notifier = new Notifier(NOTIFY_CFG, path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'notify_state.json'));
/** 事件→主机可读名（告警消息用） */
function evHostName(ev) {
  const ds = collector.dataset;
  if (!ds) return '';
  const ent = ds.hosts.find(h => h.hostid === ev.hostid) || ds.services.find(s => s.serviceid === ev.hostid || s.serviceid === ev.objectid);
  return ent ? (ent.name || ent.host || '') : '';
}
const dbmp = new DbmpClient({
  base: DBMP.base, enabled: DBMP.enabled, freq: DS.freq,
  sampleFile: path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'dbmp_samples.json'),
});

/** 主数据源（Zabbix/mock）+ dbmp 数据库域实体合并视图 */
function mergedData() {
  const ds = collector.data;
  if (!dbmp.enabled || !dbmp.entities.length) return ds;
  return { ...ds, hosts: [...ds.hosts, ...dbmp.entities] };
}
const isDbmpId = id => String(id).startsWith('dbmp-');

const app = express();
app.use(express.json());
app.use((req, res, next) => { res.set('Access-Control-Allow-Origin', '*'); next(); });

// ---------- 认证（全站门禁）：先于一切业务路由挂载 ----------
// 除大屏 GET /api/summary、/api/dashboard 外所有 /api 需登录；写接口再按角色 perms 细控。
const DATA_DIR_EARLY = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const userStore = new UserStore(DATA_DIR_EARLY);
mountAuth(app, userStore);
const canAck = requirePerm(userStore, 'event.ack');
const canAssetWrite = requirePerm(userStore, 'asset.write');
const canOpsExec = requirePerm(userStore, 'ops.exec');
const canPlatformCfg = requirePerm(userStore, 'platform.config');
mountMysqlBackups(app, { dataDir: DATA_DIR_EARLY, authorize: canPlatformCfg });
mountPublishedTopology(app, { dataDir: DATA_DIR_EARLY, canPublish: canPlatformCfg });

// ---------- 工单（个人工作台）：录入→邮件给确认人→确认→结束 ----------
// 邮件走全局「邮件服务」配置（系统管理维护）；确认链接域名优先 notify.json 的 consoleUrl。
const ticketStore = new TicketStore(DATA_DIR_EARLY);
mountTickets(app, { store: ticketStore, notifier, userStore, consoleUrlOf: () => notifier.cfg.consoleUrl });

const incidentWorkflow = mountIncidents(app, { dataDir: DATA_DIR_EARLY, collector, userStore });

const guard = (req, res, next) => {
  if (!collector.dataset) return res.status(503).json({ error: 'collector syncing, retry' });
  next();
};

// ---------- 总览 / 大屏 ----------
app.get('/api/monitor-health', (req, res) => {
  res.json({
    zabbix: { enabled: collector.mode === 'zabbix', lastSuccess: collector.lastSync, failed: !!collector.lastError },
    dbmp: { enabled: DBMP.enabled, lastSuccess: dbmp.lastSync, failed: !!dbmp.lastError },
  });
});

app.get('/api/summary', guard, (req, res) => {
  const ds = mergedData();
  res.json({
    ...summary(ds),
    collector: {
      mode: collector.mode, freq: collector.freq,
      lastSync: collector.lastSync, syncCount: collector.syncCount, lastError: collector.lastError,
    },
  });
});

app.get('/api/dashboard', guard, (req, res) => {
  const ds = mergedData();
  res.json({
    ...summary(ds),
    collector: {
      mode: collector.mode, freq: collector.freq,
      lastSync: collector.lastSync, syncCount: collector.syncCount, lastError: collector.lastError,
    },
    topProblems: topProblems(ds, 10),
    eventTrend: eventTrend(ds, 24),
    recent: [...ds.events].filter(e => e.status !== 'resolved').sort((a, b) => b.clock - a.clock).slice(0, 15),
    topCpu: [...ds.hosts].filter(h => h.status === 'on' && h.cpu != null).sort((a, b) => b.cpu - a.cpu).slice(0, 8)
      .map(h => ({ name: h.name, domain: h.domain, cpu: h.cpu, mem: h.mem })),
    topRt: [...ds.services].filter(s => s.status === 'up' && s.rt).sort((a, b) => b.rt - a.rt).slice(0, 8)
      .map(s => ({ name: s.label || s.name, rt: s.rt, qps: s.qps })),
  });
});

// ---------- 实体列表（主机/网络/数据库/服务 通用；支持 sort/dir/group 参数） ----------
app.get('/api/entities', guard, (req, res) => {
  const ds = mergedData();
  const all = [...ds.hosts, ...ds.services];
  // 群组选项基于 domain 过滤后的全集（不含 group 自身过滤），保证下拉稳定
  const scoped = listFilter(all, { ...req.query, group: undefined });
  const filtered = req.query.group ? listFilter(scoped, req.query) : scoped;
  const { sort, dir } = req.query;
  let sorted;
  if (sort) {
    sorted = sortEntities(filtered, sort, dir);
  } else {
    // 默认：严重度优先 → 活动问题数 → 名称
    sorted = [...filtered].sort((a, b) => {
      const rank = x => x.availability === 'critical' ? 0 : x.availability === 'warning' ? 1 : 2;
      return rank(a) - rank(b) || (b.problems - a.problems) || a.name.localeCompare(b.name);
    });
  }
  const page = paginate(sorted, Number(req.query.page || 1), Number(req.query.size || 20));
  res.json({ ...page, groups: groupOptions(scoped) });
});

// ---------- 单实体详情 + 时序 ----------
app.get('/api/entities/:id', guard, (req, res) => {
  const ds = mergedData();
  const ent = [...ds.hosts, ...ds.services].find(x => x.hostid === req.params.id || x.serviceid === req.params.id);
  if (!ent) return res.status(404).json({ error: 'not found' });
  // 生成近 6 小时分钟级时序（借用确定性 rng 保证刷新稳定）
  res.json({ entity: ent, events: ds.events.filter(e => (e.hostid || e.objectid) === (ent.hostid || ent.serviceid)).slice(0, 20) });
});

// ---------- 设备深度详情（Zabbix 按需实时拉取：档案/接口/全监控项/6h时序；dbmp 实体走 DB 专属详情） ----------
app.get('/api/entities/:id/detail', guard, async (req, res) => {
  const ds = mergedData();
  const ent = [...ds.hosts, ...ds.services].find(x => x.hostid === req.params.id || x.serviceid === req.params.id);
  if (!ent) return res.status(404).json({ error: 'not found' });
  // dbmp（zCloud）数据库实体：详情来自北向API实时快照，不走 mock 兜底（避免伪造）
  if (isDbmpId(req.params.id)) {
    const d = dbmp.detail(req.params.id.slice(5));
    if (d) return res.json({ detail: d });
    return res.json({ detail: { kind: 'db', source: 'zCloud(dbmp) 北向API', profile: { instanceName: ent.name, hostIp: ent.ip, dbType: ent.dbType, version: ent.version, dbRole: ent.dbRole, dbState: ent.dbState }, keyStatus: [], config: {}, databases: [], users: [], allStatusVars: [], allConfigVars: [], note: '该集群暂无 getCustomInfo 快照数据' } });
  }
  try {
    const detail = await collector.detail(req.params.id);
    // mock 模式（detail 返回 null）→ 从本地数据集拼一份轻量详情，保证 UI 不空
    res.json({ detail: detail || mockDetail(ent) });
  } catch (e) {
    res.status(502).json({ error: String(e.message || e), detail: mockDetail(ent) });
  }
});

function mockDetail(ent) {
  const line = (base, jit) => Array.from({ length: 60 }, (_, i) => ({ t: Date.now() - (59 - i) * 60e3, v: +Math.max(0, base + (Math.random() - 0.5) * jit).toFixed(2) }));
  return {
    profile: { sysName: ent.host || ent.name, model: ent.os || '', swOs: '', location: ent.location || '', descr: '', serial: '', contact: '', uname: '', arch: '', cpuNum: '', memTotal: '', memAvail: '', processes: '', temp: '' },
    netIfs: [], itemCount: 0, interfaces: [],
    series: {
      cpu: line(ent.cpu ?? 30, 30),
      mem: line(ent.mem ?? 50, 20),
      ping: line(2, 3),
    },
    items: [
      { name: 'CPU utilization', key: 'system.cpu.util', value: String(ent.cpu ?? ''), units: '%', lastclock: Date.now(), valueType: 0 },
      { name: 'Memory utilization', key: 'vm.memory.util', value: String(ent.mem ?? ''), units: '%', lastclock: Date.now(), valueType: 0 },
    ],
  };
}

// ---------- 时间窗时序（range=6h/24h/7d/30d；till=结束锚点秒，回看过去某段；iface=流量接口；dev=磁盘设备；mnt=磁盘分区挂载点） ----------
app.get('/api/entities/:id/series', guard, async (req, res) => {
  const ds = mergedData();
  const ent = [...ds.hosts, ...ds.services].find(x => x.hostid === req.params.id || x.serviceid === req.params.id);
  if (!ent) return res.status(404).json({ error: 'not found' });
  const range = String(req.query.range || '6h');
  const till = Number(req.query.till || 0);
  const iface = String(req.query.iface || '');
  const dev = String(req.query.dev || '');
  const mnt = String(req.query.mnt || '');
  const ap = String(req.query.ap || '');
  // dbmp 实体：本地真实采样差值序列（不调 Zabbix、不走 mockSeries 伪造）
  if (isDbmpId(req.params.id)) {
    return res.json({ series: dbmp.series(req.params.id.slice(5), range, till) });
  }
  try {
    const s = await collector.series(req.params.id, range, till, iface, dev, mnt, ap);
    res.json({ series: s || mockSeries(ent, range, till, iface, dev, mnt) });
  } catch (e) {
    res.status(502).json({ error: String(e.message || e), series: mockSeries(ent, range, till, iface, dev, mnt) });
  }
});

function mockSeries(ent, range, till, iface, dev, mnt) {
  const SPAN = { '6h': 6 * 3600, '24h': 24 * 3600, '7d': 7 * 86400, '30d': 30 * 86400 };
  const span = SPAN[range] || SPAN['6h'];
  const now = Math.floor(Date.now() / 1000);
  const t2 = Math.min(Math.max(0, Math.floor(+till || 0)), now) || now;
  const t1 = t2 - span;
  const step = span > 86400 ? 3600 : Math.max(60, Math.floor(span / 120));
  const mk = (base, jit, withBand) => {
    const avg = [], max = [], min = [];
    for (let c = t1; c <= t2; c += step) {
      const v = Math.max(0, base + Math.sin(c / 5000) * jit + (Math.random() - 0.5) * jit * 0.4);
      avg.push({ t: c * 1000, v: +v.toFixed(2) });
      if (withBand) { max.push(+(v + jit * 0.3).toFixed(2)); min.push(+Math.max(0, v - jit * 0.3).toFixed(2)); }
    }
    return withBand ? { avg, max, min } : { avg };
  };
  const band = span > 86400;
  const empty = band ? { avg: [], max: [], min: [] } : { avg: [] };
  const isNet = ent.domain === 'network';
  const dioDev = dev || 'vda';
  const mntList = !isNet && ent.disk != null
    ? [{ mnt: '/', label: 'FS [/]: Space: Used, in %', cur: ent.disk }, { mnt: '/data', label: 'FS [/data]: Space: Used, in %', cur: Math.min(99, (ent.disk ?? 0) + 5) }]
    : [];
  const fsMnt = mnt || (mntList[0]?.mnt || '');
  const fsBase = mnt ? (mntList.find(x => x.mnt === mnt)?.cur ?? ent.disk) : ent.disk;
  const series = {
    cpu: ent.cpu == null ? empty : mk(ent.cpu, 20, band),
    mem: ent.mem == null ? empty : mk(ent.mem, 15, band),
    temp: !isNet ? empty : mk(55, 8, band),
    load: isNet ? empty : mk(1.2, 0.8, band),
    proc: isNet ? empty : mk(420, 60, band),
    fs: fsBase == null ? empty : mk(fsBase, 3, band),
    ping: ent.ping == null ? empty : mk(3, 2, band),
    traffic: {
      iface: iface || 'eth0', label: iface || 'eth0',
      in: isNet ? mk(240e6, 120e6, band) : empty,
      out: isNet ? mk(180e6, 90e6, band) : empty,
    },
    dio: {
      dev: dioDev,
      read: !isNet && ent.disk != null ? mk(35, 30, band) : empty,
      write: !isNet && ent.disk != null ? mk(60, 50, band) : empty,
    },
  };
  return {
    window: { from: t1 * 1000, to: t2 * 1000, range },
    grain: band ? 'hour' : 'raw',
    points: ['cpu', 'mem', 'temp', 'load', 'proc', 'fs', 'ping']
      .reduce((n, k) => n + (series[k]?.avg?.length || 0), 0)
      + (series.traffic.in.avg?.length || 0) + (series.traffic.out.avg?.length || 0)
      + (series.dio.read.avg?.length || 0) + (series.dio.write.avg?.length || 0),
    retention: { history: '31d', trends: '365d' },
    meta: { fs: { label: mntList.find(x => x.mnt === fsMnt)?.label || '磁盘使用', units: '%', mnt: fsMnt }, traffic: { units: 'bps' }, dio: { units: 'ops/s' } },
    ifaces: isNet ? [{ iface: 'eth0', label: 'eth0' }, { iface: 'eth1', label: 'eth1' }] : [],
    devs: !isNet && ent.disk != null ? [{ dev: 'vda' }, { dev: 'vdb' }] : [],
    mnts: mntList,
    series,
  };
}

// ---------- 告警 ----------
// 口径：Zabbix 已发恢复事件(r_eventid)的 problem = 已恢复（历史）告警，默认不进活动列表；
// status=resolved 专查历史，status=all 全量。持续未恢复的告警无论存在多久都算活动（不按时长推断）。
app.get('/api/events', guard, (req, res) => {
  const ds = collector.data;
  let evs = [...ds.events];
  if (req.query.severity) evs = evs.filter(e => e.severity === req.query.severity);
  if (req.query.status === 'ongoing') evs = evs.filter(e => e.status !== 'resolved');
  else if (req.query.status === 'all') { /* 全量：含历史 */ }
  else if (req.query.status) evs = evs.filter(e => e.status === req.query.status);
  else evs = evs.filter(e => e.status !== 'resolved');
  // wlan 伪域过滤：事件本身不带 wlan 标记，按主机集合映射（与列表拆分口径一致）
  const dq = String(req.query.domain || '');
  if (dq === 'wlan' || dq === 'network') {
    const wlanIds = new Set(collector.data.hosts.filter(h => h.domain === 'network' && h.wlan).map(h => h.hostid));
    evs = evs.filter(e => e.domain === 'network' && (dq === 'wlan' ? wlanIds.has(e.hostid) : !wlanIds.has(e.hostid)));
  } else if (dq) evs = evs.filter(e => e.domain === dq);
  const timeOf = e => req.query.status === 'resolved' ? (e.rclock || e.clock) : e.clock;
  res.json(paginate(evs.sort((a, b) => timeOf(b) - timeOf(a)), Number(req.query.page || 1), Number(req.query.size || 20)));
});

app.post('/api/events/:id/ack', guard, canAck, async (req, res) => {
  const ev = collector.data.events.find(e => e.eventid === req.params.id);
  if (!ev) return res.status(404).json({ error: 'not found' });
  if (ev.status === 'resolved') return res.status(409).json({ error: '告警已恢复' });
  if (collector.mode === 'zabbix') {
    if (!collector.lastSync || collector.lastError) return res.status(503).json({ error: 'Zabbix 采集未就绪' });
    try {
      await collector.rpc('event.acknowledge', { eventids: [ev.eventid], action: 2 });
    } catch (error) {
      return res.status(502).json({ error: 'Zabbix 确认失败：' + error.message });
    }
  }
  ev.status = 'acked';
  ev.ackBy = req.auth?.user?.displayName || req.auth?.user?.username || 'operator';
  res.json({ ok: true, event: ev });
});

// ---------- 告警出口（钉钉/飞书/企业微信/邮件） ----------
app.get('/api/notify', (req, res) => res.json(notifier.publicView()));

app.post('/api/notify/save', canPlatformCfg, (req, res) => {
  try {
    notifier.saveConfig(req.body || {});
    res.json({ ok: true, channels: notifier.cfg.channels.length, enabled: notifier.cfg.enabled });
  } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});

app.post('/api/notify/test', canPlatformCfg, async (req, res) => {
  try {
    const r = await notifier.testChannel(String(req.body?.id || ''));
    res.json(r);
  } catch (e) { res.status(502).json({ ok: false, error: String(e.message || e) }); }
});

// ---------- 邮件服务（SMTP 单一配置源，编辑入口在「系统管理」；告警/工单只消费） ----------
app.get('/api/mail', (req, res) => res.json(notifier.mailPublic()));

app.post('/api/mail/save', canPlatformCfg, (req, res) => {
  try {
    notifier.saveMail(req.body || {});
    res.json({ ok: true, mail: notifier.mailPublic() });
  } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});

// 测试邮件：收件人由界面指定，真实发送，结果如实（成功带 messageId，失败原样报错）
app.post('/api/mail/test', canPlatformCfg, async (req, res) => {
  try {
    const r = await notifier.testMail(String(req.body?.to || '').trim());
    res.json(r);
  } catch (e) { res.status(502).json({ ok: false, error: String(e.message || e) }); }
});

// ---------- 监控源对接 ----------
app.get('/api/source', (req, res) => {
  res.json({
    mode: collector.mode,
    endpoint: collector.mode === 'zabbix' ? collector.endpoint : '(mock 数据源)',
    version: collector.mode === 'zabbix'
      ? (collector.version ? `Zabbix ${collector.version}` : 'Zabbix（版本待探测）')
      : 'Mock v1（对齐 Zabbix 7.2.5 基线）',
    freq: collector.freq,
    lastSync: collector.lastSync, syncCount: collector.syncCount, lastError: collector.lastError,
    classifyStats: collector.classifyStats,
    mapping: collector.groupMapping || GROUP_MAPPING,
    // 数据库域数据源：zCloud(dbmp) 北向API
    dbmp: {
      enabled: dbmp.enabled, base: DBMP.base,
      lastSync: dbmp.lastSync, syncCount: dbmp.syncCount, lastError: dbmp.lastError,
      instances: dbmp.entities.length, counts: dbmp.counts,
    },
  });
});

app.post('/api/source/test', canPlatformCfg, async (req, res) => {
  const t0 = Date.now();
  const r = await collector.sync();
  const dr = await dbmp.sync().catch(e => ({ ok: false, error: String(e.message || e) }));
  res.json({ ...r, latencyMs: Date.now() - t0, counts: collector.dataset ? {
    hosts: collector.dataset.hosts.length, services: collector.dataset.services.length,
    events: collector.dataset.events.length,
  } : null, dbmp: { ...dr, instances: dbmp.entities.length, counts: dbmp.counts } });
});

app.post('/api/source/save', canPlatformCfg, (req, res) => {
  const { mode, endpoint, token, freq, dbmp: dbmpCfg } = req.body || {};
  const previous = [collector.mode, collector.endpoint, collector.token];
  if (mode) collector.mode = DS.mode = mode === 'zabbix' ? 'zabbix' : 'mock';
  if (endpoint) collector.endpoint = DS.endpoint = endpoint;
  if (token) collector.token = DS.token = token;
  if (freq) collector.freq = DS.freq = Math.max(30, Math.min(120, Number(freq)));
  if (dbmpCfg && typeof dbmpCfg === 'object') {
    if (typeof dbmpCfg.enabled === 'boolean') { DBMP.enabled = dbmpCfg.enabled; dbmp.enabled = dbmpCfg.enabled; }
    if (dbmpCfg.base) DBMP.base = dbmp.base = String(dbmpCfg.base).replace(/\/+$/, '');
  }
  if ([collector.mode, collector.endpoint, collector.token].some((value, index) => value !== previous[index])) {
    collector.lastSync = null;
    collector.version = null;
  }
  persistSource();
  res.json({ ok: true, mode: collector.mode, freq: collector.freq, dbmp: DBMP });
});

// ---------- 设备操作（经跳板机 JumpServer MCP：配置备份/只读巡检） ----------
// 权限：exec/backup 需 ops.exec；config save/test 需 platform.config（GET config 登录即可，token 只回掩码）
app.use('/api/ops/exec', canOpsExec);
app.use('/api/ops/backup', canOpsExec);
app.use('/api/ops/config/save', canPlatformCfg);
app.use('/api/ops/config/test', canPlatformCfg);
const opsHandle = mountOps(app, { notifier });

// ---------- 资产管理（台账 + 加密凭据；数据 data/assets.json，密钥 data/cred.key 或 ITYW_CRED_KEY） ----------
const DATA_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const assetStore = new AssetStore(DATA_DIR);
mountAssets(app, { store: assetStore, mergedData, canWrite: canAssetWrite, canCheckout: requirePerm(userStore, 'asset.checkout'), getTicketByNumber: no => ticketStore.getByNumber(no) });

// ---------- AI 工具层（MCP Streamable HTTP，供 Open WebUI 等客户端调用） ----------
mountMcp(app, { collector, dbmp, ops: opsHandle, assets: assetStore });

// AI 助手前端配置：内嵌 Open WebUI 的地址（前端 iframe 用）。
// AI_ASSISTANT_URL 未设时前端按 http://<当前主机>:<AI_ASSISTANT_PORT 默认3001> 拼装
app.get('/api/ai/config', (req, res) => {
  res.json({
    enabled: (process.env.AI_ENABLED || '1') !== '0',
    url: process.env.AI_ASSISTANT_URL || '',
    port: Number(process.env.AI_ASSISTANT_PORT || 3001),
    mcpEndpoint: '/mcp',
  });
});

// ---------- AI agent（LangGraph 服务）代理：前端同源访问 /api/agent/* → AGENT_URL(默认 :8791) ----------
// 只做透传（含 SSE 流式不缓冲）；agent 服务不可达时回 503 JSON，前端据此显示配置指引。
const AGENT_URL = (process.env.AGENT_URL || 'http://127.0.0.1:8791').replace(/\/+$/, '');
async function proxyAgent(req, res, path) {
  const timeoutMs = { '/chat': 300_000, '/llm-test': 40_000 }[path] ?? 15_000;
  let upstream;
  try {
    upstream = await fetch(AGENT_URL + path, {
      method: req.method,
      headers: { 'Content-Type': 'application/json' },
      body: req.method === 'GET' ? undefined : JSON.stringify(req.body || {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    res.status(503).json({ ok: false, error: `agent 服务不可达（${AGENT_URL}）：${e.message || e}` });
    return;
  }
  const ct = upstream.headers.get('content-type') || 'application/json';
  if (ct.includes('text/event-stream')) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-Accel-Buffering', 'no'); // nginx 侧不缓冲 SSE
    res.flushHeaders?.();
    try {
      for await (const chunk of upstream.body) res.write(chunk);
    } catch { /* 客户端断开 */ }
    res.end();
    return;
  }
  res.status(upstream.status).type(ct).send(await upstream.text());
}
app.post('/api/agent/chat', (req, res) => proxyAgent(req, res, '/chat'));
app.post('/api/agent/reset', (req, res) => proxyAgent(req, res, '/reset'));
app.get('/api/agent/health', (req, res) => proxyAgent(req, res, '/health'));

// ---------- 告警 AI 诊断（上下文由平台真实数据组装 → agent /diagnose 单次补全） ----------
// 红线：只把真实采集到的告警/设备现值喂给模型；结果按 eventid 缓存（data/diagnoses.json），
// 事件状态或消息变化（sig 不匹配）时 GET 返回 stale 标记，前端提示重新诊断。
const DIAG_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'diagnoses.json');
let diagCache = {};
try { diagCache = JSON.parse(fs.readFileSync(DIAG_FILE, 'utf-8')); } catch { diagCache = {}; }
function saveDiagCache() {
  // 只留最近 500 条，防止无限增长
  const keep = Object.entries(diagCache).sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(0, 500);
  diagCache = Object.fromEntries(keep);
  try { fs.writeFileSync(DIAG_FILE, JSON.stringify(diagCache)); } catch (e) { console.error('[diag] 缓存保存失败:', e.message); }
}
function diagSig(ev) { return `${ev.status}|${ev.message}`; }
function buildDiagContext(ev) {
  const ds = collector.data;
  const ent = ds.hosts.find(h => h.hostid === ev.hostid) || ds.services.find(s => s.hostid === ev.hostid) || null;
  const fmt = t => t ? new Date(t).toISOString().replace('T', ' ').slice(0, 16) : null;
  const peer = ds.events
    .filter(x => x.hostid === ev.hostid && x.eventid !== ev.eventid)
    .sort((a, b) => b.clock - a.clock).slice(0, 8)
    .map(x => ({ message: x.message, severity: x.severity, status: x.status, at: fmt(x.clock) }));
  return {
    alarm: {
      message: ev.message, severity: ev.severity, status: ev.status,
      triggeredAt: fmt(ev.clock),
      recoveredAt: ev.rclock ? fmt(ev.rclock) : undefined,
      tags: ev.tags || [], noise: ev.noise || undefined,
    },
    device: ent ? {
      name: ent.name, ip: ent.ip || undefined, domain: ent.domain, group: ent.group || undefined,
      availability: ent.availability,
      cpu: ent.cpu ?? undefined, mem: ent.mem ?? undefined, disk: ent.disk ?? undefined,
      temp: ent.temp ?? undefined, ping: ent.ping ?? undefined, pingMs: ent.pingMs ?? undefined,
      pingLoss: ent.pingLoss ?? undefined, uptimeDays: ent.uptimeDays ?? undefined,
      activeProblems: ent.problems ?? 0,
    } : { note: '该告警在平台数据集中未找到对应设备实体（可能已移出监控）' },
    sameDeviceRecentEvents: peer,
  };
}
app.get('/api/ai/diagnosis/:eventid', guard, (req, res) => {
  const d = diagCache[req.params.eventid];
  if (!d) return res.json({ ok: true, diagnosis: null });
  const ev = collector.data.events.find(e => e.eventid === req.params.eventid);
  const stale = !ev || diagSig(ev) !== d.sig;
  res.json({ ok: true, diagnosis: { ...d, stale } });
});
app.post('/api/ai/diagnose', guard, async (req, res) => {
  const eventid = String(req.body?.eventid || '');
  const force = !!req.body?.force;
  const ev = collector.data.events.find(e => e.eventid === eventid);
  if (!ev) return res.status(404).json({ ok: false, error: '告警不在当前数据集中（可能已过期滚出窗口）' });
  const sig = diagSig(ev);
  if (!force && diagCache[eventid] && diagCache[eventid].sig === sig) {
    return res.json({ ok: true, diagnosis: { ...diagCache[eventid], stale: false }, cached: true });
  }
  const context = buildDiagContext(ev);
  let upstream;
  try {
    upstream = await fetch(AGENT_URL + '/diagnose', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ context }),
      signal: AbortSignal.timeout(120_000), // 单次补全：给足模型时间（proxyAgent 默认 15s 不够）
    });
  } catch (e) {
    return res.status(503).json({ ok: false, error: `agent 服务不可达（${AGENT_URL}）：${e.message || e}` });
  }
  const j = await upstream.json().catch(() => null);
  if (!upstream.ok || !j?.ok) {
    return res.status(upstream.status || 502).json({ ok: false, error: j?.error || `agent -> ${upstream.status}` });
  }
  const rec = { at: Date.now(), sig, model: j.model || '', parse: j.parse || 'json', diagnosis: j.diagnosis };
  diagCache[eventid] = rec;
  saveDiagCache();
  res.json({ ok: true, diagnosis: { ...rec, stale: false } });
});
// 模型配置（界面可配，agent 保存即生效）：读取回显掩码；保存/测试需 platform.config 权限
app.get('/api/agent/llm-settings', (req, res) => proxyAgent(req, res, '/llm-settings'));
app.post('/api/agent/llm-settings', canPlatformCfg, (req, res) => proxyAgent(req, res, '/llm-settings'));
app.post('/api/agent/llm-test', canPlatformCfg, (req, res) => proxyAgent(req, res, '/llm-test'));

// ---------- 系统管理（角色数据来自真实 userStore；审计日志=认证审计+资产审计内存尾） ----------
app.get('/api/system', (req, res) => {
  res.json({
    roles: userStore.roles.map(r => ({ role: r.id, label: r.label, builtin: r.builtin, perms: r.perms })),
    users: { total: userStore.users.length, local: userStore.users.filter(u => u.source === 'local').length, ad: userStore.users.filter(u => u.source === 'ad').length },
    ad: { enabled: userStore.adConfig.enabled, url: userStore.adConfig.url || '(未配置)' },
    // 组件状态速览（概览页用；凭据不出接口，只回布尔）
    mailReady: !!notifier.cfg.mail?.host && !!notifier.cfg.mail?.user,
    notifyEnabled: !!notifier.cfg.enabled,
    auditLog: readAuditTail(),
  });
});
// 合并最近认证/资产审计（各取尾部若干条，按时间倒序）
function readAuditTail() {
  const tail = (file, n) => {
    try {
      const lines = fs.readFileSync(file, 'utf-8').split('\n').filter(Boolean);
      return lines.slice(-n).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    } catch { return []; }
  };
  const auth = tail(path.join(DATA_DIR_EARLY, 'auth_audit.jsonl'), 15)
    .map(r => ({ at: r.at, user: `${r.by || r.user}(${r.role || ''})`, action: r.action }));
  const asset = tail(path.join(DATA_DIR_EARLY, 'asset_audit.jsonl'), 10)
    .map(r => ({ at: r.at, user: `${r.by || 'ui'}`, action: `资产:${r.action} ${r.asset || ''}` }));
  return [...auth, ...asset].sort((a, b) => b.at - a.at).slice(0, 20);
}

// ---------- 启动 ----------
async function main() {
  await collector.sync();
  incidentWorkflow.observeRecovery();
  dbmp.sync().then(r => console.log(`[ityw-server] dbmp(zCloud) 采集: ${r.ok ? `ok 实例=${r.instances ?? 0}` : `失败: ${r.error}`}`)).catch(() => {});
  setInterval(() => collector.sync().then(r => {
    if (r.ok) incidentWorkflow.observeRecovery();
    // 每轮采集后对活动告警差分推送（首轮只建基线不补发；失败不影响采集主链路）
    if (r?.ok && collector.dataset) notifier.diffAndSend(collector.dataset.events, evHostName).catch(() => {});
  }).catch(() => {}), collector.freq * 1000);
  setInterval(() => dbmp.sync().catch(() => {}), Math.max(collector.freq, 60) * 1000);
  app.listen(PORT, () => console.log(`[ityw-server] http://localhost:${PORT}  dataSource=${DS.mode} dbmp=${DBMP.enabled ? DBMP.base : 'off'} notify=${notifier.cfg.enabled ? notifier.cfg.channels.filter(c => c.enabled).length + '通道' : 'off'}`));
}
main();
