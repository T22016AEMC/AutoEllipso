/**
 * Auto page: the surface roughness layer (effective medium, ema.ts).
 *
 * The normal fit runs first and its result is the start. Then the roughness layer (thickness only, start 2 nm, range 0–50 nm) is added
 * on top and everything that the normal fit moved (film thickness, dispersion parameters) is fitted together with it once, with
 * Layered. The result with the roughness layer is the one that is adopted; the MSE of both is kept (`roughFit`).
 *
 *  - stack results (known n/k, several layers, every model of the main page): refitStack, called by target.ts runStack on each solution;
 *  - the single-film results of the light paths (Cauchy on the transparent band, Gen-Osc, plain B-spline): withSurfaceRoughness;
 *  - the KK B-spline and the thickness scan of an absorbing film: not supported, the result stays as it was with a warning.
 * Nothing here runs unless options.surfaceRoughness is set.
 */
import { cauchyAbcModel, genOscModel, nkOfEps } from './dispersion';
import type { Hooks } from './engine';
import { oscillatorTable } from './genosc';
import { Layered, type ModelLayer } from './layered';
import { isOscModel } from './layerModels';
import { boundedLsq, LsqStopped } from './lsq';
import { findPeaksFn } from './peaks';
import { HC, Problem } from './problem';
import { ROUGH_AUTO_RANGE_NM, ROUGH_AUTO_START_NM, ROUGH_LIMIT_MESSAGE, ROUGH_LIMIT_NM, ROUGH_NO_GAIN_MESSAGE, ROUGH_NO_GAIN_RATIO, ROUGH_AT_ZERO_MESSAGE, ROUGH_OSC_NOTE, ROUGH_UNSUPPORTED_MESSAGE, roughUnseen } from './roughness';
import { makeGrid, splineAt } from './spline';
import { computeUncertainty, uncRough, type UncModel, type UncParam, type Uncertainty } from './uncertainty';
import { bsplineEpsModel, WithShift } from './uncertaintySpline';
import { genOscLabel } from './uncertaintyAuto';
import { CAUCHY_A_BOUNDS, cauchyN } from './cauchy';
import { DEFAULT_OPTIONS, type AutofitResult, type AutofitWarning, type PsiDeltaPoint } from './types';

const BIG = 1e9;

export interface RoughJob {
  P: Problem; mls: ModelLayer[]; obs?: Int32Array;
  /** The normal fit's parameters (the roughness is added at the end), their bounds, and the count of those that can move. */
  x: ArrayLike<number>; lb: number[]; ub: number[];
  shouldStop?: () => boolean;
  /** Keep the roughness at 0 (the comparison fit without it, with the same start and the same free parameters). */
  noRough?: boolean;
  /** Most residual evaluations of the fit (default 300). */
  maxNfev?: number;
}
export interface RoughOut {
  L: Layered; x: Float64Array; S: number;
  /** MSE with the roughness layer: the free parameters of the normal fit plus the roughness thickness. */
  mse: number; nFree: number;
  /** The same quantity for the start (roughness 0 and fixed): S and the normal fit's free count, for checking against the normal MSE. */
  mseStart: number;
  /** Residual evaluations the fit used. */
  nfev?: number;
}

