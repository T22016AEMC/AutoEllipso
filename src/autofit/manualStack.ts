/**
 * The manual model with several layers (1–3, top → bottom). Each layer is an oscillator table (the table of manualFit.ts), a Cauchy
 * (A, B, C) or a known n/k table. The calculation is the auto page's: `Layered` for the forward model and the Jacobian, `boundedLsq`
 * for the fit, `tableModel` / `cauchyModel` for the layers. A single oscillator layer is exactly manualFit.ts's evaluate / fitFinal,
 * so its numbers are the ones of the single-layer manual fit.
 *
 * The state keeps the model either as `model` (a single oscillator table, as before) or as `layers`; `layersOf` reads both.
 */
import { cauchyAbcModel, cauchyModel, DL_LB, DL_UB, EpsModel, nkOfEps, tableModel } from './dispersion';
import type { Hooks } from './engine';
import { Layered, type MixSpec, type ModelLayer } from './layered';
import { boundedLsq } from './lsq';
import { findPeaksFn } from './peaks';
import { HC } from './problem';
import {
  type Ctx, type Evaluation, type ManualFitState, type ManualInput, type MLayer, type MCauchyLayer, type MMix, type MNkLayer, type MOscLayer, type MModel, type MParam, type MThickness, newMix,
  MAX_LAYERS, STAGE_IDS, contextOf, epsParams, layoutOf, signature, evaluate, fitFinal, layersProblem, makeOsc, modelOf, modelProblem, newId, oscBounds, pack, plain, resultOf, runManualFitStage, stepOptions, stubBase, summarize, unpack,
} from './manualFit';
import { LIMITS } from './engine';
import { computeUncertainty, uncRough, type UncParam, type Uncertainty } from './uncertainty';
import { ROUGH_AT_ZERO_MESSAGE, ROUGH_LIMIT_MESSAGE, ROUGH_LIMIT_NM, ROUGH_OSC_NOTE, roughUnseen } from './roughness';
import { MODEL_LABEL, isOscModel } from './layerModels';
import type { AutofitResult, AutofitWarning, LayerFit, LayerSpec, MixedInfo, MixedThickness, ParamSpec, StackLayerResult, StackSolution } from './types';

export const LAYER_TYPE_LABEL: Record<MLayer['type'], string> = { osc: '振子', cauchy: 'Cauchy', nk: '已知 n/k' };
export const LAYER_NAME_DEFAULT: Record<MLayer['type'], string> = { osc: '振子層', cauchy: 'Cauchy', nk: '已知 n/k' };
export const NK_EMPTY_MESSAGE = '已知 n/k 層還沒有匯入 n/k 檔。';
export const MULTI_ABSORB_HINT = '兩層都有吸收且都在擬合，膜厚與 n/k 可能互相補償，結果不一定唯一。';
export const MULTI_MAXNFEV = 200;
const DEFAULT_THICKNESS: MThickness = { value: 50, min: 1, max: 2000, fit: true };
const EPS_START = [1.5, 60, 11, 0.01];

// ───────────────────────── reading the state ─────────────────────────
export const oscLayerOf = (model: MModel, name = '膜', id = 'layer-1'): MOscLayer => ({ id, name, type: 'osc', model });
/** The layers of the manual model (a state with only `model` is one oscillator layer). */
export function layersOf(st: Pick<ManualFitState, 'layers' | 'model'> | undefined | null): MLayer[] {
  if (!st) return [];
  if (st.layers) return st.layers;
  return st.model ? [oscLayerOf(st.model)] : [];
}
export const hasModel = (st: Pick<ManualFitState, 'layers' | 'model'> | undefined | null) => layersOf(st).length > 0;
/** The layers before the last 擬合 (or null). */
export function restoreOf(st: ManualFitState): MLayer[] | null {
  if (st.layers) return st.restoreLayers ?? null;
  return st.restore ? [oscLayerOf(st.restore)] : null;
}
export function snapshotLayers(s: { model: MModel | null; layers?: MLayer[] }): MLayer[] | null {
  return s.layers ?? (s.model ? [oscLayerOf(s.model)] : null);
}
/** The state with these layers as its model (kept as `layers`; `model` is then not used). */
export function withLayers(st: ManualFitState, layers: MLayer[], patch: Partial<ManualFitState> = {}): ManualFitState {
  return { ...st, layers, model: undefined, uncertainty: undefined, ...patch };
}
/** A fresh state around layers (opened file, auto result, new blank layer): earlier steps no longer apply, candidates stay. */
export function stateWithLayers(prev: ManualFitState | undefined, layers: MLayer[], source: NonNullable<ManualFitState['source']>, fresh: ManualFitState): ManualFitState {
  return { ...fresh, candidates: prev?.candidates ?? [], settings: prev?.settings ?? fresh.settings, layers: plain(layers), model: undefined, restore: null, restoreLayers: null, fitted: false, source, stage: 4 };
}

export const thicknessOf = (l: MLayer): MThickness => (l.type === 'osc' ? l.model.thickness : l.thickness);
export function withThicknessPatch(l: MLayer, patch: Partial<MThickness>): MLayer {
  const t = { ...thicknessOf(l), ...patch };
  if (!(t.min <= t.max)) { if (patch.min !== undefined) t.max = t.min; else t.min = t.max; }
  t.value = Math.min(t.max, Math.max(t.min, t.value));
  return l.type === 'osc' ? { ...l, model: { ...l.model, thickness: t } } : { ...l, thickness: t };
}
export function withParamPatch(l: MCauchyLayer, id: string, patch: Partial<Pick<MParam, 'value' | 'min' | 'max' | 'fit'>>): MCauchyLayer {
  return {
    ...l, params: l.params.map(p => {
      if (p.id !== id) return p;
      const q = { ...p, ...patch };
      if (!(q.min <= q.max)) { if (patch.min !== undefined) q.max = q.min; else q.min = q.max; }
      q.value = Math.min(q.max, Math.max(q.min, q.value));
      return q;
    }),
  };
}
/** The total thickness: the layers and the interface layers (the surface roughness layer is not part of it). */
export const totalThickness = (layers: readonly MLayer[]) => layers.reduce((s, l) => s + thicknessOf(l).value + (l.iface?.on ? l.iface.thickness.value : 0), 0);

