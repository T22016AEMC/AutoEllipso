/**
 * Bridge between the project of the main screen (layers, fitting config, substrate, data) and the auto-fit engine (src/autofit).
 *
 * The project keeps valid manual-fit data in every layer (modelId + parameters), so the manual tab can open the same project.
 * What the auto fit does with a layer is in `layer.auto`. Nothing here changes a calculation: it only builds the engine's
 * options and writes a fit result back into the layers.
 */
import { filmOptions } from '../autofit/manualFit';
import { checkLayers } from '../autofit/stack';
import { thinFilmProblem } from '../autofit/thinFilm';
import { blankBaseProblem } from '../autofit/blankBase';
import { THIN_ASSUMED_NOTE } from '../autofit/thinFilmText';
import { genOscIds, genOscTable, isOscModel, modelLabelIn, REGISTRY_ID, registryTable, resizeGenOsc, oscCountOf } from '../autofit/layerModels';
import { HC } from '../autofit/problem';
import type { AutofitOptions, AutofitResult, LayerSpec, ModelKey, ParamSpec, PsiDeltaPoint, SubstrateSpec } from '../autofit/types';
import { readLastModel } from './modelChoice';
import { DEFAULT_OPTIONS } from '../autofit/types';
import { GENOSC_IDS } from '../models/genOscLayer';
import { modelRegistry } from '../modelRegistry/registry';
import { DEFAULT_OXIDE_MATERIAL } from '../optics/oxideMaterials';
import type { AutoFitSettings, AutoLayerSettings, EllipsometryProject, ExperimentDataset, Layer, ParameterValue, ThinFilmSettings } from '../types/ellipsometry';

export const AUTO_DEFAULTS: AutoFitSettings = { transparentMinNm: DEFAULT_OPTIONS.transparentMinNm, nodeSpacingEv: null, kk: false, fitAoiShift: false, thicknessMinNm: DEFAULT_OPTIONS.thicknessMinNm, thicknessMaxNm: DEFAULT_OPTIONS.thicknessMaxNm };
/** Key 'auto' = B-Spline for one layer, Drude + 3 Lorentz for several. An old project's layer without settings reads as this (a chosen model). */
export const DEFAULT_AUTO_LAYER: AutoLayerSettings = { model: 'auto', start: 'auto', oscCount: null, scan: true };
/** A new layer or new project: the user has not chosen a model yet (the key stays 'auto' only as a placeholder; the fit cannot start). */
export const UNCHOSEN_AUTO_LAYER: AutoLayerSettings = { ...DEFAULT_AUTO_LAYER, unchosen: true };
export const isUnchosen = (l: Layer): boolean => !!l.auto?.unchosen;
/** The layers after one was added, deleted or duplicated: 'auto' means something else for one layer than for several, so it is not carried across. */
export function afterLayerCountChange(before: readonly Layer[], after: Layer[]): Layer[] {
  if ((before.length === 1) === (after.length === 1)) return after;
  return after.map(l => (autoOf(l).model === 'auto' && !isUnchosen(l) ? { ...l, auto: { ...autoOf(l), unchosen: true } } : l));
}
/** A single, still unchosen layer takes the model the user chose last (kept in this browser only). Nothing else is touched. */
export function withRememberedModel(p: EllipsometryProject): EllipsometryProject {
  const last = readLastModel();
  if (!last || p.layers.length !== 1 || !isUnchosen(p.layers[0])) return p;
  return { ...p, layers: [layerWithModel(p.layers[0], last, null, emaxOfProject(p))] };
}
export const MAX_LAYERS = 3;
export const THIN_DEFAULTS: ThinFilmSettings = { on: false, refNm: 632.8, n: null, nSource: 'user', nSourceName: null, kZeroOn: false, kZeroNm: null, blank: null, subtractBlank: false };
export const thinOf = (p: EllipsometryProject): ThinFilmSettings => ({ ...THIN_DEFAULTS, ...p.autoFit?.thinFilm });
export const settingsOf = (p: EllipsometryProject): AutoFitSettings => ({ ...AUTO_DEFAULTS, ...p.autoFit });
export const autoOf = (l: Layer): AutoLayerSettings => ({ ...DEFAULT_AUTO_LAYER, ...l.auto });
/** Models whose start can be set by the user (a parameter table exists). */
export const hasTable = (m: ModelKey) => m !== 'auto' && m !== 'nk';
/** The layer has a thickness range of its own (the user's lower and upper limit; 使用我的設定 always has one). */
export const layerHasRange = (l: Layer): boolean => { const a = autoOf(l); return (hasTable(a.model) && a.start === 'user') || !a.scan; };
/** Every optical parameter of the layer is fixed (the table is the user's and no switch is on): only the thickness can be fitted. */
export function opticalFixed(l: Layer): boolean {
  const a = autoOf(l), ps = Object.values(l.parameters);
  return hasTable(a.model) && a.start === 'user' && ps.length > 0 && ps.every(q => !q.fit);
}
/** 放開擬合: the fit switches of the layer's optical parameters on (Cauchy: A and B; any other model: all of its parameters). */
export function releaseOptical(l: Layer): Layer {
  const a = autoOf(l), only = a.model === 'cauchy' ? ['A', 'B'] : null;
  return { ...l, parameters: Object.fromEntries(Object.entries(l.parameters).map(([k, q]) => [k, !only || only.includes(q.id) ? { ...q, fit: true } : q])) };
}

