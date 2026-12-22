/**
 * Ellipsometric response of ambient (air) / film / [oxide] / substrate in N, C, S form.
 *
 * This is the closed-form (Airy) solution of the same stack the shared transfer-matrix solver handles; it is written out
 * with scalar arithmetic because the auto-fit evaluates it millions of times (thickness scan, finite-difference Jacobian).
 * scripts/autofit-checks.ts compares it with solveEllipsometryTMM point by point. The shared solver is not modified.
 *
 * Convention: ρ = rp/rs = tanΨ·e^{−iΔ}, N = cos2Ψ, C = sin2Ψ·cosΔ, S = sin2Ψ·sinΔ, refractive index N = n + ik with k ≥ 0.
 */

let RE = 0, IM = 0;

/** √z on the branch with Im ≥ 0 (decaying wave in an absorbing medium). Result in RE, IM. */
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

/** (r1 + r2·X) / (1 + r1·r2·X). Result in RE, IM. */
function airy(r1r: number, r1i: number, r2r: number, r2i: number, xr: number, xi: number): void {
  const tr = r2r * xr - r2i * xi, ti = r2r * xi + r2i * xr; // r2·X
  const nr = r1r + tr, ni = r1i + ti;
  const pr = r1r * tr - r1i * ti, pi = r1r * ti + r1i * tr; // r1·r2·X
  div(nr, ni, 1 + pr, pi);
}

/** exp(i·4π·d/λ·q). Result in RE, IM. */
function phase(dNm: number, wlNm: number, qr: number, qi: number): void {
  const a = 4 * Math.PI * dNm / wlNm;
  const mag = Math.exp(-a * qi);
  RE = mag * Math.cos(a * qr); IM = mag * Math.sin(a * qr);
}

export interface Oxide { thicknessNm: number; epsRe: Float64Array; epsIm: Float64Array }

/**
 * N, C, S of one measurement point.
 * er, ei: film ε; s2: sin²(AOI) (ambient n = 1); sr, si: substrate ε; oxide ε (or null) with its thickness.
 */
export function ncsPoint(
  er: number, ei: number, dNm: number, wlNm: number, s2: number,
  sr: number, si: number, oxR: number, oxI: number, oxD: number,
  out: Float64Array, o: number,
): void {
  const q0 = Math.sqrt(1 - s2);
  sqrtUpper(er - s2, ei); const q1r = RE, q1i = IM;
  sqrtUpper(sr - s2, si); const q2r = RE, q2i = IM;
  // bottom of the film: substrate, or oxide on substrate
  let bsR: number, bsI: number, bpR: number, bpI: number;
  if (oxD > 0) {
    sqrtUpper(oxR - s2, oxI); const qor = RE, qoi = IM;
    // oxide / substrate
    div(qor - q2r, qoi - q2i, qor + q2r, qoi + q2i); const osR = RE, osI = IM;
    let ar = sr * qor - si * qoi, ai = sr * qoi + si * qor; // εs·qo
    let br = oxR * q2r - oxI * q2i, bi = oxR * q2i + oxI * q2r; // εo·q2
    div(ar - br, ai - bi, ar + br, ai + bi); const opR = RE, opI = IM;
    // film / oxide
    div(q1r - qor, q1i - qoi, q1r + qor, q1i + qoi); const foR = RE, foI = IM;
    ar = oxR * q1r - oxI * q1i; ai = oxR * q1i + oxI * q1r; // εo·q1
    br = er * qor - ei * qoi; bi = er * qoi + ei * qor; // εf·qo
    div(ar - br, ai - bi, ar + br, ai + bi); const fpR = RE, fpI = IM;
    phase(oxD, wlNm, qor, qoi); const xr = RE, xi = IM;
    airy(foR, foI, osR, osI, xr, xi); bsR = RE; bsI = IM;
    airy(fpR, fpI, opR, opI, xr, xi); bpR = RE; bpI = IM;
  } else {
    div(q1r - q2r, q1i - q2i, q1r + q2r, q1i + q2i); bsR = RE; bsI = IM;
    const ar = sr * q1r - si * q1i, ai = sr * q1i + si * q1r; // εs·q1
    const br = er * q2r - ei * q2i, bi = er * q2i + ei * q2r; // εf·q2
    div(ar - br, ai - bi, ar + br, ai + bi); bpR = RE; bpI = IM;
  }
  // ambient / film
  div(q0 - q1r, -q1i, q0 + q1r, q1i); const tsR = RE, tsI = IM;
  const ar = er * q0, ai = ei * q0; // εf·q0
  div(ar - q1r, ai - q1i, ar + q1r, ai + q1i); const tpR = RE, tpI = IM;
  phase(dNm, wlNm, q1r, q1i); const xr = RE, xi = IM;
  airy(tsR, tsI, bsR, bsI, xr, xi); const rsR = RE, rsI = IM;
  airy(tpR, tpI, bpR, bpI, xr, xi); const rpR = RE, rpI = IM;
  div(rpR, rpI, rsR, rsI);
  const m2 = RE * RE + IM * IM, den = 1 + m2;
  out[o] = (1 - m2) / den;
  out[o + 1] = 2 * RE / den;
  out[o + 2] = -2 * IM / den;
}

