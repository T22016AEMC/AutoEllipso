/** k peaks of a fitted spline: local maxima on a 0.05 nm grid with enough height and prominence. */
import { HC } from './problem';
import { splineAt } from './spline';
import type { Peak } from './types';

export const PEAK_MIN_K = 0.005;
export const PEAK_MIN_PROMINENCE = 0.003;

export function findPeaks(r: { grid: { e0: number; h: number }; k: ArrayLike<number> }, wMin: number, wMax: number): Peak[] {
  const step = 0.05, w: number[] = [], k: number[] = [];
  for (let x = wMin; x <= wMax + 1e-9; x += step) { const v = splineAt(r.grid, r.k, HC / x); if (Number.isFinite(v)) { w.push(x); k.push(v); } }
  return peaksOf(w, k);
}

/** Same as findPeaks for k given as a function of wavelength (nm). */
export function findPeaksFn(kAt: (wlNm: number) => number, wMin: number, wMax: number): Peak[] {
  const step = 0.05, w: number[] = [], k: number[] = [];
  for (let x = wMin; x <= wMax + 1e-9; x += step) { const v = kAt(x); if (Number.isFinite(v)) { w.push(x); k.push(v); } }
  return peaksOf(w, k);
}

export function peaksOf(w: number[], k: number[]): Peak[] {
  const out: Peak[] = [];
  for (let i = 1; i < k.length - 1; i++) {
    if (!(k[i] > k[i - 1] && k[i] >= k[i + 1]) || k[i] < PEAK_MIN_K) continue;
    let left = k[i], right = k[i];
    for (let j = i - 1; j >= 0 && k[j] <= k[i]; j--) left = Math.min(left, k[j]);
    for (let j = i + 1; j < k.length && k[j] <= k[i]; j++) right = Math.min(right, k[j]);
    const prom = k[i] - Math.max(left, right);
    if (prom >= Math.max(PEAK_MIN_PROMINENCE, 0.1 * k[i])) out.push({ wavelengthNm: w[i], k: k[i] });
  }
  return out;
}
