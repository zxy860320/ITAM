import { api, topoApi } from './src/api';

const $ = id => document.getElementById(id);
const stage = $('stage');
const canvas = stage.querySelector('canvas');
const ctx = canvas.getContext('2d');
const viewport = stage.parentElement;
const minWidth = 2800;
const minHeight = 1800;
const growth = 400;
const maxCoordinate = 100000;
let stageLeft = 0;
let stageWidth = minWidth;
let stageHeight = minHeight;

function expandCanvasTo(right, bottom, left = stageLeft) {
  const nextLeft = Math.max(-maxCoordinate - growth, Math.min(stageLeft, Math.floor(left / growth) * growth));
  const leftGrowth = stageLeft - nextLeft;
  const width = Math.min(maxCoordinate + growth, Math.max(stageLeft + stageWidth, Math.ceil(right / growth) * growth)) - nextLeft;
  const height = Math.min(maxCoordinate + growth, Math.max(stageHeight, Math.ceil(bottom / growth) * growth));
  if (width === stageWidth && height === stageHeight) return;
  stageLeft = nextLeft;
  stageWidth = width;
  stageHeight = height;
  stage.style.width = width + 'px';
  stage.style.height = height + 'px';
  const scale = Math.min(1, 4096 / Math.max(width, height));
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  viewport.scrollLeft += leftGrowth;
  if (leftGrowth) {
    for (const element of stage.querySelectorAll('.device, .branch-toggle')) {
      element.style.left = (Number.parseFloat(element.style.left) + leftGrowth) + 'px';
    }
  }
  draw(false);
}
const nodeWidth = 152;
const nodeHeight = 84;
const grid = 20;
const selection = new Set();
const collapsed = new Set();
let visibleIds = new Set();
let dragGroup = null;
const storageKey = 'ityw.manualTopology.v1';
const deviceMap = new Map();
let discovered = [];
let selected = null;
let model = { nodes: [], links: [] };
let revision = 0;
let canEdit = false;
let readyToPublish = false;
const viewOnly = new URLSearchParams(location.search).get('view') === '1';
$('status').textContent = '正在读取已发布拓扑…';

const nameOf = id => deviceMap.get(id)?.display_name || model.nodes.find(n => n.id === id)?.name || String(id);

const snap = value => $('snap').checked ? Math.round(value / grid) * grid : value;

function add(id, x = 24, y = 24) {
  if (!canEdit) return;
  const device = deviceMap.get(id);
  if (!device && !model.nodes.some(n => n.id === id)) return;
  const node = model.nodes.find(n => n.id === id);
  const point = {
    x: Math.max(-maxCoordinate, Math.min(snap(x), maxCoordinate)),
    y: Math.max(0, Math.min(snap(y), maxCoordinate)),
  };
  if (node) Object.assign(node, point);
  else model.nodes.push({ id, name: device.display_name, type: device.node_type, ip: device.mgmt_ip, ...point });
  expandCanvasTo(point.x + nodeWidth + 160, point.y + nodeHeight + 160, point.x - 160);
  select(id);
}

function iconType(node, current) {
  if (node.icon) return node.icon;
  const type = String(current?.node_type || node.type || '').toLowerCase();
  const name = nameOf(node.id);
  if (/深信服|sangfor|上网行为管理/i.test(name)) return 'behavior';
  if (/无线控制器|wireless controller|wlan[-_ ]?ac|WX3540/i.test(name)) return 'controller';
  if (/防火墙|firewall|(?:^|[-_ ])(?:FW|USG)(?=[0-9A-Z]*(?:$|[-_. ]))/i.test(name) || ['firewall','fw'].includes(type)) return 'firewall';
  if (/无线接入点|(?:^|[-_ ])AP(?=$|[-_ 0-9])/i.test(name) || ['ap','access_point','wireless_ap'].includes(type)) return 'ap';
  if (/核心|汇聚|(?:^|[-_ ])(?:CORE|COR|AGG|DSW)(?=$|[-_ 0-9])/i.test(name) && type === 'switch') return 'core';
  return type;
}

