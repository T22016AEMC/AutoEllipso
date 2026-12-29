/**
 * The step-by-step manual fit on the engine of the auto-fit page (src/autofit). Manual and automatic are one calculation; the manual
 * page only gives more freedom in the last two steps:
 *
 *   資料檢查 → 粗掃 → Cauchy → B-Spline → Gen-Osc → 最終擬合（Final Fit）
 *
 * - 粗掃 / Cauchy: the thickness × index scan and the Cauchy fits of engine.ts step 1 (cauchy.ts), unchanged.
 * - B-Spline: engine.autofit (thickness scan for a film that absorbs over the whole range), or the KK B-spline when it is switched on.
 * - Gen-Osc: oscillators matched to the ε of the B-spline's n, k. "自動建立" is the engine's own add-one-at-a-time loop (genosc.ts /
 *   genoscAbsorb.ts copied step for step), but it keeps the table *before* the last Ψ/Δ refit, so that the last step can run that
 *   refit itself. "依目前表格擬合 ε" fits the table the user edited (any mix of types, locks and bounds, free corrections).
 * - 最終擬合（Final Fit）: the measured Ψ/Δ fitted with the table (thickness inside its limits).
 *
 * With the defaults (same type and count as the auto page) every step does what the auto-fit does, so the end result is the same
 * numbers (scripts/manual-checks.ts compares the CSV bit for bit).
 */
import { effectiveTaucGap } from '../models/taucLorentz';
import { AbsorbingFitter } from './absorbScan';
import { CAUCHY_A_BOUNDS, CAUCHY_START_N, cauchyN, CauchyResult, fitCauchy } from './cauchy';
import { cauchyModel, EpsModel, genOscModel, MIXED_LABEL, MIXED_PARAMS, MixedKind, mixedOscModel, nkOfEps, OscKind } from './dispersion';
import { autofit, Hooks, LIMITS, NO_TRANSPARENT_MESSAGE } from './engine';
import { fitGenOsc, GENOSC_MAX } from './genosc';
import { fitGenOscAbsorbing } from './genoscAbsorb';
import { Layered } from './layered';
import { genOscBounds } from './layerModels';
import { boundedLsq } from './lsq';
import { ncsFixedIndex, psiDeltaFromNcs } from './kernel';
import { findPeaksFn } from './peaks';
import { HC, Problem } from './problem';
import { rangeOptions, runAutofit } from './target';
import { AutofitOptions, AutofitResult, AutofitWarning, DEFAULT_OPTIONS, LayerSpec, OscKindName, PsiDeltaPoint } from './types';
import { ncsFromPsiDelta } from './kernel';
import type { Uncertainty } from './uncertainty';

// ───────────────────────── model (the oscillator table) ─────────────────────────
export type OscType = MixedKind | 'free';
export const OSC_TYPE_LABEL: Record<OscType, string> = { ...MIXED_LABEL, free: '自由 B-spline 修正' };
export const OSC_TYPES = Object.keys(OSC_TYPE_LABEL) as OscType[];
export const MAX_OSCS = 32;

export interface MParam { id: string; name: string; value: number; min: number; max: number; fit: boolean }
export interface MOsc {
  id: string; type: OscType; params: MParam[];
  /** type 'free': control wavelengths (nm) of the cubic B-spline; params are R0…Rm−1 (δε1) and I0…Im−1 (δε2). */
  knots?: number[];
}
export interface MModel {
  /** ε∞, UV pole amplitude, UV pole energy (eV), IR pole amplitude. */
  eps: MParam[];
  oscs: MOsc[];
  thickness: { value: number; min: number; max: number; fit: boolean };
  /** Which family of bounds and fitting limits the table came from (a film absorbing over the whole range has wider ones). */
  variant: 'single' | 'absorbing';
}

/** Thickness of a layer: value, limits and whether the fit moves it. */
export interface MThickness { value: number; min: number; max: number; fit: boolean }
/** The manual model is 1–3 layers, top → bottom; each layer is an oscillator table, a Cauchy (A, B, C) or a known n/k table. */
export const MAX_LAYERS = 3;
/**
 * A mixed layer (effective medium, ema.ts): the surface roughness layer or an interface layer. Its ε comes from its two neighbours;
 * its only parameter is the thickness. Off by default; a layer without these fields (an old model file or project) has none.
 */
export interface MMix { on: boolean; thickness: MThickness }
/** `surface` (only meaningful on the top layer, whichever layer that is): the roughness layer above it. `iface`: the interface layer below this layer. */
export interface MMixFields { surface?: MMix; iface?: MMix }
export const MIX_START = { rough: 2, iface: 1 } as const;
export const MIX_MAX_NM = 50;
export const newMix = (kind: 'rough' | 'iface'): MMix => ({ on: false, thickness: { value: MIX_START[kind], min: 0, max: MIX_MAX_NM, fit: true } });
export interface MOscLayer extends MMixFields { id: string; name: string; type: 'osc'; model: MModel }
export interface MCauchyLayer extends MMixFields { id: string; name: string; type: 'cauchy'; thickness: MThickness; /** A, B, C (C is fixed at 0 unless the user releases it). */ params: MParam[] }
export interface MNkLayer extends MMixFields { id: string; name: string; type: 'nk'; thickness: MThickness; nk: { name: string; wavelengthNm: number[]; n: number[]; k: number[] } }
export type MLayer = MOscLayer | MCauchyLayer | MNkLayer;
export type MLayerType = MLayer['type'];

const EPS_IDS = ['eps_inf', 'uv_amp', 'uv_e', 'ir_amp'];
const EPS_NAMES = ['ε∞', 'UV 極點振幅', 'UV 極點能量 (eV)', 'IR 極點振幅'];
const EPS_DEFAULT = [1.5, 60, 11, 0.01];
const OSC_NAMES: Record<MixedKind, string[]> = {
  gaussian: ['振幅', '中心能量 (eV)', '寬度 FWHM (eV)'], lorentz: ['振幅', '中心能量 (eV)', '寬度 (eV)'],
  'tauc-lorentz': ['振幅', '中心能量 (eV)', '寬度 C (eV)', 'Eg (eV)'], drude: ['強度 ωp² (eV²)', '碰撞率 γ (eV)'],
};
const OSC_KEYS: Record<MixedKind, string[]> = { gaussian: ['A', 'E', 'W'], lorentz: ['A', 'E', 'W'], 'tauc-lorentz': ['A', 'E', 'C', 'Eg'], drude: ['P', 'G'] };
export const FREE_RANGE = 50;
export const FREE_KNOTS = 6;

/** Bounds of the parameters of one term (energies in eV). */
export function oscBounds(type: MixedKind, emax: number, variant: 'single' | 'absorbing'): { lb: number[]; ub: number[] } {
  if (type === 'drude') return { lb: [0, 0.01], ub: [2000, 20] };
  const b = genOscBounds(type, emax, variant);
  return { lb: b.oscLb, ub: b.oscUb };
}
const clampTo = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The values a new term starts from (a given misfit position E0 and height, else generic values). */
export function defaultOscValues(type: MixedKind, at?: { E0: number; amp: number }): number[] {
  const E0 = at?.E0 ?? 3, amp = Math.max(at?.amp ?? 1, 0.01);
  if (type === 'tauc-lorentz') { const C = 0.4, Eg = Math.max(0, E0 - 1); return at ? [amp * C * E0 * E0 / ((E0 - Eg) ** 2), E0, C, Eg] : [50, 3.5, 0.4, 2]; }
  if (type === 'drude') return [0.2, 0.5];
  return [at ? amp : 1, E0, 0.4];
}

let uid = 0;
export const newId = () => `o${Date.now().toString(36)}${(uid++).toString(36)}`;