/** Fits the normal fit's parameters together with the roughness thickness, starting from the normal fit's values and 2 nm. */
export function refitWithSurface(j: RoughJob): RoughOut {
  const n = j.x.length;
  const L = new Layered(j.P, j.mls, j.obs, { surface: n });
  const lb = [...j.lb, ROUGH_AUTO_RANGE_NM[0]], ub = [...j.ub, j.noRough ? ROUGH_AUTO_RANGE_NM[0] : ROUGH_AUTO_RANGE_NM[1]];
  const x0 = Float64Array.from([...Array.from(j.x), j.noRough ? 0 : ROUGH_AUTO_START_NM], (v, i) => Math.min(ub[i], Math.max(lb[i], v)));
  const nFree0 = lb.slice(0, n).filter((v, i) => ub[i] > v).length;
  const x00 = Float64Array.from(x0); x00[n] = 0;
  const r0 = L.f(x00); let S0 = 0; for (let i = 0; i < r0.length; i++) S0 += r0[i] * r0[i];
  const q = boundedLsq({ f: L.f, jac: L.jac }, x0, { lb, ub, xScale: Array.from(x0, v => Math.max(Math.abs(v), 0.05)), maxNfev: j.maxNfev ?? 300, shouldStop: j.shouldStop });
  return { L, x: q.x, S: q.S, mse: L.mse(q.S, nFree0 + (j.noRough ? 0 : 1)), nFree: nFree0 + (j.noRough ? 0 : 1), mseStart: L.mse(S0, nFree0) };
}

/** The plain refit (no mixed layer): the same start and bounds as refitWithSurface, nothing added; for the long-wave check (longwave.ts). */
export function refitFree(j: { P: Problem; mls: ModelLayer[]; x: ArrayLike<number>; lb: number[]; ub: number[]; maxNfev?: number; shouldStop?: () => boolean }): RoughOut {
  const L = new Layered(j.P, j.mls);
  const x0 = Float64Array.from(Array.from(j.x), (v, i) => Math.min(j.ub[i], Math.max(j.lb[i], v)));
  const nFree = j.lb.filter((v, i) => j.ub[i] > v).length;
  const r0 = L.f(x0); let S0 = 0; for (let i = 0; i < r0.length; i++) S0 += r0[i] * r0[i];
  const q = boundedLsq({ f: L.f, jac: L.jac }, x0, { lb: j.lb, ub: j.ub, xScale: Array.from(x0, v => Math.max(Math.abs(v), 0.05)), maxNfev: j.maxNfev ?? 300, shouldStop: j.shouldStop });
  return { L, x: q.x, S: q.S, mse: L.mse(q.S, nFree), nFree, mseStart: L.mse(S0, nFree), nfev: q.nfev };
}

/** The fitted film is an oscillator model (Gaussian, Lorentz, Tauc-Lorentz, 自動 Drude + Lorentz, mixed oscillators). */
function hasOscillator(res: AutofitResult): boolean {
  if (res.model === 'genosc') return true;
  return !!res.stack?.solutions[0]?.layers.some(l => (l.model ? isOscModel(l.model) || l.model === 'auto' || l.model === 'multi_oscillator' : l.kind === 'absorbing'));
}

/** What the result says about the roughness: warnings and the two-MSE comparison. */
export function roughReport(res: AutofitResult, rough: number, mseWith: number, mseWithout: number, thicknessWithout: number): void {
  res.mixed = { surface: { thicknessNm: rough, fixed: false, lo: ROUGH_AUTO_RANGE_NM[0], hi: ROUGH_AUTO_RANGE_NM[1] }, interfaces: [] };
  res.roughFit = { mse: mseWith, mseWithout, thicknessWithoutNm: thicknessWithout };
  const w: AutofitWarning[] = [];
  const text = `有粗糙層 MSE ${mseWith.toFixed(2)}；沒有粗糙層 MSE ${mseWithout.toFixed(2)}`;
  res.notes.push(`表面粗糙層（最上層材料與 50% 空氣的 Bruggeman EMA，只擬合厚度；起點 ${ROUGH_AUTO_START_NM} nm、範圍 ${ROUGH_AUTO_RANGE_NM[0]}–${ROUGH_AUTO_RANGE_NM[1]} nm）：先做一般擬合，再以它為起點把粗糙層與膜厚、色散參數一起擬合一次。${text}（沒有粗糙層時膜厚 ${thicknessWithout.toFixed(2)} nm），採用有粗糙層的結果。`);
  if (rough > ROUGH_LIMIT_NM) w.push({ code: 'roughness', message: ROUGH_LIMIT_MESSAGE });
  if (roughUnseen(rough, uncRough(res.uncertainty)?.pm)) w.push({ code: 'roughness', message: ROUGH_AT_ZERO_MESSAGE });
  if (hasOscillator(res)) w.push({ code: 'roughness', message: ROUGH_OSC_NOTE });
  if (!(mseWithout - mseWith > ROUGH_NO_GAIN_RATIO * mseWithout)) w.push({ code: 'roughness', message: ROUGH_NO_GAIN_MESSAGE, detail: text });
  res.warnings.push(...w);
}

