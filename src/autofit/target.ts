/**
 * Entry point of the auto-fit with target model, expected thickness and layer structure.
 *
 * - Default (target model 「自動」, one film, no expected thickness): exactly engine.autofit — results unchanged.
 * - One film with an expected thickness: the same engine, thickness kept inside expected ± tolerance (0 % = fixed).
 * - Target model Cauchy: A, B, C on the transparent region only, k = 0.
 * - Target model Gen-Osc: B-spline first, then oscillators (genosc.ts); the B-spline result is kept for comparison.
 * - Two or more layers (or one layer of a given type): multi-start multi-layer fit (stack.ts).
 */
import { CAUCHY_A_BOUNDS, cauchyN, CauchyResult, fitCauchy } from './cauchy';
import { nkOfEps, OSC_LABEL } from './dispersion';
import { autofit, Hooks, LIMITS, NO_TRANSPARENT_MESSAGE } from './engine';
import { AbsorbingFitter, RANGE_DECIDES } from './absorbScan';
import { fitGenOsc, GENOSC_LOOKAHEAD, GENOSC_MAX, GENOSC_MIN_GAIN, oscillatorTable } from './genosc';
import { fitGenOscAbsorbing } from './genoscAbsorb';
import { psiDeltaFromNcs } from './kernel';
import { findPeaksFn } from './peaks';
import { HC, Problem } from './problem';
import { checkLayers, emaxOf, fitStack, freeAbsorbing, NONUNIQUE_MSE_RATIO, StackLayerPlan } from './stack';
import { fitStackOsc, OscEnd } from './stackOsc';
import { KK_SPACINGS_EV, runKkSpline } from './kkSpline';
import { ABSORBING, genOscTable, isOscModel, MODEL_LABEL, modelOfLayer, registryTable, stackModelLabel } from './layerModels';
import { boundedLsq } from './lsq';
import { kkDeviation } from './reliability';
import { attachUncertainty, stackUncertainty } from './uncertaintyAuto';
import { longwaveApplies, longwaveControl, withLongwaveCheck } from './longwave';
import { refitStack, roughReport, roughUnsupported, withSurfaceRoughness } from './roughAuto';
import { kkUncertainty, WithShift } from './uncertaintySpline';
import { runThinFilm } from './thinFilm';
import { prepareBlankBase } from './blankBase';
import { fminbound } from './fminbound';
import { Layered } from './layered';
import {
  AutofitOptions, AutofitResult, AutofitWarning, DEFAULT_LAYER, DEFAULT_OPTIONS, LayerFit, LayerSpec, ModelKey, ParamSpec, Peak, PsiDeltaPoint, StackLayerResult, StackSolution, unusableReason,
} from './types';

export const BOUND_MESSAGE = '膜厚停在你設定的範圍邊界，實際值可能在範圍外。';
export const NONUNIQUE_MESSAGE = '膜厚無法唯一決定，請提供其中一層的膜厚或折射率。';
export const PEAK_DIFF_LIMIT = 0.05;
export const CAUCHY_ABSORBS_MESSAGE = '這片膜在這段波長有吸收，請改選 B-Spline 或 Gaussian 等模型。';

const LAYER_KIND_LABEL = { cauchy: '透明', absorbing: '有吸收', nk: '已知 n/k' } as const;
const mainPeak = (p: Peak[]): Peak | null => (p.length ? p.reduce((a, b) => (b.k > a.k ? b : a)) : null);
const onBound = (v: number, lo: number, hi: number) => hi > lo && (Math.abs(v - lo) <= 1e-6 * Math.max(1, Math.abs(lo)) || Math.abs(v - hi) <= 1e-6 * Math.max(1, Math.abs(hi)));

/** Expected thickness ± tolerance of a single film → engine options. */
export function rangeOptions(l: LayerSpec): Partial<AutofitOptions> & { range: { lo: number; hi: number } | null } {
  if (l.rangeNm) {
    const [lo, hi] = l.rangeNm;
    if (!(lo > 0 && hi >= lo)) throw new Error('膜厚範圍要是 0 < 下限 ≤ 上限。');
    if (hi === lo) return { fixedThicknessNm: lo, range: null };
    return { thicknessMinNm: lo, thicknessMaxNm: hi, thicknessBoundsNm: [lo, hi], range: { lo, hi } };
  }
  if (l.expectedNm === null || l.tolPct === null) return { range: null };
  if (!(l.expectedNm > 0)) throw new Error('預計膜厚要大於 0。');
  if (l.tolPct === 0) return { fixedThicknessNm: l.expectedNm, range: null };
  const t = l.tolPct / 100, lo = l.expectedNm * (1 - t), hi = l.expectedNm * (1 + t);
  return { thicknessMinNm: lo, thicknessMaxNm: hi, thicknessBoundsNm: [lo, hi], range: { lo, hi } };
}

export function runAutofit(points: readonly PsiDeltaPoint[], options: Partial<AutofitOptions> = {}, hooksIn: Hooks = {}): AutofitResult {
  // ultra-thin film mode has its own model; none of the checks below (long wave, thickness scan, ±) applies to it
  if (options.thinFilm) return runThinFilm(points, options, hooksIn);
  if (options.blankBase) {
    hooksIn.onProgress?.({ stage: '空白片基材', fraction: 0.01 });
    const b = prepareBlankBase(points, options, hooksIn), partial = hooksIn.onPartial;
    return b.finish(runAutofit(b.points, b.options, partial ? { ...hooksIn, onPartial: r => partial(b.finish(r)) } : hooksIn));
  }
  let res = runAutofitCore(points, options, hooksIn);
  if (options.surfaceRoughness) res = withSurfaceRoughness(points, res, hooksIn);   // the single-film results; a stack result got its roughness layer inside runStack
  else if (longwaveControl.enabled && longwaveApplies(res)) {
    // plain B-spline only: is the film transparent at long wavelengths? (longwave.ts) The normal result is complete first and handed out,
    // so that stopping the check keeps it.
    attachUncertainty(res, points);
    hooksIn.onPartial?.(res);
    res = withLongwaveCheck(points, res, hooksIn);
  }
  attachUncertainty(res, points);   // ± after the fit; a failure there leaves the result as it is
  return res;
}

function runAutofitCore(points: readonly PsiDeltaPoint[], options: Partial<AutofitOptions> = {}, hooksIn: Hooks = {}): AutofitResult {
  const layers = options.layers?.length ? options.layers : [DEFAULT_LAYER];
  // a film that absorbs over the whole range gets the thickness scan (absorbScan.ts) on the main page's layers (a model is chosen);
  // the old layer description (no model) keeps its old behaviour
  if (layers.some(l => l.model !== undefined)) return runMain(points, options, layers, { ...hooksIn, absorbingScan: true });
  return runLegacy(points, options, layers, hooksIn);
}

