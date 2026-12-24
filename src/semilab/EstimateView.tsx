import { useMemo, useState } from 'react';
import { SemilabChart, ChartSeries } from './SemilabChart';
import { Accuracy, compactRanges, EstimateRow, nkAt } from './material';

export const fmt = (v: number | null | undefined, digits = 6) => v === null || v === undefined || !Number.isFinite(v) ? '—' : String(Number(v.toPrecision(digits)));
/** Thickness and its error on screen: one decimal (exports keep their own digits). */
export const nm1 = (v: number | null | undefined) => v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(1);

export function statusText(r: EstimateRow, view: 'estimate' | 'after'): string {
  if (view === 'after') return 'SEA 重新擬合值（-E-FIT 的值）';
  if (r.status === 'machine') return '機台已擬合（檔案的值）';
  if (r.status === 'estimated') return '完成';
  if (r.status === 'out-of-range') return '超出校正範圍，需以 SEA 重新擬合';
  return '只有 n/k';
}

/** One sentence per status, points merged: "超出校正範圍：10～13、15（共 5 點）". */
export function summaryLines(rows: readonly EstimateRow[]): string[] {
  const by = (s: EstimateRow['status']) => rows.filter(r => r.status === s).map(r => r.no);
  const line = (label: string, nums: number[]) => (nums.length ? `${label}：${compactRanges(nums)}（共 ${nums.length} 點）` : '');
  return [line('完成', by('estimated')), line('超出校正範圍，需以 SEA 重新擬合（不輸出）', by('out-of-range')), line('機台已擬合（直接用檔案的值）', by('machine')), line('只有 n/k，不校正膜厚', by('nk-only'))].filter(Boolean);
}

export function AccuracyBanner({ acc, name, compact }: { acc: Accuracy; name: string; compact?: boolean }) {
  const p = acc.point;
  return (
    <div data-testid="sl-accuracy" className="sl-acc">
      {acc.sets === 1 && <div className="sl-warnbox" data-testid="sl-one-sheet">只有一片資料，逐片交叉驗證需要兩片以上，尚未做。下面的誤差只是「同一片內，拿掉一點再校正」的結果。</div>}
      <div>
        校正模型「{name}」：{acc.sets} 組、{acc.points} 點
        {acc.thicknessRangeNm && <>；膜厚涵蓋 {nm1(acc.thicknessRangeNm[0])}～{nm1(acc.thicknessRangeNm[1])} nm</>}
        {acc.sheets
          ? <>；<strong>逐片交叉驗證RMSE {nm1(acc.sheets.rmse)} nm、最大 {nm1(acc.sheets.max)} nm</strong>（基準誤差（以其他片平均預測）：{nm1(acc.sheets.baselineRmse)} nm）</>
          : p && <>；逐點交叉驗證 RMSE {nm1(p.rmse)} nm、最大 {nm1(p.max)} nm（基準誤差（以平均值預測）：{nm1(p.baselineRmse)} nm）</>}
      </div>
      {!compact && acc.sheets && p && <div className="sl-muted">同片逐點交叉驗證（參考）：RMSE {nm1(p.rmse)} nm、最大 {nm1(p.max)} nm。</div>}
      {!acc.thicknessEnabled && <div className="sl-errbox" data-testid="sl-thickness-disabled">{acc.reason}</div>}
    </div>
  );
}

interface TableProps { rows: EstimateRow[]; view: 'estimate' | 'after'; selected: number; onSelect: (no: number) => void }

export function EstimateTable({ rows, view, selected, onSelect }: TableProps) {
  const [filter, setFilter] = useState<'all' | EstimateRow['status']>('all');
  const shown = filter === 'all' ? rows : rows.filter(r => r.status === filter);
  return (
    <div>
      <div className="sl-fields" style={{ marginBottom: 6 }}>
        <label>篩選 <select aria-label="依狀態篩選" value={filter} onChange={e => setFilter(e.target.value as typeof filter)}>
          <option value="all">全部（{rows.length}）</option>
          {(['estimated', 'out-of-range', 'machine', 'nk-only'] as const).filter(s => rows.some(r => r.status === s)).map(s => <option key={s} value={s}>{{ estimated: '完成', 'out-of-range': '超出校正範圍', machine: view === 'after' ? 'SEA 重新擬合值' : '機台已擬合', 'nk-only': '只有 n/k' }[s]}（{rows.filter(r => r.status === s).length}）</option>)}
        </select></label>
      </div>
      <div className="sl-scroll" data-testid="sl-est-scroll">
        <table className="sl-table sl-est-table" data-testid="sl-est-table">
          <thead><tr>
            <th>點</th><th>X</th><th>Y</th><th>膜厚 (nm){view === 'estimate' ? ' ± 95%' : ' ± 2σ'}</th><th>n@248</th><th>k@248</th><th>n@632.8</th><th>k@632.8</th><th>k 峰（nm／高度）</th><th>狀態</th>
          </tr></thead>
          <tbody>
            {shown.map(r => (
              <tr key={r.no} className={r.no === selected ? 'sl-row-active' : undefined} onClick={() => onSelect(r.no)} data-testid={`sl-est-row-${r.no}`} style={{ cursor: 'pointer' }}>
                <td>{r.no}</td><td>{fmt(r.x, 5)}</td><td>{fmt(r.y, 5)}</td>
                <td>{r.thicknessNm === null ? '—' : r.halfWidthNm === null ? nm1(r.thicknessNm) : `${nm1(r.thicknessNm)} ± ${nm1(r.halfWidthNm)}`}</td>
                <td>{fmt(r.n248, 5)}</td><td>{fmt(r.k248, 4)}</td><td>{fmt(r.n632, 5)}</td><td>{fmt(r.k632, 4)}</td>
                <td>{r.peak ? `${r.peak.wavelengthNm.toFixed(1)}／${r.peak.k.toFixed(4)}` : '—'}</td>
                <td className={r.status === 'out-of-range' ? 'sl-st-error sl-status' : r.status === 'nk-only' ? 'sl-st-warn sl-status' : 'sl-status'}>{statusText(r, view)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function NkChart({ row }: { row: EstimateRow | undefined }) {
  const data = useMemo(() => {
    if (!row) return null;
    const wl: number[] = [], n: number[] = [], k: number[] = [];
    for (let w = 206.64; w <= 950; w += 1) { const v = nkAt(row.params, w); wl.push(w); n.push(v.n); k.push(v.k); }
    return { wl, n, k };
  }, [row]);
  if (!row || !data) return <div className="sl-muted">選一個點（點表格的列）看它的 n/k。</div>;
  const series: ChartSeries[] = [
    { name: 'n（左軸）', color: '#15803d', x: data.wl, y: data.n, kind: 'line' },
    { name: 'k（右軸）', color: '#6d28d9', x: data.wl, y: data.k, kind: 'line', axis: 'right' },
  ];
  if (row.peak) series.push({ name: `k 峰 ${row.peak.wavelengthNm.toFixed(1)} nm／${row.peak.k.toFixed(4)}`, color: '#dc2626', x: [row.peak.wavelengthNm], y: [row.peak.k], kind: 'points', axis: 'right' });
  return <SemilabChart title={`n / k — 點 ${row.no}${row.status === 'estimated' || row.status === 'out-of-range' || row.status === 'nk-only' ? '（Lorentz[2] E0、Γ、Eps_inf 為校正模型平均，不是該點的值）' : ''}`} testId="chart-est-nk" series={series} xDomain={[206.64, 950]} yLabel="n" yRightLabel="k" height={260} />;
}
