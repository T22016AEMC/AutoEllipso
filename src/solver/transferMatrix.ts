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
  /** Only used in error messages. */
  name?: string;
}

/** Error for a non-finite optical constant / thickness, naming the layer, wavelength and AOI. */
export function nonFiniteOpticalError(what: string, detail: string, wavelengthNm: number, aoiDeg?: number): Error {
  return new Error(`光學常數或厚度不是有限數值：${what}（${detail}），波長 ${wavelengthNm} nm，AOI ${aoiDeg ?? '—'}°。請檢查模型參數或輸入表格。`);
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
 * The solver body below is straight-line code on real (re/im) scalars: every statement reproduces the
 * corresponding Complex method operation for operation and in the same order, including the Complex
 * constructor's non-finite → 0 sanitisation of each component (`fin`), so the floating-point result is
 * bit-identical to the Complex-object formulation. (The expanded form is generated from a small
 * complex-operation table; keep it textually regular when editing.)
 *
 * The helpers cmul/cdiv/csqrt (results in the module-level register R) are only used by the rarely taken
 * opaque-film branch.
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
  // Complex already maps non-finite components to 0, so only thicknesses can still arrive non-finite here;
  // raw n/k are checked before Complex construction in calculatePoint.
  for (let li = 0; li < layers.length; li++) {
    if (!Number.isFinite(layers[li].thicknessNm)) {
      throw nonFiniteOpticalError(`第 ${li + 1} 層「${layers[li].name ?? '未命名'}」`, `厚度=${layers[li].thicknessNm}`, wavelengthNm, aoiDeg);
    }
  }
  const theta0Rad = (aoiDeg * Math.PI) / 180.0;
  const sinTheta0 = Math.sin(theta0Rad);
  const c0r = fin(Math.cos(theta0Rad)), c0i = 0; // was new Complex(cos, 0): non-finite -> 0
  // Invariant from Snell's law: S0 = ambientN * sin(theta0)
  const amr = ambientN.re, ami = ambientN.im, sbr = substrateN.re, sbi = substrateN.im;
  const S0r = fin(amr * sinTheta0), S0i = fin(ami * sinTheta0);
  const S2r=fin(S0r*S0r-S0i*S0i),S2i=fin(S0r*S0i+S0i*S0r);
  // Opaque films: avoid cos/sin overflow with the equivalent stable bottom-up interface recursion.
  let thick = false;
  for (let li = 0; li < layers.length; li++) {
    const lN = layers[li].N, lnr = lN.re, lni = lN.im;
    const L2r=fin(lnr*lnr-lni*lni),L2i=fin(lnr*lni+lni*lnr);
    const Ldr=fin(L2r-S2r),Ldi=fin(L2i-S2i);
    const Lqh=Math.hypot(Ldr,Ldi);
    const Lqr=Lqh===0?0:fin(Math.sqrt((Lqh+Ldr)/2)),Lqi=Lqh===0?0:fin(Math.sign(Ldi===0?1:Ldi)*Math.sqrt((Lqh-Ldr)/2));
    if (Lqi * 2 * Math.PI * layers[li].thicknessNm / wavelengthNm > 30) { thick = true; break; }
  }
  if (thick) return solveThickStack(ambientN, layers, substrateN, wavelengthNm, S2r, S2i);
  const ssd=sbr*sbr+sbi*sbi;
  const ssr=ssd===0?0:fin((S0r*sbr+S0i*sbi)/ssd),ssi=ssd===0?0:fin((S0i*sbr-S0r*sbi)/ssd);
  const csqr=fin(ssr*ssr-ssi*ssi),csqi=fin(ssr*ssi+ssi*ssr);
  const csur=fin(1-csqr),csui=fin(0-csqi);
  const cssh=Math.hypot(csur,csui);
  const cssr=cssh===0?0:fin(Math.sqrt((cssh+csur)/2)),cssi=cssh===0?0:fin(Math.sign(csui===0?1:csui)*Math.sqrt((cssh-csur)/2));
  const csf=cssr<0;const csr=csf?-cssr:cssr,csi=csf?-cssi:cssi;
  const es_subr=fin(sbr*csr-sbi*csi),es_subi=fin(sbr*csi+sbi*csr);
  const ep_subd=csr*csr+csi*csi;
  const ep_subr=ep_subd===0?0:fin((sbr*csr+sbi*csi)/ep_subd),ep_subi=ep_subd===0?0:fin((sbi*csr-sbr*csi)/ep_subd);
  const es_0r=fin(amr*c0r-ami*c0i),es_0i=fin(amr*c0i+ami*c0r);
  const ep_0d=c0r*c0r+c0i*c0i;
  const ep_0r=ep_0d===0?0:fin((amr*c0r+ami*c0i)/ep_0d),ep_0i=ep_0d===0?0:fin((ami*c0r-amr*c0i)/ep_0d);
  // Identity characteristic matrices (s and p)
  let s11r = 1, s11i = 0, s12r = 0, s12i = 0, s21r = 0, s21i = 0, s22r = 1, s22i = 0;
  let p11r = 1, p11i = 0, p12r = 0, p12i = 0, p21r = 0, p21i = 0, p22r = 1, p22i = 0;
  for (let li = 0; li < layers.length; li++) {
    const layer = layers[li], d = layer.thicknessNm;
    if (d <= 0) continue; // Skip zero thickness layers
    const nr = layer.N.re, ni = layer.N.im;
    const sld=nr*nr+ni*ni;
    const slr=sld===0?0:fin((S0r*nr+S0i*ni)/sld),sli=sld===0?0:fin((S0i*nr-S0r*ni)/sld);
    const clqr=fin(slr*slr-sli*sli),clqi=fin(slr*sli+sli*slr);
    const clur=fin(1-clqr),clui=fin(0-clqi);
    const clsh=Math.hypot(clur,clui);
    const clsr=clsh===0?0:fin(Math.sqrt((clsh+clur)/2)),clsi=clsh===0?0:fin(Math.sign(clui===0?1:clui)*Math.sqrt((clsh-clur)/2));
    const clf=clsr<0;const clr=clf?-clsr:clsr,cli=clf?-clsi:clsi;
    const phaseFactor = (2.0 * Math.PI * d) / wavelengthNm;
    const etsr=fin(nr*clr-ni*cli),etsi=fin(nr*cli+ni*clr);
    const dlr = fin(etsr * phaseFactor), dli = fin(etsi * phaseFactor);
    const coshB = Math.cosh(dli), sinhB = Math.sinh(dli);
    const cdr = fin(Math.cos(dlr) * coshB), cdi = fin(-Math.sin(dlr) * sinhB);
    const sdr = fin(Math.sin(dlr) * coshB), sdi = fin(Math.cos(dlr) * sinhB);
    const mIr = -0, mIi = -1; // Complex.I.neg()
    const t12sd=etsr*etsr+etsi*etsi;
    const t12sr=t12sd===0?0:fin((mIr*etsr+mIi*etsi)/t12sd),t12si=t12sd===0?0:fin((mIi*etsr-mIr*etsi)/t12sd);
    const m12sr=fin(t12sr*sdr-t12si*sdi),m12si=fin(t12sr*sdi+t12si*sdr);
    const t21sr=fin(mIr*etsr-mIi*etsi),t21si=fin(mIr*etsi+mIi*etsr);
    const m21sr=fin(t21sr*sdr-t21si*sdi),m21si=fin(t21sr*sdi+t21si*sdr);
    const mm_s_ar=fin(s11r*cdr-s11i*cdi),mm_s_ai=fin(s11r*cdi+s11i*cdr);
    const mm_s_br=fin(s12r*m21sr-s12i*m21si),mm_s_bi=fin(s12r*m21si+s12i*m21sr);
    const mm_s_n11r=fin(mm_s_ar+mm_s_br),mm_s_n11i=fin(mm_s_ai+mm_s_bi);
    const mm_s_cr=fin(s11r*m12sr-s11i*m12si),mm_s_ci=fin(s11r*m12si+s11i*m12sr);
    const mm_s_dr=fin(s12r*cdr-s12i*cdi),mm_s_di=fin(s12r*cdi+s12i*cdr);
    const mm_s_n12r=fin(mm_s_cr+mm_s_dr),mm_s_n12i=fin(mm_s_ci+mm_s_di);
    const mm_s_er=fin(s21r*cdr-s21i*cdi),mm_s_ei=fin(s21r*cdi+s21i*cdr);
    const mm_s_fr=fin(s22r*m21sr-s22i*m21si),mm_s_fi=fin(s22r*m21si+s22i*m21sr);
    const mm_s_n21r=fin(mm_s_er+mm_s_fr),mm_s_n21i=fin(mm_s_ei+mm_s_fi);
    const mm_s_gr=fin(s21r*m12sr-s21i*m12si),mm_s_gi=fin(s21r*m12si+s21i*m12sr);
    const mm_s_hr=fin(s22r*cdr-s22i*cdi),mm_s_hi=fin(s22r*cdi+s22i*cdr);
    const mm_s_n22r=fin(mm_s_gr+mm_s_hr),mm_s_n22i=fin(mm_s_gi+mm_s_hi);
    s11r=mm_s_n11r;s11i=mm_s_n11i;
    s12r=mm_s_n12r;s12i=mm_s_n12i;
    s21r=mm_s_n21r;s21i=mm_s_n21i;
    s22r=mm_s_n22r;s22i=mm_s_n22i;
    const etpd=clr*clr+cli*cli;
    const etpr=etpd===0?0:fin((nr*clr+ni*cli)/etpd),etpi=etpd===0?0:fin((ni*clr-nr*cli)/etpd);
    const t12pd=etpr*etpr+etpi*etpi;
    const t12pr=t12pd===0?0:fin((mIr*etpr+mIi*etpi)/t12pd),t12pi=t12pd===0?0:fin((mIi*etpr-mIr*etpi)/t12pd);
    const m12pr=fin(t12pr*sdr-t12pi*sdi),m12pi=fin(t12pr*sdi+t12pi*sdr);
    const t21pr=fin(mIr*etpr-mIi*etpi),t21pi=fin(mIr*etpi+mIi*etpr);
    const m21pr=fin(t21pr*sdr-t21pi*sdi),m21pi=fin(t21pr*sdi+t21pi*sdr);
    const mm_p_ar=fin(p11r*cdr-p11i*cdi),mm_p_ai=fin(p11r*cdi+p11i*cdr);
    const mm_p_br=fin(p12r*m21pr-p12i*m21pi),mm_p_bi=fin(p12r*m21pi+p12i*m21pr);
    const mm_p_n11r=fin(mm_p_ar+mm_p_br),mm_p_n11i=fin(mm_p_ai+mm_p_bi);
    const mm_p_cr=fin(p11r*m12pr-p11i*m12pi),mm_p_ci=fin(p11r*m12pi+p11i*m12pr);
    const mm_p_dr=fin(p12r*cdr-p12i*cdi),mm_p_di=fin(p12r*cdi+p12i*cdr);
    const mm_p_n12r=fin(mm_p_cr+mm_p_dr),mm_p_n12i=fin(mm_p_ci+mm_p_di);
    const mm_p_er=fin(p21r*cdr-p21i*cdi),mm_p_ei=fin(p21r*cdi+p21i*cdr);
    const mm_p_fr=fin(p22r*m21pr-p22i*m21pi),mm_p_fi=fin(p22r*m21pi+p22i*m21pr);
    const mm_p_n21r=fin(mm_p_er+mm_p_fr),mm_p_n21i=fin(mm_p_ei+mm_p_fi);
    const mm_p_gr=fin(p21r*m12pr-p21i*m12pi),mm_p_gi=fin(p21r*m12pi+p21i*m12pr);
    const mm_p_hr=fin(p22r*cdr-p22i*cdi),mm_p_hi=fin(p22r*cdi+p22i*cdr);
    const mm_p_n22r=fin(mm_p_gr+mm_p_hr),mm_p_n22i=fin(mm_p_gi+mm_p_hi);
    p11r=mm_p_n11r;p11i=mm_p_n11i;
    p12r=mm_p_n12r;p12i=mm_p_n12i;
    p21r=mm_p_n21r;p21i=mm_p_n21i;
    p22r=mm_p_n22r;p22i=mm_p_n22i;
  }
  const bs0r=fin(s12r*es_subr-s12i*es_subi),bs0i=fin(s12r*es_subi+s12i*es_subr);
  const Bsr=fin(s11r+bs0r),Bsi=fin(s11i+bs0i);
  const cs0r=fin(s22r*es_subr-s22i*es_subi),cs0i=fin(s22r*es_subi+s22i*es_subr);
  const Csr=fin(s21r+cs0r),Csi=fin(s21i+cs0i);
  const ebsr=fin(es_0r*Bsr-es_0i*Bsi),ebsi=fin(es_0r*Bsi+es_0i*Bsr);
  const nSr=fin(ebsr-Csr),nSi=fin(ebsi-Csi);
  const dSr=fin(ebsr+Csr),dSi=fin(ebsi+Csi);
  const rsd=dSr*dSr+dSi*dSi;
  const rsr=rsd===0?0:fin((nSr*dSr+nSi*dSi)/rsd),rsi=rsd===0?0:fin((nSi*dSr-nSr*dSi)/rsd);
  const bp0r=fin(p12r*ep_subr-p12i*ep_subi),bp0i=fin(p12r*ep_subi+p12i*ep_subr);
  const Bpr=fin(p11r+bp0r),Bpi=fin(p11i+bp0i);
  const cp0r=fin(p22r*ep_subr-p22i*ep_subi),cp0i=fin(p22r*ep_subi+p22i*ep_subr);
  const Cpr=fin(p21r+cp0r),Cpi=fin(p21i+cp0i);
  const ebpr=fin(ep_0r*Bpr-ep_0i*Bpi),ebpi=fin(ep_0r*Bpi+ep_0i*Bpr);
  const nPr=fin(Cpr-ebpr),nPi=fin(Cpi-ebpi);
  const dPr=fin(Cpr+ebpr),dPi=fin(Cpi+ebpi);
  const rpd=dPr*dPr+dPi*dPi;
  const rpr=rpd===0?0:fin((nPr*dPr+nPi*dPi)/rpd),rpi=rpd===0?0:fin((nPi*dPr-nPr*dPi)/rpd);
  const rhod=rsr*rsr+rsi*rsi;
  const rhor=rhod===0?0:fin((rpr*rsr+rpi*rsi)/rhod),rhoi=rhod===0?0:fin((rpi*rsr-rpr*rsi)/rhod);

  const rho = new Complex(rhor, rhoi);
  const { psiDeg, deltaDeg } = psiDeltaFromRho(rho);
  return {
    rp: new Complex(rpr, rpi),
    rs: new Complex(rsr, rsi),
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