export function makeOsc(type: OscType, emax: number, variant: 'single' | 'absorbing', values?: number[], knots?: number[]): MOsc {
  if (type === 'free') {
    const g = knots ?? [];
    const mk = (pre: string, nm: string) => g.map((w, i) => ({ id: `${pre}${i}`, name: `${nm} @ ${w.toFixed(0)} nm`, value: values?.[(pre === 'R' ? 0 : g.length) + i] ?? 0, min: -FREE_RANGE, max: FREE_RANGE, fit: true }));
    return { id: newId(), type, knots: g, params: [...mk('R', 'δε1'), ...mk('I', 'δε2')] };
  }
  const { lb, ub } = oscBounds(type, emax, variant), v = values ?? defaultOscValues(type);
  return { id: newId(), type, params: OSC_KEYS[type].map((k, i) => ({ id: k, name: OSC_NAMES[type][i], value: v[i], min: lb[i], max: ub[i], fit: true })) };
}

/** Control wavelengths of a new free correction (evenly over the fitted range). */
export function freeKnots(wlMin: number, wlMax: number, count = FREE_KNOTS): number[] {
  return Array.from({ length: count }, (_, i) => Math.round((wlMin + (wlMax - wlMin) * i / (count - 1)) * 100) / 100);
}

/** Change the type of a term: its values are replaced by the defaults of the new type (positions kept when both have a centre). */
export function retype(o: MOsc, type: OscType, emax: number, variant: 'single' | 'absorbing', knots?: number[]): MOsc {
  if (type === o.type) return o;
  if (type === 'free') return { ...makeOsc('free', emax, variant, undefined, knots), id: o.id };
  const prev = o.type !== 'free' ? o.params : [];
  const E = prev.find(p => p.id === 'E')?.value;
  const values = defaultOscValues(type);
  if (E !== undefined && type !== 'drude') values[1] = E;
  return { ...makeOsc(type, emax, variant, values), id: o.id };
}

export function epsParams(values: readonly number[], emax: number, variant: 'single' | 'absorbing'): MParam[] {
  const b = genOscBounds('gaussian', emax, variant);
  return EPS_IDS.map((id, j) => ({ id, name: EPS_NAMES[j], value: values[j], min: b.lb0[j], max: b.ub0[j], fit: true }));
}

/** Layout of the parameter vector x = [d, ε∞, UV, UV E, IR, term parameters…, free coefficients…]. */
export function layoutOf(m: MModel): { kinds: MixedKind[]; grids: number[][]; order: MOsc[] } {
  const reg = m.oscs.filter(o => o.type !== 'free'), free = m.oscs.filter(o => o.type === 'free');
  return { kinds: reg.map(o => o.type as MixedKind), grids: free.map(o => o.knots!), order: [...reg, ...free] };
}
export function modelOf(m: MModel): EpsModel {
  const { kinds, grids } = layoutOf(m);
  return mixedOscModel(kinds, grids);
}
export function pack(m: MModel): { x: number[]; lb: number[]; ub: number[]; params: MParam[] } {
  const { order } = layoutOf(m), params = [...m.eps, ...order.flatMap(o => o.params)];
  const t = m.thickness;
  return {
    x: [t.value, ...params.map(p => p.value)],
    lb: [t.fit ? t.min : t.value, ...params.map(p => (p.fit ? p.min : p.value))],
    ub: [t.fit ? t.max : t.value, ...params.map(p => (p.fit ? p.max : p.value))],
    params,
  };
}
/** The table with the values of x (x[0] = thickness). */
export function unpack(m: MModel, x: ArrayLike<number>): MModel {
  let i = 1;
  const take = (ps: MParam[]) => ps.map(p => ({ ...p, value: x[i++] }));
  const eps = take(m.eps), { order } = layoutOf(m);
  // a fitted Eg above its E0 is calculated as E0: the table shows the value that is used
  const gap = (o: MOsc, ps: MParam[]) => {
    if (o.type !== 'tauc-lorentz') return ps;
    const v = (id: string) => ps.find(p => p.id === id);
    const E = v('E'), C = v('C'), g = v('Eg');
    return E && C && g && (E.fit || g.fit) ? ps.map(p => (p === g ? { ...p, value: effectiveTaucGap(E.value, C.value, g.value) } : p)) : ps;
  };
  const filled = new Map(order.map(o => [o.id, { ...o, params: gap(o, take(o.params)) }]));
  return { ...m, eps, oscs: m.oscs.map(o => filled.get(o.id)!), thickness: { ...m.thickness, value: x[0] } };
}

/** The table of the engine's Gen-Osc fit: x without the thickness. */
export function tableFromGenOsc(kind: OscKind, count: number, x: ArrayLike<number>, emax: number, variant: 'single' | 'absorbing', thickness: MModel['thickness']): MModel {
  const np = MIXED_PARAMS[kind];
  const oscs = Array.from({ length: count }, (_, i) => makeOsc(kind, emax, variant, Array.from({ length: np }, (_, j) => x[4 + np * i + j])));
  return { eps: epsParams(Array.from({ length: 4 }, (_, j) => x[j]), emax, variant), oscs, thickness, variant };
}

// ───────────────────────── context ─────────────────────────
export interface Ctx { P: Problem; opt: AutofitOptions; points: readonly PsiDeltaPoint[]; range: { lo: number; hi: number } | null; fixedD: number | null; emax: number }
export function contextOf(points: readonly PsiDeltaPoint[], options: Partial<AutofitOptions>): Ctx {
  const opt: AutofitOptions = { ...DEFAULT_OPTIONS, ...options };
  const P = new Problem(points, opt);
  const fixedD = opt.fixedThicknessNm && opt.fixedThicknessNm > 0 ? opt.fixedThicknessNm : null;
  const b = opt.thicknessBoundsNm;
  let emax = 0; for (let i = 0; i < P.E.length; i++) emax = Math.max(emax, P.E[i]);
  return { P, opt, points, range: b ? { lo: b[0], hi: b[1] } : null, fixedD, emax };
}

/** The engine options of the film and the layer description the auto-fit page builds for the same layer (see target.runMain). */
export function filmOptions(base: Partial<AutofitOptions>, rangeNm: [number, number] | null, osc?: { kind: OscKindName; count: number | null }): Partial<AutofitOptions> {
  const film: LayerSpec = { kind: 'film', expectedNm: rangeNm ? rangeNm[0] : null, tolPct: null, ...(rangeNm ? { rangeNm } : {}) };
  const { range: _range, ...ro } = rangeOptions(film);
  void _range;
  return { ...base, targetModel: osc ? 'genosc' : 'auto', layers: [film], ...(osc ? { genosc: osc } : {}), ...ro };
}

// ───────────────────────── step results ─────────────────────────
export interface DataCheck { nObs: number; nWavelengths: number; aois: number[]; wlMin: number; wlMax: number; oxideNm: number; substrate: string; warnings: string[] }
export function runData(points: readonly PsiDeltaPoint[], options: Partial<AutofitOptions>): DataCheck {
  const { P, opt } = contextOf(points, options);
  const warnings: string[] = [];
  if (P.aois.length === 0) warnings.push('沒有可用的入射角。');
  if (P.wl.length < 40) warnings.push('波長點很少（少於 40 個），B-spline 與振子的結果可能不可靠。');
  return { nObs: P.nObs, nWavelengths: P.wl.length, aois: P.aois, wlMin: P.wl[0], wlMax: P.wl[P.wl.length - 1], oxideNm: opt.oxideNm, substrate: opt.substrate.kind === 'si' ? 'Si-final（內建）' : `實測基板「${opt.substrate.name}」`, warnings };
}

