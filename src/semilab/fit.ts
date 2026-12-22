/**
 * Semilab fit: Levenberg–Marquardt (the generic bounded optimizer in fitting/optimizer.ts) on unweighted Ψ/Δ residuals in
 * degrees, with per-parameter fit flags, optional AOI shift, a wavelength window and a single AOI.
 *
 * Quality measures
 *  - R²  — coefficient of determination, 1 − SSE/SST, over the stacked Ψ and Δ values (Δ in SEA's −90…270° convention,
 *          residuals wrapped to ±180°). The SE-2000 manual (Section 2 §5 "Data Analysis", PDF p. 31 / "Page 10 of 18") only
 *          names "coefficients of determination" and an "unbiased mean squared error (MSE)" as FOM; it prints no formula.
 *          The stacked form is an inference and is not checked against SEA's R² (no raw SEA data supplied).
 *  - 手冊 MSE — the CompleteEASE manual's MSE, shown only for comparison: 1000·sqrt(Σ‖N,C,S_mod − N,C,S_exp‖² / (3n − m)) with
 *          N = cos2Ψ, C = sin2Ψ·cosΔ, S = sin2Ψ·sinΔ. Re-implemented here; no CompleteEASE module is imported.
 *  - 2σ  — 2·sqrt(diag(s²·(JᵀJ)⁻¹)), s² = SSE/(2n − m), J = ∂residual/∂parameter at the solution (inference: SEA's "2Sigma").
 *
 * Weighted mode (only when EVERY point carries sigmaPsi and sigmaDelta, e.g. readings from an SEA screenshot): the residual is
 * r = (model − measured)/σ and is then passed through soft-L1, r' = sign(r)·sqrt(2(sqrt(1+r²) − 1)), which is ≈ r for |r| ≪ 1 and grows
 * like sqrt(2|r|) for large |r|, so outliers lose influence without touching the optimizer. The statistics (2σ) then use r'.
 * Without sigma the residuals are the plain degree residuals above, exactly as before.
 */
import { centralDifferenceJacobian, optimizeBoundedLM, OptimizationVariable } from '../fitting/optimizer';
import { FastForward } from './fastForward';
import { simulatePoint, wrapDeltaSea } from './forward';
import { MeasuredPoint, OSCILLATOR_PARAMS, oscillatorLabel, SemilabModel } from './types';

export interface ParamRef {
  id: string;
  label: string;
  unit: string;
  kind: 'thickness' | 'aoiShift' | 'epsInf' | 'A' | 'E0' | 'C' | 'Eg' | 'f' | 'G';
  fitted: boolean;
  value: number;
}

export function listParams(model: SemilabModel): ParamRef[] {
  const out: ParamRef[] = [];
  if (model.phase.type === 'dispersion') {
    out.push({ id: 'thickness', label: `${model.phase.description || 'Phase 1'} 厚度`, unit: 'nm', kind: 'thickness', fitted: model.phase.fitThickness, value: model.phase.thicknessNm });
    model.phase.dispersion.oscillators.forEach((osc, idx) => {
      for (const spec of OSCILLATOR_PARAMS[osc.type]) {
        out.push({ id: `${osc.id}:${spec.key}`, label: `${oscillatorLabel(osc, idx)} ${spec.label}`, unit: spec.unit, kind: spec.key as ParamRef['kind'], fitted: !!osc.fit[spec.key], value: osc.values[spec.key] });
      }
    });
    out.push({ id: 'epsInf', label: 'Eps_inf', unit: '', kind: 'epsInf', fitted: model.phase.dispersion.epsInfFit, value: model.phase.dispersion.epsInf });
  } else {
    out.push({ id: 'thickness', label: `${model.phase.description || 'Phase 1'} 厚度`, unit: 'nm', kind: 'thickness', fitted: model.phase.fitThickness, value: model.phase.thicknessNm });
  }
  out.push({ id: 'aoiShift', label: 'AOI shift', unit: '°', kind: 'aoiShift', fitted: model.fitAoiShift, value: model.aoiShiftDeg });
  return out;
}

export function setParam(model: SemilabModel, id: string, value: number): void {
  if (id === 'thickness') model.phase.thicknessNm = value;
  else if (id === 'aoiShift') model.aoiShiftDeg = value;
  else if (id === 'epsInf') model.phase.dispersion.epsInf = value;
  else {
    const [oscId, key] = id.split(':');
    const osc = model.phase.dispersion.oscillators.find(o => o.id === oscId);
    if (osc) osc.values[key] = value;
  }
}

