/** Downloads of an auto-fit result: n/k, Ψ/Δ measured vs model, SEA E-FIT-NK, summary. */
import { fixed } from './numfmt';
import { longwaveSummaryLine } from './longwaveText';
import { g15 } from '../semilab/exportSea';
import { entryText, statusText, uncertaintyLines, uncIface, uncRough, type UncStatus } from './uncertainty';
import { ROUGH_AT_ZERO_MESSAGE, ROUGH_LIMIT_MESSAGE, ROUGH_LIMIT_NM, ROUGH_OSC_NOTE, roughUnseen } from './roughness';
import { modelLabelIn } from './layerModels';
import { ANGLE_KEPT_WHY, ANGLE_NONE, ANGLE_NONE_WHY, angleState } from './resultNotes';
import { blankBaseLine, thinSummaryLines } from './thinFilmText';
import { HC } from './problem';
import { splineAt } from './spline';
import { EQUIVALENT_NK_NOTE, RANGE_DECIDES, UNDETERMINED_BY_SPECTRUM } from './scanText';
import { AutofitResult, LayerSpec, Peak, StackSolution, ThicknessScan, unusableReason, UnusableReason } from './types';

export { unusableReason };

/** Thickness undetermined: downloads stay available but are marked so they cannot be mistaken for a result; no SEA file. */
export const UNDETERMINED_FILE_SUFFIX = '_不可當結果';
export const UNDETERMINED_CSV_NOTE = '# 膜厚無法決定，此檔數值不可當成結果';
export const UNDETERMINED_NO_SEA = '膜厚無法唯一決定，僅供參考，不提供 SEA 檔';

export const UNUSABLE_CSV_NOTE: Record<UnusableReason, string> = {
  undetermined: UNDETERMINED_CSV_NOTE, nonunique: '# 膜厚無法唯一決定，此檔數值不可當成結果', bound: '# 膜厚停在設定範圍邊界，此檔數值不可當成結果',
};
export const UNUSABLE_NO_SEA: Record<UnusableReason, string> = {
  undetermined: UNDETERMINED_NO_SEA, nonunique: '膜厚無法唯一決定，不提供 SEA 檔', bound: '膜厚停在設定範圍邊界，不提供 SEA 檔',
};

/** Peaks from highest k to lowest; the first one is the main peak (ties: shorter wavelength first). */
export function peaksByHeight(peaks: readonly Peak[]): Peak[] {
  return [...peaks].sort((a, b) => b.k - a.k || a.wavelengthNm - b.wavelengthNm);
}

const withNote = (r: AutofitResult, csv: string) => { const why = unusableReason(r); return why ? `${UNUSABLE_CSV_NOTE[why]}\r\n${csv}` : csv; };

const csvCell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const row = (cells: (string | number)[]) => cells.map(c => csvCell(typeof c === 'number' ? String(c) : c)).join(',');

/** n, k on the fitted wavelengths. Multi-layer: one n, k pair per layer, of solution `sol` (default the best). */
export function nkCsv(r: AutofitResult, sol?: StackSolution): string {
  if (r.stack) {
    const s = sol ?? r.stack.solutions[0];
    const head = ['Wavelength (nm)', ...s.layers.flatMap((l, i) => [`n layer ${i + 1} ${l.name}`, `k layer ${i + 1} ${l.name}`])];
    return withNote(r, [row(head), ...r.wavelengthNm.map((w, j) => row([w, ...s.layers.flatMap(l => [l.n[j], l.k[j]])]))].join('\r\n') + '\r\n');
  }
  return withNote(r, ['Wavelength (nm),n,k', ...r.wavelengthNm.map((w, i) => row([w, r.n[i], r.k[i]]))].join('\r\n') + '\r\n');
}

