/**
 * Thickness pre-scan for the Semilab fit.
 *
 * A thickness far from the truth leaves Levenberg–Marquardt in the wrong interference order. So, before the real fit, the film
 * thickness is swept over a range around the start value with every other parameter held at its start value; the best
 * candidates are each fitted and the cheapest result wins.
 *
 *  - range:   minFrac…maxFrac × start thickness (default 0.5…1.5), step max(0.2 nm, start × 0.00125)
 *  - cost:    Σ min(r², 25), r = residual/σ  (σ of the point, or Ψ 0.5° / Δ 3° when the data has none)
 *  - n/k do not depend on thickness, so they are evaluated once per wavelength; the sweep may use fewer wavelengths than the fit
 *    (every k-th point, ≤ 240 of them); the final fits always use all points in the fit range.
 *  - candidates: the 5 lowest-cost local minima that are ≥ 3 % of the start thickness apart (if there are fewer than 5 minima,
 *    the lowest remaining grid points that satisfy the spacing fill up the list).
 *  - each candidate fit: data with σ → one σ-weighted soft-L1 fit. Data without σ → first a coarse soft-L1 fit with the default σ
 *    (Ψ 0.5°, Δ 3°; the unweighted degree residuals jump wherever a Δ edge is misaligned, which stalls Levenberg–Marquardt), then
 *    the ordinary unweighted fit from that result, so the reported result is the unweighted least-squares one as always.
 *  - pruning (speed, on by default): a candidate whose first-stage mean r'² is still > 5× that of the best finished candidate (and > 3)
 *    after 30 iterations is stopped and marked "剪枝"; it still takes part in the ranking with the cost it reached, so it can only lose.
 *  - ambiguity: if, after fitting, the best result at a different thickness (≥ 3 % apart) costs less than 1.5× the winner, a
 *    warning "膜厚可能不唯一" names both. (inference: the 1.5 ratio is taken on the fitted costs, which decide the winner.)
 */
import { Complex } from '../optics/complex';
import { solveEllipsometryTMM } from '../solver/transferMatrix';
import { circularDiff, FitOptions, FitOutcome, hasSigma, runSemilabFitStaged, selectFitPoints } from './fit';
import { ambientNk, phaseNk, simulatePoint, substrateNk, effectiveAoiDeg, wrapDeltaSea } from './forward';
import { MeasuredPoint, SemilabModel } from './types';

export interface ScanSettings { enabled: boolean; minFrac: number; maxFrac: number; /** stop hopeless candidate fits early (default true) */ prune?: boolean }
export const DEFAULT_SCAN: ScanSettings = { enabled: true, minFrac: 0.5, maxFrac: 1.5, prune: true };
export const PRUNE_AFTER_ITERATIONS = 30;
export const PRUNE_RATIO = 5;
export const PRUNE_MIN_MSE = 3;
export const DEFAULT_SCAN_SIGMA = { psi: 0.5, delta: 3 };
export const SCAN_MAX_WAVELENGTHS = 240;
export const SCAN_CANDIDATES = 5;
export const SCAN_MIN_SEPARATION = 0.03;
export const SCAN_AMBIGUITY_RATIO = 1.5;

export interface ThicknessCandidate {
  startNm: number; scanCost: number;
  fittedNm: number | null; finalCost: number | null; status: string;
}

export interface ScanReport {
  used: boolean;
  startNm: number; minNm: number; maxNm: number; stepNm: number; gridPoints: number; wavelengthsUsed: number;
  candidates: ThicknessCandidate[];
  bestNm: number | null;
  /** Set when a second thickness fits almost as well. */
  ambiguous: { aNm: number; bNm: number; costA: number; costB: number } | null;
  seconds: number;
}

const cap = (r: number) => Math.min(r * r, 25);

/** Σ min(r², 25) over the points for the model as given. */
export function robustCost(model: SemilabModel, points: readonly MeasuredPoint[]): number {
  let c = 0;
  for (const p of points) {
    const m = simulatePoint(model, p.wavelengthNm);
    c += cap((m.psi - p.psi) / (p.sigmaPsi ?? DEFAULT_SCAN_SIGMA.psi)) + cap(circularDiff(m.delta, p.delta) / (p.sigmaDelta ?? DEFAULT_SCAN_SIGMA.delta));
  }
  return c;
}

export function scanStep(startNm: number): number { return Math.max(0.2, startNm * 0.00125); }

export interface ScanResult { thicknessNm: number[]; cost: number[]; stepNm: number; wavelengthsUsed: number }