/**
 * Same result as ncsPoint for a fixed film index and many thicknesses: the interface terms are computed once
 * (10 numbers per point in `coef`), only the film phase depends on the thickness.
 */
export function prepareFixedIndex(
  er: number, ei: number, wlNm: number, s2: number, sr: number, si: number, oxR: number, oxI: number, oxD: number,
  coef: Float64Array, o: number,
): void {
  // reuse ncsPoint's algebra with d = 0 pieces: recompute the interface reflections here
  const q0 = Math.sqrt(1 - s2);
  sqrtUpper(er - s2, ei); const q1r = RE, q1i = IM;
  sqrtUpper(sr - s2, si); const q2r = RE, q2i = IM;
  let bsR: number, bsI: number, bpR: number, bpI: number;
  if (oxD > 0) {
    sqrtUpper(oxR - s2, oxI); const qor = RE, qoi = IM;
    div(qor - q2r, qoi - q2i, qor + q2r, qoi + q2i); const osR = RE, osI = IM;
    let ar = sr * qor - si * qoi, ai = sr * qoi + si * qor;
    let br = oxR * q2r - oxI * q2i, bi = oxR * q2i + oxI * q2r;
    div(ar - br, ai - bi, ar + br, ai + bi); const opR = RE, opI = IM;
    div(q1r - qor, q1i - qoi, q1r + qor, q1i + qoi); const foR = RE, foI = IM;
    ar = oxR * q1r - oxI * q1i; ai = oxR * q1i + oxI * q1r;
    br = er * qor - ei * qoi; bi = er * qoi + ei * qor;
    div(ar - br, ai - bi, ar + br, ai + bi); const fpR = RE, fpI = IM;
    phase(oxD, wlNm, qor, qoi); const xr = RE, xi = IM;
    airy(foR, foI, osR, osI, xr, xi); bsR = RE; bsI = IM;
    airy(fpR, fpI, opR, opI, xr, xi); bpR = RE; bpI = IM;
  } else {
    div(q1r - q2r, q1i - q2i, q1r + q2r, q1i + q2i); bsR = RE; bsI = IM;
    const ar = sr * q1r - si * q1i, ai = sr * q1i + si * q1r;
    const br = er * q2r - ei * q2i, bi = er * q2i + ei * q2r;
    div(ar - br, ai - bi, ar + br, ai + bi); bpR = RE; bpI = IM;
  }
  div(q0 - q1r, -q1i, q0 + q1r, q1i); const tsR = RE, tsI = IM;
  const ar = er * q0, ai = ei * q0;
  div(ar - q1r, ai - q1i, ar + q1r, ai + q1i);
  coef[o] = tsR; coef[o + 1] = tsI; coef[o + 2] = bsR; coef[o + 3] = bsI;
  coef[o + 4] = RE; coef[o + 5] = IM; coef[o + 6] = bpR; coef[o + 7] = bpI;
  coef[o + 8] = q1r * 4 * Math.PI / wlNm; coef[o + 9] = q1i * 4 * Math.PI / wlNm;
}

export function ncsFixedIndex(coef: Float64Array, o: number, dNm: number, out: Float64Array, at: number): void {
  const mag = Math.exp(-dNm * coef[o + 9]), ph = dNm * coef[o + 8];
  const xr = mag * Math.cos(ph), xi = mag * Math.sin(ph);
  airy(coef[o], coef[o + 1], coef[o + 2], coef[o + 3], xr, xi); const rsR = RE, rsI = IM;
  airy(coef[o + 4], coef[o + 5], coef[o + 6], coef[o + 7], xr, xi);
  div(RE, IM, rsR, rsI);
  const m2 = RE * RE + IM * IM, den = 1 + m2;
  out[at] = (1 - m2) / den; out[at + 1] = 2 * RE / den; out[at + 2] = -2 * IM / den;
}

/** N, C, S from Ψ, Δ in degrees (same as fitting/measurementObjective.ncs). */
export function ncsFromPsiDelta(psiDeg: number, deltaDeg: number, out: Float64Array, o: number): void {
  const p = 2 * psiDeg * Math.PI / 180, d = deltaDeg * Math.PI / 180;
  out[o] = Math.cos(p); out[o + 1] = Math.sin(p) * Math.cos(d); out[o + 2] = Math.sin(p) * Math.sin(d);
}

/** Ψ, Δ (degrees, Δ in 0…360) from N, C, S. */
export function psiDeltaFromNcs(n: number, c: number, s: number): { psi: number; delta: number } {
  const psi = 0.5 * Math.atan2(Math.hypot(c, s), n) * 180 / Math.PI;
  let delta = Math.atan2(s, c) * 180 / Math.PI;
  if (delta < 0) delta += 360;
  return { psi, delta };
}
