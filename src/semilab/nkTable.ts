import { NkTable } from './types';

/** Linear interpolation in wavelength. Extrapolation is refused: a table that does not cover the data range is an error. */
export function nkTableAt(table: NkTable, wavelengthNm: number): { n: number; k: number } {
  const w = table.wavelengthNm, len = w.length;
  if (len === 0) throw new Error(`nk 表「${table.name}」是空的`);
  const tol = 1e-6;
  if (wavelengthNm < w[0] - tol || wavelengthNm > w[len - 1] + tol) {
    throw new RangeError(`nk 表「${table.name}」只涵蓋 ${w[0].toFixed(2)}–${w[len - 1].toFixed(2)} nm，不含 ${wavelengthNm} nm（不外插）。`);
  }
  let lo = 0, hi = len - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >>> 1; if (w[mid] <= wavelengthNm) lo = mid; else hi = mid; }
  if (hi === lo) return { n: table.n[lo], k: table.k[lo] };
  const t = Math.min(1, Math.max(0, (wavelengthNm - w[lo]) / (w[hi] - w[lo])));
  return { n: table.n[lo] + t * (table.n[hi] - table.n[lo]), k: table.k[lo] + t * (table.k[hi] - table.k[lo]) };
}
