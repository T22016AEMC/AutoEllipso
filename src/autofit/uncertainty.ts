/**
 * Uncertainty (±, 90 % confidence interval) of a finished fit. It is computed AFTER the fit, from the Jacobian of the residuals at the
 * final solution; nothing here changes a fit or its numbers, and a failure here returns null (the fit result stays as it is).
 * The auto page and the manual page share this file.
 *
 *  - Residuals: N, C, S of every (wavelength, angle) point used in the fit (Layered.f, not multiplied by 1000).
 *  - σ² = S / (2n − p): n = number of (wavelength, angle) points, p = number of free parameters used here, S = sum of squared
 *    residuals. The denominator is 2n and not 3n because every point's N, C, S satisfy N² + C² + S² = 1, so only two of the three
 *    are independent (noise lives in the tangent plane of the unit sphere). The MSE definition used elsewhere (1000·√(S/(3n − p))) is
 *    unchanged.
 *  - Covariance = σ² (JᵀJ)⁻¹ ; ± = t(two-sided 90 %, 2n − p) × standard error.
 *  - Columns of J are scaled to unit length before the SVD (one-sided Jacobi). A direction whose singular value is below
 *    SV_TOL × the largest is not identifiable; a parameter that takes part in such a direction is reported as 「無法判定」 (a truncated
 *    pseudo-inverse would give it a small, wrong ±). Parameters that sit on a bound are left out of the calculation (they are
 *    treated as fixed) and reported as 「停在邊界」; fixed parameters have no ±.
 *  - The total thickness uses the covariance (variances plus twice the covariances), not a sum of the ± of the layers.
 */
import type { Layered } from './layered';
import { sumSq } from './lsq';
import { fixed } from './numfmt';

/** What the calculation needs from a model: Layered, or a wrapper with more parameters (e.g. the angle offset). */
export type UncModel = Pick<Layered, 'm' | 'f' | 'jac' | 'mse'>;

export const CONFIDENCE = 0.9;
export const SV_TOL = 1e-5;
/** A parameter whose squared weight on the non-identifiable directions is above this is 「無法判定」. */
export const NULL_WEIGHT = 1e-6;
export const CORR_LIMIT = 0.95;
export const POOR_MSE = 10;

export type UncStatus = 'ok' | 'bound' | 'undetermined' | 'fixed' | 'reference';
/** `mix`: the thickness of a mixed layer (roughness.ts): 'rough' = the surface roughness layer (not part of the total thickness), 'iface' = the interface layer below `layer` (part of it). */
export type UncMix = 'rough' | 'iface';
export interface UncParam { label: string; layer: number; role: 'thickness' | 'param'; id?: string; mix?: UncMix }
export interface UncEntry { label: string; layer: number; role: 'thickness' | 'param'; id?: string; mix?: UncMix; value: number; status: UncStatus; pm?: number }
export interface Uncertainty {
  version: 1;
  level: number;
  /** Set when no ± is given for this fit (e.g. B-Spline); everything else is then empty. */
  unavailable?: string;
  nPoints: number; nFree: number; dof: number;
  /** One entry per parameter of the fit, in the order of the parameter vector. */
  entries: UncEntry[];
  /** Total thickness of several layers (null: one layer, or nothing to give). */
  total: { value: number; status: UncStatus; pm?: number; /** the total includes the thickness of interface layers */ withInterface?: boolean } | null;
  correlations: { a: string; b: string; r: number }[];
  poorFit: boolean;
  /** What the calculation used (e.g. only the transparent band). */
  scope?: string;
  /** One more sentence after the meaning of ± (e.g. B-Spline: k of the transparent band is taken as 0). */
  extraNote?: string;
  mse?: number;
  seconds: number;
}

export interface UncInput {
  L: UncModel;
  x: ArrayLike<number>;
  lb: number[]; ub: number[];
  /** One per entry of x (same order). */
  params: UncParam[];
  /** Thickness ± is not shown (the result is already marked 僅供參考 / not unique). */
  thicknessReference?: boolean;
  scope?: string;
  /** The MSE the page shows (for the 擬合不佳 note); default: from this fit. */
  mse?: number;
  poorMse?: number;
}

