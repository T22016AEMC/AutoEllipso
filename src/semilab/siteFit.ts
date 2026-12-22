/**
 * Fitting one site, and applying one site's model to every site that has a measured curve.
 * No DOM; the page passes progress / stop callbacks.
 */
import { autoFit, AutoKind } from './autoFit';
import { negativeKRanges, negativeKWarning } from './film';
import { phaseNk } from './forward';
import { pointsForAoi } from './measured';
import { fitWithScan, ScanSettings, ScannedOutcome, SiteFitHooks } from './scan';
import { composeModel, SharedStructure, SiteFitRecord, SiteParams, SiteState, SiteCurve } from './state';
import { MeasuredPoint, SemilabModel } from './types';

export function curvePoints(curve: SiteCurve | null, aoiDeg: number): MeasuredPoint[] {
  return curve ? pointsForAoi(curve, aoiDeg) : [];
}

function paramsFromModel(m: SemilabModel): SiteParams {
  return {
    thicknessNm: m.phase.thicknessNm, fitThickness: m.phase.fitThickness,
    epsInf: m.phase.dispersion.epsInf, epsInfFit: m.phase.dispersion.epsInfFit, oscillators: m.phase.dispersion.oscillators,
    aoiShiftDeg: m.aoiShiftDeg, fitAoiShift: m.fitAoiShift,
    ...(m.phase.film ? { film: m.phase.film } : {}),
  };
}

function nkAt(model: SemilabModel, wl: number): { n: number | null; k: number | null } {
  try { const v = phaseNk(model, wl); return { n: v.n, k: v.k }; } catch { return { n: null, k: null }; }
}

export interface SiteFitResult { record: SiteFitRecord; params: SiteParams; outcome: ScannedOutcome }

/** Fits one set of parameters to one curve (pre-scan included) and packages the result. */
export async function fitSiteCurve(
  shared: SharedStructure, params: SiteParams, curve: SiteCurve,
  fitRange: { minNm: number; maxNm: number }, scan: ScanSettings, hooks: SiteFitHooks = {},
): Promise<SiteFitResult> {
  const t0 = Date.now();
  const model = composeModel(shared, structuredClone(params));
  const points = curvePoints(curve, model.aoiDeg);
  const outcome = await fitWithScan(model, points, fitRange, scan, hooks);
  const fittedParams = paramsFromModel(structuredClone(outcome.model));
  const at632 = nkAt(outcome.model, 632.8), at248 = nkAt(outcome.model, 248);
  const warnings = [...outcome.warnings];
  const negK = negativeKWarning(negativeKRanges(outcome.model.phase.type, outcome.model.phase.film, points.map(p => p.wavelengthNm)));
  if (negK) warnings.push(negK);
  if (curve.source === 'screenshot') warnings.push('來源：截圖。2σ 僅供參考（σ 由像素估計，且重疊處讀到的是 SEA 擬合線，不是獨立量測）。');
  const record: SiteFitRecord = {
    at: new Date().toISOString(), source: curve.source,
    ok: outcome.ok, status: outcome.status, message: outcome.message, iterations: outcome.iterations, weighted: outcome.weighted,
    params: outcome.params, metrics: outcome.metrics, warnings, scan: outcome.scan.used ? outcome.scan : null,
    fitted: fittedParams,
    n248: at248.n, k248: at248.k, n6328: at632.n, k6328: at632.k, seconds: (Date.now() - t0) / 1000,
  };
  // Separate objects: editing the working parameters afterwards must not change the frozen fit record (fitIsCurrent, exports).
  return { record, params: structuredClone(fittedParams), outcome };
}

