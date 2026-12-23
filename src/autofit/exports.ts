/** Downloads of an auto-fit result: n/k, Ψ/Δ measured vs model, SEA E-FIT-NK, summary. */
import { g15 } from '../semilab/exportSea';
import { HC } from './problem';
import { splineAt } from './spline';
import type { AutofitResult, Peak } from './types';

/** Thickness undetermined: downloads stay available but are marked so they cannot be mistaken for a result; no SEA file. */
export const UNDETERMINED_FILE_SUFFIX = '_不可當結果';
export const UNDETERMINED_CSV_NOTE = '# 膜厚無法決定，此檔數值不可當成結果';
export const UNDETERMINED_NO_SEA = '膜厚無法決定，不提供 SEA 檔';

/** Peaks from highest k to lowest; the first one is the main peak (ties: shorter wavelength first). */
export function peaksByHeight(peaks: readonly Peak[]): Peak[] {
  return [...peaks].sort((a, b) => b.k - a.k || a.wavelengthNm - b.wavelengthNm);
}

const withNote = (r: AutofitResult, csv: string) => (r.thicknessUndetermined ? `${UNDETERMINED_CSV_NOTE}\r\n${csv}` : csv);

const csvCell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const row = (cells: (string | number)[]) => cells.map(c => csvCell(typeof c === 'number' ? String(c) : c)).join(',');

export function nkCsv(r: AutofitResult): string {
  return withNote(r, ['Wavelength (nm),n,k', ...r.wavelengthNm.map((w, i) => row([w, r.n[i], r.k[i]]))].join('\r\n') + '\r\n');
}

export function psiDeltaCsv(r: AutofitResult): string {
  const lines = ['Wavelength (nm),AOI (deg),Psi measured (deg),Psi model (deg),Delta measured (deg),Delta model (deg)'];
  const pts = [...r.points].sort((a, b) => a.aoiDeg - b.aoiDeg || a.wavelengthNm - b.wavelengthNm);
  for (const p of pts) lines.push(row([p.wavelengthNm, p.aoiDeg, p.psiExp, p.psiCalc, p.deltaExp, p.deltaCalc]));
  return withNote(r, lines.join('\r\n') + '\r\n');
}

/** SEA E-FIT-NK layout (NKChart, X of n / n / X of k / k / nodes), wavelengths from long to short on the fitted grid. */
export function efitNkCsv(r: AutofitResult): string {
  const line = (c: string[]) => c.map(csvCell).join(',') + '\r\n';
  let out = 'NKChart\r\n' + line(['X of n [Wavelength (nm)]', 'n - n', 'X of k [Wavelength (nm)]', 'k - k', 'X of nodes [Wavelength (nm)]', 'nodes - k']);
  const idx = r.wavelengthNm.map((_, i) => i).sort((a, b) => r.wavelengthNm[b] - r.wavelengthNm[a]);
  for (const i of idx) out += line([g15(r.wavelengthNm[i]), g15(r.n[i]), g15(r.wavelengthNm[i]), g15(r.k[i]), '', '']);
  return out;
}

export function summaryText(r: AutofitResult, source: { fileName: string; site?: string; measuredAt?: string | null }): string {
  const o = r.options, L: string[] = [];
  L.push('AutoEllipso 自動擬合摘要');
  L.push(`檔案：${source.fileName}${source.site && source.site !== source.fileName ? `（${source.site}）` : ''}`);
  if (source.measuredAt) L.push(`量測時間：${source.measuredAt}`);
  L.push(`結構：空氣 / 膜 / ${o.oxideNm > 0 ? `SiO2 ${o.oxideNm} nm（固定）/ ` : ''}${o.substrate.kind === 'si' ? 'Si-final' : `基板 n/k「${o.substrate.name}」`}`);
  L.push(r.thicknessUndetermined ? `膜厚：無法決定（數值 ${r.thicknessNm.toFixed(2)} nm 不可當成結果）` : `膜厚：${r.thicknessNm.toFixed(2)} nm${r.thicknessFixed ? '（使用者固定）' : ''}`);
  L.push(`MSE：${r.mse.toFixed(3)}（CompleteEASE 手冊定義，N、C、S ×1000）`);
  if (o.fitAoiShift) L.push(`AOI shift：${r.aoiShiftDeg.toFixed(3)}°`);
  L.push(`k 峰：${r.peaks.length ? peaksByHeight(r.peaks).map((p, i) => `${p.wavelengthNm.toFixed(1)} nm（k = ${p.k.toFixed(4)}${i === 0 ? '，主峰' : ''}）`).join('、') : '無'}`);
  L.push(`角度：${[...new Set(r.points.map(p => p.aoiDeg))].join('、')}°；波長 ${r.wavelengthNm[0].toFixed(1)}–${r.wavelengthNm[r.wavelengthNm.length - 1].toFixed(1)} nm；${r.points.length} 筆`);
  if (r.cauchy && r.settings) L.push(`設定：透明區 ≥ ${r.cauchy.transparentMinNm} nm；節點 ${r.settings.nodeSpacingEv} eV（${r.nodes} 個）；延伸視窗 ${r.settings.windowNm} nm；膜厚掃描 ${o.thicknessMinNm}–${o.thicknessMaxNm} nm；擬合波長 ${o.fitMinNm ?? '全部'}–${o.fitMaxNm ?? '全部'}；AOI shift ${o.fitAoiShift ? '擬合' : '不擬合'}`);
  if (r.cauchy) L.push(`柯西（透明區）：膜厚 ${r.cauchy.thicknessNm.toFixed(2)} nm，A ${r.cauchy.A.toFixed(4)}，B ${r.cauchy.B.toFixed(5)}，C ${r.cauchy.C.toFixed(6)}，MSE ${r.cauchy.mse.toFixed(2)}`);
  L.push(`Kramers–Kronig 偏差（n）：${r.kk.checked ? `最大 ${r.kk.maxDevN.toFixed(4)}` : '未檢查（擬合波長範圍太窄）'}；n 相鄰跳動 ${r.maxJumpN.toFixed(4)} / 0.01 eV`);
  L.push(`警示：${r.warnings.length ? '' : '無'}`);
  for (const w of r.warnings) L.push(`  - ${w.message}${w.detail ? ` ${w.detail}` : ''}`);
  if (r.notes.length) { L.push('自動處理：'); for (const n of r.notes) L.push(`  - ${n}`); }
  L.push(`計算時間：${r.seconds.toFixed(1)} s`);
  return L.join('\r\n') + '\r\n';
}

/** n, k of the spline on a fine wavelength grid (for plots); other models: the n, k table itself. */
export function nkCurve(r: AutofitResult, points = 600): { w: number[]; n: number[]; k: number[] } {
  const sp = r.spline;
  if (!sp) return { w: [...r.wavelengthNm], n: [...r.n], k: [...r.k] };
  const lo = r.wavelengthNm[0], hi = r.wavelengthNm[r.wavelengthNm.length - 1];
  const w: number[] = [], n: number[] = [], k: number[] = [];
  for (let i = 0; i <= points; i++) {
    const x = lo + (hi - lo) * i / points, E = HC / x;
    w.push(x); n.push(splineAt(sp, sp.nCoef, E)); k.push(splineAt(sp, sp.kCoef, E));
  }
  return { w, n, k };
}

export function download(name: string, text: string, type = 'text/csv', bom = true): void {
  const blob = new Blob([(bom ? '\uFEFF' : '') + text], { type: `${type};charset=utf-8` });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
