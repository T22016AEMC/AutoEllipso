/**
 * B-spline with the Kramers–Kronig relation switched on (port of the validated prototype's kk_spline).
 *
 *   ε2(E) = Σ c_j B_j(E), c_j ≥ 0 (the bases that touch the transparent region are left out: ε2 = 0 there),
 *   ε1(E) = ε∞ + Σ c_j · KK[B_j](E) + UV pole A/(Eu² − E²) − IR pole/E²,
 *
 * so n and k can never contradict each other. KK[B_j] is the principal-value integral of the basis function over a fine
 * grid (one table per node spacing). Start values come from a normal B-spline fit of the same data (its n, k and thickness).
 * The fit is one bounded least-squares problem: thickness (± 20 % of the start), ε∞, UV pole, IR pole and the coefficients.
 */
import { EpsModel, nkOfEps } from './dispersion';
import { Layered } from './layered';
import { boundedLsq, LsqStopped } from './lsq';
import { luSolve } from './linalg';
import { HC, Problem } from './problem';
import { makeGrid } from './spline';

export const KK_SPACINGS_EV = [0.05, 0.06, 0.07, 0.1] as const;
export const KK_DLIM = 0.2;
/** Widths (eV) of the fixed-width Drude terms of the `absorbing` option: absorption that continues below the measured range. */
export const KK_DRUDE_WIDTHS_EV = [0.05, 0.2, 0.5, 1, 2, 4] as const;

export interface KkRun {
  d: number; S: number; mse: number; dE: number; nodes: number; freeNodes: number;
  /** n, k on the problem's wavelength grid. */
  n: number[]; k: number[];
  /** Fit parameters: ε∞, UV amplitude, UV energy, IR amplitude, then the coefficients of the free bases. */
  x: Float64Array;
  /** k at any wavelength (nm), for the peak search. */
  kAt: (wlNm: number) => number;
  /** ε of the final fit, on the problem grid. */
  eps: { re: Float64Array; im: Float64Array };
  atBounds: { name: string; side: 'lower' | 'upper' }[];
  /** The model, solution and bounds of the final fit (for the ± of uncertaintySpline.ts). */
  fit: { model: EpsModel; x: Float64Array; lb: number[]; ub: number[] };
}

/** Cubic B-spline of unit knot spacing, support [0, 4]. */
function cubic(s: number): number {
  if (s <= 0 || s >= 4) return 0;
  if (s < 1) return s * s * s / 6;
  if (s < 2) return (-3 * s * s * s + 12 * s * s - 12 * s + 4) / 6;
  if (s < 3) return (3 * s * s * s - 24 * s * s + 60 * s - 44) / 6;
  return (4 - s) ** 3 / 6;
}

