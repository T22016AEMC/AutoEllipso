/**
 * Models of a layer on the main page: which are absorbing, the parameter tables, and the dispersion models behind them.
 *
 * - Gaussian / Lorentz / Tauc-Lorentz: the Gen-Osc form of the engine (ε∞, UV pole, IR pole and any number of oscillators).
 * - Cauchy, Sellmeier, Drude, mixed oscillators, custom: the formulas of the model registry, evaluated as they are.
 * - Known n/k: a table (fixed).
 */
import { effectiveTaucGap } from '../models/taucLorentz';
import { modelRegistry } from '../modelRegistry/registry';
import { EpsModel, genOscModel, OSC_LABEL, OSC_PARAMS, tableModel } from './dispersion';
import { HC } from './problem';
import type { LayerSpec, ModelKey, OscKindName, ParamSpec } from './types';

export const MODEL_LABEL: Record<ModelKey, string> = {
  auto: 'B-Spline', cauchy: 'Cauchy', sellmeier: 'Sellmeier', gaussian: 'Gaussian', lorentz: 'Lorentz', 'tauc-lorentz': 'Tauc-Lorentz',
  drude: 'Drude', multi_oscillator: '混合振子', custom: '自訂模型', nk: '已知 n/k 檔',
};
export const MODEL_KEYS = Object.keys(MODEL_LABEL) as ModelKey[];
/**
 * The key 'auto' is one model with two meanings: one layer = B-Spline (n, k only), several layers = Drude + 3 Lorentz (what the multi-layer
 * fit really does with it). The key and the calculation are unchanged; only the words differ.
 */
export const AUTO_STACK_LABEL = 'Drude＋3 Lorentz';
export const BSPLINE_MENU_LABEL = 'B-Spline（只看 n/k，不做振子擬合）';
/** The label of a model on a screen where `multi` says whether the structure has several layers. */
export const modelLabelIn = (m: ModelKey, multi: boolean): string => (m === 'auto' && multi ? AUTO_STACK_LABEL : MODEL_LABEL[m]);
/** A layer result of a multi-layer fit: 'auto' is always Drude + 3 Lorentz there. */
export const stackModelLabel = (m: ModelKey): string => modelLabelIn(m, true);
export const REGISTRY_ID: Partial<Record<ModelKey, string>> = { cauchy: 'cauchy', sellmeier: 'sellmeier', drude: 'drude', multi_oscillator: 'multi_oscillator', custom: 'custom' };
export const OSC_KEYS: readonly ModelKey[] = ['gaussian', 'lorentz', 'tauc-lorentz'];
export const isOscModel = (m: ModelKey | undefined): m is OscKindName => m === 'gaussian' || m === 'lorentz' || m === 'tauc-lorentz';
/** Models whose layer absorbs (k is not 0 by construction). 'auto' in a stack is Drude + 3 Lorentz, also absorbing. */
export const ABSORBING: readonly ModelKey[] = ['auto', 'gaussian', 'lorentz', 'tauc-lorentz', 'drude', 'multi_oscillator', 'custom'];
export const OSC_MAX = 10;

// ── Gen-Osc parameter table ──
export interface GenOscBounds { lb0: number[]; ub0: number[]; oscLb: number[]; oscUb: number[] }
/** Bounds of the Gen-Osc fits. single: one film (B-spline start); stack: an oscillator layer inside a stack. */
export function genOscBounds(kind: OscKindName, emax: number, variant: 'single' | 'stack' | 'absorbing'): GenOscBounds {
  const tl = kind === 'tauc-lorentz';
  // absorbing: a film that absorbs over the whole range (thickness scan / fixed thickness without transparent region): wider limits
  if (variant === 'absorbing') return {
    lb0: [0.5, 0, emax + 0.3, 0], ub0: [10, 1000, Math.max(20, emax + 5), 20],
    oscLb: tl ? [0, 0.05, 0.05, 0] : [0, 0, 0.05], oscUb: tl ? [1000, emax + 2, 15, emax + 2] : [200, emax + 3, 15],
  };
  if (variant === 'single') return {
    lb0: [0.5, 0, emax + 0.3, 0], ub0: [5, 1000, Math.max(20, emax + 5), 5],
    oscLb: tl ? [0, 0.3, 0.05, 0] : [0, 0.3, 0.05], oscUb: tl ? [1000, emax + 2, 5, emax + 2] : [30, emax + 2, 5],
  };
  return {
    lb0: [0.5, 0, emax + 0.3, 0], ub0: [5, 1000, Math.max(20, emax + 5), 60],
    oscLb: tl ? [0, 0.3, 0.05, 0] : [0, 0.05, 0.05], oscUb: tl ? [1000, emax + 2, 8, emax + 2] : [200, emax + 2, 8],
  };
}
const OSC_ID: Record<OscKindName, string[]> = { gaussian: ['A', 'E', 'W'], lorentz: ['A', 'E', 'W'], 'tauc-lorentz': ['A', 'E', 'C', 'Eg'] };
const OSC_NAME: Record<OscKindName, string[]> = {
  gaussian: ['振幅', '中心能量 (eV)', '寬度 FWHM (eV)'], lorentz: ['振幅', '中心能量 (eV)', '寬度 (eV)'], 'tauc-lorentz': ['振幅', '中心能量 (eV)', '寬度 C (eV)', 'Eg (eV)'],
};
export const GEN_IDS = ['eps_inf', 'uv_amp', 'uv_e', 'ir_amp'];
const GEN_NAMES = ['ε∞', 'UV 極點振幅', 'UV 極點能量 (eV)', 'IR 極點振幅'];
export function genOscIds(kind: OscKindName, count: number): string[] {
  const ids = [...GEN_IDS];
  for (let i = 1; i <= count; i++) for (const s of OSC_ID[kind]) ids.push(`${s}${i}`);
  return ids;
}
/** Oscillators of a parameter table (ids A1…, E1…, W1… / C1…, Eg1…). */
export function oscCountOf(kind: OscKindName, params: readonly { id: string }[]): number {
  let n = 0;
  while (params.some(p => p.id === `A${n + 1}`)) n++;
  return n;
}
/** Default start of one more oscillator. */
export function defaultOsc(kind: OscKindName): number[] { return kind === 'tauc-lorentz' ? [50, 3.5, 0.4, 2] : [1, 3, 0.4]; }
export const GEN_DEFAULTS = [1.5, 60, 11, 0.01];