function linkPoints(a, b, lane) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const length = Math.hypot(dx, dy);
  if (!length) return null;
  const ux = dx / length, uy = dy / length;
  const offset = Math.max(-16, Math.min(16, lane));
  const ox = -uy * offset, oy = ux * offset;
  // The icon is a 46 px square centered within the device button.
  const half = 23;
  const inset = (x, y) => Math.min(
    ux ? (half - Math.sign(ux) * x) / Math.abs(ux) : Infinity,
    uy ? (half - Math.sign(uy) * y) / Math.abs(uy) : Infinity,
  );
  const start = inset(ox, oy), end = inset(-ox, -oy);
  if (start + end >= length) return null;
  return [
    [a.x + 76 + ox + ux * start, a.y + 26 + oy + uy * start],
    [b.x + 76 + ox - ux * end, b.y + 26 + oy - uy * end],
  ];
}

function branchView(nodes, links, folded) {
  const children = new Map([...nodes.keys()].map(id => [id, new Set()]));
  const hasParent = new Set();
  for (const link of links) {
    if (!['上联', '串联'].includes(link.relation)) continue;
    const a = nodes.get(link.a), b = nodes.get(link.b);
    if (!a || !b || Math.abs(a.y - b.y) < 40) continue;
    const [upper, lower] = a.y < b.y ? [a, b] : [b, a];
    children.get(upper.id).add(lower.id);
    hasParent.add(lower.id);
  }
  const queue = [...nodes.keys()].filter(id => !hasParent.has(id));
  const visible = new Set(queue);
  for (let index = 0; index < queue.length; index++) {
    const id = queue[index];
    if (folded.has(id)) continue;
    for (const child of children.get(id)) {
      if (visible.has(child)) continue;
      visible.add(child);
      queue.push(child);
    }
  }
  return { children, visible };
}

function toggleBranch(id) {
  if (collapsed.has(id)) collapsed.delete(id);
  else collapsed.add(id);
  draw();
  stage.querySelector('[data-branch-id="' + id + '"]')?.focus();
}