function runLegacy(points: readonly PsiDeltaPoint[], options: Partial<AutofitOptions>, layers: LayerSpec[], hooks: Hooks, attach = false): AutofitResult {
  const target = options.targetModel ?? 'auto';
  const single = layers.length === 1 && layers[0].kind === 'film';
  if (single && target === 'auto' && layers[0].expectedNm === null && !layers[0].rangeNm && !options.kkSpline) return autofit(points, options, hooks);
  checkLayers(layers);
  if (options.fixedThicknessNm && layers.some(l => l.expectedNm !== null)) throw new Error('「固定膜厚」與預計膜厚不得同時設定：請只在層結構填預計膜厚，容許 ± 填 0。');
  if (!single) return runStack(points, options, layers, hooks);
  const { range, ...ro } = rangeOptions(layers[0]);
  const opts: Partial<AutofitOptions> = { ...options, ...ro };
  if (target === 'cauchy') return runCauchy(points, opts, range, hooks);
  const base = autofit(points, opts, hooks);
  const res: AutofitResult = target === 'genosc' ? runGenOsc(points, opts, base, range, hooks, attach) : options.kkSpline && !base.scan ? runKk(points, opts, base, range, hooks) : { ...base, model: 'bspline' };
  res.options = { ...base.options, ...options };
  if (attach && !res.layerFits) res.layerFits = [{ model: 'auto', thicknessNm: res.thicknessNm, thicknessFixed: res.thicknessFixed, thicknessRange: range ? [range.lo, range.hi] : [opts.thicknessMinNm ?? DEFAULT_OPTIONS.thicknessMinNm, opts.thicknessMaxNm ?? DEFAULT_OPTIONS.thicknessMaxNm], params: [] }];
  if (range) {
    const atBound = onBound(res.thicknessNm, range.lo, range.hi);
    res.thicknessRange = { ...range, atBound };
    if (res.scan) res.notes.push(`${RANGE_DECIDES}（${range.lo.toFixed(2)}–${range.hi.toFixed(2)} nm 內最符合的膜厚）；這是在你填的範圍內的結果，不是只靠光譜決定的。`);
    if (atBound) res.warnings.push({ code: 'bound', message: BOUND_MESSAGE, detail: `範圍 ${range.lo.toFixed(2)}–${range.hi.toFixed(2)} nm，結果 ${res.thicknessNm.toFixed(2)} nm。` });
  } else res.thicknessRange = null;
  return res;
}

// ── Cauchy target ──
function runCauchy(points: readonly PsiDeltaPoint[], options: Partial<AutofitOptions>, range: { lo: number; hi: number } | null, hooks: Hooks): AutofitResult {
  const t0 = Date.now();
  const opt: AutofitOptions = { ...DEFAULT_OPTIONS, ...options };
  hooks.onProgress?.({ stage: '初始值（Cauchy，透明波段）', fraction: 0.1 });
  const P = new Problem(points, opt);
  const fixedD = opt.fixedThicknessNm && opt.fixedThicknessNm > 0 ? opt.fixedThicknessNm : null;
  const fit = (t: number) => fitCauchy(P, t, opt.thicknessMinNm, opt.thicknessMaxNm, fixedD, opt.thicknessBoundsNm ?? undefined);
  const wMax = P.wl[P.wl.length - 1];
  const warnings: AutofitWarning[] = [], notes: string[] = [];
  const bad = (c: CauchyResult) => c.mse > LIMITS.cauchyPoorMse || c.A <= CAUCHY_A_BOUNDS[0] + 1e-3 || c.A >= CAUCHY_A_BOUNDS[1] - 1e-3;
  let tr = opt.transparentMinNm, c = fit(tr);
  if (!c) throw new Error(`擬合範圍內 ≥ ${tr} nm 的資料太少，無法做初始值（Cauchy）擬合。請在「擬合設定」調整透明波段下限或擬合波長。`);
  // 入射角偏移: always looked for when it is on (a wrong angle does not have to show in the MSE); taken when the fit clearly improves
  let shift = 0;
  if (opt.fitAoiShift) {
    const c0 = c;
    const at = (x: number): CauchyResult => { P.setShift(x); return fit(tr)!; };
    let g = 0, low = Infinity;
    for (let i = -12; i <= 12; i++) { if (hooks.shouldStop?.()) break; const q = at(i * 0.05); if (!bad(q) && q.mse < low) { low = q.mse; g = i * 0.05; } }
    if (low < Infinity) {
      const x = fminbound(s => at(s).mse, g - 0.05, g + 0.05, 0.001, 16), q = at(x);
      if (!bad(q) && (opt.baseShiftDeg !== undefined ? q.mse < c0.mse : bad(c0) || q.mse < 0.8 * c0.mse)) { c = q; shift = x; }
    }
    P.setShift(shift);
  }
  let undetermined = false;
  if (bad(c)) {
    const first = c;
    let ok = false;
    for (const step of [100, 250, 500]) {
      const t2 = opt.transparentMinNm + step;
      if (wMax - t2 < 150) break;
      if (hooks.shouldStop?.()) break;
      const c2 = fit(t2);
      if (!c2 || c2.nObs < 40) break;
      if (!bad(c2)) { c = c2; tr = t2; ok = true; break; }
    }
    if (ok) notes.push(`≥ ${opt.transparentMinNm} nm 的初始值（Cauchy）MSE ${first.mse.toFixed(1)}，透明波段已自動改為 ≥ ${tr} nm。`);
    else {
      c = first;
      if (!fixedD) { undetermined = true; warnings.push({ code: 'transparent', message: CAUCHY_ABSORBS_MESSAGE, detail: `初始值（Cauchy）MSE ${first.mse.toFixed(1)}，改用更長波長仍不成立；Cauchy只描述透明波段（k = 0），不適合這片膜。` }); }
    }
  }
  if (c.mse > LIMITS.poorMse && !undetermined) warnings.push({ code: 'mse', message: `擬合不佳（MSE ${c.mse.toFixed(1)}），結果不可直接使用。` });
  const sel = [...P.wl].map((w, i) => [w, i] as const).filter(([w]) => w >= tr);
  const calc = new Float64Array(3);
  const pts = P.source.map((p, o) => ({ p, o })).filter(({ o }) => P.wl[P.obsW[o]] >= tr).map(({ p, o }) => {
    P.point(o, cauchyN(c!, P.wl[P.obsW[o]]), 0, c!.thicknessNm, calc, 0);
    const m = psiDeltaFromNcs(calc[0], calc[1], calc[2]);
    let dc = m.delta; while (dc - p.deltaDeg > 180) dc -= 360; while (p.deltaDeg - dc > 180) dc += 360;
    return { wavelengthNm: p.wavelengthNm, aoiDeg: p.aoiDeg, psiExp: p.psiDeg, deltaExp: p.deltaDeg, psiCalc: m.psi, deltaCalc: dc };
  });
  const res: AutofitResult = {
    model: 'cauchy', thicknessNm: c.thicknessNm, thicknessUndetermined: undetermined, thicknessFixed: !!fixedD, mse: c.mse, aoiShiftDeg: shift,
    wavelengthNm: sel.map(([w]) => w), n: sel.map(([w]) => cauchyN(c!, w)), k: sel.map(() => 0), peaks: [],
    cauchy: { thicknessNm: c.thicknessNm, A: c.A, B: c.B, C: c.C, mse: c.mse, transparentMinNm: tr },
    cauchyRangeNm: [sel[0][0], sel[sel.length - 1][0]],
    points: pts, candidates: c.fits.slice(0, 8).map(f => ({ thicknessNm: f.x[0], mse: 1000 * Math.sqrt(f.S / Math.max(1, 3 * c!.nObs - 4)), kkDev: 0, peakK: 0, source: '初始值（Cauchy）候選' })),
    kk: { maxDevN: 0, rmsDevN: 0, consistent: true, checked: false }, maxJumpN: 0,
    warnings, notes: [...notes, `只用 ${sel[0][0].toFixed(1)}–${sel[sel.length - 1][0].toFixed(1)} nm（透明波段）擬合，k 固定為 0；其他波長不在結果內。`],
    seconds: (Date.now() - t0) / 1000, options: { ...opt, ...options },
  };
  res.thicknessRange = range ? { ...range, atBound: onBound(c.thicknessNm, range.lo, range.hi) } : null;
  if (res.thicknessRange?.atBound) warnings.push({ code: 'bound', message: BOUND_MESSAGE, detail: `範圍 ${range!.lo.toFixed(2)}–${range!.hi.toFixed(2)} nm，結果 ${c.thicknessNm.toFixed(2)} nm。` });
  return res;
}

