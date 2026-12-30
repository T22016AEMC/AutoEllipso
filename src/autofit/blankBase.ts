/**
 * 「空白片校正」 for the normal fit (B-Spline, Gen-Osc, Cauchy …; n and thickness both fitted).
 *
 * A bare wafer measured on the same instrument with the same settings gives, before the film is fitted:
 *  - the substrate: SiO2 / interface layer / Si, fitted once and then fixed;
 *  - the angle offset of the instrument; the small rest that differs between the two measurements is always fitted with the film
 *    (0.01° of it already moves the n of a 5 nm film by 0.05);
 *  - the residual (model − measured), which is taken out of the film's data.
 * The normal engine then runs unchanged on the corrected data. It knows one SiO2 layer on a substrate table, so interface + Si is handed over
 * as one table n, k (fitted at every wavelength to all angles). The result shows the measured data as they are; the model has the residual put back.
 */
import { ncsFromPsiDelta, psiDeltaFromNcs } from './kernel';
import { ncsStack } from './layered';
import { Problem } from './problem';
import { fitBlank } from './thinFilm';
import type { AutofitOptions, AutofitResult, BlankBaseInfo, PsiDeltaPoint, ThinFilmBlank } from './types';

const HEAD = '空白片校正：';
const AOI_TOL_DEG = 1e-3, WL_TOL_NM = 1;
export const BLANK_POOR_MSE = 10;
const key = (wl: number, aoi: number) => `${wl}|${aoi}`;

/** Why the correction cannot be used with these data and settings; null = it can. */
export function blankBaseProblem(points: readonly PsiDeltaPoint[], options: Partial<AutofitOptions>): string | null {
  const b = options.blankBase;
  if (!b) return null;
  if (!b.blank) return `${HEAD}還沒有匯入空白片 .SE。`;
  if ((options.layers?.length ?? 1) !== 1) return `${HEAD}只支援單層膜。`;
  if (options.surfaceRoughness) return `${HEAD}不支援表面粗糙層，請先關閉粗糙層。`;
  if (options.substrate && options.substrate.kind !== 'si') return `${HEAD}不可與實測基板 n/k 並用，請移除其中一個。`;
  const lo = options.fitMinNm ?? -Infinity, hi = options.fitMaxNm ?? Infinity, want = options.aois?.length ? options.aois : null;
  const range = new Map<number, [number, number]>();
  for (const p of points) {
    if (p.wavelengthNm < lo || p.wavelengthNm > hi || (want && !want.some(a => Math.abs(a - p.aoiDeg) < 1e-6))) continue;
    const r = range.get(p.aoiDeg);
    if (r) { r[0] = Math.min(r[0], p.wavelengthNm); r[1] = Math.max(r[1], p.wavelengthNm); } else range.set(p.aoiDeg, [p.wavelengthNm, p.wavelengthNm]);
  }
  for (const [a, [wMin, wMax]] of range) {
    const w = b.blank.points.filter(p => Math.abs(p.aoiDeg - a) <= AOI_TOL_DEG).map(p => p.wavelengthNm);
    if (!w.length) return `${HEAD}空白片缺少 ${a}° 的數據（膜的數據用到這個角度）。`;
    const bLo = w.reduce((x, y) => Math.min(x, y)), bHi = w.reduce((x, y) => Math.max(x, y));
    if (bLo > wMin + WL_TOL_NM || bHi < wMax - WL_TOL_NM) return `${HEAD}空白片 ${a}° 的波長只有 ${bLo.toFixed(1)}–${bHi.toFixed(1)} nm，沒有涵蓋擬合波長 ${wMin.toFixed(1)}–${wMax.toFixed(1)} nm。`;
  }
  return null;
}

export interface BlankBase {
  /** The film's data without the bare wafer's residual, and the options of the normal fit on the fitted substrate. */
  points: PsiDeltaPoint[];
  options: Partial<AutofitOptions>;
  info: BlankBaseInfo;
  /** The result in terms of the measured data and the user's own options. */
  finish: (r: AutofitResult) => AutofitResult;
}

