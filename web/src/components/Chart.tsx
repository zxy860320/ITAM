import React from 'react';
import * as echarts from 'echarts';

export function Chart({ option, height = 240, onEvents }: { option: any; height?: number | string; onEvents?: Record<string, (p: any) => void> }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const inst = React.useRef<echarts.ECharts | null>(null);
  const evRef = React.useRef(onEvents);
  evRef.current = onEvents;
  React.useEffect(() => {
    if (!ref.current) return;
    inst.current = echarts.init(ref.current, undefined, { renderer: 'canvas' });
    for (const name of ['click', 'dblclick', 'mouseover', 'mouseout']) {
      inst.current.on(name, p => evRef.current?.[name]?.(p));
    }
    const ro = new ResizeObserver(() => inst.current?.resize());
    ro.observe(ref.current);
    return () => { ro.disconnect(); inst.current?.dispose(); };
  }, []);
  React.useEffect(() => { inst.current?.setOption(option, true); }, [option]);
  return <div ref={ref} style={{ width: '100%', height }} />;
}

/**
 * ECharts 基础配置（daylight-ops 浅色基调）。
 * 注意：canvas 渲染不解析 CSS var()，图表色必须是 JS 字面量，
 * 数值与 tokens.css 浅色装严格同源（改主题时两处同步）。
 */
export const chartTheme = {
  text: '#4E5663',      // = --text-2
  axis: '#E1E4EA',      // = --hairline
  label: '#8A93A2',     // = --text-3
  split: '#ECEEF2',     // = --bg-inset
  tooltipBg: '#FFFFFF', // = --bg-card
  tooltipBorder: '#E1E4EA',
  tooltipText: '#1A1E24',
};

export const chartBase = {
  backgroundColor: 'transparent',
  textStyle: { fontFamily: 'JetBrains Mono, Noto Sans SC, sans-serif', color: chartTheme.text },
  grid: { left: 42, right: 16, top: 28, bottom: 24 },
  tooltip: {
    backgroundColor: chartTheme.tooltipBg, borderColor: chartTheme.tooltipBorder,
    textStyle: { color: chartTheme.tooltipText, fontSize: 12 },
  },
};

export const axisStyle = {
  axisLine: { lineStyle: { color: chartTheme.axis } },
  axisLabel: { color: chartTheme.label, fontSize: 10 },
  splitLine: { lineStyle: { color: chartTheme.split } },
};

/** 告警语义色（与 tokens 同源）：只用于告警相关图形 */
export const SEV_COLOR = {
  critical: '#CE3B33', severe: '#C2600E', warning: '#9C7A10', info: '#0F76C2', healthy: '#2F8A4D',
};

/** 多序列数据线色板（白底对比度达标；不占用告警语义） */
export const SERIES = {
  sky: '#0F76C2', cyan: '#0891B2', teal: '#0E93AD', green: '#188A5E', mint: '#0F9D76',
  amber: '#B26A00', orange: '#C2600E', red: '#CE3B33', violet: '#7C4DD4', pink: '#C2488C',
};