// ── Gen-Osc ──
function runGenOsc(points: readonly PsiDeltaPoint[], options: Partial<AutofitOptions>, base: AutofitResult, range: { lo: number; hi: number } | null, hooks: Hooks, attach = false): AutofitResult {
  const t0 = Date.now();
  const opt: AutofitOptions = { ...DEFAULT_OPTIONS, ...options };
  const go = opt.genosc ?? { kind: 'gaussian', count: null };
  if (go.count !== null && !(Number.isInteger(go.count) && go.count >= 1 && go.count <= GENOSC_MAX)) throw new Error(`振子個數要是 1–${GENOSC_MAX} 的整數。`);
  const P = new Problem(points, opt);
  P.setShift(base.aoiShiftDeg);
  const fixedD = opt.fixedThicknessNm && opt.fixedThicknessNm > 0 ? opt.fixedThicknessNm : null;
  // A film that absorbs over the whole range (thickness scanned, or fixed with no transparent region): start from the KK B-spline
  // with Drude terms and use the wider Gen-Osc fit (genoscAbsorb.ts). Every other film: genosc.ts, unchanged.
  const absorbing = !!(base.scan || base.fullBandAbsorbing);
  let ref = { thicknessNm: base.thicknessNm, mse: base.mse, peaks: base.peaks };
  let startNk: { n: ArrayLike<number>; k: ArrayLike<number> } = base;
  const absorbNotes: string[] = [];
  if (base.fullBandAbsorbing && !base.scan) {
    hooks.onProgress?.({ stage: 'KK B-spline（固定膜厚，所有波長）', fraction: 0.15 });
    const kk = new AbsorbingFitter(P, opt, hooks).fitFixed(fixedD!).best;
    ref = { thicknessNm: fixedD!, mse: kk.mse, peaks: findPeaksFn(kk.kAt, P.wl[0], P.wl[P.wl.length - 1]) };
    startNk = kk;
    absorbNotes.push(`固定膜厚 ${fixedD} nm、找不到透明波段：Gen-Osc 的起點改用 KK 一致的 B-spline（所有波長的 n、k 放開，MSE ${kk.mse.toFixed(3)}），不用 k = 0 的結果。`);
  }
  if (absorbing) absorbNotes.push('Gen-Osc 先在固定膜厚下只對 KK B-spline 的 ε 逐個加振子（每次試多組中心與寬度，取最好的），再擬合 Ψ/Δ；振子與極點的界線比一般 Gen-Osc 寬。');
  const onStep = (k: number, mse: number) => hooks.onProgress?.({ stage: `Gen-Osc（${OSC_LABEL[go.kind]}）${k} 個振子，MSE ${mse.toFixed(2)}`, fraction: Math.min(0.95, 0.4 + 0.055 * k) });
  let run = absorbing
    ? fitGenOscAbsorbing(P, { n: startNk.n, k: startNk.k, d: ref.thicknessNm, mse: ref.mse }, { kind: go.kind, count: go.count, dBounds: range ? [range.lo, range.hi] : null, fixedD, shouldStop: hooks.shouldStop, onStep })
    : fitGenOsc(P, { n: base.n, k: base.k, d: base.thicknessNm }, { kind: go.kind, count: go.count, dBounds: range ? [range.lo, range.hi] : null, fixedD, shouldStop: hooks.shouldStop, onStep });
  // automatic count that stopped on a poor fit: the refit of a low count can pull the next ones into a wrong minimum. Try again with every
  // count starting from the fit to the B-spline ε of the previous one, and keep the better of the two. Good fits never get here.
  if (!absorbing && go.count === null && run.steps[run.chosen].mse > LIMITS.poorMse) {
    const again = fitGenOsc(P, { n: base.n, k: base.k, d: base.thicknessNm }, { kind: go.kind, count: null, dBounds: range ? [range.lo, range.hi] : null, fixedD, shouldStop: hooks.shouldStop, onStep, chain: 'eps' });
    if (again.steps[again.chosen].mse < run.steps[run.chosen].mse) run = again;
  }
  const kAtOf = (L: Layered, x: Float64Array) => (wl: number) => { const re = new Float64Array(1), im = new Float64Array(1); L.layers[0].model.eval([HC / wl], x.subarray(1), re, im); return nkOfEps(re[0], im[0])[1]; };
  const wMin = P.wl[0], wMax = P.wl[P.wl.length - 1];
  const steps = run.steps.map(s => ({ count: s.count, thicknessNm: s.d, mse: s.mse, peak: mainPeak(findPeaksFn(kAtOf(s.layered, s.x), wMin, wMax)) }));
  const s = run.steps[run.chosen];
  const nk = s.layered.nkOf(s.x, 0);
  const peaks = findPeaksFn(kAtOf(s.layered, s.x), wMin, wMax);
  const warnings: AutofitWarning[] = base.warnings.filter(w => w.code === 'transparent' || w.code === 'thickness');
  const notes: string[] = [...base.notes, ...absorbNotes];
  const bMain = mainPeak(ref.peaks), gMain = mainPeak(peaks);
  if (bMain || gMain) {
    const dev = bMain && gMain ? gMain.k / bMain.k - 1 : Infinity;
    if (!(Math.abs(dev) <= PEAK_DIFF_LIMIT)) warnings.push({ code: 'peak', message: bMain && gMain
      ? `Gen-Osc 主要吸收峰高度與 B-spline 差 ${(dev * 100).toFixed(1)}%，可能有吸收峰被吃掉或多出，請比對兩者的 n/k。`
      : `Gen-Osc 與 B-spline 的吸收峰不一致（${bMain ? 'B-spline 有主要吸收峰、Gen-Osc 沒有' : 'Gen-Osc 有主要吸收峰、B-spline 沒有'}），請比對兩者的 n/k。`,
    detail: `Gen-Osc ${gMain ? `${gMain.wavelengthNm.toFixed(1)} nm／k ${gMain.k.toFixed(4)}` : '無主要吸收峰'}；B-spline ${bMain ? `${bMain.wavelengthNm.toFixed(1)} nm／k ${bMain.k.toFixed(4)}` : '無主要吸收峰'}；門檻 ${PEAK_DIFF_LIMIT * 100}%。` });
  }
  if (s.mse > LIMITS.poorMse) warnings.push({ code: 'mse', message: `擬合不佳（MSE ${s.mse.toFixed(1)}），結果不可直接使用。` });
  if (!fixedD && !range) {
    const lo = 0.7 * ref.thicknessNm, hi = 1.3 * ref.thicknessNm;
    if (onBound(s.d, lo, hi)) warnings.push({ code: 'bound', message: `Gen-Osc 膜厚停在 B-spline 膜厚 ±30% 的邊界（${s.d.toFixed(2)} nm），兩個模型差太多，結果不可靠。` });
  }
  if (run.reachedMax) {
    notes.push(`自動個數已加到上限 ${GENOSC_MAX} 個仍未停止（每次以 MSE 最低的個數為基準、再加 ${GENOSC_LOOKAHEAD} 個仍有 ${GENOSC_MIN_GAIN * 100}% 以上的改善）；採用 MSE 最低的 ${s.count} 個（MSE ${s.mse.toFixed(3)}）。`);
  } else if (go.count === null) {
    const tried = run.steps.slice(run.chosen + 1), best = tried.reduce((a, b) => (b.mse < a.mse ? b : a), tried[0]);
    notes.push(`自動個數：以 ${s.count} 個（MSE ${s.mse.toFixed(3)}）為基準，再加 ${tried.length} 個的最低 MSE 為 ${best.mse.toFixed(3)}，改善不到 ${GENOSC_MIN_GAIN * 100}%，結果用 ${s.count} 個。`);
  }
  const x = s.x;
  const layerFits: LayerFit[] | undefined = attach ? [{
    model: go.kind, thicknessNm: s.d, thicknessFixed: !!fixedD, thicknessRange: fixedD ? [fixedD, fixedD] : range ? [range.lo, range.hi] : [0.7 * ref.thicknessNm, 1.3 * ref.thicknessNm],
    oscCount: s.count, params: genOscTable(go.kind, s.count, Math.max(...P.E), x.subarray(1), absorbing ? 'absorbing' : 'single'),
  }] : undefined;
  return {
    ...base, model: 'genosc', ...(layerFits ? { layerFits } : {}), thicknessNm: s.d, thicknessFixed: !!fixedD, mse: s.mse,
    n: nk.n, k: nk.k, peaks, spline: undefined, points: s.layered.points(x),
    candidates: [], kk: { maxDevN: 0, rmsDevN: 0, consistent: true, checked: false }, maxJumpN: 0,
    warnings, notes,
    genosc: {
      kind: go.kind, auto: go.count === null, steps, count: s.count, reachedMax: run.reachedMax,
      poles: { epsInf: x[1], uvAmp: x[2], uvEnergyEv: x[3], irAmp: x[4] },
      oscillators: oscillatorTable(go.kind, x, s.count),
      bspline: { thicknessNm: ref.thicknessNm, mse: ref.mse, mainPeak: bMain },
    },
    seconds: base.seconds + (Date.now() - t0) / 1000,
  };
}