/** The result stays as it was, and says that the roughness layer was not added. */
export function roughUnsupported(res: AutofitResult): AutofitResult {
  res.warnings.push({ code: 'roughness', message: ROUGH_UNSUPPORTED_MESSAGE });
  return res;
}

/** Stack results: called on each solution by runStack. Returns the item's new x, L and MSE, or null when it cannot be done. */
export function refitStack(P: Problem, it: { x: Float64Array; L: Layered; plans: { lo: number; hi: number; plb: number[]; pub: number[] }[] }, shouldStop?: () => boolean): RoughOut | null {
  const lb: number[] = [], ub: number[] = [];
  for (const p of it.plans) { lb.push(p.lo, ...p.plb); ub.push(p.hi, ...p.pub); }
  if (lb.length !== it.x.length || it.L.mix) return null;
  return refitWithSurface({ P, mls: it.L.layers, x: it.x, lb, ub, shouldStop });
}

const problemOf = (points: readonly PsiDeltaPoint[], res: AutofitResult): Problem => {
  const P = new Problem(points, { ...DEFAULT_OPTIONS, ...res.options });
  P.setShift(res.aoiShiftDeg);
  return P;
};

/**
 * The single-film results of the light paths (Cauchy target, Gen-Osc, plain B-spline). A result that is already done (a stack, which
 * runStack handled), or that this cannot be added to, is returned as it is (the second with a warning).
 */
export function withSurfaceRoughness(points: readonly PsiDeltaPoint[], res: AutofitResult, hooks: Hooks = {}): AutofitResult {
  if (res.mixed) return res;
  if (res.model === 'stack') return res;
  if (res.scan || res.kkSpline || res.fullBandAbsorbing || res.thicknessUndetermined) return roughUnsupported(res);
  try {
    if (res.model === 'cauchy') return cauchyRough(points, res, hooks);
    if (res.model === 'genosc') return genOscRough(points, res, hooks);
    if (res.spline) return splineRough(points, res, hooks);
    return roughUnsupported(res);
  } catch (e) {
    if (e instanceof LsqStopped) throw e;
    return roughUnsupported(res);
  }
}

