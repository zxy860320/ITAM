import { topoApi } from './src/api';
import { TopoTree } from './src/components/TopoTree';
import './src/components/topo-canvas.css';

const section = document.querySelector('#lldp');
const status = section.querySelector('[role=status]');
const tree = new TopoTree(section.querySelector('svg'), {});
const refresh = section.querySelector('[data-action=refresh]');
const defaultRoots = '10.25.1.1,10.25.1.2';
const defaultPeers = '10.25.1.1|10.25.1.2,10.25.0.253|10.25.0.252,10.25.2.42|10.25.2.43,10.25.2.15|10.25.2.16,10.25.2.13|10.25.2.14,10.25.2.11|10.25.2.12,10.25.2.25|10.25.2.26,10.25.2.19|10.25.2.20';

async function load() {
  refresh.disabled = true;
  status.textContent = '正在读取拓扑…';
  try {
    const { data } = await topoApi.graph('conflict');
    const roots = (localStorage.getItem('uocp.topo.rootCores') ?? defaultRoots).split(/[,，\s]+/);
    const peers = (localStorage.getItem('uocp.topo.peerPairs') ?? defaultPeers)
      .split(/[,，]+/).map(pair => pair.trim().split(/[|\-－—]+/).map(ip => ip.trim()))
      .filter(pair => pair.length === 2 && pair.every(Boolean));
    tree.setData(data.nodes, data.links);
    tree.setRootOverride(roots);
    tree.setPeerPairs(peers);
    tree.collapseAll();
    tree.fitView();
    status.textContent = data.nodes.length + ' 台纳管设备 · ' + tree.getRoots().length + ' 台核心 · 点击设备展开邻居，点击连线查看端口';
  } catch (error) {
    status.textContent = String(error.message).includes('401') ? '请先登录 ITYW，再刷新拓扑。' : '拓扑读取失败：' + error.message;
  } finally {
    refresh.disabled = false;
  }
}
refresh.onclick = load;
section.querySelector('[data-action=expand]').onclick = () => { tree.expandAll(); tree.fitView(); };
section.querySelector('[data-action=collapse]').onclick = () => { tree.collapseAll(); tree.fitView(); };
section.querySelector('[data-action=fit]').onclick = () => tree.fitView();
void load();
