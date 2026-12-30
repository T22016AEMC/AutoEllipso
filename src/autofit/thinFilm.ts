/**
 * Ultra-thin film mode (about 10 nm and below): the refractive index n at a reference wavelength is GIVEN by the user and the
 * thickness is fitted. Only used when `AutofitOptions.thinFilm` is present; no other calculation goes through this file.
 *
 * Film model (Kramers–Kronig consistent):
 *   ε2(E) = Σ c_j B_j(E), c_j ≥ 0: cubic B-splines, node spacing 0.35 eV on the grid 2.0 + 0.35 m eV
 *   ε1(E) = ε∞ + A/(11² − E²) + Σ c_j KK[B_j](E), A ≥ 0
 * ε∞ is not a free parameter: it follows from n at the reference wavelength, ε1(E_ref) = n² − (ε2(E_ref)/(2n))².
 *
 * Optional bare wafer (「空白片」): air / SiO2 / interface (SiO2 and Si, 50 % each, Bruggeman) / Si is fitted to it first and kept
 * fixed for the film; optionally its residual (model − measured) is taken out of the film's data.
 *
 * No statistical ± is calculated: the thickness range for n ∓ 0.1 is given instead.
 */
import { DEFAULT_OXIDE_MATERIAL, getOxideMaterial } from '../optics/oxideMaterials';
import { nkOfEps } from './dispersion';
import { bruggeman } from './ema';
import { Hooks, LIMITS } from './engine';
import { ncsFromPsiDelta, psiDeltaFromNcs } from './kernel';
import { ncsStack } from './layered';
import { boundedLsq, LsqResult } from './lsq';
import { findPeaksFn } from './peaks';
import { HC, Problem } from './problem';
import {
  AutofitOptions, AutofitResult, AutofitWarning, DEFAULT_OPTIONS, LayerSpec, PsiDeltaPoint, ThinFilmInfo, ThinFilmOptions,
} from './types';

export const THIN_SPACING_EV = 0.35;
export const THIN_KNOT_ORIGIN_EV = 2.0;
export const THIN_POLE_EV = 11;
export const THIN_ABOVE_EV = 2.2;
export const THIN_DEFAULT_RANGE_NM: [number, number] = [0.5, 60];
export const THIN_START_NM = [2, 5, 10, 20] as const;
export const THIN_START_A = [20, 100] as const;
export const THIN_DN = 0.1;
export const THIN_WARN_NM = 20;
export const THIN_WARN_K = 0.01;
export const THIN_SHIFT_DEG = 1;
export const THIN_THICK_MESSAGE = `膜厚超過 ${THIN_WARN_NM} nm，建議改用一般擬合，讓 n 一起擬合`;
export const THIN_K_MESSAGE = '參考波長在吸收區，請改用較長的波長';
const AOI_TOL_DEG = 0.05, WL_TOL_NM = 0.01;

/** Cubic B-spline of unit knot spacing, support [0, 4]. */
function cubic(s: number): number {
  if (s <= 0 || s >= 4) return 0;
  if (s < 1) return s * s * s / 6;
  if (s < 2) return (-3 * s * s * s + 12 * s * s - 12 * s + 4) / 6;
  if (s < 3) return (3 * s * s * s - 24 * s * s + 60 * s - 44) / 6;
  return (4 - s) ** 3 / 6;
}
/** The four cubic pieces of `cubic`, coefficients of 1, u, u², u³ with u = s − piece. */
const PIECES = [[0, 0, 0, 1], [1, 3, 3, -3], [4, 0, -6, 3], [1, -3, 3, -1]].map(p => p.map(c => c / 6));

/** ε2 of the basis that starts at t (support [t, t + 4h]). */
export const thinBasisEps2 = (E: number, t: number): number => cubic((E - t) / THIN_SPACING_EV);

