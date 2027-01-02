/**
 * Multi-layer fit (port of the validated prototype's fit_stack). Layers top → bottom, substrate below (Si by default).
 *  - transparent (Cauchy A + B/λ²): A within start ± 0.2, B 0…0.03; or index fixed;
 *  - absorbing: Drude + 3 Lorentz (Kramers–Kronig consistent); at most one such layer;
 *  - known n, k: fixed.
 * Thickness range per layer: expected ± tolerance; tolerance 0 = fixed; no limit: 0.2 … max(60, 6 × expected) (prototype);
 * no expected thickness: start at 20 nm, range 0.2 … 2000 nm.
 * Every combination of start points is fitted (thickness × {0.6, 1} for transparent / known layers, × {1, 2, 3} and three
 * oscillator sets for the absorbing layer); all end points are kept. The fits use every s-th wavelength so that about
 * 200 remain (time, as in the prototype); the reported MSE of each solution is computed on all data.
 *
 * Layers of the main page (spec.model set) use the same machinery; see planNew. Start 自訂: one start, the user's
 * values, bounds and fit switches (a parameter whose switch is off stays exactly where it is), all data, no subset.
 */
import { cauchyModel, drudeLorentzModel, DL_LB, DL_STARTS, DL_UB, EpsModel, tableModel } from './dispersion';
import { Layered, ModelLayer } from './layered';
import { ABSORBING, isOscModel, modelOfLayer, registryTable } from './layerModels';
import { boundedLsq, sumSq as sumSqOf } from './lsq';
import type { Problem } from './problem';
import type { LayerSpec, ParamSpec } from './types';

export const STACK_MAX_LAYERS = 3;
export const STACK_SUBSET_WAVELENGTHS = 200;
export const NONUNIQUE_MSE_RATIO = 1.3;
export const NONUNIQUE_THICKNESS_REL = 0.1;
const FREE_DEFAULT_START = 20;

export interface StackLayerPlan {
  spec: LayerSpec; model: EpsModel; lo: number; hi: number; userRange: boolean; fixed: boolean;
  dStarts: number[]; pStarts: number[][]; plb: number[]; pub: number[]; A0?: number;
  /** Main-page layers only. */
  key?: NonNullable<LayerSpec['model']>;
  ids?: string[];
  /** Exact bounds (a fixed parameter is not even moved by 1e-9): start 自訂 and registry formulas. */
  strict?: boolean;
  userStart?: boolean;
  /** Thickness start from a scan of the layer (single registry-formula layer without an expected thickness). */
  scan?: boolean;
  /** Gaussian / Lorentz / Tauc-Lorentz layer with start 自動 in a stack: Drude + 3 Lorentz first, then oscillators (stackOsc.ts). */
  oscKind?: 'gaussian' | 'lorentz' | 'tauc-lorentz';
}
export interface StackEnd { mse: number; S: number; x: Float64Array; nFree: number }
export interface StackFit { plans: StackLayerPlan[]; layered: Layered; full: Layered; ends: StackEnd[]; distinct: StackEnd[]; lb: number[]; ub: number[]; mls: ModelLayer[]; nFree: number }

/** A layer that has free dispersion parameters and absorbs. */
export function freeAbsorbing(l: LayerSpec): boolean {
  if (!l.model) return l.kind === 'absorbing';
  if (!ABSORBING.includes(l.model)) return false;
  return l.start !== 'user' || (l.params ?? []).some(p => p.fit);
}

