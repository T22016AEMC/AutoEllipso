/**
 * ± of the B-spline results (auto page). The fit's final step moves the thickness and EVERY node coefficient of n and k at once, so
 * the Jacobian here takes all of them too: n and k are not treated as known (that would give a ± far too small).
 *
 *  - The cubic B-spline is written as an EpsModel with the parameters [n_0 … n_{K−1}, k_0 … k_{K−1}], ε = (n + ik)², derivatives
 *    analytic (∂ε/∂n_j = 2(n + ik)·B_j, ∂ε/∂k_j = 2i(n + ik)·B_j), and handed to Layered and computeUncertainty like any other model.
 *  - Left out (fixed): k of the nodes of the transparent band (held at 0 by the fit), k nodes that sit at the lower limit 0 (the
 *    calculation treats a parameter on a bound as fixed), nodes without weight on any measured wavelength.
 *  - The angle offset, when it was fitted, is one more parameter (its column is a finite difference).
 *  - Only the thickness is listed. The node coefficients are not shown and are not part of the correlation notes.
 *  - The KK B-spline has its own parameters (thickness, ε∞, poles, coefficients): see kkUncertainty.
 * A failure returns null; nothing here changes a fit.
 */
import type { EpsModel } from './dispersion';
import { Layered } from './layered';
import { HC, Problem } from './problem';
import { makeGrid } from './spline';
import { BSPLINE_K_NOTE, computeUncertainty, type UncModel, type Uncertainty } from './uncertainty';
import type { AutofitResult } from './types';

const BIG = 1e9;

/** Cubic B-spline basis values (4) and first index at energy E, as spline.ts makeGrid computes them. */
function basis(e0: number, h: number, m: number, E: number, v: Float64Array): number {
  const s = Math.min(m - 1, Math.max(0, Math.floor((E - e0) / h)));
  const u = (E - (e0 + s * h)) / h, u2 = u * u, u3 = u2 * u;
  v[0] = (1 - u) ** 3 / 6; v[1] = (3 * u3 - 6 * u2 + 4) / 6; v[2] = (-3 * u3 + 3 * u2 + 3 * u + 1) / 6; v[3] = u3 / 6;
  return s;
}

/** ε = (n + ik)² with n(E), k(E) cubic B-splines; parameters [n coefficients, k coefficients]. */
export function bsplineEpsModel(e0: number, h: number, K: number): EpsModel {
  const m = K - 3, v = new Float64Array(4);
  const nk = (E: number, x: ArrayLike<number>): [number, number, number] => {
    const s = basis(e0, h, m, E, v);
    let n = 0, k = 0;
    for (let b = 0; b < 4; b++) { n += x[s + b] * v[b]; k += x[K + s + b] * v[b]; }
    return [n, k, s];
  };
  return {
    nParams: 2 * K,
    eval(E, x, re, im) {
      for (let i = 0; i < E.length; i++) { const [n, k] = nk(E[i], x); re[i] = n * n - k * k; im[i] = 2 * n * k; }
    },
    deriv(E, x, j, dRe, dIm) {
      const isK = j >= K, jj = isK ? j - K : j;
      for (let i = 0; i < E.length; i++) {
        const [n, k, s] = nk(E[i], x), b = jj - s;
        const B = b >= 0 && b < 4 ? v[b] : 0;
        if (isK) { dRe[i] = -2 * k * B; dIm[i] = 2 * n * B; } else { dRe[i] = 2 * n * B; dIm[i] = 2 * k * B; }
      }
    },
  };
}

/** A model with the angle offset (deg) as the last parameter. */
export class WithShift implements UncModel {
  constructor(private inner: Layered, private P: Problem) {}
  get m() { return this.inner.m; }
  mse(S: number, nFree: number) { return this.inner.mse(S, nFree); }
  f = (x: Float64Array): Float64Array => {
    const keep = this.P.aoiShift;
    try { this.P.setShift(x[x.length - 1]); return this.inner.f(x.subarray(0, x.length - 1) as Float64Array); } finally { this.P.setShift(keep); }
  };
  jac = (x: Float64Array, r: Float64Array, free: Int32Array): Float64Array[] => {
    const last = x.length - 1, keep = this.P.aoiShift, xs = x.subarray(0, last) as Float64Array;
    const own = free.filter(j => j !== last);
    try {
      this.P.setShift(x[last]);
      const cols = this.inner.jac(xs, r, Int32Array.from(own));
      const out: Float64Array[] = []; let a = 0;
      for (const j of free) {
        if (j !== last) { out.push(cols[a++]); continue; }
        const hh = 1e-3;
        this.P.setShift(x[last] + hh);
        const r2 = this.inner.f(xs);
        out.push(Float64Array.from(r2, (v, i) => { const d = (v - r[i]) / hh; return Number.isFinite(d) ? d : 0; }));
      }
      return out;
    } finally { this.P.setShift(keep); }
  };
}