// ───────────────────────── Student t ─────────────────────────
function lgamma(z: number): number {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = z, x = z; const tmp = x + 5.5 - (x + 0.5) * Math.log(x + 5.5);
  let ser = 1.000000000190015;
  for (let j = 0; j < 6; j++) ser += c[j] / ++y;
  return -tmp + Math.log(2.5066282746310005 * ser / x);
}
function betacf(a: number, b: number, x: number): number {
  const FPMIN = 1e-300, qab = a + b, qap = a + 1, qam = a - 1;
  let c = 1, d = 1 - qab * x / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d; let h = d;
  for (let m = 1; m <= 300; m++) {
    const m2 = 2 * m;
    let aa = m * (b - m) * x / ((qam + m2) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN; c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN; d = 1 / d; h *= d * c;
    aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN; c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN; d = 1 / d;
    const del = d * c; h *= del;
    if (Math.abs(del - 1) < 3e-16) break;
  }
  return h;
}
/** Regularised incomplete beta I_x(a, b). */
function ibeta(a: number, b: number, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? bt * betacf(a, b, x) / a : 1 - bt * betacf(b, a, 1 - x) / b;
}
/** P(T ≤ t) for Student's t with ν degrees of freedom. */
export function tCdf(t: number, nu: number): number {
  const x = nu / (nu + t * t), tail = 0.5 * ibeta(nu / 2, 0.5, x);
  return t >= 0 ? 1 - tail : tail;
}
/** t with P(T ≤ t) = p (p in (0.5, 1)). */
export function tQuantile(p: number, nu: number): number {
  let lo = 0, hi = 1;
  while (tCdf(hi, nu) < p && hi < 1e7) hi *= 2;
  for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; if (tCdf(mid, nu) < p) lo = mid; else hi = mid; if (hi - lo < 1e-13 * Math.max(1, hi)) break; }
  return (lo + hi) / 2;
}
/** Two-sided critical value of the confidence level (0.9 → 1.645 for many degrees of freedom). */
export const tCritical = (nu: number, level = CONFIDENCE) => tQuantile(1 - (1 - level) / 2, nu);

// ───────────────────────── one-sided Jacobi SVD ─────────────────────────
/** SVD of the matrix whose columns are `cols` (m × q): singular values s[k] and right singular vectors V[k] (length q). */
export function jacobiSvd(colsIn: Float64Array[]): { s: Float64Array; V: Float64Array[] } {
  const q = colsIn.length, cols = colsIn.map(c => Float64Array.from(c));
  const V = Array.from({ length: q }, (_, i) => { const v = new Float64Array(q); v[i] = 1; return v; });
  const m = q ? cols[0].length : 0;
  for (let sweep = 0; sweep < 60; sweep++) {
    let rotated = false;
    for (let i = 0; i < q - 1; i++) {
      for (let j = i + 1; j < q; j++) {
        const ci = cols[i], cj = cols[j];
        let a = 0, b = 0, g = 0;
        for (let r = 0; r < m; r++) { a += ci[r] * ci[r]; b += cj[r] * cj[r]; g += ci[r] * cj[r]; }
        if (g === 0 || Math.abs(g) <= 1e-15 * Math.sqrt(a * b)) continue;
        rotated = true;
        const zeta = (b - a) / (2 * g), t = Math.sign(zeta || 1) / (Math.abs(zeta) + Math.sqrt(1 + zeta * zeta)), c = 1 / Math.sqrt(1 + t * t), s = c * t;
        for (let r = 0; r < m; r++) { const u = ci[r], w = cj[r]; ci[r] = c * u - s * w; cj[r] = s * u + c * w; }
        const vi = V[i], vj = V[j];
        for (let r = 0; r < q; r++) { const u = vi[r], w = vj[r]; vi[r] = c * u - s * w; vj[r] = s * u + c * w; }
      }
    }
    if (!rotated) break;
  }
  const s = Float64Array.from(cols, c => { let a = 0; for (let r = 0; r < c.length; r++) a += c[r] * c[r]; return Math.sqrt(a); });
  return { s, V };
}

/**
 * Householder QR of the columns (m × q, m ≥ q): the columns of R (q × q, upper triangular). R has the same singular values and right
 * singular vectors as the matrix, and the Jacobi SVD of a q × q matrix is much cheaper than that of an m × q one when m ≫ q.
 */