// ── multi-layer (and single layers of the main page that use a registry formula or the user's own settings) ──
interface SolItem { mse: number; x: Float64Array; L: Layered; plans: StackLayerPlan[]; count?: number; start?: number }
const planKind = (p: StackLayerPlan): StackLayerResult['kind'] => (!p.key ? p.spec.kind as StackLayerResult['kind'] : p.key === 'nk' ? 'nk' : ABSORBING.includes(p.key) ? 'absorbing' : 'cauchy');
const planName = (p: StackLayerPlan): string => p.spec.name ?? (p.key ? stackModelLabel(p.key) : LAYER_KIND_LABEL[p.spec.kind as keyof typeof LAYER_KIND_LABEL]);
const atLower = (v: number, lo: number, hi: number) => hi > lo && Math.abs(v - lo) <= 1e-6 * Math.max(1, Math.abs(lo));
const atUpper = (v: number, lo: number, hi: number) => hi > lo && Math.abs(v - hi) <= 1e-6 * Math.max(1, Math.abs(hi));

/** The fitted layer as the parameter table takes it back. Registry formulas keep the table's own bounds. */
function layerFitOf(it: SolItem, i: number, emax: number): LayerFit | undefined {
  const p = it.plans[i];
  if (!p.key) return undefined;
  const ml = it.L.layers[i], x = it.x, np = p.model.nParams;
  const d = x[ml.dIdx], vals = Array.from(x.subarray(ml.pOff, ml.pOff + np));
  const base = { model: p.key as ModelKey, thicknessNm: d, thicknessFixed: p.fixed, thicknessRange: [p.lo, p.hi] as [number, number] };
  if (isOscModel(p.key)) {
    const count = (p.ids?.length ?? 4) > 4 ? (p.ids!.length - 4) / (p.key === 'tauc-lorentz' ? 4 : 3) : 0;
    const table = genOscTable(p.key, count, emax, vals, 'stack');
    table.forEach((q, j) => { q.min = p.plb[j]; q.max = p.pub[j]; q.fit = p.pub[j] > p.plb[j]; });
    return { ...base, oscCount: count, params: table };
  }
  if (p.key === 'nk' || p.key === 'auto') return { ...base, params: [] };
  const table: ParamSpec[] = (p.spec.params ?? registryTable(p.key)).map(q => ({ ...q }));
  if (p.key === 'cauchy' && p.A0 !== undefined) {   // two-term Cauchy of the automatic start: A and B are fitted, C and k0 stay
    for (const q of table) { const j = (p.ids ?? []).indexOf(q.id); if (j >= 0) { q.value = vals[j]; } }
    return { ...base, params: table };
  }
  (p.ids ?? []).forEach((id, j) => { const q = table.find(r => r.id === id); if (q) q.value = vals[j]; });
  return { ...base, params: table };
}

/** Warnings for the parameters (not the thickness) that sit on a bound of the fit. */
function paramBoundWarnings(it: SolItem, layers: LayerSpec[], label: (i: number) => string): AutofitWarning[] {
  const out: AutofitWarning[] = [];
  it.plans.forEach((p, i) => {
    if (!p.key || !p.ids?.length) return;
    const ml = it.L.layers[i];
    const names = new Map((p.spec.params ?? []).map(q => [q.id, q.name ?? q.id]));
    p.ids.forEach((id, j) => {
      if (p.A0 !== undefined && id === 'A') return;     // reported with the 'A ± 0.2' message
      const v = it.x[ml.pOff + j], lo = p.plb[j], hi = p.pub[j];
      const side = atLower(v, lo, hi) ? '下限' : atUpper(v, lo, hi) ? '上限' : null;
      if (!side) return;
      const nm = isOscModel(p.key) ? oscParamName(p.key, id) : names.get(id) ?? id;
      out.push({ code: 'bound', message: `${label(i)}的參數「${nm}」停在${side}（${v.toPrecision(5)}），實際值可能在範圍外。`, detail: `範圍 ${lo.toPrecision(5)} … ${hi.toPrecision(5)}。放寬這個參數的${side}後再擬合。` });
    });
  });
  void layers;
  return out;
}
const oscParamName = (kind: ModelKey, id: string): string => {
  const base = ({ eps_inf: 'ε∞', uv_amp: 'UV 極點振幅', uv_e: 'UV 極點能量', ir_amp: 'IR 極點振幅' } as Record<string, string>)[id];
  if (base) return base;
  const m = /^(A|E|W|C|Eg)(\d+)$/.exec(id);
  if (!m) return id;
  const w = { A: '振幅', E: '中心能量', W: '寬度', C: '寬度 C', Eg: 'Eg' }[m[1] as 'A'];
  void kind;
  return `振子 ${m[2]} ${w}`;
};

const STACK_SHIFT_DEG = 1;
type StackFit = ReturnType<typeof fitStack>;
/**
 * Every found solution again with the angle offset free, from several angles. null = the best fit does not improve enough.
 * The rule is the one of the B-Spline fit (engine.ts): 5 % for a good fit, 20 % for a poor one (an angle can partly hide a wrong n, k);
 * with a bare wafer (known: the instrument's angle is already in) any improvement counts.
 */