/** Keeps the thickness entries only, adds the note on k; node coefficients are neither listed nor part of the correlations. */
function thicknessOnly(u: Uncertainty): Uncertainty {
  return { ...u, entries: u.entries.filter(e => e.role === 'thickness'), correlations: [], total: null, extraNote: BSPLINE_K_NOTE };
}

/** ± of the thickness of a (plain) B-spline result; null when it cannot be calculated. */
export function splineUncertainty(P: Problem, res: AutofitResult, reference: boolean): Uncertainty | null {
  try {
    const sp = res.spline, dE = res.settings?.nodeSpacingEv;
    if (!sp || !dE || !res.cauchy) return null;
    const G = makeGrid(P.E, dE), K = G.K;
    if (K !== sp.nCoef.length || K !== sp.kCoef.length || Math.abs(G.e0 - sp.e0) > 1e-7 || Math.abs(G.h - sp.h) > 1e-7) return null;
    const opt = res.options, tr = res.cauchy.transparentMinNm;
    // nodes with weight on at least one measured wavelength
    const used = new Uint8Array(K);
    for (let w = 0; w < P.E.length; w++) for (let b = 0; b < 4; b++) if (G.val[4 * w + b] > 1e-6) used[G.first[w] + b] = 1;
    const fixedD = res.thicknessFixed, dB = opt?.thicknessBoundsNm;
    const lb: number[] = [fixedD ? res.thicknessNm : dB ? dB[0] : 0], ub: number[] = [fixedD ? res.thicknessNm : dB ? dB[1] : BIG];
    for (let j = 0; j < K; j++) { lb.push(used[j] ? -BIG : sp.nCoef[j]); ub.push(used[j] ? BIG : sp.nCoef[j]); }
    for (let j = 0; j < K; j++) {
      const wl = HC / Math.max(G.gre[j], G.e0), free = used[j] && wl < tr;
      lb.push(0); ub.push(free ? BIG : 0);       // the fit keeps k ≥ 0; a node on 0 is on its bound and not a parameter
    }
    const x = [res.thicknessNm, ...sp.nCoef, ...sp.kCoef];
    const params = x.map((_, i) => (i === 0 ? { label: '膜厚', layer: 0, role: 'thickness' as const } : { label: i <= K ? `n 節點 ${i}` : `k 節點 ${i - K}`, layer: 0, role: 'param' as const, id: `c${i}` }));
    const shifted = res.aoiShiftDeg !== 0 && !!opt?.fitAoiShift;
    const layered = new Layered(P, [{ model: bsplineEpsModel(sp.e0, sp.h, K), dIdx: 0, pOff: 1 }]);
    let L: UncModel = layered;
    if (shifted) { L = new WithShift(layered, P); x.push(res.aoiShiftDeg); lb.push(res.aoiShiftDeg - 5); ub.push(res.aoiShiftDeg + 5); params.push({ label: '入射角偏移', layer: 0, role: 'param', id: 'aoi' }); }
    const u = computeUncertainty({ L, x, lb, ub, params, thicknessReference: reference, mse: res.mse });
    return u ? thicknessOnly(u) : null;
  } catch { return null; }
}

/** ± of the thickness of a KK B-spline run (its own parameters: thickness, ε∞, poles, coefficients). */
export function kkUncertainty(P: Problem, fit: { model: EpsModel; x: Float64Array; lb: number[]; ub: number[] }, mse: number, reference: boolean, aoiShiftDeg = 0): Uncertainty | null {
  try {
    const params = Array.from(fit.x, (_, i) => (i === 0 ? { label: '膜厚', layer: 0, role: 'thickness' as const } : { label: `p${i}`, layer: 0, role: 'param' as const, id: `p${i}` }));
    void aoiShiftDeg;
    const L = new Layered(P, [{ model: fit.model, dIdx: 0, pOff: 1 }]);
    const u = computeUncertainty({ L, x: fit.x, lb: fit.lb, ub: fit.ub, params, thicknessReference: reference, mse });
    return u ? thicknessOnly(u) : null;
  } catch { return null; }
}