/** Highest photon energy of the data (eV), used for the default bounds of the oscillator table. */
export function emaxOfProject(p: EllipsometryProject): number {
  const pts = p.experimentData?.points ?? [];
  if (!pts.length) return 6.2;
  const lo = p.fittingConfig.fitWavelengthMin ?? p.experimentData!.wavelengthMin;
  const wl = Math.max(lo, Math.min(...pts.map(q => q.wavelength)));
  return HC / wl;
}

export function pointsOf(p: EllipsometryProject): PsiDeltaPoint[] {
  return (p.experimentData?.points ?? []).map(q => ({ wavelengthNm: q.wavelength, aoiDeg: q.aoi, psiDeg: q.psiExp, deltaDeg: q.deltaExp }));
}
export const oxideNmOf = (p: EllipsometryProject) => (p.substrate.oxide?.enabled ? Math.max(0, p.substrate.oxide.thicknessNm) : 0);
/** Engine substrate: the built-in Si, or the measured n/k table (the first table when the file has one per angle). */
export function substrateSpecOf(p: EllipsometryProject): SubstrateSpec {
  const m = p.substrate.measured;
  if (m && m.kind === 'nk' && m.tables[0]?.points.length) {
    const t = m.tables[0].points;
    return { kind: 'nk', name: m.source, wavelengthNm: t.map(q => q.wavelength), n: t.map(q => q.n), k: t.map(q => q.k) };
  }
  return { kind: 'si' };
}

// ── parameter tables ──
export const toParamValues = (specs: readonly ParamSpec[], old: Record<string, ParameterValue> = {}): Record<string, ParameterValue> =>
  Object.fromEntries(specs.map(s => {
    const o = old[s.id];
    return [s.id, { id: s.id, name: s.name ?? o?.name ?? s.id, unit: o?.unit ?? '', current: s.value, initial: o ? o.initial : s.value, min: s.min, max: s.max, fit: s.fit } as ParameterValue];
  }));
const specsOf = (l: Layer, ids: readonly string[], fallback: readonly ParamSpec[]): ParamSpec[] =>
  ids.map(id => { const q = l.parameters[id], f = fallback.find(x => x.id === id); return q ? { id, name: q.name, value: q.current, min: q.min, max: q.max, fit: q.fit } : f!; });

