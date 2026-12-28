/**
 * 「膜厚對 MSE」: the thickness scan of a film that absorbs over the whole range. One dot per scanned thickness (MSE with the
 * thickness fixed and n, k free), the thickness intervals whose MSE is within 1.3 × the lowest shaded, the thickness in use marked.
 * Clicking (or Enter on) a dot fits again with that thickness fixed (the page does that and says it was the user's choice).
 */
import React from 'react';
import { niceTicks } from '../semilab/SemilabChart';
import type { ThicknessScan } from '../autofit/types';

const W = 760, H = 250, M = { l: 62, r: 16, t: 14, b: 40 };
const fmt = (v: number, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : '—');

export function ThicknessScanChart({ scan, adoptedNm, pickedNm, stale, busy, onPick }: { scan: ThicknessScan; adoptedNm: number; pickedNm: number | null; stale?: boolean; busy?: boolean; onPick: (nm: number) => void }) {
  const pw = W - M.l - M.r, ph = H - M.t - M.b;
  const xs = scan.curve.map(c => c.thicknessNm);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), pad = (x1 - x0) * 0.03 || 1;
  const xr: [number, number] = [x0 - pad, x1 + pad];
  const cap = scan.minMse * 100;
  const ylo = Math.log10(scan.minMse * 0.8), yhi = Math.log10(Math.min(Math.max(...scan.curve.map(c => c.mse)), cap) * 1.25);
  const sx = (v: number) => M.l + (v - xr[0]) / (xr[1] - xr[0]) * pw;
  const sy = (v: number) => M.t + (1 - (Math.log10(Math.min(v, cap)) - ylo) / (yhi - ylo || 1)) * ph;
  const yt = [0.5, 1, 1.5, 2, 3, 5, 10, 20, 30, 50, 100, 200, 300, 500, 1000].filter(v => Math.log10(v) >= ylo && Math.log10(v) <= yhi);
  const xt = niceTicks(xr[0], xr[1], 8);
  const sorted = [...scan.curve].sort((a, b) => a.thicknessNm - b.thicknessNm);
  const path = sorted.map((c, i) => `${i ? 'L' : 'M'}${sx(c.thicknessNm).toFixed(1)},${sy(c.mse).toFixed(1)}`).join('');
  const limit = scan.goodRatio * scan.minMse;
  return (
    <figure className="sl-chart uf-scan-chart" data-testid="af-scan-chart" aria-label="膜厚對 MSE">
      <figcaption>膜厚對 MSE（每個膜厚固定，所有波長的 n、k 放開；縱軸為對數）{stale ? <span className="sl-chart-note" style={{ color: 'var(--warn)' }}>結果未更新，請重新擬合</span> : null}</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="膜厚對 MSE" preserveAspectRatio="xMidYMid meet">
        <rect x={M.l} y={M.t} width={pw} height={ph} fill="#fff" stroke="#c9d4d9" />
        {scan.intervals.map((v, i) => <rect key={i} data-testid="af-scan-interval" x={sx(v.loNm)} y={M.t} width={Math.max(2, sx(v.hiNm) - sx(v.loNm))} height={ph} fill="#bbf7d0" opacity={0.7} />)}
        {xt.map(v => <g key={`x${v}`}><line x1={sx(v)} x2={sx(v)} y1={M.t} y2={M.t + ph} stroke="#e6ecee" /><text x={sx(v)} y={M.t + ph + 15} textAnchor="middle" fontSize="11" fill="#5E7078">{v}</text></g>)}
        {yt.map(v => <g key={`y${v}`}><line x1={M.l} x2={M.l + pw} y1={sy(v)} y2={sy(v)} stroke="#e6ecee" /><text x={M.l - 6} y={sy(v) + 4} textAnchor="end" fontSize="11" fill="#5E7078">{v}</text></g>)}
        <line x1={M.l} x2={M.l + pw} y1={sy(limit)} y2={sy(limit)} stroke="#15803d" strokeDasharray="4 3" />
        <text x={M.l + pw - 4} y={sy(limit) - 4} textAnchor="end" fontSize="11" fill="#15803d">最低 MSE 的 {scan.goodRatio} 倍（{fmt(limit, 2)}）</text>
        <path d={path} fill="none" stroke="#94a3b8" strokeWidth={1.2} />
        <line x1={sx(adoptedNm)} x2={sx(adoptedNm)} y1={M.t} y2={M.t + ph} stroke="#0f766e" strokeWidth={2} data-testid="af-scan-adopted" />
        <text x={sx(adoptedNm) + 4} y={M.t + 12} fontSize="11" fill="#0f766e" fontWeight={700}>目前採用 {fmt(adoptedNm, 2)} nm</text>
        {pickedNm !== null && <><line x1={sx(pickedNm)} x2={sx(pickedNm)} y1={M.t} y2={M.t + ph} stroke="#c2410c" strokeWidth={2} strokeDasharray="5 3" data-testid="af-scan-picked-line" /><text x={sx(pickedNm) + 4} y={M.t + 26} fontSize="11" fill="#c2410c" fontWeight={700}>你選的 {fmt(pickedNm, 2)} nm</text></>}
        {sorted.map((c, i) => {
          const good = c.mse <= limit, clipped = c.mse > cap;
          return <g key={i} className="scan-hit" role="button" tabIndex={busy ? -1 : 0} data-testid="af-scan-point" data-d={c.thicknessNm.toFixed(3)} data-mse={c.mse.toFixed(4)}
            aria-label={`膜厚 ${fmt(c.thicknessNm, 2)} nm，MSE ${fmt(c.mse, 2)}，以這個膜厚固定重新擬合`}
            onClick={() => !busy && onPick(c.thicknessNm)} onKeyDown={e => { if ((e.key === 'Enter' || e.key === ' ') && !busy) { e.preventDefault(); onPick(c.thicknessNm); } }}>
            <circle cx={sx(c.thicknessNm)} cy={sy(c.mse)} r={9} fill="transparent" />
            <circle cx={sx(c.thicknessNm)} cy={sy(c.mse)} r={3.4} fill={clipped ? '#fff' : good ? '#15803d' : '#64748b'} stroke={clipped ? '#64748b' : 'none'}><title>{`${fmt(c.thicknessNm, 2)} nm：MSE ${fmt(c.mse, 2)}（點一下，以這個膜厚固定重新擬合）`}</title></circle>
          </g>;
        })}
        <text x={M.l + pw / 2} y={H - 6} textAnchor="middle" fontSize="12" fill="#1F2D33">膜厚 (nm)</text>
        <text transform={`translate(14 ${M.t + ph / 2}) rotate(-90)`} textAnchor="middle" fontSize="12" fill="#1F2D33">MSE</text>
      </svg>
      <ul className="sl-legend"><li><i className="dot" style={{ background: '#15803d' }} />MSE ≤ 最低值的 {scan.goodRatio} 倍（綠底：符合的膜厚區間）</li><li><i className="dot" style={{ background: '#64748b' }} />其他膜厚</li><li><i style={{ background: '#0f766e', height: 3 }} />目前採用的膜厚</li></ul>
    </figure>
  );
}