export interface CoarseOut {
  transparentMinNm: number; dMinNm: number; dMaxNm: number; fixedNm: number | null;
  curves: { n0: number; thicknessNm: number[]; mse: number[] }[];
  best: { thicknessNm: number; n0: number; mse: number };
}
/** The thickness × index grid of the Cauchy step (cauchy.ts, the same grid and the same sums), MSE per start index. */
export function runCoarse(points: readonly PsiDeltaPoint[], options: Partial<AutofitOptions>): CoarseOut {
  const { P, opt, fixedD } = contextOf(points, options);
  const tr = opt.transparentMinNm, T = P.obsWhere(w => P.wl[w] >= tr);
  if (T.length < 12) throw new Error(`擬合範圍內 ≥ ${tr} nm 的資料太少，無法做粗掃。請在「擬合設定」調整透明波段下限或擬合波長。`);
  const x2 = Float64Array.from(T, o => (1000 / P.wl[P.obsW[o]]) ** 2), out = new Float64Array(3), coef = new Float64Array(10 * T.length);
  const curves: CoarseOut['curves'] = [];
  let best = { thicknessNm: NaN, n0: NaN, mse: Infinity };
  for (const n0 of CAUCHY_START_N) {
    for (let i = 0; i < T.length; i++) P.prepare(T[i], n0 + 0.005 * x2[i], 0, coef, 10 * i);
    const th: number[] = [], mse: number[] = [];
    for (let d = fixedD ?? opt.thicknessMinNm; fixedD ? d === fixedD : d < opt.thicknessMaxNm; d = fixedD ? NaN : d + 3) {
      let s = 0;
      for (let i = 0; i < T.length; i++) {
        ncsFixedIndex(coef, 10 * i, d, out, 0);
        const b = 3 * T[i], e0 = out[0] - P.obs[b], e1 = out[1] - P.obs[b + 1], e2 = out[2] - P.obs[b + 2];
        s += e0 * e0 + e1 * e1 + e2 * e2;
      }
      const m = 1000 * Math.sqrt(s / (3 * T.length));
      th.push(d); mse.push(m);
      if (m < best.mse) best = { thicknessNm: d, n0, mse: m };
    }
    curves.push({ n0, thicknessNm: th, mse });
  }
  return { transparentMinNm: tr, dMinNm: opt.thicknessMinNm, dMaxNm: opt.thicknessMaxNm, fixedNm: fixedD, curves, best };
}

export interface CauchyOut {
  thicknessNm: number; A: number; B: number; C: number; mse: number; nObs: number;
  /** The transparent region the fit used (≥ this wavelength, nm) and the one that was asked for. */
  transparentMinNm: number; requestedNm: number;
  /** No transparent region: the thickness cannot be found from the Cauchy step; the B-spline step scans (or uses the fixed thickness). */
  noTransparent: boolean;
  candidates: { thicknessNm: number; mse: number }[];
  notes: string[]; warnings: AutofitWarning[];
  points: { wavelengthNm: number; aoiDeg: number; psiExp: number; deltaExp: number; psiCalc: number; deltaCalc: number }[];
}
/** Step 1 of engine.autofit: Cauchy on the transparent region, moved to longer wavelengths while it does not hold. */
export function runCauchy(points: readonly PsiDeltaPoint[], options: Partial<AutofitOptions>, hooks: Hooks = {}): CauchyOut {
  const { P, opt, fixedD } = contextOf(points, options);
  const dBounds = opt.thicknessBoundsNm ?? undefined, wMax = P.wl[P.wl.length - 1];
  const warnings: AutofitWarning[] = [], notes: string[] = [];
  const atBound = (c: CauchyResult) => c.A <= CAUCHY_A_BOUNDS[0] + 1e-3 || c.A >= CAUCHY_A_BOUNDS[1] - 1e-3;
  const bad = (c: CauchyResult) => c.mse > LIMITS.cauchyPoorMse || atBound(c);
  const fit = (t: number) => fitCauchy(P, t, opt.thicknessMinNm, opt.thicknessMaxNm, fixedD, dBounds);
  let tr = opt.transparentMinNm, c = fit(tr), noTransparent = false;
  if (!c) throw new Error(`擬合範圍內 ≥ ${tr} nm 的資料太少，無法做初始值（Cauchy）擬合。請在「擬合設定」調整透明波段下限或擬合波長。`);
  if (bad(c)) {
    const first = c;
    let ok = false;
    for (const step of [100, 250, 500]) {
      const t2 = opt.transparentMinNm + step;
      if (wMax - t2 < 150) break;
      if (hooks.shouldStop?.()) throw Object.assign(new Error('已停止'), { name: 'AbortError' });
      const c2 = fit(t2);
      if (!c2 || c2.nObs < 40) break;
      if (!bad(c2)) { c = c2; tr = t2; ok = true; break; }
    }
    const why = `≥ ${opt.transparentMinNm} nm 的初始值（Cauchy）MSE ${first.mse.toFixed(1)}${atBound(first) ? `、A = ${first.A.toFixed(3)} 停在範圍邊界` : ''}`;
    if (ok) notes.push(`${why}，透明波段已自動改為 ≥ ${tr} nm（初始值（Cauchy）MSE ${c.mse.toFixed(1)}）。`);
    else {
      c = first; noTransparent = true;
      notes.push(`${why}，改用更長波長（最多 +500 nm）仍不成立。`);
      if (fixedD) notes.push(`已固定膜厚 ${+fixedD.toFixed(3)} nm：B-spline 步驟用它，所有波長的 k 都放開。`);
      else warnings.push({ code: 'transparent', message: NO_TRANSPARENT_MESSAGE, detail: 'B-spline 步驟會改用膜厚掃描（吸收膜）。這個步驟的膜厚與 n 只是Cauchy在此假設下的數值，不要當成結果。' });
    }
  }
  const calc = new Float64Array(3), res = c;
  const pts = P.source.map((p, o) => ({ p, o })).filter(({ o }) => P.wl[P.obsW[o]] >= tr).map(({ p, o }) => {
    P.point(o, cauchyN(res, P.wl[P.obsW[o]]), 0, res.thicknessNm, calc, 0);
    const m = psiDeltaFromNcs(calc[0], calc[1], calc[2]);
    let dc = m.delta; while (dc - p.deltaDeg > 180) dc -= 360; while (p.deltaDeg - dc > 180) dc += 360;
    return { wavelengthNm: p.wavelengthNm, aoiDeg: p.aoiDeg, psiExp: p.psiDeg, deltaExp: p.deltaDeg, psiCalc: m.psi, deltaCalc: dc };
  });
  return {
    thicknessNm: c.thicknessNm, A: c.A, B: c.B, C: c.C, mse: c.mse, nObs: c.nObs, transparentMinNm: tr, requestedNm: opt.transparentMinNm, noTransparent,
    candidates: c.fits.slice(0, 8).map(f => ({ thicknessNm: f.x[0], mse: 1000 * Math.sqrt(f.S / Math.max(1, 3 * c!.nObs - 4)) })), notes, warnings, points: pts,
  };
}

/** B-spline: engine.autofit as the auto-fit page calls it for a single film (plain B-spline), or the KK B-spline. */
export function runBspline(points: readonly PsiDeltaPoint[], options: Partial<AutofitOptions>, kk: boolean, hooks: Hooks = {}): AutofitResult {
  if (!kk) return autofit(points, options, { ...hooks, absorbingScan: true });
  const film = options.layers?.[0];
  const range = film?.rangeNm ?? null;
  const spec: LayerSpec = { kind: 'film', expectedNm: null, tolPct: null, model: 'auto', start: 'auto', oscCount: undefined, rangeNm: range };
  const { targetModel: _t, genosc: _g, ...rest } = options;
  void _t; void _g;
  return runAutofit(points, { ...rest, kkSpline: true, layers: [spec] }, hooks);
}

// ───────────────────────── Gen-Osc ─────────────────────────
export interface GenOscOut {
  model: MModel;
  /** The ε the oscillators are fitted to (the B-spline's n, k; a KK B-spline at the fixed thickness when no transparent region). */
  target: { n: number[]; k: number[] } | null;
  steps: { count: number; mse: number; thicknessNm: number }[];
  chosen: number; reachedMax: boolean; auto: boolean; kind: OscKindName; absorbing: boolean;
  notes: string[];
  /** RMS misfit of ε1, ε2 to the target. */
  epsRms: { eps1: number; eps2: number };
}
const fin = (v: number) => (Number.isFinite(v) ? v : 0);
const stopped = () => Object.assign(new Error('已停止'), { name: 'AbortError' });
const absorbingOf = (base: AutofitResult) => !!(base.scan || base.fullBandAbsorbing);

