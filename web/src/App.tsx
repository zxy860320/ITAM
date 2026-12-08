import React from 'react';
import { api, usePoll } from './api';
import { useNow } from './components/common';
import Dashboard from './pages/Dashboard';
import ServerPage from './pages/ServerPage';
import NetworkPage from './pages/NetworkPage';
import WirelessPage from './pages/WirelessPage';
import DatabasePage from './pages/DatabasePage';
import ServicePage from './pages/ServicePage';
import TopologyPage from './pages/TopologyPage';
import TopologyFullPage from './pages/TopologyFullPage';
import LinkReviewPage from './pages/LinkReviewPage';
import FlowPathPage from './pages/FlowPathPage';
import SourcePage from './pages/SourcePage';
import NotifyPage from './pages/NotifyPage';
import OpsPage from './pages/OpsPage';
import AssetPage from './pages/AssetPage';
import AssistantPage, { AgentChat, clearAssistantSession } from './pages/AssistantPage';
import WorkbenchPage from './pages/WorkbenchPage';
import AlertList from './components/AlertList';
import IncidentPage from './pages/IncidentPage';

const ROLE_MODULES: Record<string, string[]> = {
  'duty-operator': ['dashboard', 'server', 'database', 'network', 'wlan', 'service', 'tickets'],
  'network-engineer': ['network', 'wlan', 'topology', 'link-review', 'flow-path', 'ops', 'assets', 'tickets'],
  dba: ['database', 'tickets', 'assets'],
  'ops-supervisor': ['dashboard', 'server', 'database', 'network', 'service', 'tickets', 'assets', 'system'],
  'desktop-support': ['tickets', 'assets'],
};
import SystemOverviewPage from './pages/system/SystemOverviewPage';
import SystemMailPage from './pages/system/SystemMailPage';
import SystemPermsPage from './pages/system/SystemPermsPage';
import SystemAuditPage from './pages/system/SystemAuditPage';
import UsersPage from './pages/UsersPage';
import TicketPage from './pages/TicketPage';
import TicketConfirmPage from './pages/TicketConfirmPage';
import LoginPage from './pages/LoginPage';

type NavItem = { key: string; label: string; color?: string; module?: string; perm?: string };
const NAV: { key: string; label: string; items: NavItem[] }[] = [
  { key: 'work', label: '工作台', items: [
    { key: 'workbench', label: '我的工作台' },
    { key: 'incidents', label: '待办与告警处置' },
    { key: 'tickets', label: '工单工作台' },
    { key: 'assistant', label: 'AI 助手' },
  ]},
  { key: 'monitor', label: '监控与告警', items: [
    { key: 'dashboard', label: '监控大屏' },
    { key: 'alerts', label: '告警信息' },
    { key: 'server', label: '服务器监控', color: 'var(--dom-server)' },
    { key: 'database', label: '数据库监控', color: 'var(--dom-database)' },
    { key: 'network', label: '网络设备监控', color: 'var(--dom-network)' },
    { key: 'wlan', label: '无线网络监控', color: 'var(--dom-wlan)' },
    { key: 'service', label: '服务监控', color: 'var(--dom-service)' },
  ]},
  { key: 'topology', label: '网络拓扑', items: [
    { key: 'topology-published', label: '已发布拓扑' },
    { key: 'topology', label: '拓扑总览' },
    { key: 'link-review', label: '链路审核' },
    { key: 'flow-path', label: '流量路径走势' },
  ]},
  { key: 'resources', label: '资产与设备', items: [
    { key: 'assets', label: '资产管理' },
    { key: 'ops', label: '设备操作与备份' },
  ]},
  { key: 'system', label: '系统管理', items: [
    { key: 'system', label: '运行概览' },
    { key: 'source', label: '监控源对接' },
    { key: 'notify', label: '告警出口' },
    { key: 'system-mail', label: '邮件服务', module: 'system' },
    { key: 'system-perms', label: '权限与账号', module: 'system' },
    { key: 'users', label: '用户管理', perm: 'user.manage' },
    { key: 'system-audit', label: '审计日志', module: 'system' },
  ]},
];