/** Box bounds around the starting value (the optimizer works in normalised box coordinates, so they must be reasonably tight). */
export function boundsFor(kind: ParamRef['kind'], v: number): [number, number] {
  const rel = (lo: number, hi: number): [number, number] => v > 0 ? [v * lo, v * hi] : v < 0 ? [v * hi, v * lo] : [-1, 1];
  switch (kind) {
    case 'thickness': return v > 0 ? [v * 0.5, v * 2] : [0, 1000];
    case 'aoiShift': return [v - 3, v + 3];
    case 'epsInf': return v > 0 ? [v * 0.5, v * 2] : [v - 5, v + 5];
    case 'E0': case 'Eg': return rel(0.5, 2);
    case 'C': return rel(0.2, 5);
    case 'A': case 'f': case 'G': return rel(0.1, 10);
  }
}

/** Soft-L1 robust transform: sign(r)·sqrt(2(sqrt(1+r²) − 1)). */
export function softL1(r: number): number {
  const a = Math.sqrt(2 * (Math.sqrt(1 + r * r) - 1));
  return r < 0 ? -a : a;
}

/** True when every point has positive finite σΨ and σΔ (the weighted, robust mode applies). */
export function hasSigma(points: readonly MeasuredPoint[]): boolean {
  return points.length > 0 && points.every(p => Number.isFinite(p.sigmaPsi) && Number.isFinite(p.sigmaDelta) && p.sigmaPsi! > 0 && p.sigmaDelta! > 0);
}

export function circularDiff(a: number, b: number): number {
  return ((a - b + 180) % 360 + 360) % 360 - 180;
}

export function selectFitPoints(points: readonly MeasuredPoint[], range: { minNm: number; maxNm: number }): MeasuredPoint[] {
  return points.filter(p => p.wavelengthNm >= range.minNm - 1e-9 && p.wavelengthNm <= range.maxNm + 1e-9);
}

export interface FitMetrics {
  nPoints: number; nParams: number;
  r2: number | null; r2Psi: number | null; r2Delta: number | null;
  manualMse: number | null;
  rmsePsi: number; rmseDelta: number;
}

const ncs = (psiDeg: number, deltaDeg: number): number[] => {
  const p = 2 * psiDeg * Math.PI / 180, d = deltaDeg * Math.PI / 180;
  return [Math.cos(p), Math.sin(p) * Math.cos(d), Math.sin(p) * Math.sin(d)];
};

export function computeMetrics(model: SemilabModel, points: readonly MeasuredPoint[], nParams: number): FitMetrics {
  const n = points.length;
  if (n === 0) return { nPoints: 0, nParams, r2: null, r2Psi: null, r2Delta: null, manualMse: null, rmsePsi: NaN, rmseDelta: NaN };
  let ssePsi = 0, sseDelta = 0, rss = 0, meanPsi = 0, meanDelta = 0;
  const expDelta = points.map(p => wrapDeltaSea(p.delta));
  points.forEach((p, i) => { meanPsi += p.psi; meanDelta += expDelta[i]; });
  meanPsi /= n; meanDelta /= n;
  let sstPsi = 0, sstDelta = 0;
  points.forEach((p, i) => {
    const m = simulatePoint(model, p.wavelengthNm);
    const rp = m.psi - p.psi, rd = circularDiff(m.delta, p.delta);
    ssePsi += rp * rp; sseDelta += rd * rd;
    sstPsi += (p.psi - meanPsi) ** 2; sstDelta += (expDelta[i] - meanDelta) ** 2;
    const a = ncs(m.psi, m.delta), b = ncs(p.psi, p.delta);
    for (let k = 0; k < 3; k++) rss += (a[k] - b[k]) ** 2;
  });
  const ratio = (sse: number, sst: number) => sst > 0 ? 1 - sse / sst : null;
  const dof = 3 * n - nParams;
  return {
    nPoints: n, nParams,
    r2: ratio(ssePsi + sseDelta, sstPsi + sstDelta), r2Psi: ratio(ssePsi, sstPsi), r2Delta: ratio(sseDelta, sstDelta),
    manualMse: dof > 0 ? 1000 * Math.sqrt(rss / dof) : null,
    rmsePsi: Math.sqrt(ssePsi / n), rmseDelta: Math.sqrt(sseDelta / n),
  };
}

function safeMetrics(model: SemilabModel, points: readonly MeasuredPoint[], nParams: number): FitMetrics {
  try { return computeMetrics(model, points, nParams); }
  catch { return { nPoints: points.length, nParams, r2: null, r2Psi: null, r2Delta: null, manualMse: null, rmsePsi: NaN, rmseDelta: NaN }; }
}

export interface ParamResult extends ParamRef { start: number; sigma2: number | null; atBound: boolean; min?: number; max?: number }

export interface FitOptions {
  /** Replace the default box bounds of single parameters (key = ParamRef.id). */
  bounds?: Record<string, [number, number]>;
  /** false: ignore σ even when the points have it. Default true. */
  useSigma?: boolean;
  /** Points without σ are weighted with these σ (soft-L1 robust mode) instead of the plain degree residuals. Used only for the coarse pre-stage. */
  defaultSigma?: { psi: number; delta: number };
  maxIterations?: number;
}