// ── Cauchy: thickness, A, B, C on the transparent band ──
function cauchyRough(points: readonly PsiDeltaPoint[], res: AutofitResult, hooks: Hooks): AutofitResult {
  const c = res.cauchy;
  if (!c) return roughUnsupported(res);
  const P = problemOf(points, res), tr = c.transparentMinNm, obs = P.obsWhere(w => P.wl[w] >= tr);
  if (obs.length < 12) return roughUnsupported(res);
  const opt = { ...DEFAULT_OPTIONS, ...res.options }, fixed = res.thicknessFixed, dB = opt.thicknessBoundsNm;
  const dLo = dB ? dB[0] : 5, dHi = dB ? dB[1] : Math.max(3000, opt.thicknessMaxNm * 1.5);
  const x = [c.thicknessNm, c.A, c.B, c.C];
  const lb = [fixed ? c.thicknessNm : dLo, CAUCHY_A_BOUNDS[0], -0.05, -0.02], ub = [fixed ? c.thicknessNm : dHi, CAUCHY_A_BOUNDS[1], 0.2, 0.05];
  hooks.onProgress?.({ stage: '粗糙層（Cauchy，透明波段）', fraction: 0.97 });
  const o = refitWithSurface({ P, mls: [{ model: cauchyAbcModel(), dIdx: 0, pOff: 1 }], obs, x, lb, ub, shouldStop: hooks.shouldStop });
  const [d, A, B, C, rough] = o.x, without = res.mse, dWithout = res.thicknessNm;
  const next: AutofitResult = {
    ...res, thicknessNm: d, mse: o.mse, cauchy: { ...c, thicknessNm: d, A, B, C, mse: o.mse },
    n: res.wavelengthNm.map(w => cauchyN({ A, B, C }, w)), points: o.L.points(o.x),
    warnings: [...res.warnings], notes: [...res.notes], candidates: res.candidates,
  };
  if (res.layerFits?.[0]) {
    next.layerFits = [{ ...res.layerFits[0], thicknessNm: d, params: res.layerFits[0].params.map(q => (q.id === 'A' ? { ...q, value: A } : q.id === 'B' ? { ...q, value: B } : q.id === 'C' ? { ...q, value: C } : q)) }];
  }
  const params: UncParam[] = [{ label: '膜厚', layer: 0, role: 'thickness' }, { label: 'A', layer: 0, role: 'param', id: 'A' }, { label: 'B', layer: 0, role: 'param', id: 'B' }, { label: 'C', layer: 0, role: 'param', id: 'C' }, { label: '表面粗糙層', layer: 0, role: 'thickness', mix: 'rough' }];
  const u = computeUncertainty({
    L: o.L, x: o.x, lb: [...lb, ROUGH_AUTO_RANGE_NM[0]], ub: [...ub, ROUGH_AUTO_RANGE_NM[1]], params, mse: o.mse, thicknessReference: res.thicknessUndetermined,
    scope: `只用透明波段（≥ ${tr.toFixed(0)} nm）計算，與這個擬合所用的波段相同；其他波長不在內。`,
  });
  if (u) next.uncertainty = u; else delete next.uncertainty;
  roughReport(next, rough, o.mse, without, dWithout);
  return next;
}

// ── Gen-Osc: thickness and the oscillator table ──
function genOscRough(points: readonly PsiDeltaPoint[], res: AutofitResult, hooks: Hooks): AutofitResult {
  const f = res.layerFits?.[0], g = res.genosc;
  if (!f || !g || !isOscModel(f.model) || !f.oscCount) return roughUnsupported(res);
  const P = problemOf(points, res), model = genOscModel(f.model, f.oscCount);
  if (f.params.length !== model.nParams) return roughUnsupported(res);
  const fixedD = f.thicknessFixed || !(f.thicknessRange[1] > f.thicknessRange[0]);
  const x = [f.thicknessNm, ...f.params.map(p => p.value)];
  const lb = [fixedD ? f.thicknessNm : f.thicknessRange[0], ...f.params.map(p => (p.fit ? p.min : p.value))];
  const ub = [fixedD ? f.thicknessNm : f.thicknessRange[1], ...f.params.map(p => (p.fit ? p.max : p.value))];
  hooks.onProgress?.({ stage: `粗糙層（${f.model}）`, fraction: 0.97 });
  const o = refitWithSurface({ P, mls: [{ model, dIdx: 0, pOff: 1 }], x, lb, ub, shouldStop: hooks.shouldStop });
  const xx = o.x, nk = o.L.nkOf(xx, 0), rough = xx[xx.length - 1], without = res.mse, dWithout = res.thicknessNm;
  const wMin = P.wl[0], wMax = P.wl[P.wl.length - 1];
  const kAt = (wl: number) => { const re = new Float64Array(1), im = new Float64Array(1); model.eval([HC / wl], xx.subarray(1, 1 + model.nParams), re, im); return nkOfEps(re[0], im[0])[1]; };
  const next: AutofitResult = {
    ...res, thicknessNm: xx[0], mse: o.mse, n: nk.n, k: nk.k, points: o.L.points(xx), peaks: findPeaksFn(kAt, wMin, wMax),
    layerFits: [{ ...f, thicknessNm: xx[0], params: f.params.map((q, j) => ({ ...q, value: xx[1 + j] })) }],
    genosc: { ...g, poles: { epsInf: xx[1], uvAmp: xx[2], uvEnergyEv: xx[3], irAmp: xx[4] }, oscillators: oscillatorTable(f.model, xx, f.oscCount) },
    warnings: [...res.warnings], notes: [...res.notes],
  };
  const params: UncParam[] = [{ label: '膜厚', layer: 0, role: 'thickness' }, ...f.params.map(p => ({ label: genOscLabel(p.id), layer: 0, role: 'param' as const, id: p.id })), { label: '表面粗糙層', layer: 0, role: 'thickness', mix: 'rough' }];
  const u = computeUncertainty({ L: o.L, x: xx, lb: [...lb, ROUGH_AUTO_RANGE_NM[0]], ub: [...ub, ROUGH_AUTO_RANGE_NM[1]], params, thicknessReference: res.thicknessUndetermined, mse: o.mse });
  if (u) next.uncertainty = u; else delete next.uncertainty;
  roughReport(next, rough, o.mse, without, dWithout);
  return next;
}