function draw(renderDevices = true) {
  if (renderDevices) stage.querySelectorAll('.device, .branch-toggle').forEach(el => el.remove());
  const scaleX = canvas.width / stageWidth;
  ctx.setTransform(scaleX, 0, 0, canvas.height / stageHeight, -stageLeft * scaleX, 0);
  ctx.clearRect(stageLeft, 0, stageWidth, stageHeight);
  const nodes = new Map(model.nodes.map(node => [node.id, node]));
  const { children, visible } = branchView(nodes, model.links, collapsed);
  visibleIds = visible;
  const selectionChanged = [...selection].some(id => !visible.has(id));
  if (selectionChanged) {
    for (const id of selection) if (!visible.has(id)) selection.delete(id);
    if (!visible.has(selected)) selected = [...selection].at(-1) ?? null;
    updateSelectionControls();
    renderLinks();
  }
  const pairs = new Map();
  for (const link of model.links) {
    if (!visible.has(link.a) || !visible.has(link.b)) continue;
    if (['上联', '串联'].includes(link.relation) &&
        ((collapsed.has(link.a) && children.get(link.a)?.has(link.b)) ||
         (collapsed.has(link.b) && children.get(link.b)?.has(link.a)))) continue;
    const key = link.a < link.b ? link.a + ':' + link.b : link.b + ':' + link.a;
    if (!pairs.has(key)) pairs.set(key, []);
    pairs.get(key).push(link);
  }
  ctx.lineWidth = 1.5;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const links of pairs.values()) {
    links.forEach((link, index) => {
      const a = nodes.get(Math.min(link.a, link.b)), b = nodes.get(Math.max(link.a, link.b));
      if (!a || !b) return;
      const step = Math.min(7, 32 / Math.max(1, links.length - 1));
      const points = linkPoints(a, b, (index - (links.length - 1) / 2) * step);
      if (!points) return;
      const focused = selection.has(link.a) || selection.has(link.b);
      ctx.globalAlpha = !selection.size || focused ? 1 : 0.24;
      ctx.lineWidth = selection.size && focused ? 2.5 : 1.5;
      ctx.strokeStyle = link.relation === '旁挂' ? '#087467' : '#4b6b96';
      ctx.setLineDash(link.evidence === 'confirmed' ? [] : [5, 4]);
      ctx.beginPath();
      ctx.moveTo(...points[0]);
      ctx.lineTo(...points[1]);
      ctx.stroke();
    });
  }
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
  if (!renderDevices) return;
  for (const node of model.nodes) {
    if (!visible.has(node.id)) continue;
    const current = deviceMap.get(node.id);
    const btn = document.createElement('button');
    btn.className = 'device';
    btn.draggable = canEdit;
    btn.style.left = node.x - stageLeft + 'px';
    btn.style.top = node.y + 'px';
    btn.setAttribute('aria-pressed', String(selection.has(node.id)));
    btn.ondragstart = event => {
      const bounds = stage.getBoundingClientRect();
      const members = selection.has(node.id) ? model.nodes.filter(item => selection.has(item.id)) : [node];
      dragGroup = { members, x: event.clientX - bounds.left + stageLeft, y: event.clientY - bounds.top, anchor: node };
      event.dataTransfer.setData('text/plain', String(node.id));
      event.dataTransfer.effectAllowed = 'move';
    };
    btn.ondragend = () => { dragGroup = null; };
    btn.onclick = event => {
      if (canEdit && (event.shiftKey || event.ctrlKey || event.metaKey)) {
        if (selection.has(node.id)) selection.delete(node.id);
        else selection.add(node.id);
        select(selection.has(node.id) ? node.id : [...selection].at(-1) ?? null, true);
      } else select(node.id);
    };
    const type = iconType(node, current);
    if (['switch', 'core', 'firewall', 'behavior', 'controller', 'ap'].includes(type)) {
      const img = document.createElement('img');
      img.src = './topology-icons/' + type + '.svg';
      img.alt = '';
      btn.append(img);
    } else {
      const icon = document.createElement('small');
      icon.className = 'device-symbol';
      icon.textContent = type || '设备';
      btn.append(icon);
    }
    const label = document.createElement('span');
    label.className = 'device-label';
    label.textContent = nameOf(node.id);
    const ip = document.createElement('small');
    ip.textContent = current?.mgmt_ip || node.ip || '管理地址未知';
    label.append(ip);
    btn.append(label);
    stage.append(btn);
    const count = children.get(node.id).size;
    if (count) {
      const folded = collapsed.has(node.id);
      const toggle = document.createElement('button');
      toggle.className = 'branch-toggle';
      toggle.dataset.branchId = node.id;
      toggle.style.left = node.x - stageLeft + 106 + 'px';
      toggle.style.top = node.y + 4 + 'px';
      toggle.setAttribute('aria-expanded', String(!folded));
      toggle.setAttribute('aria-label', (folded ? '展开 ' : '收起 ') + nameOf(node.id) + ' 的 ' + count + ' 台直接下联');
      toggle.textContent = (folded ? '+' : '−') + count;
      toggle.onclick = () => toggleBranch(node.id);
      stage.append(toggle);
    }
  }
}

function options(root, items) {
  root.replaceChildren(...items.map(([value, label]) => new Option(label, value)));
}

async function loadPorts(id, list) {
  list.replaceChildren();
  if (!id) return;
  try {
    const { data } = await topoApi.node(id);
    if (list === $('portsA') ? selected !== id : Number($('target').value) !== id) return;
    for (const item of data.interfaces || []) {
      if (item.if_name) list.append(new Option(item.if_name, item.if_name));
    }
  } catch { $('hint').textContent = '接口列表读取失败，可以手工输入端口。'; }
}

function suggest() {
  const target = Number($('target').value);
  $('portA').value = '';
  $('portB').value = '';
  const link = discovered.find(l => (l.a === selected && l.b === target) || (l.b === selected && l.a === target));
  if (link) {
    $('portA').value = (lSide(link, selected) === 'a' ? link.a_if : link.b_if) || '';
    $('portB').value = (lSide(link, selected) === 'a' ? link.b_if : link.a_if) || '';
  }
  $('hint').textContent = link ? '已填入现有 LLDP 端口，可按实际接线修改。' : '可选择现有接口，或手工输入端口。';
  void loadPorts(target, $('portsB'));
}
const lSide = (link, id) => link.a === id ? 'a' : 'b';