export function triangularFactor(colsIn: Float64Array[]): Float64Array[] {
  const q = colsIn.length, m = q ? colsIn[0].length : 0, a = colsIn.map(c => Float64Array.from(c));
  for (let k = 0; k < q && k < m; k++) {
    const ck = a[k];
    let nrm = 0; for (let i = k; i < m; i++) nrm += ck[i] * ck[i];
    nrm = Math.sqrt(nrm);
    if (nrm === 0) continue;
    const alpha = ck[k] > 0 ? -nrm : nrm, v = new Float64Array(m - k);
    for (let i = k; i < m; i++) v[i - k] = ck[i];
    v[0] -= alpha;
    let vv = 0; for (let i = 0; i < v.length; i++) vv += v[i] * v[i];
    if (vv > 0) {
      for (let j = k; j < q; j++) {
        const cj = a[j]; let dot = 0;
        for (let i = k; i < m; i++) dot += v[i - k] * cj[i];
        const f = 2 * dot / vv;
        for (let i = k; i < m; i++) cj[i] -= f * v[i - k];
      }
    }
    ck[k] = alpha; for (let i = k + 1; i < m; i++) ck[i] = 0;
  }
  return a.map((c, j) => { const r = new Float64Array(q); for (let i = 0; i <= j && i < m; i++) r[i] = c[i]; return r; });
}
/** More columns than this: the SVD is taken on the triangular factor (same result, much faster). Below it nothing changes. */
export const QR_FROM = 60;

// ───────────────────────── the calculation ─────────────────────────
const onBoundAt = (v: number, lo: number, hi: number) => hi > lo && (Math.abs(v - lo) <= 1e-6 * Math.max(1, Math.abs(lo)) || Math.abs(v - hi) <= 1e-6 * Math.max(1, Math.abs(hi)));

export function unavailable(reason: string): Uncertainty {
  return { version: 1, level: CONFIDENCE, unavailable: reason, nPoints: 0, nFree: 0, dof: 0, entries: [], total: null, correlations: [], poorFit: false, seconds: 0 };
}

/** ± of a finished fit; null when it cannot be calculated (never throws: the fit result must not depend on this). */
export function computeUncertainty(inp: UncInput): Uncertainty | null {
  try { return compute(inp); } catch { return null; }
}