// ── B-spline: thickness and every node coefficient of n and k ──
/**
 * Every k node that the data touches is free (k ≥ 0), the transparent band included: a film with an absorption tail at long wavelengths
 * would otherwise make the roughness layer take up the error of k = 0 and give a roughness that is not there. The comparison fit
 * without the roughness layer starts from the same point and frees the same parameters; its MSE and thickness are the ones shown.
 */
/** The B-spline result as one Layered problem with every node the data reaches free (k ≥ 0 everywhere): start, bounds, the model layer. */
export interface SplineFree { G: ReturnType<typeof makeGrid>; K: number; x: number[]; lb: number[]; ub: number[]; mls: ModelLayer[] }
export function splineFreeSetup(P: Problem, res: AutofitResult): SplineFree | null {
  const sp = res.spline, dE = res.settings?.nodeSpacingEv;
  if (!sp || !dE || !res.cauchy) return null;
  const G = makeGrid(P.E, dE), K = G.K;
  if (K !== sp.nCoef.length || K !== sp.kCoef.length || Math.abs(G.e0 - sp.e0) > 1e-7 || Math.abs(G.h - sp.h) > 1e-7) return null;
  const opt = res.options;
  const used = new Uint8Array(K);
  for (let w = 0; w < P.E.length; w++) for (let b = 0; b < 4; b++) if (G.val[4 * w + b] > 1e-6) used[G.first[w] + b] = 1;
  const fixedD = res.thicknessFixed, dB = opt?.thicknessBoundsNm;
  const lb: number[] = [fixedD ? res.thicknessNm : dB ? dB[0] : 0], ub: number[] = [fixedD ? res.thicknessNm : dB ? dB[1] : BIG];
  for (let j = 0; j < K; j++) { lb.push(used[j] ? -BIG : sp.nCoef[j]); ub.push(used[j] ? BIG : sp.nCoef[j]); }
  for (let j = 0; j < K; j++) { lb.push(used[j] ? 0 : sp.kCoef[j]); ub.push(used[j] ? BIG : sp.kCoef[j]); }   // k ≥ 0 everywhere the data reaches
  const x = [res.thicknessNm, ...sp.nCoef, ...sp.kCoef];
  return { G, K, x, lb, ub, mls: [{ model: bsplineEpsModel(sp.e0, sp.h, K), dIdx: 0, pOff: 1 }] };
}

