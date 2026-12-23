/**
 * Step 1: Cauchy on the transparent region. n = A + B/λ² + C/λ⁴ (λ in µm), k = 0.
 * Thickness × index scan, the 8 best distinct thicknesses are each fitted, the best one wins.
 */
import { ncsFixedIndex } from './kernel';
import type { Problem } from './problem';

export interface CauchyFit { x: number[]; S: number }
export interface CauchyResult {
  thicknessNm: number; A: number; B: number; C: number;
  mse: number;
  /** All fitted candidates, best first. */
  fits: CauchyFit[];
  transparentMinNm: number;
  nObs: number;
}

/** Bounded Levenberg–Marquardt in scaled variables (projected steps), forward-difference Jacobian. */
export function boundedLm(f: (x: number[]) => Float64Array, x0: number[], lb: number[], ub: number[], xs: number[], maxNfev: number): CauchyFit {
  const p = x0.length;
  let x = x0.map((v, i) => Math.min(ub[i], Math.max(lb[i], v)));
  let r = f(x), S = sumSq(r), nfev = 1, mu = -1;
  const m = r.length;
  while (nfev < maxNfev) {
    const J: Float64Array[] = [];
    for (let i = 0; i < p; i++) {
      let h = 1.4901161193847656e-8 * Math.max(1, Math.abs(x[i]));
      if (x[i] + h > ub[i]) h = -h;
      const xh = x.slice(); xh[i] += h;
      const rh = f(xh), col = new Float64Array(m);
      for (let j = 0; j < m; j++) col[j] = (rh[j] - r[j]) / h * xs[i];
      J.push(col);
    }
    const A = Array.from({ length: p }, (_, a) => Array.from({ length: p }, (_, b) => dot(J[a], J[b])));
    const g = J.map(c => dot(c, r));
    if (mu < 0) mu = 1e-3 * Math.max(...A.map((row, i) => row[i]));
    let accepted = false;
    while (nfev < maxNfev) {
      const M = A.map((row, i) => row.map((v, j) => v + (i === j ? mu : 0)));
      const dz = gauss(M, g.map(v => -v));
      if (!dz) { mu *= 4; continue; }
      const xn = x.map((v, i) => Math.min(ub[i], Math.max(lb[i], v + dz[i] * xs[i])));
      const rn = f(xn), Sn = sumSq(rn); nfev++;
      if (Sn < S) {
        const rel = (S - Sn) / S, step = Math.max(...xn.map((v, i) => Math.abs(v - x[i]) / xs[i]));
        x = xn; r = rn; S = Sn; mu = Math.max(mu / 3, 1e-12); accepted = true;
        if (rel < 1e-8 || step < 1e-8) return { x, S };
        break;
      }
      mu *= 4;
      if (mu > 1e20) return { x, S };
    }
    if (!accepted) break;
  }
  return { x, S };
}

function sumSq(r: Float64Array): number { let s = 0; for (let i = 0; i < r.length; i++) s += r[i] * r[i]; return s; }
function dot(a: Float64Array, b: Float64Array | number[]): number { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * (b as Float64Array)[i]; return s; }
function gauss(M: number[][], b: number[]): number[] | null {
  const n = b.length, A = M.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (!(Math.abs(A[p][c]) > 0)) return null;
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = c + 1; r < n; r++) { const f = A[r][c] / A[c][c]; for (let j = c; j <= n; j++) A[r][j] -= f * A[c][j]; }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) { let s = A[r][n]; for (let j = r + 1; j < n; j++) s -= A[r][j] * x[j]; x[r] = s / A[r][r]; }
  return x.every(Number.isFinite) ? x : null;
}

export const CAUCHY_START_N = [1.45, 1.6, 1.8, 2.1];

export const CAUCHY_A_BOUNDS = [1.2, 3] as const;

/** fixedD: known thickness, only A, B, C are fitted. dBounds: the fitted thickness stays inside (expected thickness ± tolerance). */
export function fitCauchy(P: Problem, transparentMinNm: number, dMin: number, dMax: number, fixedD: number | null = null, dBounds?: readonly [number, number]): CauchyResult | null {
  const T = P.obsWhere(w => P.wl[w] >= transparentMinNm);
  if (T.length < 12) return null;
  const x2 = Float64Array.from(T, o => (1000 / P.wl[P.obsW[o]]) ** 2);
  const out = new Float64Array(3);
  const resid = (p: number[]): Float64Array => {
    const r = new Float64Array(3 * T.length);
    for (let i = 0; i < T.length; i++) {
      const o = T[i], n = p[1] + p[2] * x2[i] + p[3] * x2[i] * x2[i];
      P.point(o, n, 0, p[0], out, 0);
      for (let c = 0; c < 3; c++) r[3 * i + c] = out[c] - P.obs[3 * o + c];
    }
    return r;
  };
  const grid: [number, number, number][] = [];
  const coef = new Float64Array(10 * T.length);
  for (const n0 of CAUCHY_START_N) {
    for (let i = 0; i < T.length; i++) P.prepare(T[i], n0 + 0.005 * x2[i], 0, coef, 10 * i);
    for (let d = fixedD ?? dMin; fixedD ? d === fixedD : d < dMax; d = fixedD ? NaN : d + 3) {
      let s = 0;
      for (let i = 0; i < T.length; i++) {
        ncsFixedIndex(coef, 10 * i, d, out, 0);
        const b = 3 * T[i], e0 = out[0] - P.obs[b], e1 = out[1] - P.obs[b + 1], e2 = out[2] - P.obs[b + 2];
        s += e0 * e0 + e1 * e1 + e2 * e2;
      }
      grid.push([s, d, n0]);
    }
  }
  grid.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  const picked: [number, number, number][] = [];
  for (const c of grid) {
    if (picked.every(q => Math.abs(c[1] - q[1]) > Math.max(6, 0.02 * c[1]))) picked.push(c);
    if (picked.length === 8) break;
  }
  const lo = [5, CAUCHY_A_BOUNDS[0], -0.05, -0.02], hi = [Math.max(3000, dMax * 1.5), CAUCHY_A_BOUNDS[1], 0.2, 0.05], xs = [1, 0.01, 0.001, 0.0003];
  if (dBounds) { lo[0] = dBounds[0]; hi[0] = dBounds[1]; }
  const fits = fixedD
    ? picked.map(c => { const f = boundedLm(p => resid([fixedD, ...p]), [c[2], 0.005, 0], lo.slice(1), hi.slice(1), xs.slice(1), 60); return { x: [fixedD, ...f.x], S: f.S }; }).sort((a, b) => a.S - b.S)
    : picked.map(c => boundedLm(resid, [c[1], c[2], 0.005, 0], lo, hi, xs, 60)).sort((a, b) => a.S - b.S);
  const b = fits[0];
  const dof = 3 * T.length - (fixedD ? 3 : 4);
  return { thicknessNm: b.x[0], A: b.x[1], B: b.x[2], C: b.x[3], mse: 1000 * Math.sqrt(b.S / dof), fits, transparentMinNm, nObs: T.length };
}

export const cauchyN = (c: { A: number; B: number; C: number }, wlNm: number): number => {
  const x2 = (1000 / wlNm) ** 2; return c.A + c.B * x2 + c.C * x2 * x2;
};
