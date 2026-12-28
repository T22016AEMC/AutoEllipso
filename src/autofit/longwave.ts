/**
 * Auto page, plain B-spline: is the film really transparent at long wavelengths?
 *
 * The normal fit holds k = 0 on the transparent band (the Cauchy step's band). A film that still absorbs there (a free-carrier tail, a
 * weak band edge) gets a thickness that is off while its ± is very small, because the model has no k to give the long wavelengths.
 * So after the normal fit finishes, the result is the start of ONE more fit: thickness, n and every k node the data touches are free
 * (k ≥ 0), the transparent band included (the same parameter set as the roughness layer's B-spline fit, roughAuto.ts splineFreeSetup).
 *
 * The free-k result is OFFERED (never adopted by itself: the user decides with the button 「不假設長波透明」) only when ALL of these hold:
 *  a. its MSE is down by LONGWAVE_GAIN or more;
 *  b. at least 2 incidence angles took part in the fit (the angles left after the selection, not those in the file). With 1 angle no
 *     refit is made at all: the normal result stays as it was;
 *  c. the new thickness has a ± that is at most LONGWAVE_MAX_PM of the new thickness (no ±, "undetermined" or a ± on a limit does not
 *     count). A thickness that is held fixed is exempt. Basis: single-angle synthetic data, 24 sets, 18 of them got a worse thickness with
 *     free k, the largest deviation 21 %; a ± above 5 % means the data cannot fix the thickness.
 *  - The offer: the result on screen stays the transparent one, bit for bit; `longwave.alt` holds the complete free-k result (thickness, n, k,
 *    Ψ/Δ, MSE, ±, exports) that the button puts on screen, and the button takes the user back.
 *  - Otherwise the normal result stays exactly as it was (numbers and CSV unchanged); the free-k thickness and MSE are only reported
 *    (for c the result says the data are not enough to decide the thickness again).
 * Only a B-Spline result is checked (the user chose B-Spline); an oscillator model, Cauchy and the others are not.
 *  - A refit that fails, ends on the thickness limits, does not converge, or is stopped leaves the normal result as it was.
 *
 * Not applied to: KK B-spline, the thickness scan of an absorbing film, several layers, Cauchy, oscillators, known n/k, nor to a result
 * with the surface roughness layer (that fit frees every k already). A fixed thickness or a range is kept in the refit.
 * Partial release of the long-wave nodes was tried and rejected: its ± came out up to 12 times too small.
 */
import { LIMITS, type Hooks } from './engine';
import { LONGWAVE_GAIN, LONGWAVE_MAX_PM, LONGWAVE_STAGE } from './longwaveText';
import { LsqStopped } from './lsq';
import { findPeaksFn } from './peaks';
import { HC, Problem } from './problem';
import { kkDeviation, maxJump } from './reliability';
import { refitFree, splineFreeSetup, splineFreeUncertainty, type RoughOut, type SplineFree } from './roughAuto';
import { splineAt } from './spline';
import type { Uncertainty } from './uncertainty';
import { DEFAULT_OPTIONS, type AutofitResult, type AutofitWarning, type PsiDeltaPoint } from './types';

/**
 * The free-k result is adopted when its MSE is at most (1 − LONGWAVE_GAIN) × the normal fit's MSE (longwaveText.ts).
 * Basis: on 48 synthetic films (6 dispersion models, 30 / 60 / 100 / 300 nm, noise σ = 0.001 and 0.003) the cases whose MSE fell by less
 * than 10 % had a normal-fit thickness error of about 0.2 % or less.
 */
export { LONGWAVE_GAIN, LONGWAVE_MAX_PM, LONGWAVE_STAGE };
/** Quick pass (speed only): a probe of this many residual evaluations is run first; a gain below LONGWAVE_QUICK_GAIN ends the check there. Otherwise the full refit runs from the normal result as if there had been no probe. */
export const LONGWAVE_QUICK_NFEV = 12;
export const LONGWAVE_QUICK_GAIN = 0.02;
/** A peak of k inside the transparent band lower than this is noise of the freed nodes, not an absorption peak. */
export const LONGWAVE_PEAK_MIN_K = 0.01;
/** Most residual evaluations of the whole refit; a refit that uses them all has not converged. */
export const LONGWAVE_MAX_NFEV = 300;
/** For the checks and the acceptance runs only: `enabled: false` is the behaviour from before the check existed; `quick: false` runs every refit in full. */
export const longwaveControl = { enabled: true, quick: true, maxPm: LONGWAVE_MAX_PM };

