// 资产管理 API：台账 CRUD + 凭据（加密存储）。
// 红线：所有响应永不含密码（enc 或明文）；明文仅 /cred/reveal 且必审计。
// 权限：写路由挂 canWrite（perm=asset.write，由 server.js 注入）。
export function mountAssets(app, { store, mergedData, canWrite, canCheckout, getTicketByNumber }) {
  app.get('/api/assets/stats', (req, res) => res.json(store.stats()));

  app.get('/api/assets', (req, res) => {
    res.json(store.list({ type: req.query.type, status: req.query.status, q: req.query.q, sort: req.query.sort, dir: req.query.dir, page: req.query.page, size: req.query.size }));
  });

  app.get('/api/assets/:id', (req, res) => {
    const v = store.get(req.params.id);
    if (!v) return res.status(404).json({ error: '资产不存在' });
    res.json(v);
  });

  app.post('/api/assets/checkout', canCheckout, (req, res) => {
    const { id, action, owner, ticketNo } = req.body || {};
    const no = typeof ticketNo === 'string' ? ticketNo.trim() : '';
    if (no && !getTicketByNumber(no)) return res.status(400).json({ error: '关联工单不存在' });
    const result = store.checkout({ id, action, owner, ticketNo: no }, req.auth.user.username);
    if (result.error) return res.status(400).json(result);
    res.json(result);
  });

  app.post('/api/assets/save', canWrite, (req, res) => {
    const r = store.save(req.body || {});
    if (r.error) return res.status(400).json(r);
    res.json(r);
  });

  app.post('/api/assets/delete', canWrite, (req, res) => {
    const r = store.remove(req.body?.id);
    if (r.error) return res.status(400).json(r);
    res.json(r);
  });

  app.post('/api/assets/cred/delete', canWrite, (req, res) => {
    const r = store.deleteCred(req.body?.assetId, req.body?.credId);
    if (r.error) return res.status(400).json(r);
    res.json(r);
  });

  // 查看凭据明文：显式操作 + 服务端审计（asset_audit.jsonl）
  app.post('/api/assets/cred/reveal', canWrite, (req, res) => {
    const r = store.revealCred(req.body?.assetId, req.body?.credId);
    if (r.error) return res.status(400).json(r);
    res.json(r);
  });

  // 一键导入监控面资产（Zabbix + dbmp 实体），按 IP 去重
  app.post('/api/assets/import-monitor', canWrite, (req, res) => {
    const ds = mergedData();
    if (!ds) return res.status(503).json({ error: 'collector syncing, retry' });
    const entities = ds.hosts.map(h => ({
      hostid: h.hostid, name: h.name, ip: h.ip, domain: h.domain, label: h.label, model: h.model, os: h.os,
    }));
    res.json(store.importFromMonitor(entities));
  });
}