// ───────────────────────── surface roughness and interface layers ─────────────────────────
/** The surface roughness layer stays on top of whatever layer is the top layer: after the list is changed it moves with the top. */
function keepSurface(from: readonly MLayer[], to: MLayer[]): MLayer[] {
  const s = from[0]?.surface;
  return to.map((l, i) => {
    if (i === 0) return s ? { ...l, surface: s } : l;
    if (!l.surface) return l;
    const { surface: _drop, ...rest } = l; void _drop;
    return rest as MLayer;
  });
}
/** Is any surface roughness or interface layer on? (Then the calculation is the layered one even for a single oscillator layer.) */
export const hasMixed = (layers: readonly MLayer[]): boolean => layers.some((l, i) => (i === 0 && !!l.surface?.on) || !!l.iface?.on);
export const surfaceOf = (layers: readonly MLayer[]): MMix => layers[0]?.surface ?? newMix('rough');
export const ifaceOf = (l: MLayer | undefined): MMix => l?.iface ?? newMix('iface');
export { ROUGH_AT_ZERO_MESSAGE, ROUGH_LIMIT_MESSAGE, ROUGH_LIMIT_NM, ROUGH_OSC_NOTE };
const atLowerEdge = (t: MThickness) => t.fit && t.max > t.min && Math.abs(t.value - t.min) <= 1e-6 * Math.max(1, Math.abs(t.min));
/**
 * What to tell about the surface roughness layer of these layers: too thick for the effective-medium model, or sitting at 0 after a
 * fit (the data cannot show a roughness layer). `fitted`: the values are the result of a fit (an edit by hand at 0 is not).
 */
export function roughNotes(layers: readonly MLayer[], fitted: boolean, pm?: number): { tooThick: boolean; atZero: boolean; osc: boolean; messages: string[] } {
  const s = layers[0]?.surface;
  const tooThick = !!s?.on && s.thickness.value > ROUGH_LIMIT_NM;
  // 數據看不出粗糙層: after a fit, on 0, under 0.1 nm or within its own ± (a value typed by hand is not judged)
  const atZero = !!s?.on && fitted && s.thickness.fit && s.thickness.max > s.thickness.min && roughUnseen(s.thickness.value, pm);
  const osc = !!s?.on && layers.some(l => l.type === 'osc');
  return { tooThick, atZero, osc, messages: [...(tooThick ? [ROUGH_LIMIT_MESSAGE] : []), ...(atZero ? [ROUGH_AT_ZERO_MESSAGE] : []), ...(osc ? [ROUGH_OSC_NOTE] : [])] };
}
/** The mixed layers of the layers as a result carries them (undefined when none is on). */
export function mixedInfoOf(layers: readonly MLayer[]): MixedInfo | undefined {
  if (!hasMixed(layers)) return undefined;
  const one = (m: MMix | undefined): MixedThickness | null => (m?.on ? { thicknessNm: m.thickness.value, fixed: !m.thickness.fit, lo: m.thickness.fit ? m.thickness.min : m.thickness.value, hi: m.thickness.fit ? m.thickness.max : m.thickness.value } : null);
  const surface = one(layers[0]?.surface);
  return { ...(surface ? { surface } : {}), interfaces: layers.map(l => one(l.iface)) };
}

/** Change the surface roughness layer (`which` = 'surface') or the interface layer below layer `which`: on/off, or its thickness, limits and fit switch (value kept inside the limits). */
export function withMixPatch(layers: readonly MLayer[], which: 'surface' | number, patch: { on?: boolean } & Partial<MThickness>): MLayer[] {
  const i = which === 'surface' ? 0 : which, l = layers[i];
  if (!l) return [...layers];
  const cur = which === 'surface' ? surfaceOf(layers) : ifaceOf(l), { on, ...tp } = patch;
  const t = { ...cur.thickness, ...tp };
  if (!(t.min <= t.max)) { if (tp.min !== undefined) t.max = t.min; else t.min = t.max; }
  t.min = Math.max(0, t.min);
  t.value = Math.min(t.max, Math.max(t.min, t.value));
  const next: MMix = { on: on ?? cur.on, thickness: t };
  return layers.map((x, k) => (k === i ? (which === 'surface' ? { ...x, surface: next } : { ...x, iface: next }) as MLayer : x));
}

// ───────────────────────── making layers ─────────────────────────
export const newLayerId = () => `L${newId()}`;
export function cauchyParams(A = 1.5, B = 0.005, C = 0, fit: { A?: boolean; B?: boolean; C?: boolean } = {}): MParam[] {
  const wide = (v: number, lo: number, hi: number) => [Math.min(lo, v), Math.max(hi, v)];
  const [aLo, aHi] = wide(A, 1, 3.5), [bLo, bHi] = wide(B, -0.05, 0.3), [cLo, cHi] = wide(C, -0.05, 0.05);
  return [
    { id: 'A', name: 'A', value: A, min: aLo, max: aHi, fit: fit.A ?? true },
    { id: 'B', name: 'B (µm²)', value: B, min: bLo, max: bHi, fit: fit.B ?? true },
    { id: 'C', name: 'C (µm⁴)', value: C, min: cLo, max: cHi, fit: fit.C ?? false },
  ];
}
export function newCauchyLayer(o: { name?: string; thickness?: MThickness; A?: number; B?: number } = {}): MCauchyLayer {
  return { id: newLayerId(), name: o.name ?? LAYER_NAME_DEFAULT.cauchy, type: 'cauchy', thickness: { ...(o.thickness ?? DEFAULT_THICKNESS) }, params: cauchyParams(o.A ?? 1.5, o.B ?? 0.005) };
}
export function newNkLayer(o: { name?: string; thickness?: MThickness; nk?: MNkLayer['nk'] } = {}): MNkLayer {
  return { id: newLayerId(), name: o.name ?? o.nk?.name ?? LAYER_NAME_DEFAULT.nk, type: 'nk', thickness: { ...(o.thickness ?? DEFAULT_THICKNESS) }, nk: o.nk ?? { name: '', wavelengthNm: [], n: [], k: [] } };
}
export function newOscLayer(emax: number, o: { name?: string; thickness?: MThickness } = {}): MOscLayer {
  const model: MModel = { eps: epsParams(EPS_START, emax, 'single'), oscs: [makeOsc('gaussian', emax, 'single')], thickness: { ...(o.thickness ?? DEFAULT_THICKNESS) }, variant: 'single' };
  return { id: newLayerId(), name: o.name ?? LAYER_NAME_DEFAULT.osc, type: 'osc', model };
}
/** The layer of another type (its old parameters are dropped; id, name and thickness stay). */
export function retypeLayer(l: MLayer, type: MLayer['type'], emax: number): MLayer {
  if (type === l.type) return l;
  const t = thicknessOf(l), keepName = l.name && !Object.values(LAYER_NAME_DEFAULT).includes(l.name) && l.type !== 'nk';
  const name = keepName ? l.name : LAYER_NAME_DEFAULT[type];
  const made = type === 'osc' ? newOscLayer(emax, { name, thickness: t }) : type === 'cauchy' ? newCauchyLayer({ name, thickness: t }) : newNkLayer({ name, thickness: t });
  return { ...made, id: l.id, ...(l.surface ? { surface: l.surface } : {}), ...(l.iface ? { iface: l.iface } : {}) } as MLayer;
}

