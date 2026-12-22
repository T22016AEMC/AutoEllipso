/** Bounded Brent minimisation of a scalar function (same algorithm as SciPy's minimize_scalar(method='bounded')). */
export function fminbound(f: (x: number) => number, a: number, b: number, xatol = 1e-5, maxfun = 500): number {
  const sqrtEps = Math.sqrt(2.2e-16), golden = 0.5 * (3 - Math.sqrt(5));
  let fulc = a + golden * (b - a), nfc = fulc, xf = fulc;
  let rat = 0, e = 0, x = xf, fx = f(x), num = 1;
  let ffulc = fx, fnfc = fx;
  let xm = 0.5 * (a + b), tol1 = sqrtEps * Math.abs(xf) + xatol / 3, tol2 = 2 * tol1;
  while (Math.abs(xf - xm) > tol2 - 0.5 * (b - a)) {
    let golden_ = true;
    if (Math.abs(e) > tol1) {
      golden_ = false;
      let r = (xf - nfc) * (fx - ffulc), q = (xf - fulc) * (fx - fnfc), p = (xf - fulc) * q - (xf - nfc) * r;
      q = 2 * (q - r);
      if (q > 0) p = -p;
      q = Math.abs(q);
      r = e; e = rat;
      if (Math.abs(p) < Math.abs(0.5 * q * r) && p > q * (a - xf) && p < q * (b - xf)) {
        rat = p / q; x = xf + rat;
        if (x - a < tol2 || b - x < tol2) rat = tol1 * (xm - xf >= 0 ? 1 : -1);
      } else golden_ = true;
    }
    if (golden_) { e = xf >= xm ? a - xf : b - xf; rat = golden * e; }
    x = xf + (rat >= 0 ? 1 : -1) * Math.max(Math.abs(rat), tol1);
    const fu = f(x); num++;
    if (fu <= fx) {
      if (x >= xf) a = xf; else b = xf;
      fulc = nfc; ffulc = fnfc; nfc = xf; fnfc = fx; xf = x; fx = fu;
    } else {
      if (x < xf) a = x; else b = x;
      if (fu <= fnfc || nfc === xf) { fulc = nfc; ffulc = fnfc; nfc = x; fnfc = fu; }
      else if (fu <= ffulc || fulc === xf || fulc === nfc) { fulc = x; ffulc = fu; }
    }
    xm = 0.5 * (a + b); tol1 = sqrtEps * Math.abs(xf) + xatol / 3; tol2 = 2 * tol1;
    if (num >= maxfun) break;
  }
  return xf;
}