function fitStackAngle(P: Problem, fit: StackFit, known: boolean, shouldStop?: () => boolean): { shift: number; ends: StackFit['distinct'] } | null {
  const L = fit.full, W = new WithShift(L, P), n = L.layers.length, before = fit.distinct[0].mse;
  const lb = [...fit.plans.map(p => p.lo), -STACK_SHIFT_DEG], ub = [...fit.plans.map(p => p.hi), STACK_SHIFT_DEG];
  const found = fit.distinct.map(e => {
    let best: { x: Float64Array; S: number } | null = null;
    for (const s0 of [0, -0.2, 0.2]) {
      const q = boundedLsq({ f: W.f, jac: W.jac }, [...e.x, s0], { lb, ub, xScale: [...Array.from(e.x, v => Math.max(1, v / 10)), 0.1], maxNfev: 200, ftol: 1e-12, shouldStop });
      if (Number.isFinite(q.S) && (!best || q.S < best.S)) best = q;
    }
    const x = best!.x;
    return { e, x: x.slice(0, n) as Float64Array, shift: x[n], mse: 1000 * Math.sqrt(best!.S / Math.max(1, L.m - lb.filter((v, i) => ub[i] > v).length)) };
  }).sort((a, b) => a.mse - b.mse);
  const top1 = found[0];
  if (!(top1.mse < (known ? 1 : before < 1.5 ? 0.95 : 0.8) * before) || Math.abs(top1.shift) >= STACK_SHIFT_DEG - 1e-6) return null;
  // one angle for the whole result: that of the best solution; the others keep their place in the list only if they are as good with it
  P.setShift(top1.shift);
  const ends = found.filter(q => q === top1 || Math.abs(q.shift - top1.shift) < 0.05).map(q => {
    const r = L.f(q.x);
    let S = 0;
    for (let i = 0; i < r.length; i++) S += r[i] * r[i];
    return { ...q.e, x: q.x, mse: L.mse(S, lb.filter((v, i) => ub[i] > v).length) };
  }).sort((a, b) => a.mse - b.mse);
  return { shift: top1.shift, ends };
}