/** A layer set to the given model: modelId and parameter table valid for both the auto fit and the manual tab. */
export function layerWithModel(l: Layer, model: ModelKey, oscCount: number | null, emax: number): Layer {
  // a new model always starts from 自動: the old table (a library material, hand-typed values) belongs to the old model
  const auto: AutoLayerSettings = { ...autoOf(l), model, oscCount: isOscModel(model) ? oscCount : null, start: 'auto', unchosen: undefined };
  if (isOscModel(model)) {
    const kind = model, n = oscCount ?? Math.max(1, oscCountOf(kind, Object.values(l.parameters)) || 3);
    const old = Object.values(l.parameters).map(q => ({ id: q.id, name: q.name, value: q.current, min: q.min, max: q.max, fit: q.fit }));
    const table = oscCountOf(kind, old) && l.modelId === GENOSC_IDS[kind] ? resizeGenOsc(kind, old, n, emax) : genOscTable(kind, n, emax, undefined, 'stack');
    return { ...l, modelId: GENOSC_IDS[kind], parameters: toParamValues(table), auto };
  }
  const reg = REGISTRY_ID[model];
  if (reg) return { ...l, modelId: reg, parameters: l.modelId === reg ? l.parameters : toParamValues(registryTable(model)), auto };
  return { ...l, auto };   // 自動 and 已知 n/k keep their old (valid) registry data for the manual tab
}

export function newAutoLayer(index: number): Layer {
  return { id: `layer_${Date.now()}_${index}`, name: `薄膜層 ${index}`, materialName: '薄膜', thickness: 100, thicknessFit: true, thicknessMin: 1, thicknessMax: 500, thicknessInitial: 100,
    modelId: 'cauchy', parameters: modelRegistry.createParameterSet('cauchy'), auto: { ...UNCHOSEN_AUTO_LAYER } };
}

// ── project → engine ──
export function layerSpecOf(l: Layer): LayerSpec {
  const a = autoOf(l), m = a.model, base: LayerSpec = { kind: 'film', name: l.materialName, model: m, start: 'auto', expectedNm: null, tolPct: null };
  if (m === 'nk') {
    if (!a.nk) throw new Error(`「${l.name}」要先匯入已知 n/k 檔。`);
    return { ...base, nk: { wavelengthNm: a.nk.wavelengthNm, n: a.nk.n, k: a.nk.k }, name: a.nk.name, rangeNm: a.scan ? null : [l.thicknessMin, l.thicknessMax] };
  }
  if (!hasTable(m) || a.start === 'auto') {
    return { ...base, oscCount: isOscModel(m) ? a.oscCount : undefined, rangeNm: a.scan ? null : [l.thicknessMin, l.thicknessMax] };
  }
  const ids = isOscModel(m) ? genOscIds(m, oscCountOf(m, Object.values(l.parameters))) : registryTable(m).map(p => p.id);
  const fallback = isOscModel(m) ? [] : registryTable(m);
  return { ...base, start: 'user', thickness: { value: l.thickness, min: l.thicknessMin, max: l.thicknessMax, fit: l.thicknessFit }, params: specsOf(l, ids, fallback) };
}
export const layerSpecsOf = (p: EllipsometryProject): LayerSpec[] => p.layers.map(layerSpecOf);

export const WAVELENGTH_RANGE_PROBLEM = '擬合波長下限必須小於上限';
/** The fit wavelength range as the boxes show it (blank = the data's own limit). */
export function fitRangeOf(p: EllipsometryProject): [number, number] | null {
  const d = p.experimentData;
  if (!d) return null;
  return [p.fittingConfig.fitWavelengthMin ?? d.wavelengthMin, p.fittingConfig.fitWavelengthMax ?? d.wavelengthMax];
}

/** A wavelength as the messages show it: one decimal at most, no trailing ".0" (210.04 → 210, 240.0 → 240). */
const wlText = (x: number) => String(Number(x.toFixed(1)));