/** A multi-layer result seen through one of its solutions (curves, n/k of the main layer, MSE, peaks). */
export function solutionView(r: AutofitResult, i: number): AutofitResult {
  const s = r.stack?.solutions[i];
  if (!r.stack || !s || i === 0) return r;
  const m = s.layers[r.stack.mainLayer];
  const mixed = r.mixed?.surface && s.roughnessNm !== undefined ? { ...r.mixed, surface: { ...r.mixed.surface, thicknessNm: s.roughnessNm } } : r.mixed;
  return { ...r, mse: s.mse, points: s.points, peaks: s.peaks, n: m.n, k: m.k, thicknessNm: m.thicknessNm, ...(mixed ? { mixed } : {}) };
}

const TARGET_TEXT = { bspline: 'B-Spline（只看 n/k，不做振子擬合）', cauchy: 'Cauchy（透明波段，k = 0）', genosc: 'Gen-Osc', stack: '多層（各層類型決定）' } as const;
const OSC_TEXT = { gaussian: 'Gaussian', lorentz: 'Lorentz', 'tauc-lorentz': 'Tauc-Lorentz' } as const;
/** 「A …、B …」with a fitted/fixed tag; layers with a model tag each value, older layers one tag for both. */
export const cauchyText = (c: { A: number; B: number; fitted: boolean; aFitted?: boolean; bFitted?: boolean }) => {
  const t = (f: boolean) => (f ? '（擬合）' : '（固定）');
  return c.aFitted === undefined ? `A ${fixed(c.A, 4)}、B ${fixed(c.B, 5)}${t(c.fitted)}` : `A ${fixed(c.A, 4)}${t(c.aFitted)}、B ${fixed(c.B, 5)}${t(!!c.bFitted)}`;
};
export const ABSORBER_NOTE = '吸收層的膜厚與 n/k 會互相補償，不同模型可能得到差很多的膜厚。請用 TEM、XRR 或已知膜厚確認。';
const KIND_TEXT = { film: '膜', cauchy: '透明', absorbing: '有吸收（Drude + 3 Lorentz）', nk: '已知 n/k' } as const;
/** Multi-layer: SEA E-FIT-NK holds one layer, the main one (the absorbing layer, else the top one). File-name tag and label. */
export function efitLayerTag(r: AutofitResult): { file: string; label: string } | null {
  if (!r.stack) return null;
  const i = r.stack.mainLayer, name = r.stack.solutions[0].layers[i]?.name ?? '';
  return { file: `_第${i + 1}層${name.replace(/[\\/:*?"<>|\s]+/g, '')}`, label: `第 ${i + 1} 層 ${name}` };
}
const fnum = (v: number) => (Number.isFinite(v) ? String(Number(v.toPrecision(6))) : '—');
/** Layers of the main page (a model per layer): the setting in words. Old-style layers keep their old text. */
const modelSetText = (l: LayerSpec) => {
  const osc = l.oscCount === undefined ? '' : l.oscCount === null ? '，振子數自動' : `，${l.oscCount} 個振子`;
  if (l.start === 'user' && l.thickness) return `自訂：膜厚 ${fnum(l.thickness.value)} nm（${fnum(l.thickness.min)}–${fnum(l.thickness.max)} nm，${l.thickness.fit ? '擬合' : '固定'}），${(l.params ?? []).filter(q => q.fit).length}／${(l.params ?? []).length} 個參數擬合`;
  const r = l.rangeNm;
  return `初始值自動${osc}；膜厚：${!r ? '膜厚自動搜尋' : r[0] === r[1] ? `固定 ${fnum(r[0])} nm` : `只在 ${fnum(r[0])}–${fnum(r[1])} nm 內搜尋`}`;
};
const layerSetText = (l: LayerSpec) => l.model ? modelSetText(l) : l.expectedNm === null ? '預計膜厚：自動' : l.tolPct === null ? `預計膜厚 ${l.expectedNm} nm（不限範圍）` : l.tolPct === 0 ? `膜厚固定 ${l.expectedNm} nm` : `預計膜厚 ${l.expectedNm} nm ± ${l.tolPct}%`;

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

