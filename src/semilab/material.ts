/**
 * 校正模型（material）: pairs of SEA "before" (prefit.csv, the instrument's pre-fit) and "after" (E-FIT.csv, SEA's fit) for the same wafer,
 * and the ESTIMATE of an "after" from a new "before". An estimate is NOT a fit: nothing here looks at a measured Ψ/Δ curve.
 *
 *  - thickness: quadratic least squares (regression.ts) of the post-fit thickness on the three pre-fit columns thickness, Eps_inf and
 *    AOI Shift, full file precision; needs ≥ 15 points; refused outside the trained range (each column within the material's min…max and
 *    leverage ≤ the largest training leverage); the error is the 95 % prediction interval, never less than twice the leave-one-point-out RMSE.
 *  - n/k: Lorentz[2] E0, Γ, Eps_inf and the AOI shift are the MATERIAL MEANS of the "after" values (not the point's own); every other
 *    parameter is the fixed value of the "before" file.
 *  - a "before" whose Goodness Of Fit > 0.9 was fitted by the instrument: its file values are used directly.
 */
import { dispersionNk } from './dispersion';
import { fitRegression, predictRegression, Regression } from './regression';
import { SeaFitFile, SeaSite } from './seaImport';
import { SiteParams, SiteState } from './state';
import { Oscillator, OscillatorType, PhaseType } from './types';

export const XY_TOLERANCE_MM = 0.01;
export const MIN_POINTS_FOR_THICKNESS = 15;
export const MACHINE_FIT_GOF = 0.9;

export interface PreValues { thicknessNm: number; epsInf: number; aoiShiftRaw: number; gof: number }
export interface PostValues { thicknessNm: number; epsInf: number; l2E0: number; l2G: number; aoiShiftDeg: number | null }
export interface MaterialPoint { no: number; x: number; y: number; z: number | null; pre: PreValues; post: PostValues }
export interface MaterialOsc { type: OscillatorType; index: number; values: Record<string, number> }
export interface SubstrateNk { n248: number; k248: number; n632: number; k632: number }

export interface MaterialSet {
  id: string; label: string;
  /** 'sea' = SEA's E-FIT; 'program' = this page's Ψ/Δ fit used as the "after" (not SEA). */
  source: 'sea' | 'program';
  addedAt: string; preFile: string; postFile: string;
  points: MaterialPoint[];
}

export interface Material {
  id: string; name: string;
  aoiDeg: number;
  phaseDescription: string;
  /** Fixed dispersion parameters of the "before" file (Tauc-Lorentz, Lorentz[2][3][4]). */
  oscillators: MaterialOsc[];
  substrate: SubstrateNk | null;
  measureBase: string | null;
  sets: MaterialSet[];
}

