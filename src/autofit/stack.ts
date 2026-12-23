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
 */
import { cauchyModel, drudeLorentzModel, DL_LB, DL_STARTS, DL_UB, EpsModel, tableModel } from './dispersion';
import { Layered, ModelLayer } from './layered';
import { boundedLsq, sumSq as sumSqOf } from './lsq';
import type { Problem } from './problem';
import type { LayerSpec } from './types';

export const STACK_MAX_LAYERS = 3;
export const STACK_SUBSET_WAVELENGTHS = 200;
export const NONUNIQUE_MSE_RATIO = 1.3;
export const NONUNIQUE_THICKNESS_REL = 0.1;
const FREE_DEFAULT_START = 20;

export interface StackLayerPlan {
  spec: LayerSpec; model: EpsModel; lo: number; hi: number; userRange: boolean; fixed: boolean;
  dStarts: number[]; pStarts: number[][]; plb: number[]; pub: number[]; A0?: number;
}
export interface StackEnd { mse: number; S: number; x: Float64Array; nFree: number }
export interface StackFit { plans: StackLayerPlan[]; layered: Layered; full: Layered; ends: StackEnd[]; distinct: StackEnd[]; lb: number[]; ub: number[] }

export function checkLayers(layers: LayerSpec[]): void {
  if (!layers.length) throw new Error('沒有設定任何層。');
  if (layers.length > STACK_MAX_LAYERS) throw new Error(`最多 ${STACK_MAX_LAYERS} 層。`);
  if (layers.length > 1 && layers.some(l => l.kind === 'film')) throw new Error('兩層以上時，每一層都要選類型（透明、有吸收或已知 n/k）。');
  if (layers.filter(l => l.kind === 'absorbing').length > 1) throw new Error('最多只能有一層「有吸收」：兩層都有吸收時，各層的 n、k 與膜厚可以互相抵換，一組 Ψ/Δ 光譜分不開，結果不會唯一。請把其中一層改成已知 n/k，或固定其膜厚後分開量測。');
  for (const l of layers) {
    if (l.expectedNm !== null && !(l.expectedNm > 0)) throw new Error('預計膜厚要大於 0。');
    if (l.tolPct !== null && !(l.tolPct >= 0)) throw new Error('容許 ±% 不能是負數。');
    if (l.kind === 'nk' && !l.nk) throw new Error('「已知 n/k」層要先匯入 n/k 檔。');
  }
}

export function planLayers(layers: LayerSpec[]): StackLayerPlan[] {
  return layers.map(spec => {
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
  });
}

/** Observations on every s-th wavelength so that about `target` wavelengths remain. */
function subset(P: Problem, target: number): Int32Array {
  const s = Math.max(1, Math.round(P.wl.length / target));
  if (s === 1) return Int32Array.from({ length: P.nObs }, (_, i) => i);
  return P.obsWhere(w => w % s === 0);
}

export function fitStack(P: Problem, layers: LayerSpec[], o: { shouldStop?: () => boolean; onProgress?: (done: number, total: number) => void } = {}): StackFit {
  checkLayers(layers);
  const plans = planLayers(layers);
  const mls: ModelLayer[] = [];
  const lb: number[] = [], ub: number[] = [];
  let starts: number[][] = [[]];
  for (const p of plans) {
    const off = lb.length;
    mls.push({ model: p.model, dIdx: off, pOff: off + 1 });
    lb.push(p.lo, ...p.plb); ub.push(p.hi, ...p.pub);
    const mine = p.dStarts.flatMap(d => p.pStarts.map(ps => [d, ...ps]));
    starts = starts.flatMap(a => mine.map(b => [...a, ...b]));
  }
  const nFree = lb.filter((v, i) => ub[i] > v).length;
  const layered = new Layered(P, mls, subset(P, STACK_SUBSET_WAVELENGTHS));
  const full = new Layered(P, mls);
  const ends: StackEnd[] = [];
  starts.forEach((s, i) => {
    const x0 = s.map((v, j) => Math.min(Math.max(ub[j] - 1e-9, lb[j] + 2e-9), Math.max(lb[j] + 1e-9, v)));
    const q = boundedLsq({ f: layered.f, jac: layered.jac }, x0, { lb, ub: ub.map(v => v + 1e-8), xScale: x0.map(v => Math.max(Math.abs(v), 0.05)), maxNfev: 150, shouldStop: o.shouldStop });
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
  return { plans, layered, full, ends, distinct, lb, ub };
}
