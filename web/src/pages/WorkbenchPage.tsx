import React from 'react';
import { api, topoApi, usePoll } from '../api';
import './workbench.css';

type ModuleLink = { key: string; label: string };
type QueueItem = { id: string; title: string; detail: string };
type Queue = { total: number; items: QueueItem[] };
type Panel = { title: string; module: string; load: () => Promise<Queue> };

const events = (domain?: string): Panel => ({
  title: '活动告警', module: domain || 'dashboard',
  load: async () => {
    const { rows, total } = await api.events({ domain, status: 'ongoing', size: 6 });
    return { total, items: rows.map((event: any) => ({
      id: event.eventid, title: event.message, detail: event.severity,
    })) };
  },
});

const tickets: Panel = {
  title: '待确认工单', module: 'tickets',
  load: async () => {
    const { data, total } = await api.tickets({ status: 'pending', size: 6 });
    return { total, items: data.map((ticket: any) => ({
      id: ticket.id, title: ticket.title, detail: ticket.no,
    })) };
  },
};

const inventory: Panel = {
  title: '闲置电脑终端', module: 'assets',
  load: async () => {
    const { rows, total } = await api.assets({ type: 'pc', status: 'spare', size: 6 });
    return { total, items: rows.map((asset: any) => ({
      id: asset.id, title: asset.name, detail: asset.location || asset.model,
    })) };
  },
};

const links: Panel = {
  title: '待审核链路', module: 'link-review',
  load: async () => {
    const { data, meta } = await topoApi.pending({ size: 6 });
    return { total: meta.total, items: data.map((link: any) => ({
      id: String(link.link_id), title: [link.a?.name, link.b?.name].filter(Boolean).join(' ↔ ') || '链路 ' + link.link_id,
      detail: link.source,
    })) };
  },
};

const platform: Panel = {
  title: '平台运行状态', module: 'system',
  load: async () => {
    const health = await api.monitorHealth();
    const sources = [['Zabbix', health.zabbix], ['DBMP', health.dbmp]] as const;
    return { total: sources.filter(([, source]) => source.enabled && source.failed).length,
      items: sources.map(([name, source]) => ({
        id: name, title: name,
        detail: !source.enabled ? '未启用' : [
          source.failed ? '采集失败' : source.lastSuccess ? '采集正常' : '等待首次采集',
          source.lastSuccess ? new Date(source.lastSuccess).toLocaleString('zh-CN') : '',
        ].filter(Boolean).join(' · '),
      })),
    };
  },
};

const panels: Record<string, Panel[]> = {
  admin: [platform, tickets],
  'desktop-support': [tickets, inventory],
  'network-engineer': [events('network'), links],
  dba: [events('database'), tickets],
  'ops-supervisor': [tickets, events()],
  'duty-operator': [events(), tickets],
};

function WorkQueue({ panel }: { panel: Panel }) {
  const { data, err } = usePoll(panel.load, 20000);
  return (
    <section className="card workbench-queue">
      <div className="workbench-queue-head">
        <h2>{panel.title} {data && <span className="mono">{data.total}</span>}</h2>
        <a href={'#/' + panel.module}>查看全部 ›</a>
      </div>
      {err ? <p role="status">暂时无法读取。<a href={'#/' + panel.module}>打开模块</a></p> :
        !data ? <p>正在加载…</p> :
        !data.items.length ? <p>暂无记录</p> :
        <ul>{data.items.map(item => (
          <li key={item.id}><span>{item.title}</span><span className="mono">{item.detail}</span></li>
        ))}</ul>}
    </section>
  );
}

export default function WorkbenchPage({ auth, modules }: {
  auth: { role?: { id: string; label: string }; user?: { role: string } };
  modules: ModuleLink[];
}) {
  const role = auth.role?.id || auth.user?.role || 'viewer';
  const allowedKeys = new Set(modules.map(module => module.key));
  const queues = (panels[role] || [events(), tickets]).filter(panel => allowedKeys.has(panel.module));

  return (
    <div className="workbench">
      <header className="workbench-heading">
        <h1>我的工作台</h1><span>{auth.role?.label}</span>
      </header>
      <nav className="workbench-modules" aria-label="工作台快捷入口">
        {modules.filter(module => ['incidents', 'tickets', 'assets', 'network', 'database', 'topology', 'source', 'notify', 'system'].includes(module.key))
          .map(module => <a className="card" key={module.key} href={'#/' + module.key}>{module.label}<span aria-hidden="true">›</span></a>)}
      </nav>
      <div className="workbench-grid">{queues.map(panel => <WorkQueue key={panel.title} panel={panel} />)}</div>
    </div>
  );
}