/**
 * Condition c: is the ± of the free-k thickness good enough for the free-k result to be adopted? A fixed thickness is exempt; otherwise
 * the ± must exist (status 'ok', a finite number) and be at most `maxPm` × the new thickness. `pm`: that ± when it exists.
 */
export function longwaveThicknessOk(thicknessFixed: boolean, thicknessNm: number, u: Uncertainty | null | undefined, maxPm = LONGWAVE_MAX_PM): { ok: boolean; pm?: number } {
  if (thicknessFixed) return { ok: true };
  const e = u?.entries.find(q => q.role === 'thickness' && q.mix === undefined);
  const pm = e?.status === 'ok' && e.pm !== undefined && Number.isFinite(e.pm) ? e.pm : undefined;
  return { ok: pm !== undefined && pm <= maxPm * thicknessNm, pm };
}

export function longwaveApplies(res: AutofitResult): boolean {
  if (res.mixed || res.stack || res.scan || res.kkSpline || res.fullBandAbsorbing || res.thicknessUndetermined) return false;
  if (res.model && res.model !== 'bspline') return false;
  return !!res.spline && !!res.cauchy;
}

export const problemOfResult = (points: readonly PsiDeltaPoint[], res: AutofitResult): Problem => {
  const P = new Problem(points, { ...DEFAULT_OPTIONS, ...res.options });
  P.setShift(res.aoiShiftDeg);
  return P;
};

const onLimit = (v: number, lo: number, hi: number) => hi > lo && (Math.abs(v - lo) <= 1e-6 * Math.max(1, Math.abs(lo)) || Math.abs(v - hi) <= 1e-6 * Math.max(1, Math.abs(hi)));

/** The refit of the check. `quick`: stop after the first few steps when the MSE has hardly moved. Null: it could not be used. */
export interface LongwaveFit { out: RoughOut; free: SplineFree; gain: number; converged: boolean; quickStop: boolean }
export function longwaveFit(P: Problem, res: AutofitResult, hooks: Hooks, quick: boolean): LongwaveFit | null {
  const free = splineFreeSetup(P, res);
  if (!free) return null;
  const { x, lb, ub, mls } = free;
  if (quick) {
    // the probe is thrown away: a full refit that goes on starts again from the normal result, so its numbers are those of a refit without the probe
    const probe = refitFree({ P, mls, x, lb, ub, maxNfev: LONGWAVE_QUICK_NFEV, shouldStop: hooks.shouldStop });
    const g = 1 - probe.mse / res.mse;
    if (!(g >= LONGWAVE_QUICK_GAIN)) return { out: probe, free, gain: g, converged: false, quickStop: true };
  }
  const o = refitFree({ P, mls, x, lb, ub, maxNfev: LONGWAVE_MAX_NFEV, shouldStop: hooks.shouldStop });
  const gain = 1 - o.mse / res.mse;
  return { out: o, free, gain, converged: (o.nfev ?? 0) < LONGWAVE_MAX_NFEV, quickStop: false };
}

/** Warnings that depend on the numbers of the fit (KK, jump, MSE), as engine.ts words them, for the replaced result. */
function numberWarnings(P: Problem, n: ArrayLike<number>, k: ArrayLike<number>, mse: number, old: AutofitWarning[]): { warnings: AutofitWarning[]; kk: AutofitResult['kk']; jump: number } {
  const kk = kkDeviation(P.E, n, k), jump = maxJump(P.E, n), consistent = !kk.checked || kk.maxDevN <= LIMITS.kkMaxDevN;
  const warnings = old.filter(w => w.code !== 'kk' && w.code !== 'jump' && w.code !== 'mse');
  if (!consistent) warnings.push({ code: 'kk', message: 'n/k 可能不唯一，建議增加角度。', detail: `n 與 k 不符合 Kramers–Kronig 關係（偏差最大 ${kk.maxDevN.toFixed(3)}，門檻 ${LIMITS.kkMaxDevN}）。` });
  if (jump > LIMITS.jumpPer10meV) warnings.push({ code: 'jump', message: `n 在相鄰波長突然跳動（每 0.01 eV 變化 ${jump.toFixed(3)}），n/k 可能不可靠。` });
  if (mse > LIMITS.poorMse) warnings.push({ code: 'mse', message: `擬合不佳（MSE ${mse.toFixed(1)}），結果不可直接使用。` });
  return { warnings, kk: { maxDevN: kk.maxDevN, rmsDevN: kk.rmsDevN, consistent, checked: kk.checked }, jump };
}

