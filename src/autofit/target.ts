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
import { fitGenOsc, GENOSC_LOOKAHEAD, GENOSC_MAX, GENOSC_MIN_GAIN, oscillatorTable } from './genosc';
import { psiDeltaFromNcs } from './kernel';
import { Layered } from './layered';
import { findPeaksFn } from './peaks';
import { HC, Problem } from './problem';
import { checkLayers, fitStack, NONUNIQUE_MSE_RATIO, StackLayerPlan } from './stack';
import {
  AutofitOptions, AutofitResult, AutofitWarning, DEFAULT_LAYER, DEFAULT_OPTIONS, LayerSpec, Peak, PsiDeltaPoint, StackLayerResult, StackSolution, unusableReason,
} from './types';

export const BOUND_MESSAGE = '膜厚停在你設定的範圍邊界，實際值可能在範圍外。';
export const NONUNIQUE_MESSAGE = '膜厚無法唯一決定，請提供其中一層的膜厚或折射率。';
export const PEAK_DIFF_LIMIT = 0.05;

const LAYER_KIND_LABEL = { cauchy: '透明', absorbing: '有吸收', nk: '已知 n/k' } as const;
const mainPeak = (p: Peak[]): Peak | null => (p.length ? p.reduce((a, b) => (b.k > a.k ? b : a)) : null);
const onBound = (v: number, lo: number, hi: number) => hi > lo && (Math.abs(v - lo) <= 1e-6 * Math.max(1, Math.abs(lo)) || Math.abs(v - hi) <= 1e-6 * Math.max(1, Math.abs(hi)));

/** Expected thickness ± tolerance of a single film → engine options. */
function rangeOptions(l: LayerSpec): Partial<AutofitOptions> & { range: { lo: number; hi: number } | null } {
  if (l.expectedNm === null || l.tolPct === null) return { range: null };
  if (!(l.expectedNm > 0)) throw new Error('預計膜厚要大於 0。');
  if (l.tolPct === 0) return { fixedThicknessNm: l.expectedNm, range: null };
  const t = l.tolPct / 100, lo = l.expectedNm * (1 - t), hi = l.expectedNm * (1 + t);
  return { thicknessMinNm: lo, thicknessMaxNm: hi, thicknessBoundsNm: [lo, hi], range: { lo, hi } };
}

export function runAutofit(points: readonly PsiDeltaPoint[], options: Partial<AutofitOptions> = {}, hooks: Hooks = {}): AutofitResult {
  const layers = options.layers?.length ? options.layers : [DEFAULT_LAYER];
  const target = options.targetModel ?? 'auto';
  const single = layers.length === 1 && layers[0].kind === 'film';
  if (single && target === 'auto' && layers[0].expectedNm === null) return autofit(points, options, hooks);
  checkLayers(layers);
  if (options.fixedThicknessNm && layers.some(l => l.expectedNm !== null)) throw new Error('「固定膜厚」與預計膜厚不得同時設定：請只在層結構填預計膜厚，容許 ± 填 0。');
  if (!single) return runStack(points, options, layers, hooks);
  const { range, ...ro } = rangeOptions(layers[0]);
  const opts: Partial<AutofitOptions> = { ...options, ...ro };
  if (target === 'cauchy') return runCauchy(points, opts, range, hooks);
  const base = autofit(points, opts, hooks);
  const res: AutofitResult = target === 'genosc' ? runGenOsc(points, opts, base, range, hooks) : { ...base, model: 'bspline' };
  res.options = { ...base.options, ...options };
  if (range) {
    const atBound = onBound(res.thicknessNm, range.lo, range.hi);
    res.thicknessRange = { ...range, atBound };
    if (atBound) res.warnings.push({ code: 'bound', message: BOUND_MESSAGE, detail: `範圍 ${range.lo.toFixed(2)}–${range.hi.toFixed(2)} nm，結果 ${res.thicknessNm.toFixed(2)} nm。` });
  } else res.thicknessRange = null;
  return res;
}