export interface NkCoverage {
  /** What the user is told (the fit cannot start while it holds). */
  message: string;
  /** The wavelength range that every known-n/k file and the fit have in common, with enough measured points; null = nothing usable in common. */
  overlap: [number, number] | null;
}
/**
 * Known n/k files that do not cover the wavelengths the fit uses (the data points inside the fit range and the chosen angles).
 * The engine would stop with 「已知 n/k … 不含 …」 at the first point outside the file; this says it before the fit.
 * With several known-n/k layers the common range of all files is the overlap. Nothing is cut or extrapolated here:
 * the fit range changes only when the user presses the button that offers the overlap.
 */
export function nkCoverage(p: EllipsometryProject): NkCoverage | null {
  const files: { i: number; a: number; b: number }[] = [];
  p.layers.forEach((l, i) => {
    const a = autoOf(l), t = a.model === 'nk' ? a.nk : undefined;
    if (t && t.wavelengthNm.length) files.push({ i, a: t.wavelengthNm.reduce((x, y) => Math.min(x, y)), b: t.wavelengthNm.reduce((x, y) => Math.max(x, y)) });
  });
  return coverageOf(p, files, p.layers.length > 1);
}
/** The same check for the known-n/k layers of the manual model (files: layer index and the wavelength range of its n/k table). */
export function coverageOf(p: EllipsometryProject, files: { i: number; a: number; b: number }[], many: boolean): NkCoverage | null {
  if (!p.experimentData?.points.length) return null;
  const o = engineOptionsOf(p), lo0 = o.fitMinNm ?? -Infinity, hi0 = o.fitMaxNm ?? Infinity, want = o.aois && o.aois.length ? o.aois : null;
  const wls = pointsOf(p).filter(q => q.wavelengthNm >= lo0 && q.wavelengthNm <= hi0 && (!want || want.some(a => Math.abs(a - q.aoiDeg) < 1e-6))).map(q => q.wavelengthNm);
  if (!wls.length) return null;
  const lo = wls.reduce((a, b) => Math.min(a, b)), hi = wls.reduce((a, b) => Math.max(a, b)), tol = 1e-9;
  const short = files.filter(f => f.a > lo + tol || f.b < hi - tol);
  if (!short.length) return null;
  const oLo = Math.max(lo, ...files.map(f => f.a)), oHi = Math.min(hi, ...files.map(f => f.b));
  const inside = new Set(wls.filter(w => w >= oLo - tol && w <= oHi + tol)).size;
  const overlap: [number, number] | null = oLo < oHi && inside >= 10 ? [oLo, oHi] : null;
  const said = short.map(f => `${many ? `第 ${f.i + 1} 層的 ` : ''}n/k 檔只有 ${wlText(f.a)}–${wlText(f.b)} nm`).join('；');
  return { message: `${said}，擬合波長是 ${wlText(lo)}–${wlText(hi)} nm。${overlap ? '' : (oLo < oHi ? `重疊的範圍裡量測點太少（${inside} 個），不能使用。` : '兩者沒有重疊，這個 n/k 檔不能用在這份資料。')}`, overlap };
}