/**
 * Called by runAutofit on the result of the normal fit (before the ± is attached). Returns the result unchanged when the check does not
 * apply, was stopped or failed; otherwise the result carries `longwave` and, when adopted, the free-k numbers.
 */
export function withLongwaveCheck(points: readonly PsiDeltaPoint[], res: AutofitResult, hooks: Hooks = {}): AutofitResult {
  if (!longwaveControl.enabled || !longwaveApplies(res)) return res;
  const t0 = Date.now();
  try {
    const P = problemOfResult(points, res);
    // b: one angle (the ones that took part in the fit): no refit; the result is untouched, the flag only lets the screen say so when the fit is poor
    if (P.aois.length < 2) return { ...res, longwave: { adopted: false, singleAngle: true } };
    hooks.onProgress?.({ stage: LONGWAVE_STAGE, fraction: 0.97 });
    const fit = longwaveFit(P, res, hooks, longwaveControl.quick);
    if (!fit) return res;
    const { out, free, gain } = fit, secs = res.seconds + (Date.now() - t0) / 1000;
    if (fit.quickStop) return { ...res, seconds: secs, longwave: { adopted: false } };
    const xx = out.x;
    const sane = Number.isFinite(out.mse) && out.mse > 0 && Array.from(xx).every(Number.isFinite) && fit.converged && !onLimit(xx[0], free.lb[0], free.ub[0]);
    if (!sane) return res;
    const other = { thicknessNm: xx[0], mse: out.mse };
    if (!(out.mse <= res.mse * (1 - LONGWAVE_GAIN))) return { ...res, seconds: secs, longwave: { adopted: false, other, gain } };
    // c: the ± of the free-k thickness, before anything is replaced; when it cannot be calculated the normal result stays
    let u: Uncertainty | null = null;
    try { u = splineFreeUncertainty(P, res, free, out, false); } catch (e) { if (e instanceof LsqStopped) return res; u = null; }
    const okPm = longwaveThicknessOk(res.thicknessFixed, xx[0], u, longwaveControl.maxPm);
    if (!okPm.ok || !u) return { ...res, seconds: secs, longwave: { adopted: false, other, gain, refused: { newPm: okPm.pm } } };
    const offer = { transparent: { thicknessNm: res.thicknessNm, mse: res.mse }, free: { thicknessNm: xx[0], mse: out.mse } };
    const sp = res.spline!, K = free.K, G = free.G;
    const nCoef = Array.from(xx.subarray(1, 1 + K)), kCoef = Array.from(xx.subarray(1 + K, 1 + 2 * K));
    const nk = out.L.nkOf(xx, 0), wMin = P.wl[0], wMax = P.wl[P.wl.length - 1], tr = res.cauchy!.transparentMinNm;
    const nw = numberWarnings(P, nk.n, nk.k, out.mse, res.warnings);
    const next: AutofitResult = {
      ...res, thicknessNm: xx[0], mse: out.mse, n: nk.n, k: nk.k, points: out.L.points(xx),
      spline: { ...sp, nCoef, kCoef },
      peaks: findPeaksFn(wl => splineAt(G, kCoef, HC / wl), wMin, wMax).filter(p => !(p.wavelengthNm >= tr && p.k < LONGWAVE_PEAK_MIN_K)),
      warnings: nw.warnings, notes: [...res.notes], kk: nw.kk, maxJumpN: nw.jump, seconds: secs,
      longwave: { adopted: true, other: { thicknessNm: res.thicknessNm, mse: res.mse }, gain, userChosen: true, offer },
    };
    // ± with every freed node in the Jacobian (never a result with the old ± on new numbers)
    next.uncertainty = u;
    // offered, not adopted: the result on screen is the normal one, untouched
    return { ...res, seconds: secs, longwave: { adopted: false, other, gain, offer, alt: next } };
  } catch (e) {
    if (e instanceof LsqStopped) return res;
    return res;
  }
}
