/**
 * Automatic start of the Ψ/Δ fit (no E-FIT): only the measured curve is needed.
 *
 *  A. ≥ 420 nm, Cauchy with k = 0: the thickness is swept over 20–2000 nm (or 0.5–1.5 × the approximate thickness when one is given)
 *     for each refractive-index start A = 1.45, 1.6, 1.8 (B = 0.005, C = 0). The lowest local minima of every sweep are candidates
 *     (≤ 4 per start, ≥ max(5 nm, 3 %) apart); each is fitted (thickness, A, B; σ-weighted soft-L1 first, then the plain fit) and ranked by
 *     Σ min(r², 25) with σ = Ψ 0.5°, Δ 3° (same cost as the pre-scan in scan.ts).
 *  B. transparent: from the best distinct candidates (≤ 3) the whole fit range is fitted (thickness, A, B, C; D = E = F = 0).
 *     absorbing:   Tauc-Lorentz + Lorentz. Tauc-Lorentz starts with Eg at the photon energy of the shortest measured wavelength,
 *                  E0 = Eg + 2 eV, C = 2 eV; its A and Eps_inf are the linear least-squares match of ε1 to the Cauchy n² of stage A
 *                  (≥ 420 nm). The Lorentz peak position is searched: E0 every 0.1 eV over the measured photon energies (Γ = 0.3 eV),
 *                  each fitting f (bounds 0–0.5), thickness and Eps_inf on ≤ 240 wavelengths; the 3 best (≥ 0.3 eV apart) are fitted over
 *                  the whole range with thickness, Eps_inf and every oscillator parameter free. While no result has a residual below the
 *                  warning level, the search is repeated with the Tauc-Lorentz Eg start 0.5 and 1 eV lower. Nothing pushes k down.
 *  The cheapest result wins. Warnings: a different thickness (≥ 3 % apart) costs < 1.5 × the winner → "膜厚可能不唯一"; RMSE Ψ > 0.5° or
 *  Δ > 2° after the fit → "殘差仍明顯偏大".
 */
import { taucLorentzEpsilon, HC_EV_NM } from './dispersion';
import { FitOptions, FitOutcome, runSemilabFitStaged, selectFitPoints } from './fit';
import { normalizeFilm } from './film';
import { newOscillatorId } from './seaImport';
import { DEFAULT_SCAN_SIGMA, robustCost, ScanReport, scanThickness, SiteFitHooks, ThicknessCandidate } from './scan';
import { composeModel, SharedStructure, SiteParams } from './state';
import { MeasuredPoint, SemilabModel } from './types';

export type AutoKind = 'transparent' | 'absorbing';
export const AUTO_MIN_NM = 420;
export const AUTO_N_STARTS = [1.45, 1.6, 1.8];
export const AUTO_RANGE_NM: [number, number] = [20, 2000];
export const RESIDUAL_WARN = { psi: 0.5, delta: 2 };
const EG_OFFSETS_EV = [0, 0.5, 1.0], CAND_PER_START = 4, STAGE_B_CANDIDATES = 3, PEAK_STEP_EV = 0.1, PEAK_GAMMA = 0.3, PEAK_KEEP = 3, PEAK_SEP_EV = 0.3, SEARCH_MAX_WL = 240;

export interface AutoOutcome extends FitOutcome { scan: ScanReport; shared: SharedStructure; auto: AutoKind }

const sep = (a: number, b: number) => Math.abs(a - b) >= Math.max(5, 0.03 * Math.max(a, b));

/** Local minima of a sweep, cheapest first, ≥ max(5 nm, 3 %) apart. */
function minima(t: number[], c: number[], count: number): { t: number; cost: number }[] {
  const isMin = (i: number) => (i === 0 || c[i] <= c[i - 1]) && (i === c.length - 1 || c[i] <= c[i + 1]);
  const order = c.map((_, i) => i).filter(isMin).sort((a, b) => c[a] - c[b]);
  const out: { t: number; cost: number }[] = [];
  for (const i of order) { if (out.length >= count) break; if (out.every(o => sep(o.t, t[i]))) out.push({ t: t[i], cost: c[i] }); }
  return out;
}