/** Why the fit cannot start (null = it can). Same checks as the engine, so the message is the engine's. */
/** The checks of problemOf that do not depend on the auto page's layers (the manual page has its own). */
export function dataProblemOf(p: EllipsometryProject): string | null {
  if (!p.experimentData?.points.length) return '先匯入 Ψ/Δ 檔';
  const fr = fitRangeOf(p);
  if (fr && !(fr[0] < fr[1])) return WAVELENGTH_RANGE_PROBLEM;
  if (p.substrate.modelId !== 'tabulated_si' && !p.substrate.measured) return '自動擬合只支援 Si 基板或實測基板 n/k。';
  return null;
}
export function problemOf(p: EllipsometryProject): string | null {
  const base = dataProblemOf(p);
  if (base) return base;
  const first = p.layers.findIndex(isUnchosen);
  if (first >= 0) return p.layers.length > 1 ? `先選第 ${first + 1} 層的模型` : '先選這一層的模型';
  try {
    const specs = layerSpecsOf(p);
    checkLayers(specs);
    for (const [i, s] of specs.entries()) if (s.start === 'user' && isOscModel(s.model) && !(s.params ?? []).some(q => q.id === 'A1')) throw new Error(`第 ${i + 1} 層：振子表是空的。`);
    const thin = thinOf(p);
    if (thin.on) {
      if (thin.kZeroOn && !(thin.kZeroNm !== null && thin.kZeroNm > 0)) return '超薄膜模式：請填「此波長以上 k = 0」的波長，或關閉這個開關。';
      const why = thinFilmProblem(pointsOf(p), optionsOf(p));
      if (why) return why;
    }
    const base = blankBaseProblem(pointsOf(p), optionsOf(p));
    if (base) return base;
    return nkCoverage(p)?.message ?? null;
  } catch (e) { return e instanceof Error ? e.message : String(e); }
}

/** Everything the engine reads except the layers (also the base of the step-by-step manual fit). */
export function engineOptionsOf(p: EllipsometryProject): Omit<AutofitOptions, 'layers'> {
  const s = settingsOf(p), d = p.experimentData, cfg = p.fittingConfig;
  const lo = d && cfg.fitWavelengthMin !== undefined && cfg.fitWavelengthMin > d.wavelengthMin ? cfg.fitWavelengthMin : null;
  const hi = d && cfg.fitWavelengthMax !== undefined && cfg.fitWavelengthMax < d.wavelengthMax ? cfg.fitWavelengthMax : null;
  const active = cfg.activeFitAois, aois = d && active && active.length && active.length < d.angles.length ? active : null;
  return {
    ...DEFAULT_OPTIONS, transparentMinNm: s.transparentMinNm, fitMinNm: lo, fitMaxNm: hi, aois, nodeSpacingEv: s.nodeSpacingEv, fitAoiShift: s.fitAoiShift,
    thicknessMinNm: s.thicknessMinNm, thicknessMaxNm: s.thicknessMaxNm, oxideNm: oxideNmOf(p), substrate: substrateSpecOf(p), kkSpline: s.kk || undefined,
    ...(s.surfaceRoughness ? { surfaceRoughness: true } : {}),
    ...(s.thinFilm?.on ? { thinFilm: thinOptionsOf(thinOf(p)) } : s.thinFilm?.forNormalFit ? { blankBase: { blank: thinOf(p).blank } } : {}),
  };
}
const thinOptionsOf = (t: ThinFilmSettings) => ({
  refNm: t.refNm, n: t.n, nSource: t.nSource, nSourceName: t.nSourceName ?? null, kZeroAboveNm: t.kZeroOn ? t.kZeroNm : null,
  blank: t.blank, subtractBlank: !!t.blank && t.subtractBlank,
});
/** For the signatures: the bare wafer as file name, number of points and import time, not every point. */
const shortBlank = (key: string, value: unknown) => {
  const b = key === 'blank' && value ? (value as { name?: string; importedAt?: string; points?: unknown[] }) : null;
  return b?.points ? { name: b.name, count: b.points.length, importedAt: b.importedAt } : value;
};
/** Options of the step-by-step manual fit: the project's engine options and the film of its first layer (what the auto page builds for it). */
export function manualOptionsOf(p: EllipsometryProject, rangeNm?: [number, number] | null): Partial<AutofitOptions> {
  // the manual model is independent of the auto page's layers: only a single auto layer's range is offered as the start of 建立新模型
  const l = p.layers[0], a = l ? autoOf(l) : DEFAULT_AUTO_LAYER;
  const { thinFilm: _thin, blankBase: _blank, ...base } = engineOptionsOf(p);   // auto-page modes; the manual page does not use them
  void _thin; void _blank;
  return filmOptions(base, rangeNm !== undefined ? rangeNm : p.layers.length === 1 && l && !a.scan ? [l.thicknessMin, l.thicknessMax] : null);
}
export function optionsOf(p: EllipsometryProject): AutofitOptions {
  return { ...engineOptionsOf(p), layers: layerSpecsOf(p) };
}