/** Automatic start (autoFit.ts) on one curve, packaged like fitSiteCurve. `shared` of the result carries the phase type it used. */
export async function autoFitSiteCurve(
  shared: SharedStructure, params: SiteParams, curve: SiteCurve, fitRange: { minNm: number; maxNm: number },
  kind: AutoKind, approxThicknessNm: number | null, hooks: SiteFitHooks = {},
): Promise<SiteFitResult & { shared: SharedStructure }> {
  const t0 = Date.now();
  const points = curvePoints(curve, shared.aoiDeg);
  const outcome = await autoFit(shared, structuredClone(params), points, fitRange, kind, approxThicknessNm, hooks);
  const fittedParams = paramsFromModel(structuredClone(outcome.model));
  const at632 = nkAt(outcome.model, 632.8), at248 = nkAt(outcome.model, 248);
  const warnings = [...outcome.warnings];
  const negK = negativeKWarning(negativeKRanges(outcome.model.phase.type, outcome.model.phase.film, points.map(p => p.wavelengthNm)));
  if (negK) warnings.push(negK);
  if (curve.source === 'screenshot') warnings.push('來源：截圖。2σ 僅供參考（σ 由像素估計，且重疊處讀到的是 SEA 擬合線，不是獨立量測）。');
  const record: SiteFitRecord = {
    at: new Date().toISOString(), source: curve.source,
    ok: outcome.ok, status: outcome.status, message: outcome.message, iterations: outcome.iterations, weighted: outcome.weighted,
    params: outcome.params, metrics: outcome.metrics, warnings, scan: outcome.scan,
    fitted: fittedParams,
    n248: at248.n, k248: at248.k, n6328: at632.n, k6328: at632.k, seconds: (Date.now() - t0) / 1000, auto: kind,
  };
  return { record, params: structuredClone(fittedParams), outcome, shared: outcome.shared };
}

export type BatchStatus = 'done' | 'failed' | 'no-curve' | 'stopped' | 'skipped';

export interface BatchEntry { siteNo: number; status: BatchStatus; message: string; result?: SiteFitResult }

export interface BatchHooks extends SiteFitHooks {
  /** Called before each site starts (index among the sites that will be fitted). */
  onSiteStart?: (siteNo: number, done: number, total: number) => void;
  onSiteDone?: (entry: BatchEntry, done: number, total: number) => void;
}

/**
 * Applies the model of `source` to all sites that have a measured curve: every fixed parameter is copied, every ticked
 * parameter is fitted separately on each site (with its own thickness pre-scan). Sites without a curve are reported as
 * "無曲線，未擬合" and left exactly as they were: no value that could be mistaken for a fit result is written.
 */
export async function applyModelToAll(
  shared: SharedStructure, source: SiteState, sites: readonly SiteState[],
  fitRange: { minNm: number; maxNm: number }, scan: ScanSettings, hooks: BatchHooks = {},
): Promise<BatchEntry[]> {
  const withCurve = sites.filter(s => s.curve && s.curve.points.length > 0);
  const out: BatchEntry[] = [];
  for (const s of sites) if (!(s.curve && s.curve.points.length > 0)) out.push({ siteNo: s.no, status: 'no-curve', message: '無曲線，未擬合' });
  let done = 0, stopped = false;
  for (const s of withCurve) {
    if (stopped || hooks.shouldStop?.()) {
      stopped = true;
      out.push({ siteNo: s.no, status: 'stopped', message: '已停止，未擬合' });
      continue;
    }
    hooks.onSiteStart?.(s.no, done, withCurve.length);
    try {
      const params = structuredClone(source.params);
      const result = await fitSiteCurve(shared, params, s.curve!, fitRange, scan, hooks);
      const stoppedNow = !!hooks.shouldStop?.();
      const entry: BatchEntry = { siteNo: s.no, status: result.record.ok ? 'done' : stoppedNow ? 'stopped' : 'failed', message: result.record.message, result };
      out.push(entry);
      if (stoppedNow) stopped = true;
      done++;
      hooks.onSiteDone?.(entry, done, withCurve.length);
    } catch (e) {
      const entry: BatchEntry = { siteNo: s.no, status: 'failed', message: e instanceof Error ? e.message : String(e) };
      out.push(entry); done++;
      hooks.onSiteDone?.(entry, done, withCurve.length);
    }
    await new Promise<void>(r => setTimeout(r, 0)); // let the page repaint between sites
  }
  return out.sort((a, b) => a.siteNo - b.siteNo);
}