/** Cost versus thickness; every other parameter is held at the model's values. */
export function scanThickness(model: SemilabModel, points: readonly MeasuredPoint[], settings: ScanSettings, hooks: { shouldStop?: () => boolean } = {}): ScanResult {
  const start = model.phase.thicknessNm;
  const stride = Math.max(1, Math.ceil(points.length / SCAN_MAX_WAVELENGTHS));
  const used = points.filter((_, i) => i % stride === 0);
  const amb = used.map(p => { const v = ambientNk(model, p.wavelengthNm); return new Complex(v.n, v.k); });
  const phs = used.map(p => { const v = phaseNk(model, p.wavelengthNm); return new Complex(v.n, v.k); });
  const sub = used.map(p => { const v = substrateNk(model, p.wavelengthNm); return new Complex(v.n, v.k); });
  const aoi = effectiveAoiDeg(model);
  const step = scanStep(start);
  const lo = start * settings.minFrac, hi = start * settings.maxFrac;
  const n = Math.max(1, Math.floor((hi - lo) / step + 1e-9) + 1);
  const layer = [{ thicknessNm: lo, N: phs[0], name: model.phase.description }];
  const thicknessNm: number[] = [], cost: number[] = [];
  for (let g = 0; g < n; g++) {
    if (g % 64 === 0 && hooks.shouldStop?.()) break;
    const t = lo + g * step;
    layer[0].thicknessNm = t;
    let c = 0;
    for (let i = 0; i < used.length; i++) {
      layer[0].N = phs[i];
      const r = solveEllipsometryTMM(amb[i], layer, sub[i], used[i].wavelengthNm, aoi);
      const sp = used[i].sigmaPsi ?? DEFAULT_SCAN_SIGMA.psi, sd = used[i].sigmaDelta ?? DEFAULT_SCAN_SIGMA.delta;
      c += cap((r.psiDeg - used[i].psi) / sp) + cap(circularDiff(wrapDeltaSea(r.deltaDeg), used[i].delta) / sd);
    }
    thicknessNm.push(t); cost.push(c);
  }
  return { thicknessNm, cost, stepNm: step, wavelengthsUsed: used.length };
}

export function pickCandidates(scan: ScanResult, startNm: number, count = SCAN_CANDIDATES): number[] {
  const { thicknessNm: t, cost: c } = scan;
  const sep = SCAN_MIN_SEPARATION * startNm;
  const order = c.map((_, i) => i).sort((a, b) => c[a] - c[b]);
  const isMin = (i: number) => (i === 0 || c[i] <= c[i - 1]) && (i === c.length - 1 || c[i] <= c[i + 1]);
  const picks: number[] = [];
  const tryAdd = (i: number) => { if (picks.length < count && picks.every(p => Math.abs(t[p] - t[i]) >= sep)) picks.push(i); };
  for (const i of order) if (isMin(i)) tryAdd(i);
  for (const i of order) tryAdd(i);
  return picks.map(i => t[i]);
}

/** Mean r'² per residual of a finished stage (the unit candidates are compared in while they run). */
const stageMse = (o: FitOutcome) => (Number.isFinite(o.rssDeg2) && o.dof + o.params.filter(p => p.fitted).length > 0 ? o.rssDeg2 / (o.dof + o.params.filter(p => p.fitted).length) : Infinity);

/** One candidate fit; see the header for the two-stage rule for data without σ. */
async function fitCandidate(
  model: SemilabModel, allPoints: readonly MeasuredPoint[], fitRange: { minNm: number; maxNm: number },
  hooks: SiteFitHooks, options: FitOptions,
): Promise<{ outcome: FitOutcome; stage1Mse: number }> {
  const points = selectFitPoints(allPoints, fitRange);
  const h = { onIteration: hooks.onIteration, shouldStop: hooks.shouldStop };
  if (hasSigma(points) || options.useSigma === false) { const o = await runSemilabFitStaged(model, allPoints, fitRange, h, options); return { outcome: o, stage1Mse: stageMse(o) }; }
  const coarse = await runSemilabFitStaged(model, allPoints, fitRange, h, { ...options, defaultSigma: DEFAULT_SCAN_SIGMA });
  const stage1Mse = stageMse(coarse);
  if (hooks.shouldStop?.() || !coarse.params.some(p => p.fitted)) return { outcome: coarse, stage1Mse };
  const fine = await runSemilabFitStaged(coarse.model, allPoints, fitRange, h, options);
  const startOf = new Map(coarse.params.map(p => [p.id, p.start]));
  return { outcome: { ...fine, iterations: coarse.iterations + fine.iterations, params: fine.params.map(p => ({ ...p, start: startOf.get(p.id) ?? p.start })) }, stage1Mse };
}

export interface SiteFitHooks {
  onIteration?: (iter: number, mse: number) => void;
  onStage?: (message: string) => void;
  shouldStop?: () => boolean;
}

export interface ScannedOutcome extends FitOutcome { scan: ScanReport }

