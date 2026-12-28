/**
 * Dielectric-function models for the target-model and multi-layer fits. ε = ε1 + iε2 as a function of photon energy (eV).
 *
 * - Gen-Osc: ε∞ + UV pole + IR pole + oscillators (Gaussian, Lorentz or Tauc-Lorentz), as in the validated prototype.
 *   Gaussian uses the shared Dawson function, Tauc-Lorentz the shared Jellison–Modine formulas (src/models, unchanged).
 * - Absorbing layer of unknown n, k: Drude + 3 Lorentz terms (always Kramers–Kronig consistent).
 * - Transparent layer: two-term Cauchy n = A + B/λ² (λ in µm), k = 0.
 * Each model is a sum of terms; ∂ε/∂p is taken from the one term that holds p (forward difference), so a Jacobian costs
 * one evaluation of a single term per parameter.
 */
import { cubicBasisWithKnots, cubicKnotVector } from '../models/cubicSpline';
import { dawson } from '../models/kk';
import { prepareTaucLorentz } from './taucLorentzPrepared';
import { HC } from './problem';

export type OscKind = 'gaussian' | 'lorentz' | 'tauc-lorentz';
export const OSC_PARAMS: Record<OscKind, number> = { gaussian: 3, lorentz: 3, 'tauc-lorentz': 4 };
export const OSC_LABEL: Record<OscKind, string> = { gaussian: 'Gaussian', lorentz: 'Lorentz', 'tauc-lorentz': 'Tauc-Lorentz' };

/** Writes Re, Im of one term at energy E into out[0], out[1]. */
type TermFn = (E: number, p: ArrayLike<number>, at: number, out: Float64Array) => void;
interface Term { off: number; n: number; fn: TermFn }

export interface EpsModel {
  readonly nParams: number;
  eval(E: ArrayLike<number>, x: ArrayLike<number>, re: Float64Array, im: Float64Array): void;
  /** ∂ε/∂x_j at every energy. */
  deriv(E: ArrayLike<number>, x: ArrayLike<number>, j: number, dRe: Float64Array, dIm: Float64Array): void;
}

class TermModel implements EpsModel {
  constructor(readonly nParams: number, private terms: Term[], private constRe = 0) {}
  eval(E: ArrayLike<number>, x: ArrayLike<number>, re: Float64Array, im: Float64Array): void {
    const t = new Float64Array(2);
    for (let i = 0; i < E.length; i++) {
      let a = this.constRe, b = 0;
      for (const term of this.terms) { term.fn(E[i], x, term.off, t); a += t[0]; b += t[1]; }
      re[i] = a; im[i] = b;
    }
  }
  /** The unshifted term values of the last deriv call, reused while E, the term and that term's parameters are unchanged
   *  (a Jacobian asks for every parameter of a term at the same x): the same numbers, computed once instead of per parameter. */
  private base: { E: ArrayLike<number>; term: Term; p: Float64Array; re: Float64Array; im: Float64Array } | null = null;
  private termBase(E: ArrayLike<number>, x: ArrayLike<number>, term: Term) {
    const c = this.base;
    if (c && c.E === E && c.term === term && c.re.length === E.length) {
      let same = true;
      for (let q = 0; q < term.n; q++) if (!Object.is(c.p[q], x[term.off + q])) { same = false; break; }
      if (same) return c;
    }
    const re = new Float64Array(E.length), im = new Float64Array(E.length), a = new Float64Array(2);
    for (let i = 0; i < E.length; i++) { term.fn(E[i], x, term.off, a); re[i] = a[0]; im[i] = a[1]; }
    const p = new Float64Array(term.n);
    for (let q = 0; q < term.n; q++) p[q] = x[term.off + q];
    return (this.base = { E, term, p, re, im });
  }
  deriv(E: ArrayLike<number>, x: ArrayLike<number>, j: number, dRe: Float64Array, dIm: Float64Array): void {
    const term = this.terms.find(t => j >= t.off && j < t.off + t.n);
    if (!term) { dRe.fill(0); dIm.fill(0); return; }
    const base = this.termBase(E, x, term);
    const xh = Float64Array.from(x as ArrayLike<number>);
    const h = 1e-7 * Math.max(1, Math.abs(x[j]));
    xh[j] += h;
    const b = new Float64Array(2);
    for (let i = 0; i < E.length; i++) {
      term.fn(E[i], xh, term.off, b);
      dRe[i] = (b[0] - base.re[i]) / h; dIm[i] = (b[1] - base.im[i]) / h;
    }
  }
}