export interface FitOutcome {
  ok: boolean;
  status: string;
  message: string;
  iterations: number;
  params: ParamResult[];
  metrics: FitMetrics;
  /** Model after the fit (fitted values applied). */
  model: SemilabModel;
  fitRange: { minNm: number; maxNm: number };
  /** Σ residual² — in degrees² (unweighted) or dimensionless after σ and soft-L1 (weighted). */
  rssDeg2: number;
  dof: number;
  weighted: boolean;
  /** Plain-language warnings, e.g. parameters that ran into their bounds. */
  warnings: string[];
}

/** Invert a symmetric positive matrix by Gauss–Jordan with partial pivoting; null when (numerically) singular. */
function invert(a: number[][]): number[][] | null {
  const n = a.length;
  const m = a.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  let maxPivot = 0, minPivot = Infinity;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    const pivot = Math.abs(m[p][c]);
    if (!(pivot > 0)) return null;
    maxPivot = Math.max(maxPivot, pivot); minPivot = Math.min(minPivot, pivot);
    [m[c], m[p]] = [m[p], m[c]];
    const d = m[c][c];
    for (let j = 0; j < 2 * n; j++) m[c][j] /= d;
    for (let r = 0; r < n; r++) if (r !== c) { const f = m[r][c]; if (f !== 0) for (let j = 0; j < 2 * n; j++) m[r][j] -= f * m[c][j]; }
  }
  if (minPivot / maxPivot < 1e-13) return null;
  return m.map(row => row.slice(n));
}

export async function runSemilabFit(
  model: SemilabModel,
  allPoints: readonly MeasuredPoint[],
  fitRange: { minNm: number; maxNm: number },
  hooks: { onIteration?: (iter: number, mse: number) => void; shouldStop?: () => boolean } = {},
  options: FitOptions = {},
): Promise<FitOutcome> {
  const points = selectFitPoints(allPoints, fitRange);
  const weighted = options.useSigma !== false && (hasSigma(points) || !!options.defaultSigma);
  const refs = listParams(model);
  const fitted = refs.filter(r => r.fitted);
  const nParams = fitted.length;
  const start = structuredClone(model);
  const base = (status: string, message: string, ok: boolean): FitOutcome => ({
    ok, status, message, iterations: 0, model: start, fitRange, rssDeg2: NaN, dof: 2 * points.length - nParams, weighted, warnings: [],
    params: refs.map(r => ({ ...r, start: r.value, sigma2: null, atBound: false })), metrics: safeMetrics(start, points, nParams),
  });
  if (points.length < 3) return base('no-data', `擬合範圍內只有 ${points.length} 個量測點，需要至少 3 個。`, false);
  if (nParams === 0) return base('no-params', '沒有勾選任何要擬合的參數。', false);
  if (2 * points.length <= nParams) return base('underdetermined', `資料量 2n = ${2 * points.length} 不大於參數數 ${nParams}。`, false);

  const variables: OptimizationVariable[] = fitted.map(r => { const [min, max] = options.bounds?.[r.id] ?? boundsFor(r.kind, r.value); return { id: r.id, name: r.label, value: r.value, min, max }; });
  const work = structuredClone(model);
  let fast: FastForward | null = null;
  const psiBuf = new Float64Array(points.length), deltaBuf = new Float64Array(points.length);
  const residuals = (p: number[]): number[] => {
    fitted.forEach((r, i) => setParam(work, r.id, p[i]));
    fast ??= new FastForward(model, points.map(q => q.wavelengthNm));
    fast.evaluate(work, psiBuf, deltaBuf);
    const out = new Array<number>(points.length * 2);
    for (let i = 0; i < points.length; i++) {
      const rp = psiBuf[i] - points[i].psi, rd = circularDiff(deltaBuf[i], points[i].delta);
      if (weighted) { out[2 * i] = softL1(rp / (points[i].sigmaPsi ?? options.defaultSigma!.psi)); out[2 * i + 1] = softL1(rd / (points[i].sigmaDelta ?? options.defaultSigma!.delta)); }
      else { out[2 * i] = rp; out[2 * i + 1] = rd; }
    }
    return out;
  };

  let result;
  try {
    result = await optimizeBoundedLM(variables, residuals, {
      maxIterations: options.maxIterations ?? 300, numericalSafety: true, isAngularResidual: () => false,
      onIteration: (iter, cost) => hooks.onIteration?.(iter, cost),
      shouldStop: hooks.shouldStop,
    });
  } catch (e) {
    return base('error', `擬合中止：${e instanceof Error ? e.message : String(e)}`, false);
  }

  const finalValues = result.finalParams;
  const fittedModel = structuredClone(model);
  fitted.forEach((r, i) => setParam(fittedModel, r.id, finalValues[i]));

  // Statistics at the solution.
  const r0 = residuals(finalValues);
  const rss = r0.reduce((s, x) => s + x * x, 0), dof = r0.length - nParams, s2 = dof > 0 ? rss / dof : NaN;
  let sigma2: (number | null)[] = fitted.map(() => null);
  try {
    // centralDifferenceJacobian differentiates in the optimizer's normalised box coordinate u = (p − min)/(max − min);
    // a standard error in u is converted back to the physical parameter by the box span.
    const J = centralDifferenceJacobian(variables, finalValues, residuals, () => false);
    const N = fitted.map((_, a) => fitted.map((__, b) => J.reduce((s, row) => s + row[a] * row[b], 0)));
    const d = N.map((row, i) => Math.sqrt(row[i]));
    if (d.every(x => x > 0) && dof > 0) {
      const inv = invert(N.map((row, i) => row.map((x, j) => x / (d[i] * d[j]))));
      if (inv) sigma2 = fitted.map((_, i) => 2 * Math.sqrt(Math.max(0, s2 * inv[i][i])) / d[i] * (variables[i].max - variables[i].min));
    }
  } catch { /* leave 2σ empty */ }

  const params: ParamResult[] = refs.map(r => {
    const i = fitted.findIndex(f => f.id === r.id);
    if (i < 0) return { ...r, start: r.value, sigma2: null, atBound: false };
    const v = variables[i], span = v.max - v.min;
    const u = span > 0 ? (finalValues[i] - v.min) / span : 0.5;
    return { ...r, start: r.value, value: finalValues[i], sigma2: sigma2[i], atBound: u < 1e-6 || u > 1 - 1e-6, min: v.min, max: v.max };
  });
  const warnings = params.filter(p => p.fitted && p.atBound).map(p =>
    `「${p.label}」碰到擬合界限 [${Number(p.min!.toPrecision(5))}, ${Number(p.max!.toPrecision(5))}]（值 ${Number(p.value.toPrecision(6))}）：結果不可信，請放寬界限、檢查起點或固定該參數。`);
  return {
    ok: result.converged || result.improved, status: result.status, message: result.message, iterations: result.iterations,
    params, metrics: safeMetrics(fittedModel, points, nParams), model: fittedModel, fitRange, rssDeg2: rss, dof, weighted, warnings,
  };
}