function compute(inp: UncInput): Uncertainty | null {
  const t0 = Date.now();
  const { L, lb, ub } = inp, x = Float64Array.from(inp.x), np = x.length;
  const r = L.f(x), S = sumSq(r);
  if (!Number.isFinite(S)) return null;
  const nPoints = L.m / 3;
  const isFixed = (i: number) => !(ub[i] > lb[i]);
  const bound = (i: number) => !isFixed(i) && onBoundAt(x[i], lb[i], ub[i]);
  const free: number[] = [], active: number[] = [];
  for (let i = 0; i < np; i++) { if (!isFixed(i)) free.push(i); if (!isFixed(i) && !bound(i)) active.push(i); }
  const p = active.length, dof = 2 * nPoints - p;
  const status: UncStatus[] = Array.from({ length: np }, (_, i) => (isFixed(i) ? 'fixed' : bound(i) ? 'bound' : 'ok'));
  const pm = new Array<number | undefined>(np).fill(undefined);
  const corr: { a: number; b: number; r: number }[] = [];
  let totalVar: number | null = null;
  // the total thickness: the layers' thicknesses and the interface layers' (the surface roughness layer is not part of it)
  const thick = inp.params.map((q, i) => (q.role === 'thickness' && q.mix !== 'rough' ? i : -1)).filter(i => i >= 0);
  const mse = inp.mse ?? L.mse(S, free.length);
  if (p > 0) {
    if (!(dof > 0)) return null;
    const J = L.jac(x, r, Int32Array.from(active));
    // scale the columns; a column with no effect on the residuals cannot be determined
    const norm = J.map(c => { let a = 0; for (let i = 0; i < c.length; i++) a += c[i] * c[i]; return Math.sqrt(a); });
    const use: number[] = [];   // positions in `active` that enter the SVD
    active.forEach((idx, a) => { if (norm[a] > 0 && Number.isFinite(norm[a])) use.push(a); else status[idx] = 'undetermined'; });
    if (use.length) {
      const scaled = use.map(a => { const c = new Float64Array(J[a].length); for (let i = 0; i < c.length; i++) c[i] = J[a][i] / norm[a]; return c; });
      const { s, V } = jacobiSvd(scaled.length > QR_FROM && scaled[0].length > 2 * scaled.length ? triangularFactor(scaled) : scaled);
      let smax = 0; for (const v of s) smax = Math.max(smax, v);
      const big = [...s.keys()].filter(k => s[k] > SV_TOL * smax), small = [...s.keys()].filter(k => !(s[k] > SV_TOL * smax));
      const sigma2 = S / dof, tcrit = tCritical(dof);
      // (scaled) covariance of the parameters that are identifiable: Σ_k V_k V_kᵀ / s_k²
      const q = use.length;
      const cov = (i: number, j: number) => { let a = 0; for (const k of big) a += V[k][i] * V[k][j] / (s[k] * s[k]); return a; };
      const ok = new Array<boolean>(q).fill(false);
      for (let i = 0; i < q; i++) {
        let w = 0; for (const k of small) w += V[k][i] * V[k][i];
        const idx = active[use[i]];
        if (w > NULL_WEIGHT || !big.length) { status[idx] = 'undetermined'; continue; }
        const v = cov(i, i) * sigma2 / (norm[use[i]] * norm[use[i]]);
        if (!(v >= 0) || !Number.isFinite(v)) { status[idx] = 'undetermined'; continue; }
        pm[idx] = tcrit * Math.sqrt(v); ok[i] = true;
      }
      for (let i = 0; i < q; i++) for (let j = i + 1; j < q; j++) {
        if (!ok[i] || !ok[j]) continue;
        const rr = cov(i, j) / Math.sqrt(cov(i, i) * cov(j, j));
        if (Number.isFinite(rr) && Math.abs(rr) > CORR_LIMIT) corr.push({ a: active[use[i]], b: active[use[j]], r: rr });
      }
      // total thickness: variances plus twice the covariances of the thicknesses that are fitted
      const tAct = thick.filter(idx => status[idx] === 'ok');
      if (tAct.length) {
        let v = 0;
        for (const i1 of tAct) for (const i2 of tAct) { const a = use.indexOf(active.indexOf(i1)), b = use.indexOf(active.indexOf(i2)); v += cov(a, b) * sigma2 / (norm[use[a]] * norm[use[b]]); }
        totalVar = v >= 0 && Number.isFinite(v) ? v * tcrit * tcrit : null;
      }
    }
  }
  const poorMax = inp.poorMse ?? POOR_MSE;
  const entries: UncEntry[] = inp.params.map((q, i) => {
    let st = status[i];
    if (q.role === 'thickness' && inp.thicknessReference && st !== 'fixed') st = 'reference';
    return { label: q.label, layer: q.layer, role: q.role, ...(q.id ? { id: q.id } : {}), ...(q.mix ? { mix: q.mix } : {}), value: x[i], status: st, ...(st === 'ok' && pm[i] !== undefined ? { pm: pm[i] } : {}) };
  });
  // total of several layers
  let total: Uncertainty['total'] = null;
  const dsum = thick.reduce((a, i) => a + x[i], 0);
  if (thick.length > 1) {
    // an interface layer on its bound counts as fixed here: the total is worked out from the other thicknesses
    const sts = thick.map(i => (inp.params[i].mix === 'iface' && entries[i].status === 'bound' ? 'fixed' as UncStatus : entries[i].status));
    const live = sts.filter(s => s !== 'fixed');
    if (live.length) {
      const st: UncStatus = live.includes('reference') ? 'reference' : live.includes('undetermined') ? 'undetermined' : live.includes('bound') ? 'bound' : 'ok';
      const wi = thick.some(i => inp.params[i].mix === 'iface') ? { withInterface: true } : {};
      total = st === 'ok' && totalVar !== null ? { value: dsum, status: 'ok', pm: Math.sqrt(totalVar), ...wi } : { value: dsum, status: st === 'ok' ? 'undetermined' : st, ...wi };
    }
  }
  const correlations = corr.sort((u, v) => Math.abs(v.r) - Math.abs(u.r)).map(c => ({ a: inp.params[c.a].label, b: inp.params[c.b].label, r: c.r }));
  return {
    version: 1, level: CONFIDENCE, nPoints, nFree: p, dof, entries, total, correlations, poorFit: mse > poorMax, ...(inp.scope ? { scope: inp.scope } : {}), mse,
    seconds: (Date.now() - t0) / 1000,
  };
}

// ───────────────────────── text ─────────────────────────
export const UNC_NOTE = '90% 信賴區間，只反映數據雜訊與參數相關性，不含模型或已知 n/k 不正確造成的誤差。';
export const POOR_NOTE = '擬合不佳，± 僅供參考';
export const BSPLINE_NOTE = 'B-Spline 不提供 ±';
/** B-Spline: the transparent band's k is taken as 0 (not fitted), so a small fixed offset there is not part of the ±. */
export const BSPLINE_K_NOTE = '透明波段的 k 視為 0。';