// ───────────────────────── editing the list ─────────────────────────
/** A new layer above the layer at `index` (default Cauchy, 50 nm, A 1.5, B 0.005). */
export function addLayerAbove(layers: readonly MLayer[], index: number): MLayer[] {
  if (layers.length >= MAX_LAYERS) throw new Error(`最多 ${MAX_LAYERS} 層。`);
  const i = Math.min(Math.max(0, index), layers.length);
  return keepSurface(layers, [...layers.slice(0, i), newCauchyLayer(), ...layers.slice(i)]);
}
export function moveLayer(layers: readonly MLayer[], index: number, dir: -1 | 1): MLayer[] {
  const j = index + dir;
  if (index < 0 || index >= layers.length || j < 0 || j >= layers.length) return [...layers];
  const out = [...layers]; [out[index], out[j]] = [out[j], out[index]];
  return keepSurface(layers, out);
}
export function duplicateLayer(layers: readonly MLayer[], index: number): MLayer[] {
  if (layers.length >= MAX_LAYERS) throw new Error(`最多 ${MAX_LAYERS} 層。`);
  const l = layers[index]; if (!l) return [...layers];
  const copy = { ...plain(l), id: newLayerId(), name: `${l.name} 複本` } as MLayer;
  if (copy.type === 'osc') copy.model = { ...copy.model, oscs: copy.model.oscs.map(o => ({ ...o, id: newId() })) };
  return keepSurface(layers, [...layers.slice(0, index + 1), copy, ...layers.slice(index + 1)]);
}
export function deleteLayer(layers: readonly MLayer[], index: number): MLayer[] {
  if (layers.length <= 1) throw new Error('至少要有一層。');
  return keepSurface(layers, layers.filter((_, i) => i !== index));
}
export const replaceLayer = (layers: readonly MLayer[], index: number, l: MLayer): MLayer[] => layers.map((x, i) => (i === index ? l : x));

// ───────────────────────── the parameter vector ─────────────────────────
interface Seg { off: number; len: number; kind: 'osc' | 'c2' | 'c3' | 'nk' }
/** Where the thickness of a mixed layer sits in x (after all layers: the surface roughness layer first, then the interface layers). */
interface MixSeg { kind: 'surface' | 'iface'; layer: number; idx: number }
interface Built { mls: ModelLayer[]; x: number[]; lb: number[]; ub: number[]; segs: Seg[]; mix?: MixSpec; mixSegs: MixSeg[] }
const cauchyTwo = (l: MCauchyLayer) => l.params[2].value === 0 && !l.params[2].fit;
function build(layers: readonly MLayer[]): Built {
  const mls: ModelLayer[] = [], x: number[] = [], lb: number[] = [], ub: number[] = [], segs: Seg[] = [];
  for (const l of layers) {
    const off = x.length;
    if (l.type === 'osc') {
      const pk = pack(l.model);
      x.push(...pk.x); lb.push(...pk.lb); ub.push(...pk.ub);
      mls.push({ model: modelOf(l.model), dIdx: off, pOff: off + 1 }); segs.push({ off, len: pk.x.length, kind: 'osc' });
      continue;
    }
    const t = l.thickness;
    x.push(t.value); lb.push(t.fit ? t.min : t.value); ub.push(t.fit ? t.max : t.value);
    let model: EpsModel, kind: Seg['kind'] = 'nk';
    if (l.type === 'cauchy') {
      const two = cauchyTwo(l), ps = two ? l.params.slice(0, 2) : l.params;
      for (const p of ps) { x.push(p.value); lb.push(p.fit ? p.min : p.value); ub.push(p.fit ? p.max : p.value); }
      model = two ? cauchyModel(null) : cauchyAbcModel(); kind = two ? 'c2' : 'c3';
    } else {
      if (!l.nk.wavelengthNm.length) throw new Error(NK_EMPTY_MESSAGE);
      model = tableModel(l.nk, l.nk.name || 'n/k');
    }
    mls.push({ model, dIdx: off, pOff: off + 1 }); segs.push({ off, len: x.length - off, kind });
  }
  // the mixed layers (effective medium): one thickness each
  const mixSegs: MixSeg[] = [];
  let surface: number | undefined; const iface: (number | undefined)[] = layers.map(() => undefined);
  const addMix = (m: MMix | undefined, kind: MixSeg['kind'], layer: number) => {
    if (!m?.on) return;
    const t = m.thickness, idx = x.length;
    x.push(t.value); lb.push(t.fit ? t.min : t.value); ub.push(t.fit ? t.max : t.value);
    mixSegs.push({ kind, layer, idx });
    if (kind === 'surface') surface = idx; else iface[layer] = idx;
  };
  addMix(layers[0]?.surface, 'surface', 0);
  layers.forEach((l, i) => addMix(l.iface, 'iface', i));
  return { mls, x, lb, ub, segs, mixSegs, ...(mixSegs.length ? { mix: { surface, iface } as MixSpec } : {}) };
}
function unpackLayers(layers: readonly MLayer[], b: Built, x: ArrayLike<number>): MLayer[] {
  const out = unpackLayersOnly(layers, b, x);
  for (const g of b.mixSegs) {
    const l = out[g.layer], key = g.kind === 'surface' ? 'surface' : 'iface', m = l[key]!;
    out[g.layer] = { ...l, [key]: { ...m, thickness: { ...m.thickness, value: x[g.idx] } } } as MLayer;
  }
  return out;
}
function unpackLayersOnly(layers: readonly MLayer[], b: Built, x: ArrayLike<number>): MLayer[] {
  return layers.map((l, i) => {
    const s = b.segs[i], piece = Array.from({ length: s.len }, (_, j) => x[s.off + j]);
    if (l.type === 'osc') return { ...l, model: unpack(l.model, piece) };
    const thickness = { ...l.thickness, value: piece[0] };
    if (l.type === 'nk') return { ...l, thickness };
    return { ...l, thickness, params: l.params.map((p, j) => (j < s.len - 1 ? { ...p, value: piece[1 + j] } : p)) };
  });
}
/** How many parameters the fit would move (thickness and the parameters whose switch is on, with room between the limits). */
export function freeCount(layers: readonly MLayer[]): number {
  try { const b = build(layers); return b.lb.filter((v, i) => b.ub[i] > v).length; } catch { return 0; }
}
/** Why the model cannot be calculated (null = it can), without the data. */
export function layersBlocked(layers: readonly MLayer[]): string | null {
  const bad = layersProblem(layers);
  if (bad) return bad;
  const i = layers.findIndex(l => l.type === 'nk' && !l.nk.wavelengthNm.length);
  if (i >= 0) return `${layers.length > 1 ? `第 ${i + 1} 層：` : ''}${NK_EMPTY_MESSAGE}`;
  const j = layers.findIndex(l => l.type === 'osc' && modelProblem(l.model));
  if (j >= 0) return `第 ${j + 1} 層的振子表不能用。`;
  return null;
}
/** A layer that absorbs: an oscillator table with a term, or a known n/k with k > 0. */
export function layerAbsorbs(l: MLayer): boolean {
  if (l.type === 'osc') return l.model.oscs.length > 0;
  if (l.type === 'nk') return l.nk.k.some(v => v > 1e-3);
  return false;
}
/** Does the fit move something of this layer (thickness or one of its parameters)? */
export function layerReleased(l: MLayer): boolean {
  if (l.type === 'osc') return l.model.thickness.fit || [...l.model.eps, ...l.model.oscs.flatMap(o => o.params)].some(p => p.fit && p.max > p.min);
  return l.thickness.fit || (l.type === 'cauchy' && l.params.some(p => p.fit && p.max > p.min));
}
/** Two or more absorbing layers with the fit released: thickness and n/k can compensate each other. */
export const multiAbsorbing = (layers: readonly MLayer[]) => layers.filter(l => layerAbsorbs(l) && layerReleased(l)).length >= 2;
const mainIndex = (layers: readonly MLayer[]) => Math.max(0, layers.findIndex(layerAbsorbs));

