/**
 * Multilayer Thin-Film Optical Solver
 * Implements the Characteristic Matrix Method / Transfer Matrix Method (TMM)
 * Internal N=n+ik, exp(-iωt); rho=tan(Psi)*exp(-i*Delta), Delta=-arg(rho).
 *
 * References:
 * - Azzam, R. M., & Bashara, N. M. (1977). Ellipsometry and Polarized Light.
 * - Macleod, H. A. (2017). Thin-film Optical Filters. CRC press.
 * - Born, M., & Wolf, E. (2013). Principles of Optics.
 */
import { Complex } from '../optics/complex';
import { psiDeltaFromRho } from './ellipsometricAngles';

export interface Matrix2x2 {
  m11: Complex;
  m12: Complex;
  m21: Complex;
  m22: Complex;
}

export interface LayerOpticalState {
  thicknessNm: number;
  N: Complex; // complex refractive index n + i*k
}

export interface SolverResult {
  rp: Complex;
  rs: Complex;
  rho: Complex;
  psiDeg: number;
  deltaDeg: number;
}

/*
 * Allocation-free kernel.
 *
 * Every helper below reproduces the corresponding Complex method operation for operation and in the
 * same order, including the Complex constructor's non-finite → 0 sanitisation of each component
 * (`fin`), so the floating-point result is bit-identical to the Complex-object formulation.
 * Results are returned through the module-level registers (R[0], R[1]) instead of new objects.
 */
const R = new Float64Array(2);

function fin(x: number): number {
  return Number.isFinite(x) ? x : 0;
}

/** (ar+i ai)·(br+i bi) — Complex.mul(Complex) */
function cmul(ar: number, ai: number, br: number, bi: number): void {
  R[0] = fin(ar * br - ai * bi);
  R[1] = fin(ar * bi + ai * br);
}

/** (ar+i ai)/(br+i bi) — Complex.div(Complex); a zero denominator yields Infinity → sanitised to 0 */
function cdiv(ar: number, ai: number, br: number, bi: number): void {
  const denom = br * br + bi * bi;
  if (denom === 0) {
    R[0] = 0;
    R[1] = 0;
    return;
  }
  R[0] = fin((ar * br + ai * bi) / denom);
  R[1] = fin((ai * br - ar * bi) / denom);
}

/** Principal square root — Complex.sqrt() */
function csqrt(re: number, im: number): void {
  const r = Math.hypot(re, im);
  if (r === 0) {
    R[0] = 0;
    R[1] = 0;
    return;
  }
  const u = Math.sqrt((r + re) / 2);
  const v = Math.sign(im === 0 ? 1 : im) * Math.sqrt((r - re) / 2);
  R[0] = fin(u);
  R[1] = fin(v);
}

/** sqrt(1 − s²) with the Re ≥ 0 branch (cosθ from sinθ) */
function ccosTheta(sr: number, si: number): void {
  cmul(sr, si, sr, si);
  csqrt(fin(1 - R[0]), fin(0 - R[1]));
  if (R[0] < 0) {
    R[0] = -R[0];
    R[1] = -R[1];
  }
}

/**
 * Solve Transfer Matrix for an arbitrary stack of thin films
 *
 * @param ambientN Complex refractive index of ambient (typically 1.0 + 0i for air)
 * @param layers Array of layers in order from top (ambient interface) to bottom (substrate interface)
 * @param substrateN Complex refractive index of substrate
 * @param wavelengthNm Wavelength in nanometers
 * @param aoiDeg Angle of incidence in degrees
 */