export function checkLayers(layers: LayerSpec[]): void {
  if (!layers.length) throw new Error('沒有設定任何層。');
  if (layers.length > STACK_MAX_LAYERS) throw new Error(`最多 ${STACK_MAX_LAYERS} 層。`);
  if (layers.length > 1 && layers.some(l => !l.model && l.kind === 'film')) throw new Error('兩層以上時，每一層都要選類型（透明、有吸收或已知 n/k）。');
  if (layers.filter(freeAbsorbing).length > 1) throw new Error('最多只能有一層「有吸收」：兩層都有吸收時，各層的 n、k 與膜厚可以互相抵換，一組 Ψ/Δ 光譜分不開，結果不會唯一。請把其中一層改成已知 n/k，或固定其膜厚與參數後分開量測。');
  for (const l of layers) {
    if (l.expectedNm !== null && !(l.expectedNm > 0)) throw new Error('預計膜厚要大於 0。');
    if (l.tolPct !== null && !(l.tolPct >= 0)) throw new Error('容許 ±% 不能是負數。');
    if ((l.kind === 'nk' || l.model === 'nk') && !l.nk) throw new Error('「已知 n/k」層要先匯入 n/k 檔。');
    if (l.rangeNm && !(l.rangeNm[0] > 0 && l.rangeNm[1] >= l.rangeNm[0])) throw new Error('膜厚範圍要是 0 < 下限 ≤ 上限。');
    if (l.model && l.start === 'user') {
      if (!l.thickness) throw new Error('自訂時要提供膜厚與上下限。');
      if (!(l.thickness.value > 0)) throw new Error('膜厚要大於 0。');
      for (const p of l.params ?? []) if (!(p.min <= p.max) || !Number.isFinite(p.value)) throw new Error(`參數「${p.name ?? p.id}」的下限不可大於上限。`);
    }
  }
}

const uniqueSorted = (a: number[]) => [...new Set(a)].sort((x, y) => x - y);

export function planLayers(layers: LayerSpec[], emax = 6.2): StackLayerPlan[] {
  return layers.map(spec => (spec.model ? planNew(spec, emax) : planLegacy(spec)));
}

function planLegacy(spec: LayerSpec): StackLayerPlan {
  const d = spec.expectedNm ?? FREE_DEFAULT_START;
  const userRange = spec.expectedNm !== null && spec.tolPct !== null;
  const fixed = userRange && spec.tolPct === 0;
  const t = (spec.tolPct ?? 0) / 100;
  const [lo, hi] = fixed ? [d, d] : userRange ? [d * (1 - t), d * (1 + t)] : spec.expectedNm !== null ? [0.2, Math.max(60, 6 * d)] : [0.2, 2000];
  const clip = (v: number) => Math.min(hi, Math.max(lo, v));
  const factors = spec.kind === 'absorbing' ? [1, 2, 3] : [0.6, 1];
  const dStarts = fixed ? [d] : [...new Set(factors.map(f => clip(d * f)))].sort((a, b) => a - b);
  if (spec.kind === 'cauchy') {
    const c = spec.cauchy ?? { A: 1.65, B: 0.005, fitIndex: true };
    if (!c.fitIndex) return { spec, model: cauchyModel({ A: c.A, B: c.B }), lo, hi, userRange, fixed, dStarts, pStarts: [[]], plb: [], pub: [] };
    return { spec, model: cauchyModel(null), lo, hi, userRange, fixed, dStarts, pStarts: [[c.A, c.B]], plb: [c.A - 0.2, 0], pub: [c.A + 0.2, 0.03], A0: c.A };
  }
  if (spec.kind === 'absorbing') return { spec, model: drudeLorentzModel(), lo, hi, userRange, fixed, dStarts, pStarts: DL_STARTS.map(s => [...s]), plb: DL_LB, pub: DL_UB };
  if (spec.kind === 'nk') return { spec, model: tableModel(spec.nk!, spec.name ?? 'n/k'), lo, hi, userRange, fixed, dStarts, pStarts: [[]], plb: [], pub: [] };
  throw new Error('單層的待測膜要用目標模型擬合。');
}

