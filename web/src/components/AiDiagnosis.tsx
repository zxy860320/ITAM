import React from 'react';
import { api } from '../api';

/**
 * 告警条目后的 AI 诊断块：挂载时自动读缓存（GET /api/ai/diagnosis/:id），
 * 未诊断过显示「AI诊断」按钮；点击调 POST /api/ai/diagnose（server 组装真实
 * 告警+设备上下文喂模型）。事件状态/消息变化后缓存标 stale，提示重新诊断。
 * 上下文与结论全部来自真实监控数据 + 模型推理；模型侧约束不编造（见 agent DIAG_SYS）。
 */
export default function AiDiagnosis({ eventid }: { eventid: string }) {
  const [rec, setRec] = React.useState<any | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState('');
  const [open, setOpen] = React.useState(false);

  React.useEffect(() => {
    let alive = true;
    setRec(null); setErr(''); setOpen(false);
    api.aiDiagGet(eventid)
      .then(d => { if (alive && d.diagnosis) { setRec(d.diagnosis); setOpen(true); } })
      .catch(() => { /* 未登录/服务不可达：静默，点按钮时再报错 */ });
    return () => { alive = false; };
  }, [eventid]);

  async function run(force = false) {
    if (busy) return;
    setBusy(true); setErr('');
    try {
      const d = await api.aiDiagRun(eventid, force);
      if (d.diagnosis) { setRec(d.diagnosis); setOpen(true); }
      else setErr('诊断无结果');
    } catch (e: any) {
      setErr(String(e?.message || e).slice(0, 120));
    }
    setBusy(false);
  }

  const d = rec?.diagnosis;
  return (
    <div style={{ margin: '2px 0 4px 74px', fontSize: 11 }}>
      {!d && !busy && (
        <button className="btn" style={{ padding: '2px 8px', fontSize: 10 }} onClick={() => run(false)}
          title="用 AI 基于该告警与设备真实监控数据给出诊断结论与处理建议">
          ✦ AI诊断
        </button>
      )}
      {busy && <span style={{ color: 'var(--text-3)' }}>✦ AI 诊断中…（读取设备现值与近期事件推理）</span>}
      {err && <span style={{ color: 'var(--sev-critical)' }} title={err}>诊断失败：{err}</span>}
      {d && (
        <div style={{ borderLeft: '2px solid var(--hairline)', paddingLeft: 8 }}>
          <div style={{ display: 'flex', gap: 6, alignItems: 'baseline', cursor: 'pointer' }} onClick={() => setOpen(o => !o)}>
            <span style={{ color: 'var(--text-3)', flexShrink: 0 }}>✦ AI诊断</span>
            <span style={{ flex: 1, minWidth: 0, color: 'var(--text-1)', ...(open ? {} : { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }) }}>
              {d.conclusion}
            </span>
            <span className="tag-chip" title="模型置信度（信息不足时如实标低）">{d.confidence}</span>
            {d.stale
              ? <span className="tag-chip" style={{ color: 'var(--sev-warning)' }} title="该告警的状态或消息已变化，结论基于旧快照">已过时</span>
              : null}
            <button className="btn" style={{ padding: '1px 7px', fontSize: 10 }} onClick={e => { e.stopPropagation(); run(!!d.stale); }}>
              {d.stale ? '重新诊断' : '重跑'}
            </button>
          </div>
          {open && (
            <div style={{ marginTop: 4, color: 'var(--text-2)' }}>
              {!!d.evidence?.length && (
                <div style={{ marginBottom: 3 }}>
                  <span style={{ color: 'var(--text-3)' }}>依据：</span>
                  {d.evidence.map((x: string, i: number) => <div key={i}>· {x}</div>)}
                </div>
              )}
              {!!d.suggestion?.length && (
                <div style={{ marginBottom: 3 }}>
                  <span style={{ color: 'var(--text-3)' }}>处理建议：</span>
                  {d.suggestion.map((x: string, i: number) => <div key={i}>{i + 1}. {x}</div>)}
                </div>
              )}
              <div style={{ color: 'var(--text-3)', fontSize: 10 }}>
                {rec.model ? `模型 ${rec.model}` : ''}{rec.at ? ` · ${new Date(rec.at).toLocaleString('zh-CN', { hour12: false })}` : ''}
                {' · 结论基于告警与设备监控数据由 AI 推理，仅供参考；高风险操作需按变更流程审批'}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
