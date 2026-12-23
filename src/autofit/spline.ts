/**
 * Step 2: cubic B-spline n and k on a uniform photon-energy knot grid, expanded from long to short wavelengths.
 *
 * Each expansion step only solves the nodes near the new edge; when a step fits clearly worse than the noise level it is
 * retried from a small grid of n, k starts (wrong-branch recovery). Finally thickness and all nodes are released together.
 * k nodes in the transparent region are held at 0; all other k coefficients are kept ≥ 0. Nothing pulls k toward 0.
 *
 * Jacobian: for every observation the model is differenced once in n, once in k and once in thickness; the columns of
 * the node coefficients are those per-wavelength derivatives times the basis values (the basis is linear in the nodes).
 */
import { luSolve } from './linalg';
import { HC, Problem } from './problem';
import type { CauchyResult } from './cauchy';

export interface SplineGrid {
  e0: number; h: number; K: number; m: number;
  /** First basis index per wavelength; four values per wavelength. */
  first: Int32Array; val: Float64Array;
  /** Greville-like centre energy of each basis (the middle knot). */
  gre: Float64Array;
}

export function makeGrid(E: Float64Array, dE: number): SplineGrid {
  let eMin = Infinity, eMax = -Infinity;
  for (const e of E) { if (e < eMin) eMin = e; if (e > eMax) eMax = e; }
  const e0 = eMin - 1e-9, e1 = eMax + 1e-9, m = Math.max(1, Math.ceil((e1 - e0) / dE)), h = (e1 - e0) / m, K = m + 3;
  const first = new Int32Array(E.length), val = new Float64Array(4 * E.length);
  for (let i = 0; i < E.length; i++) {
    const s = Math.min(m - 1, Math.max(0, Math.floor((E[i] - e0) / h)));
    const u = (E[i] - (e0 + s * h)) / h, u2 = u * u, u3 = u2 * u;
    first[i] = s;
    val[4 * i] = (1 - u) ** 3 / 6;
    val[4 * i + 1] = (3 * u3 - 6 * u2 + 4) / 6;
    val[4 * i + 2] = (-3 * u3 + 3 * u2 + 3 * u + 1) / 6;
    val[4 * i + 3] = u3 / 6;
  }
  const gre = Float64Array.from({ length: K }, (_, j) => e0 + (j - 1) * h);
  return { e0, h, K, m, first, val, gre };
}

/** Value of the spline with coefficients c at energy E (0 outside the knot span). */
export function splineAt(g: { e0: number; h: number }, c: ArrayLike<number>, E: number): number {
  const m = c.length - 3;
  const x = (E - g.e0) / g.h;
  if (x < -1e-9 || x > m + 1e-9) return NaN;
  const s = Math.min(m - 1, Math.max(0, Math.floor(x)));
  const u = x - s, u2 = u * u, u3 = u2 * u;
  return c[s] * (1 - u) ** 3 / 6 + c[s + 1] * (3 * u3 - 6 * u2 + 4) / 6 + c[s + 2] * (-3 * u3 + 3 * u2 + 3 * u + 1) / 6 + c[s + 3] * u3 / 6;
}

export interface SplineRun {
  d: number; n: Float64Array; k: Float64Array; S: number; mse: number;
  grid: SplineGrid; nOnGrid: Float64Array; kOnGrid: Float64Array;
  window: number; dE: number; shift: number; params: number;
}

export interface RunOptions {
  dE: number; window: number; transparentMinNm: number; noise?: number; retryEv?: number; shouldStop?: () => boolean;
  /** Skip the long→short expansion: project these n(E), k(E) on the grid and release everything at once. */
  start?: { n: (E: number) => number; k: (E: number) => number; d: number };
  /** Thickness is known: never released. */
  fixedThickness?: boolean;
  /** The thickness stays inside these bounds (expected thickness ± tolerance). */
  dBounds?: readonly [number, number];
}

export class Stopped extends Error { constructor() { super('已停止'); this.name = 'AbortError'; } }