function NavGroup({ group, currentRoute, summary }: {
  group: typeof NAV[number];
  currentRoute: string;
  summary: { domains: { domain: string; critical: number; warning: number }[] } | null;
}) {
  const selected = currentRoute === 'topology-full' ? 'topology' : currentRoute;
  const active = group.items.some(item => item.key === selected);
  const [open, setOpen] = React.useState(active);
  React.useEffect(() => {
    if (active) setOpen(true);
  }, [active, selected]);
  const id = 'sidebar-group-' + group.key;

  return (
    <section className="sidebar-group">
      <button type="button" className={`sidebar-group-button${active ? ' contains-active' : ''}`}
        aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>
        {group.label}<span className="sidebar-chevron" aria-hidden="true" />
      </button>
      <div id={id} className="sidebar-group-links" hidden={!open}>
        {group.items.map(item => {
          const metric = summary?.domains.find(domain => domain.domain === item.key);
          const count = metric ? metric.critical + metric.warning : 0;
          const current = selected === item.key;
          return <a key={item.key} className={`nav-item sidebar-page${current ? ' active' : ''}`}
            aria-current={current ? 'page' : undefined} href={'#/' + item.key}>
            {item.color && <i className="dom-dot" style={{ background: item.color }} />}
            {item.label}
            {count > 0 && <span className="nav-badge">{count}</span>}
          </a>;
        })}
      </div>
    </section>
  );
}

const PAGES: Record<string, [React.FC<any>, string]> = {
  alerts: [() => <AlertList />, '告警信息'],
  incidents: [IncidentPage, '我的待办与告警处置'],
  workbench: [WorkbenchPage, '我的工作台'],
  dashboard: [Dashboard, '监控大屏'],
  server: [ServerPage, '服务器监控'],
  database: [DatabasePage, '数据库监控'],
  network: [NetworkPage, '网络设备监控'],
  wlan: [WirelessPage, '无线网络监控'],
  'topology-published': [() => <iframe title="已发布拓扑" src="./topology-editor.html?view=1" style={{ width: '100%', height: 'calc(100vh - 100px)', border: 0 }} />, '已发布拓扑'],
  topology: [TopologyPage, '网络拓扑'],
  'topology-full': [TopologyFullPage, '网络架构全览'],
  'link-review': [LinkReviewPage, '链路审核'],
  'flow-path': [FlowPathPage, '流量路径走势'],
  service: [ServicePage, '服务监控'],
  source: [SourcePage, '监控源对接'],
  notify: [NotifyPage, '告警出口'],
  ops: [OpsPage, '设备操作'],
  assets: [AssetPage, '资产管理'],
  assistant: [AssistantPage, 'AI 助手'],
  system: [SystemOverviewPage, '系统管理 / 运行概览'],
  'system-mail': [SystemMailPage, '系统管理 / 邮件服务'],
  'system-perms': [SystemPermsPage, '系统管理 / 权限与账号'],
  'system-audit': [SystemAuditPage, '系统管理 / 审计日志'],
  users: [UsersPage, '用户管理'],
  tickets: [TicketPage, '工单工作台'],
};

function useHashRoute() {
  const [hash, setHash] = React.useState(location.hash || '#/workbench');
  React.useEffect(() => {
    const f = () => setHash(location.hash || '#/workbench');
    location.hash = hash;
    window.addEventListener('hashchange', f);
    return () => window.removeEventListener('hashchange', f);
  }, []);
  return hash;
}