export function prepareBlankBase(points: readonly PsiDeltaPoint[], options: Partial<AutofitOptions>, hooks: { shouldStop?: () => boolean } = {}): BlankBase {
  const why = blankBaseProblem(points, options);
  if (why) throw new Error(why);
  const blank: ThinFilmBlank = options.blankBase!.blank!;
  const P = new Problem(points, { fitMinNm: options.fitMinNm ?? null, fitMaxNm: options.fitMaxNm ?? null, aois: options.aois ?? null, oxideNm: 0, substrate: { kind: 'si' } });
  const b = fitBlank(P, blank.points, hooks);
  P.setShift(b.aoiShiftDeg);
  const nw = P.wl.length, n = new Array<number>(nw), k = new Array<number>(nw);
  const at: number[][] = Array.from({ length: nw }, () => []);
  for (let o = 0; o < P.nObs; o++) at[P.obsW[o]].push(o);
  const q1 = new Float64Array(3), q2 = new Float64Array(3), v = new Float64Array(3);
  const [ox, mix] = b.under;
  // interface + Si → one ε per wavelength: least squares (Gauss–Newton) of N, C, S under the fitted SiO2, over the angles
  for (let w = 0; w < nw; w++) {
    const obs = at[w], goal = new Float64Array(3 * obs.length);
    obs.forEach((o, i) => { ncsStack(2, Float64Array.of(ox.re[w], mix.re[w]), Float64Array.of(ox.im[w], mix.im[w]), Float64Array.of(b.oxideNm, b.interfaceNm), P.wl[w], P.sin2(o), P.subR[w], P.subI[w], q1, q2, v, 0); goal.set(v, 3 * i); });
    const model = (re: number, im: number) => {
      const out = new Float64Array(goal.length);
      obs.forEach((o, i) => { ncsStack(1, Float64Array.of(ox.re[w]), Float64Array.of(ox.im[w]), Float64Array.of(b.oxideNm), P.wl[w], P.sin2(o), re, im, q1, q2, v, 0); for (let c = 0; c < 3; c++) out[3 * i + c] = v[c] - goal[3 * i + c]; });
      return out;
    };
    let re = P.subR[w], im = P.subI[w];
    for (let it = 0; it < 30; it++) {
      const h = 1e-6 * Math.hypot(re, im), r = model(re, im), a = model(re + h, im), c = model(re, im + h);
      let aa = 0, ac = 0, cc = 0, ar = 0, cr = 0;
      for (let i = 0; i < r.length; i++) { const x = (a[i] - r[i]) / h, y = (c[i] - r[i]) / h; aa += x * x; ac += x * y; cc += y * y; ar += x * r[i]; cr += y * r[i]; }
      const det = aa * cc - ac * ac;
      if (!(Math.abs(det) > 0)) break;
      const dr = -(cc * ar - ac * cr) / det, di = -(aa * cr - ac * ar) / det;
      re += dr; im = Math.max(0, im + di);
      if (Math.hypot(dr, di) < 1e-10 * Math.hypot(re, im)) break;
    }
    const m = Math.hypot(re, im);
    n[w] = Math.sqrt((m + re) / 2); k[w] = Math.sqrt(Math.max(0, (m - re) / 2));
  }
  const corr = new Map<string, number>();
  const corrected = P.source.map((p, o) => {
    corr.set(key(p.wavelengthNm, p.aoiDeg), 3 * o);
    ncsFromPsiDelta(p.psiDeg, p.deltaDeg, v, 0);
    const m = psiDeltaFromNcs(v[0] + b.corr[3 * o], v[1] + b.corr[3 * o + 1], v[2] + b.corr[3 * o + 2]);
    return { ...p, psiDeg: m.psi, deltaDeg: m.delta };
  });
  const info: BlankBaseInfo = { name: blank.name, oxideNm: b.oxideNm, interfaceNm: b.interfaceNm, aoiShiftDeg: b.aoiShiftDeg, mse: b.mse };
  const measured = (pts: AutofitResult['points']): AutofitResult['points'] => pts.map(p => {
    const at0 = corr.get(key(p.wavelengthNm, p.aoiDeg));
    if (at0 === undefined) return p;
    const src = P.source[at0 / 3];
    ncsFromPsiDelta(p.psiCalc, p.deltaCalc, v, 0);
    const m = psiDeltaFromNcs(v[0] - b.corr[at0], v[1] - b.corr[at0 + 1], v[2] - b.corr[at0 + 2]);
    let dc = m.delta;
    while (dc - src.deltaDeg > 180) dc -= 360;
    while (src.deltaDeg - dc > 180) dc += 360;
    return { ...p, psiExp: src.psiDeg, deltaExp: src.deltaDeg, psiCalc: m.psi, deltaCalc: dc };
  });
  const own = (r: AutofitResult): AutofitResult => ({
    ...r, points: measured(r.points), aoiShiftDeg: r.aoiShiftDeg + b.aoiShiftDeg, blankBase: info,
    options: { ...r.options, oxideNm: options.oxideNm ?? 0, substrate: options.substrate ?? { kind: 'si' }, fitAoiShift: !!options.fitAoiShift, baseShiftDeg: undefined, blankBase: options.blankBase },
    ...(r.stack ? { stack: { ...r.stack, solutions: r.stack.solutions.map(s => ({ ...s, points: measured(s.points) })) } } : {}),
    ...(r.longwave?.alt ? { longwave: { ...r.longwave, alt: own(r.longwave.alt) } } : {}),
  });
  const { blankBase: _own, ...rest } = options;
  void _own;
  return {
    points: corrected, info,
    options: { ...rest, oxideNm: b.oxideNm, substrate: { kind: 'nk', name: `空白片「${blank.name}」`, wavelengthNm: Array.from(P.wl), n, k }, baseShiftDeg: b.aoiShiftDeg, fitAoiShift: true },
    finish: r => {
      const out = own(r), hi = P.wl[nw - 1];
      out.warnings = b.mse > BLANK_POOR_MSE ? [...out.warnings, { code: 'mse', message: `空白片擬合不佳（MSE ${b.mse.toFixed(1)}），基材可能不正確。${hi > 1000 ? '請把擬合波長上限設到 1000 nm 以下再試。' : ''}` }] : out.warnings;
      return out;
    },
  };
}
