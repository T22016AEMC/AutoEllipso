/**
 * Ψ/Δ of ambient / layer 1 / … / layer L / [oxide] / substrate, with each layer's ε from a dispersion model, as a
 * least-squares problem. Same Airy recursion and sign conventions as kernel.ts (for one layer the two agree to rounding;
 * scripts/target-checks.ts compares both with the shared TMM solver).
 *
 * Parameter vector x: per layer its thickness at dIdx and its model parameters at pOff … pOff + model.nParams − 1.
 * Jacobian by the chain rule: per layer one simulation with the thickness moved and two with ε moved (real, imaginary) at
 * every wavelength at once (each observation depends only on its own wavelength), then ∂ε/∂p from the model.
 */
import type { EpsModel } from './dispersion';
import { psiDeltaFromNcs } from './kernel';
import type { Problem } from './problem';

export interface ModelLayer { model: EpsModel; dIdx: number; pOff: number }

let RE = 0, IM = 0;
function sqrtUpper(ar: number, ai: number): void {
  const m = Math.hypot(ar, ai);
  let re = Math.sqrt(Math.max(0, (m + ar) / 2)), im = Math.sqrt(Math.max(0, (m - ar) / 2));
  if (ai < 0) im = -im;
  if (im < 0) { re = -re; im = -im; }
  RE = re; IM = im;
}
function div(ar: number, ai: number, br: number, bi: number): void {
  const d = br * br + bi * bi;
  RE = (ar * br + ai * bi) / d; IM = (ai * br - ar * bi) / d;
}
function airy(r1r: number, r1i: number, r2r: number, r2i: number, xr: number, xi: number): void {
  const tr = r2r * xr - r2i * xi, ti = r2r * xi + r2i * xr;
  const nr = r1r + tr, ni = r1i + ti;
  const pr = r1r * tr - r1i * ti, pi = r1r * ti + r1i * tr;
  div(nr, ni, 1 + pr, pi);
}

/**
 * N, C, S of one point. eR, eI, d: layers top → bottom (L of them, oxide included as an ordinary layer).
 * qR, qI: scratch of length ≥ L.
 */
export function ncsStack(L: number, eR: Float64Array, eI: Float64Array, d: Float64Array, wl: number, s2: number,
  sr: number, si: number, qR: Float64Array, qI: Float64Array, out: Float64Array, at: number): void {
  const q0 = Math.sqrt(1 - s2);
  for (let l = 0; l < L; l++) { sqrtUpper(eR[l] - s2, eI[l]); qR[l] = RE; qI[l] = IM; }
  sqrtUpper(sr - s2, si); const qsR = RE, qsI = IM;
  // bottom interface: last layer / substrate
  const b = L - 1;
  div(qR[b] - qsR, qI[b] - qsI, qR[b] + qsR, qI[b] + qsI); let sR = RE, sI = IM;
  let ar = sr * qR[b] - si * qI[b], ai = sr * qI[b] + si * qR[b];
  let br = eR[b] * qsR - eI[b] * qsI, bi = eR[b] * qsI + eI[b] * qsR;
  div(ar - br, ai - bi, ar + br, ai + bi); let pR = RE, pI = IM;
  for (let l = L - 1; l >= 0; l--) {
    // upper interface of layer l: medium above (ambient when l = 0) / layer l
    const uR = l === 0 ? q0 : qR[l - 1], uI = l === 0 ? 0 : qI[l - 1];
    const ueR = l === 0 ? 1 : eR[l - 1], ueI = l === 0 ? 0 : eI[l - 1];
    div(uR - qR[l], uI - qI[l], uR + qR[l], uI + qI[l]); const rsR = RE, rsI = IM;
    ar = eR[l] * uR - eI[l] * uI; ai = eR[l] * uI + eI[l] * uR;       // ε_l · q_above
    br = ueR * qR[l] - ueI * qI[l]; bi = ueR * qI[l] + ueI * qR[l];   // ε_above · q_l
    div(ar - br, ai - bi, ar + br, ai + bi); const rpR = RE, rpI = IM;
    const a = 4 * Math.PI * d[l] / wl, mag = Math.exp(-a * qI[l]), xr = mag * Math.cos(a * qR[l]), xi = mag * Math.sin(a * qR[l]);
    airy(rsR, rsI, sR, sI, xr, xi); sR = RE; sI = IM;
    airy(rpR, rpI, pR, pI, xr, xi); pR = RE; pI = IM;
  }
  div(pR, pI, sR, sI);
  const m2 = RE * RE + IM * IM, den = 1 + m2;
  out[at] = (1 - m2) / den; out[at + 1] = 2 * RE / den; out[at + 2] = -2 * IM / den;
}