// ── terms ──
const constant: TermFn = (_E, p, o, out) => { out[0] = p[o]; out[1] = 0; };
/** UV pole p0/(p1² − E²) and IR pole −p2/E² (prototype order: amp, energy, IR amp). */
const poles: TermFn = (E, p, o, out) => { out[0] = p[o] / (p[o + 1] * p[o + 1] - E * E) - p[o + 2] / (E * E); out[1] = 0; };
const SQRT_LN2 = Math.sqrt(Math.log(2)), SQRT_PI = Math.sqrt(Math.PI);
/** Gaussian: amplitude A, centre E0, FWHM B. */
const gaussian: TermFn = (E, p, o, out) => {
  const A = p[o], E0 = p[o + 1], g = p[o + 2] / (2 * SQRT_LN2), u = (E - E0) / g, v = (E + E0) / g;
  out[0] = 2 * A / SQRT_PI * (dawson(v) - dawson(u));
  out[1] = A * (Math.exp(-u * u) - Math.exp(-v * v));
};
/** Lorentz: A·B·E0 / (E0² − E² − iBE). */
const lorentz: TermFn = (E, p, o, out) => {
  const A = p[o], E0 = p[o + 1], B = p[o + 2], a = E0 * E0 - E * E, b = B * E, d = a * a + b * b, num = A * B * E0;
  out[0] = num * a / d; out[1] = num * b / d;
};
/** Tauc-Lorentz: A, E0, C, Eg (shared formulas, prepared once per parameter set; outside their domain the value is NaN,
 *  which rejects the step). One prepared set is kept per oscillator, keyed on its four parameter values. */
function makeTaucLorentz(): TermFn {
  const cache = new Map<number, { p: Float64Array; at: (E: number, out: Float64Array) => void }>();
  return (E, p, o, out) => {
    let c = cache.get(o);
    if (!c || !Object.is(c.p[0], p[o]) || !Object.is(c.p[1], p[o + 1]) || !Object.is(c.p[2], p[o + 2]) || !Object.is(c.p[3], p[o + 3])) {
      let at: (E: number, out: Float64Array) => void;
      try { at = prepareTaucLorentz(p[o], p[o + 1], p[o + 2], p[o + 3]); } catch { at = (_E, r) => { r[0] = NaN; r[1] = NaN; }; }
      c = { p: Float64Array.of(p[o], p[o + 1], p[o + 2], p[o + 3]), at };
      cache.set(o, c);
    }
    c.at(E, out);
  };
}
const OSC_FN: Record<OscKind, () => TermFn> = { gaussian: () => gaussian, lorentz: () => lorentz, 'tauc-lorentz': makeTaucLorentz };
/** Drude: −p0/(E² + iE·p1). */
const drude: TermFn = (E, p, o, out) => {
  const g = p[o + 1], d = E * E * E * E + E * E * g * g;
  out[0] = -p[o] * E * E / d; out[1] = p[o] * E * g / d;
};
/** Lorentz (absorbing layer): a·w0² / (w0² − E² − iE·g). */
const lorentzW: TermFn = (E, p, o, out) => {
  const a = p[o], w0 = p[o + 1], g = p[o + 2], re = w0 * w0 - E * E, im = E * g, d = re * re + im * im;
  out[0] = a * w0 * w0 * re / d; out[1] = a * w0 * w0 * im / d;
};

/** Gen-Osc: x = [ε∞, UV amp, UV energy, IR amp, then per oscillator its parameters]. */
export function genOscModel(kind: OscKind, count: number): EpsModel {
  const n = OSC_PARAMS[kind], terms: Term[] = [{ off: 0, n: 1, fn: constant }, { off: 1, n: 3, fn: poles }];
  const fn = OSC_FN[kind]();
  for (let i = 0; i < count; i++) terms.push({ off: 4 + n * i, n, fn });
  return new TermModel(4 + n * count, terms);
}

/** Types of one term in a mixed model: the three oscillator kinds of Gen-Osc and a free-carrier (Drude) term. */
export type MixedKind = OscKind | 'drude';
export const MIXED_PARAMS: Record<MixedKind, number> = { ...OSC_PARAMS, drude: 2 };
export const MIXED_LABEL: Record<MixedKind, string> = { ...OSC_LABEL, drude: 'Drude' };

/** Free correction of ε (not Kramers–Kronig constrained): δε1(λ), δε2(λ) as open clamped cubic B-splines over the control
 *  wavelengths `grid` (nm), coefficients [R0 … Rm−1, I0 … Im−1] (src/models/expertMixed.ts, type 'Free B-spline Local Correction'). */
function freeCorrection(grid: readonly number[]): Term {
  const locations = [...grid], t = cubicKnotVector(locations), m = locations.length;
  const fn: TermFn = (E, p, o, out) => {
    const b = cubicBasisWithKnots(HC / E, t, m);
    let re = 0, im = 0;
    for (let j = 0; j < m; j++) { re += b[j] * p[o + j]; im += b[j] * p[o + m + j]; }
    out[0] = re; out[1] = im;
  };
  return { off: 0, n: 2 * m, fn };
}

/**
 * Gen-Osc with an own type for every oscillator: x = [ε∞, UV amp, UV energy, IR amp, then the parameters of each oscillator in
 * turn (Gaussian / Lorentz 3, Tauc-Lorentz 4, Drude 2), then 2·m coefficients of every free correction (grids in nm)].
 * The terms are those of genOscModel, so a list of one kind is genOscModel(kind, count) exactly.
 */