/** The ε the oscillators are matched to: base n, k, except a film with fixed thickness and no transparent region (KK B-spline at that thickness). */
export function epsTargetOf(ctx: Ctx, base: AutofitResult, hooks: Hooks = {}): { n: ArrayLike<number>; k: ArrayLike<number>; d: number; mse: number; notes: string[] } {
  if (base.fullBandAbsorbing && !base.scan) {
    hooks.onProgress?.({ stage: 'KK B-spline（固定膜厚，所有波長）', fraction: 0.15 });
    const kk = new AbsorbingFitter(ctx.P, ctx.opt, hooks).fitFixed(ctx.fixedD!).best;
    return { n: kk.n, k: kk.k, d: ctx.fixedD!, mse: kk.mse, notes: [`固定膜厚 ${ctx.fixedD} nm、找不到透明波段：起點改用 KK 一致的 B-spline（所有波長的 n、k 放開，MSE ${kk.mse.toFixed(3)}），不用 k = 0 的結果。`] };
  }
  return { n: base.n, k: base.k, d: base.thicknessNm, mse: base.mse, notes: [] };
}

/**
 * 自動建立: genosc.ts / genoscAbsorb.ts themselves (the same function, the same numbers) for `count` oscillators of `kind` (null = automatic
 * count). The table that comes out is the chosen step's table *before* its Ψ/Δ refit (`xe`); the last page does that refit.
 */
export function buildGenOsc(ctx: Ctx, base: AutofitResult, o: { kind: OscKindName; count: number | null }, hooks: Hooks = {}): GenOscOut {
  const { P, fixedD, range } = ctx, kind = o.kind;
  if (o.count !== null && !(Number.isInteger(o.count) && o.count >= 1 && o.count <= GENOSC_MAX)) throw new Error(`振子個數要是 1–${GENOSC_MAX} 的整數。`);
  P.setShift(base.aoiShiftDeg);
  const absorbing = absorbingOf(base), variant = absorbing ? 'absorbing' as const : 'single' as const;
  const start = epsTargetOf(ctx, base, hooks);
  const notes = [...start.notes];
  const onStep = (k: number, mse: number) => hooks.onProgress?.({ stage: `Gen-Osc（${MIXED_LABEL[kind]}）${k} 個振子，MSE ${mse.toFixed(2)}`, fraction: Math.min(0.95, 0.1 + 0.09 * k) });
  const run = absorbing
    ? fitGenOscAbsorbing(P, { n: start.n, k: start.k, d: start.d, mse: start.mse }, { kind, count: o.count, dBounds: range ? [range.lo, range.hi] : null, fixedD, shouldStop: hooks.shouldStop, onStep })
    : fitGenOsc(P, { n: base.n, k: base.k, d: base.thicknessNm }, { kind, count: o.count, dBounds: range ? [range.lo, range.hi] : null, fixedD, shouldStop: hooks.shouldStop, onStep });
  const d0 = fixedD ?? start.d;
  let dLo = 0.7 * d0, dHi = 1.3 * d0;
  if (fixedD !== null) { dLo = dHi = fixedD; }
  else if (range) { dLo = Math.max(dLo, range.lo); dHi = Math.min(dHi, range.hi); if (dLo > dHi) dLo = dHi = Math.min(range.hi, Math.max(range.lo, d0)); }
  const s = run.steps[run.chosen];
  if (run.reachedMax) notes.push(`自動個數已加到上限 ${GENOSC_MAX} 個仍未停止；採用 MSE 最低的 ${s.count} 個（MSE ${s.mse.toFixed(3)}）。`);
  else if (o.count === null) notes.push(`自動個數：採用 ${s.count} 個（MSE ${s.mse.toFixed(3)}）。`);
  if (absorbing) notes.push('膜整段波長都有吸收：振子與極點的界線比一般 Gen-Osc 寬，每次加振子試多組中心與寬度。');
  const model = tableFromGenOsc(kind, s.count, s.xe, ctx.emax, variant, { value: Math.min(dHi, Math.max(dLo, d0)), min: dLo, max: dHi, fit: fixedD === null });
  return {
    model, target: base.fullBandAbsorbing && !base.scan ? { n: Array.from(start.n), k: Array.from(start.k) } : null,
    steps: run.steps.map(q => ({ count: q.count, mse: q.mse, thicknessNm: q.d })), chosen: run.chosen, reachedMax: run.reachedMax, auto: o.count === null, kind, absorbing, notes,
    epsRms: epsMisfit(P, model, { n: start.n, k: start.k }),
  };
}

/** RMS of ε1 and ε2 of the table against the target n, k on the fitted wavelengths. */
export function epsMisfit(P: Problem, m: MModel, t: { n: ArrayLike<number>; k: ArrayLike<number> }): { eps1: number; eps2: number } {
  const nw = P.E.length, re = new Float64Array(nw), im = new Float64Array(nw), x = pack(m).x.slice(1);
  modelOf(m).eval(P.E, x, re, im);
  let a = 0, b = 0;
  for (let i = 0; i < nw; i++) { const n = t.n[i], k = t.k[i]; a += (re[i] - (n * n - k * k)) ** 2; b += (im[i] - 2 * n * k) ** 2; }
  return { eps1: Math.sqrt(a / nw), eps2: Math.sqrt(b / nw) };
}

/** 依目前表格擬合 ε: the table (any types, bounds and locks) fitted to the target ε from its own values; thickness is not touched. */
export function fitEps(ctx: Ctx, m: MModel, target: { n: ArrayLike<number>; k: ArrayLike<number> }, hooks: Hooks = {}): { model: MModel; rms: { eps1: number; eps2: number } } {
  const { P } = ctx, E = P.E, nw = E.length, model = modelOf(m), pk = pack(m);
  const lb = pk.lb.slice(1), ub = pk.ub.slice(1), x0 = pk.x.slice(1).map((v, i) => (ub[i] > lb[i] ? Math.min(ub[i] - 1e-9, Math.max(lb[i] + 1e-9, v)) : v));
  const tR = new Float64Array(nw), tI = new Float64Array(nw), eR = new Float64Array(nw), eI = new Float64Array(nw), dR = new Float64Array(nw), dI = new Float64Array(nw);
  for (let i = 0; i < nw; i++) { const n = target.n[i], k = target.k[i]; tR[i] = n * n - k * k; tI[i] = 2 * n * k; }
  const w = m.variant === 'absorbing' ? 1 : 2;
  hooks.onProgress?.({ stage: '擬合 ε（依目前表格）', fraction: 0.2 });
  const f = boundedLsq({
    f: xx => { model.eval(E, xx, eR, eI); const r = new Float64Array(2 * nw); for (let i = 0; i < nw; i++) { r[i] = fin(eR[i] - tR[i]); r[nw + i] = w * fin(eI[i] - tI[i]); } return r; },
    jac: (xx, _r, free) => Array.from(free, p => { model.deriv(E, xx, p, dR, dI); const c = new Float64Array(2 * nw); for (let i = 0; i < nw; i++) { c[i] = fin(dR[i]); c[nw + i] = w * fin(dI[i]); } return c; }),
  }, x0, { lb, ub, xScale: x0.map(v => Math.max(Math.abs(v), 0.05)), maxNfev: m.variant === 'absorbing' ? 120 : 200, shouldStop: hooks.shouldStop });
  const out = unpack(m, [m.thickness.value, ...f.x]);
  return { model: out, rms: epsMisfit(P, out, target) };
}

/** 最終擬合（Final Fit）: the measured Ψ/Δ fitted with the table; thickness inside its limits. */
export function fitFinal(ctx: Ctx, m: MModel, hooks: Hooks = {}): { model: MModel; mse: number; nFree: number } {
  const { P } = ctx, pk = pack(m), model = modelOf(m);
  const layered = new Layered(P, [{ model, dIdx: 0, pOff: 1 }]);
  hooks.onProgress?.({ stage: '擬合量測的 Ψ/Δ', fraction: 0.3 });
  // a value outside its limits (typed by hand) starts on the limit; a value inside is not touched
  const x0 = pk.x.map((v, i) => Math.min(pk.ub[i], Math.max(pk.lb[i], v)));
  const q = boundedLsq({ f: layered.f, jac: layered.jac }, x0, { lb: pk.lb, ub: pk.ub, xScale: x0.map(v => Math.max(Math.abs(v), 0.05)), maxNfev: m.variant === 'absorbing' ? 80 : 60, shouldStop: hooks.shouldStop });
  const nFree = pk.lb.filter((v, i) => pk.ub[i] > v).length;
  return { model: unpack(m, q.x), mse: layered.mse(q.S, nFree), nFree };
}