/**
 * ε1 of the same basis: (2/π) P∫ x B(x) / (x² − E²) dx = (1/π) P∫ B(x) [1/(x − E) + 1/(x + E)] dx, in closed form piece by
 * piece. Around a pole s: ∫ P(x)/(x − s) dx = P(s) ln|x − s| + P'(s) v + P''(s) v²/4 + P'''(s) v³/18, v = x − s. The basis is
 * continuous, so the logarithms of two neighbouring pieces at a shared knot cancel (and B = 0 at both ends of the support).
 */
export function thinBasisEps1(E: number, t: number): number {
  const h = THIN_SPACING_EV;
  let sum = 0;
  for (let i = 0; i < 4; i++) {
    const a = t + i * h, c = PIECES[i];
    for (const s of [E, -E]) {
      const u = (s - a) / h;
      const p0 = c[0] + u * (c[1] + u * (c[2] + u * c[3])), p1 = (c[1] + u * (2 * c[2] + 3 * c[3] * u)) / h;
      const p2 = (2 * c[2] + 6 * c[3] * u) / (h * h), p3 = 6 * c[3] / (h * h * h);
      const F = (v: number) => p0 * Math.log(Math.max(Math.abs(v), 1e-12)) + v * (p1 + v * (p2 / 4 + v * p3 / 18));
      sum += F(a + h - s) - F(a - s);
    }
  }
  return sum / Math.PI;
}

/**
 * Start energies of the bases: from the grid node at or below the lowest data energy up to supports ending at or below
 * Emax + 2.2 eV. With a k = 0 wavelength every basis that has weight below its energy is left out.
 */
export function thinBasisStarts(eMin: number, eMax: number, kZeroAboveNm: number | null): number[] {
  const h = THIN_SPACING_EV, at = (m: number) => THIN_KNOT_ORIGIN_EV + m * h;
  const m0 = Math.floor((eMin - THIN_KNOT_ORIGIN_EV) / h + 1e-9), m1 = Math.floor((eMax + THIN_ABOVE_EV - THIN_KNOT_ORIGIN_EV) / h + 1e-9) - 4;
  const cut = kZeroAboveNm ? HC / kZeroAboveNm : -Infinity;
  const out: number[] = [];
  for (let m = m0; m <= m1; m++) if (at(m) >= cut - 1e-9) out.push(at(m));
  return out;
}

/** The thickness bounds: the layer's own limits (or fixed value), else 0.5–60 nm. */
function thicknessBounds(l: LayerSpec | undefined, fixedNm: number | null): { lo: number; hi: number; user: boolean } {
  if (fixedNm && fixedNm > 0) return { lo: fixedNm, hi: fixedNm, user: true };
  if (l?.rangeNm) {
    const [lo, hi] = l.rangeNm;
    if (!(lo > 0 && hi >= lo)) throw new Error('膜厚範圍要是 0 < 下限 ≤ 上限。');
    return { lo, hi, user: true };
  }
  if (l && l.expectedNm !== null && l.tolPct !== null) {
    const t = l.tolPct / 100;
    return { lo: l.expectedNm * (1 - t), hi: l.expectedNm * (1 + t), user: true };
  }
  return { lo: THIN_DEFAULT_RANGE_NM[0], hi: THIN_DEFAULT_RANGE_NM[1], user: false };
}