export function runSpline(P: Problem, c: Pick<CauchyResult, 'thicknessNm' | 'A' | 'B' | 'C'>, o: RunOptions): SplineRun {
  const tr = o.transparentMinNm, window = o.window, noise = o.noise ?? 3, retryEv = o.retryEv ?? 0.6, dE = o.dE;
  const G = makeGrid(P.E, dE), K = G.K, nw = P.wl.length;
  const wlNode = Float64Array.from(G.gre, e => HC / Math.max(e, G.e0));
  let n = Float64Array.from(wlNode, w => { const x2 = (1000 / Math.max(w, tr)) ** 2; return c.A + c.B * x2 + c.C * x2 * x2; });
  let k = new Float64Array(K);
  let d = c.thicknessNm;
  const kfree = Uint8Array.from(wlNode, w => (w < tr ? 1 : 0));
  const obsW = P.obsW, obs = P.obs, out = new Float64Array(3), base = new Float64Array(3), tmp = new Float64Array(3);

  const nkAt = (nc: Float64Array, kc: Float64Array, w: number): [number, number] => {
    const s = G.first[w], v = G.val;
    return [nc[s] * v[4 * w] + nc[s + 1] * v[4 * w + 1] + nc[s + 2] * v[4 * w + 2] + nc[s + 3] * v[4 * w + 3],
      kc[s] * v[4 * w] + kc[s + 1] * v[4 * w + 1] + kc[s + 2] * v[4 * w + 2] + kc[s + 3] * v[4 * w + 3]];
  };
  const sumSq = (list: Int32Array, nc: Float64Array, kc: Float64Array, dd: number, r?: Float64Array): number => {
    let S = 0;
    for (let i = 0; i < list.length; i++) {
      const ob = list[i], [nv, kv] = nkAt(nc, kc, obsW[ob]);
      P.point(ob, nv, kv, dd, out, 0);
      for (let q = 0; q < 3; q++) { const e = out[q] - obs[3 * ob + q]; S += e * e; if (r) r[3 * i + q] = e; }
    }
    return S;
  };

  const solve = (list: Int32Array, fr: number[], fk: number[], d0: number, n0: Float64Array, k0: Float64Array, freed: boolean, it: number) => {
    if (o.shouldStop?.()) throw new Stopped();
    let nc = Float64Array.from(n0), kc = Float64Array.from(k0), dd = d0;
    const nf = fr.length, nk = fk.length, Pn = nf + nk + (freed ? 1 : 0);
    const colN = new Int32Array(K).fill(-1), colK = new Int32Array(K).fill(-1);
    fr.forEach((j, i) => { colN[j] = i; }); fk.forEach((j, i) => { colK[j] = nf + i; });
    let lam = 1e-3;
    let r = new Float64Array(3 * list.length);
    let S = sumSq(list, nc, kc, dd, r);
    if (Pn === 0) return { n: nc, k: kc, d: dd, S };
    const A = new Float64Array(Pn * Pn), g = new Float64Array(Pn);
    const cols = new Int32Array(9), vals = new Float64Array(9);
    const M = new Float64Array(Pn * Pn), y = new Float64Array(Pn), rhs = new Float64Array(Pn);
    const act = new Uint8Array(Pn), idx = new Int32Array(Pn);
    const hN = 1e-5, hD = 1e-4;
    for (let iter = 0; iter < it; iter++) {
      A.fill(0); g.fill(0);
      for (let i = 0; i < list.length; i++) {
        const ob = list[i], w = obsW[ob], [nv, kv] = nkAt(nc, kc, w);
        for (let q = 0; q < 3; q++) base[q] = r[3 * i + q] + obs[3 * ob + q];
        P.point(ob, nv + hN, kv, dd, tmp, 0); const jn0 = (tmp[0] - base[0]) / hN, jn1 = (tmp[1] - base[1]) / hN, jn2 = (tmp[2] - base[2]) / hN;
        P.point(ob, nv, kv + hN, dd, tmp, 0); const jk0 = (tmp[0] - base[0]) / hN, jk1 = (tmp[1] - base[1]) / hN, jk2 = (tmp[2] - base[2]) / hN;
        let jd0 = 0, jd1 = 0, jd2 = 0;
        if (freed) { P.point(ob, nv, kv, dd + hD, tmp, 0); jd0 = (tmp[0] - base[0]) / hD; jd1 = (tmp[1] - base[1]) / hD; jd2 = (tmp[2] - base[2]) / hD; }
        const s = G.first[w];
        for (let q = 0; q < 3; q++) {
          const jn = q === 0 ? jn0 : q === 1 ? jn1 : jn2, jk = q === 0 ? jk0 : q === 1 ? jk1 : jk2, jd = q === 0 ? jd0 : q === 1 ? jd1 : jd2;
          let cnt = 0;
          for (let b = 0; b < 4; b++) {
            const j = s + b, bv = G.val[4 * w + b];
            if (colN[j] >= 0) { cols[cnt] = colN[j]; vals[cnt++] = jn * bv; }
            if (colK[j] >= 0) { cols[cnt] = colK[j]; vals[cnt++] = jk * bv; }
          }
          if (freed) { cols[cnt] = Pn - 1; vals[cnt++] = jd; }
          const rv = r[3 * i + q];
          for (let a = 0; a < cnt; a++) {
            const ca = cols[a], va = vals[a];
            g[ca] += va * rv;
            const row = ca * Pn;
            for (let b2 = 0; b2 < cnt; b2++) A[row + cols[b2]] += va * vals[b2];
          }
        }
      }
      let ok = false, n2 = nc, k2 = kc, d2 = dd, S2 = S, r2 = r;
      for (let t = 0; t < 8; t++) {
        act.fill(1);
        for (let a = 0; a < 4; a++) {
          let na = 0;
          for (let p = 0; p < Pn; p++) if (act[p]) idx[na++] = p;
          for (let p = 0; p < na; p++) {
            const ip = idx[p];
            for (let q = 0; q < na; q++) M[p * na + q] = A[ip * Pn + idx[q]];
            M[p * na + p] += lam * (A[ip * Pn + ip] + 1e-9);
            rhs[p] = -g[ip];
          }
          y.fill(0);
          if (luSolve(M, rhs, na)) for (let p = 0; p < na; p++) y[idx[p]] = rhs[p];
          let anyBad = false;
          for (let q = 0; q < nk; q++) {
            const p = nf + q, j = fk[q];
            if (kc[j] + y[p] < 0 && kc[j] <= 1e-12 && act[p]) { act[p] = 0; anyBad = true; }
          }
          if (!anyBad) break;
        }
        n2 = Float64Array.from(nc); k2 = Float64Array.from(kc);
        for (let q = 0; q < nf; q++) n2[fr[q]] += Math.min(0.15, Math.max(-0.15, y[q]));
        for (let q = 0; q < nk; q++) k2[fk[q]] = Math.max(0, k2[fk[q]] + Math.min(0.15, Math.max(-0.15, y[nf + q])));
        d2 = freed ? dd + Math.min(0.05 * dd, Math.max(-0.05 * dd, y[Pn - 1])) : dd;
        if (freed && o.dBounds) d2 = Math.min(o.dBounds[1], Math.max(o.dBounds[0], d2));
        r2 = new Float64Array(3 * list.length);
        S2 = sumSq(list, n2, k2, d2, r2);
        if (S2 < S) { ok = true; break; }
        lam *= 6;
      }
      if (!ok) break;
      const rel = (S - S2) / S;
      nc = n2; kc = k2; dd = d2; r = r2; S = S2; lam = Math.max(lam / 5, 1e-9);
      if (rel < 1e-6) break;
    }
    return { n: nc, k: kc, d: dd, S };
  };

  /** Least-squares coefficients of f(E) on the data energies. */
  function project(f: (E: number) => number): Float64Array {
    const A = new Float64Array(K * K), b = new Float64Array(K);
    for (let w = 0; w < nw; w++) {
      const y = f(P.E[w]), s = G.first[w];
      if (!Number.isFinite(y)) continue;
      for (let a = 0; a < 4; a++) {
        const va = G.val[4 * w + a];
        b[s + a] += va * y;
        for (let c2 = 0; c2 < 4; c2++) A[(s + a) * K + s + c2] += va * G.val[4 * w + c2];
      }
    }
    let tr2 = 0; for (let j = 0; j < K; j++) tr2 += A[j * K + j];
    for (let j = 0; j < K; j++) A[j * K + j] += 1e-9 * tr2 / K;
    return luSolve(A, b, K) ? b : new Float64Array(K);
  }
  // which bases carry weight for a wavelength subset
  const usedBases = (wPred: (w: number) => boolean): number[] => {
    const used = new Uint8Array(K);
    for (let w = 0; w < nw; w++) if (wPred(w)) for (let b = 0; b < 4; b++) if (G.val[4 * w + b] > 1e-6) used[G.first[w] + b] = 1;
    return [...used.keys()].filter(j => used[j]);
  };
  const touches = (w: number, set: Uint8Array): boolean => {
    for (let b = 0; b < 4; b++) if (set[G.first[w] + b] && G.val[4 * w + b] > 1e-6) return true;
    return false;
  };
  const asSet = (list: number[]): Uint8Array => { const s = new Uint8Array(K); for (const j of list) s[j] = 1; return s; };

  let wMin = Infinity; for (const w of P.wl) wMin = Math.min(wMin, w);
  const lims: number[] = [];
  for (let i = 1; tr - i * window > wMin; i++) lims.push(tr - i * window);
  lims.push(wMin - 1);
  const lim = 2 * (noise / 1000) ** 2;
  if (o.start) {
    n = Float64Array.from(project(o.start.n));
    const kp = project(o.start.k);
    k = Float64Array.from(kp, (v, j) => (kfree[j] ? Math.max(0, v) : 0));
    d = o.start.d;
    lims.length = 0;
  }
  for (const l of lims) {
    const inRange = (w: number) => P.wl[w] >= l;
    const used = usedBases(inRange), top = HC / (l + window);
    const fresh = used.filter(j => G.gre[j] > top);
    if (fresh.length && fresh[0] > 0) { const src = fresh[0] - 1; for (const j of fresh) { n[j] = n[src]; k[j] = k[src]; } }
    const loc = used.filter(j => G.gre[j] > top - 6 * dE - 0.25), locSet = asSet(loc);
    const li = P.obsWhere(w => inRange(w) && touches(w, locSet));
    const back = used.filter(j => G.gre[j] > top - retryEv), backSet = asSet(back);
    let best = solve(li, loc, loc.filter(j => kfree[j]), d, n, k, false, 12);
    if (best.S / (3 * li.length) > lim) {
      const bi = P.obsWhere(w => inRange(w) && touches(w, backSet));
      let S0 = sumSq(bi, best.n, best.k, d);
      outer: for (const dn of [0, -0.3, 0.3, 0.6]) {
        for (const kk of [0, 0.1, 0.3, 0.7]) {
          const n1 = Float64Array.from(n), k1 = Float64Array.from(k);
          const q = dn || kk ? back : loc;
          for (const j of q) if (G.gre[j] > top - 0.15) { n1[j] = Math.min(4, Math.max(1, n1[j] + dn)); k1[j] = kfree[j] ? kk : 0; }
          const c2 = solve(bi, back, back.filter(j => kfree[j]), d, n1, k1, false, 15);
          if (c2.S < S0 * 0.98) { S0 = c2.S; best = c2; }
        }
        if (S0 / (3 * bi.length) < lim) break outer;
      }
    }
    n = best.n; k = best.k;
  }
  const all = Int32Array.from({ length: P.nObs }, (_, i) => i);
  const allNodes = Array.from({ length: K }, (_, j) => j);
  const fin = solve(all, allNodes, allNodes.filter(j => kfree[j]), d, n, k, !o.fixedThickness, 60);
  const params = K + kfree.reduce((a, b) => a + b, 0) + (o.fixedThickness ? 0 : 1);
  const nOnGrid = new Float64Array(nw), kOnGrid = new Float64Array(nw);
  for (let w = 0; w < nw; w++) { const v = nkAt(fin.n, fin.k, w); nOnGrid[w] = v[0]; kOnGrid[w] = v[1]; }
  return {
    d: fin.d, n: fin.n, k: fin.k, S: fin.S, mse: 1000 * Math.sqrt(fin.S / Math.max(1, 3 * P.nObs - params)),
    grid: G, nOnGrid, kOnGrid, window, dE, shift: P.aoiShift, params,
  };
}