/** The structure line with the surface roughness layer and the interface layers (as they are in the stack). Without them: the layers only. */
function structureOf(names: string[], mixed: AutofitResult['mixed']): string {
  const out: string[] = [];
  if (mixed?.surface) out.push('表面粗糙層（EMA：最上層材料＋50% 空氣）');
  names.forEach((n, i) => { out.push(n); if (mixed?.interfaces[i]) out.push('介面層（EMA：上下兩種材料各 50%）'); });
  return out.join(' / ');
}
/** The thickness of the mixed layers, apart from the layers'. */
function mixedLines(r: AutofitResult): string[] {
  const m = r.mixed, L: string[] = [];
  if (!m) return L;
  const u = r.uncertainty && !r.uncertainty.unavailable ? r.uncertainty : null;
  const txt = (t: { thicknessNm: number; fixed: boolean }, e: { value: number; status: UncStatus; pm?: number; role: 'thickness' | 'param' } | undefined) =>
    `${e?.status === 'ok' && e.pm !== undefined ? entryText(e, v => v.toFixed(3)) : `${t.thicknessNm.toFixed(3)}${e && statusText(e.status) ? `（${statusText(e.status)}）` : ''}`} nm${t.fixed ? '（固定）' : ''}`;
  if (m.surface) {
    L.push(`表面粗糙層：${txt(m.surface, uncRough(u))}（最上層材料與 50% 空氣的 Bruggeman EMA，只擬合厚度）；各層膜厚與總膜厚不含粗糙層`);
    if (m.surface.thicknessNm > ROUGH_LIMIT_NM) L.push(`※ ${ROUGH_LIMIT_MESSAGE}`);
    const atZero = !m.surface.fixed && m.surface.hi > m.surface.lo && roughUnseen(m.surface.thicknessNm, uncRough(u)?.pm);
    if (atZero) L.push(`※ ${ROUGH_AT_ZERO_MESSAGE}`);
    if (r.warnings.some(w => w.message === ROUGH_OSC_NOTE)) L.push(`※ ${ROUGH_OSC_NOTE}`);
  }
  if (r.roughFit) L.push(`粗糙層比較：有粗糙層 MSE ${r.roughFit.mse.toFixed(2)}；沒有粗糙層 MSE ${r.roughFit.mseWithout.toFixed(2)}（沒有粗糙層時膜厚 ${r.roughFit.thicknessWithoutNm.toFixed(3)} nm）；採用有粗糙層的結果`);
  m.interfaces.forEach((t, i) => { if (t) L.push(`${m.interfaces.length > 1 ? `第 ${i + 1} 層下方` : ''}介面層：${txt(t, uncIface(u, i))}（上下兩種材料各 50% 的 Bruggeman EMA；厚度計入總膜厚）`); });
  return L;
}