/** Coarse σ-weighted soft-L1 fit, then the plain fit from its result (as fitCandidate in scan.ts). */
async function twoStage(model: SemilabModel, points: readonly MeasuredPoint[], range: { minNm: number; maxNm: number }, hooks: SiteFitHooks, options: FitOptions = {}): Promise<FitOutcome> {
  const h = { onIteration: hooks.onIteration, shouldStop: hooks.shouldStop };
  const coarse = await runSemilabFitStaged(model, points, range, h, { ...options, defaultSigma: DEFAULT_SCAN_SIGMA, maxIterations: options.maxIterations ?? 150 });
  if (hooks.shouldStop?.() || !coarse.params.some(p => p.fitted) || coarse.status === 'model-error') return coarse;
  return runSemilabFitStaged(coarse.model, points, range, h, options);
}

const stride = (pts: readonly MeasuredPoint[], max: number) => { const s = Math.max(1, Math.ceil(pts.length / max)); return pts.filter((_, i) => i % s === 0); };

function cauchyParams(base: SiteParams, d: number, A: number, B: number, C: number, fitC: boolean): SiteParams {
  const p = structuredClone(base);
  p.thicknessNm = d; p.fitThickness = true;
  p.film = normalizeFilm(p.film);
  p.film.cauchy = { values: { A, B, C, D: 0, E: 0, F: 0 }, fit: { A: true, B: true, C: fitC, D: false, E: false, F: false } };
  return p;
}

/** Tauc-Lorentz + Lorentz start whose ε1 matches n² of the stage-A Cauchy fit (linear least squares in Eps_inf and the TL amplitude). */
function absorbingStart(base: SiteParams, stageA: SemilabModel, pointsA: readonly MeasuredPoint[], allPoints: readonly MeasuredPoint[], peakEv: number, egOffset: number): SiteParams {
  const lambdaMin = Math.min(...allPoints.map(p => p.wavelengthNm));
  const Eg = HC_EV_NM / lambdaMin - egOffset, E0 = Eg + 2, C = 2;
  const cv = stageA.phase.film!.cauchy.values;
  let s1 = 0, sg = 0, sgg = 0, sy = 0, sgy = 0;
  for (const p of stride(pointsA, 60)) {
    const l2 = (p.wavelengthNm / 1000) ** 2, n = cv.A + cv.B / l2 + cv.C / (l2 * l2), y = n * n;
    const gE = taucLorentzEpsilon(HC_EV_NM / p.wavelengthNm, 1, E0, C, Eg).e1;
    s1 += 1; sg += gE; sgg += gE * gE; sy += y; sgy += gE * y;
  }
  const det = s1 * sgg - sg * sg;
  let A = det !== 0 ? (s1 * sgy - sg * sy) / det : NaN, epsInf = det !== 0 ? (sy - A * sg) / s1 : NaN;
  if (!(A > 0) || !Number.isFinite(epsInf)) { A = 1; epsInf = (sy - A * sg) / s1; }
  const p = structuredClone(base);
  p.thicknessNm = stageA.phase.thicknessNm; p.fitThickness = true; p.epsInf = epsInf; p.epsInfFit = true;
  p.oscillators = [
    { id: newOscillatorId(), type: 'Tauc-Lorentz', values: { A, E0, C, Eg }, fit: { A: false, E0: false, C: false, Eg: false } },
    { id: newOscillatorId(), type: 'Lorentz', values: { f: 0.005, E0: peakEv, G: PEAK_GAMMA }, fit: { f: true, E0: false, G: false } },
  ];
  return p;
}

/**
 * Runs the automatic start on one curve. `base` supplies everything that is not set here (AOI shift and its flag, the film parameters
 * of other types). Returns the fitted model and the shared structure with the phase type it used (cauchy / dispersion).
 */