/**
 * Fit in two stages when an oscillator's fitted amplitude starts at (almost) zero. With f ≈ 0 the model does not depend on that
 * oscillator's E0 / Γ at all, so a joint fit lets them drift before the amplitude has grown. Stage 1 therefore holds those shape
 * parameters; stage 2 releases everything from the stage-1 result. Without such an oscillator this is exactly runSemilabFit.
 */
export async function runSemilabFitStaged(
  model: SemilabModel,
  allPoints: readonly MeasuredPoint[],
  fitRange: { minNm: number; maxNm: number },
  hooks: { onIteration?: (iter: number, mse: number) => void; shouldStop?: () => boolean } = {},
  options: FitOptions = {},
): Promise<FitOutcome> {
  const tiny = model.phase.type === 'dispersion'
    ? model.phase.dispersion.oscillators.filter(o => {
      const amp = o.type === 'Tauc-Lorentz' ? 'A' : 'f';
      return o.fit[amp] && Math.abs(o.values[amp]) < 1e-3;
    }) : [];
  if (tiny.length === 0) return runSemilabFit(model, allPoints, fitRange, hooks, options);
  const stage1 = structuredClone(model);
  for (const t of tiny) {
    const o = stage1.phase.dispersion.oscillators.find(x => x.id === t.id)!;
    for (const k of Object.keys(o.fit)) if (k !== (o.type === 'Tauc-Lorentz' ? 'A' : 'f')) o.fit[k] = false;
  }
  const first = await runSemilabFit(stage1, allPoints, fitRange, hooks, options);
  if (hooks.shouldStop?.() || first.params.every(p => !p.fitted)) return first;
  const stage2 = structuredClone(first.model);
  for (const t of tiny) {
    const src = model.phase.dispersion.oscillators.find(x => x.id === t.id)!;
    const o = stage2.phase.dispersion.oscillators.find(x => x.id === t.id)!;
    o.fit = { ...src.fit };
  }
  const second = await runSemilabFit(stage2, allPoints, fitRange, hooks, options);
  const startOf = new Map(listParams(model).map(r => [r.id, r.value]));
  return { ...second, iterations: first.iterations + second.iterations, params: second.params.map(p => ({ ...p, start: startOf.get(p.id) ?? p.start })) };
}