function runStack(points: readonly PsiDeltaPoint[], options: Partial<AutofitOptions>, layers: LayerSpec[], hooks: Hooks, attach = false): AutofitResult {
  const t0 = Date.now();
  const opt: AutofitOptions = { ...DEFAULT_OPTIONS, ...options };
  const P = new Problem(points, opt);
  hooks.onProgress?.({ stage: '多層膜：多組起點擬合', fraction: 0.05 });
  const fit = fitStack(P, layers, { shouldStop: hooks.shouldStop, scanRangeNm: [opt.thicknessMinNm, opt.thicknessMaxNm], onProgress: (i, n) => hooks.onProgress?.({ stage: `多層膜：起點 ${i}／${n}`, fraction: 0.05 + 0.85 * i / n }) });
  // 入射角偏移 with known n, k in every layer: only thicknesses are free, so the angle is fitted together with them
  let shift = 0;
  if (opt.fitAoiShift && layers.every(l => l.model === 'nk')) {
    const r = fitStackAngle(P, fit, opt.baseShiftDeg !== undefined, hooks.shouldStop);
    if (r) { shift = r.shift; fit.distinct = r.ends; }
    P.setShift(shift);
  }
  const best = fit.distinct[0];
  const startFit = { thicknessNm: fit.full.layers.map(m => best.x[m.dIdx]), mse: best.mse };   // for 擬合步驟 only
  let items: SolItem[] = fit.distinct.map(e => ({ mse: e.mse, x: e.x, L: fit.full, plans: fit.plans }));
  const oscIdx = fit.plans.findIndex(p => p.oscKind);
  let osc: { layer: number; kind: 'gaussian' | 'lorentz' | 'tauc-lorentz'; auto: boolean; count: number; reachedMax: boolean; steps: { count: number; mse: number; thicknessNm: number[] }[]; starts: number } | undefined;
  const notes: string[] = [];
  let ends: { mse: number; thicknessNm: number[] }[] = (shift !== 0 ? fit.distinct : fit.ends).map(e => ({ mse: e.mse, thicknessNm: fit.full.layers.map(m => e.x[m.dIdx]) }));
  if (oscIdx >= 0) {
    const kind = fit.plans[oscIdx].oscKind!, spec = layers[oscIdx];
    const count = spec.oscCount ?? null;
    if (count !== null && !(Number.isInteger(count) && count >= 1 && count <= GENOSC_MAX)) throw new Error(`振子個數要是 1–${GENOSC_MAX} 的整數。`);
    const r = fitStackOsc(P, fit, oscIdx, kind, count, { shouldStop: hooks.shouldStop, onStep: (s, ns, k, mse) => hooks.onProgress?.({ stage: `多層膜：${OSC_LABEL[kind]} 振子（起點 ${s + 1}／${ns}）${k} 個，MSE ${mse.toFixed(2)}`, fraction: Math.min(0.97, 0.3 + 0.67 * (s + Math.min(k, 8) / 8) / ns) }) });
    const E: OscEnd[] = [...r.ends].sort((a, b) => a.mse - b.mse);
    const dOf = (e: OscEnd) => e.L.layers.map(m => e.x[m.dIdx]);
    const reps: OscEnd[] = [];
    for (const e of E) { if (reps.every(q => dOf(e).some((v, i) => Math.abs(v - dOf(q)[i]) > 0.1 * Math.max(dOf(q)[i], 1e-9)))) reps.push(e); if (reps.length >= 6) break; }
    items = reps.map(e => ({ mse: e.mse, x: e.x, L: e.L, plans: e.plans, count: e.count, start: e.start }));
    ends = E.map(e => ({ mse: e.mse, thicknessNm: dOf(e) }));
    const bestRun = r.runs.find(q => q.start === items[0].start)!;
    osc = { layer: oscIdx, kind, auto: count === null, count: items[0].count!, reachedMax: bestRun.reachedMax, steps: bestRun.steps.map(s => ({ count: s.count, mse: s.mse, thicknessNm: s.d })), starts: r.starts };
    notes.push(`${OSC_LABEL[kind]} 層：先用 Drude＋3 Lorentz 解出該層的 n、k，再從 ${r.starts} 組不同的起點（各層膜厚不同）各自逐一加入振子；${count === null ? `個數自動，最佳解用 ${items[0].count} 個` : `振子 ${count} 個`}，保留 MSE 最低者（MSE ${items[0].mse.toFixed(3)}）。每一組起點最後的 MSE：${r.ends.map(e => `${e.mse.toFixed(2)}（${e.count} 個）`).join('、')}。`);
    if (osc.reachedMax) notes.push(`自動個數已加到上限 ${GENOSC_MAX} 個仍未停止；採用 MSE 最低的個數。`);
  }
  // surface roughness: the normal fit of every solution is the start of a refit with the roughness layer on top
  const plain = items[0];
  let roughOn = false;
  if (options.surfaceRoughness) {
    hooks.onProgress?.({ stage: '粗糙層：與膜厚、色散參數一起擬合', fraction: 0.97 });
    const refit = items.map(it => { const o = refitStack(P, it, hooks.shouldStop); return o ? { ...it, mse: o.mse, x: o.x, L: o.L } : null; });
    if (refit.every(r => r)) { items = (refit as SolItem[]).sort((a, b) => a.mse - b.mse); roughOn = true; }
  }
  const sols = items.filter(e => e.mse <= NONUNIQUE_MSE_RATIO * items[0].mse);
  const main0 = layers.findIndex(l => (l.model ? freeAbsorbing(l) : l.kind === 'absorbing'));
  const mainLayer = Math.max(0, main0);
  const label = (i: number) => `第 ${i + 1} 層（${layers[i].name ?? (layers[i].model ? stackModelLabel(layers[i].model!) : LAYER_KIND_LABEL[layers[i].kind as keyof typeof LAYER_KIND_LABEL])}）`;
  const emax = emaxOf(P);
  const layerOut = (it: SolItem, i: number): StackLayerResult => {
    const p = it.plans[i], mls = it.L.layers, nk = it.L.nkOf(it.x, i), off = mls[i].pOff;
    const isLegacyCauchy = !p.key && p.spec.kind === 'cauchy', isNewCauchy = p.key === 'cauchy' && p.A0 !== undefined;
    const fitted = (isLegacyCauchy || isNewCauchy) && p.model.nParams === 2;
    // the user's own Cauchy table: A and B are whatever the fit gives when their switch is on, otherwise the user's value
    const ids = p.ids ?? [], aj = ids.indexOf('A'), bj = ids.indexOf('B');
    const aFit = aj >= 0 && p.pub[aj] > p.plb[aj], bFit = bj >= 0 && p.pub[bj] > p.plb[bj];   // a parameter whose switch is off stays in the vector with equal bounds
    const specV = (id: string) => p.spec.params?.find(q => q.id === id)?.value ?? NaN;
    const userAB = isNewCauchy || p.key !== 'cauchy' ? undefined : { A: aj >= 0 ? it.x[off + aj] : specV('A'), B: bj >= 0 ? it.x[off + bj] : specV('B'), fitted: aFit || bFit, aFitted: aFit, bFitted: bFit };
    const cauchy = isLegacyCauchy ? (fitted ? { A: it.x[off], B: it.x[off + 1], fitted: true } : { A: p.spec.cauchy!.A, B: p.spec.cauchy!.B, fitted: false })
      : p.key === 'cauchy' ? (isNewCauchy && fitted ? { A: it.x[off], B: it.x[off + 1], fitted: true, aFitted: true, bFitted: true } : userAB) : undefined;
    return {
      kind: planKind(p), name: planName(p),
      thicknessNm: it.x[mls[i].dIdx], range: { lo: p.lo, hi: p.hi, user: p.userRange }, fixed: p.fixed, n: nk.n, k: nk.k,
      cauchy,
      params: p.model.nParams ? Array.from(it.x.subarray(off, off + p.model.nParams)) : undefined,
      ...(p.key ? { model: p.key, fit: layerFitOf(it, i, emax) } : {}),
    };
  };
  const kAt = (it: SolItem) => (wl: number) => {
    const re = new Float64Array(1), im = new Float64Array(1), ly = it.L.layers[mainLayer];
    ly.model.eval([HC / wl], it.x.subarray(ly.pOff, ly.pOff + ly.model.nParams), re, im);
    return nkOfEps(re[0], im[0])[1];
  };
  const wMin = P.wl[0], wMax = P.wl[P.wl.length - 1];
  const solutions: StackSolution[] = sols.map(e => ({ mse: e.mse, layers: e.plans.map((_, i) => layerOut(e, i)), points: e.L.points(e.x), peaks: findPeaksFn(kAt(e), wMin, wMax), ...(roughOn ? { roughnessNm: e.x[e.x.length - 1] } : {}) }));
  const nonUnique = solutions.length > 1;
  const warnings: AutofitWarning[] = [];
  if (nonUnique) warnings.push({ code: 'nonunique', message: NONUNIQUE_MESSAGE,
    detail: `MSE 在最佳值 ${NONUNIQUE_MSE_RATIO} 倍以內、膜厚相差超過 10% 的解：${solutions.map(s => `${s.layers.map(l => l.thicknessNm.toFixed(2)).join(' / ')} nm（MSE ${s.mse.toFixed(2)}）`).join('、')}。各層膜厚只是候選。` });
  const b = solutions[0], bestItem = sols[0], plansB = fit.plans, plansS2 = bestItem.plans;
  let userBound = false;
  b.layers.forEach((l, i) => {
    const p = plansB[i];
    if (!p.fixed && onBound(l.thicknessNm, p.lo, p.hi)) {
      if (p.userRange) { userBound = true; warnings.push({ code: 'bound', message: `${label(i)}${BOUND_MESSAGE}`, detail: `範圍 ${p.lo.toFixed(2)}–${p.hi.toFixed(2)} nm，結果 ${l.thicknessNm.toFixed(2)} nm。` }); }
      else warnings.push({ code: 'bound', message: `${label(i)}膜厚停在搜尋範圍邊界（${l.thicknessNm.toFixed(2)} nm，範圍 ${p.lo}–${p.hi} nm），實際值可能在範圍外。` });
    }
    const q = plansS2[i];
    if (osc && !p.fixed && !onBound(l.thicknessNm, p.lo, p.hi) && onBound(l.thicknessNm, q.lo, q.hi))
      warnings.push({ code: 'bound', message: `${label(i)}膜厚停在振子階段的限制邊界（${l.thicknessNm.toFixed(2)} nm，限制 ${q.lo.toFixed(2)}–${q.hi.toFixed(2)} nm，即該起點的 0.5–2 倍），實際值可能更遠。` });
    if (l.cauchy?.fitted && p.A0 !== undefined && onBound(l.cauchy.A, p.A0 - 0.2, p.A0 + 0.2))
      warnings.push({ code: 'bound', message: `${label(i)}折射率停在範圍邊界（A = ${l.cauchy.A.toFixed(3)}，允許初始值 ${p.A0} ± 0.2），實際折射率可能在範圍外。` });
  });
  if (attach) warnings.push(...paramBoundWarnings(bestItem, layers, label));
  if (b.mse > LIMITS.poorMse) warnings.push({ code: 'mse', message: `擬合不佳（MSE ${b.mse.toFixed(1)}），結果不可直接使用。` });
  layers.forEach((l, i) => { if (l.expectedNm === null && !l.rangeNm && l.start !== 'user') notes.push(`${label(i)}沒有填預計膜厚，從 20 nm 起算、範圍 0.2–2000 nm；填入預計膜厚會更可靠。`); });
  if (fit.layered.m !== fit.full.m) notes.push(`多組起點擬合用每 ${Math.round(P.wl.length / (fit.layered.m / 3 / P.aois.length))} 個波長取 1 個（${fit.layered.m / 3} 筆）；MSE 與 Ψ/Δ 圖用全部 ${P.nObs} 筆計算。`);
  const main = b.layers[mainLayer];
  const compensating = layers.length > 1 && layers.some((l, i) => !plansB[i].fixed && (freeAbsorbing(l) || (!!l.model && l.start === 'user' && (l.params ?? []).some(q => q.id === 'k0' && q.fit))));
  const layerFits = attach ? b.layers.map(l => l.fit).filter((f): f is LayerFit => !!f) : undefined;
  const uncertainty = stackUncertainty(P, bestItem.plans, bestItem.L, bestItem.x, { mse: b.mse, thicknessReference: nonUnique || !!compensating, shift });
  const out: AutofitResult = {
    ...(uncertainty ? { uncertainty } : {}),
    model: 'stack', thicknessNm: main.thicknessNm, thicknessUndetermined: false, thicknessFixed: plansB[mainLayer].fixed, mse: b.mse, aoiShiftDeg: shift,
    wavelengthNm: Array.from(P.wl), n: main.n, k: main.k, peaks: b.peaks, points: b.points,
    candidates: [], kk: { maxDevN: 0, rmsDevN: 0, consistent: true, checked: false }, maxJumpN: 0,
    warnings, notes, seconds: (Date.now() - t0) / 1000, options: { ...opt, ...options },
    thicknessRange: userBound ? { lo: plansB.find((p, i) => p.userRange && onBound(b.layers[i].thicknessNm, p.lo, p.hi))!.lo, hi: plansB.find((p, i) => p.userRange && onBound(b.layers[i].thicknessNm, p.lo, p.hi))!.hi, atBound: true } : null,
    stack: { solutions, nonUnique, ...(compensating ? { thicknessCompensation: true } : {}), endPoints: ends, mainLayer, ...(osc ? { oscLayer: osc } : {}) },
    ...(osc ? { flowStart: startFit } : {}),
    ...(layerFits && layerFits.length === layers.length ? { layerFits } : {}),
  };
  if (options.surfaceRoughness) {
    if (roughOn) roughReport(out, bestItem.x[bestItem.x.length - 1], b.mse, plain.mse, plain.x[plain.L.layers[mainLayer].dIdx]);
    else roughUnsupported(out);
  }
  return out;
}