// ───────────────────────── evaluation (no fitting) ─────────────────────────
export interface Evaluation {
  mse: number; nFree: number;
  wavelengthNm: number[]; n: number[]; k: number[]; eps1: number[]; eps2: number[];
  points: AutofitResult['points'];
  minEps2: number;
}
/** The curves and MSE of the table as it is (used while the parameters are being edited, and for the downloads). */
export function evaluate(ctx: Ctx, m: MModel): Evaluation {
  const { P } = ctx, pk = pack(m), model = modelOf(m), layered = new Layered(P, [{ model, dIdx: 0, pOff: 1 }]);
  const x = Float64Array.from(pk.x), r = layered.f(x);
  let S = 0; for (let i = 0; i < r.length; i++) S += r[i] * r[i];
  const nFree = pk.lb.filter((v, i) => pk.ub[i] > v).length;
  const nw = P.E.length, re = new Float64Array(nw), im = new Float64Array(nw);
  model.eval(P.E, x.subarray(1), re, im);
  const nk = layered.nkOf(x, 0);
  let minEps2 = Infinity; for (let i = 0; i < nw; i++) minEps2 = Math.min(minEps2, im[i]);
  return { mse: Number.isFinite(S) ? layered.mse(S, nFree) : Infinity, nFree, wavelengthNm: Array.from(P.wl), n: nk.n, k: nk.k, eps1: Array.from(re), eps2: Array.from(im), points: layered.points(x), minEps2 };
}

const onBound = (v: number, lo: number, hi: number) => hi > lo && (Math.abs(v - lo) <= 1e-6 * Math.max(1, Math.abs(lo)) || Math.abs(v - hi) <= 1e-6 * Math.max(1, Math.abs(hi)));

/** The result of the table in the form of an auto-fit result (n/k and Ψ/Δ downloads are the auto page's functions on it). */
export function resultOf(ctx: Ctx, baseIn: AutofitResult | null, m: MModel, ev: Evaluation = evaluate(ctx, m)): AutofitResult {
  const base = baseIn ?? stubBase(ctx, m);
  const { P, range } = ctx, model = modelOf(m), pk = pack(m);
  const kAt = (wl: number) => { const re = new Float64Array(1), im = new Float64Array(1); model.eval([HC / wl], pk.x.slice(1), re, im); return nkOfEps(re[0], im[0])[1]; };
  const peaks = findPeaksFn(kAt, P.wl[0], P.wl[P.wl.length - 1]);
  const warnings: AutofitWarning[] = base.warnings.filter(w => w.code === 'transparent' || w.code === 'thickness');
  if (ev.mse > LIMITS.poorMse) warnings.push({ code: 'mse', message: `擬合不佳（MSE ${ev.mse.toFixed(1)}），結果不可直接使用。` });
  if (ev.minEps2 < -1e-10) warnings.push({ code: 'peak', message: `ε2 在某些波長是負的（最小 ${ev.minEps2.toFixed(3)}），這不是物理的吸收（自由修正項或振子設定造成）。` });
  const res: AutofitResult = {
    ...base, model: 'genosc', thicknessNm: m.thickness.value, thicknessFixed: !m.thickness.fit, mse: ev.mse,
    wavelengthNm: ev.wavelengthNm, n: ev.n, k: ev.k, peaks, spline: undefined, points: ev.points,
    candidates: [], kk: { maxDevN: 0, rmsDevN: 0, consistent: true, checked: false }, maxJumpN: 0, warnings, notes: [...base.notes],
    genosc: undefined,
  };
  res.thicknessRange = range ? { ...range, atBound: onBound(m.thickness.value, range.lo, range.hi) } : null;
  return res;
}

/** What a model opened from a file has instead of a B-spline result (the downloads and the peak search need these fields). */
export function stubBase(ctx: Ctx, m: Pick<MModel, 'thickness'>): AutofitResult {
  return {
    thicknessNm: m.thickness.value, thicknessUndetermined: false, thicknessFixed: !m.thickness.fit, mse: NaN, aoiShiftDeg: 0, wavelengthNm: Array.from(ctx.P.wl), n: [], k: [], peaks: [], points: [],
    candidates: [], kk: { maxDevN: 0, rmsDevN: 0, consistent: true, checked: false }, maxJumpN: 0, warnings: [], notes: [], seconds: 0, options: ctx.opt,
  } as AutofitResult;
}

// ───────────────────────── a synthetic film (for the checks) ─────────────────────────
/** Ψ/Δ of the table on a wavelength grid and angles (no noise). */
export function simulate(m: MModel, wavelengthsNm: number[], aois: number[], opt: Partial<AutofitOptions> = {}): PsiDeltaPoint[] {
  const pts: PsiDeltaPoint[] = [];
  for (const a of aois) for (const w of wavelengthsNm) pts.push({ wavelengthNm: w, aoiDeg: a, psiDeg: 45, deltaDeg: 90 });
  const P = new Problem(pts, { fitMinNm: null, fitMaxNm: null, aois: null, oxideNm: opt.oxideNm ?? 0, substrate: opt.substrate ?? { kind: 'si' } });
  const pk = pack(m), layered = new Layered(P, [{ model: modelOf(m), dIdx: 0, pOff: 1 }]);
  return layered.points(Float64Array.from(pk.x)).map(p => ({ wavelengthNm: p.wavelengthNm, aoiDeg: p.aoiDeg, psiDeg: p.psiCalc, deltaDeg: p.deltaCalc }));
}
void cauchyModel; void ncsFromPsiDelta;

// ───────────────────────── the saved state of the step page ─────────────────────────
export const MANUAL_STAGES = [
  { id: 'data', name: '資料檢查', description: '確認這次擬合用的資料、角度、波長範圍和基板。' },
  { id: 'coarse', name: '粗掃', description: '在膜厚範圍內逐點掃描，看各起始折射率下 MSE 對膜厚的曲線。' },
  { id: 'cauchy', name: 'Cauchy', description: '用透明波段（k = 0）的Cauchy 模型擬合膜厚與 n；不成立時改用更長波長。' },
  { id: 'bspline', name: 'B-Spline', description: '自由形式的 n、k（與自動擬合頁同一個計算）；整段都吸收的膜用膜厚掃描。' },
  { id: 'genosc', name: 'Gen-Osc', description: '用振子逼近 B-spline 的 n、k：可混用 Gaussian、Lorentz、Tauc-Lorentz、Drude 與自由 B-spline 修正。' },
  { id: 'final', name: '最終擬合（Final Fit）', description: '混合模型直接擬合量測的 Ψ/Δ。' },
] as const;
export type ManualStageId = (typeof MANUAL_STAGES)[number]['id'];
export const STAGE_IDS = MANUAL_STAGES.map(s => s.id) as ManualStageId[];