export class Layered {
  readonly L: number;            // model layers (+1 when the oxide is present)
  readonly obsList: Int32Array;  // observations used
  readonly wUsed: Int32Array;    // wavelength indices needed
  private Ew: Float64Array;      // energies of wUsed
  private wPos: Int32Array;      // wavelength index → position in wUsed (−1 if unused)
  private eR: Float64Array[]; private eI: Float64Array[];
  private sR = new Float64Array(0); private sI = new Float64Array(0);
  private dRe = new Float64Array(0); private dIm = new Float64Array(0);

  constructor(readonly P: Problem, readonly layers: ModelLayer[], obsList?: Int32Array) {
    this.obsList = obsList ?? Int32Array.from({ length: P.nObs }, (_, i) => i);
    this.L = layers.length + (P.oxD > 0 ? 1 : 0);
    const used = new Uint8Array(P.wl.length);
    for (const o of this.obsList) used[P.obsW[o]] = 1;
    this.wUsed = Int32Array.from([...used.keys()].filter(w => used[w]));
    this.wPos = new Int32Array(P.wl.length).fill(-1);
    this.wUsed.forEach((w, i) => { this.wPos[w] = i; });
    this.Ew = Float64Array.from(this.wUsed, w => P.E[w]);
    const nw = this.wUsed.length;
    this.eR = Array.from({ length: this.L }, () => new Float64Array(nw));
    this.eI = Array.from({ length: this.L }, () => new Float64Array(nw));
    if (P.oxD > 0) this.wUsed.forEach((w, i) => { this.eR[this.L - 1][i] = P.oxR[w]; this.eI[this.L - 1][i] = P.oxI[w]; });
  }

  get m(): number { return 3 * this.obsList.length; }
  get energies(): Float64Array { return this.Ew; }

  private fillEps(x: ArrayLike<number>, eR = this.eR, eI = this.eI): void {
    this.layers.forEach((ly, l) => ly.model.eval(this.Ew, sub(x, ly.pOff, ly.model.nParams), eR[l], eI[l]));
  }
  private thick(x: ArrayLike<number>): Float64Array {
    const d = new Float64Array(this.L);
    this.layers.forEach((ly, l) => { d[l] = x[ly.dIdx]; });
    if (this.P.oxD > 0) d[this.L - 1] = this.P.oxD;
    return d;
  }
  /** Model N, C, S of the used observations (3 per observation) for the current ε arrays. */
  private simulate(d: Float64Array, eR = this.eR, eI = this.eI): Float64Array {
    const P = this.P, L = this.L, out = new Float64Array(this.m);
    const er = new Float64Array(L), ei = new Float64Array(L), qR = new Float64Array(L), qI = new Float64Array(L);
    for (let i = 0; i < this.obsList.length; i++) {
      const o = this.obsList[i], w = P.obsW[o], k = this.wPos[w];
      for (let l = 0; l < L; l++) { er[l] = eR[l][k]; ei[l] = eI[l][k]; }
      ncsStack(L, er, ei, d, P.wl[w], P.sin2(o), P.subR[w], P.subI[w], qR, qI, out, 3 * i);
    }
    return out;
  }
  private resid(sim: Float64Array): Float64Array {
    const P = this.P;
    for (let i = 0; i < this.obsList.length; i++) { const b = 3 * this.obsList[i]; sim[3 * i] -= P.obs[b]; sim[3 * i + 1] -= P.obs[b + 1]; sim[3 * i + 2] -= P.obs[b + 2]; }
    return sim;
  }

  f = (x: Float64Array): Float64Array => { this.fillEps(x); return this.resid(this.simulate(this.thick(x))); };

  jac = (x: Float64Array, r: Float64Array, free: Int32Array): Float64Array[] => {
    const m = this.m, nw = this.wUsed.length, isFree = new Map<number, number>();
    free.forEach((j, a) => isFree.set(j, a));
    const cols: Float64Array[] = Array.from({ length: free.length }, () => new Float64Array(m));
    this.fillEps(x);
    const d = this.thick(x);
    if (this.sR.length !== nw) { this.sR = new Float64Array(nw); this.sI = new Float64Array(nw); this.dRe = new Float64Array(nw); this.dIm = new Float64Array(nw); }
    this.layers.forEach((ly, l) => {
      // thickness
      const a = isFree.get(ly.dIdx);
      if (a !== undefined) {
        const h = 1e-4 * Math.max(1, Math.abs(d[l])), dd = Float64Array.from(d); dd[l] += h;
        const s = this.resid(this.simulate(dd)), c = cols[a];
        for (let i = 0; i < m; i++) c[i] = fin((s[i] - r[i]) / h);
      }
      const mine: number[] = [];
      for (let j = 0; j < ly.model.nParams; j++) if (isFree.has(ly.pOff + j)) mine.push(j);
      if (!mine.length) return;
      // ∂r/∂Re ε and ∂r/∂Im ε of this layer, every wavelength at once
      const keepR = this.eR[l], keepI = this.eI[l], hw = new Float64Array(nw);
      for (let k = 0; k < nw; k++) hw[k] = 1e-6 * Math.max(1, Math.hypot(keepR[k], keepI[k]));
      const moved = Float64Array.from(keepR, (v, k) => v + hw[k]);
      this.eR[l] = moved; const gR = this.resid(this.simulate(d)); this.eR[l] = keepR;
      const movedI = Float64Array.from(keepI, (v, k) => v + hw[k]);
      this.eI[l] = movedI; const gI = this.resid(this.simulate(d)); this.eI[l] = keepI;
      for (let i = 0; i < m; i++) { const k = this.wPos[this.P.obsW[this.obsList[(i / 3) | 0]]]; gR[i] = (gR[i] - r[i]) / hw[k]; gI[i] = (gI[i] - r[i]) / hw[k]; }
      const xs = sub(x, ly.pOff, ly.model.nParams);
      for (const j of mine) {
        ly.model.deriv(this.Ew, xs, j, this.dRe, this.dIm);
        const c = cols[isFree.get(ly.pOff + j)!];
        for (let i = 0; i < m; i++) { const k = this.wPos[this.P.obsW[this.obsList[(i / 3) | 0]]]; c[i] = fin(gR[i] * this.dRe[k] + gI[i] * this.dIm[k]); }
      }
    });
    return cols;
  };