/** Everything the engine reads, as one string: when it differs from the one of the last fit, the result on screen is old. */
export function inputSignature(p: EllipsometryProject): string {
  const d = p.experimentData;
  let opts = '';
  try { opts = JSON.stringify(optionsOf(p), shortBlank); } catch { opts = 'invalid'; }
  return `${d?.filename}|${d?.importedAt}|${d?.points.length}|${d?.points[0]?.psiExp}|${opts}`;
}

/** What makes two fits "the same data" for 「模型比較」: the data, the wavelength range, the angles, the substrate and the oxide (the layers and models are what is compared). */
export function dataSignature(p: EllipsometryProject): string {
  const d = p.experimentData, o = engineOptionsOf(p);
  return JSON.stringify([d?.filename, d?.importedAt, d?.points.length, d?.points[0]?.psiExp, o.fitMinNm, o.fitMaxNm, o.aois, o.oxideNm, o.substrate, ...(o.thinFilm ? [o.thinFilm] : []), ...(o.blankBase ? [o.blankBase] : [])], shortBlank);
}
/** The models of the layers in words (the summary bar): one layer 「Gaussian」, several 「第 1 層 Cauchy、第 2 層 Drude＋3 Lorentz」; 「未選擇」 for a layer without one. */
export function modelSummary(p: EllipsometryProject): string {
  const multi = p.layers.length > 1;
  const one = (l: Layer) => (isUnchosen(l) ? '未選擇' : modelLabelIn(autoOf(l).model, multi));
  return multi ? p.layers.map((l, i) => `第 ${i + 1} 層 ${one(l)}`).join('、') : one(p.layers[0]);
}

// ── settings that differ from the defaults (the one-line summary) ──
const wlShown = (x: number | undefined) => (x === undefined || !Number.isFinite(x) ? '—' : String(Number(x.toFixed(1))));
export function changedSettings(p: EllipsometryProject): string[] {
  const s = settingsOf(p), o = engineOptionsOf(p), d = p.experimentData, out: string[] = [];
  if (o.fitMinNm !== null || o.fitMaxNm !== null) out.push(`波長 ${wlShown(o.fitMinNm ?? d?.wavelengthMin)}–${wlShown(o.fitMaxNm ?? d?.wavelengthMax)} nm`);
  if (o.aois) out.push(`角度 ${o.aois.map(a => `${a}°`).join('、')}`);
  if (s.transparentMinNm !== AUTO_DEFAULTS.transparentMinNm) out.push(`透明波段下限 ${s.transparentMinNm} nm`);
  if (s.thicknessMinNm !== AUTO_DEFAULTS.thicknessMinNm || s.thicknessMaxNm !== AUTO_DEFAULTS.thicknessMaxNm) out.push(`膜厚搜尋 ${s.thicknessMinNm}–${s.thicknessMaxNm} nm`);
  if (s.nodeSpacingEv !== null) out.push(`B-spline 間距 ${s.nodeSpacingEv} eV`);
  if (s.kk) out.push('KK 開');
  if (s.surfaceRoughness) out.push('表面粗糙層 開');
  if (s.fitAoiShift) out.push('擬合入射角偏移（Angle Offset）');
  if (o.oxideNm > 0) out.push(`氧化層 ${o.oxideNm} nm`);
  if (o.substrate.kind === 'nk') out.push(`實測基板「${o.substrate.name}」`);
  if (o.blankBase) out.push(`空白片校正${o.blankBase.blank ? `「${o.blankBase.blank.name}」` : '（未匯入空白片）'}`);
  const t = o.thinFilm;
  if (t) out.push(`超薄膜模式（${t.n === null ? '未填 n' : `n = ${t.n}${t.nSource === 'assumed' ? `，${THIN_ASSUMED_NOTE}` : ''}`} @${t.refNm} nm${t.kZeroAboveNm ? `；k = 0 ≥ ${t.kZeroAboveNm} nm` : ''}${t.blank ? `；空白片「${t.blank.name}」${t.subtractBlank ? '，扣除殘差' : ''}` : ''}）`);
  return out;
}
export function resetSettings(p: EllipsometryProject): EllipsometryProject {
  const d = p.experimentData;
  return { ...p, autoFit: undefined,
    fittingConfig: { ...p.fittingConfig, fitWavelengthMin: d?.wavelengthMin, fitWavelengthMax: d?.wavelengthMax, activeFitAois: d ? [...d.angles] : p.fittingConfig.activeFitAois },
    substrate: { ...p.substrate, measured: undefined, ...(p.substrate.oxide ? { oxide: { ...p.substrate.oxide, enabled: false, thicknessNm: 0, userSet: true } } : {}) } };
}