// ── Cauchy target ──
function runCauchy(points: readonly PsiDeltaPoint[], options: Partial<AutofitOptions>, range: { lo: number; hi: number } | null, hooks: Hooks): AutofitResult {
  const t0 = Date.now();
  const opt: AutofitOptions = { ...DEFAULT_OPTIONS, ...options };
  hooks.onProgress?.({ stage: '柯西（透明區）', fraction: 0.1 });
  const P = new Problem(points, opt);
  const fixedD = opt.fixedThicknessNm && opt.fixedThicknessNm > 0 ? opt.fixedThicknessNm : null;
  const fit = (t: number) => fitCauchy(P, t, opt.thicknessMinNm, opt.thicknessMaxNm, fixedD, opt.thicknessBoundsNm ?? undefined);
  const wMax = P.wl[P.wl.length - 1];
  const warnings: AutofitWarning[] = [], notes: string[] = [];
  const bad = (c: CauchyResult) => c.mse > LIMITS.cauchyPoorMse || c.A <= CAUCHY_A_BOUNDS[0] + 1e-3 || c.A >= CAUCHY_A_BOUNDS[1] - 1e-3;
  let tr = opt.transparentMinNm, c = fit(tr);
  if (!c) throw new Error(`擬合範圍內 ≥ ${tr} nm 的資料太少，無法做柯西擬合。請在進階設定調整透明區或擬合波長。`);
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
    if (ok) notes.push(`≥ ${opt.transparentMinNm} nm 的柯西 MSE ${first.mse.toFixed(1)}，透明區已自動改為 ≥ ${tr} nm。`);
    else {
      c = first;
      if (!fixedD) { undetermined = true; warnings.push({ code: 'transparent', message: NO_TRANSPARENT_MESSAGE, detail: `柯西 MSE ${first.mse.toFixed(1)}，改用更長波長仍不成立；此膜在這段波長可能有吸收，不適合用柯西。可改用「自動（B-spline）」或 Gen-Osc。若有兩層以上，請在上方加入層。` }); }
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
    model: 'cauchy', thicknessNm: c.thicknessNm, thicknessUndetermined: undetermined, thicknessFixed: !!fixedD, mse: c.mse, aoiShiftDeg: 0,
    wavelengthNm: sel.map(([w]) => w), n: sel.map(([w]) => cauchyN(c!, w)), k: sel.map(() => 0), peaks: [],
    cauchy: { thicknessNm: c.thicknessNm, A: c.A, B: c.B, C: c.C, mse: c.mse, transparentMinNm: tr },
    cauchyRangeNm: [sel[0][0], sel[sel.length - 1][0]],
    points: pts, candidates: c.fits.slice(0, 8).map(f => ({ thicknessNm: f.x[0], mse: 1000 * Math.sqrt(f.S / Math.max(1, 3 * c!.nObs - 4)), kkDev: 0, peakK: 0, source: '柯西候選' })),
    kk: { maxDevN: 0, rmsDevN: 0, consistent: true, checked: false }, maxJumpN: 0,
    warnings, notes: [...notes, `只用 ${sel[0][0].toFixed(1)}–${sel[sel.length - 1][0].toFixed(1)} nm（透明區）擬合，k 固定為 0；其他波長不在結果內。`],
    seconds: (Date.now() - t0) / 1000, options: { ...opt, ...options },
  };
  res.thicknessRange = range ? { ...range, atBound: onBound(c.thicknessNm, range.lo, range.hi) } : null;
  if (res.thicknessRange?.atBound) warnings.push({ code: 'bound', message: BOUND_MESSAGE, detail: `範圍 ${range!.lo.toFixed(2)}–${range!.hi.toFixed(2)} nm，結果 ${c.thicknessNm.toFixed(2)} nm。` });
  return res;
}