/** The table of a Gen-Osc layer. values: x without the thickness; missing values take the defaults. */
export function genOscTable(kind: OscKindName, count: number, emax: number, values?: ArrayLike<number>, variant: 'single' | 'stack' | 'absorbing' = 'single', fit: boolean | boolean[] = true): ParamSpec[] {
  const b = genOscBounds(kind, emax, variant), ids = genOscIds(kind, count), out: ParamSpec[] = [];
  const np = OSC_PARAMS[kind];
  ids.forEach((id, j) => {
    const oscIdx = j < 4 ? -1 : Math.floor((j - 4) / np), within = j < 4 ? j : (j - 4) % np;
    const lo = j < 4 ? b.lb0[j] : b.oscLb[within], hi = j < 4 ? b.ub0[j] : b.oscUb[within];
    const def = j < 4 ? GEN_DEFAULTS[j] : defaultOsc(kind)[within];
    const name = j < 4 ? GEN_NAMES[j] : `振子 ${oscIdx + 1} ${OSC_NAME[kind][within]}`;
    const raw = values && j < values.length ? values[j] : Math.min(hi, Math.max(lo, def));
    // a fitted Eg above its E0 is calculated as E0: report the value that is used
    const value = kind === 'tauc-lorentz' && within === 3 && j >= 4 && values && j < values.length ? effectiveTaucGap(values[j - 2], values[j - 1], raw) : raw;
    out.push({ id, name, value, min: lo, max: hi, fit: Array.isArray(fit) ? fit[j] : fit });
  });
  return out;
}
/** Same table with another oscillator count: kept values stay, new oscillators get defaults. */
export function resizeGenOsc(kind: OscKindName, table: readonly ParamSpec[], count: number, emax: number): ParamSpec[] {
  return genOscTable(kind, count, emax).map(p => { const old = table.find(q => q.id === p.id); return old ? { ...p, value: old.value, min: old.min, max: old.max, fit: old.fit } : p; });
}

// ── registry models ──
export function registryTable(key: ModelKey): ParamSpec[] {
  const id = REGISTRY_ID[key];
  if (!id) return [];
  return Object.values(modelRegistry.createParameterSet(id)).map(p => ({ id: p.id, name: p.name, value: p.current, min: p.min, max: p.max, fit: p.fit }));
}

/** Dispersion model of a registry formula with the parameters `ids` (in that order). ∂ε/∂p by forward differences. */
export function registryEpsModel(registryId: string, ids: readonly string[]): EpsModel {
  const def = modelRegistry.get(registryId);
  if (!def) throw new Error(`找不到模型「${registryId}」。`);
  const np = ids.length;
  let cache: { E: ArrayLike<number>; x: Float64Array; re: Float64Array; im: Float64Array } | null = null;
  const evalInto = (E: ArrayLike<number>, x: ArrayLike<number>, re: Float64Array, im: Float64Array) => {
    const p: Record<string, number> = {};
    for (let j = 0; j < np; j++) p[ids[j]] = x[j];
    for (let i = 0; i < E.length; i++) { const e = def.calculateEpsilon(HC / E[i], p); re[i] = e.eps1; im[i] = e.eps2; }
  };
  return {
    nParams: np,
    eval: evalInto,
    deriv(E, x, j, dRe, dIm) {
      const same = cache && cache.E === E && cache.re.length === E.length && cache.x.length === np && cache.x.every((v, q) => Object.is(v, x[q]));
      if (!same) { const re = new Float64Array(E.length), im = new Float64Array(E.length); evalInto(E, x, re, im); cache = { E, x: Float64Array.from({ length: np }, (_, q) => x[q]), re, im }; }
      const xh = Float64Array.from({ length: np }, (_, q) => x[q]), h = 1e-7 * Math.max(1, Math.abs(x[j]));
      xh[j] += h;
      evalInto(E, xh, dRe, dIm);
      for (let i = 0; i < E.length; i++) { dRe[i] = (dRe[i] - cache!.re[i]) / h; dIm[i] = (dIm[i] - cache!.im[i]) / h; }
    },
  };
}

/** The dispersion model of a new-style layer for the given table. */
export function modelOfLayer(l: LayerSpec): { model: EpsModel; ids: string[] } {
  const m = l.model!;
  if (m === 'nk') { if (!l.nk) throw new Error('「已知 n/k」層要先匯入 n/k 檔。'); return { model: tableModel(l.nk, l.name ?? 'n/k'), ids: [] }; }
  if (isOscModel(m)) {
    const count = oscCountOf(m, l.params ?? []);
    if (!count) throw new Error(`${OSC_LABEL[m]} 至少要有一個振子。`);
    return { model: genOscModel(m, count), ids: genOscIds(m, count) };
  }
  const reg = REGISTRY_ID[m];
  if (!reg) throw new Error(`「${MODEL_LABEL[m]}」不能在自訂時擬合。`);
  const ids = (l.params ?? registryTable(m)).map(p => p.id);
  return { model: registryEpsModel(reg, ids), ids };
}