/** The wavelength where the "transparent region" starts is below the shortest measured wavelength: the whole spectrum is treated as non-absorbing. */
export function transparentWarning(p: EllipsometryProject): string | null {
  const d = p.experimentData;
  if (!d || !d.points.length) return null;
  const lo = Math.max(p.fittingConfig.fitWavelengthMin ?? d.wavelengthMin, d.wavelengthMin);
  return settingsOf(p).transparentMinNm < lo ? '這會把整段波長都當成不吸收' : null;
}

// ── result → layers ──
/** Write a fit back: thickness and parameter table of every layer (oscillator count is whatever the fit used). */
export function applyFit(layers: Layer[], r: AutofitResult): Layer[] {
  const fits = r.layerFits;
  if (!fits) return layers;
  return layers.map((l, i) => {
    const f = fits[i];
    if (!f) return l;
    const a = autoOf(l);
    let next: Layer = { ...l, thickness: f.thicknessNm };
    if (isOscModel(f.model) && f.params.length) next = { ...next, modelId: GENOSC_IDS[f.model], parameters: toParamValues(f.params, l.modelId === GENOSC_IDS[f.model] ? l.parameters : {}) };
    else if (hasTable(f.model) && f.params.length) next = { ...next, parameters: toParamValues(f.params, l.parameters) };
    return { ...next, auto: { ...a } };
  });
}

/** A parameter or the thickness sits on one of its bounds after a fit (names for the table markers). */
export function onBound(v: number, min: number, max: number): 'min' | 'max' | null {
  const tol = 1e-6 * Math.max(1, Math.abs(max - min));
  return Math.abs(v - min) <= tol ? 'min' : Math.abs(v - max) <= tol ? 'max' : null;
}

export const modelLabel = (m: ModelKey, multi = false) => modelLabelIn(m, multi);

// ── data ──
export function datasetFromPoints(fileName: string, points: PsiDeltaPoint[]): ExperimentDataset {
  const angles = [...new Set(points.map(q => q.aoiDeg))].sort((a, b) => a - b);
  const wl = points.map(q => q.wavelengthNm);
  return { deltaConvention: 'standard', filename: fileName, importedAt: new Date().toISOString(), angles, wavelengthMin: Math.min(...wl), wavelengthMax: Math.max(...wl),
    points: points.map((q, i) => ({ id: `pt_${i}`, wavelength: q.wavelengthNm, aoi: q.aoiDeg, psiExp: q.psiDeg, deltaExp: q.deltaDeg })) };
}

export const defaultOxide = (nm: number) => ({ enabled: nm > 0, thicknessNm: nm, material: DEFAULT_OXIDE_MATERIAL, userSet: true });