// ── B-spline with Kramers–Kronig on ──
function runKk(points: readonly PsiDeltaPoint[], options: Partial<AutofitOptions>, base: AutofitResult, range: { lo: number; hi: number } | null, hooks: Hooks): AutofitResult {
  const t0 = Date.now();
  const opt: AutofitOptions = { ...DEFAULT_OPTIONS, ...options };
  const P = new Problem(points, opt);
  P.setShift(base.aoiShiftDeg);
  const tr = base.cauchy?.transparentMinNm ?? opt.transparentMinNm;
  const fixedD = opt.fixedThicknessNm && opt.fixedThicknessNm > 0 ? opt.fixedThicknessNm : null;
  const user = !!opt.nodeSpacingEv;
  const spacings = user ? [opt.nodeSpacingEv!] : [...KK_SPACINGS_EV];
  const tried = spacings.map((dE, i) => {
    hooks.onProgress?.({ stage: `KK 開啟：節點 ${dE} eV`, fraction: 0.55 + 0.4 * i / spacings.length });
    return runKkSpline(P, { n: base.n, k: base.k, d: base.thicknessNm }, dE, tr, { shouldStop: hooks.shouldStop, dBounds: range ? [range.lo, range.hi] : null, fixedD });
  });
  const r = tried.reduce((a, b) => (b.mse < a.mse ? b : a));
  const calc = new Float64Array(3);
  const pts = P.source.map((p, o) => {
    const w = P.obsW[o];
    P.point(o, r.n[w], r.k[w], r.d, calc, 0);
    const m = psiDeltaFromNcs(calc[0], calc[1], calc[2]);
    let dc = m.delta;
    while (dc - p.deltaDeg > 180) dc -= 360;
    while (p.deltaDeg - dc > 180) dc += 360;
    return { wavelengthNm: p.wavelengthNm, aoiDeg: p.aoiDeg, psiExp: p.psiDeg, deltaExp: p.deltaDeg, psiCalc: m.psi, deltaCalc: dc };
  });
  const wMin = P.wl[0], wMax = P.wl[P.wl.length - 1];
  const kkUnc = kkUncertainty(P, r.fit, r.mse, false);   // ± of the thickness (null: not calculable)
  const kkc = kkDeviation(P.E, r.n, r.k);
  const warnings: AutofitWarning[] = base.warnings.filter(w => w.code === 'transparent' || w.code === 'thickness');
  const notes = [...base.notes];
  notes.push(`KK 開啟：ε2 用非負的 B-spline 係數，ε1 由 Kramers–Kronig 算出（另加 ε∞、UV 極點、IR 極點）。${user ? `B-Spline 解析度 ${r.dE} eV（你指定）` : `試了B-Spline 解析度 ${tried.map(t => `${t.dE} eV（MSE ${t.mse.toFixed(2)}）`).join('、')}，用 MSE 最低的 ${r.dE} eV`}。`);
  if (user && r.mse > LIMITS.poorMse) notes.push(`B-Spline 解析度 ${r.dE} eV 的 MSE ${r.mse.toFixed(1)} 明顯偏高；建議把解析度改成「自動」（會試 ${KK_SPACINGS_EV.join('、')} eV，取 MSE 最低者）。`);
  if (r.mse > LIMITS.poorMse) warnings.push({ code: 'mse', message: `擬合不佳（MSE ${r.mse.toFixed(1)}），結果不可直接使用。` });
  for (const b of r.atBounds) warnings.push({ code: 'bound', message: `KK B-spline 的「${b.name}」停在${b.side === 'lower' ? '下限' : '上限'}，實際值可能在範圍外。` });
  hooks.onProgress?.({ stage: '完成', fraction: 1 });
  return {
    ...base, model: 'bspline', thicknessNm: r.d, thicknessFixed: !!fixedD, mse: r.mse, n: r.n, k: r.k, peaks: findPeaksFn(r.kAt, wMin, wMax), spline: undefined,
    points: pts, settings: { windowNm: base.settings?.windowNm ?? 10, nodeSpacingEv: r.dE }, nodes: r.nodes,
    candidates: tried.map(t => ({ thicknessNm: t.d, mse: t.mse, kkDev: 0, peakK: Math.max(0, ...t.k), source: `KK 開啟，節點 ${t.dE} eV` })),
    kk: { maxDevN: kkc.maxDevN, rmsDevN: kkc.rmsDevN, consistent: true, checked: kkc.checked }, maxJumpN: base.maxJumpN,
    warnings, notes, seconds: base.seconds + (Date.now() - t0) / 1000,
    kkSpline: { tried: tried.map(t => ({ nodeSpacingEv: t.dE, mse: t.mse, thicknessNm: t.d })), chosenEv: r.dE, userSpacing: user, plain: { thicknessNm: base.thicknessNm, mse: base.mse } },
    ...(kkUnc ? { uncertainty: kkUnc } : {}),
  };
}

// ── main page ──
/** Gen-Osc table bounds that were in force for the thickness of a single film. */
function genOscDRange(base: AutofitResult, range: { lo: number; hi: number } | null, fixedD: number | null): [number, number] {
  if (fixedD) return [fixedD, fixedD];
  const d0 = base.thicknessNm;
  let lo = 0.7 * d0, hi = 1.3 * d0;
  if (range) { lo = Math.max(lo, range.lo); hi = Math.min(hi, range.hi); if (lo > hi) lo = hi = Math.min(range.hi, Math.max(range.lo, d0)); }
  return [lo, hi];
}

function fitBoundWarnings(f: LayerFit, label: string, absorbing = false): AutofitWarning[] {
  const out: AutofitWarning[] = [];
  for (const p of f.params) {
    if (!p.fit || !(p.max > p.min)) continue;
    const side = atLower(p.value, p.min, p.max) ? '下限' : atUpper(p.value, p.min, p.max) ? '上限' : null;
    // film absorbing over the whole range: an amplitude (IR pole, oscillator) or an Eg of 0 is a natural limit
    if (absorbing && side === '下限' && p.min === 0 && (p.id === 'ir_amp' || /^(A|Eg)\d+$/.test(p.id))) continue;
    if (side) out.push({ code: 'bound', message: `${label}的參數「${p.name ?? p.id}」停在${side}（${p.value.toPrecision(5)}），實際值可能在範圍外。`, detail: `範圍 ${p.min.toPrecision(5)} … ${p.max.toPrecision(5)}。放寬這個參數的${side}後再擬合。` });
  }
  return out;
}

/**
 * One film with a registry formula (Sellmeier, Drude, mixed oscillators, custom) and start 自動: the B-spline fit of the same data
 * gives n, k and a thickness; the formula's parameters (those with the fit switch on) are fitted to that n, k from the table's
 * values; then the measured Ψ/Δ are refitted with the thickness inside 0.7–1.3 × the B-spline thickness (and the user's range).
 */