function select(id, keep = false) {
  selected = id;
  if (!keep) {
    selection.clear();
    if (id != null) selection.add(id);
  }
  updateSelectionControls();
  renderLinks();
  draw();
}

function updateSelectionControls() {
  for (const button of document.querySelectorAll('[data-align]')) button.disabled = selection.size < 2;
  $('selectAll').disabled = !model.nodes.length;
  $('selectionInfo').textContent = selection.size > 1
    ? '已选 ' + selection.size + ' 台设备'
    : '按住 Shift 点选设备可多选';
  $('selected').textContent = selected == null ? '点击画布设备查看详情' : nameOf(selected);
  $('remove').hidden = !canEdit || selected == null;
  $('iconField').hidden = !canEdit || selected == null;
  $('iconType').value = model.nodes.find(node => node.id === selected)?.icon || '';
  $('connect').hidden = !canEdit || selected == null || model.nodes.length < 2;
  options($('target'), [['','选择画布上的设备'], ...model.nodes.filter(n => n.id !== selected).map(n => [n.id, nameOf(n.id)])]);
  suggest();
  void loadPorts(selected, $('portsA'));
}

function renderLinks() {
  $('links').replaceChildren(...model.links.filter(l => selected == null || l.a === selected || l.b === selected).map(l => {
    const row = document.createElement('div');
    row.className = 'link';
    row.textContent = nameOf(l.a) + ' ' + l.portA + ' ↔ ' + nameOf(l.b) + ' ' + l.portB + ' · ' + l.relation + ' · ' + (l.evidence ? 'LLDP ' + l.evidence : '人工录入');
    const button = document.createElement('button');
    button.textContent = '移除连线';
    button.onclick = () => { model.links = model.links.filter(item => item !== l); renderLinks(); draw(); };
    if (canEdit) row.append(document.createElement('br'),button);
    return row;
  }));
}

function renderPool() {
  const term = $('search').value.trim().toLowerCase();
  const matching = [...deviceMap.values()].filter(n => [n.display_name,n.mgmt_ip].some(value => value?.toLowerCase().includes(term)));
  if (!matching.length) {
    $('pool').textContent = term ? '没有匹配设备。新加入 Zabbix 的设备可先同步。' : '暂无纳管设备。';
    return;
  }
  $('pool').replaceChildren(...matching.map(n => {
    const btn = document.createElement('button');
    btn.textContent = [n.display_name,n.mgmt_ip].filter(Boolean).join(' · ');
    btn.draggable = true;
    btn.ondragstart = e => e.dataTransfer.setData('text/plain', String(n.node_id));
    btn.onclick = () => {
      if (model.nodes.some(node => node.id === n.node_id)) select(n.node_id);
      else add(n.node_id, 24 + model.nodes.length % 6 * 174, 24 + Math.floor(model.nodes.length / 6) * 100);
    };
    return btn;
  }));
}

$('expandCanvas').onclick = () => {
  const expanded = $('layout').classList.toggle('expanded');
  $('expandCanvas').setAttribute('aria-pressed', String(expanded));
  $('expandCanvas').textContent = expanded ? '恢复编辑面板' : '扩大画布视野';
};

for (const button of document.querySelectorAll('[data-align]')) {
  button.onclick = () => {
    if (!canEdit || selection.size < 2) return;
    const nodes = model.nodes.filter(node => selection.has(node.id));
    const direction = button.dataset.align;
    const axis = ['left', 'right'].includes(direction) ? 'x' : 'y';
    const align = ['right', 'bottom'].includes(direction) ? Math.max : Math.min;
    const coordinate = align(...nodes.map(node => node[axis]));
    for (const node of nodes) node[axis] = coordinate;
    draw();
  };
}

