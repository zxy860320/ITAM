import fs from 'node:fs';
import path from 'node:path';

const icons = new Set(['switch', 'core', 'firewall', 'behavior', 'controller', 'ap']);
const relations = new Set(['上联', '同层互联', '旁挂', '串联']);
const shortText = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max;
const idValid = id => Number.isSafeInteger(id) && id > 0;

export function mountPublishedTopology(app, { dataDir, canPublish }) {
  const file = path.join(dataDir, 'published-topology.json');
  function read() {
    if (!fs.existsSync(file)) return { revision: 0, nodes: [], links: [] };
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }

  app.get('/api/published-topology', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(read());
  });

  app.post('/api/published-topology', canPublish, (req, res) => {
    const { revision, nodes, links } = req.body || {};
    if (!Array.isArray(nodes) || !nodes.length || nodes.length > 500 || !Array.isArray(links) || links.length > 2000) {
      return res.status(400).json({ error: '发布图至少需要一台设备，最多 500 台设备、2000 条连线' });
    }
    const ids = new Set();
    for (const node of nodes) {
      if (!node || !idValid(node.id) || ids.has(node.id) || !shortText(node.name, 200) ||
          !Number.isFinite(node.x) || node.x < -100000 || node.x > 100000 ||
          !Number.isFinite(node.y) || node.y < 0 || node.y > 100000) {
        return res.status(400).json({ error: '设备编号、名称或位置无效' });
      }
      ids.add(node.id);
    }
    for (const link of links) {
      if (!link || link.a === link.b || !ids.has(link.a) || !ids.has(link.b) ||
          !shortText(link.portA, 160) || !shortText(link.portB, 160) || !relations.has(link.relation)) {
        return res.status(400).json({ error: '连线设备、端口或关系无效' });
      }
    }
    const current = read();
    if (!Number.isInteger(revision) || revision !== current.revision) {
      return res.status(409).json({ error: '其他人已发布新版本，请先重新载入已发布拓扑' });
    }
    const next = {
      revision: revision + 1,
      publishedAt: Date.now(),
      publishedBy: req.auth.user.displayName || req.auth.user.username,
      nodes: nodes.map(({ id, name, type, ip, icon, x, y }) => ({
        id, name: name.trim(), x, y, type: icons.has(type) ? type : '',
        ip: shortText(ip, 80) ? ip.trim() : '',
        icon: icons.has(icon) ? icon : '',
      })),
      links: links.map(({ a, b, portA, portB, relation, evidence }) => ({
        a, b, portA: portA.trim(), portB: portB.trim(), relation,
        evidence: ['confirmed', 'half'].includes(evidence) ? evidence : '',
      })),
    };
    fs.writeFileSync(file + '.tmp', JSON.stringify(next, null, 2));
    fs.renameSync(file + '.tmp', file);
    res.json(next);
  });
}