export async function autoFit(
  shared: SharedStructure, base: SiteParams, allPoints: readonly MeasuredPoint[], fitRange: { minNm: number; maxNm: number },
  kind: AutoKind, approxThicknessNm: number | null, hooks: SiteFitHooks = {},
): Promise<AutoOutcome> {
  const t0 = Date.now();
  const points = selectFitPoints(allPoints, fitRange);
  const shC: SharedStructure = { ...shared, phase: { ...shared.phase, type: 'cauchy' } };
  const shD: SharedStructure = { ...shared, phase: { ...shared.phase, type: 'dispersion' } };
  const rangeA = { minNm: Math.max(AUTO_MIN_NM, fitRange.minNm), maxNm: fitRange.maxNm };
  let pointsA = selectFitPoints(allPoints, rangeA);
  const notes: string[] = [];
  if (pointsA.length < 20) {
    // too little data at ≥ 420 nm: use the longer-wavelength half of the fit range (said in the warnings)
    const mid = points.length ? points[Math.floor(points.length / 2)].wavelengthNm : rangeA.minNm;
    rangeA.minNm = mid; pointsA = selectFitPoints(allPoints, rangeA);
    notes.push(`≥ ${AUTO_MIN_NM} nm 的資料不足，第一步改用 ${mid.toFixed(0)} nm 以上的資料。`);
  }
  const [lo, hi] = approxThicknessNm && approxThicknessNm > 0 ? [0.5 * approxThicknessNm, 1.5 * approxThicknessNm] : AUTO_RANGE_NM;
  const startNm = (lo + hi) / 2;
  const empty = (): ScanReport => ({ used: true, startNm, minNm: lo, maxNm: hi, stepNm: 0, gridPoints: 0, wavelengthsUsed: 0, candidates: [], bestNm: null, ambiguous: null, seconds: 0 });
  if (points.length < 3 || pointsA.length < 3) {
    const o = await runSemilabFitStaged(composeModel(shC, cauchyParams(base, startNm, 1.5, 0.005, 0, false)), allPoints, fitRange);
    return { ...o, ok: false, status: 'no-data', message: `擬合範圍內的量測點不足（${points.length} 點）。`, scan: empty(), shared: shC, auto: kind };
  }

  // ── A. sweep + candidates (≥ 420 nm, Cauchy k = 0) ──
  hooks.onStage?.(`第 1 步：在 ≥ ${rangeA.minNm.toFixed(0)} nm 掃膜厚 ${lo.toFixed(0)}–${hi.toFixed(0)} nm（折射率起點 ${AUTO_N_STARTS.join('、')}）…`);
  const starts: { t: number; cost: number; n0: number }[] = [];
  let stepNm = 0, gridPoints = 0, wavelengthsUsed = 0;
  for (const n0 of AUTO_N_STARTS) {
    if (hooks.shouldStop?.()) break;
    const m = composeModel(shC, cauchyParams(base, startNm, n0, 0.005, 0, false));
    const sweep = scanThickness(m, pointsA, { enabled: true, minFrac: lo / startNm, maxFrac: hi / startNm }, { shouldStop: hooks.shouldStop });
    stepNm = sweep.stepNm; gridPoints += sweep.thicknessNm.length; wavelengthsUsed = sweep.wavelengthsUsed;
    for (const c of minima(sweep.thicknessNm, sweep.cost, CAND_PER_START)) starts.push({ ...c, n0 });
  }
  starts.sort((a, b) => a.cost - b.cost);
  const candidates: ThicknessCandidate[] = starts.map(s => ({ startNm: s.t, scanCost: s.cost, fittedNm: null, finalCost: null, status: `n 起點 ${s.n0}` }));
  const fittedA: { model: SemilabModel; cost: number }[] = [];
  for (let i = 0; i < starts.length; i++) {
    if (hooks.shouldStop?.()) break;
    hooks.onStage?.(`第 1 步：候選 ${i + 1}/${starts.length}（起點 ${starts[i].t.toFixed(1)} nm，n ${starts[i].n0}）`);
    const o = await twoStage(composeModel(shC, cauchyParams(base, starts[i].t, starts[i].n0, 0.005, 0, false)), pointsA, rangeA, hooks);
    const cost = robustCost(o.model, pointsA);
    candidates[i].fittedNm = o.model.phase.thicknessNm; candidates[i].finalCost = cost; candidates[i].status = `n 起點 ${starts[i].n0}；${o.status}`;
    if (Number.isFinite(cost)) fittedA.push({ model: o.model, cost });
  }
  fittedA.sort((a, b) => a.cost - b.cost);
  const distinct: { model: SemilabModel; cost: number }[] = [];
  for (const f of fittedA) if (distinct.length < STAGE_B_CANDIDATES && distinct.every(d => sep(d.model.phase.thicknessNm, f.model.phase.thicknessNm))) distinct.push(f);
  const report: ScanReport = { used: true, startNm, minNm: lo, maxNm: hi, stepNm, gridPoints, wavelengthsUsed, candidates, bestNm: distinct[0]?.model.phase.thicknessNm ?? null, ambiguous: null, seconds: 0 };
  if (!distinct.length) {
    const o = await runSemilabFitStaged(composeModel(shC, cauchyParams(base, startNm, 1.5, 0.005, 0, false)), allPoints, fitRange, hooks);
    report.seconds = (Date.now() - t0) / 1000;
    return { ...o, warnings: [...notes, ...o.warnings, '膜厚掃描沒有得到可用候選。'], scan: report, shared: shC, auto: kind };
  }

  // ── B. whole range ──
  const finals: { outcome: FitOutcome; cost: number; shared: SharedStructure }[] = [];
  if (kind === 'transparent') {
    for (let i = 0; i < distinct.length; i++) {
      if (hooks.shouldStop?.()) break;
      const v = distinct[i].model.phase.film!.cauchy.values;
      hooks.onStage?.(`第 2 步（透明膜）：全範圍擬合膜厚、A、B、C（候選 ${i + 1}/${distinct.length}，${distinct[i].model.phase.thicknessNm.toFixed(1)} nm）`);
      const o = await twoStage(composeModel(shC, cauchyParams(base, distinct[i].model.phase.thicknessNm, v.A, v.B, 0, true)), allPoints, fitRange, hooks);
      finals.push({ outcome: o, cost: robustCost(o.model, points), shared: shC });
    }
  } else {
    const eHi = HC_EV_NM / Math.min(...points.map(p => p.wavelengthNm)), eLo = HC_EV_NM / Math.max(...points.map(p => p.wavelengthNm));
    const search = stride(points, SEARCH_MAX_WL);
    const good = (o: FitOutcome) => o.metrics.rmsePsi <= RESIDUAL_WARN.psi && o.metrics.rmseDelta <= RESIDUAL_WARN.delta;
    let anyGood = false;
    for (let i = 0; i < Math.min(2, distinct.length); i++) {
      const stageA = distinct[i].model;
      // Eg start: the shortest measured wavelength first, then 0.5 and 1 eV lower, until the residual is no longer clearly large.
      // Once one thickness candidate is good, the others are tried only with the first Eg start (for the "膜厚可能不唯一" check).
      for (const egOffset of anyGood ? EG_OFFSETS_EV.slice(0, 1) : EG_OFFSETS_EV) {
        if (hooks.shouldStop?.()) break;
        const peaks: { ev: number; cost: number; model: SemilabModel }[] = [];
        for (let e = eLo + PEAK_STEP_EV / 2; e < eHi; e += PEAK_STEP_EV) {
          if (hooks.shouldStop?.()) break;
          hooks.onStage?.(`第 2 步（有吸收）：找吸收峰位置 ${(HC_EV_NM / e).toFixed(0)} nm（膜厚候選 ${i + 1}${egOffset ? `，Eg 起點再低 ${egOffset} eV` : ''}）`);
          const p = absorbingStart(base, stageA, pointsA, points, e, egOffset);
          const m = composeModel(shD, p);
          const fId = `${p.oscillators[1].id}:f`;
          const o = await runSemilabFitStaged(m, search, fitRange, { shouldStop: hooks.shouldStop }, { defaultSigma: DEFAULT_SCAN_SIGMA, maxIterations: 40, bounds: { [fId]: [0, 0.5] } });
          peaks.push({ ev: e, cost: robustCost(o.model, search), model: o.model });
        }
        peaks.sort((a, b) => a.cost - b.cost);
        const keep: typeof peaks = [];
        for (const pk of peaks) if (keep.length < PEAK_KEEP && keep.every(k => Math.abs(k.ev - pk.ev) >= PEAK_SEP_EV)) keep.push(pk);
        let found = false;
        for (let j = 0; j < keep.length; j++) {
          if (hooks.shouldStop?.()) break;
          hooks.onStage?.(`第 3 步（有吸收）：全範圍擬合膜厚、Eps_inf 與振子參數（峰起點 ${(HC_EV_NM / keep[j].ev).toFixed(0)} nm，${j + 1}/${keep.length}）`);
          const m = structuredClone(keep[j].model);
          m.phase.fitThickness = true; m.phase.dispersion.epsInfFit = true;
          for (const o of m.phase.dispersion.oscillators) for (const k of Object.keys(o.values)) o.fit[k] = true;
          const o = await twoStage(m, allPoints, fitRange, hooks);
          finals.push({ outcome: o, cost: robustCost(o.model, points), shared: shD });
          if (o.status !== 'model-error' && good(o)) found = true;
        }
        if (found) { anyGood = true; break; }
      }
    }
  }
  const usable = finals.filter(f => Number.isFinite(f.cost) && f.outcome.status !== 'model-error').sort((a, b) => a.cost - b.cost);
  report.seconds = (Date.now() - t0) / 1000;
  if (!usable.length) {
    const best = finals[0]?.outcome ?? await runSemilabFitStaged(distinct[0].model, allPoints, fitRange);
    return { ...best, ok: false, warnings: [...notes, ...best.warnings, '自動擬合沒有得到可用結果。'], scan: report, shared: kind === 'transparent' ? shC : shD, auto: kind };
  }
  const best = usable[0];
  report.bestNm = best.outcome.model.phase.thicknessNm;
  const warnings = [...notes, ...best.outcome.warnings];
  const other = usable.find(u => sep(u.outcome.model.phase.thicknessNm, report.bestNm!));
  if (other && other.cost < 1.5 * best.cost) {
    report.ambiguous = { aNm: report.bestNm, bNm: other.outcome.model.phase.thicknessNm, costA: best.cost, costB: other.cost };
    warnings.push(`膜厚可能不唯一：${report.bestNm.toFixed(2)} nm 與 ${other.outcome.model.phase.thicknessNm.toFixed(2)} nm 的擬合品質接近（成本 ${best.cost.toPrecision(4)} 與 ${other.cost.toPrecision(4)}），請用其他資訊確認膜厚。`);
  }
  const m = best.outcome.metrics;
  if (m.rmsePsi > RESIDUAL_WARN.psi || m.rmseDelta > RESIDUAL_WARN.delta) {
    warnings.push(`擬合後殘差仍明顯偏大（RMSE Ψ ${m.rmsePsi.toFixed(3)}°、Δ ${m.rmseDelta.toFixed(3)}°）：${kind === 'transparent' ? '這片膜可能有吸收，請改用「有吸收」或調整模型；' : ''}結果不可信，請勿直接使用。`);
  }
  // report the start as the user's (no thickness given → the stage-A sweep)
  const params = best.outcome.params.map(p => p.id === 'thickness' ? { ...p, start: startNm } : p);
  return { ...best.outcome, params, warnings, scan: report, shared: best.shared, auto: kind };
}