// ── Gen-Osc ──
function runGenOsc(points: readonly PsiDeltaPoint[], options: Partial<AutofitOptions>, base: AutofitResult, range: { lo: number; hi: number } | null, hooks: Hooks): AutofitResult {
  const t0 = Date.now();
  const opt: AutofitOptions = { ...DEFAULT_OPTIONS, ...options };
  const go = opt.genosc ?? { kind: 'gaussian', count: null };
  if (go.count !== null && !(Number.isInteger(go.count) && go.count >= 1 && go.count <= GENOSC_MAX)) throw new Error(`振子個數要是 1–${GENOSC_MAX} 的整數。`);
  const P = new Problem(points, opt);
  P.setShift(base.aoiShiftDeg);
  const fixedD = opt.fixedThicknessNm && opt.fixedThicknessNm > 0 ? opt.fixedThicknessNm : null;
  const run = fitGenOsc(P, { n: base.n, k: base.k, d: base.thicknessNm }, {
    kind: go.kind, count: go.count, dBounds: range ? [range.lo, range.hi] : null, fixedD, shouldStop: hooks.shouldStop,
    onStep: (k, mse) => hooks.onProgress?.({ stage: `Gen-Osc（${OSC_LABEL[go.kind]}）${k} 個振子，MSE ${mse.toFixed(2)}`, fraction: Math.min(0.95, 0.4 + 0.055 * k) }),
  });
  const kAtOf = (L: Layered, x: Float64Array) => (wl: number) => { const re = new Float64Array(1), im = new Float64Array(1); L.layers[0].model.eval([HC / wl], x.subarray(1), re, im); return nkOfEps(re[0], im[0])[1]; };
  const wMin = P.wl[0], wMax = P.wl[P.wl.length - 1];
  const steps = run.steps.map(s => ({ count: s.count, thicknessNm: s.d, mse: s.mse, peak: mainPeak(findPeaksFn(kAtOf(s.layered, s.x), wMin, wMax)) }));
  const s = run.steps[run.chosen];
  const nk = s.layered.nkOf(s.x, 0);
  const peaks = findPeaksFn(kAtOf(s.layered, s.x), wMin, wMax);
  const warnings: AutofitWarning[] = base.warnings.filter(w => w.code === 'transparent' || w.code === 'thickness');
  const notes: string[] = [...base.notes];
  const bMain = mainPeak(base.peaks), gMain = mainPeak(peaks);
  if (bMain || gMain) {
    const dev = bMain && gMain ? gMain.k / bMain.k - 1 : Infinity;
    if (!(Math.abs(dev) <= PEAK_DIFF_LIMIT)) warnings.push({ code: 'peak', message: bMain && gMain
      ? `Gen-Osc 主峰高度與 B-spline 差 ${(dev * 100).toFixed(1)}%，可能有吸收峰被吃掉或多出，請比對兩者的 n/k。`
      : `Gen-Osc 與 B-spline 的吸收峰不一致（${bMain ? 'B-spline 有主峰、Gen-Osc 沒有' : 'Gen-Osc 有主峰、B-spline 沒有'}），請比對兩者的 n/k。`,
    detail: `Gen-Osc ${gMain ? `${gMain.wavelengthNm.toFixed(1)} nm／k ${gMain.k.toFixed(4)}` : '無主峰'}；B-spline ${bMain ? `${bMain.wavelengthNm.toFixed(1)} nm／k ${bMain.k.toFixed(4)}` : '無主峰'}；門檻 ${PEAK_DIFF_LIMIT * 100}%。` });
  }
  if (s.mse > LIMITS.poorMse) warnings.push({ code: 'mse', message: `擬合不佳（MSE ${s.mse.toFixed(1)}），結果不可直接使用。` });
  if (!fixedD && !range) {
    const lo = 0.7 * base.thicknessNm, hi = 1.3 * base.thicknessNm;
    if (onBound(s.d, lo, hi)) warnings.push({ code: 'bound', message: `Gen-Osc 膜厚停在 B-spline 膜厚 ±30% 的邊界（${s.d.toFixed(2)} nm），兩個模型差太多，結果不可靠。` });
  }
  if (run.reachedMax) {
    notes.push(`自動個數已加到上限 ${GENOSC_MAX} 個仍未停止（每次以 MSE 最低的個數為基準、再加 ${GENOSC_LOOKAHEAD} 個仍有 ${GENOSC_MIN_GAIN * 100}% 以上的改善）；採用 MSE 最低的 ${s.count} 個（MSE ${s.mse.toFixed(3)}）。`);
  } else if (go.count === null) {
    const tried = run.steps.slice(run.chosen + 1), best = tried.reduce((a, b) => (b.mse < a.mse ? b : a), tried[0]);
    notes.push(`自動個數：以 ${s.count} 個（MSE ${s.mse.toFixed(3)}）為基準，再加 ${tried.length} 個的最低 MSE 為 ${best.mse.toFixed(3)}，改善不到 ${GENOSC_MIN_GAIN * 100}%，結果用 ${s.count} 個。`);
  }
  const x = s.x;
  return {
    ...base, model: 'genosc', thicknessNm: s.d, thicknessFixed: !!fixedD, mse: s.mse,
    n: nk.n, k: nk.k, peaks, spline: undefined, points: s.layered.points(x),
    candidates: [], kk: { maxDevN: 0, rmsDevN: 0, consistent: true, checked: false }, maxJumpN: 0,
    warnings, notes,
    genosc: {
      kind: go.kind, auto: go.count === null, steps, count: s.count, reachedMax: run.reachedMax,
      poles: { epsInf: x[1], uvAmp: x[2], uvEnergyEv: x[3], irAmp: x[4] },
      oscillators: oscillatorTable(go.kind, x, s.count),
      bspline: { thicknessNm: base.thicknessNm, mse: base.mse, mainPeak: bMain },
    },
    seconds: base.seconds + (Date.now() - t0) / 1000,
  };
}