/** Why the ultra-thin mode cannot run with these data and options (null: it can). The page and the engine use the same checks. */
export function thinFilmProblem(points: readonly PsiDeltaPoint[], options: Partial<AutofitOptions>): string | null {
  const t = options.thinFilm;
  if (!t) return null;
  const layers = options.layers ?? [];
  if (layers.length > 1) return '超薄膜模式只支援單層膜。';
  const l = layers[0];
  if ((l && l.kind !== 'film') || (l?.model && l.model !== 'auto') || (options.targetModel ?? 'auto') !== 'auto') return '超薄膜模式只支援模型「B-Spline」。';
  if (l?.start === 'user') return '超薄膜模式只支援起始值「自動」。';
  if (options.surfaceRoughness) return '超薄膜模式不支援表面粗糙層，請先關閉粗糙層。';
  if (t.n === null || t.n === undefined || !Number.isFinite(t.n)) return '超薄膜模式：請先填參考波長的 n（或從厚膜 n/k 檔帶入、用假設值）。';
  if (!(t.n - THIN_DN > 1 && t.n <= 5)) return `超薄膜模式：n 要大於 ${1 + THIN_DN} 且不超過 5（目前 ${t.n}）。`;
  if (!(t.refNm > 0)) return '超薄膜模式：參考波長要大於 0。';
  if (t.kZeroAboveNm !== null && !(t.kZeroAboveNm > 0)) return '超薄膜模式：k = 0 的起始波長要大於 0。';
  const lo = options.fitMinNm ?? -Infinity, hi = options.fitMaxNm ?? Infinity, want = options.aois && options.aois.length ? options.aois : null;
  let wMin = Infinity, wMax = -Infinity;
  const aois: number[] = [];
  for (const p of points) {
    if (p.wavelengthNm < lo || p.wavelengthNm > hi || (want && !want.some(a => Math.abs(a - p.aoiDeg) < 1e-6))) continue;
    wMin = Math.min(wMin, p.wavelengthNm); wMax = Math.max(wMax, p.wavelengthNm);
    if (!aois.includes(p.aoiDeg)) aois.push(p.aoiDeg);
  }
  if (!aois.length) return '超薄膜模式：擬合範圍內沒有量測點。';
  if (t.refNm < wMin - 1e-9 || t.refNm > wMax + 1e-9) return `超薄膜模式：參考波長 ${t.refNm} nm 不在擬合波長範圍 ${wMin.toFixed(1)}–${wMax.toFixed(1)} nm 內，不能擬合。`;
  if (t.subtractBlank && !t.blank) return '超薄膜模式：沒有空白片，不能扣除空白片殘差。';
  if (t.blank) {
    if (options.substrate && options.substrate.kind !== 'si') return '超薄膜模式：專案使用實測基板 n/k 時不可與空白片並用（空白片會另外擬合 Si 上的氧化層與界面層）。請移除其中一個。';
    for (const a of aois) {
      let bLo = Infinity, bHi = -Infinity;
      for (const p of t.blank.points) if (Math.abs(p.aoiDeg - a) <= AOI_TOL_DEG) { bLo = Math.min(bLo, p.wavelengthNm); bHi = Math.max(bHi, p.wavelengthNm); }
      if (bLo === Infinity) return `超薄膜模式：空白片缺少 ${a}° 的數據（膜的數據用到這個角度）。`;
      if (bLo > wMin + WL_TOL_NM || bHi < wMax - WL_TOL_NM) return `超薄膜模式：空白片 ${a}° 的波長只有 ${bLo.toFixed(1)}–${bHi.toFixed(1)} nm，沒有涵蓋擬合波長 ${wMin.toFixed(1)}–${wMax.toFixed(1)} nm。`;
    }
  }
  return null;
}

/** Blank N, C, S at the film's observations (linear in wavelength, same angle; never extrapolated). */
function blankAt(P: Problem, blank: readonly PsiDeltaPoint[]): Float64Array {
  const out = new Float64Array(3 * P.nObs);
  for (const a of P.aois) {
    const pts = blank.filter(p => Math.abs(p.aoiDeg - a) <= AOI_TOL_DEG && [p.wavelengthNm, p.psiDeg, p.deltaDeg].every(Number.isFinite)).sort((x, y) => x.wavelengthNm - y.wavelengthNm);
    const ncs = new Float64Array(3 * pts.length);
    pts.forEach((p, i) => ncsFromPsiDelta(p.psiDeg, p.deltaDeg, ncs, 3 * i));
    for (let o = 0; o < P.nObs; o++) {
      if (P.obsS2Base[o] !== a) continue;
      const w = P.wl[P.obsW[o]];
      let lo = 0, hi = pts.length - 1;
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (pts[m].wavelengthNm <= w) lo = m; else hi = m; }
      const span = pts[hi].wavelengthNm - pts[lo].wavelengthNm;
      const f = span > 0 ? Math.min(1, Math.max(0, (w - pts[lo].wavelengthNm) / span)) : 0;
      for (let q = 0; q < 3; q++) out[3 * o + q] = ncs[3 * lo + q] + f * (ncs[3 * hi + q] - ncs[3 * lo + q]);
    }
  }
  return out;
}