$('iconType').onchange = () => {
  const node = model.nodes.find(item => item.id === selected);
  if (node) { node.icon = $('iconType').value; draw(); }
};
$('search').oninput = renderPool;
$('target').onchange = suggest;
function selectAll() {
  if (!canEdit || !model.nodes.length) return;
  for (const id of visibleIds) selection.add(id);
  select(selected ?? visibleIds.values().next().value ?? null, true);
}

$('selectAll').onclick = selectAll;
stage.onclick = event => {
  if (!event.target.closest('.device, .branch-toggle')) select(null);
};
document.addEventListener('keydown', event => {
  if (!canEdit || event.target.closest('input, textarea, select, [contenteditable=true]')) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
    event.preventDefault();
    selectAll();
  } else if (event.key === 'Escape') select(null);
});
viewport.ondragover = event => {
  if (!canEdit) return;
  event.preventDefault();
  const bounds = viewport.getBoundingClientRect();
  const x = event.clientX - bounds.left, y = event.clientY - bounds.top;
  const edge = 64;
  const direction = (at, size) => at < edge ? -1 : at >= size - edge ? 1 : 0;
  const dx = direction(x, viewport.clientWidth), dy = direction(y, viewport.clientHeight);
  const right = viewport.scrollLeft + viewport.clientWidth;
  const bottom = viewport.scrollTop + viewport.clientHeight;
  const extendLeft = dx < 0 && viewport.scrollLeft <= edge;
  const extendRight = dx > 0 && right + edge >= stageWidth;
  const extendDown = dy > 0 && bottom + edge >= stageHeight;
  if (extendLeft || extendRight || extendDown) {
    expandCanvasTo(stageLeft + stageWidth + (extendRight ? growth : 0),
      stageHeight + (extendDown ? growth : 0), stageLeft - (extendLeft ? growth : 0));
  }
  if (dx || dy) viewport.scrollBy(dx * 48, dy * 48);
};
stage.ondrop = event => {
  if (!canEdit) return;
  event.preventDefault();
  const box = stage.getBoundingClientRect();
  const x = event.clientX - box.left + stageLeft, y = event.clientY - box.top;
  if (!dragGroup) {
    add(Number(event.dataTransfer.getData('text/plain')), x - 76, y - 26);
    return;
  }
  const { members, anchor } = dragGroup;
  const dx = Math.max(-maxCoordinate - Math.min(...members.map(n => n.x)), Math.min(
    snap(anchor.x + x - dragGroup.x) - anchor.x, maxCoordinate - Math.max(...members.map(n => n.x))));
  const dy = Math.max(-Math.min(...members.map(n => n.y)), Math.min(
    snap(anchor.y + y - dragGroup.y) - anchor.y, maxCoordinate - Math.max(...members.map(n => n.y))));
  for (const node of members) { node.x += dx; node.y += dy; }
  fitCanvasToNodes();
  dragGroup = null;
  if (!selection.has(anchor.id)) select(anchor.id);
  else draw();
};
$('connect').onsubmit = event => {
  event.preventDefault();
  const a = selected, b = Number($('target').value), portA = $('portA').value.trim(), portB = $('portB').value.trim();
  if (!a || !b || !portA || !portB) return;
  const matches = l => (l.a === a && l.b === b && l.portA === portA && l.portB === portB) ||
    (l.a === b && l.b === a && l.portA === portB && l.portB === portA);
  if (model.links.some(matches)) { $('hint').textContent = '这个端口对已连线。'; return; }
  const found = discovered.find(l => matches({ ...l, portA:l.a_if,portB:l.b_if }));
  model.links.push({ a,b,portA,portB,relation:$('relation').value,evidence:found?.status || '' });
  $('hint').textContent = '连线已添加，保存后可恢复画布。';
  renderLinks();
  draw();
};
$('remove').onclick = () => {
  model.nodes = model.nodes.filter(n => n.id !== selected);
  model.links = model.links.filter(l => l.a !== selected && l.b !== selected);
  select(null);
};
function fitCanvasToNodes() {
  if (!model.nodes.length) return;
  expandCanvasTo(
    Math.max(...model.nodes.map(node => node.x)) + nodeWidth + 160,
    Math.max(...model.nodes.map(node => node.y)) + nodeHeight + 160,
    Math.min(...model.nodes.map(node => node.x)) - 160,
  );
}

