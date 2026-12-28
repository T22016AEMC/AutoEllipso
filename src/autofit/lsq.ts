/**
 * Bounded nonlinear least squares (Levenberg–Marquardt in scaled variables) for the target-model and multi-layer fits.
 *
 * - Variables are scaled by xScale (like scipy's x_scale); a parameter with lb = ub is held fixed.
 * - Bounds: steps are projected; a parameter sitting on a bound whose step points outward is frozen for that step
 *   (active set), so a bound does not stall the other parameters.
 * - maxNfev counts residual evaluations of trial steps; Jacobian evaluations are not counted (scipy convention).
 * - A non-finite residual makes a trial step fail (it is never counted as a perfect fit).
 */
import { luSolve } from './linalg';

export interface LsqProblem {
  /** Residuals at x (length m). */
  f: (x: Float64Array) => Float64Array;
  /** ∂r/∂x_j for every j in `free` (columns, length m each). Default: forward differences of f. */
  jac?: (x: Float64Array, r: Float64Array, free: Int32Array) => Float64Array[];
}
export interface LsqOptions { lb: number[]; ub: number[]; xScale: number[]; maxNfev: number; ftol?: number; shouldStop?: () => boolean }
export interface LsqResult { x: Float64Array; S: number; nfev: number; iterations: number }

export class LsqStopped extends Error { constructor() { super('已停止'); this.name = 'AbortError'; } }

export function sumSq(r: Float64Array): number {
  let s = 0;
  for (let i = 0; i < r.length; i++) { const v = r[i]; s += v * v; }
  return Number.isFinite(s) ? s : Infinity;
}

export function fdJacobian(f: (x: Float64Array) => Float64Array, x: Float64Array, r: Float64Array, free: Int32Array, ub: number[]): Float64Array[] {
  const cols: Float64Array[] = [];
  for (const j of free) {
    let h = 1.4901161193847656e-8 * Math.max(1, Math.abs(x[j]));
    if (x[j] + h > ub[j]) h = -h;
    const xh = Float64Array.from(x); xh[j] += h;
    const rh = f(xh), c = new Float64Array(r.length);
    for (let i = 0; i < r.length; i++) { const v = (rh[i] - r[i]) / h; c[i] = Number.isFinite(v) ? v : 0; }
    cols.push(c);
  }
  return cols;
}

export function boundedLsq(pb: LsqProblem, x0: ArrayLike<number>, o: LsqOptions): LsqResult {
  const p = x0.length, lb = o.lb, ub = o.ub, xs = o.xScale, ftol = o.ftol ?? 1e-8;
  const x = Float64Array.from(x0, (v, i) => Math.min(ub[i], Math.max(lb[i], v)));
  const free = Int32Array.from([...Array(p).keys()].filter(i => ub[i] > lb[i]));
  let r = pb.f(x), S = sumSq(r), nfev = 1, iterations = 0, mu = -1;
  if (!free.length || !Number.isFinite(S)) return { x, S, nfev, iterations };
  const nf = free.length;
  const A = new Float64Array(nf * nf), g = new Float64Array(nf), M = new Float64Array(nf * nf), rhs = new Float64Array(nf);
  const act = new Uint8Array(nf), idx = new Int32Array(nf), step = new Float64Array(nf);
  const nz: (Int32Array | null)[] = new Array(nf).fill(null);
  while (nfev < o.maxNfev) {
    if (o.shouldStop?.()) throw new LsqStopped();
    iterations++;
    const J = pb.jac ? pb.jac(x, r, free) : fdJacobian(pb.f, x, r, free, ub);
    // scaled columns: ∂r/∂z = ∂r/∂x · xs
    // A column that is zero on most rows (a B-spline coefficient touches a few wavelengths) is summed over its non-zero rows only:
    // the skipped terms are exactly 0 and the order of the others is unchanged, so every sum is bit for bit the dense one.
    for (let a = 0; a < nf; a++) {
      const ca = J[a]; let c = 0;
      for (let i = 0; i < ca.length; i++) if (ca[i] !== 0) c++;
      if (c * 4 < ca.length) { const q = new Int32Array(c); c = 0; for (let i = 0; i < ca.length; i++) if (ca[i] !== 0) q[c++] = i; nz[a] = q; } else nz[a] = null;
    }
    for (let a = 0; a < nf; a++) {
      const ca = J[a], sa = xs[free[a]];
      let s = 0; for (let i = 0; i < ca.length; i++) s += ca[i] * r[i];
      g[a] = s * sa;
      for (let b = 0; b <= a; b++) {
        const cb = J[b]; let t = 0;
        const q = nz[a] ?? nz[b];
        if (q) { const u = nz[a] ? cb : ca, v = nz[a] ? ca : cb; for (let k = 0; k < q.length; k++) { const i = q[k]; t += v[i] * u[i]; } }
        else for (let i = 0; i < ca.length; i++) t += ca[i] * cb[i];
        A[a * nf + b] = A[b * nf + a] = t * sa * xs[free[b]];
      }
    }
    if (mu < 0) { let m = 0; for (let a = 0; a < nf; a++) m = Math.max(m, A[a * nf + a]); mu = 1e-3 * (m || 1); }
    let accepted = false;
    while (nfev < o.maxNfev) {
      // active set: parameters on a bound whose step would leave the box are frozen
      act.fill(1);
      step.fill(0);
      for (let pass = 0; pass < 4; pass++) {
        let na = 0;
        for (let a = 0; a < nf; a++) if (act[a]) idx[na++] = a;
        for (let i = 0; i < na; i++) {
          const ia = idx[i];
          for (let j = 0; j < na; j++) M[i * na + j] = A[ia * nf + idx[j]];
          M[i * na + i] += mu;
          rhs[i] = -g[ia];
        }
        step.fill(0);
        if (na && luSolve(M, rhs, na)) for (let i = 0; i < na; i++) step[idx[i]] = rhs[i];
        let again = false;
        for (let a = 0; a < nf; a++) {
          if (!act[a]) continue;
          const j = free[a], dx = step[a] * xs[j];
          if ((x[j] <= lb[j] && dx < 0) || (x[j] >= ub[j] && dx > 0)) { act[a] = 0; again = true; }
        }
        if (!again) break;
      }
      const xn = Float64Array.from(x);
      let maxStep = 0;
      for (let a = 0; a < nf; a++) {
        const j = free[a];
        xn[j] = Math.min(ub[j], Math.max(lb[j], x[j] + step[a] * xs[j]));
        maxStep = Math.max(maxStep, Math.abs(xn[j] - x[j]) / xs[j]);
      }
      const rn = pb.f(xn), Sn = sumSq(rn); nfev++;
      if (Sn < S) {
        const rel = (S - Sn) / S;
        x.set(xn); r = rn; S = Sn; mu = Math.max(mu / 3, 1e-15); accepted = true;
        if (rel < ftol || maxStep < 1e-10) return { x, S, nfev, iterations };
        break;
      }
      mu *= 4;
      if (mu > 1e25 || maxStep === 0 && mu > 1e10) return { x, S, nfev, iterations };
    }
    if (!accepted) break;
  }
  return { x, S, nfev, iterations };
}