/** A fixed layer under the film: ε on the problem's wavelength grid. */
export interface Under { re: Float64Array; im: Float64Array }

/** N, C, S of every observation for the layer ε arrays (top → bottom, on the wavelength grid) and thicknesses. */
function simulate(P: Problem, layers: Under[], d: Float64Array): Float64Array {
  const L = layers.length, out = new Float64Array(3 * P.nObs);
  const eR = new Float64Array(L), eI = new Float64Array(L), qR = new Float64Array(L), qI = new Float64Array(L);
  for (let o = 0; o < P.nObs; o++) {
    const w = P.obsW[o];
    for (let l = 0; l < L; l++) { eR[l] = layers[l].re[w]; eI[l] = layers[l].im[w]; }
    ncsStack(L, eR, eI, d, P.wl[w], P.sin2(o), P.subR[w], P.subI[w], qR, qI, out, 3 * o);
  }
  return out;
}

export interface BlankFit { oxideNm: number; interfaceNm: number; aoiShiftDeg: number; mse: number; under: Under[]; corr: Float64Array }

/** SiO2 / interface (EMA of SiO2 and Si) / Si fitted to the bare wafer at the film's wavelengths and angles. */
export function fitBlank(P: Problem, blank: readonly PsiDeltaPoint[], hooks: Pick<Hooks, 'shouldStop'>): BlankFit {
  const meas = blankAt(P, blank);
  const nw = P.wl.length, mat = getOxideMaterial(DEFAULT_OXIDE_MATERIAL);
  const ox: Under = { re: new Float64Array(nw), im: new Float64Array(nw) }, mix: Under = { re: new Float64Array(nw), im: new Float64Array(nw) };
  const o2 = new Float64Array(2);
  for (let i = 0; i < nw; i++) {
    const v = mat.calculate(P.wl[i]);
    ox.re[i] = v.n * v.n - v.k * v.k; ox.im[i] = 2 * v.n * v.k;
    bruggeman(ox.re[i], ox.im[i], P.subR[i], P.subI[i], 0.5, o2, 0);
    mix.re[i] = o2[0]; mix.im[i] = o2[1];
  }
  const under = [ox, mix];
  const model = (x: ArrayLike<number>) => { P.setShift(x[2]); return simulate(P, under, Float64Array.of(x[0], x[1])); };
  const q = boundedLsq({ f: x => { const s = model(x); for (let i = 0; i < s.length; i++) s[i] -= meas[i]; return s; } }, [1.6, 0.3, 0],
    { lb: [0, 0, -THIN_SHIFT_DEG], ub: [20, 20, THIN_SHIFT_DEG], xScale: [1, 0.1, 0.1], maxNfev: 200, ftol: 1e-12, shouldStop: hooks.shouldStop });
  const corr = model(q.x);
  for (let i = 0; i < corr.length; i++) corr[i] -= meas[i];
  return { oxideNm: q.x[0], interfaceNm: q.x[1], aoiShiftDeg: q.x[2], mse: 1000 * Math.sqrt(q.S / Math.max(1, meas.length - 3)), under, corr };
}

interface FilmSetup {
  P: Problem;
  under: Under[];
  underD: number[];
  /** Taken out of the film's data (zeros: nothing subtracted). */
  corr: Float64Array;
  starts: number[];
  /** ε1 and ε2 of every basis on the wavelength grid, and at the reference energy. */
  K1: Float64Array[]; K2: Float64Array[];
  r1: number[]; r2: number[];
  eRef: number;
  dLo: number; dHi: number;
  shift0: number;
}

