/**
 * Plausibility checks of a fitted n, k (not part of the fit itself).
 *
 * Kramers–Kronig: ε1 is computed from ε2 inside the measured range by the principal-value integral; absorption outside the
 * range is represented by a constant, a 1/E² term (below the range) and one pole above the range (its position chosen
 * from a fixed list). What remains between the fitted ε1 and the KK ε1, converted to n, is the KK deviation.
 * Jumps: the largest change of n between neighbouring points of a 0.01 eV grid that is not accompanied by k.
 */
import { lstsq } from './linalg';

/** checked = false: the fitted range is too narrow for the check (fewer than MIN_INNER grid points away from the edges). */
export interface KkCheck { maxDevN: number; rmsDevN: number; checked: boolean }
const EDGE_LO_EV = 0.1, EDGE_HI_EV = 0.3, MIN_INNER = 10;

/** n, k given on an energy grid (any order). */
export function kkDeviation(E: ArrayLike<number>, n: ArrayLike<number>, k: ArrayLike<number>): KkCheck {
  const idx = Array.from({ length: E.length }, (_, i) => i).sort((a, b) => E[a] - E[b]);
  const e = idx.map(i => E[i]), nn = idx.map(i => n[i]), kk = idx.map(i => k[i]);
  const lo = e[0], hi = e[e.length - 1];
  // resample on a uniform grid (linear interpolation of n and k)
  const step = 0.01, M = Math.max(20, Math.ceil((hi - lo) / step)), h = (hi - lo) / M;
  const G = Array.from({ length: M + 1 }, (_, i) => lo + i * h);
  let j = 0;
  const N = G.map(x => { while (j < e.length - 2 && e[j + 1] < x) j++; const t = (x - e[j]) / (e[j + 1] - e[j]); return [nn[j] + t * (nn[j + 1] - nn[j]), kk[j] + t * (kk[j + 1] - kk[j])]; });
  const e1 = N.map(([a, b]) => a * a - b * b), e2 = N.map(([a, b]) => 2 * a * b);
  // principal value: (2/π)[∫ (x ε2(x) − E ε2(E))/(x² − E²) dx + E ε2(E) · P∫ dx/(x² − E²)]
  const kk1 = G.map((E0, i) => {
    let s = 0;
    for (let q = 0; q <= M; q++) {
      const w = q === 0 || q === M ? h / 2 : h;
      if (q === i) {
        // limit of (xε2(x) − Eε2(E))/(x² − E²) at x = E: (ε2 + E ε2')/(2E)
        const qa = Math.max(0, i - 1), qb = Math.min(M, i + 1), d2 = (e2[qb] - e2[qa]) / (G[qb] - G[qa]);
        s += w * (e2[i] + E0 * d2) / (2 * E0);
      } else s += w * (G[q] * e2[q] - E0 * e2[i]) / (G[q] * G[q] - E0 * E0);
    }
    const pv = Math.log(Math.abs((hi - E0) * (lo + E0) / ((hi + E0) * (lo - E0 || -1e-12)))) / (2 * E0);
    return (2 / Math.PI) * (s + E0 * e2[i] * (Number.isFinite(pv) ? pv : 0));
  });
  // the truncated integral has a logarithmic edge artefact: compare only inside the range
  const inner = G.map((x, i) => i).filter(i => G[i] >= lo + EDGE_LO_EV && G[i] <= hi - EDGE_HI_EV);
  if (inner.length < MIN_INNER) return { maxDevN: 0, rmsDevN: 0, checked: false };
  const diff = inner.map(i => e1[i] - kk1[i]), X = inner.map(i => G[i]);
  let best: KkCheck | null = null;
  for (const dh of [0.3, 0.6, 1, 2, 4, 8]) {
    const Eh = hi + dh;
    const A = X.map(x => [1, 1 / (x * x), 1 / (Eh * Eh - x * x)]);
    const c = lstsq(A, diff);
    if (!c) continue;
    const dev = X.map((x, q) => (diff[q] - (c[0] + c[1] / (x * x) + c[2] / (Eh * Eh - x * x))) / (2 * Math.max(0.5, N[inner[q]][0])));
    const maxDevN = Math.max(...dev.map(Math.abs)), rmsDevN = Math.sqrt(dev.reduce((a, b) => a + b * b, 0) / dev.length);
    if (!best || rmsDevN < best.rmsDevN) best = { maxDevN, rmsDevN, checked: true };
  }
  return best ?? { maxDevN: Infinity, rmsDevN: Infinity, checked: true };
}

/** Largest |Δn| between neighbouring data wavelengths, per 0.01 eV. */
export function maxJump(E: ArrayLike<number>, n: ArrayLike<number>): number {
  const idx = Array.from({ length: E.length }, (_, i) => i).sort((a, b) => E[a] - E[b]);
  let m = 0;
  for (let q = 1; q < idx.length; q++) {
    const dE = E[idx[q]] - E[idx[q - 1]];
    if (dE <= 0) continue;
    m = Math.max(m, Math.abs(n[idx[q]] - n[idx[q - 1]]) * 0.01 / Math.max(dE, 0.002));
  }
  return m;
}