export interface ManualSettings { kk: boolean; oscKind: OscKindName; oscCount: number | null }
export interface ManualSnapshot { /** ± of the fit the snapshot was taken after (only when it was fitted and not edited since). */ uncertainty?: Uncertainty | null; model: MModel | null; /** Several layers or a layer that is not an oscillator table: the layers (model is then null). */ layers?: MLayer[]; genosc?: GenOscSummary; fitted: boolean; epsRms?: { eps1: number; eps2: number } | null }
export interface ManualCandidate { id: string; name: string; stage: number; snapshot: ManualSnapshot }
export type GenOscSummary = Omit<GenOscOut, 'model' | 'target'>;
export interface ManualFitState {
  version: 2;
  stage: number;
  settings: ManualSettings;
  /** Signature of the inputs each finished step was run on; a step is out of date when its signature differs from the current one. */
  sig: Partial<Record<ManualStageId, string>>;
  done: Partial<Record<ManualStageId, boolean>>;
  data?: DataCheck; coarse?: CoarseOut; cauchy?: CauchyOut;
  /** The B-spline result (the n, k the oscillators are fitted to). */
  base?: AutofitResult;
  genosc?: GenOscSummary;
  /** The live table: Gen-Osc builds it; the user edits it; the last step fits it. */
  model?: MModel;
  /** The manual model when it is not a single oscillator table (src/autofit/manualStack.ts: layersOf). When set, `model` is not used. */
  layers?: MLayer[];
  /** The layers before the last 擬合 (the 還原 button puts them back). */
  restoreLayers?: MLayer[] | null;
  /** The table was fitted to the measured Ψ/Δ on the last step (and not edited since). */
  fitted?: boolean;
  /** ± of the last 擬合 (uncertainty.ts). Cleared by every edit (withLayers); the page also hides it while the inputs are out of date. */
  uncertainty?: Uncertainty | null;
  epsRms?: { eps1: number; eps2: number } | null;
  /** The ε target of the table when it is not the B-spline's (fixed thickness, no transparent region: KK B-spline). */
  target?: { n: number[]; k: number[] } | null;
  /** The table before the last 擬合 (the 還原 button puts it back). */
  restore?: MModel | null;
  /** Where the table came from (shown next to the model). */
  source?: 'built' | 'file' | 'auto' | 'edited';
  candidates: ManualCandidate[];
}
export const newManualFit = (settings?: Partial<ManualSettings>): ManualFitState => ({
  version: 2, stage: 0, settings: { kk: false, oscKind: 'gaussian', oscCount: null, ...settings }, sig: {}, done: {}, candidates: [],
});

/** Typed arrays and non-finite numbers become plain JSON (the state is saved with the project). */
export function plain<T>(v: T): T {
  return JSON.parse(JSON.stringify(v, (_k, x) => (ArrayBuffer.isView(x) ? Array.from(x as unknown as ArrayLike<number>) : typeof x === 'number' && !Number.isFinite(x) ? (Number.isNaN(x) ? null : x > 0 ? 1e308 : -1e308) : x)));
}

/** A short signature of what a step depends on (the data, and the options the engine reads). */
export function signature(points: readonly PsiDeltaPoint[], options: Partial<AutofitOptions>, upTo: ManualStageId): Record<ManualStageId, string> {
  let a = 0, b = 0;
  for (const p of points) { a += p.psiDeg * 1.000001 + p.wavelengthNm; b += p.deltaDeg * 0.999999 + p.aoiDeg; }
  const { layers, genosc, targetModel, ...rest } = options;
  void genosc; void targetModel;
  const film = layers?.[0];
  const data = JSON.stringify([points.length, +a.toFixed(6), +b.toFixed(6), rest]);
  const range = JSON.stringify(film?.rangeNm ?? null);
  void upTo;
  return { data, coarse: data + range, cauchy: data + range, bspline: data + range, genosc: data + range, final: data + range };
}

/** Which finished steps no longer match the inputs (and the steps after them). */
export function staleStages(st: ManualFitState, sig: Record<ManualStageId, string>): ManualStageId[] {
  const out: ManualStageId[] = [];
  let bad = false;
  for (const id of STAGE_IDS) {
    if (!st.done[id]) continue;
    if (st.sig[id] !== undefined && st.sig[id] !== sig[id]) bad = true;
    if (bad) out.push(id);
  }
  return out;
}
export function invalidate(st: ManualFitState, ids: readonly ManualStageId[]): ManualFitState {
  if (!ids.length) return st;
  const done = { ...st.done }; for (const id of ids) done[id] = false;
  return { ...st, done };
}

export type ManualOp = ManualStageId | 'genosc-fit';
export interface ManualInput { op: ManualOp; points: PsiDeltaPoint[]; options: Partial<AutofitOptions>; state: ManualFitState }
export interface ManualHooks { onProgress?: (p: { stage: string; fraction: number }) => void; shouldStop?: () => boolean }

const OSC_KINDS_OK: readonly string[] = ['gaussian', 'lorentz', 'tauc-lorentz'];
/** The engine options of a step: the project's options with the film of the manual page and (Gen-Osc) the chosen oscillators. */
export function stepOptions(options: Partial<AutofitOptions>, s: ManualSettings): Partial<AutofitOptions> {
  const kind = OSC_KINDS_OK.includes(s.oscKind) ? s.oscKind : 'gaussian';
  return { ...options, targetModel: 'genosc', genosc: { kind, count: s.oscCount }, kkSpline: s.kk || undefined };
}

/** One step (or one fit of the Gen-Osc/last step) of the page; returns the new state. */
export function runManualFitStage(inp: ManualInput, hooks: ManualHooks = {}): ManualFitState {
  const { op, points, state } = inp, s = state.settings, opts = stepOptions(inp.options, s);
  const sig = signature(points, opts, 'final');
  const mark = (id: ManualStageId, patch: Partial<ManualFitState>): ManualFitState => {
    const idx = STAGE_IDS.indexOf(id);
    // a new result of a step makes every later result out of date (the table the user may have edited stays)
    const done: ManualFitState['done'] = {}; STAGE_IDS.forEach((k, i) => { if (i < idx) done[k] = state.done[k]; });
    done[id] = true;
    return { ...state, ...patch, done, sig: { ...state.sig, [id]: sig[id] }, stage: Math.max(state.stage, idx) };
  };
  const hk: Hooks = { shouldStop: hooks.shouldStop, onProgress: hooks.onProgress };
  switch (op) {
    case 'data': return mark('data', { data: runData(points, opts) });
    case 'coarse': return mark('coarse', { coarse: runCoarse(points, opts) });
    case 'cauchy': return mark('cauchy', { cauchy: runCauchy(points, opts, hk) });
    case 'bspline': {
      const base = runBspline(points, opts, s.kk, hk);
      return mark('bspline', { base: plain(base) });
    }
    case 'genosc': {
      if (!state.base) throw new Error('請先完成 B-Spline 步驟。');
      const ctx = contextOf(points, opts);
      const g = buildGenOsc(ctx, state.base, { kind: s.oscKind, count: s.oscCount }, hk);
      const { model, target, ...summary } = g;
      return mark('genosc', { genosc: plain(summary), model: plain(model), target: target ? plain(target) : null, fitted: false, epsRms: summary.epsRms });
    }
    case 'genosc-fit': {
      if (!state.base || !state.model) throw new Error('請先在 Gen-Osc 建立振子表。');
      const ctx = contextOf(points, opts);
      const t = state.target ?? state.base;
      const f = fitEps(ctx, state.model, t, hk);
      return { ...state, model: plain(f.model), fitted: false, epsRms: f.rms, done: { ...state.done, genosc: true }, sig: { ...state.sig, genosc: sig.genosc } };
    }
    case 'final': {
      if (!state.model) throw new Error('請先在 Gen-Osc 建立振子表。');
      const ctx = contextOf(points, opts);
      if (state.base) ctx.P.setShift(state.base.aoiShiftDeg);
      const f = fitFinal(ctx, state.model, hk);
      return mark('final', { model: plain(f.model), fitted: true, restore: plain(state.model) });
    }
  }
}

/** The curves and result of the table as it is (needs the B-spline result for the shift and the flags). */
export function evaluateState(points: readonly PsiDeltaPoint[], options: Partial<AutofitOptions>, st: ManualFitState): { ctx: Ctx; ev: Evaluation; result: AutofitResult | null } | null {
  if (!st.model) return null;
  const ctx = contextOf(points, stepOptions(options, st.settings));
  if (st.base) ctx.P.setShift(st.base.aoiShiftDeg);
  const ev = evaluate(ctx, st.model);
  return { ctx, ev, result: resultOf(ctx, st.base ?? null, st.model, ev) };
}

// ───────────────────────── editing the table ─────────────────────────
export const MIN_GAP = 1e-9;