/** A layer of the main page. */
function planNew(spec: LayerSpec, emax: number): StackLayerPlan {
  const m = spec.model!, user = spec.start === 'user';
  let d0: number, lo: number, hi: number, userRange: boolean, fixed: boolean;
  if (user) {
    const t = spec.thickness!;
    fixed = !t.fit || !(t.max > t.min);
    [lo, hi] = fixed ? [t.value, t.value] : [t.min, t.max];
    d0 = t.value; userRange = !t.search;
  } else if (spec.rangeNm) {
    [lo, hi] = spec.rangeNm; userRange = true; fixed = !(hi > lo);
    d0 = fixed ? lo : Math.min(hi, Math.max(lo, spec.expectedNm ?? FREE_DEFAULT_START));
  } else {
    d0 = spec.expectedNm ?? FREE_DEFAULT_START; userRange = false; fixed = false;
    [lo, hi] = spec.expectedNm !== null ? [0.2, Math.max(60, 6 * d0)] : [0.2, 2000];
  }
  const clip = (v: number) => Math.min(hi, Math.max(lo, v));
  const absorbing = ABSORBING.includes(m);
  const factors = absorbing ? [1, 2, 3] : [0.6, 1];
  const dStarts = fixed ? [d0] : user ? [clip(d0)] : uniqueSorted(factors.map(f => clip(d0 * f)));
  const base = { spec, lo, hi, userRange, fixed, dStarts, key: m };
  if (m === 'nk') return { ...base, model: tableModel(spec.nk!, spec.name ?? 'n/k'), pStarts: [[]], plb: [], pub: [], ids: [], ...(!user && !fixed && spec.expectedNm === null ? { scan: true } : {}) };
  if (!user) {
    // start 自動
    if (m === 'cauchy') {
      const A = spec.params?.find(p => p.id === 'A'), B = spec.params?.find(p => p.id === 'B');
      const a = A?.value ?? 1.5, b = B?.value ?? 0.005;
      if (A && !A.fit) return { ...base, model: cauchyModel({ A: a, B: b }), pStarts: [[]], plb: [], pub: [], ids: [] };
      return { ...base, model: cauchyModel(null), pStarts: [[a, b]], plb: [a - 0.2, 0], pub: [a + 0.2, 0.03], A0: a, ids: ['A', 'B'] };
    }
    if (m === 'auto' || isOscModel(m)) {
      const plan: StackLayerPlan = { ...base, model: drudeLorentzModel(), pStarts: DL_STARTS.map(s => [...s]), plb: DL_LB, pub: DL_UB, ids: [] };
      if (isOscModel(m)) plan.oscKind = m;
      return plan;
    }
  }
  // user start, or a registry formula with start 自動 (thickness started from the scan or the factors, parameters from the table)
  const table: ParamSpec[] = spec.params ?? registryTable(m);
  const { model, ids } = modelOfLayer({ ...spec, params: table });
  const byId = new Map(table.map(p => [p.id, p]));
  const ps = ids.map(id => byId.get(id)!);
  const plan: StackLayerPlan = {
    ...base, model, ids, strict: true, userStart: user,
    pStarts: [ps.map(p => p.value)], plb: ps.map(p => (p.fit ? p.min : p.value)), pub: ps.map(p => (p.fit ? p.max : p.value)),
  };
  if (!user && !fixed && spec.expectedNm === null && !spec.rangeNm) plan.scan = true;
  return plan;
}

/** Observations on every s-th wavelength so that about `target` wavelengths remain. */
function subset(P: Problem, target: number): Int32Array {
  const s = Math.max(1, Math.round(P.wl.length / target));
  if (s === 1) return Int32Array.from({ length: P.nObs }, (_, i) => i);
  return P.obsWhere(w => w % s === 0);
}

/** Largest photon energy of the data (eV). */
export const emaxOf = (P: Problem): number => { let m = 0; for (let i = 0; i < P.E.length; i++) m = Math.max(m, P.E[i]); return m; };

/** Thickness scan of a single layer at its start parameters: the best distinct local minima (as the Cauchy scan does). */
function scanThickness(P: Problem, plan: StackLayerPlan, range: [number, number]): number[] {
  const mls: ModelLayer[] = [{ model: plan.model, dIdx: 0, pOff: 1 }];
  const L = new Layered(P, mls, subset(P, STACK_SUBSET_WAVELENGTHS));
  const rows: { S: number; d: number }[] = [];
  for (let d = Math.max(range[0], plan.lo); d <= Math.min(range[1], plan.hi) + 1e-9; d += 3) {
    const r = L.f(Float64Array.from([d, ...plan.pStarts[0]]));
    let S = 0; for (let i = 0; i < r.length; i++) S += r[i] * r[i];
    if (Number.isFinite(S)) rows.push({ S, d });
  }
  rows.sort((a, b) => a.S - b.S);
  const picked: number[] = [];
  for (const c of rows) {
    if (picked.every(q => Math.abs(c.d - q) > Math.max(6, 0.02 * c.d))) picked.push(c.d);
    if (picked.length === 4) break;
  }
  return picked.length ? picked.sort((a, b) => a - b) : plan.dStarts;
}