// ───────────────────────── evaluation and fit ─────────────────────────
export interface LayerCurves { n: number[]; k: number[]; eps1: number[]; eps2: number[] }
/** Evaluation of the layers; the top-level curves are those of the main layer (the first absorbing one, else the first). */
export interface StackEval extends Evaluation { layers: LayerCurves[] }
const single = (layers: readonly MLayer[]): MOscLayer | null => (layers.length === 1 && layers[0].type === 'osc' && !hasMixed(layers) ? layers[0] : null);

export function evaluateStack(ctx: Ctx, layers: readonly MLayer[]): StackEval {
  const one = single(layers);
  if (one) { const ev = evaluate(ctx, one.model); return { ...ev, layers: [{ n: ev.n, k: ev.k, eps1: ev.eps1, eps2: ev.eps2 }] }; }
  const { P } = ctx, b = build(layers), layered = new Layered(P, b.mls, undefined, b.mix), x = Float64Array.from(b.x), r = layered.f(x);
  let S = 0; for (let i = 0; i < r.length; i++) S += r[i] * r[i];
  const nFree = b.lb.filter((v, i) => b.ub[i] > v).length, nw = P.E.length;
  const curves: LayerCurves[] = b.mls.map((ml, i) => {
    const re = new Float64Array(nw), im = new Float64Array(nw);
    ml.model.eval(P.E, x.subarray(ml.pOff, ml.pOff + ml.model.nParams), re, im);
    const nk = layered.nkOf(x, i);
    return { n: nk.n, k: nk.k, eps1: Array.from(re), eps2: Array.from(im) };
  });
  let minEps2 = Infinity;
  layers.forEach((l, i) => { if (l.type === 'osc') for (const v of curves[i].eps2) minEps2 = Math.min(minEps2, v); });
  const m = curves[mainIndex(layers)];
  return { mse: Number.isFinite(S) ? layered.mse(S, nFree) : Infinity, nFree, wavelengthNm: Array.from(P.wl), n: m.n, k: m.k, eps1: m.eps1, eps2: m.eps2, points: layered.points(x), minEps2, layers: curves };
}

/** 擬合: one least-squares fit from the current values; every parameter whose switch is on moves together. */
export function fitStack(ctx: Ctx, layers: readonly MLayer[], hooks: Hooks = {}): { layers: MLayer[]; mse: number; nFree: number } {
  const one = single(layers);
  if (one) { const f = fitFinal(ctx, one.model, hooks); return { layers: [{ ...one, model: f.model }], mse: f.mse, nFree: f.nFree }; }
  const { P } = ctx, b = build(layers), layered = new Layered(P, b.mls, undefined, b.mix);
  hooks.onProgress?.({ stage: '擬合量測的 Ψ/Δ', fraction: 0.3 });
  const x0 = b.x.map((v, i) => Math.min(b.ub[i], Math.max(b.lb[i], v)));
  const q = boundedLsq({ f: layered.f, jac: layered.jac }, x0, { lb: b.lb, ub: b.ub, xScale: x0.map(v => Math.max(Math.abs(v), 0.05)), maxNfev: MULTI_MAXNFEV, shouldStop: hooks.shouldStop });
  const nFree = b.lb.filter((v, i) => b.ub[i] > v).length;
  return { layers: unpackLayers(layers, b, q.x), mse: layered.mse(q.S, nFree), nFree };
}

// ───────────────────────── ± of the fit (uncertainty.ts) ─────────────────────────
/** Names of the parameters of the layers, in the order of the parameter vector (x = per layer: thickness, then its parameters). */
export function uncParams(layers: readonly MLayer[]): UncParam[] {
  const out: UncParam[] = [], many = layers.length > 1;
  layers.forEach((l, i) => {
    const pre = many ? `第 ${i + 1} 層` : '';
    out.push({ label: `${pre}膜厚`, layer: i, role: 'thickness' });
    const sp = pre ? `${pre} ` : '';
    if (l.type === 'osc') {
      l.model.eps.forEach(p => out.push({ label: `${sp}${p.name}`, layer: i, role: 'param', id: `eps:${p.id}` }));
      layoutOf(l.model).order.forEach((o, k) => o.params.forEach(p => out.push({ label: `${sp}振子 ${k + 1} ${p.name}`, layer: i, role: 'param', id: `${o.id}:${p.id}` })));
    } else if (l.type === 'cauchy') {
      const n = cauchyTwo(l) ? 2 : 3;
      l.params.slice(0, n).forEach(p => out.push({ label: `${sp}${p.id}`, layer: i, role: 'param', id: p.id }));
    }
  });
  // the mixed layers, in the order of build(): the surface roughness layer, then the interface layers
  if (layers[0]?.surface?.on) out.push({ label: '表面粗糙層', layer: 0, role: 'thickness', mix: 'rough' });
  layers.forEach((l, i) => { if (l.iface?.on) out.push({ label: layers.length > 1 ? `第 ${i + 1} 層下方介面層` : '介面層', layer: i, role: 'thickness', mix: 'iface' }); });
  return out;
}
/** MSE of the layers as they are, counted with `nFree` free parameters (a scan that holds one parameter fixed keeps the count of the model it started from, so its points compare). */
export function stackMseWith(ctx: Ctx, layers: readonly MLayer[], nFree: number): number {
  const b = build(layers), L = new Layered(ctx.P, b.mls, undefined, b.mix), r = L.f(Float64Array.from(b.x));
  let S = 0; for (let i = 0; i < r.length; i++) S += r[i] * r[i];
  return Number.isFinite(S) ? L.mse(S, nFree) : Infinity;
}
/** ± of the layers at their current values (call it right after a fit). Null when it cannot be calculated; never throws. */
export function layersUncertainty(ctx: Ctx, layers: readonly MLayer[], mse?: number): Uncertainty | null {
  try {
    const b = build(layers), L = new Layered(ctx.P, b.mls, undefined, b.mix), params = uncParams(layers);
    if (params.length !== b.x.length) return null;
    return computeUncertainty({ L, x: b.x, lb: b.lb, ub: b.ub, params, thicknessReference: multiAbsorbing(layers), mse });
  } catch { return null; }
}