export function solveEllipsometryTMM(
  ambientN: Complex,
  layers: LayerOpticalState[],
  substrateN: Complex,
  wavelengthNm: number,
  aoiDeg: number
): SolverResult {
  const theta0Rad = (aoiDeg * Math.PI) / 180.0;
  const sinTheta0 = Math.sin(theta0Rad);
  const cosTheta0 = fin(Math.cos(theta0Rad)); // was new Complex(cos, 0): non-finite → 0

  // Invariant from Snell's law: S0 = ambientN * sin(theta0)
  const S0r = fin(ambientN.re * sinTheta0);
  const S0i = fin(ambientN.im * sinTheta0);
  cmul(S0r, S0i, S0r, S0i);
  const S02r = R[0];
  const S02i = R[1];

  // With N=n+ik and exp(-i wt), forward waves decay as exp(+i beta).
  // Characteristic matrices therefore use -i off-diagonal entries.
  // Avoid cos/sin overflow for opaque films with the equivalent stable
  // bottom-up interface recursion, retaining the same solver API.
  let thick = false;
  for (let i = 0; i < layers.length; i++) {
    const l = layers[i];
    cmul(l.N.re, l.N.im, l.N.re, l.N.im);
    csqrt(fin(R[0] - S02r), fin(R[1] - S02i));
    if (R[1] * 2 * Math.PI * l.thicknessNm / wavelengthNm > 30) {
      thick = true;
      break;
    }
  }
  if (thick) {
    return solveThickStack(ambientN, layers, substrateN, wavelengthNm, S0r, S0i, S02r, S02i);
  }

  // Compute cosTheta for substrate
  // cosThetaSub = sqrt(1 - (S0 / substrateN)^2)
  cdiv(S0r, S0i, substrateN.re, substrateN.im);
  ccosTheta(R[0], R[1]);
  const cosSubR = R[0];
  const cosSubI = R[1];

  // Substrate optical admittances
  // s-pol: eta_s = N * cos(theta)
  // p-pol: eta_p = N / cos(theta)
  cmul(substrateN.re, substrateN.im, cosSubR, cosSubI);
  const etaSsubR = R[0];
  const etaSsubI = R[1];
  cdiv(substrateN.re, substrateN.im, cosSubR, cosSubI);
  const etaPsubR = R[0];
  const etaPsubI = R[1];

  // Ambient optical admittances (cosTheta0 is a real Complex(cosTheta0, 0))
  cmul(ambientN.re, ambientN.im, cosTheta0, 0);
  const etaS0R = R[0];
  const etaS0I = R[1];
  cdiv(ambientN.re, ambientN.im, cosTheta0, 0);
  const etaP0R = R[0];
  const etaP0I = R[1];

  // Identity characteristic matrices (s and p)
  let sA11r = 1, sA11i = 0, sA12r = 0, sA12i = 0, sA21r = 0, sA21i = 0, sA22r = 1, sA22i = 0;
  let pA11r = 1, pA11i = 0, pA12r = 0, pA12i = 0, pA21r = 0, pA21i = 0, pA22r = 1, pA22i = 0;

  // Iterate through layers from top to bottom
  for (let li = 0; li < layers.length; li++) {
    const layer = layers[li];
    const d = layer.thicknessNm;
    if (d <= 0) continue; // Skip zero thickness layers

    const Nr = layer.N.re;
    const Ni = layer.N.im;

    // Compute cosTheta for this layer
    cdiv(S0r, S0i, Nr, Ni);
    ccosTheta(R[0], R[1]);
    const cosLr = R[0];
    const cosLi = R[1];

    // Phase thickness delta = (2 * pi * d / lambda) * N * cosThetaL
    const phaseFactor = (2.0 * Math.PI * d) / wavelengthNm;
    cmul(Nr, Ni, cosLr, cosLi);
    const etaSr = R[0];
    const etaSi = R[1];
    const deltaR = fin(etaSr * phaseFactor);
    const deltaI = fin(etaSi * phaseFactor);

    // cos(a+ib) = cos(a)cosh(b) - i sin(a)sinh(b); sin(a+ib) = sin(a)cosh(b) + i cos(a)sinh(b)
    const coshB = Math.cosh(deltaI);
    const sinhB = Math.sinh(deltaI);
    const cdr = fin(Math.cos(deltaR) * coshB);
    const cdi = fin(-Math.sin(deltaR) * sinhB);
    const sdr = fin(Math.sin(deltaR) * coshB);
    const sdi = fin(Math.cos(deltaR) * sinhB);

    // s-polarization characteristic matrix: m12 = (-i / eta) sin(delta); m21 = -i eta sin(delta)
    cdiv(-0, -1, etaSr, etaSi);
    cmul(R[0], R[1], sdr, sdi);
    const m12sr = R[0];
    const m12si = R[1];
    cmul(-0, -1, etaSr, etaSi);
    cmul(R[0], R[1], sdr, sdi);
    const m21sr = R[0];
    const m21si = R[1];

    // Ms = Ms * layerMs, layerMs = [cosDelta m12_s; m21_s cosDelta]
    let t1r: number, t1i: number;
    cmul(sA11r, sA11i, cdr, cdi); t1r = R[0]; t1i = R[1];
    cmul(sA12r, sA12i, m21sr, m21si);
    const n11r = fin(t1r + R[0]), n11i = fin(t1i + R[1]);
    cmul(sA11r, sA11i, m12sr, m12si); t1r = R[0]; t1i = R[1];
    cmul(sA12r, sA12i, cdr, cdi);
    const n12r = fin(t1r + R[0]), n12i = fin(t1i + R[1]);
    cmul(sA21r, sA21i, cdr, cdi); t1r = R[0]; t1i = R[1];
    cmul(sA22r, sA22i, m21sr, m21si);
    const n21r = fin(t1r + R[0]), n21i = fin(t1i + R[1]);
    cmul(sA21r, sA21i, m12sr, m12si); t1r = R[0]; t1i = R[1];
    cmul(sA22r, sA22i, cdr, cdi);
    sA22r = fin(t1r + R[0]); sA22i = fin(t1i + R[1]);
    sA11r = n11r; sA11i = n11i; sA12r = n12r; sA12i = n12i; sA21r = n21r; sA21i = n21i;

    // p-polarization characteristic matrix
    cdiv(Nr, Ni, cosLr, cosLi);
    const etaPr = R[0];
    const etaPi = R[1];
    cdiv(-0, -1, etaPr, etaPi);
    cmul(R[0], R[1], sdr, sdi);
    const m12pr = R[0];
    const m12pi = R[1];
    cmul(-0, -1, etaPr, etaPi);
    cmul(R[0], R[1], sdr, sdi);
    const m21pr = R[0];
    const m21pi = R[1];

    cmul(pA11r, pA11i, cdr, cdi); t1r = R[0]; t1i = R[1];
    cmul(pA12r, pA12i, m21pr, m21pi);
    const q11r = fin(t1r + R[0]), q11i = fin(t1i + R[1]);
    cmul(pA11r, pA11i, m12pr, m12pi); t1r = R[0]; t1i = R[1];
    cmul(pA12r, pA12i, cdr, cdi);
    const q12r = fin(t1r + R[0]), q12i = fin(t1i + R[1]);
    cmul(pA21r, pA21i, cdr, cdi); t1r = R[0]; t1i = R[1];
    cmul(pA22r, pA22i, m21pr, m21pi);
    const q21r = fin(t1r + R[0]), q21i = fin(t1i + R[1]);
    cmul(pA21r, pA21i, m12pr, m12pi); t1r = R[0]; t1i = R[1];
    cmul(pA22r, pA22i, cdr, cdi);
    pA22r = fin(t1r + R[0]); pA22i = fin(t1i + R[1]);
    pA11r = q11r; pA11i = q11i; pA12r = q12r; pA12i = q12i; pA21r = q21r; pA21i = q21i;
  }

  // Reflection coefficient for s-polarization:
  // [Bs, Cs]^T = Ms * [1, etaS_sub]^T
  cmul(sA12r, sA12i, etaSsubR, etaSsubI);
  const BsR = fin(sA11r + R[0]), BsI = fin(sA11i + R[1]);
  cmul(sA22r, sA22i, etaSsubR, etaSsubI);
  const CsR = fin(sA21r + R[0]), CsI = fin(sA21i + R[1]);
  // rs = (etaS_0 * Bs - Cs) / (etaS_0 * Bs + Cs)
  cmul(etaS0R, etaS0I, BsR, BsI);
  const numSr = fin(R[0] - CsR), numSi = fin(R[1] - CsI);
  cmul(etaS0R, etaS0I, BsR, BsI);
  const denSr = fin(R[0] + CsR), denSi = fin(R[1] + CsI);
  cdiv(numSr, numSi, denSr, denSi);
  const rsR = R[0];
  const rsI = R[1];

  // Reflection coefficient for p-polarization:
  // [Bp, Cp]^T = Mp * [1, etaP_sub]^T
  cmul(pA12r, pA12i, etaPsubR, etaPsubI);
  const BpR = fin(pA11r + R[0]), BpI = fin(pA11i + R[1]);
  cmul(pA22r, pA22i, etaPsubR, etaPsubI);
  const CpR = fin(pA21r + R[0]), CpI = fin(pA21i + R[1]);
  // Standard ellipsometry sign convention (Azzam & Bashara / Nebraska Woollam):
  // rp = (Cp - etaP_0 * Bp) / (Cp + etaP_0 * Bp)
  cmul(etaP0R, etaP0I, BpR, BpI);
  const numPr = fin(CpR - R[0]), numPi = fin(CpI - R[1]);
  cmul(etaP0R, etaP0I, BpR, BpI);
  const denPr = fin(CpR + R[0]), denPi = fin(CpI + R[1]);
  cdiv(numPr, numPi, denPr, denPi);
  const rpR = R[0];
  const rpI = R[1];

  // Ellipsometric ratio rho = rp / rs = tan(Psi) * exp(-i * Delta)
  cdiv(rpR, rpI, rsR, rsI);
  const rho = new Complex(R[0], R[1]);
  const { psiDeg, deltaDeg } = psiDeltaFromRho(rho);

  return {
    rp: new Complex(rpR, rpI),
    rs: new Complex(rsR, rsI),
    rho,
    psiDeg,
    deltaDeg,
  };
}

