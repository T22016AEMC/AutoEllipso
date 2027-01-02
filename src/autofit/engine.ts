/**
 * Unified auto-fit: Cauchy on the transparent region → B-spline n, k expanded long → short wavelength → all free.
 * No start values from the user, no instrument choice, no transparent/absorbing choice, nothing that favours k = 0.
 *
 * Order of work
 *  1. Cauchy (transparent region; if its MSE is clearly too large, the region is moved to longer wavelengths).
 *  2. B-spline with window 10 nm / 0.05 eV; while MSE ≥ 3 also 5 nm, 20 nm, 0.07 eV, 0.1 eV — lowest MSE wins.
 *  3. Optional 入射角偏移（Angle Offset）: 1-D search over a common offset.
 *  4. Reliability: Kramers–Kronig consistency (candidates from other settings, a global start from the Cauchy curve and
 *     refits on the finest grid are compared; the KK-consistent one with the lowest MSE is kept), n jumps, thickness
 *     alternatives, MSE level, transparent-region assumption.
 */
import { CAUCHY_A_BOUNDS, CauchyResult, fitCauchy } from './cauchy';
import { psiDeltaFromNcs } from './kernel';
import { HC, Problem } from './problem';
import { KkCheck, kkDeviation, maxJump } from './reliability';
import { runSpline, splineAt, SplineRun, Stopped } from './spline';
import { fminbound } from './fminbound';
import { findPeaks } from './peaks';
import { runAbsorbingScan } from './absorbScan';
import { AutofitOptions, AutofitProgress, AutofitResult, AutofitWarning, DEFAULT_OPTIONS, PsiDeltaPoint } from './types';

export const SETTINGS: readonly (readonly [number, number])[] = [[10, 0.05], [5, 0.05], [20, 0.05], [10, 0.07], [10, 0.1]];
/** Thresholds (documented in the report; not tuned on any one sample). */
export const LIMITS = {
  goodMse: 3,          // below this the setting loop stops (prototype)
  poorMse: 10,         // MSE above this: "fit poor"
  cauchyPoorMse: 10,   // Cauchy MSE above this: transparent-region assumption doubtful
  kkMaxDevN: 0.03,     // KK deviation (in n) above this: n and k not consistent
  jumpPer10meV: 0.06,  // |Δn| per 0.01 eV above this: n jumps
  thicknessRel: 0.03,  // alternatives differing more than this are "different thicknesses"
  closeMseRatio: 1.25, // an alternative within this MSE ratio is "close"
};

export const NO_TRANSPARENT_MESSAGE = '找不到透明波段，此膜可能全波段吸收，膜厚無法只靠這份光譜決定。';
const atBound = (c: CauchyResult) => c.A <= CAUCHY_A_BOUNDS[0] + 1e-3 || c.A >= CAUCHY_A_BOUNDS[1] - 1e-3;
const cauchyBad = (c: CauchyResult) => c.mse > LIMITS.cauchyPoorMse || atBound(c);

export interface Hooks {
  onProgress?: (p: AutofitProgress) => void; shouldStop?: () => boolean;
  /** Single film, thickness free, no transparent region: scan the thickness instead of assuming k = 0 (absorbScan.ts). Set by runAutofit; a direct autofit() call keeps the old behaviour. */
  absorbingScan?: boolean;
  /** Called with a complete result (± attached) before a further step that may be stopped: stopping that step keeps this result. */
  onPartial?: (r: AutofitResult) => void;
}

interface Candidate { run: SplineRun; source: string; kk: KkCheck }

/** Thin film: below this Cauchy thickness (nm) the angle offset is looked for before anything is judged by the MSE (engine step 3). */
export const THIN_ANGLE_NM = 20;