/** Replace one parameter of the table (value clamped into its limits; limits kept ordered, the value follows them). */
export function setParam(m: MModel, target: { osc: string | null; param: string }, patch: Partial<Pick<MParam, 'value' | 'min' | 'max' | 'fit'>>): MModel {
  const upd = (p: MParam): MParam => {
    if (p.id !== target.param) return p;
    const q = { ...p, ...patch };
    if (!(q.min <= q.max)) { if (patch.min !== undefined) q.max = q.min; else q.min = q.max; }
    q.value = Math.min(q.max, Math.max(q.min, q.value));
    return q;
  };
  if (target.osc === null) return { ...m, eps: m.eps.map(upd), };
  return { ...m, oscs: m.oscs.map(o => (o.id === target.osc ? { ...o, params: o.params.map(upd) } : o)) };
}
export function setThickness(m: MModel, patch: Partial<MModel['thickness']>): MModel {
  const t = { ...m.thickness, ...patch };
  if (!(t.min <= t.max)) { if (patch.min !== undefined) t.max = t.min; else t.min = t.max; }
  t.value = Math.min(t.max, Math.max(t.min, t.value));
  return { ...m, thickness: t };
}
/** Lock or unlock every parameter of one term. */
export function setOscFit(m: MModel, oscId: string, fit: boolean): MModel {
  return { ...m, oscs: m.oscs.map(o => (o.id === oscId ? { ...o, params: o.params.map(p => ({ ...p, fit })) } : o)) };
}
export const canAdd = (m: MModel) => m.oscs.length < MAX_OSCS;
export function addOsc(m: MModel, o: MOsc): MModel {
  if (!canAdd(m)) throw new Error(`最多 ${MAX_OSCS} 項。`);
  return { ...m, oscs: [...m.oscs, o] };
}
export function duplicateOsc(m: MModel, oscId: string): MModel {
  if (!canAdd(m)) throw new Error(`最多 ${MAX_OSCS} 項。`);
  const i = m.oscs.findIndex(o => o.id === oscId);
  if (i < 0) return m;
  const o = m.oscs[i], copy: MOsc = { ...o, id: newId(), params: o.params.map(p => ({ ...p })), knots: o.knots ? [...o.knots] : undefined };
  return { ...m, oscs: [...m.oscs.slice(0, i + 1), copy, ...m.oscs.slice(i + 1)] };
}
export function deleteOsc(m: MModel, oscId: string): MModel { return { ...m, oscs: m.oscs.filter(o => o.id !== oscId) }; }
export function changeType(m: MModel, oscId: string, type: OscType, emax: number, knots?: number[]): MModel {
  return { ...m, oscs: m.oscs.map(o => (o.id === oscId ? retype(o, type, emax, m.variant, knots) : o)) };
}

/** A new term where the table's ε2 is farthest below the target ε2 (the same rule as the engine's next oscillator). */
export function newOscFor(ctx: Ctx, m: MModel, type: OscType, target: { n: ArrayLike<number>; k: ArrayLike<number> } | null, knotCount = FREE_KNOTS): MOsc {
  const P = ctx.P;
  if (type === 'free') return makeOsc('free', ctx.emax, m.variant, undefined, freeKnots(P.wl[0], P.wl[P.wl.length - 1], knotCount));
  if (type === 'drude' || !target) return makeOsc(type, ctx.emax, m.variant);
  const nw = P.E.length, re = new Float64Array(nw), im = new Float64Array(nw);
  modelOf(m).eval(P.E, pack(m).x.slice(1), re, im);
  let j = 0, best = -Infinity;
  for (let i = 0; i < nw; i++) { const r = 2 * target.n[i] * target.k[i] - im[i]; if (r > best) { best = r; j = i; } }
  const { lb, ub } = oscBounds(type, ctx.emax, m.variant), v = defaultOscValues(type, { E0: P.E[j], amp: Math.max(best, 0.3) });
  return makeOsc(type, ctx.emax, m.variant, v.map((x, i) => Math.min(ub[i], Math.max(lb[i], x))));
}

/** The default state a project starts from: the oscillator type and count of the project's first layer when it is an oscillator model. */
export function initialSettings(layerModel: string | undefined, count: number | null | undefined): ManualSettings {
  const kind = layerModel === 'gaussian' || layerModel === 'lorentz' || layerModel === 'tauc-lorentz' ? layerModel : 'gaussian';
  return { kk: false, oscKind: kind, oscCount: kind === layerModel ? count ?? null : null };
}
export const snapshotOf = (st: ManualFitState): ManualSnapshot => (st.layers
  ? { model: null, layers: plain(st.layers), genosc: st.genosc, fitted: !!st.fitted, epsRms: st.epsRms ?? null, ...(st.fitted && st.uncertainty ? { uncertainty: plain(st.uncertainty) } : {}) }
  : { model: st.model ? plain(st.model) : null, genosc: st.genosc, fitted: !!st.fitted, epsRms: st.epsRms ?? null });
export function restoreSnapshot(st: ManualFitState, c: ManualCandidate): ManualFitState {
  const layers = c.snapshot.layers ? plain(c.snapshot.layers) : undefined;
  return { ...st, model: c.snapshot.model && !layers ? plain(c.snapshot.model) : undefined, layers, genosc: c.snapshot.genosc, fitted: c.snapshot.fitted, epsRms: c.snapshot.epsRms ?? null, stage: Math.max(st.stage, c.stage) };
}
/** Everything except the candidates (the undo history keeps these, the candidates are kept apart). */
export const withoutCandidates = (st: ManualFitState): ManualFitState => ({ ...st, candidates: [] });