/** Summary of a result; multi-layer: `sol` is the solution shown (default the best), all candidates are listed. */
export function summaryText(r: AutofitResult, source: { fileName: string; site?: string; measuredAt?: string | null; pick?: { nm: number; scan: ThicknessScan } | null }, sol = 0): string {
  const o = r.options, L: string[] = [];
  const layers: LayerSpec[] = o.layers?.length ? o.layers : [{ kind: 'film', expectedNm: null, tolPct: 20 }];
  const why = unusableReason(r);
  L.push('AutoEllipso 自動擬合摘要');
  L.push(`檔案：${source.fileName}${source.site && source.site !== source.fileName ? `（${source.site}）` : ''}`);
  if (source.measuredAt) L.push(`量測時間：${source.measuredAt}`);
  const lname = (l: LayerSpec) => (l.model ? `${l.name && l.model !== 'auto' ? `${l.name}，` : ''}${modelLabelIn(l.model, layers.length > 1)}` : l.kind === 'film' ? '膜' : `${l.name ?? KIND_TEXT[l.kind]}${l.name ? `（${KIND_TEXT[l.kind]}）` : ''}`);
  const tb = r.thinFilm?.blank ?? r.blankBase;
  const under = tb ? `SiO2 ${tb.oxideNm.toFixed(3)} nm（空白片，固定）/ 界面層 ${tb.interfaceNm.toFixed(3)} nm（SiO2 與 Si 各 50%）/ ` : o.oxideNm > 0 ? `SiO2 ${o.oxideNm} nm（固定）/ ` : '';
  L.push(`結構：空氣 / ${structureOf(layers.map(lname), r.mixed)} / ${under}${tb || o.substrate.kind === 'si' ? 'Si-final' : `基板 n/k「${o.substrate.name}」`}`);
  const model = r.model ?? 'bspline';
  if (r.thinFilm) L.push('目標模型：超薄膜模式（固定 n 的 KK B-spline）');
  else L.push(`目標模型：${model === 'stack' && r.stack && r.stack.solutions[0].layers.length === 1 ? '單層（依該層的模型）' : TARGET_TEXT[model]}${r.genosc ? `（${OSC_TEXT[r.genosc.kind]}，${r.genosc.count} 個振子，${r.genosc.auto ? '自動個數' : '使用者指定個數'}）` : ''}${r.cauchyRangeNm ? `；擬合波長 ${r.cauchyRangeNm[0].toFixed(1)}–${r.cauchyRangeNm[1].toFixed(1)} nm（透明波段）` : ''}`);
  L.push(`層設定（由上到下）：${layers.map((l, i) => `第 ${i + 1} 層 ${lname(l)}：${layerSetText(l)}${l.kind === 'cauchy' && l.cauchy ? `，A ${l.cauchy.A}、B ${l.cauchy.B}${l.cauchy.fitIndex ? '（擬合，A 限 ± 0.2）' : '（固定）'}` : ''}`).join('；')}`);
  if (r.layerFits?.some(f => f.params.length)) {
    L.push('各層擬合後的參數（值 [下限, 上限]，擬合：開／關）：');
    r.layerFits.forEach((f, i) => { if (f.params.length) L.push(`  第 ${i + 1} 層 ${modelLabelIn(f.model, r.layerFits!.length > 1)}：膜厚 ${fnum(f.thicknessNm)} nm；${f.params.map(q => `${q.id} ${fnum(q.value)} [${fnum(q.min)}, ${fnum(q.max)}]${q.fit ? '' : '（固定）'}`).join('；')}`); });
  }
  if (why) L.push(`※ ${UNUSABLE_CSV_NOTE[why].replace(/^# /, '')}`);
  if (r.stack) {
    const s = r.stack.solutions[sol] ?? r.stack.solutions[0], cand = r.stack.nonUnique ? '（候選）' : '';
    if (r.stack.thicknessCompensation) L.push(`※ 提醒：${ABSORBER_NOTE}`);
    L.push(`顯示的解：${r.stack.nonUnique ? `候選 ${sol + 1}／${r.stack.solutions.length}` : '唯一'}`);
    s.layers.forEach((l, i) => L.push(`第 ${i + 1} 層 ${l.name}：膜厚 ${l.thicknessNm.toFixed(2)} nm${cand}${l.fixed ? '（固定）' : ''}${l.cauchy ? `，${cauchyText(l.cauchy)}` : ''}；搜尋範圍 ${l.range.lo.toFixed(2)}–${l.range.hi.toFixed(2)} nm${l.range.user ? '（使用者設定）' : ''}`));
    L.push(`MSE：${s.mse.toFixed(3)}（CompleteEASE 手冊定義，N、C、S ×1000）`);
    if (r.stack.solutions.length > 1) {
      L.push('候選解（MSE 在最佳值 1.3 倍以內、膜厚相差超過 10%）：');
      r.stack.solutions.forEach((c, i) => L.push(`  ${i + 1}. ${c.layers.map(l => `${l.thicknessNm.toFixed(2)}`).join(' / ')} nm，MSE ${c.mse.toFixed(3)}`));
    }
    L.push(`多組起點：${r.stack.endPoints.length} 個終點`);
    L.push(`E-FIT-NK（SEA）只含一層：${efitLayerTag(r)!.label} 的 n/k（檔名含「${efitLayerTag(r)!.file.slice(1)}」）`);
  } else {
    const rangeText = r.thicknessRange ? `；預計範圍 ${r.thicknessRange.lo.toFixed(2)}–${r.thicknessRange.hi.toFixed(2)} nm${r.thicknessRange.atBound ? '（停在邊界）' : ''}` : '';
    L.push(r.thicknessUndetermined && r.scan ? `膜厚：${UNDETERMINED_BY_SPECTRUM}（目前採用 ${r.thicknessNm.toFixed(2)} nm，是掃描中 MSE 最低的；僅供參考）${rangeText}` : r.thicknessUndetermined ? `膜厚：無法唯一決定，僅供參考（數值 ${r.thicknessNm.toFixed(2)} nm 僅供參考）${rangeText}` : `膜厚：${r.thicknessNm.toFixed(2)} nm${r.thicknessFixed ? '（使用者固定）' : ''}${rangeText}`);
    L.push(`MSE：${r.mse.toFixed(3)}（CompleteEASE 手冊定義，N、C、S ×1000）`);
  }
  if (r.thinFilm) L.push(...thinSummaryLines(r.thicknessNm, r.thinFilm));
  if (r.blankBase) L.push(`空白片校正：${blankBaseLine(r.blankBase)}`);
  if (r.mixed) L.push(...mixedLines(r));
  if (r.uncertainty && sol === 0) L.push(...uncertaintyLines(r.uncertainty, i => `第 ${i + 1} 層`));
  // thickness scan (film absorbing over the whole range) and a thickness picked from its curve
  const scanLines = (s: ThicknessScan) => {
    L.push(`膜厚掃描：有。範圍 ${s.rangeNm[0].toFixed(1)}–${s.rangeNm[1].toFixed(1)} nm（來源：${s.rangeSource === 'user' ? '使用者在該層填的範圍' : '沒有填範圍，用預設範圍'}）；${s.curve.length} 個膜厚，每個膜厚固定、所有波長的 n、k 放開，用 KK 一致的 B-spline（另加 Drude 項）；掃描時每 ${s.subsample} 個波長取 1 個、節點 ${s.nodeSpacingEv} eV；採用 ${s.adoptedNm.toFixed(2)} nm（MSE 最低 ${s.minMse.toFixed(3)}）`);
    L.push(`符合的膜厚區間（MSE ≤ 最低值的 ${s.goodRatio} 倍，${(s.goodRatio * s.minMse).toFixed(3)}）：${s.intervals.map(v => `${v.loNm.toFixed(1)}–${v.hiNm.toFixed(1)} nm`).join('、')}`);
  };
  if (r.scan) {
    scanLines(r.scan);
    L.push(`※ ${r.scan.rangeSource === 'user' ? RANGE_DECIDES : `膜厚${UNDETERMINED_BY_SPECTRUM}，上面的區間都有可能；SEA 檔不提供`}`);
    L.push(`※ ${EQUIVALENT_NK_NOTE}`);
  } else if (source.pick) {
    L.push(`膜厚是使用者從膜厚掃描曲線選的：${source.pick.nm.toFixed(2)} nm，已固定這個膜厚重新擬合（下面是原來的掃描）。`);
    scanLines(source.pick.scan);
    L.push(`※ ${EQUIVALENT_NK_NOTE}`);
  }
  if (r.genosc) {
    const g = r.genosc, tl = g.kind === 'tauc-lorentz';
    L.push(`Gen-Osc 對照 B-spline：B-spline 膜厚 ${g.bspline.thicknessNm.toFixed(2)} nm、MSE ${g.bspline.mse.toFixed(3)}、主要吸收峰 ${g.bspline.mainPeak ? `${g.bspline.mainPeak.wavelengthNm.toFixed(1)} nm／k ${g.bspline.mainPeak.k.toFixed(4)}` : '無'}`);
    L.push(`Gen-Osc 每加一個振子的 MSE：${g.steps.map(s => `${s.count} 個 ${s.mse.toFixed(3)}`).join('、')}`);
    L.push(`ε∞ ${g.poles.epsInf.toFixed(4)}；UV 極點 振幅 ${g.poles.uvAmp.toFixed(4)}、能量 ${g.poles.uvEnergyEv.toFixed(4)} eV；IR 極點 振幅 ${fixed(g.poles.irAmp, 5)}`);
    L.push(`振子表（${OSC_TEXT[g.kind]}）：#, 振幅, 中心能量 (eV), 寬度 (eV)${tl ? ', Eg (eV)' : ''}`);
    g.oscillators.forEach((v, i) => L.push(`  ${i + 1}, ${fixed(v.amp, 5)}, ${fixed(v.energyEv, 4)}, ${fixed(v.widthEv, 4)}${tl ? `, ${fixed(v.egEv ?? NaN, 4)}` : ''}`));
  }
  if (r.blankBase) L.push(`入射角偏移（Angle Offset）：${r.aoiShiftDeg.toFixed(3)}°（空白片 ${r.blankBase.aoiShiftDeg.toFixed(3)}°，膜的擬合再微調 ${(r.aoiShiftDeg - r.blankBase.aoiShiftDeg).toFixed(3)}°）`);
  else if (o.fitAoiShift && !r.thinFilm) { const a = angleState(r); L.push(`入射角偏移（Angle Offset）：${a === 'none' ? `${ANGLE_NONE}（${ANGLE_NONE_WHY}）` : `${r.aoiShiftDeg.toFixed(3)}°${a === 'kept' ? `（${ANGLE_KEPT_WHY}）` : ''}`}`); }
  L.push(`k 峰：${r.peaks.length ? peaksByHeight(r.peaks).map((p, i) => `${p.wavelengthNm.toFixed(1)} nm（k = ${p.k.toFixed(4)}${i === 0 ? '，主要吸收峰' : ''}）`).join('、') : '無'}`);
  L.push(`角度：${[...new Set(r.points.map(p => p.aoiDeg))].join('、')}°；波長 ${r.wavelengthNm[0].toFixed(1)}–${r.wavelengthNm[r.wavelengthNm.length - 1].toFixed(1)} nm；${r.points.length} 筆`);
  if (r.cauchy && r.settings) L.push(`設定：透明波段 ≥ ${r.cauchy.transparentMinNm} nm；節點 ${r.settings.nodeSpacingEv} eV（${r.nodes} 個）；延伸視窗 ${r.settings.windowNm} nm；膜厚掃描 ${o.thicknessMinNm}–${o.thicknessMaxNm} nm；擬合波長 ${o.fitMinNm ?? '全部'}–${o.fitMaxNm ?? '全部'}；入射角偏移（Angle Offset） ${r.blankBase ? '空白片＋微調' : o.fitAoiShift ? '擬合' : '不擬合'}`);
  const lw = longwaveSummaryLine(r);
  if (lw) L.push(lw);
  if (r.cauchy) L.push(`初始值（Cauchy，透明波段）：膜厚 ${r.cauchy.thicknessNm.toFixed(2)} nm，A ${fixed(r.cauchy.A, 4)}，B ${fixed(r.cauchy.B, 5)}，C ${fixed(r.cauchy.C, 6)}，MSE ${r.cauchy.mse.toFixed(2)}`);
  if (model === 'bspline' && !r.thinFilm) L.push(`Kramers–Kronig 偏差（n）：${r.kk.checked ? `最大 ${r.kk.maxDevN.toFixed(4)}` : '未檢查（擬合波長範圍太窄）'}；n 相鄰跳動 ${r.maxJumpN.toFixed(4)} / 0.01 eV`);
  else L.push(r.thinFilm ? 'Kramers–Kronig：此模型本身滿足（ε1 由 ε2 算出），不另檢查' : 'Kramers–Kronig：此模型本身滿足（Cauchy、振子模型），不另檢查');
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