/** thinAngle false: without the thin-film angle search (used when that search did not improve the fit). */
export function autofit(points: readonly PsiDeltaPoint[], options: Partial<AutofitOptions> = {}, hooks: Hooks = {}, thinAngle = true): AutofitResult {
  const t0 = Date.now();
  const opt: AutofitOptions = { ...DEFAULT_OPTIONS, ...options };
  const progress = (stage: string, fraction: number) => hooks.onProgress?.({ stage, fraction });
  const stop = () => { if (hooks.shouldStop?.()) throw new Stopped(); };
  const P = new Problem(points, opt);
  const warnings: AutofitWarning[] = [];
  const notes: string[] = [];
  const wMax = P.wl[P.wl.length - 1], wMin = P.wl[0];

  // ── 1. Cauchy, transparent region check ──
  progress('初始值（Cauchy，透明波段）', 0.02);
  let tr = opt.transparentMinNm;
  const fixedD = opt.fixedThicknessNm && opt.fixedThicknessNm > 0 ? opt.fixedThicknessNm : null;
  const dBounds = opt.thicknessBoundsNm ?? undefined;
  const cauchyFit = (t: number) => fitCauchy(P, t, opt.thicknessMinNm, opt.thicknessMaxNm, fixedD, dBounds);
  let cauchy0 = cauchyFit(tr);
  if (!cauchy0) throw new Error(`擬合範圍內 ≥ ${tr} nm 的資料太少，無法做初始值（Cauchy）擬合。請在「擬合設定」調整透明波段下限或擬合波長。`);
  let thicknessUndetermined = false, fullBand = false;
  // Thin film with 入射角偏移 on: a small angle error alone gives a wrong n with a low MSE, or makes the transparent region look absorbing.
  // Scan the angle with the Cauchy step first; only the angle of a sound Cauchy fit counts.
  let thinShift: number | null = null;
  if (thinAngle && opt.fitAoiShift && cauchy0.thicknessNm < THIN_ANGLE_NM) {
    let low = Infinity;
    for (let i = -12; i <= 12; i++) {
      stop();
      P.setShift(i * 0.05);
      const c = cauchyFit(tr)!;
      if (!cauchyBad(c) && c.thicknessNm < THIN_ANGLE_NM && c.mse < low) { low = c.mse; thinShift = i * 0.05; }
    }
    P.setShift(0);
  }
  const poorStart = cauchyBad(cauchy0);
  if (poorStart && thinShift === null) {
    const first = cauchy0;
    let fixed = false;
    for (const step of [100, 250, 500]) {
      const t2 = opt.transparentMinNm + step;
      if (wMax - t2 < 150) break;
      stop();
      const c = cauchyFit(t2);
      if (!c || c.nObs < 40) break;
      if (!cauchyBad(c)) { cauchy0 = c; tr = t2; fixed = true; break; }
    }
    const why = `≥ ${opt.transparentMinNm} nm 的初始值（Cauchy）MSE ${first.mse.toFixed(1)}${atBound(first) ? `、A = ${first.A.toFixed(3)} 停在範圍邊界` : ''}`;
    if (fixed) notes.push(`${why}，透明波段已自動改為 ≥ ${tr} nm（初始值（Cauchy）MSE ${cauchy0.mse.toFixed(1)}）。`);
    else if (fixedD) {
      // known thickness: no transparent region is needed, k is free at every wavelength
      cauchy0 = first; tr = wMax + 1; fullBand = !!hooks.absorbingScan;
      notes.push(`${why}，改用更長波長仍不成立；已使用固定膜厚 ${+fixedD.toFixed(3)} nm，所有波長的 k 都放開。`);
    } else if (hooks.absorbingScan) {
      // the transparent region is only a way to find a start: scan the thickness instead (absorbScan.ts)
      return runAbsorbingScan(P, opt, hooks, { t0, notes: [...notes, `${why}，改用更長波長（最多 +500 nm）仍不成立。`] });
    } else {
      cauchy0 = first; thicknessUndetermined = true;
      warnings.push({ code: 'transparent', message: NO_TRANSPARENT_MESSAGE, detail: `${why}，改用更長波長（最多 +500 nm）仍不成立。下方膜厚與 n/k 只是在此假設下的數值，不能當成結果。若已知膜厚，請在層結構填預計膜厚並把容許 ± 設為 0（固定膜厚）。若有兩層以上，請在上方加入層。` });
    }
  }
  const cauchyCache = new Map<number, CauchyResult>([[0, cauchy0]]);
  const cauchyAt = (sh: number): CauchyResult => {
    const key = Math.round(sh * 1e9) / 1e9;
    let c = cauchyCache.get(key);
    if (!c) { P.setShift(sh); c = cauchyFit(tr)!; cauchyCache.set(key, c); }
    return c;
  };
  const settings = opt.nodeSpacingEv ? [[10, opt.nodeSpacingEv], [5, opt.nodeSpacingEv], [20, opt.nodeSpacingEv]] as const : SETTINGS;
  const run = (sh: number, win: number, dE: number, start?: Parameters<typeof runSpline>[2]['start'], c?: CauchyResult): SplineRun => {
    stop();
    const cc = c ?? cauchyAt(sh);
    P.setShift(sh);
    return runSpline(P, cc, { dE, window: win, transparentMinNm: tr, shouldStop: hooks.shouldStop, start, fixedThickness: !!fixedD, dBounds });
  };
  const bestOf = (sh: number, full: boolean, all?: SplineRun[]): SplineRun => {
    let o: SplineRun | null = null;
    for (const [win, dE] of full ? settings : settings.slice(0, 1)) {
      const r = run(sh, win, dE);
      all?.push(r);
      if (!o || r.mse < o.mse) o = r;
      if (o.mse < LIMITS.goodMse) break;
    }
    return o!;
  };

  // ── 2. B-spline ──
  progress('B-spline', 0.15);
  let runs: SplineRun[] = [];
  let best = bestOf(0, true, runs);
  let shift = 0;

  // ── 3. 入射角偏移（Angle Offset） ──
  if (thinShift !== null) {
    progress('入射角偏移（Angle Offset）', 0.3);
    const x = fminbound(s => bestOf(s, false).mse, thinShift - 0.05, thinShift + 0.05, 0.001, 16);
    const qRuns: SplineRun[] = [];
    const q = bestOf(x, true, qRuns);
    // with a bare wafer the substrate, the instrument's residual and most of the angle are known: what is left is noise, any improvement counts
    if (q.mse < (opt.baseShiftDeg !== undefined ? 1 : 0.8) * best.mse) { best = q; shift = x; runs = qRuns; }
    else if (poorStart || best.mse >= 1.5) return autofit(points, options, hooks, false);
  } else if (opt.fitAoiShift) {
    // always looked for when it is on: a thicker film's MSE can stay below 1.5 with a wrong angle. There a good fit leaves less to gain, so 5 % is
    // enough; a poor fit has model errors that an angle can partly hide, so it must gain 20 %.
    progress('入射角偏移（Angle Offset）', 0.3);
    let g = 0, gm = Infinity;
    for (let x = -0.6; x <= 0.6 + 1e-9; x += 0.2) { const m = bestOf(x, false).mse; if (m < gm) { gm = m; g = x; } }
    const x = fminbound(s => bestOf(s, false).mse, g - 0.2, g + 0.2, 0.01, 10);
    const qRuns: SplineRun[] = [];
    const q = bestOf(x, true, qRuns);
    if (q.mse < (best.mse < 1.5 ? 0.95 : 0.8) * best.mse) { best = q; shift = x; runs = qRuns; }
  }
  P.setShift(shift);
  const cauchy = cauchyAt(shift);

  // ── 4. candidates and KK ──
  progress('可靠度檢查', 0.6);
  const kkOf = (r: SplineRun) => kkDeviation(P.E, r.nOnGrid, r.kOnGrid);
  const cands: Candidate[] = runs.map(r => ({ run: r, source: `視窗 ${r.window} nm／節點 ${r.dE} eV`, kk: kkOf(r) }));
  const pick = (): Candidate => cands.reduce((a, b) => (b.run.mse < a.run.mse ? b : a));
  let chosen = pick();
  const consistent = (c: Candidate) => !c.kk.checked || c.kk.maxDevN <= LIMITS.kkMaxDevN;
  const dE0 = settings[0][1];
  const addCandidate = (r: SplineRun, source: string): Candidate => { const c = { run: r, source, kk: kkOf(r) }; cands.push(c); return c; };
  const fromRun = (r: SplineRun) => ({ n: (E: number) => splineAt(r.grid, r.n, E), k: (E: number) => splineAt(r.grid, r.k, E), d: r.d });
  if (!thicknessUndetermined && (!consistent(chosen) || chosen.run.mse >= LIMITS.goodMse)) {
    // more starting points: every setting, a global start from the Cauchy curve, refits on the finest grid
    for (const [win, dE] of settings) if (!cands.some(c => c.run.window === win && c.run.dE === dE && c.source.startsWith('視窗'))) addCandidate(run(shift, win, dE), `視窗 ${win} nm／節點 ${dE} eV`);
    const cauchyCurve = { n: (E: number) => { const x2 = (1000 / (HC / E)) ** 2; return cauchy.A + cauchy.B * x2 + cauchy.C * x2 * x2; }, k: () => 0, d: cauchy.thicknessNm };
    addCandidate(run(shift, 10, dE0, cauchyCurve), '初始值（Cauchy）曲線直接全域擬合');
    for (const c of [...cands]) if (consistent(c) && c.run.dE !== dE0) addCandidate(run(shift, 10, dE0, fromRun(c.run)), `${c.source} → 節點 ${dE0} eV 重擬合`);
  }
  // thickness alternatives from the Cauchy step
  const dRef = chosen.run.d;
  const alts = fixedD || thicknessUndetermined ? [] : cauchy.fits.slice(1).filter(f => f.S < 4 * cauchy.fits[0].S);
  const seenD: number[] = [cauchy.thicknessNm];
  for (const f of alts) {
    if (seenD.some(d => Math.abs(f.x[0] - d) <= LIMITS.thicknessRel * d)) continue;
    seenD.push(f.x[0]);
    if (seenD.length > 4) break;
    const c2: CauchyResult = { ...cauchy, thicknessNm: f.x[0], A: f.x[1], B: f.x[2], C: f.x[3] };
    addCandidate(run(shift, settings[0][0], dE0, undefined, c2), `初始值（Cauchy）候選膜厚 ${f.x[0].toFixed(1)} nm`);
  }
  progress('選擇結果', 0.85);
  const mseMin = Math.min(...cands.map(c => c.run.mse));
  const okKk = cands.filter(consistent);
  const minAll = pick();
  if (okKk.length) {
    const bestKk = okKk.reduce((a, b) => (b.run.mse < a.run.mse ? b : a));
    chosen = bestKk.run.mse <= Math.max(3 * mseMin, mseMin + 3) ? bestKk : minAll;
  } else chosen = minAll;
  const r = chosen.run;

  // ── 5. warnings ──
  if (!consistent(chosen)) warnings.push({ code: 'kk', message: 'n/k 可能不唯一，建議增加角度。', detail: `n 與 k 不符合 Kramers–Kronig 關係（偏差最大 ${chosen.kk.maxDevN.toFixed(3)}，門檻 ${LIMITS.kkMaxDevN}）。` });
  const jump = maxJump(P.E, r.nOnGrid);
  if (jump > LIMITS.jumpPer10meV) warnings.push({ code: 'jump', message: `n 在相鄰波長突然跳動（每 0.01 eV 變化 ${jump.toFixed(3)}），n/k 可能不可靠。` });
  const closeAlt = cands.filter(c => c !== chosen && consistent(c) && Math.abs(c.run.d - r.d) > LIMITS.thicknessRel * r.d && c.run.mse <= LIMITS.closeMseRatio * r.mse);
  if (closeAlt.length) {
    const list = [...new Map(closeAlt.map(c => [Math.round(c.run.d), c])).values()].sort((a, b) => a.run.mse - b.run.mse);
    warnings.push({ code: 'thickness', message: `膜厚可能不唯一：${list.map(c => `${c.run.d.toFixed(1)} nm（MSE ${c.run.mse.toFixed(2)}）`).join('、')} 與結果 ${r.d.toFixed(1)} nm（MSE ${r.mse.toFixed(2)}）接近。` });
  }
  if (r.mse > LIMITS.poorMse) warnings.push({ code: 'mse', message: `擬合不佳（MSE ${r.mse.toFixed(1)}），結果不可直接使用。` });

  // ── 6. result ──
  const calc = new Float64Array(3);
  const resultPoints = P.source.map((p, o) => {
    const w = P.obsW[o];
    P.point(o, r.nOnGrid[w], r.kOnGrid[w], r.d, calc, 0);
    const m = psiDeltaFromNcs(calc[0], calc[1], calc[2]);
    let dc = m.delta;
    // show Δ on the same 360° branch as the measurement
    while (dc - p.deltaDeg > 180) dc -= 360;
    while (p.deltaDeg - dc > 180) dc += 360;
    return { wavelengthNm: p.wavelengthNm, aoiDeg: p.aoiDeg, psiExp: p.psiDeg, deltaExp: p.deltaDeg, psiCalc: m.psi, deltaCalc: dc };
  });
  const kk = chosen.kk;
  if (!kk.checked) notes.push('擬合波長範圍太窄（扣除兩端後不到 0.1 eV），沒有做 Kramers–Kronig 檢查，n/k 是否唯一無法由此確認。');
  progress('完成', 1);
  return {
    thicknessNm: r.d, thicknessUndetermined, thicknessFixed: !!fixedD, mse: r.mse, aoiShiftDeg: shift,
    wavelengthNm: Array.from(P.wl), n: Array.from(r.nOnGrid), k: Array.from(r.kOnGrid),
    peaks: findPeaks(r, wMin, wMax),
    spline: { e0: r.grid.e0, h: r.grid.h, nCoef: Array.from(r.n), kCoef: Array.from(r.k), eMin: HC / wMax, eMax: HC / wMin },
    cauchy: { thicknessNm: cauchy.thicknessNm, A: cauchy.A, B: cauchy.B, C: cauchy.C, mse: cauchy.mse, transparentMinNm: tr },
    points: resultPoints,
    settings: { windowNm: r.window, nodeSpacingEv: r.dE },
    nodes: r.grid.K,
    candidates: cands.map(c => ({ thicknessNm: c.run.d, mse: c.run.mse, kkDev: c.kk.maxDevN, peakK: Math.max(0, ...c.run.kOnGrid), source: c.source })),
    kk: { maxDevN: kk.maxDevN, rmsDevN: kk.rmsDevN, consistent: consistent(chosen), checked: kk.checked },
    maxJumpN: jump,
    warnings, notes, seconds: (Date.now() - t0) / 1000, options: opt,
    ...(fullBand ? { fullBandAbsorbing: true } : {}),
  };
}