/** Fit with the optional thickness pre-scan (scan only when the thickness is fitted and `settings.enabled`). */
export async function fitWithScan(
  model: SemilabModel, allPoints: readonly MeasuredPoint[], fitRange: { minNm: number; maxNm: number },
  settings: ScanSettings, hooks: SiteFitHooks = {}, options: FitOptions = {},
): Promise<ScannedOutcome> {
  const t0 = Date.now();
  const startNm = model.phase.thicknessNm;
  const points = selectFitPoints(allPoints, fitRange);
  const empty = (): ScanReport => ({ used: false, startNm, minNm: startNm, maxNm: startNm, stepNm: 0, gridPoints: 0, wavelengthsUsed: 0, candidates: [], bestNm: null, ambiguous: null, seconds: 0 });
  const canScan = settings.enabled && model.phase.fitThickness && model.phase.type === 'dispersion' && points.length >= 3 && startNm > 0
    && settings.minFrac > 0 && settings.maxFrac > settings.minFrac;
  if (!canScan) {
    const outcome = await runSemilabFitStaged(model, allPoints, fitRange, { onIteration: hooks.onIteration, shouldStop: hooks.shouldStop }, options);
    const scan = empty(); scan.seconds = (Date.now() - t0) / 1000;
    return { ...outcome, scan };
  }

  hooks.onStage?.(`掃描膜厚 ${(startNm * settings.minFrac).toFixed(1)}–${(startNm * settings.maxFrac).toFixed(1)} nm …`);
  const sweep = scanThickness(model, points, settings, { shouldStop: hooks.shouldStop });
  const picks = pickCandidates(sweep, startNm);
  const scanCostAt = (t: number) => { let bi = 0; sweep.thicknessNm.forEach((x, i) => { if (Math.abs(x - t) < Math.abs(sweep.thicknessNm[bi] - t)) bi = i; }); return sweep.cost[bi]; };
  const candidates: ThicknessCandidate[] = picks.map(t => ({ startNm: t, scanCost: scanCostAt(t), fittedNm: null, finalCost: null, status: '未擬合' }));
  const results: { outcome: FitOutcome; cost: number; index: number }[] = [];
  let bestMse = Infinity;
  for (let i = 0; i < picks.length; i++) {
    if (hooks.shouldStop?.()) break;
    hooks.onStage?.(`候選膜厚 ${i + 1}/${picks.length}：起點 ${picks[i].toFixed(1)} nm`);
    const trial = structuredClone(model);
    trial.phase.thicknessNm = picks[i];
    let pruned = false;
    const candHooks: SiteFitHooks = {
      onStage: hooks.onStage,
      onIteration: (iter, mse) => {
        hooks.onIteration?.(iter, mse);
        if (settings.prune !== false && iter >= PRUNE_AFTER_ITERATIONS && Number.isFinite(bestMse) && mse > PRUNE_RATIO * bestMse && mse > PRUNE_MIN_MSE) pruned = true;
      },
      shouldStop: () => pruned || !!hooks.shouldStop?.(),
    };
    const { outcome, stage1Mse } = await fitCandidate(trial, allPoints, fitRange, candHooks, options);
    if (!pruned && stage1Mse < bestMse) bestMse = stage1Mse;
    const cost = robustCost(outcome.model, points);
    candidates[i].status = pruned ? '剪枝（比最佳候選差 5 倍以上）' : outcome.status;
    if (Number.isFinite(cost) && outcome.params.length) {
      candidates[i].fittedNm = outcome.model.phase.thicknessNm; candidates[i].finalCost = cost;
      if (outcome.ok || outcome.iterations > 0) results.push({ outcome, cost, index: i });
    }
  }

  const report: ScanReport = {
    used: true, startNm, minNm: startNm * settings.minFrac, maxNm: startNm * settings.maxFrac, stepNm: sweep.stepNm,
    gridPoints: sweep.thicknessNm.length, wavelengthsUsed: sweep.wavelengthsUsed, candidates, bestNm: null, ambiguous: null, seconds: 0,
  };
  if (results.length === 0) {
    const outcome = await runSemilabFitStaged(model, allPoints, fitRange, { onIteration: hooks.onIteration, shouldStop: hooks.shouldStop }, options);
    report.seconds = (Date.now() - t0) / 1000;
    return { ...outcome, warnings: [...outcome.warnings, '膜厚掃描沒有得到可用候選，改以原起點擬合。'], scan: report };
  }
  results.sort((a, b) => a.cost - b.cost);
  const best = results[0];
  report.bestNm = best.outcome.model.phase.thicknessNm;
  const sep = SCAN_MIN_SEPARATION * startNm;
  const other = results.find(r => Math.abs(r.outcome.model.phase.thicknessNm - report.bestNm!) >= sep);
  const warnings = [...best.outcome.warnings];
  if (other && other.cost < SCAN_AMBIGUITY_RATIO * best.cost) {
    report.ambiguous = { aNm: report.bestNm, bNm: other.outcome.model.phase.thicknessNm, costA: best.cost, costB: other.cost };
    warnings.push(`膜厚可能不唯一：${report.bestNm.toFixed(2)} nm（成本 ${best.cost.toPrecision(5)}）與 ${report.ambiguous.bNm.toFixed(2)} nm（成本 ${other.cost.toPrecision(5)}）擬合品質接近（第二名 < 第一名的 ${SCAN_AMBIGUITY_RATIO} 倍）；請用其他資訊判斷。`);
  }
  const params = best.outcome.params.map(p => p.id === 'thickness' ? { ...p, start: startNm } : p);
  report.seconds = (Date.now() - t0) / 1000;
  return { ...best.outcome, params, warnings, scan: report };
}