const POLE2 = THIN_POLE_EV * THIN_POLE_EV;

/** ε of the film for x = [d, A, shift, c…] and the index n at the reference energy. */
function filmEps(S: FilmSetup, n: number, x: ArrayLike<number>): { film: Under; e2ref: number; epsInf: number } {
  const nw = S.P.wl.length, A = x[1], pole = 1 / (POLE2 - S.eRef * S.eRef);
  let e2ref = 0, kkRef = 0;
  for (let j = 0; j < S.starts.length; j++) { e2ref += x[3 + j] * S.r2[j]; kkRef += x[3 + j] * S.r1[j]; }
  const epsInf = n * n - (e2ref / (2 * n)) ** 2 - A * pole - kkRef;
  const re = new Float64Array(nw), im = new Float64Array(nw);
  for (let i = 0; i < nw; i++) { const e = S.P.E[i]; re[i] = epsInf + A / (POLE2 - e * e); }
  for (let j = 0; j < S.starts.length; j++) {
    const c = x[3 + j], k1 = S.K1[j], k2 = S.K2[j];
    if (c === 0) continue;
    for (let i = 0; i < nw; i++) { re[i] += c * k1[i]; im[i] += c * k2[i]; }
  }
  return { film: { re, im }, e2ref, epsInf };
}

function filmModel(S: FilmSetup, film: Under, d: number, shift: number): Float64Array {
  S.P.setShift(shift);
  return simulate(S.P, [film, ...S.under], Float64Array.from([d, ...S.underD]));
}

interface FilmFit { x: Float64Array; S: number; nFree: number; mse: number }