function runFormulaFromSpline(points: readonly PsiDeltaPoint[], options: Partial<AutofitOptions>, l: LayerSpec, hooks: Hooks): AutofitResult {
  const film: LayerSpec = { kind: 'film', expectedNm: l.rangeNm ? l.rangeNm[0] : null, tolPct: null, ...(l.rangeNm ? { rangeNm: l.rangeNm } : {}) };
  const { range, ...ro } = rangeOptions(film);
  const opts: Partial<AutofitOptions> = { ...options, ...ro };
  const opt: AutofitOptions = { ...DEFAULT_OPTIONS, ...opts };
  const base = autofit(points, opts, hooks);
  const P = new Problem(points, opt);
  P.setShift(base.aoiShiftDeg);
  const table: ParamSpec[] = (l.params ?? registryTable(l.model!)).map(q => ({ ...q }));
  const { model } = modelOfLayer({ ...l, params: table });
  const nw = P.E.length, tR = new Float64Array(nw), tI = new Float64Array(nw), eR = new Float64Array(nw), eI = new Float64Array(nw), dR = new Float64Array(nw), dI = new Float64Array(nw);
  for (let i = 0; i < nw; i++) { const n = base.n[i], k = base.k[i]; tR[i] = n * n - k * k; tI[i] = 2 * n * k; }
  const lb = table.map(q => (q.fit ? q.min : q.value)), ub = table.map(q => (q.fit ? q.max : q.value));
  const x0 = table.map((q, i) => Math.min(ub[i], Math.max(lb[i], q.value)));
  const fin = (v: number) => (Number.isFinite(v) ? v : 0);
  const eps = boundedLsq({
    f: xx => { model.eval(P.E, xx, eR, eI); const r = new Float64Array(2 * nw); for (let i = 0; i < nw; i++) { r[i] = fin(eR[i] - tR[i]); r[nw + i] = fin(2 * (eI[i] - tI[i])); } return r; },
    jac: (xx, _r, free) => Array.from(free, p => { model.deriv(P.E, xx, p, dR, dI); const c = new Float64Array(2 * nw); for (let i = 0; i < nw; i++) { c[i] = fin(dR[i]); c[nw + i] = fin(2 * dI[i]); } return c; }),
  }, x0, { lb, ub, xScale: x0.map(v => Math.max(Math.abs(v), 0.05)), maxNfev: 200, shouldStop: hooks.shouldStop });
  table.forEach((q, i) => { q.value = eps.x[i]; });
  const fixedD = ro.fixedThicknessNm && ro.fixedThicknessNm > 0 ? ro.fixedThicknessNm : null;
  const [dLo, dHi] = genOscDRange(base, range, fixedD);
  const user: LayerSpec = { ...l, start: 'user', thickness: { value: fixedD ?? base.thicknessNm, min: dLo, max: dHi, fit: !fixedD, search: !range && !fixedD }, params: table };
  const noRough = !!(base.scan && opts.surfaceRoughness);   // the thickness scan of an absorbing film does not take a roughness layer
  const res = runStack(points, noRough ? { ...opts, surfaceRoughness: undefined } : opts, [user], hooks, true);
  if (noRough) roughUnsupported(res);
  res.options = { ...res.options, layers: [l] };
  res.flowStart = { thicknessNm: [base.thicknessNm], mse: base.mse };   // the B-spline step (for 擬合步驟)
  res.warnings.unshift(...base.warnings.filter(w => w.code === 'transparent'));
  if (base.scan) {
    // the start (n, k and thickness) came from the thickness scan of a film that absorbs over the whole range
    res.scan = base.scan; res.fullBandAbsorbing = true; res.thicknessUndetermined = base.thicknessUndetermined;
    res.notes.unshift(...base.notes);
    if (range) res.notes.push(`${RANGE_DECIDES}（${range.lo.toFixed(2)}–${range.hi.toFixed(2)} nm 內最符合的膜厚）。`);
  }
  res.notes.unshift(`自動初始值：先用 B-spline 求這份資料的 n、k（膜厚 ${base.thicknessNm.toFixed(2)} nm、MSE ${base.mse.toFixed(2)}），把「${MODEL_LABEL[l.model!]}」開著擬合的參數擬合到該 n、k，再擬合量測的 Ψ/Δ（膜厚限制在 B-spline 膜厚的 0.7–1.3 倍）。`);
  res.seconds += base.seconds;
  return res;
}

/** Layers of the main page (spec.model set). */
function runMain(points: readonly PsiDeltaPoint[], options: Partial<AutofitOptions>, layers: LayerSpec[], hooks: Hooks): AutofitResult {
  if (layers.some(l => !l.model)) throw new Error('每一層都要選模型。');
  checkLayers(layers);
  const l = layers[0];
  const lightSingle = layers.length === 1 && l.start !== 'user' && (l.model === 'auto' || l.model === 'cauchy' || isOscModel(l.model));
  if (layers.length === 1 && l.start !== 'user' && (l.model === 'sellmeier' || l.model === 'drude' || l.model === 'multi_oscillator' || l.model === 'custom')) return runFormulaFromSpline(points, options, l, hooks);
  if (!lightSingle) return runStack(points, options, layers, hooks, true);
  const film: LayerSpec = { kind: 'film', expectedNm: l.rangeNm ? l.rangeNm[0] : null, tolPct: null, ...(l.rangeNm ? { rangeNm: l.rangeNm } : {}) };
  const target = l.model === 'auto' ? 'auto' : l.model === 'cauchy' ? 'cauchy' : 'genosc';
  const o: Partial<AutofitOptions> = { ...options, targetModel: target, layers: [film], ...(isOscModel(l.model) ? { genosc: { kind: l.model, count: l.oscCount ?? null } } : {}) };
  const res = runLegacy(points, o, [film], hooks, true);
  res.options = { ...res.options, layers };
  if (l.model === 'cauchy' && res.cauchy) {
    const table = (l.params ?? registryTable('cauchy')).map(q => ({ ...q }));
    const set = (id: string, v: number) => { const q = table.find(r => r.id === id); if (q) q.value = v; };
    set('A', res.cauchy.A); set('B', res.cauchy.B); set('C', res.cauchy.C); set('k0', 0);
    res.layerFits = [{ model: 'cauchy', thicknessNm: res.thicknessNm, thicknessFixed: res.thicknessFixed, thicknessRange: res.thicknessRange ? [res.thicknessRange.lo, res.thicknessRange.hi] : [Math.min(options.thicknessMinNm ?? DEFAULT_OPTIONS.thicknessMinNm, res.thicknessNm), Math.max(options.thicknessMaxNm ?? DEFAULT_OPTIONS.thicknessMaxNm, res.thicknessNm)], params: table }];
  }
  if (isOscModel(l.model) && res.layerFits?.[0]) {
    const fixedD = o.fixedThicknessNm && o.fixedThicknessNm > 0 ? o.fixedThicknessNm : null;
    const f = res.layerFits[0];
    f.thicknessRange = genOscDRange({ ...res, thicknessNm: res.genosc!.bspline.thicknessNm } as AutofitResult, res.thicknessRange ? { lo: res.thicknessRange.lo, hi: res.thicknessRange.hi } : null, fixedD);
    res.warnings.push(...fitBoundWarnings(f, `第 1 層（${MODEL_LABEL[l.model!]}）`, !!(res.scan || res.fullBandAbsorbing)));
  }
  return res;
}

/** Results that must not be used as a result: thickness undetermined, not unique, or on the user's range boundary. */
export function notUsable(r: AutofitResult): boolean {
  return unusableReason(r) !== null;
}