function applyPublished(data) {
  collapsed.clear();
  revision = data.revision;
  model = { nodes: data.nodes, links: data.links };
  fitCanvasToNodes();
  if (model.nodes.some(node => node.x < 0)) {
    viewport.scrollLeft = Math.max(0, Math.min(...model.nodes.map(node => node.x)) - stageLeft - 40);
  }
  readyToPublish = true;
  $('status').textContent = revision
    ? '已发布版本 ' + revision + ' · ' + new Date(data.publishedAt).toLocaleString('zh-CN')
    : '暂无已发布的手绘拓扑。';
  select(null);
}

$('save').onclick = async () => {
  if (!canEdit || !readyToPublish) return;
  $('save').disabled = true;
  try {
    const data = await api.publishTopology({
      revision,
      nodes: model.nodes.map(node => ({
        ...node, name: nameOf(node.id), ip: deviceMap.get(node.id)?.mgmt_ip || node.ip,
      })),
      links: model.links,
    });
    applyPublished(data);
    $('status').textContent += ' · 所有登录用户均可查看';
  } catch (error) {
    $('status').textContent = '发布失败：' + error.message;
  } finally {
    $('save').disabled = false;
  }
};

$('reloadPublished').onclick = async () => {
  if (!window.confirm('重新载入已发布版本？画布中尚未发布的改动将丢失。')) return;
  try { applyPublished(await api.publishedTopology()); }
  catch (error) { $('status').textContent = '读取失败：' + error.message; }
};

async function refreshDevicePool() {
  const { data } = await topoApi.graph();
  deviceMap.clear();
  for (const node of data.nodes) deviceMap.set(node.node_id, node);
  discovered = data.links;
  if (canEdit) renderPool();
  draw();
  return data.nodes.length;
}

$('syncDevices').onclick = async () => {
  if (!canEdit) return;
  const button = $('syncDevices');
  button.disabled = true;
  $('deviceStatus').textContent = '正在从 Zabbix 同步…';
  try {
    await topoApi.sync();
    const count = await refreshDevicePool();
    $('deviceStatus').textContent = '同步完成，设备列表已刷新（' + count + ' 台）。';
  } catch (error) {
    $('deviceStatus').textContent = '同步或刷新失败：' + error.message;
  } finally {
    button.disabled = false;
  }
};

async function initialize() {
  try {
    const [auth, published] = await Promise.all([api.me(), api.publishedTopology()]);
    const canPublish = auth.perms.includes('platform.config');
    canEdit = canPublish && !viewOnly;
    $('layout').hidden = false;
  $('arrange').hidden = !canEdit;
    $('layout').classList.toggle('readonly', !canEdit);
    $('pageTitle').textContent = canEdit ? '手绘拓扑编辑器' : '已发布拓扑';
    $('editLink').hidden = !(canPublish && viewOnly);
    $('save').hidden = !canEdit;
    $('reloadPublished').hidden = !canEdit;
    applyPublished(published);
    if (canEdit && !revision) {
      try {
        const draft = JSON.parse(localStorage.getItem(storageKey));
        if (Array.isArray(draft?.nodes) && draft.nodes.length && Array.isArray(draft?.links)) {
          model = draft;
          fitCanvasToNodes();
          $('status').textContent = '已载入此浏览器的旧草稿，确认后可发布给所有用户。';
          select(null);
        }
      } catch { /* invalid draft */ }
    }

    try {
      const count = await refreshDevicePool();
      if (canEdit) $('deviceStatus').textContent = count + ' 台设备';
    } catch {
      if (canEdit) $('status').textContent += ' · 纳管设备暂不可用，仍可查看已保存的布局。';
    }
  } catch (error) {
    $('status').textContent = '无法读取已发布拓扑，请确认已登录 ITYW。' + error.message;
  }
}
void initialize();