/** The ± of a B-spline result whose every node is free: the thickness (and the roughness, when `rough`) are listed; the angle offset, when it was fitted, goes last. */
export function splineFreeUncertainty(P: Problem, res: AutofitResult, f: SplineFree, o: RoughOut, rough: boolean): Uncertainty | null {
  const { K, lb, ub } = f, xx = o.x, opt = res.options;
  const params: UncParam[] = Array.from(xx, (_, i) => (i === 0 ? { label: '膜厚', layer: 0, role: 'thickness' as const } : i <= K ? { label: `n 節點 ${i}`, layer: 0, role: 'param' as const, id: `c${i}` } : i <= 2 * K ? { label: `k 節點 ${i - K}`, layer: 0, role: 'param' as const, id: `c${i}` } : { label: '表面粗糙層', layer: 0, role: 'thickness' as const, mix: 'rough' as const }));
  let L: UncModel = o.L, xu: number[] = Array.from(xx), lbu = rough ? [...lb, ROUGH_AUTO_RANGE_NM[0]] : [...lb], ubu = rough ? [...ub, ROUGH_AUTO_RANGE_NM[1]] : [...ub];
  // the angle offset, when it was fitted, goes last as one more parameter (the shift is appended after the roughness)
  if (res.aoiShiftDeg !== 0 && opt?.fitAoiShift) { L = new WithShift(o.L, P); xu = [...xu, res.aoiShiftDeg]; lbu = [...lbu, res.aoiShiftDeg - 5]; ubu = [...ubu, res.aoiShiftDeg + 5]; params.push({ label: '入射角偏移', layer: 0, role: 'param', id: 'aoi' }); }
  const u = computeUncertainty({ L, x: xu, lb: lbu, ub: ubu, params, thicknessReference: res.thicknessUndetermined, mse: o.mse });
  return u ? { ...u, entries: u.entries.filter(e => e.role === 'thickness'), correlations: [], total: null } as Uncertainty : null;
}

/**
 * Every k node that the data touches is free (k ≥ 0), the transparent band included: a film with an absorption tail at long wavelengths
 * would otherwise make the roughness layer take up the error of k = 0 and give a roughness that is not there. The comparison fit
 * without the roughness layer starts from the same point and frees the same parameters; its MSE and thickness are the ones shown.
 */
function splineRough(points: readonly PsiDeltaPoint[], res: AutofitResult, hooks: Hooks): AutofitResult {
  const sp = res.spline, dE = res.settings?.nodeSpacingEv;
  if (!sp || !dE || !res.cauchy) return roughUnsupported(res);
  const P = problemOf(points, res);
  const free = splineFreeSetup(P, res);
  if (!free) return roughUnsupported(res);
  const { G, K, x, lb, ub, mls } = free;
  hooks.onProgress?.({ stage: '粗糙層（B-spline，所有 k 節點放開）', fraction: 0.96 });
  const without = refitWithSurface({ P, mls, x, lb, ub, shouldStop: hooks.shouldStop, noRough: true });
  hooks.onProgress?.({ stage: '粗糙層（B-spline）', fraction: 0.98 });
  const o = refitWithSurface({ P, mls, x, lb, ub, shouldStop: hooks.shouldStop });
  const xx = o.x, rough = xx[xx.length - 1], nCoef = Array.from(xx.subarray(1, 1 + K)), kCoef = Array.from(xx.subarray(1 + K, 1 + 2 * K));
  const nk = o.L.nkOf(xx, 0), wMin = P.wl[0], wMax = P.wl[P.wl.length - 1];
  const next: AutofitResult = {
    ...res, thicknessNm: xx[0], mse: o.mse, n: nk.n, k: nk.k, points: o.L.points(xx),
    spline: { ...sp, nCoef, kCoef }, peaks: findPeaksFn(wl => splineAt(G, kCoef, HC / wl), wMin, wMax),
    warnings: [...res.warnings], notes: [...res.notes],
  };
  // ± : the thickness and the roughness, every free node in the Jacobian; k of the transparent band is not held at 0 any more
  try {
    const u = splineFreeUncertainty(P, res, free, o, true);
    if (u) next.uncertainty = u; else delete next.uncertainty;
  } catch { delete next.uncertainty; }
  roughReport(next, rough, o.mse, without.mse, without.x[0]);
  return next;
}