/** Least squares of thickness, A, shift and the coefficients at once, from the fixed set of starts; the lowest sum is kept. */
function fitFilm(S: FilmSetup, n: number, hooks: Hooks, onStart?: (i: number, of: number) => void): FilmFit {
  const P = S.P, nb = S.starts.length, m = 3 * P.nObs, obs = P.obs, corr = S.corr;
  const resid = (sim: Float64Array) => { for (let i = 0; i < m; i++) sim[i] -= obs[i] + corr[i]; return sim; };
  const f = (x: Float64Array) => resid(filmModel(S, filmEps(S, n, x).film, x[0], x[2]));
  const jac = (x: Float64Array, r: Float64Array, free: Int32Array): Float64Array[] => {
    const { film, e2ref } = filmEps(S, n, x), nw = P.wl.length;
    const diff = (sim: Float64Array, h: number) => { resid(sim); for (let i = 0; i < m; i++) sim[i] = (sim[i] - r[i]) / h; return sim; };
    const hd = 1e-6 * Math.max(1, Math.abs(x[0])), hs = 1e-6;
    // ∂r/∂Re ε and ∂r/∂Im ε, all wavelengths moved at once (each observation depends only on its own wavelength)
    const step = new Float64Array(nw);
    for (let i = 0; i < nw; i++) step[i] = 1e-6 * Math.max(1, Math.hypot(film.re[i], film.im[i]));
    const gR = resid(filmModel(S, { re: Float64Array.from(film.re, (v, i) => v + step[i]), im: film.im }, x[0], x[2]));
    const gI = resid(filmModel(S, { re: film.re, im: Float64Array.from(film.im, (v, i) => v + step[i]) }, x[0], x[2]));
    for (let i = 0; i < m; i++) { const h = step[P.obsW[(i / 3) | 0]]; gR[i] = (gR[i] - r[i]) / h; gI[i] = (gI[i] - r[i]) / h; }
    return Array.from(free, p => {
      if (p === 0) return diff(filmModel(S, film, x[0] + hd, x[2]), hd);
      if (p === 2) return diff(filmModel(S, film, x[0], x[2] + hs), hs);
      const col = new Float64Array(m);
      if (p === 1) {
        const ref = 1 / (POLE2 - S.eRef * S.eRef);
        for (let i = 0; i < m; i++) { const e = P.E[P.obsW[(i / 3) | 0]]; col[i] = gR[i] * (1 / (POLE2 - e * e) - ref); }
      } else {
        const j = p - 3, k1 = S.K1[j], k2 = S.K2[j], d0 = S.r1[j] + e2ref * S.r2[j] / (2 * n * n);
        for (let i = 0; i < m; i++) { const w = P.obsW[(i / 3) | 0]; col[i] = gR[i] * (k1[w] - d0) + gI[i] * k2[w]; }
      }
      return col;
    });
  };
  const lb = [S.dLo, 0, -THIN_SHIFT_DEG, ...new Array(nb).fill(0)], ub = [S.dHi, 5000, THIN_SHIFT_DEG, ...new Array(nb).fill(60)];
  const xScale = [1, 60, 0.05, ...new Array(nb).fill(0.2)];
  let best: LsqResult | null = null, i = 0;
  const of = THIN_START_NM.length * THIN_START_A.length;
  for (const d0 of THIN_START_NM) for (const a0 of THIN_START_A) {
    onStart?.(i++, of);
    const q = boundedLsq({ f, jac }, [Math.min(S.dHi, Math.max(S.dLo, d0)), a0, S.shift0, ...new Array(nb).fill(0.15)], { lb, ub, xScale, maxNfev: 120, ftol: 1e-9, shouldStop: hooks.shouldStop });
    if (Number.isFinite(q.S) && (!best || q.S < best.S)) best = q;
  }
  if (!best) throw new Error('超薄膜模式：所有起點都算不出結果，請檢查擬合波長與角度。');
  const nFree = lb.filter((v, j) => ub[j] > v).length;
  // one step from the best point, so that the result does not depend on where its last iteration stopped
  const q = boundedLsq({ f, jac }, best.x, { lb, ub, xScale, maxNfev: 60, ftol: 1e-12, shouldStop: hooks.shouldStop });
  const x = q.S <= best.S ? q.x : best.x, sum = Math.min(q.S, best.S);
  return { x, S: sum, nFree, mse: 1000 * Math.sqrt(sum / Math.max(1, m - nFree)) };
}

const onBound = (v: number, lo: number, hi: number) => hi > lo && (Math.abs(v - lo) <= 1e-6 * Math.max(1, Math.abs(lo)) || Math.abs(v - hi) <= 1e-6 * Math.max(1, Math.abs(hi)));