export function mixedOscModel(kinds: readonly MixedKind[], corrections: readonly (readonly number[])[] = []): EpsModel {
  const terms: Term[] = [{ off: 0, n: 1, fn: constant }, { off: 1, n: 3, fn: poles }];
  const fns = new Map<MixedKind, TermFn>();
  const fnOf = (k: MixedKind): TermFn => { let f = fns.get(k); if (!f) { f = k === 'drude' ? drude : OSC_FN[k](); fns.set(k, f); } return f; };
  let off = 4;
  for (const k of kinds) { terms.push({ off, n: MIXED_PARAMS[k], fn: fnOf(k) }); off += MIXED_PARAMS[k]; }
  for (const g of corrections) { const c = freeCorrection(g); terms.push({ ...c, off }); off += c.n; }
  return new TermModel(off, terms);
}

/** Drude + 3 Lorentz: x = [ε∞, Drude amp, Drude γ, (a, w0, g) × 3]. */
export function drudeLorentzModel(): EpsModel {
  return new TermModel(12, [{ off: 0, n: 1, fn: constant }, { off: 1, n: 2, fn: drude }, { off: 3, n: 3, fn: lorentzW }, { off: 6, n: 3, fn: lorentzW }, { off: 9, n: 3, fn: lorentzW }]);
}
export const DL_LB = [1, 0, 0.05, 0, 0.3, 0.1, 0, 0.3, 0.1, 0, 0.3, 0.1];
export const DL_UB = [6, 150, 20, 200, 12, 12, 200, 12, 12, 200, 12, 12];
/** Three starting sets of the absorbing layer (prototype). */
export const DL_STARTS = [[1.5, 1, 1, 20, 1.2, 2, 8, 2.5, 2, 2, 5, 3], [2, 20, 3, 10, 2, 2, 3, 4, 2, 1, 8, 3], [1.5, 0.1, 1, 50, 0.8, 1.5, 5, 2.5, 3, 1, 7, 4]];

/** Two-term Cauchy as ε = n², x = [A, B] (or no parameters when A, B are fixed). */
export function cauchyModel(fixed: { A: number; B: number } | null): EpsModel {
  const fn: TermFn = (E, p, o, out) => {
    const A = fixed ? fixed.A : p[o], B = fixed ? fixed.B : p[o + 1], wl = HC / E, nn = A + B * (1000 / wl) ** 2;
    out[0] = nn * nn; out[1] = 0;
  };
  return new TermModel(fixed ? 0 : 2, [{ off: 0, n: fixed ? 0 : 2, fn }]);
}

/** Three-term Cauchy n = A + B·u² + C·u⁴ (u = 1000/λ(nm), the registry's Cauchy with k = 0), x = [A, B, C]. Manual-fit layers whose C is not fixed at 0. */
export function cauchyAbcModel(): EpsModel {
  const fn: TermFn = (E, p, o, out) => {
    const u2 = (1000 / (HC / E)) ** 2, nn = p[o] + p[o + 1] * u2 + p[o + 2] * u2 * u2;
    out[0] = nn * nn; out[1] = 0;
  };
  return new TermModel(3, [{ off: 0, n: 3, fn }]);
}

/** Tabulated n, k (fixed, no parameters), linearly interpolated in wavelength. */
export function tableModel(t: { wavelengthNm: number[]; n: number[]; k: number[] }, name: string): EpsModel {
  const idx = t.wavelengthNm.map((_, i) => i).sort((a, b) => t.wavelengthNm[a] - t.wavelengthNm[b]);
  const xs = idx.map(i => t.wavelengthNm[i]), ns = idx.map(i => t.n[i]), ks = idx.map(i => t.k[i]);
  const at = (wl: number, ys: number[]) => {
    if (wl < xs[0] - 1e-9 || wl > xs[xs.length - 1] + 1e-9) throw new Error(`已知 n/k「${name}」不含 ${wl.toFixed(1)} nm（範圍 ${xs[0]}–${xs[xs.length - 1]} nm）。`);
    let lo = 0, hi = xs.length - 1;
    if (wl <= xs[0]) return ys[0];
    if (wl >= xs[hi]) return ys[hi];
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (xs[m] <= wl) lo = m; else hi = m; }
    return ys[lo] + (wl - xs[lo]) / (xs[hi] - xs[lo]) * (ys[hi] - ys[lo]);
  };
  const fn: TermFn = (E, _p, _o, out) => { const wl = HC / E, n = at(wl, ns), k = at(wl, ks); out[0] = n * n - k * k; out[1] = 2 * n * k; };
  return new TermModel(0, [{ off: 0, n: 0, fn }]);
}

/** n + ik = √ε on the branch with k ≥ 0. */
export function nkOfEps(re: number, im: number): [number, number] {
  const m = Math.hypot(re, im);
  let n = Math.sqrt(Math.max(0, (m + re) / 2)), k = Math.sqrt(Math.max(0, (m - re) / 2));
  if (im < 0) k = -k;
  if (k < 0) { n = -n; k = -k; }
  return [n, k];
}