/** One step of the manual page; the last step (擬合) fits all layers, the other steps are manualFit.ts's. */
export function runManualStep(inp: ManualInput, hooks: { onProgress?: (p: { stage: string; fraction: number }) => void; shouldStop?: () => boolean } = {}): ManualFitState {
  const st = inp.state;
  if (inp.op !== 'final' || !st.layers) return runManualFitStage(inp, hooks);
  const ctx = contextOf(inp.points, stepOptions(inp.options, st.settings));
  if (st.base) ctx.P.setShift(st.base.aoiShiftDeg);
  const f = fitStack(ctx, st.layers, { shouldStop: hooks.shouldStop, onProgress: hooks.onProgress });
  // the same bookkeeping as the single-table last step: it is done, the later results are out of date, the inputs are signed
  const opts = stepOptions(inp.options, st.settings), sig = signature(inp.points, opts, 'final'), idx = STAGE_IDS.indexOf('final');
  const done: ManualFitState['done'] = {}; STAGE_IDS.forEach((k, i) => { if (i < idx) done[k] = st.done[k]; }); done.final = true;
  const uncertainty = layersUncertainty(ctx, f.layers, f.mse);
  return withLayers(st, plain(f.layers), { fitted: true, uncertainty: uncertainty ? plain(uncertainty) : null, restoreLayers: plain(st.layers), done, sig: { ...st.sig, final: sig.final }, stage: Math.max(st.stage, idx) });
}

/** A state that holds its model as `model` (a single table) now holds it as `layers`. */
export function ensureLayers(st: ManualFitState): ManualFitState {
  if (st.layers || !st.model) return st;
  return { ...st, layers: [oscLayerOf(st.model)], model: undefined, restoreLayers: restoreOf(st) };
}
/** The thickness limits the engine options carry for the manual model: those of a single layer (as the result's 「停在邊界」 reads them), none for several. */
export function rangeOfLayers(layers: readonly MLayer[]): [number, number] | null {
  if (layers.length !== 1) return null;
  const t = thicknessOf(layers[0]);
  return t.fit ? [t.min, t.max] : [t.value, t.value];
}
/** The curves and the result of the layers as they are (the downloads and the live numbers). */
export function evaluateStackState(points: readonly import('./types').PsiDeltaPoint[], options: Partial<import('./types').AutofitOptions>, st: ManualFitState): { ctx: Ctx; ev: StackEval; result: AutofitResult } | null {
  const layers = layersOf(st);
  if (!layers.length) return null;
  const ctx = contextOf(points, stepOptions(options, st.settings));
  if (st.base) ctx.P.setShift(st.base.aoiShiftDeg);
  const ev = evaluateStack(ctx, layers);
  return { ctx, ev, result: resultOfStack(ctx, st.base ?? null, layers, ev, st.fitted ? st.uncertainty ?? null : null) };
}

// ───────────────────────── result in the form of the auto page's ─────────────────────────
const specModel = (l: MLayer): NonNullable<LayerSpec['model']> => (l.type === 'osc' ? 'multi_oscillator' : l.type === 'cauchy' ? 'cauchy' : 'nk');
export function layerSpecsOf(layers: readonly MLayer[]): LayerSpec[] {
  return layers.map(l => {
    const t = thicknessOf(l);
    return {
      kind: 'film' as const, name: l.name, model: specModel(l), start: 'user' as const, expectedNm: t.value, tolPct: null,
      thickness: { value: t.value, min: t.min, max: t.max, fit: t.fit }, params: [] as ParamSpec[], ...(l.type === 'nk' ? { nk: l.nk } : {}),
    };
  });
}
const onBound = (v: number, lo: number, hi: number) => hi > lo && (Math.abs(v - lo) <= 1e-6 * Math.max(1, Math.abs(lo)) || Math.abs(v - hi) <= 1e-6 * Math.max(1, Math.abs(hi)));

/** The result of the layers as an auto-fit result: a single oscillator table as before, otherwise the multi-layer form (stack). */
export function resultOfStack(ctx: Ctx, baseIn: AutofitResult | null, layers: readonly MLayer[], ev: StackEval = evaluateStack(ctx, layers), unc: Uncertainty | null = null): AutofitResult {
  const one = single(layers);
  if (one) return resultOf(ctx, baseIn, one.model, ev);
  const first = thicknessOf(layers[0]);
  const base = baseIn ?? stubBase(ctx, { thickness: first });
  const mi = mainIndex(layers), main = layers[mi], mt = thicknessOf(main);
  const out: StackLayerResult[] = layers.map((l, i) => {
    const t = thicknessOf(l), c = ev.layers[i];
    const r: StackLayerResult = {
      kind: l.type === 'osc' ? 'absorbing' : l.type === 'nk' ? 'nk' : 'cauchy', name: l.name, thicknessNm: t.value, range: { lo: t.fit ? t.min : t.value, hi: t.fit ? t.max : t.value, user: true }, fixed: !t.fit, n: c.n, k: c.k,
    };
    if (l.type === 'cauchy') r.cauchy = { A: l.params[0].value, B: l.params[1].value, fitted: l.params[0].fit || l.params[1].fit, aFitted: l.params[0].fit, bFitted: l.params[1].fit };
    return r;
  });
  let peaks: AutofitResult['peaks'] = [];
  if (main.type === 'osc') {
    const model = modelOf(main.model), pk = pack(main.model);
    const kAt = (wl: number) => { const re = new Float64Array(1), im = new Float64Array(1); model.eval([HC / wl], pk.x.slice(1), re, im); return nkOfEps(re[0], im[0])[1]; };
    peaks = findPeaksFn(kAt, ctx.P.wl[0], ctx.P.wl[ctx.P.wl.length - 1]);
  }
  const warnings: AutofitWarning[] = base.warnings.filter(w => w.code === 'transparent' || w.code === 'thickness');
  if (ev.mse > LIMITS.poorMse) warnings.push({ code: 'mse', message: `擬合不佳（MSE ${ev.mse.toFixed(1)}），結果不可直接使用。` });
  if (ev.minEps2 < -1e-10) warnings.push({ code: 'peak', message: `ε2 在某些波長是負的（最小 ${ev.minEps2.toFixed(3)}），這不是物理的吸收（自由修正項或振子設定造成）。` });
  for (const m of roughNotes(layers, true, uncRough(unc)?.pm).messages) warnings.push({ code: 'roughness', message: m });
  const notes = [...base.notes];
  layers.forEach((l, i) => { if (l.type === 'cauchy' && !cauchyTwo(l)) notes.push(`${layers.length > 1 ? `第 ${i + 1} 層 ` : ''}Cauchy C = ${l.params[2].value.toPrecision(5)}${l.params[2].fit ? '（擬合）' : '（固定）'}`); });
  const sol: StackSolution = { mse: ev.mse, layers: out, points: ev.points, peaks };
  const res: AutofitResult = {
    ...base, model: 'stack', thicknessNm: mt.value, thicknessFixed: !mt.fit, thicknessUndetermined: false, mse: ev.mse, wavelengthNm: ev.wavelengthNm, n: ev.layers[mi].n, k: ev.layers[mi].k, peaks, spline: undefined,
    points: ev.points, candidates: [], kk: { maxDevN: 0, rmsDevN: 0, consistent: true, checked: false }, maxJumpN: 0, warnings, notes, genosc: undefined, layerFits: undefined, scan: undefined,
    stack: { solutions: [sol], nonUnique: false, thicknessCompensation: multiAbsorbing(layers) || undefined, endPoints: [{ mse: ev.mse, thicknessNm: out.map(l => l.thicknessNm) }], mainLayer: mi },
    thicknessRange: null, options: { ...ctx.opt, layers: layerSpecsOf(layers) }, ...(hasMixed(layers) ? { mixed: mixedInfoOf(layers) } : { mixed: undefined }),
  };
  void onBound;
  return res;
}