// ───────────────────────── project files ─────────────────────────
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
function validParam(p: unknown): p is MParam {
  const q = p as MParam;
  return !!q && typeof q.id === 'string' && isNum(q.value) && isNum(q.min) && isNum(q.max) && q.min <= q.max && typeof q.fit === 'boolean';
}
/** Why a saved table cannot be used (null = fine). */
export function modelProblem(m: unknown): string | null {
  const x = m as MModel | undefined;
  if (!x || typeof x !== 'object') return '沒有振子表';
  if (!Array.isArray(x.eps) || x.eps.length !== 4 || !x.eps.every(validParam)) return '基本項格式不對';
  if (!x.thickness || !isNum(x.thickness.value) || !isNum(x.thickness.min) || !isNum(x.thickness.max)) return '膜厚格式不對';
  if (x.variant !== 'single' && x.variant !== 'absorbing') return '變體不明';
  if (!Array.isArray(x.oscs) || x.oscs.length > MAX_OSCS) return `振子數超過 ${MAX_OSCS}`;
  for (const o of x.oscs) {
    if (!o || typeof o.id !== 'string' || !OSC_TYPES.includes(o.type)) return '振子類型不明';
    if (!Array.isArray(o.params) || !o.params.every(validParam)) return '振子參數格式不對';
    const want = o.type === 'free' ? 2 * (o.knots?.length ?? -1) : MIXED_PARAMS[o.type];
    if (o.params.length !== want) return '振子參數個數不對';
    if (o.type === 'free' && (!Array.isArray(o.knots) || o.knots.length < 4 || !o.knots.every((w, i, a) => isNum(w) && (i === 0 || w > a[i - 1])))) return '自由修正的控制點不對';
  }
  return null;
}
const validThickness = (t: unknown) => { const q = t as MThickness | undefined; return !!q && isNum(q.value) && isNum(q.min) && isNum(q.max) && q.min <= q.max && typeof q.fit === 'boolean'; };
/** A saved mixed layer: absent is fine (an old file), present it must be complete. */
const validMix = (m: unknown) => m === undefined || (!!m && typeof (m as MMix).on === 'boolean' && validThickness((m as MMix).thickness) && (m as MMix).thickness.min >= 0);
/** Why saved layers cannot be used (null = fine). */
export function layersProblem(ls: unknown): string | null {
  if (!Array.isArray(ls) || ls.length < 1 || ls.length > MAX_LAYERS) return `層數要是 1–${MAX_LAYERS}`;
  for (const l of ls as MLayer[]) {
    if (!l || typeof l !== 'object' || typeof l.id !== 'string' || typeof l.name !== 'string') return '層的格式不對';
    if (!validMix(l.surface) || !validMix(l.iface)) return '表面粗糙層或介面層的格式不對';
    if (l.type === 'osc') { const why = modelProblem(l.model); if (why) return `振子層：${why}`; }
    else if (l.type === 'cauchy') {
      if (!validThickness(l.thickness)) return 'Cauchy 層的膜厚格式不對';
      if (!Array.isArray(l.params) || l.params.length !== 3 || !l.params.every(validParam) || l.params.map(p => p.id).join() !== 'A,B,C') return 'Cauchy 層的參數格式不對';
    } else if (l.type === 'nk') {
      const t = l.nk;
      if (!validThickness(l.thickness)) return '已知 n/k 層的膜厚格式不對';
      if (!t || typeof t.name !== 'string' || !Array.isArray(t.wavelengthNm) || !Array.isArray(t.n) || !Array.isArray(t.k) || t.n.length !== t.wavelengthNm.length || t.k.length !== t.wavelengthNm.length
        || ![...t.wavelengthNm, ...t.n, ...t.k].every(isNum)) return '已知 n/k 層的資料格式不對';
    } else return '層的類型不明';
  }
  return null;
}
/** The saved manual-fit state of a project file; null when the file has none or it cannot be used (an old file keeps opening). */
export function readManualFit(raw: unknown): { state: ManualFitState | null; warning?: string } {
  if (raw === undefined || raw === null) return { state: null };
  const s = raw as ManualFitState;
  if (typeof s !== 'object' || s.version !== 2 || !Array.isArray(s.candidates) || !s.settings || !s.done || !s.sig) return { state: null, warning: '專案裡的手動擬合紀錄格式不明，已略過；請重新做手動擬合。' };
  if (s.layers !== undefined) { const why = layersProblem(s.layers); if (why) return { state: null, warning: `專案裡的手動擬合模型不能用（${why}），已略過。` }; }
  else if (s.model !== undefined) { const why = modelProblem(s.model); if (why) return { state: null, warning: `專案裡的手動擬合振子表不能用（${why}），已略過。` }; }
  const candidates = s.candidates.filter(c => c && typeof c.id === 'string' && (c.snapshot?.layers ? layersProblem(c.snapshot.layers) === null : (c.snapshot?.model === null || (c.snapshot && modelProblem(c.snapshot.model) === null))));
  const dropped = s.candidates.length - candidates.length;
  return { state: { ...s, candidates, stage: Math.min(MANUAL_STAGES.length - 1, Math.max(0, Math.floor(isNum(s.stage) ? s.stage : 0))) }, warning: dropped ? `有 ${dropped} 個手動擬合候選格式不對，已略過。` : undefined };
}

// ───────────────────────── model file (結構、類型、參數、上下限、是否擬合；不含量測資料) ─────────────────────────
export const MODEL_FILE_FORMAT = 'autoellipso-model';
export interface ModelFile { format: typeof MODEL_FILE_FORMAT; version: 1; model: MModel }
export function modelToFileText(m: MModel): string {
  const file: ModelFile = { format: MODEL_FILE_FORMAT, version: 1, model: plain(m) };
  return JSON.stringify(file, null, 2);
}
/** A model file read back; `error` says why a file cannot be used (the caller then leaves the current model alone). */
export function parseModelFile(text: string): { model: MModel | null; error?: string } {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return { model: null, error: '不是有效的 JSON 檔（檔案內容無法解析）。' }; }
  const f = raw as Partial<ModelFile> | null;
  if (!f || typeof f !== 'object') return { model: null, error: '檔案內容不是模型檔。' };
  if (f.format !== MODEL_FILE_FORMAT) return { model: null, error: '這不是 AutoEllipso 的模型檔（缺少 format 標記）；專案檔請用「開啟專案」。' };
  if (f.version !== 1) return { model: null, error: `模型檔版本 ${String(f.version)} 不支援（只支援版本 1）。` };
  const why = modelProblem(f.model);
  if (why) return { model: null, error: `模型檔內容不正確：${why}。` };
  return { model: plain(f.model as MModel) };
}

// ───────────────────────── from the auto-fit page ─────────────────────────
/** The oscillator table of an auto-fit result as a manual model; `reason` says why there is none (B-Spline, Cauchy, several layers…). */
export function modelFromAuto(r: AutofitResult | null | undefined, thicknessLimitsFallback?: [number, number]): { model: MModel | null; reason?: string } {
  if (!r) return { model: null, reason: '自動擬合頁還沒有結果。請先在自動擬合頁擬合一次。' };
  if (r.stack) return { model: null, reason: '自動擬合的結果是多層，手動擬合目前只支援單層。' };
  const f = r.layerFits?.[0];
  if (!f || !(f.model === 'gaussian' || f.model === 'lorentz' || f.model === 'tauc-lorentz') || !f.oscCount) {
    const what = r.model === 'cauchy' ? 'Cauchy' : 'B-Spline';
    return { model: null, reason: `自動擬合的結果是 ${what}，沒有振子表可以帶入。請在自動擬合頁選 Gaussian、Lorentz 或 Tauc-Lorentz 再擬合，或用「建立新模型」。` };
  }
  const kind = f.model as OscKind, np = MIXED_PARAMS[kind], variant = r.scan || r.fullBandAbsorbing ? 'absorbing' as const : 'single' as const;
  const get = (id: string) => f.params.find(p => p.id === id);
  const eps = EPS_IDS.map((id, j) => { const p = get(id); return p ? { id, name: EPS_NAMES[j], value: p.value, min: p.min, max: p.max, fit: p.fit } : null; });
  if (eps.some(e => !e)) return { model: null, reason: '自動擬合結果的參數表不完整，無法帶入。' };
  const oscs: MOsc[] = [];
  for (let i = 1; i <= f.oscCount; i++) {
    const ps = OSC_KEYS[kind].map((k, j) => { const p = get(`${k}${i}`); return p ? { id: k, name: OSC_NAMES[kind][j], value: p.value, min: p.min, max: p.max, fit: p.fit } : null; });
    if (ps.some(p => !p)) return { model: null, reason: `自動擬合結果的第 ${i} 個振子不完整，無法帶入。` };
    oscs.push({ id: newId(), type: kind, params: ps as MParam[] });
  }
  void np;
  const [lo, hi] = f.thicknessRange ?? thicknessLimitsFallback ?? [0.7 * f.thicknessNm, 1.3 * f.thicknessNm];
  return { model: { eps: eps as MParam[], oscs, thickness: { value: f.thicknessNm, min: Math.min(lo, f.thicknessNm), max: Math.max(hi, f.thicknessNm), fit: !f.thicknessFixed }, variant } };
}

// ───────────────────────── candidates: thickness, MSE, main absorption peak ─────────────────────────
export interface CandidateSummary { thicknessNm: number; mse: number; peak: { wavelengthNm: number; k: number } | null }
export function summarize(ctx: Ctx, m: MModel): CandidateSummary {
  const ev = evaluate(ctx, m), pk = pack(m), model = modelOf(m);
  const kAt = (wl: number) => { const re = new Float64Array(1), im = new Float64Array(1); model.eval([HC / wl], pk.x.slice(1), re, im); return nkOfEps(re[0], im[0])[1]; };
  const peaks = findPeaksFn(kAt, ctx.P.wl[0], ctx.P.wl[ctx.P.wl.length - 1]).sort((a, b) => b.k - a.k);
  return { thicknessNm: m.thickness.value, mse: ev.mse, peak: peaks[0] ? { wavelengthNm: peaks[0].wavelengthNm, k: peaks[0].k } : null };
}

/** The manual state with a model put in (opened file, auto result, built): earlier steps no longer apply, candidates stay. */
export function withModel(prev: ManualFitState | undefined, model: MModel, source: NonNullable<ManualFitState['source']>): ManualFitState {
  const keep = prev ?? newManualFit();
  return { ...newManualFit(keep.settings), candidates: keep.candidates, model: plain(model), restore: null, fitted: false, source, stage: 4 };
}