  /** MSE (CompleteEASE definition) for a sum of squares and a number of fitted parameters. */
  mse(S: number, nFree: number): number { return 1000 * Math.sqrt(S / Math.max(1, this.m - nFree)); }

  /** n, k of layer l at every wavelength of the problem grid (evaluated from its model). */
  nkOf(x: ArrayLike<number>, l: number): { n: number[]; k: number[] } {
    const ly = this.layers[l], nw = this.P.wl.length, re = new Float64Array(nw), im = new Float64Array(nw);
    ly.model.eval(this.P.E, sub(x, ly.pOff, ly.model.nParams), re, im);
    const n: number[] = [], k: number[] = [];
    for (let w = 0; w < nw; w++) { const m = Math.hypot(re[w], im[w]); let nn = Math.sqrt(Math.max(0, (m + re[w]) / 2)), kk = Math.sqrt(Math.max(0, (m - re[w]) / 2)); if (im[w] < 0) kk = -kk; if (kk < 0) { nn = -nn; kk = -kk; } n.push(nn); k.push(kk); }
    return { n, k };
  }

  /** Measured and model Ψ/Δ for every observation of the problem (not only the used ones). */
  points(x: ArrayLike<number>): { wavelengthNm: number; aoiDeg: number; psiExp: number; deltaExp: number; psiCalc: number; deltaCalc: number }[] {
    const P = this.P, L = this.L, nw = P.wl.length;
    const eR = Array.from({ length: L }, () => new Float64Array(nw)), eI = Array.from({ length: L }, () => new Float64Array(nw));
    this.layers.forEach((ly, l) => ly.model.eval(P.E, sub(x, ly.pOff, ly.model.nParams), eR[l], eI[l]));
    if (P.oxD > 0) for (let w = 0; w < nw; w++) { eR[L - 1][w] = P.oxR[w]; eI[L - 1][w] = P.oxI[w]; }
    const d = this.thick(x), er = new Float64Array(L), ei = new Float64Array(L), qR = new Float64Array(L), qI = new Float64Array(L), out = new Float64Array(3);
    return P.source.map((p, o) => {
      const w = P.obsW[o];
      for (let l = 0; l < L; l++) { er[l] = eR[l][w]; ei[l] = eI[l][w]; }
      ncsStack(L, er, ei, d, P.wl[w], P.sin2(o), P.subR[w], P.subI[w], qR, qI, out, 0);
      const mm = psiDeltaFromNcs(out[0], out[1], out[2]);
      let dc = mm.delta;
      while (dc - p.deltaDeg > 180) dc -= 360;
      while (p.deltaDeg - dc > 180) dc += 360;
      return { wavelengthNm: p.wavelengthNm, aoiDeg: p.aoiDeg, psiExp: p.psiDeg, deltaExp: p.deltaDeg, psiCalc: mm.psi, deltaCalc: dc };
    });
  }

  /** Sum of squares over all observations of the problem (used for the reported MSE when the fit used a subset). */
  fullS(x: ArrayLike<number>): number {
    const all = new Layered(this.P, this.layers);
    const r = all.f(Float64Array.from(x as ArrayLike<number>));
    let s = 0; for (let i = 0; i < r.length; i++) s += r[i] * r[i];
    return s;
  }
}

const fin = (v: number) => (Number.isFinite(v) ? v : 0);
function sub(x: ArrayLike<number>, off: number, n: number): Float64Array {
  return x instanceof Float64Array ? x.subarray(off, off + n) : Float64Array.from({ length: n }, (_, i) => x[off + i]);
}