// ── multi-layer ──
function runStack(points: readonly PsiDeltaPoint[], options: Partial<AutofitOptions>, layers: LayerSpec[], hooks: Hooks): AutofitResult {
  const t0 = Date.now();
  const opt: AutofitOptions = { ...DEFAULT_OPTIONS, ...options };
  const P = new Problem(points, opt);
  hooks.onProgress?.({ stage: '多層膜：多組起點擬合', fraction: 0.05 });
  const fit = fitStack(P, layers, { shouldStop: hooks.shouldStop, onProgress: (i, n) => hooks.onProgress?.({ stage: `多層膜：起點 ${i}／${n}`, fraction: 0.05 + 0.85 * i / n }) });
  const best = fit.distinct[0];
  const sols = fit.distinct.filter(e => e.mse <= NONUNIQUE_MSE_RATIO * best.mse);
  const mainLayer = Math.max(0, layers.findIndex(l => l.kind === 'absorbing'));
  const label = (i: number) => `第 ${i + 1} 層（${layers[i].name ?? LAYER_KIND_LABEL[layers[i].kind as keyof typeof LAYER_KIND_LABEL]}）`;
  const mls = fit.full.layers;
  const layerOut = (x: Float64Array, i: number, p: StackLayerPlan): StackLayerResult => {
    const nk = fit.full.nkOf(x, i), off = mls[i].pOff;
    const fitted = p.spec.kind === 'cauchy' && p.model.nParams === 2;
    return {
      kind: p.spec.kind as StackLayerResult['kind'], name: layers[i].name ?? LAYER_KIND_LABEL[p.spec.kind as keyof typeof LAYER_KIND_LABEL],
      thicknessNm: x[mls[i].dIdx], range: { lo: p.lo, hi: p.hi, user: p.userRange }, fixed: p.fixed, n: nk.n, k: nk.k,
      cauchy: p.spec.kind === 'cauchy' ? (fitted ? { A: x[off], B: x[off + 1], fitted: true } : { A: p.spec.cauchy!.A, B: p.spec.cauchy!.B, fitted: false }) : undefined,
      params: p.model.nParams ? Array.from(x.subarray(off, off + p.model.nParams)) : undefined,
    };
  };
  const kAt = (x: Float64Array) => (wl: number) => {
    const re = new Float64Array(1), im = new Float64Array(1), ly = mls[mainLayer];
    ly.model.eval([HC / wl], x.subarray(ly.pOff, ly.pOff + ly.model.nParams), re, im);
    return nkOfEps(re[0], im[0])[1];
  };
  const wMin = P.wl[0], wMax = P.wl[P.wl.length - 1];
  const solutions: StackSolution[] = sols.map(e => ({ mse: e.mse, layers: fit.plans.map((p, i) => layerOut(e.x, i, p)), points: fit.full.points(e.x), peaks: findPeaksFn(kAt(e.x), wMin, wMax) }));
  const nonUnique = solutions.length > 1;
  const warnings: AutofitWarning[] = [], notes: string[] = [];
  if (nonUnique) warnings.push({ code: 'nonunique', message: NONUNIQUE_MESSAGE,
    detail: `MSE 在最佳值 ${NONUNIQUE_MSE_RATIO} 倍以內、膜厚相差超過 10% 的解：${solutions.map(s => `${s.layers.map(l => l.thicknessNm.toFixed(2)).join(' / ')} nm（MSE ${s.mse.toFixed(2)}）`).join('、')}。各層膜厚只是候選。` });
  const b = solutions[0];
  let userBound = false;
  b.layers.forEach((l, i) => {
    const p = fit.plans[i];
    if (!p.fixed && onBound(l.thicknessNm, p.lo, p.hi)) {
      if (p.userRange) { userBound = true; warnings.push({ code: 'bound', message: `${label(i)}${BOUND_MESSAGE}`, detail: `範圍 ${p.lo.toFixed(2)}–${p.hi.toFixed(2)} nm，結果 ${l.thicknessNm.toFixed(2)} nm。` }); }
      else warnings.push({ code: 'bound', message: `${label(i)}膜厚停在搜尋範圍邊界（${l.thicknessNm.toFixed(2)} nm，範圍 ${p.lo}–${p.hi} nm），實際值可能在範圍外。` });
    }
    if (l.cauchy?.fitted && p.A0 !== undefined && onBound(l.cauchy.A, p.A0 - 0.2, p.A0 + 0.2))
      warnings.push({ code: 'bound', message: `${label(i)}折射率停在範圍邊界（A = ${l.cauchy.A.toFixed(3)}，允許起始值 ${p.A0} ± 0.2），實際折射率可能在範圍外。` });
  });
  if (b.mse > LIMITS.poorMse) warnings.push({ code: 'mse', message: `擬合不佳（MSE ${b.mse.toFixed(1)}），結果不可直接使用。` });
  layers.forEach((l, i) => { if (l.expectedNm === null) notes.push(`${label(i)}沒有填預計膜厚，從 20 nm 起算、範圍 0.2–2000 nm；填入預計膜厚會更可靠。`); });
  if (fit.layered.m !== fit.full.m) notes.push(`多組起點擬合用每 ${Math.round(P.wl.length / (fit.layered.m / 3 / P.aois.length))} 個波長取 1 個（${fit.layered.m / 3} 筆）；MSE 與 Ψ/Δ 圖用全部 ${P.nObs} 筆計算。`);
  const main = b.layers[mainLayer];
  return {
    model: 'stack', thicknessNm: main.thicknessNm, thicknessUndetermined: false, thicknessFixed: fit.plans[mainLayer].fixed, mse: b.mse, aoiShiftDeg: 0,
    wavelengthNm: Array.from(P.wl), n: main.n, k: main.k, peaks: b.peaks, points: b.points,
    candidates: [], kk: { maxDevN: 0, rmsDevN: 0, consistent: true, checked: false }, maxJumpN: 0,
    warnings, notes, seconds: (Date.now() - t0) / 1000, options: { ...opt, ...options },
    thicknessRange: userBound ? { lo: fit.plans.find((p, i) => p.userRange && onBound(b.layers[i].thicknessNm, p.lo, p.hi))!.lo, hi: fit.plans.find((p, i) => p.userRange && onBound(b.layers[i].thicknessNm, p.lo, p.hi))!.hi, atBound: true } : null,
    stack: { solutions, nonUnique, endPoints: fit.ends.map(e => ({ mse: e.mse, thicknessNm: fit.full.layers.map(m => e.x[m.dIdx]) })), mainLayer },
  };
}

/** Results that must not be used as a result: thickness undetermined, not unique, or on the user's range boundary. */
export function notUsable(r: AutofitResult): boolean {
  return unusableReason(r) !== null;
}