/** What the candidate table shows: each layer's thickness, the total and the MSE (single oscillator layer: also the main peak). */
export interface StackSummary { thicknessesNm: number[]; totalNm: number; mse: number; peak: { wavelengthNm: number; k: number } | null }
export function summarizeStack(ctx: Ctx, layers: readonly MLayer[]): StackSummary {
  const one = single(layers);
  if (one) { const s = summarize(ctx, one.model); return { thicknessesNm: [s.thicknessNm], totalNm: s.thicknessNm, mse: s.mse, peak: s.peak }; }
  const ev = evaluateStack(ctx, layers), mi = mainIndex(layers), main = layers[mi];
  let peak: StackSummary['peak'] = null;
  if (main.type === 'osc') {
    const model = modelOf(main.model), pk = pack(main.model);
    const kAt = (wl: number) => { const re = new Float64Array(1), im = new Float64Array(1); model.eval([HC / wl], pk.x.slice(1), re, im); return nkOfEps(re[0], im[0])[1]; };
    const p = findPeaksFn(kAt, ctx.P.wl[0], ctx.P.wl[ctx.P.wl.length - 1]).sort((a, b) => b.k - a.k)[0];
    if (p) peak = { wavelengthNm: p.wavelengthNm, k: p.k };
  }
  return { thicknessesNm: layers.map(l => thicknessOf(l).value), totalNm: totalThickness(layers), mse: ev.mse, peak };
}

// ───────────────────────── known n/k: wavelength coverage ─────────────────────────
/** The wavelength range of each known n/k layer (index in the list, first and last wavelength). */
export function nkRanges(layers: readonly MLayer[]): { i: number; a: number; b: number; name: string }[] {
  const out: { i: number; a: number; b: number; name: string }[] = [];
  layers.forEach((l, i) => { if (l.type === 'nk' && l.nk.wavelengthNm.length) out.push({ i, a: l.nk.wavelengthNm.reduce((x, y) => Math.min(x, y)), b: l.nk.wavelengthNm.reduce((x, y) => Math.max(x, y)), name: l.nk.name }); });
  return out;
}

// ───────────────────────── model files (version 2: 1–3 layers) ─────────────────────────
export const MODEL_FILE_V2 = 2;
export function layersToFileText(layers: readonly MLayer[]): string {
  return JSON.stringify({ format: 'autoellipso-model', version: MODEL_FILE_V2, layers: plain(layers) }, null, 2);
}
/** A model file read back (version 1: one oscillator table → one layer; version 2: the layers). `error` says why it cannot be used. */
export function parseLayersFile(text: string): { layers: MLayer[] | null; error?: string } {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return { layers: null, error: '不是有效的 JSON 檔（檔案內容無法解析）。' }; }
  const f = raw as { format?: unknown; version?: unknown; model?: unknown; layers?: unknown } | null;
  if (!f || typeof f !== 'object') return { layers: null, error: '檔案內容不是模型檔。' };
  if (f.format !== 'autoellipso-model') return { layers: null, error: '這不是 AutoEllipso 的模型檔（缺少 format 標記）；專案檔請用「開啟專案」。' };
  if (f.version === 1) {
    const why = modelProblem(f.model);
    if (why) return { layers: null, error: `模型檔內容不正確：${why}。` };
    return { layers: [oscLayerOf(plain(f.model as MModel), '膜', newLayerId())] };
  }
  if (f.version !== MODEL_FILE_V2) return { layers: null, error: `模型檔版本 ${String(f.version)} 不支援（支援版本 1 與 2）。` };
  const why = layersProblem(f.layers);
  if (why) return { layers: null, error: `模型檔內容不正確：${why}。` };
  return { layers: plain(f.layers as MLayer[]) };
}

// ───────────────────────── from the auto page ─────────────────────────
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);
const pget = (ps: readonly ParamSpec[], id: string) => ps.find(p => p.id === id);
const EPS_NAMES = ['ε∞', 'UV 極點振幅', 'UV 極點能量 (eV)', 'IR 極點振幅'];
const OSC_NAMES: Record<string, string[]> = { gaussian: ['振幅', '中心能量 (eV)', '寬度 FWHM (eV)'], lorentz: ['振幅', '中心能量 (eV)', '寬度 (eV)'], 'tauc-lorentz': ['振幅', '中心能量 (eV)', '寬度 C (eV)', 'Eg (eV)'] };
const OSC_KEY_IDS: Record<string, string[]> = { gaussian: ['A', 'E', 'W'], lorentz: ['A', 'E', 'W'], 'tauc-lorentz': ['A', 'E', 'C', 'Eg'] };
const fixedParam = (id: string, name: string, v: number): MParam => ({ id, name, value: v, min: v, max: v, fit: false });
const thicknessFromStack = (l: StackLayerResult): MThickness => {
  const d = l.thicknessNm, lo = Math.min(l.range.lo, d), hi = Math.max(l.range.hi, d);
  return { value: d, min: lo, max: hi, fit: !l.fixed && hi > lo };
};

