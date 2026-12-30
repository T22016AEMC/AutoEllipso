/**
 * Measured data prepared for the auto-fit: a union wavelength grid, one entry per (wavelength, angle) observation, and the
 * fixed optical constants (substrate, optional oxide) on that grid.
 */
import { getSiliconOpticalConstants } from '../optics/materials';
import { DEFAULT_OXIDE_MATERIAL, getOxideMaterial } from '../optics/oxideMaterials';
import { ncsFromPsiDelta, ncsPoint, prepareFixedIndex } from './kernel';
import type { AutofitOptions, PsiDeltaPoint, SubstrateSpec } from './types';

export const HC = 1239.841984;

function interp(x: number, xs: readonly number[], ys: readonly number[]): number {
  if (x <= xs[0]) return ys[0];
  if (x >= xs[xs.length - 1]) return ys[ys.length - 1];
  let lo = 0, hi = xs.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (xs[m] <= x) lo = m; else hi = m; }
  const t = (x - xs[lo]) / (xs[hi] - xs[lo]);
  return ys[lo] + t * (ys[hi] - ys[lo]);
}

export function substrateNk(spec: SubstrateSpec, wl: number): { n: number; k: number } {
  if (spec.kind === 'si') { const v = getSiliconOpticalConstants(wl); return { n: v.n, k: v.k }; }
  const idx = spec.wavelengthNm.map((_, i) => i).sort((a, b) => spec.wavelengthNm[a] - spec.wavelengthNm[b]);
  const xs = idx.map(i => spec.wavelengthNm[i]);
  if (wl < xs[0] - 1e-9 || wl > xs[xs.length - 1] + 1e-9) throw new Error(`基板 n/k 檔「${spec.name}」不含 ${wl.toFixed(1)} nm（範圍 ${xs[0]}–${xs[xs.length - 1]} nm）。`);
  return { n: interp(wl, xs, idx.map(i => spec.n[i])), k: interp(wl, xs, idx.map(i => spec.k[i])) };
}

export class Problem {
  readonly wl: Float64Array;        // union grid, ascending
  readonly E: Float64Array;         // photon energy of wl
  readonly obsW: Int32Array;        // observation → wavelength index
  readonly obsS2Base: Float64Array; // AOI of each observation (deg)
  readonly obs: Float64Array;       // measured N, C, S (3 per observation)
  readonly subR: Float64Array; readonly subI: Float64Array;
  readonly oxR: Float64Array; readonly oxI: Float64Array; readonly oxD: number;
  readonly aois: number[];
  readonly nObs: number;
  readonly source: PsiDeltaPoint[];
  private s2: Float64Array;
  private shift = 0;
  private readonly baseShift: number;

  constructor(points: readonly PsiDeltaPoint[], opt: Pick<AutofitOptions, 'fitMinNm' | 'fitMaxNm' | 'aois' | 'oxideNm' | 'substrate' | 'baseShiftDeg'>) {
    this.baseShift = opt.baseShiftDeg ?? 0;
    const lo = opt.fitMinNm ?? -Infinity, hi = opt.fitMaxNm ?? Infinity;
    const want = opt.aois && opt.aois.length ? opt.aois : null;
    const sel = points.filter(p => p.wavelengthNm >= lo && p.wavelengthNm <= hi && (!want || want.some(a => Math.abs(a - p.aoiDeg) < 1e-6))
      && [p.wavelengthNm, p.aoiDeg, p.psiDeg, p.deltaDeg].every(Number.isFinite));
    if (sel.length < 10) throw new Error('可用的量測點太少（少於 10 點），請檢查擬合波長與角度設定。');
    // one entry per wavelength/angle (duplicates averaged would hide problems: keep first)
    const seen = new Set<string>();
    const uniq = sel.filter(p => { const key = `${p.wavelengthNm}|${p.aoiDeg}`; if (seen.has(key)) return false; seen.add(key); return true; });
    uniq.sort((a, b) => a.aoiDeg - b.aoiDeg || a.wavelengthNm - b.wavelengthNm);
    this.source = uniq;
    const wls = [...new Set(uniq.map(p => p.wavelengthNm))].sort((a, b) => a - b);
    this.wl = Float64Array.from(wls);
    this.E = Float64Array.from(wls, w => HC / w);
    const index = new Map(wls.map((w, i) => [w, i]));
    this.nObs = uniq.length;
    this.obsW = Int32Array.from(uniq, p => index.get(p.wavelengthNm)!);
    this.obsS2Base = Float64Array.from(uniq, p => p.aoiDeg);
    this.obs = new Float64Array(3 * this.nObs);
    uniq.forEach((p, i) => ncsFromPsiDelta(p.psiDeg, p.deltaDeg, this.obs, 3 * i));
    this.aois = [...new Set(uniq.map(p => p.aoiDeg))].sort((a, b) => a - b);
    const nw = wls.length;
    this.subR = new Float64Array(nw); this.subI = new Float64Array(nw);
    this.oxR = new Float64Array(nw); this.oxI = new Float64Array(nw);
    this.oxD = opt.oxideNm > 0 ? opt.oxideNm : 0;
    const ox = this.oxD > 0 ? getOxideMaterial(DEFAULT_OXIDE_MATERIAL) : null;
    for (let i = 0; i < nw; i++) {
      const s = substrateNk(opt.substrate, wls[i]);
      this.subR[i] = s.n * s.n - s.k * s.k; this.subI[i] = 2 * s.n * s.k;
      if (ox) { const v = ox.calculate(wls[i]); this.oxR[i] = v.n * v.n - v.k * v.k; this.oxI[i] = 2 * v.n * v.k; }
    }
    this.s2 = new Float64Array(this.nObs);
    this.setShift(0);
  }

  get aoiShift(): number { return this.shift; }
  /** sin²(AOI + fixed offset + shift) of observation o. */
  sin2(o: number): number { return this.s2[o]; }
  setShift(deg: number): void {
    this.shift = deg;
    for (let i = 0; i < this.nObs; i++) { const s = Math.sin((this.obsS2Base[i] + this.baseShift + deg) * Math.PI / 180); this.s2[i] = s * s; }
  }

  /** Model N, C, S of observation o for film index n + ik and thickness d. */
  point(o: number, n: number, k: number, d: number, out: Float64Array, at: number): void {
    const w = this.obsW[o];
    ncsPoint(n * n - k * k, 2 * n * k, d, this.wl[w], this.s2[o], this.subR[w], this.subI[w], this.oxR[w], this.oxI[w], this.oxD, out, at);
  }

  /** Interface terms of observation o for a fixed film index (see kernel.prepareFixedIndex). */
  prepare(o: number, n: number, k: number, coef: Float64Array, at: number): void {
    const w = this.obsW[o];
    prepareFixedIndex(n * n - k * k, 2 * n * k, this.wl[w], this.s2[o], this.subR[w], this.subI[w], this.oxR[w], this.oxI[w], this.oxD, coef, at);
  }

  /** Observations whose wavelength satisfies the predicate. */
  obsWhere(pred: (wlIndex: number) => boolean): Int32Array {
    const r: number[] = [];
    for (let o = 0; o < this.nObs; o++) if (pred(this.obsW[o])) r.push(o);
    return Int32Array.from(r);
  }
}