/**
 * Opaque-film branch: bottom-up interface recursion (no cos/sin of large complex phases).
 * Reached only when some layer's attenuation exceeds the overflow guard; rare, so the small
 * typed-array scratch here is acceptable.
 */
function solveThickStack(
  ambientN: Complex,
  layers: LayerOpticalState[],
  substrateN: Complex,
  wavelengthNm: number,
  _S0r: number,
  _S0i: number,
  S02r: number,
  S02i: number
): SolverResult {
  const films = layers.filter(l => l.thicknessNm > 0);
  const count = films.length + 2;
  const Nr = new Float64Array(count);
  const Ni = new Float64Array(count);
  Nr[0] = ambientN.re; Ni[0] = ambientN.im;
  for (let i = 0; i < films.length; i++) { Nr[i + 1] = films[i].N.re; Ni[i + 1] = films[i].N.im; }
  Nr[count - 1] = substrateN.re; Ni[count - 1] = substrateN.im;

  const qr = new Float64Array(count);
  const qi = new Float64Array(count);
  const n2r = new Float64Array(count);
  const n2i = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    cmul(Nr[i], Ni[i], Nr[i], Ni[i]);
    n2r[i] = R[0]; n2i[i] = R[1];
    csqrt(fin(R[0] - S02r), fin(R[1] - S02i));
    qr[i] = R[0]; qi[i] = R[1];
  }

  const etaR = new Float64Array(count);
  const etaI = new Float64Array(count);
  const reflect = (p: boolean): void => {
    for (let i = 0; i < count; i++) {
      if (p) {
        cdiv(n2r[i], n2i[i], qr[i], qi[i]);
        etaR[i] = R[0]; etaI[i] = R[1];
      } else {
        etaR[i] = qr[i]; etaI[i] = qi[i];
      }
    }
    let rR = 0, rI = 0;
    for (let i = count - 2; i >= 0; i--) {
      // ri = (eta[i] - eta[i+1]) / (eta[i] + eta[i+1])
      const dR = fin(etaR[i] - etaR[i + 1]), dI = fin(etaI[i] - etaI[i + 1]);
      const sR = fin(etaR[i] + etaR[i + 1]), sI = fin(etaI[i] + etaI[i + 1]);
      cdiv(dR, dI, sR, sI);
      const riR = R[0], riI = R[1];
      // phase = q[i+1] * (2π d / λ);  wave = exp(-2 Im(phase) + 2 i Re(phase))
      const k = 2 * Math.PI * (films[i]?.thicknessNm ?? 0) / wavelengthNm;
      const phR = fin(qr[i + 1] * k), phI = fin(qi[i + 1] * k);
      const eRe = fin(-2 * phI), eIm = fin(2 * phR);
      const expRe = Math.exp(eRe);
      const wR = fin(expRe * Math.cos(eIm)), wI = fin(expRe * Math.sin(eIm));
      cmul(rR, rI, wR, wI);
      const bR = R[0], bI = R[1];
      const nR = fin(riR + bR), nI = fin(riI + bI);
      cmul(riR, riI, bR, bI);
      const dnR = fin(1 + R[0]), dnI = fin(0 + R[1]);
      cdiv(nR, nI, dnR, dnI);
      rR = R[0]; rI = R[1];
    }
    if (p) { R[0] = -rR; R[1] = -rI; } else { R[0] = rR; R[1] = rI; }
  };

  reflect(true);
  const rp = new Complex(R[0], R[1]);
  reflect(false);
  const rs = new Complex(R[0], R[1]);
  cdiv(rp.re, rp.im, rs.re, rs.im);
  const rho = new Complex(R[0], R[1]);
  return { rp, rs, rho, ...psiDeltaFromRho(rho) };
}
