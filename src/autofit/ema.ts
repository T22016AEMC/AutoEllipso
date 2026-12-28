/**
 * Bruggeman effective medium (spherical inclusions, depolarisation factor 1/3) of two media a and b with volume fractions
 * fa + fb = 1:
 *
 *     fa (εa − ε)/(εa + 2ε) + fb (εb − ε)/(εb + 2ε) = 0   ⇔   2ε² − b·ε − εa·εb = 0,   b = (3fa − 1)·εa + (3fb − 1)·εb
 *
 * so ε = [b ± √(b² + 8·εa·εb)] / 4. Which of the two roots is the physical one is decided as follows (the principal square root
 * alone is wrong for about one combination in five): the root with the larger imaginary part; when the two imaginary parts are
 * equal within a tolerance (lossless media, or an exactly real discriminant) the root with the larger real part.
 *
 * Derivatives follow from the implicit function G(ε, εa, εb) = 2ε² − b·ε − εa·εb = 0:
 *     dε/dεa = ((3fa − 1)·ε + εb) / (4ε − b),      dε/dεb = ((3fb − 1)·ε + εa) / (4ε − b),
 * where 4ε − b = ±√(b² + 8·εa·εb). ε is analytic in εa and εb, so the derivative with respect to Re εa is dε/dεa and the one
 * with respect to Im εa is i·dε/dεa. When the two roots meet (4ε − b → 0) the denominator is kept at a small floor so that the
 * result stays finite (the value of ε itself is continuous there; only its slope is not).
 *
 * The surface roughness layer is a = the top material, b = air (fa = 0.5); an interface layer is a = the layer above,
 * b = the medium below (fa = 0.5).
 */

/** Relative tolerance for "the two roots have the same imaginary part". */
export const EMA_TIE_TOL = 1e-12;
/** Smallest |4ε − b| relative to |b| + |ε| used in the derivatives. */
export const EMA_DEN_FLOOR = 1e-12;

/** Result slots of `bruggemanFull`: ε (re, im), dε/dεa (re, im), dε/dεb (re, im). */
export const EMA_OUT = 6;

/** The root rule only (no derivatives): writes Re ε, Im ε to out[at], out[at + 1]. */
export function bruggeman(ar: number, ai: number, br: number, bi: number, fa: number, out: Float64Array, at = 0): void {
  const fb = 1 - fa;
  const cr = (3 * fa - 1) * ar + (3 * fb - 1) * br, ci = (3 * fa - 1) * ai + (3 * fb - 1) * bi;   // b
  const dr = cr * cr - ci * ci + 8 * (ar * br - ai * bi), di = 2 * cr * ci + 8 * (ar * bi + ai * br);  // b² + 8·εa·εb
  const m = Math.hypot(dr, di);
  let sr = Math.sqrt(Math.max(0, (m + dr) / 2)), si = Math.sqrt(Math.max(0, (m - dr) / 2));
  if (di < 0) si = -si;                                  // principal root: Re ≥ 0
  const sign = Math.abs(si) <= EMA_TIE_TOL * Math.hypot(sr, si) ? 1 : si > 0 ? 1 : -1;   // tie → larger real part = "+" (Re s ≥ 0)
  out[at] = (cr + sign * sr) / 4; out[at + 1] = (ci + sign * si) / 4;
}

/**
 * ε and its two complex derivatives. out[0..1] = ε, out[2..3] = dε/dεa, out[4..5] = dε/dεb.
 */
export function bruggemanFull(ar: number, ai: number, br: number, bi: number, fa: number, out: Float64Array): void {
  const fb = 1 - fa;
  bruggeman(ar, ai, br, bi, fa, out, 0);
  const er = out[0], ei = out[1];
  const cr = (3 * fa - 1) * ar + (3 * fb - 1) * br, ci = (3 * fa - 1) * ai + (3 * fb - 1) * bi;
  let dr = 4 * er - cr, di = 4 * ei - ci;                // 4ε − b (= ±√D)
  const floor = EMA_DEN_FLOOR * (Math.hypot(cr, ci) + Math.hypot(er, ei) + 1e-300);
  const mag = Math.hypot(dr, di);
  if (mag < floor) { if (mag > 0) { dr *= floor / mag; di *= floor / mag; } else { dr = floor; di = 0; } }
  const den = dr * dr + di * di;
  // numerators
  const nar = (3 * fa - 1) * er + br, nai = (3 * fa - 1) * ei + bi;
  const nbr = (3 * fb - 1) * er + ar, nbi = (3 * fb - 1) * ei + ai;
  out[2] = (nar * dr + nai * di) / den; out[3] = (nai * dr - nar * di) / den;
  out[4] = (nbr * dr + nbi * di) / den; out[5] = (nbi * dr - nbr * di) / den;
}

/** Scalar helper for tests and for the pages: ε of the mixture of two complex values (fa = fraction of a). */
export function emaEps(a: { re: number; im: number }, b: { re: number; im: number }, fa = 0.5): { re: number; im: number } {
  const o = new Float64Array(2);
  bruggeman(a.re, a.im, b.re, b.im, fa, o);
  return { re: o[0], im: o[1] };
}