/** At most this many points in the thickness grid of a stack of known layers (about 0.03 ms each). */
const KNOWN_GRID_MAX = 30000;
const KNOWN_GRID_STEP_NM = 6;
/**
 * Thickness starts for a stack in which n and k of every layer are known: a grid over all free thicknesses, as scanThickness does for one layer.
 * Two starts near 20 nm per layer end in false minima as soon as a layer is some 40 nm thick. The grid is judged on the longer wavelengths,
 * where the minima are wide enough for its step; the best points are fitted there first and then go to the normal fit as extra starts.
 */
function scanKnownStack(P: Problem, plans: StackLayerPlan[], shouldStop?: () => boolean): number[][] {
  const free = plans.map((_, i) => i).filter(i => !plans[i].fixed);
  if (!free.length) return [];
  const mls: ModelLayer[] = plans.map((p, i) => ({ model: p.model, dIdx: i, pOff: i + 1 }));
  const nw = P.wl.length, from = Math.floor(nw / 2), every = Math.max(1, Math.round((nw - from) / 20));
  const L = new Layered(P, mls, P.obsWhere(w => w >= from && (w - from) % every === 0));
  const sumSq = (x: Float64Array) => { const r = L.f(x); let S = 0; for (let i = 0; i < r.length; i++) S += r[i] * r[i]; return S; };
  // the same step for every layer, larger only when the grid would get too big
  let step = KNOWN_GRID_STEP_NM;
  const axis = (i: number) => { const { lo, hi } = plans[i], n = Math.max(1, Math.ceil((hi - lo) / step)); return Array.from({ length: n + 1 }, (_, j) => lo + (hi - lo) * j / n); };
  while (free.reduce((a, i) => a * axis(i).length, 1) > KNOWN_GRID_MAX) step *= 1.1;
  const axes = plans.map((p, i) => (p.fixed ? [p.lo] : axis(i)));
  const sizes = axes.map(a => a.length), total = sizes.reduce((a, b) => a * b, 1), S = new Float64Array(total);
  const at = (k: number): number[] => { const ix: number[] = []; for (let i = sizes.length - 1; i >= 0; i--) { ix[i] = k % sizes[i]; k = Math.floor(k / sizes[i]); } return ix; };
  for (let k = 0; k < total; k++) {
    if (k % 1000 === 0 && shouldStop?.()) return [];
    const v = sumSq(Float64Array.from(at(k), (j, i) => axes[i][j]));
    S[k] = Number.isFinite(v) ? v : Infinity;
  }
  // local minima of the grid (no lower neighbour along any one layer), best first
  const strides = sizes.map((_, i) => sizes.slice(i + 1).reduce((a, b) => a * b, 1));
  const minima: number[] = [];
  for (let k = 0; k < total; k++) {
    const ix = at(k);
    if (S[k] < Infinity && ix.every((j, i) => (j === 0 || S[k - strides[i]] >= S[k]) && (j === sizes[i] - 1 || S[k + strides[i]] >= S[k]))) minima.push(k);
  }
  minima.sort((a, b) => S[a] - S[b]);
  const lb = plans.map(p => p.lo), ub = plans.map(p => p.hi);
  const ends = minima.slice(0, 40).map(k => boundedLsq({ f: L.f, jac: L.jac }, at(k).map((j, i) => axes[i][j]), { lb, ub, xScale: lb.map(() => 10), maxNfev: 60, shouldStop }))
    .filter(q => Number.isFinite(q.S)).sort((a, b) => a.S - b.S);
  const out: number[][] = [];
  for (const q of ends) {
    if (out.every(o => o.some((v, i) => Math.abs(v - q.x[i]) > Math.max(2, 0.02 * v)))) out.push(Array.from(q.x));
    if (out.length === 8) break;
  }
  return out;
}