// ── old project files ──
/** Settings that only the old calculation read. The new auto fit skips them; the user is told which of them the file had changed. */
const OLD_ONLY: { key: keyof EllipsometryProject['fittingConfig']; label: string }[] = [
  { key: 'bsplineMethod', label: '舊 B-spline 方法' }, { key: 'knotMode', label: '節點模式' }, { key: 'knotCount', label: '節點數' }, { key: 'maxBsplineKnots', label: '節點上限' },
  { key: 'fittingStrategy', label: 'Standard／Aggressive' }, { key: 'fitWeighting', label: '擬合權重' }, { key: 'fitObjective', label: 'Ψ/Δ 目標' },
  { key: 'enableMultiStart', label: 'Multi-Start' }, { key: 'bsplineGlobalNk', label: 'Global n/k' }, { key: 'bsplineForcePositive', label: 'Force E2 Positive' },
  { key: 'bsplineKkMode', label: '舊 KK 模式' }, { key: 'bsplineKk', label: '舊 KK 模式' }, { key: 'bsplineResolutionEv', label: '舊 B-spline 解析度' }, { key: 'maxOscillators', label: '振子上限' },
  { key: 'finalPhysicalModelSelection', label: '目標物理模型（改在各層的模型選單）' }, { key: 'psiWeight', label: 'Ψ 權重' }, { key: 'deltaWeight', label: 'Δ 權重' },
  { key: 'oscillatorComplexity', label: '振子複雜度' }, { key: 'enableAdaptiveModel', label: '自適應模型' }, { key: 'enablePhysicalConstraints', label: '物理限制' },
];
export function adoptProject(p: EllipsometryProject, blank: EllipsometryProject['fittingConfig'], builtIn = false): { project: EllipsometryProject; notes: string[] } {
  const notes: string[] = [];
  const multi = p.layers.length > 1;
  const emax = emaxOfProject(p);
  // a built-in example is set up here with the model that suits its material (Cauchy for SiO2, Tauc-Lorentz for TiO2): it can be fitted as it is
  const builtInModel = (l: Layer): ModelKey => (l.modelId === 'tauc_lorentz' ? 'tauc-lorentz' : l.modelId === 'cauchy' ? 'cauchy' : 'auto');
  const layers = p.layers.map(l => l.auto ? l : builtIn ? layerWithModel({ ...l, auto: { ...DEFAULT_AUTO_LAYER } }, builtInModel(l), null, emax)
    : { ...l, auto: (multi && l.modelId === 'cauchy' ? { ...DEFAULT_AUTO_LAYER, model: 'cauchy', start: 'user' } : { ...DEFAULT_AUTO_LAYER }) as AutoLayerSettings });
  // a built-in example is not an old project file: its layers are set up here, so there is nothing to tell
  if (!builtIn && p.layers.some(l => !l.auto)) notes.push(multi ? '舊專案的各層已轉成新設定：Cauchy 層用你存的數值當起點，其他層用「Drude＋3 Lorentz」；請檢查各層的模型。' : '舊專案的膜層已轉成模型「B-Spline」（只看 n/k，不做振子擬合）；原本存的參數仍留在檔內供手動擬合使用。要完成擬合，請選 Gaussian、Lorentz 或 Tauc-Lorentz。');
  const cfg = p.fittingConfig as unknown as Record<string, unknown>, ref = blank as unknown as Record<string, unknown>;
  const skipped = OLD_ONLY.filter(o => cfg[o.key as string] !== undefined && JSON.stringify(cfg[o.key as string]) !== JSON.stringify(ref[o.key as string])).map(o => o.label);
  if (skipped.length) notes.push(`這個專案有只適用舊計算的設定，新的自動擬合不使用它們：${[...new Set(skipped)].join('、')}。`);
  const t = p.fittingConfig.bsplineTransparentMin;
  const autoFit = t !== undefined && t > 0 ? { ...p.autoFit, transparentMinNm: t } : p.autoFit;
  if (t !== undefined && t > 0) notes.push(`透明波段下限沿用專案裡的 ${t} nm。`);
  return { project: { ...p, layers, autoFit }, notes };
}