export const newId = (): string => `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

// ───────────── building a set from files ─────────────
export interface SetBuild {
  set: MaterialSet;
  oscillators: MaterialOsc[]; aoiDeg: number | null; phaseDescription: string; substrate: SubstrateNk | null; measureBase: string | null;
  /** Points of either file that found no partner (X, Y within 0.01 mm). */
  unmatchedPre: { no: number; x: number | null; y: number | null; why: string }[];
  unmatchedPost: { no: number; x: number | null; y: number | null; why: string }[];
}

const oscOf = (site: SeaSite): MaterialOsc[] => site.oscillators.map(o => ({ type: o.type, index: o.index, values: { ...o.values } }));
const l2Of = (site: SeaSite) => site.oscillators.find(o => o.type === 'Lorentz' && o.index === 2);

export function preValuesOf(s: SeaSite): PreValues | null {
  const raw = s.aoiShiftRaw;
  if (!Number.isFinite(s.thicknessNm) || !Number.isFinite(s.epsInf) || raw === null || raw === undefined || !Number.isFinite(raw)) return null;
  return { thicknessNm: s.thicknessNm, epsInf: s.epsInf, aoiShiftRaw: raw, gof: s.goodnessOfFit ?? 0 };
}

export function buildSet(pre: SeaFitFile, post: SeaFitFile, label: string, preFile: string, postFile: string, source: 'sea' | 'program' = 'sea'): SetBuild {
  if (pre.format !== 'prefit') throw new Error('機台量測值（Recipe）必須是機台匯出的 prefit CSV（含 Thickness [nm]、Goodness Of Fit 欄）。');
  if (post.format !== 'E-FIT') throw new Error('SEA 重新擬合值（Refit）必須是 SEA 的 E-FIT CSV。');
  const unmatchedPre: SetBuild['unmatchedPre'] = [], unmatchedPost: SetBuild['unmatchedPost'] = [];
  const used = new Set<number>(), points: MaterialPoint[] = [];
  pre.sites.forEach(p => {
    const pv = preValuesOf(p);
    if (!pv) { unmatchedPre.push({ no: p.index, x: p.x, y: p.y, why: '缺少膜厚、Eps_inf 或 AOI Shift' }); return; }
    if (p.x === null || p.y === null) { unmatchedPre.push({ no: p.index, x: p.x, y: p.y, why: '沒有 X、Y，無法對應' }); return; }
    let best = -1, bd = Infinity;
    post.sites.forEach((q, j) => {
      if (used.has(j) || q.x === null || q.y === null) return;
      const dx = Math.abs(q.x - p.x!), dy = Math.abs(q.y - p.y!);
      if (dx <= XY_TOLERANCE_MM && dy <= XY_TOLERANCE_MM && dx + dy < bd) { bd = dx + dy; best = j; }
    });
    if (best < 0) { unmatchedPre.push({ no: p.index, x: p.x, y: p.y, why: 'SEA 重新擬合值（Refit）裡沒有 X、Y 相同（0.01 mm 內）的點' }); return; }
    const q = post.sites[best], l2 = l2Of(q);
    if (!l2 || !Number.isFinite(q.epsInf) || !Number.isFinite(q.thicknessNm)) { unmatchedPre.push({ no: p.index, x: p.x, y: p.y, why: 'SEA 重新擬合值（Refit）缺少 Lorentz[2] 或 Eps_inf 或膜厚' }); return; }
    used.add(best);
    points.push({
      no: p.index, x: p.x, y: p.y, z: p.z, pre: pv,
      post: { thicknessNm: q.thicknessNm, epsInf: q.epsInf, l2E0: l2.values.E0, l2G: l2.values.G, aoiShiftDeg: q.aoiShiftDeg },
    });
  });
  post.sites.forEach((q, j) => { if (!used.has(j)) unmatchedPost.push({ no: q.index, x: q.x, y: q.y, why: '機台量測值（Recipe）裡沒有對應的點' }); });
  return {
    set: { id: newId(), label, source, addedAt: new Date().toISOString(), preFile, postFile, points },
    oscillators: oscOf(pre.sites[0]), aoiDeg: pre.sites.find(s => s.aoiDeg !== null)?.aoiDeg ?? null,
    phaseDescription: pre.sites[0].phaseDescription, substrate: pre.sites[0].substrateNk ?? null,
    measureBase: post.sites[0]?.raw?.efit ? post.sites[0].raw.efit[post.sites[0].raw.efit.length - 1]?.trim().replace(/\s+\d+$/, '') || null : null,
    unmatchedPre, unmatchedPost,
  };
}

// ───────────── consistency ─────────────
const same = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
const oscName = (o: { type: string; index: number }) => `${o.type}[${o.index}]`;

/** Differences between a "before" site and the material's fixed part; empty = consistent. */
export function preDifferences(ref: { aoiDeg: number | null; oscillators: MaterialOsc[] }, site: SeaSite): string[] {
  const out: string[] = [];
  if (ref.aoiDeg === null || site.aoiDeg === null) out.push('入射角：機台量測值（Recipe）沒有 Incidence Angle 欄，無法確認');
  else if (!same(ref.aoiDeg, site.aoiDeg)) out.push(`入射角：校正模型 ${ref.aoiDeg}°，這點 ${site.aoiDeg}°`);
  const a = ref.oscillators, b = oscOf(site);
  if (a.length !== b.length) out.push(`振子數量：校正模型 ${a.length}，這點 ${b.length}`);
  for (const o of a) {
    const t = b.find(x => x.type === o.type && x.index === o.index);
    if (!t) { out.push(`${oscName(o)}：這點沒有此振子`); continue; }
    for (const k of Object.keys(o.values)) {
      if (!(k in t.values)) out.push(`${oscName(o)} ${k}：這點沒有此參數`);
      else if (!same(o.values[k], t.values[k])) out.push(`${oscName(o)} ${k === 'G' ? 'Γ' : k}：校正模型 ${o.values[k]}，這點 ${t.values[k]}`);
    }
  }
  return out;
}

/** All differences over a file, merged: one line per distinct difference with the number of points that have it. */
export function fileDifferences(ref: { aoiDeg: number | null; oscillators: MaterialOsc[] }, sites: readonly SeaSite[]): string[] {
  const count = new Map<string, number>();
  sites.forEach(s => preDifferences(ref, s).forEach(d => count.set(d, (count.get(d) ?? 0) + 1)));
  return [...count].map(([d, n]) => (n > 1 ? `${d}（${n} 點）` : d));
}

// ───────────── estimator ─────────────
export interface PointRef { set: MaterialSet; point: MaterialPoint }
export const allPoints = (m: Material): PointRef[] => m.sets.flatMap(set => set.points.map(point => ({ set, point })));

const preVec = (p: PreValues) => [p.thicknessNm, p.epsInf, p.aoiShiftRaw];
const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / v.length;
const sdOf = (v: number[]) => (v.length < 2 ? 0 : Math.sqrt(v.reduce((s, x) => s + (x - mean(v)) ** 2, 0) / (v.length - 1)));

/** Leave-one-point-out over a list of points: errors (estimate − own "after" thickness) with and without the range check. */
export interface LooResult { n: number; rmse: number; max: number; baselineRmse: number; blocked: number; passed: { n: number; rmse: number; max: number } | null; errors: { no: number; err: number; blocked: boolean }[] }

export function leaveOnePointOut(points: readonly MaterialPoint[]): LooResult | null {
  if (points.length < 4) return null;
  const errors: LooResult['errors'] = [];
  let se = 0, mx = 0, bse = 0, ps = 0, pm = 0, pn = 0;
  for (let i = 0; i < points.length; i++) {
    const train = points.filter((_, j) => j !== i);
    const reg = fitRegression(train.map(t => preVec(t.pre)), train.map(t => t.post.thicknessNm));
    if (!reg) return null;
    const pr = predictRegression(reg, preVec(points[i].pre)), e = pr.y - points[i].post.thicknessNm;
    const blocked = pr.outOfRange.length > 0 || pr.leverageTooHigh;
    se += e * e; mx = Math.max(mx, Math.abs(e)); bse += (mean(train.map(t => t.post.thicknessNm)) - points[i].post.thicknessNm) ** 2;
    if (!blocked) { ps += e * e; pm = Math.max(pm, Math.abs(e)); pn++; }
    errors.push({ no: points[i].no, err: e, blocked });
  }
  const n = points.length;
  return { n, rmse: Math.sqrt(se / n), max: mx, baselineRmse: Math.sqrt(bse / n), blocked: errors.filter(e => e.blocked).length, passed: pn ? { n: pn, rmse: Math.sqrt(ps / pn), max: pm } : null, errors };
}

export interface EstimatorOptions {
  /** Points to leave out of everything (thickness regression, n/k means, leave-one-out floor). */
  exclude?: (ref: PointRef) => boolean;
  /** Default 15; the range-check test lowers it. */
  minPoints?: number;
  /** Default true. false: no range / leverage refusal (leave-one-out numbers without the check). */
  rangeCheck?: boolean;
  /** Set when the material as a whole is not trustworthy for thickness (leave-one-sheet-out worse than guessing the mean). */
  thicknessDisabledReason?: string | null;
}

export interface Estimator {
  points: MaterialPoint[];
  reg: Regression | null;
  looRmse: number | null;
  thicknessReason: string | null;
  mean: { epsInf: number; l2E0: number; l2G: number; aoiShift: number };
  sd: { epsInf: number; l2E0: number; l2G: number };
  rangeCheck: boolean;
}

export function buildEstimator(m: Material, opts: EstimatorOptions = {}): Estimator {
  const refs = allPoints(m).filter(r => !opts.exclude?.(r));
  const points = refs.map(r => r.point);
  if (points.length === 0) throw new Error('校正模型裡沒有可用的點。');
  const minPoints = opts.minPoints ?? MIN_POINTS_FOR_THICKNESS;
  let reg: Regression | null = null, looRmse: number | null = null, reason: string | null = opts.thicknessDisabledReason ?? null;
  if (!reason && points.length < minPoints) reason = `校正模型只有 ${points.length} 個點，少於 ${minPoints} 點，不校正膜厚（只給 n/k）。`;
  if (!reason) {
    reg = fitRegression(points.map(p => preVec(p.pre)), points.map(p => p.post.thicknessNm));
    if (!reg) reason = '校正模型的點數或變化不足以做二次迴歸，不校正膜厚。';
    else looRmse = leaveOnePointOut(points)?.rmse ?? null;
    if (reg && looRmse === null) reason = '無法計算逐點交叉驗證誤差，不校正膜厚。';
  }
  const shifts = points.map(p => p.post.aoiShiftDeg).filter((v): v is number => v !== null && Number.isFinite(v));
  return {
    points, reg, looRmse, thicknessReason: reason, rangeCheck: opts.rangeCheck !== false,
    mean: { epsInf: mean(points.map(p => p.post.epsInf)), l2E0: mean(points.map(p => p.post.l2E0)), l2G: mean(points.map(p => p.post.l2G)), aoiShift: shifts.length ? mean(shifts) : 0 },
    sd: { epsInf: sdOf(points.map(p => p.post.epsInf)), l2E0: sdOf(points.map(p => p.post.l2E0)), l2G: sdOf(points.map(p => p.post.l2G)) },
  };
}

// ───────────── parameters, n/k, peak ─────────────
function oscillatorsFor(m: { oscillators: MaterialOsc[] }, over: { l2E0: number; l2G: number } | null, id: (i: number) => string): Oscillator[] {
  return m.oscillators.map((o, i) => {
    const values = { ...o.values };
    if (over && o.type === 'Lorentz' && o.index === 2) { values.E0 = over.l2E0; values.G = over.l2G; }
    return { id: id(i), type: o.type, values, fit: Object.fromEntries(Object.keys(values).map(k => [k, false])) };
  });
}

export function paramsFor(m: { oscillators: MaterialOsc[] }, v: { thicknessNm: number; epsInf: number; aoiShiftDeg: number; l2E0: number; l2G: number } | null, fallback: { thicknessNm: number; epsInf: number; aoiShiftDeg: number }): SiteParams {
  const x = v ?? { ...fallback, l2E0: NaN, l2G: NaN };
  return {
    thicknessNm: x.thicknessNm, fitThickness: false, epsInf: x.epsInf, epsInfFit: false,
    oscillators: oscillatorsFor(m, v ? { l2E0: v.l2E0, l2G: v.l2G } : null, i => `mat${i}`),
    aoiShiftDeg: x.aoiShiftDeg, fitAoiShift: false,
  };
}

export function nkAt(params: SiteParams, wavelengthNm: number): { n: number; k: number } {
  return dispersionNk({ epsInf: params.epsInf, epsInfFit: false, oscillators: params.oscillators }, wavelengthNm);
}

/** Tallest interior local maximum of k(λ) in [lo, hi] nm (the range ends are never peaks). */
export function kPeakOf(params: SiteParams, loNm = 206.64, hiNm = 950, stepNm = 0.05): { wavelengthNm: number; k: number } | null {
  const n = Math.floor((hiNm - loNm) / stepNm);
  const law = { epsInf: params.epsInf, epsInfFit: false, oscillators: params.oscillators };
  let best: { wavelengthNm: number; k: number } | null = null;
  let a = dispersionNk(law, loNm).k, b = dispersionNk(law, loNm + stepNm).k;
  for (let i = 2; i <= n; i++) {
    const c = dispersionNk(law, loNm + i * stepNm).k;
    if (b > a && b >= c && (!best || b > best.k)) best = { wavelengthNm: loNm + (i - 1) * stepNm, k: b };
    a = b; b = c;
  }
  return best;
}

// ───────────── estimating one "before" point ─────────────
export type EstimateStatus = 'machine' | 'estimated' | 'out-of-range' | 'nk-only';

export interface EstimateRow {
  no: number; x: number | null; y: number | null; z: number | null;
  status: EstimateStatus;
  thicknessNm: number | null;
  /** 95 % half-width (estimated) or null. */
  halfWidthNm: number | null;
  /** Why no thickness (out of range / nk only). */
  reasons: string[];
  inMaterial: boolean;
  params: SiteParams;
  /** 2σ-column values for the E-FIT export (null = not applicable). */
  sigma2: { thickness: number | null; l2E0: number | null; l2G: number | null; epsInf: number | null } | null;
  n248: number; k248: number; n632: number; k632: number;
  peak: { wavelengthNm: number; k: number } | null;
  pre: PreValues;
}

const sameSite = (r: PointRef, s: { x: number | null; y: number | null; pre: PreValues }) =>
  s.x !== null && s.y !== null && Math.abs(r.point.x - s.x) <= XY_TOLERANCE_MM && Math.abs(r.point.y - s.y) <= XY_TOLERANCE_MM
  && same(r.point.pre.thicknessNm, s.pre.thicknessNm) && same(r.point.pre.epsInf, s.pre.epsInf) && same(r.point.pre.aoiShiftRaw, s.pre.aoiShiftRaw);

export function estimateSites(m: Material, sites: readonly SeaSite[], opts: Omit<EstimatorOptions, 'exclude'> = {}): { rows: EstimateRow[]; skipped: { no: number; why: string }[] } {
  const rows: EstimateRow[] = [], skipped: { no: number; why: string }[] = [];
  const cache = new Map<string, Estimator>();
  const base = buildEstimator(m, opts);
  const bump = (key: string, f: () => Estimator) => { let e = cache.get(key); if (!e) { e = f(); cache.set(key, e); } return e; };
  for (const s of sites) {
    const pre = preValuesOf(s);
    if (!pre) { skipped.push({ no: s.index, why: '缺少膜厚、Eps_inf 或 AOI Shift' }); continue; }
    const self = { x: s.x, y: s.y, pre };
    const mine = allPoints(m).filter(r => sameSite(r, self));
    const inMaterial = mine.length > 0;
    const est = inMaterial ? bump(`ex${s.index}`, () => buildEstimator(m, { ...opts, exclude: r => mine.some(q => q.point === r.point) })) : base;
    rows.push(estimateOne(m, est, s, pre, inMaterial));
  }
  return { rows, skipped };
}

function estimateOne(m: Material, est: Estimator, s: SeaSite, pre: PreValues, inMaterial: boolean): EstimateRow {
  const common = { no: s.index, x: s.x, y: s.y, z: s.z, inMaterial, pre };
  const l2 = l2Of(s);
  if (pre.gof > MACHINE_FIT_GOF && l2) {
    // the instrument fitted it: file values, no estimate
    const params = paramsFor(m, { thicknessNm: pre.thicknessNm, epsInf: pre.epsInf, aoiShiftDeg: pre.aoiShiftRaw, l2E0: l2.values.E0, l2G: l2.values.G }, { thicknessNm: 0, epsInf: 1, aoiShiftDeg: 0 });
    return { ...common, status: 'machine', thicknessNm: pre.thicknessNm, halfWidthNm: null, reasons: [`Goodness Of Fit = ${pre.gof.toPrecision(4)} > ${MACHINE_FIT_GOF}：機台已擬合成功，直接使用檔案的數值，不校正。`], params, sigma2: null, ...nkOf(params) };
  }
  const aoiShift = est.mean.aoiShift;
  const nkParams = paramsFor(m, { thicknessNm: 0, epsInf: est.mean.epsInf, aoiShiftDeg: aoiShift, l2E0: est.mean.l2E0, l2G: est.mean.l2G }, { thicknessNm: 0, epsInf: 1, aoiShiftDeg: 0 });
  const sigma = (d: number | null) => ({ thickness: d, l2E0: 2 * est.sd.l2E0, l2G: 2 * est.sd.l2G, epsInf: 2 * est.sd.epsInf });
  if (!est.reg || est.thicknessReason) return { ...common, status: 'nk-only', thicknessNm: null, halfWidthNm: null, reasons: [est.thicknessReason ?? '不校正膜厚'], params: nkParams, sigma2: null, ...nkOf(nkParams) };
  const pr = predictRegression(est.reg, preVec(pre));
  const reasons: string[] = [];
  if (est.rangeCheck) {
    const names = ['膜厚', 'Eps_inf', 'AOI Shift'];
    if (pr.outOfRange.length) reasons.push(`機台量測值（Recipe）的${pr.outOfRange.map(j => names[j]).join('、')}超出校正模型的最小～最大值`);
    if (pr.leverageTooHigh) reasons.push(`槓桿值 ${pr.leverage.toFixed(3)} 大於校正模型各點的最大值 ${est.reg.maxLeverage.toFixed(3)}`);
  }
  if (reasons.length) return { ...common, status: 'out-of-range', thicknessNm: null, halfWidthNm: null, reasons: ['超出校正範圍，需以 SEA 重新擬合：' + reasons.join('；')], params: nkParams, sigma2: null, ...nkOf(nkParams) };
  const half = Math.max(pr.interval95, 2 * (est.looRmse ?? 0));
  const params = { ...nkParams, thicknessNm: pr.y };
  return { ...common, status: 'estimated', thicknessNm: pr.y, halfWidthNm: half, reasons: [], params, sigma2: sigma(half), ...nkOf(params) };
}

function nkOf(p: SiteParams) {
  const a = nkAt(p, 248), b = nkAt(p, 632.8);
  return { n248: a.n, k248: a.k, n632: b.n, k632: b.k, peak: kPeakOf(p) };
}

/** Rows for an E-FIT ("after") that is only to be looked at: every parameter is the file's own. */
export function rowsFromEfit(m: { oscillators: MaterialOsc[] } | null, post: SeaFitFile): EstimateRow[] {
  return post.sites.map(s => {
    const params: SiteParams = {
      thicknessNm: s.thicknessNm, fitThickness: false, epsInf: s.epsInf, epsInfFit: false,
      oscillators: s.oscillators.map((o, i) => ({ id: `e${i}`, type: o.type, values: { ...o.values }, fit: Object.fromEntries(Object.keys(o.values).map(k => [k, false])) })),
      aoiShiftDeg: s.aoiShiftDeg ?? 0, fitAoiShift: false,
    };
    void m;
    return {
      no: s.index, x: s.x, y: s.y, z: s.z, status: 'machine' as const, thicknessNm: s.thicknessNm, halfWidthNm: s.thicknessSigma2, reasons: [], inMaterial: false, params, sigma2: null,
      pre: { thicknessNm: NaN, epsInf: NaN, aoiShiftRaw: NaN, gof: NaN }, ...nkOf(params),
    };
  });
}

// ───────────── accuracy of a material ─────────────
export interface SheetResult { label: string; n: number; rmse: number; max: number; baselineRmse: number; blocked: number }
export interface Accuracy {
  sets: number; points: number;
  thicknessRangeNm: [number, number] | null;
  /** leave one POINT out, all other points (including the same sheet's) as training */
  point: LooResult | null;
  /** leave one SHEET out: the main accuracy when there are two or more sheets */
  sheets: { rmse: number; max: number; baselineRmse: number; perSheet: SheetResult[] } | null;
  thicknessEnabled: boolean;
  reason: string | null;
}

export function materialAccuracy(m: Material, minPoints = MIN_POINTS_FOR_THICKNESS): Accuracy {
  const pts = allPoints(m).map(r => r.point);
  const post = pts.map(p => p.post.thicknessNm);
  const acc: Accuracy = { sets: m.sets.length, points: pts.length, thicknessRangeNm: post.length ? [Math.min(...post), Math.max(...post)] : null, point: null, sheets: null, thicknessEnabled: true, reason: null };
  if (pts.length < minPoints) { acc.thicknessEnabled = false; acc.reason = `校正模型只有 ${pts.length} 個點，少於 ${minPoints} 點，不校正膜厚（只給 n/k）。`; return acc; }
  acc.point = leaveOnePointOut(pts);
  if (m.sets.length >= 2) {
    const per: SheetResult[] = [];
    let se = 0, bse = 0, n = 0, mx = 0;
    for (const set of m.sets) {
      const train = m.sets.filter(s => s !== set).flatMap(s => s.points);
      if (train.length < minPoints) continue;
      const reg = fitRegression(train.map(t => preVec(t.pre)), train.map(t => t.post.thicknessNm));
      if (!reg) continue;
      const base = mean(train.map(t => t.post.thicknessNm));
      let s1 = 0, b1 = 0, m1 = 0, blocked = 0;
      for (const p of set.points) {
        const pr = predictRegression(reg, preVec(p.pre)), e = pr.y - p.post.thicknessNm;
        s1 += e * e; b1 += (base - p.post.thicknessNm) ** 2; m1 = Math.max(m1, Math.abs(e));
        if (pr.outOfRange.length || pr.leverageTooHigh) blocked++;
      }
      per.push({ label: set.label, n: set.points.length, rmse: Math.sqrt(s1 / set.points.length), max: m1, baselineRmse: Math.sqrt(b1 / set.points.length), blocked });
      se += s1; bse += b1; n += set.points.length; mx = Math.max(mx, m1);
    }
    if (per.length) {
      acc.sheets = { rmse: Math.sqrt(se / n), max: mx, baselineRmse: Math.sqrt(bse / n), perSheet: per };
      if (acc.sheets.rmse > acc.sheets.baselineRmse) { acc.thicknessEnabled = false; acc.reason = `逐片交叉驗證的誤差 RMSE ${acc.sheets.rmse.toFixed(2)} nm 比基準誤差（以其他片平均預測）（${acc.sheets.baselineRmse.toFixed(2)} nm）還大：此校正模型的膜厚校正不可靠，已停用。`; }
    }
  }
  return acc;
}

export function estimatorOptionsFor(m: Material, acc: Accuracy = materialAccuracy(m)): EstimatorOptions {
  return { thicknessDisabledReason: acc.thicknessEnabled ? null : acc.reason };
}

// ───────────── adding a set ─────────────
export interface AdditionPreview {
  /** Per point of the new set: the estimate made with the material as it is BEFORE the addition, vs the set's own "after". */
  rows: { no: number; x: number; y: number; estimateNm: number | null; postNm: number; diffNm: number | null; status: EstimateStatus }[];
  rmse: number | null; max: number | null; blocked: number;
}

export function previewAddition(m: Material, pre: SeaFitFile, build: SetBuild): AdditionPreview {
  const byNo = new Map(pre.sites.map(s => [s.index, s]));
  const { rows } = estimateSites(m, build.set.points.map(p => byNo.get(p.no)!).filter(Boolean), estimatorOptionsFor(m));
  const out: AdditionPreview['rows'] = build.set.points.map(p => {
    const r = rows.find(x => x.no === p.no);
    const e = r && r.status === 'estimated' ? r.thicknessNm : null;
    return { no: p.no, x: p.x, y: p.y, estimateNm: e, postNm: p.post.thicknessNm, diffNm: e === null ? null : e - p.post.thicknessNm, status: r?.status ?? 'nk-only' };
  });
  const d = out.filter(r => r.diffNm !== null).map(r => r.diffNm!);
  return { rows: out, rmse: d.length ? Math.sqrt(d.reduce((s, v) => s + v * v, 0) / d.length) : null, max: d.length ? Math.max(...d.map(Math.abs)) : null, blocked: out.filter(r => r.status === 'out-of-range').length };
}

export function newMaterial(name: string, b: SetBuild): Material {
  if (b.aoiDeg === null) throw new Error('機台量測值（Recipe）沒有 Incidence Angle 欄，無法建立校正模型。');
  return { id: newId(), name, aoiDeg: b.aoiDeg, phaseDescription: b.phaseDescription, oscillators: b.oscillators, substrate: b.substrate, measureBase: b.measureBase, sets: [b.set] };
}

/** "Ranges of numbers" for compact messages: [3,4,5,9] → "3～5、9". */
export function compactRanges(nums: readonly number[]): string {
  const s = [...new Set(nums)].sort((a, b) => a - b), out: string[] = [];
  for (let i = 0; i < s.length;) {
    let j = i; while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
    out.push(j > i ? `${s[i]}～${s[j]}` : `${s[i]}`); i = j + 1;
  }
  return out.join('、');
}

/**
 * Before a Ψ/Δ fit result is used as an "after": the model type must be SEA's dispersion-law list and every fitted site must have the
 * oscillator structure (types in order) of the reference (the material, or the "before" file when a material is being created).
 * Returns one line per problem; empty = consistent.
 */
export function fitStructureDifferences(phaseType: PhaseType, sites: readonly SiteState[], ref: { oscillators: MaterialOsc[] }, typeLabel: (t: PhaseType) => string = t => t): string[] {
  const want = ref.oscillators.map(o => oscName(o)).join('＋');
  if (phaseType !== 'dispersion') return [`模型類型不同：Ψ/Δ 擬合用的是「${typeLabel(phaseType)}」，校正模型是 SEA 的色散公式（${want}），不能混在同一個校正模型。`];
  const out: string[] = [];
  for (const s of sites) {
    if (!s.fit?.ok) continue;
    const got = s.fit.fitted.oscillators.map((o, i) => `${o.type}[${i + 1}]`).join('＋');
    if (got !== want) out.push(`site ${s.no} 的振子結構「${got || '無'}」與校正模型「${want}」不同`);
  }
  return out;
}

/**
 * The Ψ/Δ page's fit results as an "after" (source: program fit, NOT SEA). Only sites with a successful fit and an X, Y are used.
 * Lorentz[2] = the second oscillator of the site's fitted parameters (it must be a Lorentz).
 */
export function postFileFromFit(sites: readonly SiteState[]): { file: SeaFitFile; skipped: { no: number; why: string }[] } {
  const skipped: { no: number; why: string }[] = [], out: SeaSite[] = [];
  for (const s of sites) {
    if (!s.fit || !s.fit.ok) { skipped.push({ no: s.no, why: '沒有成功的擬合' }); continue; }
    if (s.x === null || s.y === null) { skipped.push({ no: s.no, why: '沒有 X、Y，無法和機台量測值（Recipe）對應' }); continue; }
    const p = s.fit.fitted, count: Record<string, number> = {};
    const oscillators = p.oscillators.map(o => { count[o.type] = (count[o.type] ?? 0) + 1; return { type: o.type, index: count[o.type], values: { ...o.values }, sigma2: {} as Record<string, number> }; });
    if (!oscillators.some(o => o.type === 'Lorentz' && o.index === 2)) { skipped.push({ no: s.no, why: '擬合的模型沒有 Lorentz[2]' }); continue; }
    out.push({
      index: s.no, label: `#${s.no}`, x: s.x, y: s.y, z: s.z, phaseDescription: 'Phase 1', thicknessNm: p.thicknessNm, thicknessSigma2: null, aoiDeg: null,
      aoiShiftDeg: p.aoiShiftDeg, r2: s.fit.metrics.r2, epsInf: p.epsInf, epsInfSigma2: null, oscillators, warnings: [],
    });
  }
  return { file: { format: 'E-FIT', sites: out, warnings: [] }, skipped };
}
