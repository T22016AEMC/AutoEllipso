/**
 * Quadratic least squares without cross terms, used to estimate the post-fit thickness from the instrument's "before" columns.
 *
 *   each input column is centred and scaled first:  z_j = (x_j − mean_j) / sd_j          (sample sd)
 *   design row:                                     [1, z_1 … z_m, z_1² … z_m²]            (squares of the CENTRED values)
 *   columns with no spread (sd = 0) are dropped together with their square.
 * Reports the leverage h(x) = φᵀ(ΦᵀΦ)⁻¹φ, the residual variance and a two-sided t quantile for prediction intervals.
 */

/** Gauss–Jordan inverse with partial pivoting; null when singular. */
export function invertMatrix(a: number[][]): number[][] | null {
  const n = a.length;
  const m = a.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  let mx = 0, mn = Infinity;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    const piv = Math.abs(m[p][c]);
    if (!(piv > 0) || !Number.isFinite(piv)) return null;
    mx = Math.max(mx, piv); mn = Math.min(mn, piv);
    [m[c], m[p]] = [m[p], m[c]];
    const d = m[c][c];
    for (let j = 0; j < 2 * n; j++) m[c][j] /= d;
    for (let r = 0; r < n; r++) if (r !== c) { const f = m[r][c]; if (f !== 0) for (let j = 0; j < 2 * n; j++) m[r][j] -= f * m[c][j]; }
  }
  if (mn / mx < 1e-15) return null;
  return m.map(row => row.slice(n));
}

// ── Student t quantile (regularised incomplete beta, bisection) ──
function lgamma(x: number): number {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x, tmp = x + 5.5; tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015;
  for (const cj of c) ser += cj / ++y;
  return -tmp + Math.log(2.5066282746310005 * ser / x);
}
function betacf(a: number, b: number, x: number): number {
  const FPMIN = 1e-300; let qab = a + b, qap = a + 1, qam = a - 1, c = 1, d = 1 - qab * x / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN; d = 1 / d; let h = d;
  for (let m = 1; m <= 300; m++) {
    const m2 = 2 * m; let aa = m * (b - m) * x / ((qam + m2) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN; c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN; d = 1 / d; h *= d * c;
    aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN; c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN; d = 1 / d;
    const del = d * c; h *= del; if (Math.abs(del - 1) < 3e-16) break;
  }
  return h;
}
function betai(a: number, b: number, x: number): number {
  if (x <= 0) return 0; if (x >= 1) return 1;
  const bt = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? bt * betacf(a, b, x) / a : 1 - bt * betacf(b, a, 1 - x) / b;
}
/** P(T ≤ t) for Student t with `dof` degrees of freedom. */
export function tCdf(t: number, dof: number): number {
  const x = dof / (dof + t * t), tail = 0.5 * betai(dof / 2, 0.5, x);
  return t >= 0 ? 1 - tail : tail;
}
/** t such that P(T ≤ t) = p (p in (0.5, 1)). */
export function tQuantile(p: number, dof: number): number {
  if (!(dof > 0)) return NaN;
  let lo = 0, hi = 1;
  while (tCdf(hi, dof) < p && hi < 1e6) hi *= 2;
  for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; if (tCdf(mid, dof) < p) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}

export interface Regression {
  n: number; inputs: number; dof: number; s2: number;
  mean: number[]; sd: number[]; active: boolean[];
  coef: number[]; inv: number[][];
  min: number[]; max: number[];
  maxLeverage: number;
}

function designRow(r: Pick<Regression, 'mean' | 'sd' | 'active'>, x: readonly number[]): number[] {
  const z = x.map((v, j) => (r.active[j] ? (v - r.mean[j]) / r.sd[j] : 0));
  const row = [1];
  z.forEach((v, j) => { if (r.active[j]) row.push(v); });
  z.forEach((v, j) => { if (r.active[j]) row.push(v * v); });
  return row;
}

export function fitRegression(X: readonly (readonly number[])[], y: readonly number[]): Regression | null {
  const n = X.length, m = X[0]?.length ?? 0;
  if (n === 0 || n !== y.length) return null;
  const mean = Array.from({ length: m }, (_, j) => X.reduce((s, r) => s + r[j], 0) / n);
  const sd = Array.from({ length: m }, (_, j) => Math.sqrt(X.reduce((s, r) => s + (r[j] - mean[j]) ** 2, 0) / Math.max(1, n - 1)));
  const active = sd.map((s, j) => s > 1e-12 * Math.max(1, Math.abs(mean[j])));
  const base = { mean, sd, active };
  const rows = X.map(r => designRow(base, r)), p = rows[0].length;
  if (n <= p) return null;
  const xtx = Array.from({ length: p }, (_, a) => Array.from({ length: p }, (_, b) => rows.reduce((s, r) => s + r[a] * r[b], 0)));
  const inv = invertMatrix(xtx);
  if (!inv) return null;
  const xty = Array.from({ length: p }, (_, a) => rows.reduce((s, r, i) => s + r[a] * y[i], 0));
  const coef = inv.map(row => row.reduce((s, v, b) => s + v * xty[b], 0));
  let rss = 0, maxLeverage = 0;
  rows.forEach((r, i) => {
    const e = y[i] - r.reduce((s, v, a) => s + v * coef[a], 0);
    rss += e * e;
    const h = r.reduce((s, v, a) => s + v * inv[a].reduce((t, w, b) => t + w * r[b], 0), 0);
    if (h > maxLeverage) maxLeverage = h;
  });
  return {
    n, inputs: m, dof: n - p, s2: rss / (n - p), ...base, coef, inv,
    min: Array.from({ length: m }, (_, j) => Math.min(...X.map(r => r[j]))), max: Array.from({ length: m }, (_, j) => Math.max(...X.map(r => r[j]))),
    maxLeverage,
  };
}

export interface RegressionPrediction { y: number; leverage: number; outOfRange: number[]; leverageTooHigh: boolean; interval95: number }

export function predictRegression(r: Regression, x: readonly number[]): RegressionPrediction {
  const row = designRow(r, x);
  const y = row.reduce((s, v, a) => s + v * r.coef[a], 0);
  const leverage = row.reduce((s, v, a) => s + v * r.inv[a].reduce((t, w, b) => t + w * row[b], 0), 0);
  const outOfRange: number[] = [];
  x.forEach((v, j) => {
    const tol = 1e-12 * Math.max(1, Math.abs(v));
    if (v < r.min[j] - tol || v > r.max[j] + tol) outOfRange.push(j);
  });
  const interval95 = tQuantile(0.975, r.dof) * Math.sqrt(r.s2 * (1 + leverage));
  return { y, leverage, outOfRange, leverageTooHigh: leverage > r.maxLeverage * (1 + 1e-9) + 1e-12, interval95 };
}