export function fitStack(P: Problem, layers: LayerSpec[], o: { shouldStop?: () => boolean; onProgress?: (done: number, total: number) => void; scanRangeNm?: [number, number]; plans?: StackLayerPlan[] } = {}): StackFit {
  checkLayers(layers);
  const plans = o.plans ?? planLayers(layers, emaxOf(P));
  const anyNew = plans.some(p => p.key);
  if (plans.length === 1 && plans[0].scan) {
    // known n, k with a thickness range from the user: the whole range is scanned. Two starts near 20 nm end in a false minimum for a film above about 80 nm
    const r = layers[0].rangeNm;
    plans[0].dStarts = r ? uniqueSorted([...plans[0].dStarts, ...scanThickness(P, plans[0], r)]) : scanThickness(P, plans[0], o.scanRangeNm ?? [20, 2000]);
  }
  const mls: ModelLayer[] = [];
  const lb: number[] = [], ub: number[] = [], strict: boolean[] = [];
  let starts: number[][] = [[]];
  for (const p of plans) {
    const off = lb.length;
    mls.push({ model: p.model, dIdx: off, pOff: off + 1 });
    lb.push(p.lo, ...p.plb); ub.push(p.hi, ...p.pub);
    for (let j = 0; j <= p.plb.length; j++) strict.push(!!p.strict);
    const mine = p.dStarts.flatMap(d => p.pStarts.map(ps => [d, ...ps]));
    starts = starts.flatMap(a => mine.map(b => [...a, ...b]));
  }
  // every layer with known n, k and a start 自動: the starts above plus those of a scan over the thicknesses
  if (plans.length > 1 && plans.every(p => p.key === 'nk' && p.spec.start !== 'user')) starts = [...starts, ...scanKnownStack(P, plans, o.shouldStop)];
  const nFree = lb.filter((v, i) => ub[i] > v).length;
  const full = new Layered(P, mls);
  const allUser = plans.every(p => p.userStart);
  const useAll = anyNew && (plans.length === 1 || allUser);
  const layered = useAll ? full : new Layered(P, mls, subset(P, STACK_SUBSET_WAVELENGTHS));
  const ends: StackEnd[] = [];
  starts.forEach((s, i) => {
    const x0 = s.map((v, j) => (strict[j] ? Math.min(ub[j], Math.max(lb[j], v)) : Math.min(Math.max(ub[j] - 1e-9, lb[j] + 2e-9), Math.max(lb[j] + 1e-9, v))));
    const q = boundedLsq({ f: layered.f, jac: layered.jac }, x0, { lb, ub: ub.map((v, j) => (strict[j] ? v : v + 1e-8)), xScale: x0.map(v => Math.max(Math.abs(v), 0.05)), maxNfev: anyNew ? 300 : 150, shouldStop: o.shouldStop });
    for (let j = 0; j < q.x.length; j++) q.x[j] = Math.min(ub[j], q.x[j]);
    ends.push({ mse: layered.mse(q.S, nFree), S: q.S, x: q.x, nFree });
    o.onProgress?.(i + 1, starts.length);
  });
  ends.sort((a, b) => a.mse - b.mse);
  // distinct solutions (some layer thickness differs > 10 %), refined on all data
  const dOf = (x: Float64Array) => mls.map(m => x[m.dIdx]);
  const differs = (a: number[], b: number[]) => a.some((v, i) => Math.abs(v - b[i]) > NONUNIQUE_THICKNESS_REL * Math.max(b[i], 1e-9));
  // distinct solutions (some layer thickness differs > 10 %). As in the prototype they are not refitted on all data
  // (in a flat valley a refit moves along it); their MSE is computed on all data with the same parameters.
  const reps: StackEnd[] = [];
  for (const e of ends) { if (reps.every(r => differs(dOf(e.x), dOf(r.x)))) reps.push(e); if (reps.length >= 6) break; }
  const distinct = reps.map(e => {
    if (full.m === layered.m) return { ...e };
    const S = sumSqOf(full.f(Float64Array.from(e.x)));
    return { mse: full.mse(S, nFree), S, x: e.x, nFree };
  }).sort((a, b) => a.mse - b.mse);
  return { plans, layered, full, ends, distinct, lb, ub, mls, nFree };
}