export default function App() {
  const hash = useHashRoute();
  const route = hash.replace(/^#\//, '').split('?')[0] || 'workbench';

  // 规则：所有 Hook 必须在条件分支之前无条件调用
  const { data: sum } = usePoll(api.summary, 20000);
  const now = useNow();
  const p = (n: number) => String(n).padStart(2, '0');
  /* 侧栏可折叠（偏好存 localStorage）：拓扑等宽画布页面可临时收起菜单 */
  const [navCollapsed, setNavCollapsed] = React.useState(() => localStorage.getItem('uocp.nav.collapsed') === '1');
  const toggleNav = () => setNavCollapsed(v => { localStorage.setItem('uocp.nav.collapsed', v ? '0' : '1'); return !v; });

  // ---------- 登录门禁（除大屏外全站需登录）：UI 门禁 + 顶栏用户区 ----------
  const [auth, setAuth] = React.useState<any | null | undefined>(undefined); // undefined=检查中，null=未登录
  const [assistantOpen, setAssistantOpen] = React.useState(false);
  const [userMenu, setUserMenu] = React.useState(false);
  React.useEffect(() => { api.me().then(setAuth).catch(() => setAuth(null)); }, []);
  const doLogout = async () => {
    try { await api.logout(); } catch { /* 会话可能已失效 */ }
    clearAssistantSession();
    setAssistantOpen(false);
    setAuth(null); setUserMenu(false);
  };
  const changePassword = async () => {
    const pw = window.prompt('输入新密码（至少 6 位）：');
    if (pw == null) return;
    try { await api.changePassword(pw); alert('密码已修改'); }
    catch (e: any) { alert(`修改失败：${e.message}`); }
    setUserMenu(false);
  };

  // 大屏模式：无侧栏，流式铺满视口、自适应任意屏幕尺寸（免登录）
  if (route === 'dashboard') return <Dashboard />;

  // 工单确认页：邮件收件人免登录（token 承载一次性确认能力）
  if (route === 'ticket-confirm') return <TicketConfirmPage hash={hash} />;

  // 其余页面：未登录先过登录页
  if (auth === undefined) return <div className="login-wrap"><div className="login-card" style={{ textAlign: 'center', color: 'var(--text-3)' }}>正在检查登录状态…</div></div>;
  if (auth === null) return <LoginPage onLoggedIn={who => { location.hash = '#/workbench'; setAuth(who); }} />;

  const roleModules = ROLE_MODULES[auth.role?.id || auth.user?.role];
  const perms: string[] = auth.perms || [];
  const rolePages = roleModules && new Set([
    'workbench', 'assistant', 'incidents', 'topology-published', ...roleModules,
    ...(perms.includes('incident.dispatch') ? ['alerts'] : []),
  ]);
  const visibleNav = NAV.map(group => ({
    ...group,
    items: group.items.filter(item =>
      (!rolePages || rolePages.has(item.module || item.key)) &&
      (!item.perm || perms.includes(item.perm)) &&
      (item.key !== 'incidents' || perms.includes('incident.dispatch') || perms.includes('incident.handle'))),
  })).filter(group => group.items.length);
  const modules = visibleNav.flatMap(group => group.items);
  const allowedRoutes = new Set(modules.map(item => item.key));
  if (allowedRoutes.has('topology')) allowedRoutes.add('topology-full');
  const currentRoute = allowedRoutes.has(route) ? route : 'workbench';
  const [Page, title] = PAGES[currentRoute];

  return (
    <div className="app-shell">
      {!navCollapsed && (
        <aside className="sidebar">
          <div className="brand">
            <div className="brand-name">IT运维监控平台</div>
            <div className="brand-sub">ZABBIX 7.2 · OPS CONSOLE</div>
          </div>
          <nav className="sidebar-navigation" aria-label="主导航">
            {visibleNav.map(group => <NavGroup key={group.key} group={group} currentRoute={currentRoute} summary={sum} />)}
          </nav>
          <div className="sidebar-foot">
            <span className="dot-live" />采集器运行中 · {sum?.collector?.freq ?? 60}s
          </div>
        </aside>
      )}
      <div className="main-area">
        <header className="topbar">
          <button className="nav-toggle" title={navCollapsed ? '展开菜单' : '收起菜单'}
            onClick={toggleNav}>{navCollapsed ? '☰ 菜单' : '☰'}</button>
          <span className="crumb">控制台 / {title}</span>
          <div className="spacer" />
          {sum && (
            <span className="sync-meta">
              SYNC #{sum.collector.syncCount} · {new Date(sum.collector.lastSync).toLocaleTimeString('zh-CN')}
              {' '}· {sum.totals.problemsActive} 活动告警
            </span>
          )}
          {currentRoute !== 'assistant' && <button className="btn" aria-expanded={assistantOpen}
            onClick={() => setAssistantOpen(open => !open)}>AI 助手</button>}
          <span className="clock">{now.getFullYear()}-{p(now.getMonth() + 1)}-{p(now.getDate())} {p(now.getHours())}:{p(now.getMinutes())}:{p(now.getSeconds())}</span>
          <div className="user-chip">
            <span>{auth.user?.displayName || auth.user?.username}</span>
            <span className="urole">{auth.role?.label || auth.user?.role}{auth.user?.source === 'ad' ? ' · AD' : ''}</span>
            <button className="btn" style={{ padding: '4px 8px' }} onClick={() => setUserMenu(v => !v)}>▾</button>
            {userMenu && (
              <div className="user-menu">
                {auth.user?.source === 'local' && <button onClick={changePassword}>修改密码</button>}
                <button onClick={doLogout}>退出登录</button>
              </div>
            )}
          </div>
        </header>
        <div className="page-scroll">
          <Page key={hash} summary={sum} auth={auth} modules={modules} />
        </div>
        {assistantOpen && currentRoute !== 'assistant' && (
          <aside className="workbench-assistant" aria-label="AI 助手">
            <div className="workbench-assistant-head">
              <strong>AI 助手</strong>
              <a href="#/assistant">打开完整页面</a>
              <button className="btn" onClick={() => setAssistantOpen(false)}>关闭</button>
            </div>
            <AgentChat context={title} canConfigure={false} />
          </aside>
        )}
      </div>
    </div>
  );
}