export function runKkSpline(P: Problem, start: { n: ArrayLike<number>; k: ArrayLike<number>; d: number }, dE: number, transparentMinNm: number,
  o: { shouldStop?: () => boolean; dBounds?: readonly [number, number] | null; fixedD?: number | null; absorbing?: boolean } = {}): KkRun {
  const E = P.E, nw = E.length, G = makeGrid(E, dE), K = G.K, h = G.h, lo = G.e0, hi = G.e0 + G.m * G.h;
  // bases without any weight in the transparent region are free; the others stay at 0
  const free: number[] = [];
  const touched = new Uint8Array(K);
  for (let w = 0; w < nw; w++) if (P.wl[w] >= transparentMinNm) for (let b = 0; b < 4; b++) if (G.val[4 * w + b] > 1e-9) touched[G.first[w] + b] = 1;
  for (let j = 0; j < K; j++) if (!touched[j]) free.push(j);
  const nb = free.length, G_D: readonly number[] = o.absorbing ? KK_DRUDE_WIDTHS_EV : [], nf = nb + G_D.length;
  const col = new Int32Array(K).fill(-1); free.forEach((j, i) => { col[j] = i; });
  // C2: ε2 of each free basis at every data energy
  const C2 = new Float64Array(nw * nf);
  for (let w = 0; w < nw; w++) for (let b = 0; b < 4; b++) { const c = col[G.first[w] + b]; if (c >= 0) C2[w * nf + c] = G.val[4 * w + b]; }
  // C1: ε1 of each free basis = Hilbert transform over a fine grid (cells of width h/8)
  const g0 = Math.max(0.001, lo - 3 * h), g1 = hi + 3 * h, step = h / 8, nG = Math.ceil((g1 - g0) / step - 1e-12);
  const gc = new Float64Array(nG), ga = new Float64Array(nG), gb = new Float64Array(nG);
  for (let i = 0; i < nG; i++) { gc[i] = g0 + i * step + step / 2; ga[i] = Math.abs(gc[i] - step / 2); gb[i] = gc[i] + step / 2; }
  // basis j covers [lo + (j − 3) h, lo + (j + 1) h]
  const baseAt = (x: number, j: number) => cubic((x - lo) / h + 3 - j);
  const gFirst = new Int32Array(nG), gVal = new Float64Array(4 * nG);
  for (let i = 0; i < nG; i++) {
    const s = Math.floor((gc[i] - lo) / h) ;
    gFirst[i] = s;
    for (let b = 0; b < 4; b++) gVal[4 * i + b] = baseAt(gc[i], s + b);
  }
  const hilbertRow = (e: number, out: Float64Array) => {
    out.fill(0);
    const ee = (e + 1.37e-5) ** 2;
    for (let i = 0; i < nG; i++) {
      const m = Math.log(Math.abs((gb[i] * gb[i] - ee) / (ga[i] * ga[i] - ee))) / Math.PI;
      for (let b = 0; b < 4; b++) { const c = col[gFirst[i] + b]; if (c >= 0 && gFirst[i] + b >= 0 && gFirst[i] + b < K) out[c] += m * gVal[4 * i + b]; }
    }
  };
  const C1 = new Float64Array(nw * nf), rowTmp = new Float64Array(nf);
  for (let w = 0; w < nw; w++) { hilbertRow(E[w], rowTmp); C1.set(rowTmp, w * nf); }

  for (let w = 0; w < nw; w++) G_D.forEach((g, i) => { const e = E[w], D = e * e + g * g; C1[w * nf + nb + i] = -1 / D; C2[w * nf + nb + i] = g / (e * D); });

  // start: ε2 coefficients from the B-spline ε2, then ε∞ and the two poles from the rest of ε1
  const e1t = new Float64Array(nw), e2t = new Float64Array(nw);
  for (let i = 0; i < nw; i++) { const n = start.n[i], k = start.k[i]; e1t[i] = n * n - k * k; e2t[i] = 2 * n * k; }
  const normal = (A: Float64Array, cols: number, y: Float64Array): Float64Array => {
    const M = new Float64Array(cols * cols), b = new Float64Array(cols);
    for (let i = 0; i < nw; i++) for (let a = 0; a < cols; a++) { const va = A[i * cols + a]; if (va === 0) continue; b[a] += va * y[i]; for (let c = 0; c <= a; c++) M[a * cols + c] += va * A[i * cols + c]; }
    let tr = 0; for (let a = 0; a < cols; a++) { tr += M[a * cols + a]; for (let c = a + 1; c < cols; c++) M[a * cols + c] = M[c * cols + a]; }
    for (let a = 0; a < cols; a++) M[a * cols + a] += 1e-12 * tr / Math.max(1, cols) + 1e-300;
    return luSolve(M, b, cols) ? b : new Float64Array(cols);
  };
  const c0 = normal(C2, nf, e2t).map(v => Math.max(v, 1e-6));
  const r0 = new Float64Array(nw);
  for (let i = 0; i < nw; i++) { let s = 0; for (let j = 0; j < nf; j++) s += C1[i * nf + j] * c0[j]; r0[i] = e1t[i] - s; }
  const Eu0 = hi + 1.5, V = new Float64Array(nw * 3);
  for (let i = 0; i < nw; i++) { V[3 * i] = 1; V[3 * i + 1] = 1 / (1 - (E[i] / Eu0) ** 2); V[3 * i + 2] = -1 / (E[i] * E[i]); }
  const p = normal(V, 3, r0);
  const clip = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
  const d0 = o.fixedD ?? start.d;
  const x0 = Float64Array.from([d0, clip(p[0], 0.3, 5), clip(p[1], 0.01, 900), Eu0, clip(p[2], 1e-4, 4), ...c0]);
  let dLo = d0 * (1 - KK_DLIM), dHi = d0 * (1 + KK_DLIM);
  if (o.fixedD != null) { dLo = dHi = o.fixedD; } else if (o.dBounds) { dLo = Math.max(dLo, o.dBounds[0]); dHi = Math.min(dHi, o.dBounds[1]); if (dLo > dHi) dLo = dHi = clip(d0, o.dBounds[0], o.dBounds[1]); }
  const lb = [dLo, 0.2, 0, hi + 0.2, 0, ...new Array(nf).fill(0)];
  // absorbing: wider limits (ε∞ ≤ 10, poles up to 2000 / 200, coefficients ≤ 300, Drude amplitudes ≤ 2000); otherwise the original limits
  const ub = o.absorbing ? [dHi, 10, 2000, 20, 200, ...new Array(nb).fill(300), ...new Array(G_D.length).fill(2000)] : [dHi, 6, 1000, 20, 5, ...new Array(nf).fill(60)];
  const NAMES = ['膜厚', 'ε∞', 'UV 極點振幅', 'UV 極點能量', 'IR 極點振幅'];

  const model: EpsModel = {
    nParams: 4 + nf,
    eval(Ein, x, re, im) {
      if (Ein.length !== nw) throw new Error('KK B-spline 只能在擬合波長上計算。');
      for (let i = 0; i < nw; i++) {
        const e = Ein[i];
        let a = x[0] + x[1] / (x[2] * x[2] - e * e) - x[3] / (e * e), b = 0;
        for (let j = 0; j < nf; j++) { const c = x[4 + j]; a += C1[i * nf + j] * c; b += C2[i * nf + j] * c; }
        re[i] = a; im[i] = b;
      }
    },
    deriv(Ein, x, j, dRe, dIm) {
      dIm.fill(0);
      for (let i = 0; i < nw; i++) {
        const e = Ein[i], u = x[2] * x[2] - e * e;
        if (j === 0) dRe[i] = 1;
        else if (j === 1) dRe[i] = 1 / u;
        else if (j === 2) dRe[i] = -2 * x[2] * x[1] / (u * u);
        else if (j === 3) dRe[i] = -1 / (e * e);
        else { dRe[i] = C1[i * nf + j - 4]; dIm[i] = C2[i * nf + j - 4]; }
      }
    },
  };
  const L = new Layered(P, [{ model, dIdx: 0, pOff: 1 }]);
  const xs = Array.from(x0, v => Math.max(Math.abs(v), 0.05));
  let q;
  try { q = boundedLsq({ f: L.f, jac: L.jac }, Array.from(x0).map((v, i) => clip(v, lb[i] + 1e-9, ub[i] - 1e-9)), { lb, ub, xScale: xs, maxNfev: 80, shouldStop: o.shouldStop }); }
  catch (e) { if (e instanceof LsqStopped) throw e; throw e; }
  const nFree = lb.filter((v, i) => ub[i] > v).length;
  const re = new Float64Array(nw), im = new Float64Array(nw);
  model.eval(E, q.x.subarray(1), re, im);
  const n: number[] = [], k: number[] = [];
  for (let i = 0; i < nw; i++) { const [a, b] = nkOfEps(re[i], im[i]); n.push(a); k.push(b); }
  const xe = q.x.subarray(1);
  // k at an arbitrary wavelength: ε2 from the bases directly, ε1 from the same Hilbert row
  const rowA = new Float64Array(nf);
  const kAt = (wl: number) => {
    const e = HC / wl;
    if (e < lo - 1e-9 || e > hi + 1e-9) return NaN;
    let b = 0, a = xe[0] + xe[1] / (xe[2] * xe[2] - e * e) - xe[3] / (e * e);
    hilbertRow(e, rowA);
    for (let jj = 0; jj < nf; jj++) a += rowA[jj] * xe[4 + jj];
    const s = Math.min(G.m - 1, Math.max(0, Math.floor((e - lo) / h)));
    for (let t = 0; t < 4; t++) { const c = col[s + t]; if (c >= 0) b += baseAt(e, s + t) * xe[4 + c]; }
    G_D.forEach((g, i) => { const D = e * e + g * g, c = xe[4 + nb + i]; a -= c / D; b += c * g / (e * D); });   // Drude terms (none unless `absorbing`)
    return nkOfEps(a, b)[1];
  };
  const atBounds: KkRun['atBounds'] = [];
  for (let j = 0; j < 5; j++) if (ub[j] > lb[j]) {
    if (Math.abs(q.x[j] - lb[j]) <= 1e-6 * Math.max(1, Math.abs(lb[j]))) atBounds.push({ name: NAMES[j], side: 'lower' });
    else if (Math.abs(q.x[j] - ub[j]) <= 1e-6 * Math.max(1, Math.abs(ub[j]))) atBounds.push({ name: NAMES[j], side: 'upper' });
  }
  return { d: q.x[0], S: q.S, mse: L.mse(q.S, nFree), dE, nodes: K, freeNodes: nf, n, k, x: xe.slice(), kAt, eps: { re, im }, atBounds, fit: { model, x: Float64Array.from(q.x), lb, ub } };
}