/** A fitted oscillator layer (Gaussian / Lorentz / Tauc-Lorentz) as an oscillator table; `reason` when its table is incomplete. */
function oscFromFit(f: LayerFit, t: MThickness, name: string): { layer: MOscLayer | null; reason?: string } {
  if (!isOscModel(f.model) || !f.oscCount) return { layer: null, reason: '沒有振子表' };
  const kind = f.model, ids = OSC_KEY_IDS[kind];
  const eps = ['eps_inf', 'uv_amp', 'uv_e', 'ir_amp'].map((id, j) => { const p = pget(f.params, id); return p ? { id, name: EPS_NAMES[j], value: p.value, min: p.min, max: p.max, fit: p.fit } : null; });
  if (eps.some(e => !e)) return { layer: null, reason: '參數表不完整' };
  const oscs = [];
  for (let i = 1; i <= f.oscCount; i++) {
    const ps = ids.map((k, j) => { const p = pget(f.params, `${k}${i}`); return p ? { id: k, name: OSC_NAMES[kind][j], value: p.value, min: p.min, max: p.max, fit: p.fit } : null; });
    if (ps.some(p => !p)) return { layer: null, reason: `第 ${i} 個振子不完整` };
    oscs.push({ id: newId(), type: kind, params: ps as MParam[] });
  }
  return { layer: { id: newLayerId(), name, type: 'osc', model: { eps: eps as MParam[], oscs, thickness: t, variant: 'single' } } };
}

/** The automatic layer of a stack (Drude + 3 Lorentz) as an oscillator table: ε∞, one Drude term and three Lorentz terms; the poles are zero. */
function dlLayer(x: readonly number[], t: MThickness, name: string, fit = true): MOscLayer {
  const eps: MParam[] = [
    { id: 'eps_inf', name: EPS_NAMES[0], value: x[0], min: DL_LB[0], max: DL_UB[0], fit },
    fixedParam('uv_amp', EPS_NAMES[1], 0), fixedParam('uv_e', EPS_NAMES[2], 11), fixedParam('ir_amp', EPS_NAMES[3], 0),
  ];
  const drude = { id: newId(), type: 'drude' as const, params: [
    { id: 'P', name: '強度 ωp² (eV²)', value: x[1], min: DL_LB[1], max: DL_UB[1], fit }, { id: 'G', name: '碰撞率 γ (eV)', value: x[2], min: DL_LB[2], max: DL_UB[2], fit }] };
  const lor = [0, 1, 2].map(i => {
    const a = x[3 + 3 * i], w0 = x[4 + 3 * i], g = x[5 + 3 * i], lo = 3 + 3 * i;
    // a·w0² / (w0² − E² − iEg) = A·B·E0 / (E0² − E² − iBE) with A = a·w0/g, B = g, E0 = w0
    return { id: newId(), type: 'lorentz' as const, params: [
      { id: 'A', name: '振幅', value: a * w0 / g, min: DL_LB[lo] * DL_LB[lo + 1] / DL_UB[lo + 2], max: DL_UB[lo] * DL_UB[lo + 1] / DL_LB[lo + 2], fit },
      { id: 'E', name: '中心能量 (eV)', value: w0, min: DL_LB[lo + 1], max: DL_UB[lo + 1], fit },
      { id: 'W', name: '寬度 (eV)', value: g, min: DL_LB[lo + 2], max: DL_UB[lo + 2], fit }] };
  });
  return { id: newLayerId(), name, type: 'osc', model: { eps, oscs: [drude, ...lor], thickness: t, variant: 'single' } };
}

/**
 * The layers of an auto-fit result (the solution `sol` that is shown) as manual layers, with values, limits and fit switches.
 * A layer whose model the manual page does not have (B-Spline, Sellmeier, custom, mixed oscillators, a Cauchy with k) is refused with
 * the layer and the reason: nothing is approximated.
 */