export function runThinFilm(points: readonly PsiDeltaPoint[], options: Partial<AutofitOptions>, hooks: Hooks = {}): AutofitResult {
  const t0 = Date.now();
  const opt: AutofitOptions = { ...DEFAULT_OPTIONS, ...options };
  const t: ThinFilmOptions = opt.thinFilm!;
  const problem = thinFilmProblem(points, options);
  if (problem) throw new Error(problem);
  const n = t.n!, subtract = !!t.subtractBlank;
  const layer = opt.layers?.[0];
  const bounds = thicknessBounds(layer, opt.fixedThicknessNm);
  // with a bare wafer the substrate is what was fitted to it: the project's oxide layer is not used
  const P = new Problem(points, t.blank ? { ...opt, oxideNm: 0, substrate: { kind: 'si' } } : opt);
  hooks.onProgress?.({ stage: t.blank ? '超薄膜：空白片基材' : '超薄膜：準備', fraction: 0.02 });
  const blank = t.blank ? fitBlank(P, t.blank.points, hooks) : null;
  const nw = P.wl.length;
  const under: Under[] = blank ? blank.under : P.oxD > 0 ? [{ re: P.oxR, im: P.oxI }] : [];
  const underD = blank ? [blank.oxideNm, blank.interfaceNm] : P.oxD > 0 ? [P.oxD] : [];
  const starts = thinBasisStarts(HC / P.wl[nw - 1], HC / P.wl[0], t.kZeroAboveNm);
  const eRef = HC / t.refNm;
  const S: FilmSetup = {
    P, under, underD, corr: subtract && blank ? blank.corr : new Float64Array(3 * P.nObs), starts, eRef,
    K1: starts.map(s => Float64Array.from(P.E, e => thinBasisEps1(e, s))), K2: starts.map(s => Float64Array.from(P.E, e => thinBasisEps2(e, s))),
    r1: starts.map(s => thinBasisEps1(eRef, s)), r2: starts.map(s => thinBasisEps2(eRef, s)),
    dLo: bounds.lo, dHi: bounds.hi, shift0: blank ? blank.aoiShiftDeg : 0,
  };
  const progress = (part: number, label: string) => (i: number, of: number) => hooks.onProgress?.({ stage: `超薄膜：${label}（起點 ${i + 1}／${of}）`, fraction: 0.05 + 0.93 * (part + i / of) / 3 });
  const main = fitFilm(S, n, hooks, progress(0, `n = ${n}`));
  const range: ThinFilmInfo['range'] = [-THIN_DN, THIN_DN].map((dn, part) => {
    const m = Number((n + dn).toFixed(6));
    try {
      const r = fitFilm(S, m, hooks, progress(part + 1, `n = ${m}`));
      const d = r.x[0];
      if (!Number.isFinite(d)) return { n: m, thicknessNm: null, note: '擬合失敗' };
      return { n: m, thicknessNm: d, mse: r.mse, ...(onBound(d, S.dLo, S.dHi) ? { note: '停在界限' } : {}) };
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') throw e;
      return { n: m, thicknessNm: null, note: `擬合失敗（${e instanceof Error ? e.message : String(e)}）` };
    }
  });

  const x = main.x, d = x[0], shift = x[2];
  const { film, epsInf } = filmEps(S, n, x);
  const sim = filmModel(S, film, d, shift);
  const nArr: number[] = [], kArr: number[] = [];
  for (let i = 0; i < nw; i++) { const [a, b] = nkOfEps(film.re[i], film.im[i]); nArr.push(a); kArr.push(b); }
  const at = (E: number) => {
    let a = epsInf + x[1] / (POLE2 - E * E), b = 0;
    for (let j = 0; j < starts.length; j++) { const c = x[3 + j]; if (c === 0) continue; a += c * thinBasisEps1(E, starts[j]); b += c * thinBasisEps2(E, starts[j]); }
    return nkOfEps(a, b);
  };
  const kRef = at(eRef)[1];
  // the model curve is shown against the measured values as they are: model − correction
  const pts = P.source.map((p, o) => {
    const c = 3 * o, v = psiDeltaFromNcs(sim[c] - S.corr[c], sim[c + 1] - S.corr[c + 1], sim[c + 2] - S.corr[c + 2]);
    let dc = v.delta;
    while (dc - p.deltaDeg > 180) dc -= 360;
    while (p.deltaDeg - dc > 180) dc += 360;
    return { wavelengthNm: p.wavelengthNm, aoiDeg: p.aoiDeg, psiExp: p.psiDeg, deltaExp: p.deltaDeg, psiCalc: v.psi, deltaCalc: dc };
  });

  const fixed = bounds.hi === bounds.lo, atBound = onBound(d, bounds.lo, bounds.hi);
  const warnings: AutofitWarning[] = [];
  if (atBound) warnings.push({ code: 'bound', message: bounds.user ? '膜厚停在你設定的範圍邊界，實際值可能在範圍外。' : `膜厚停在搜尋範圍邊界（${d.toFixed(2)} nm，範圍 ${bounds.lo}–${bounds.hi} nm），實際值可能在範圍外。`, detail: `範圍 ${bounds.lo.toFixed(2)}–${bounds.hi.toFixed(2)} nm，結果 ${d.toFixed(2)} nm。` });
  if (main.mse > LIMITS.poorMse) warnings.push({ code: 'mse', message: `擬合不佳（MSE ${main.mse.toFixed(1)}），結果不可直接使用。` });
  if (blank && blank.mse > LIMITS.poorMse) warnings.push({ code: 'mse', message: `空白片擬合不佳（MSE ${blank.mse.toFixed(1)}），基材可能不正確。${P.wl[P.wl.length - 1] > 1000 ? '請把擬合波長上限設到 1000 nm 以下再試。' : ''}` });
  if (d > THIN_WARN_NM) warnings.push({ code: 'thickness', message: THIN_THICK_MESSAGE });
  if (kRef > THIN_WARN_K) warnings.push({ code: 'transparent', message: THIN_K_MESSAGE, detail: `${t.refNm} nm 的 k = ${kRef.toFixed(4)}。` });

  const notes = [
    `超薄膜模式：n 固定為 ${n}（${t.refNm} nm），ε∞ 由 n 反解；一次擬合膜厚、UV 極點振幅、B-spline 係數（節點 ${THIN_SPACING_EV} eV，${starts.length} 個）與入射角偏移，取 ${THIN_START_NM.length * THIN_START_A.length} 組起點中 MSE 最低者。不做長波檢查、膜厚掃描與統計 ±。`,
    t.kZeroAboveNm ? `波長 ${t.kZeroAboveNm} nm 以上的 k 設為 0（設定值，不是量測結果）；這段數據仍參與擬合。` : '沒有限制 k = 0 的波長範圍。',
    blank ? `基材由空白片「${t.blank!.name}」擬合後固定：SiO2 ${blank.oxideNm.toFixed(3)} nm、界面層 ${blank.interfaceNm.toFixed(3)} nm、入射角偏移 ${blank.aoiShiftDeg.toFixed(3)}°、MSE ${blank.mse.toFixed(2)}；專案的氧化層設定不使用。`
      : `基材用專案的設定${P.oxD > 0 ? `（氧化層 ${P.oxD} nm，固定）` : '（沒有氧化層）'}。`,
    ...(subtract ? ['膜的數據已扣除空白片的殘差（空白片模型 − 量測）；圖與下載的模型 Ψ/Δ 是「模型 − 殘差」，量測值保持原樣。'] : []),
  ];
  const lo = bounds.lo, hi = bounds.hi;
  const info: ThinFilmInfo = {
    refNm: t.refNm, n, nSource: t.nSource, nSourceName: t.nSourceName ?? null, kZeroAboveNm: t.kZeroAboveNm, kRef, aoiShiftDeg: shift, range,
    blank: blank ? { name: t.blank!.name, oxideNm: blank.oxideNm, interfaceNm: blank.interfaceNm, aoiShiftDeg: blank.aoiShiftDeg, mse: blank.mse } : null,
    subtracted: subtract,
  };
  hooks.onProgress?.({ stage: '完成', fraction: 1 });
  return {
    model: 'bspline', thinFilm: info, thicknessNm: d, thicknessUndetermined: false, thicknessFixed: fixed, mse: main.mse, aoiShiftDeg: shift,
    wavelengthNm: Array.from(P.wl), n: nArr, k: kArr, peaks: findPeaksFn(wl => at(HC / wl)[1], P.wl[0], P.wl[nw - 1]), points: pts,
    candidates: [], kk: { maxDevN: 0, rmsDevN: 0, consistent: true, checked: false }, maxJumpN: 0,
    warnings, notes, seconds: (Date.now() - t0) / 1000, options: { ...opt, ...options },
    thicknessRange: (bounds.user && !fixed) || atBound ? { lo, hi, atBound } : null,
    layerFits: [{ model: 'auto', thicknessNm: d, thicknessFixed: fixed, thicknessRange: [lo, hi], params: [] }],
  };
}

