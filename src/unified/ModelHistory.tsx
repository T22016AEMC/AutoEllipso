/**
 * 「模型比較」 of the auto page: the earlier fits of the same data with other models, in the order they were fitted (no "best" mark, no
 * recommendation). A row puts that result back on screen (the downloads follow it). Memory only; at most MAX_HISTORY rows.
 */
import type { AutofitResult } from '../autofit/types';
import { fixed } from '../autofit/numfmt';
import { peaksByHeight } from '../autofit/exports';
import { uncThickness } from '../autofit/uncertainty';
import { valueWithPm } from '../components/UncertaintyBits';

export const MAX_HISTORY = 6;
export interface HistEntry { id: number; model: string; count: string; result: AutofitResult; dataSig: string }

const fmt = (v: number, d = 2) => (Number.isFinite(v) ? fixed(v, d) : '—');
/** Oscillators of the result: 「10」, 「10（自動）」, or 「—」 for a model without them. */
export function oscCountText(r: AutofitResult): string {
  if (r.genosc) return `${r.genosc.count}${r.genosc.auto ? '（自動）' : ''}`;
  if (r.stack?.oscLayer) return `${r.stack.oscLayer.count}${r.stack.oscLayer.auto ? '（自動）' : ''}`;
  return '—';
}
/** The list after one more fit: the same model fitted again replaces its old row (and moves to the end); the oldest row goes when there are more than MAX_HISTORY. */
export function pushHistory(list: HistEntry[], e: HistEntry): HistEntry[] {
  return [...list.filter(x => !(x.model === e.model && x.dataSig === e.dataSig)), e].slice(-MAX_HISTORY);
}

export function ModelHistoryTable({ entries, activeId, onPick }: { entries: HistEntry[]; activeId: number | null; onPick: (id: number) => void }) {
  return (
    <section className="sl-card" aria-label="模型比較" data-testid="af-history" style={{ marginTop: 12 }}>
      <h2>模型比較</h2>
      <div className="sl-muted" style={{ fontSize: 12, marginBottom: 4 }}>同一份資料用過的模型，依擬合先後排列；沒有標最佳，也不是推薦。點一列把那次的結果放回畫面（下載也跟著換）。換資料、波長、角度、基板或氧化層後清空；只在這個頁面的記憶體，不存進專案。</div>
      <table className="sl-table" data-testid="af-history-table"><thead><tr><th>#</th><th>模型</th><th>振子個數</th><th>膜厚 (nm)</th><th>MSE</th><th>主要吸收峰</th></tr></thead>
        <tbody>{entries.map((e, i) => {
          const u = uncThickness(e.result.uncertainty, 0), pk = peaksByHeight(e.result.peaks)[0];
          return <tr key={e.id} className={e.id === activeId ? 'sl-row-active' : ''} style={{ cursor: 'pointer' }} onClick={() => onPick(e.id)} data-testid="af-history-row" aria-selected={e.id === activeId}>
            <td>{i + 1}</td><td>{e.model}</td><td>{e.count}</td>
            <td>{e.result.thicknessUndetermined ? '無法唯一決定' : u?.status === 'ok' ? valueWithPm(u, x => fmt(x)) : fmt(e.result.thicknessNm)}</td>
            <td>{fmt(e.result.mse, 3)}</td><td>{pk ? `${fmt(pk.wavelengthNm, 1)} nm／${fmt(pk.k, 3)}` : '無'}</td></tr>;
        })}</tbody></table>
    </section>
  );
}