export function layersFromAuto(r: AutofitResult | null | undefined, sol = 0): { layers: MLayer[] | null; reason?: string; note?: string } {
  const c = layersFromAutoPlain(r, sol), s = r?.mixed?.surface;
  if (c.layers && s) {
    // the auto page's surface roughness layer comes along: the same thickness, the same 0–50 nm range, fitted
    const t = r?.stack?.solutions[sol]?.roughnessNm ?? s.thicknessNm;
    c.layers = [{ ...c.layers[0], surface: { on: true, thickness: { value: t, min: s.lo, max: s.hi, fit: true } } }, ...c.layers.slice(1)];
  }
  // the manual page has no angle offset: say so instead of showing another MSE without a word
  if (c.layers && r && r.aoiShiftDeg !== 0) c.note = `${c.note ? `${c.note} ` : ''}自動擬合用了入射角偏移 ${r.aoiShiftDeg.toFixed(3)}°，手動擬合沒有這個設定（角度當作 0），所以 MSE 會比較高，膜厚也可能略有不同。`;
  return c;
}
function layersFromAutoPlain(r: AutofitResult | null | undefined, sol: number): { layers: MLayer[] | null; reason?: string; note?: string } {
  if (!r) return { layers: null, reason: '自動擬合頁還沒有結果。請先在自動擬合頁擬合一次。' };
  if (r.blankBase) return { layers: null, reason: '用了空白片校正的結果不能帶入手動擬合：手動擬合沒有空白片校正，數值會不一致。' };
  if (r.thinFilm) return { layers: null, reason: '超薄膜模式的結果沒有可以帶入手動擬合的層。' };
  if (!r.stack) {
    const f = r.layerFits?.[0];
    if (f && isOscModel(f.model) && f.oscCount) {
      const o = oscFromFit(f, { value: f.thicknessNm, min: Math.min(f.thicknessRange[0], f.thicknessNm), max: Math.max(f.thicknessRange[1], f.thicknessNm), fit: !f.thicknessFixed }, '膜');
      if (o.layer) {
        if (r.scan || r.fullBandAbsorbing) o.layer.model.variant = 'absorbing';
        return { layers: [o.layer] };
      }
      return { layers: null, reason: `自動擬合結果的${o.reason}，無法帶入。` };
    }
    if (r.model === 'cauchy' && r.cauchy) {
      // the Cauchy target: A, B, C and the thickness fitted on the transparent band only
      const c = r.cauchy, lo = r.thicknessRange?.lo ?? r.options.thicknessMinNm ?? 1, hi = r.thicknessRange?.hi ?? r.options.thicknessMaxNm ?? 2000;
      const t: MThickness = { value: r.thicknessNm, min: Math.min(lo, r.thicknessNm), max: Math.max(hi, r.thicknessNm), fit: !r.thicknessFixed };
      const band = r.cauchyRangeNm ? `${r.cauchyRangeNm[0].toFixed(0)}–${r.cauchyRangeNm[1].toFixed(0)} nm` : `≥ ${c.transparentMinNm} nm`;
      return { layers: [{ id: newLayerId(), name: 'Cauchy', type: 'cauchy', thickness: t, params: cauchyParams(c.A, c.B, c.C, { A: true, B: true, C: true }) }], note: `自動擬合的 Cauchy 只用透明波段（${band}）算 MSE；手動擬合用目前的擬合波長範圍，所以 MSE 不一定相同（要相同，請在擬合設定把波長範圍設成這個波段）。` };
    }
    const what = r.model === 'cauchy' ? 'Cauchy（透明波段）' : 'B-Spline';
    return { layers: null, reason: `自動擬合的結果是 ${what}，沒有可以帶入的層。請在自動擬合頁選 Gaussian、Lorentz、Tauc-Lorentz、Cauchy、Drude 或已知 n/k 再擬合，或用「建立新模型」。` };
  }
  const s = r.stack.solutions[sol] ?? r.stack.solutions[0], many = s.layers.length > 1;
  const out: MLayer[] = [];
  // an oscillator layer found in a stack (stackOsc.ts) is fitted with the other layers' own parameters held at their earlier values (unless the user set them)
  const frozen = (i: number) => !!r.stack!.oscLayer && i !== r.stack!.oscLayer.layer && r.options.layers?.[i]?.start !== 'user';
  for (let i = 0; i < s.layers.length; i++) {
    const l = s.layers[i], who = `${many ? `第 ${i + 1} 層` : '這一層'}（${l.name}）`, t = thicknessFromStack(l), f = l.fit, key = l.model;
    const refuse = (why: string) => ({ layers: null as MLayer[] | null, reason: `${who}不能帶入手動擬合：${why}。手動擬合沒有近似的做法，請在自動擬合頁改用可帶入的模型（Cauchy、已知 n/k、Gaussian、Lorentz、Tauc-Lorentz、Drude、自動），或在手動擬合自己建立這一層。` });
    // known n/k
    if (l.kind === 'nk' || key === 'nk') {
      const spec = r.options.layers?.[i], tab = spec?.nk;
      if (!tab || !tab.wavelengthNm.length) return refuse('找不到這層的 n/k 表');
      out.push({ id: newLayerId(), name: l.name, type: 'nk', thickness: t, nk: { name: spec?.name ?? l.name, wavelengthNm: [...tab.wavelengthNm], n: [...tab.n], k: [...tab.k] } });
      continue;
    }
    // Cauchy: the legacy transparent layer or the registry's Cauchy with k = 0
    if ((!key && l.kind === 'cauchy') || key === 'cauchy') {
      const c = l.cauchy;
      if (!c) return refuse('結果沒有 Cauchy 的 A、B');
      const tab = f?.params ?? [];
      const Cp = pget(tab, 'C'), userVector = !!f && !!l.params && l.params.length === tab.length;   // start 自訂: every table parameter is in the fit (otherwise the model is A and B only, k = 0)
      if (userVector) for (const id of ['k0', 'k1']) { const p = pget(tab, id); if (p && (Math.abs(p.value) > 0 || (p.fit && p.max > p.min))) return refuse(`這層的 Cauchy 有消光係數（${id}），手動擬合的 Cauchy 的 k 固定為 0`); }
      const bounds = (id: 'A' | 'B') => { const p = pget(tab, id); return p ? [p.min, p.max] as const : id === 'A' ? [1, 3.5] as const : [-0.05, 0.3] as const; };
      const [aLo, aHi] = bounds('A'), [bLo, bHi] = bounds('B');
      // with the automatic start the model is A and B only (the table's C is not in it), so C is 0
      const prm = cauchyParams(c.A, c.B, userVector && Cp ? Cp.value : 0, { A: !frozen(i) && (c.aFitted ?? c.fitted), B: !frozen(i) && (c.bFitted ?? c.fitted), C: !!(userVector && Cp?.fit) });
      prm[0] = { ...prm[0], min: Math.min(aLo, c.A), max: Math.max(aHi, c.A) }; prm[1] = { ...prm[1], min: Math.min(bLo, c.B), max: Math.max(bHi, c.B) };
      if (userVector && Cp) prm[2] = { ...prm[2], min: Math.min(Cp.min, Cp.value), max: Math.max(Cp.max, Cp.value) };
      out.push({ id: newLayerId(), name: l.name, type: 'cauchy', thickness: t, params: prm });
      continue;
    }
    // Drude (registry): ε = ε∞ − ωp² / (E² + iΓE) = ε∞ + the manual Drude term with P = ωp², G = Γ
    if (key === 'drude') {
      const tab = f?.params ?? [], e = pget(tab, 'eps_inf'), w = pget(tab, 'wp'), g = pget(tab, 'gamma');
      if (!e || !w || !g) return refuse('Drude 的參數表不完整');
      out.push({ id: newLayerId(), name: l.name, type: 'osc', model: { eps: [
        { id: 'eps_inf', name: EPS_NAMES[0], value: e.value, min: e.min, max: e.max, fit: e.fit && !frozen(i) }, fixedParam('uv_amp', EPS_NAMES[1], 0), fixedParam('uv_e', EPS_NAMES[2], 11), fixedParam('ir_amp', EPS_NAMES[3], 0)],
      oscs: [{ id: newId(), type: 'drude', params: [
        { id: 'P', name: '強度 ωp² (eV²)', value: w.value ** 2, min: w.min ** 2, max: w.max ** 2, fit: w.fit && !frozen(i) },
        { id: 'G', name: '碰撞率 γ (eV)', value: g.value, min: g.min, max: g.max, fit: g.fit && !frozen(i) }] }], thickness: t, variant: 'single' } });
      continue;
    }
    // Gaussian / Lorentz / Tauc-Lorentz with their oscillator table
    if (f && isOscModel(f.model) && f.oscCount) {
      const o = oscFromFit({ ...f, params: f.params }, t, l.name);
      if (!o.layer) return refuse(`${o.reason}`);
      out.push(o.layer);
      continue;
    }
    // 自動 (Drude + 3 Lorentz): the 12 parameters of the layer
    if ((key === 'auto' || (key && isOscModel(key)) || (!key && l.kind === 'absorbing')) && l.params?.length === 12 && l.params.every(v => Number.isFinite(num(v)))) {
      out.push(dlLayer(l.params, t, l.name, !frozen(i)));
      continue;
    }
    return refuse(key ? `「${MODEL_LABEL[key]}」模型沒有對應的手動層` : '這層的類型沒有對應的手動層');
  }
  const absorbing = out.filter(layerAbsorbs).length;
  return { layers: out, note: absorbing > 1 ? MULTI_ABSORB_HINT : undefined };
}

export { oscBounds };