/** ± to two significant digits and the number of decimals it implies (at most `maxDec`). */
export function pmDecimals(pm: number, maxDec = 8): number {
  if (!(pm > 0)) return 0;
  const e = Math.floor(Math.log10(pm));
  // two significant digits: the decimals of the second digit (rounding can carry to a new digit, e.g. 0.0996 → 0.10)
  let dec = Math.max(0, 1 - e);
  if (Number(pm.toFixed(dec)) >= Math.pow(10, e + 1)) dec = Math.max(0, dec - 1);
  return Math.min(maxDec, dec);
}
/** 「60.94 ± 0.03」 style text of a value and its ±. Thickness shows at most 3 decimals; ± below 0.001 nm is 「± <0.001」. */
export function formatPm(value: number, pm: number, thickness: boolean): string {
  if (!Number.isFinite(value) || !Number.isFinite(pm)) return '';
  if (thickness) {
    if (pm < 0.001) return `${fixed(value, 3)} ± <0.001`;
    const dec = Math.min(3, pmDecimals(pm));
    return `${fixed(value, dec)} ± ${pm.toFixed(dec)}`;
  }
  if (pm < 1e-6 * Math.max(1, Math.abs(value))) return `${value.toPrecision(6)} ± <${(1e-6 * Math.max(1, Math.abs(value))).toExponential(0)}`;
  const dec = pmDecimals(pm);
  return `${fixed(value, dec)} ± ${pm.toFixed(dec)}`;
}
/** The text that goes after a value instead of a ±, for the entries that have none ('' when nothing is to be said). */
export function statusText(s: UncStatus): string {
  return s === 'bound' ? '停在邊界' : s === 'undetermined' ? '無法判定' : '';
}
/** Value with its ± (or the reason there is none). Fixed and 僅供參考 entries show the plain value. */
export function entryText(e: { value: number; status: UncStatus; pm?: number; role: 'thickness' | 'param' }, plain: (v: number) => string): string {
  if (e.status === 'ok' && e.pm !== undefined) return formatPm(e.value, e.pm, e.role === 'thickness');
  const t = statusText(e.status);
  return t ? `${plain(e.value)}（${t}）` : plain(e.value);
}
export const corrText = (c: { a: string; b: string; r: number }) => `${c.a}與${c.b}相關（${c.r < 0 ? '−' : ''}${Math.abs(c.r).toFixed(2)}），兩者可能互相補償。`;

/** Lookup helpers for the pages. */
export const uncThickness = (u: Uncertainty | undefined | null, layer: number) => u?.entries.find(e => e.role === 'thickness' && !e.mix && e.layer === layer);
/** The entry of the surface roughness layer / of the interface layer below `layer`. */
export const uncRough = (u: Uncertainty | undefined | null) => u?.entries.find(e => e.mix === 'rough');
export const uncIface = (u: Uncertainty | undefined | null, layer: number) => u?.entries.find(e => e.mix === 'iface' && e.layer === layer);
export const uncParam = (u: Uncertainty | undefined | null, layer: number, id: string) => u?.entries.find(e => e.role === 'param' && !e.mix && e.layer === layer && e.id === id);
/** What the total thickness does and does not contain, when there are mixed layers (empty otherwise). */
export const totalNote = (withInterface: boolean, withRough: boolean): string => (withInterface ? (withRough ? '（含介面層，不含粗糙層）' : '（含介面層）') : withRough ? '（不含粗糙層）' : '');
/** Lines for the summary TXT. */
export function uncertaintyLines(u: Uncertainty, layerLabel: (i: number) => string, plain: (v: number) => string = v => String(+v.toPrecision(6))): string[] {
  if (u.unavailable) return [`± ：${u.unavailable}`];
  const out: string[] = [`誤差範圍（±，${u.level * 100}% 信賴區間；${u.nPoints} 點、自由參數 ${u.nFree}、自由度 ${u.dof}）：`];
  const multi = new Set(u.entries.map(e => e.layer)).size > 1;
  for (const e of u.entries) {
    if (e.status === 'fixed') continue;
    out.push(`  ${multi && !e.mix ? `${layerLabel(e.layer)} ` : ''}${e.label}：${e.status === 'reference' ? `${e.value.toFixed(3)}（僅供參考，不列 ±）` : entryText(e, e.role === 'thickness' ? v => v.toFixed(3) : plain)}${u.poorFit && e.status === 'ok' ? `（${POOR_NOTE}）` : ''}`);
  }
  const rough = u.entries.some(e => e.mix === 'rough');
  if (u.total) out.push(`  總膜厚${totalNote(!!u.total.withInterface, rough)}：${u.total.status === 'ok' && u.total.pm !== undefined ? formatPm(u.total.value, u.total.pm, true) : `${u.total.value.toFixed(3)}（${u.total.status === 'bound' ? '停在邊界' : u.total.status === 'reference' ? '僅供參考，不列 ±' : '無法判定'}）`} nm`);
  for (const c of u.correlations) out.push(`  ${corrText(c)}`);
  if (u.scope) out.push(`  範圍：${u.scope}`);
  out.push(`  ${UNC_NOTE}${u.extraNote ? ` ${u.extraNote}` : ''}`);
  return out;
}
