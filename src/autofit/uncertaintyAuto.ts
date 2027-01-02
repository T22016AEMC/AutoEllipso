/**
 * ± (uncertainty.ts) of the auto page's results: the final solution is rebuilt as a Layered problem with every parameter the fit was
 * allowed to move, and the Jacobian is taken there. Nothing here is used by the fits themselves.
 *
 *  - multi-layer / main-page stacks: the plans and the parameter vector of the best solution (all layers, all free parameters,
 *    not only the last step's), see stack.ts;
 *  - a single Gen-Osc film: the oscillator table of the result (ε∞, poles, oscillators) and the thickness;
 *  - a single Cauchy film: thickness, A, B, C on the transparent band only (the band the Cauchy step fitted);
 *  - B-spline results: the thickness with every node of n and k in the Jacobian (uncertaintySpline.ts); no ± for the thickness scan of an absorbing film.
 */
import { cauchyAbcModel, DL_LB, DL_UB, genOscModel } from './dispersion';
import { Layered, type ModelLayer } from './layered';
import { isOscModel, registryTable } from './layerModels';
import { Problem } from './problem';
import { CAUCHY_A_BOUNDS } from './cauchy';
import type { StackLayerPlan } from './stack';
import { BSPLINE_NOTE, computeUncertainty, unavailable, type UncParam, type Uncertainty } from './uncertainty';
import { splineUncertainty, WithShift } from './uncertaintySpline';
import { ROUGH_AUTO_RANGE_NM } from './roughness';
import { DEFAULT_OPTIONS, type AutofitResult, type LayerFit, type PsiDeltaPoint } from './types';

const DL_NAMES = ['ε∞', 'Drude ωp²', 'Drude γ', ...[1, 2, 3].flatMap(i => [`Lorentz ${i} 振幅`, `Lorentz ${i} 中心能量`, `Lorentz ${i} 寬度`])];
const GEN_NAMES: Record<string, string> = { eps_inf: 'ε∞', uv_amp: 'UV 極點振幅', uv_e: 'UV 極點能量', ir_amp: 'IR 極點振幅' };
const OSC_FIELD: Record<string, string> = { A: '振幅', E: '中心能量', W: '寬度', C: '寬度 C', Eg: 'Eg' };
/** Name of a Gen-Osc parameter id (ε∞, A1, E1, W1, C1, Eg1 …). */
export function genOscLabel(id: string): string {
  if (GEN_NAMES[id]) return GEN_NAMES[id];
  const m = /^(A|E|W|C|Eg)(\d+)$/.exec(id);
  return m ? `振子 ${m[2]} ${OSC_FIELD[m[1]]}` : id;
}
const layerPrefix = (i: number, many: boolean) => (many ? `第 ${i + 1} 層` : '');

/** ± of the best solution of a stack fit. `plans`, `L` and `x` are those of that solution. */
export function stackUncertainty(P: Problem, plans: readonly StackLayerPlan[], L: Layered, x: ArrayLike<number>, o: { mse: number; thicknessReference: boolean; shift?: number }): Uncertainty | null {
  try {
    const full = new Layered(P, L.layers, undefined, L.mix), many = plans.length > 1, rough = L.mix?.surface !== undefined;
    const params: UncParam[] = [], lb: number[] = [], ub: number[] = [];
    plans.forEach((p, i) => {
      const pre = layerPrefix(i, many), sp = pre ? `${pre} ` : '';
      params.push({ label: `${pre}膜厚`, layer: i, role: 'thickness' });
      lb.push(p.lo, ...p.plb); ub.push(p.hi, ...p.pub);
      const n = p.model.nParams, tab = p.key && !isOscModel(p.key) && p.key !== 'auto' && p.key !== 'nk' ? (p.spec.params ?? registryTable(p.key)) : [];
      for (let j = 0; j < n; j++) {
        let id: string, label: string;
        if (p.key && p.ids?.length) {
          id = p.ids[j];
          label = isOscModel(p.key) ? genOscLabel(id) : tab.find(q => q.id === id)?.name ?? id;
        } else if (n === 12) { id = `dl${j}`; label = DL_NAMES[j]; }
        else { id = ['A', 'B'][j] ?? `p${j}`; label = id; }
        params.push({ label: `${sp}${label}`, layer: i, role: 'param', id });
      }
    });
    if (rough) { params.push({ label: '表面粗糙層', layer: 0, role: 'thickness', mix: 'rough' }); lb.push(ROUGH_AUTO_RANGE_NM[0]); ub.push(ROUGH_AUTO_RANGE_NM[1]); }
    if (params.length !== full.layers.reduce((s, l) => s + 1 + l.model.nParams, 0) + (rough ? 1 : 0)) return null;
    if (o.shift) {   // the angle offset was fitted with the thicknesses: it belongs in the same covariance
      params.push({ label: '入射角偏移', layer: 0, role: 'param', id: 'aoi' });
      return computeUncertainty({ L: new WithShift(full, P), x: [...Array.from(x), o.shift], lb: [...lb, o.shift - 5], ub: [...ub, o.shift + 5], params, thicknessReference: o.thicknessReference, mse: o.mse });
    }
    return computeUncertainty({ L: full, x, lb, ub, params, thicknessReference: o.thicknessReference, mse: o.mse });
  } catch { return null; }
}

function problemOf(points: readonly PsiDeltaPoint[], res: AutofitResult): Problem {
  const opt = { ...DEFAULT_OPTIONS, ...res.options };
  const P = new Problem(points, opt);
  P.setShift(res.aoiShiftDeg);
  return P;
}

/** One film fitted with a Gen-Osc table (the result's layerFits[0]). */
function genOscUncertainty(P: Problem, f: LayerFit, reference: boolean, mse: number): Uncertainty | null {
  if (!isOscModel(f.model) || !f.oscCount) return null;
  const model = genOscModel(f.model, f.oscCount);
  if (f.params.length !== model.nParams) return null;
  const fixedD = f.thicknessFixed || !(f.thicknessRange[1] > f.thicknessRange[0]);
  const lb = [fixedD ? f.thicknessNm : f.thicknessRange[0], ...f.params.map(p => (p.fit ? p.min : p.value))];
  const ub = [fixedD ? f.thicknessNm : f.thicknessRange[1], ...f.params.map(p => (p.fit ? p.max : p.value))];
  const params: UncParam[] = [{ label: '膜厚', layer: 0, role: 'thickness' }, ...f.params.map(p => ({ label: genOscLabel(p.id), layer: 0, role: 'param' as const, id: p.id }))];
  const L = new Layered(P, [{ model, dIdx: 0, pOff: 1 }]);
  return computeUncertainty({ L, x: [f.thicknessNm, ...f.params.map(p => p.value)], lb, ub, params, thicknessReference: reference, mse });
}

/** One Cauchy film (A, B, C, thickness) on the transparent band only. */
function cauchyUncertainty(P: Problem, res: AutofitResult): Uncertainty | null {
  const c = res.cauchy;
  if (!c) return null;
  const tr = c.transparentMinNm, obs = P.obsWhere(w => P.wl[w] >= tr);
  if (obs.length < 12) return null;
  const opt = { ...DEFAULT_OPTIONS, ...res.options }, fixed = res.thicknessFixed;
  const dB = opt.thicknessBoundsNm, dLo = dB ? dB[0] : 5, dHi = dB ? dB[1] : Math.max(3000, opt.thicknessMaxNm * 1.5);
  const ml: ModelLayer[] = [{ model: cauchyAbcModel(), dIdx: 0, pOff: 1 }];
  const L = new Layered(P, ml, obs);
  const lb = [fixed ? c.thicknessNm : dLo, CAUCHY_A_BOUNDS[0], -0.05, -0.02], ub = [fixed ? c.thicknessNm : dHi, CAUCHY_A_BOUNDS[1], 0.2, 0.05];
  const params: UncParam[] = [{ label: '膜厚', layer: 0, role: 'thickness' }, { label: 'A', layer: 0, role: 'param', id: 'A' }, { label: 'B', layer: 0, role: 'param', id: 'B' }, { label: 'C', layer: 0, role: 'param', id: 'C' }];
  return computeUncertainty({
    L, x: [c.thicknessNm, c.A, c.B, c.C], lb, ub, params, mse: res.mse, thicknessReference: res.thicknessUndetermined,
    scope: `只用透明波段（≥ ${tr.toFixed(0)} nm）計算，與這個擬合所用的波段相同；其他波長不在內。`,
  });
}

/** Marks every thickness of a result as 僅供參考: no ±. */
export function withThicknessReference(u: Uncertainty): Uncertainty {
  if (u.unavailable) return u;
  return {
    ...u, entries: u.entries.map(e => (e.role === 'thickness' && e.status !== 'fixed' ? { label: e.label, layer: e.layer, role: e.role, value: e.value, status: 'reference' as const } : e)),
    total: u.total && u.total.status !== 'fixed' ? { value: u.total.value, status: 'reference' } : u.total,
  };
}

/**
 * Adds `uncertainty` to a result of the main page's auto-fit when it does not have one yet (stack results get theirs inside runStack).
 * Never throws and never changes anything else of the result.
 */
export function attachUncertainty(res: AutofitResult, points: readonly PsiDeltaPoint[]): void {
  try {
    // 僅供參考 as the result page marks it: no usable thickness from the spectrum, or an absorbing film scanned with no range from the user
    const reference = res.thicknessUndetermined || (!!res.scan && res.scan.rangeSource === 'default');
    if (res.uncertainty) { if (reference) res.uncertainty = withThicknessReference(res.uncertainty); return; }
    if (res.model === 'stack') return;
    if (res.model === 'cauchy') { const u = cauchyUncertainty(problemOf(points, res), res); if (u) res.uncertainty = u; return; }
    if (res.model === 'genosc') {
      const f = res.layerFits?.[0];
      if (!f) return;
      const u = genOscUncertainty(problemOf(points, res), f, reference, res.mse);
      if (u) res.uncertainty = u;
      return;
    }
    // the plain B-spline: thickness and every node coefficient of n and k in one Jacobian (uncertaintySpline.ts); only the thickness is listed.
    // The KK B-spline has its ± from its own run (target.ts runKk); the thickness scan of an absorbing film has none.
    if (res.spline) { const u = splineUncertainty(problemOf(points, res), res, reference); if (u) { res.uncertainty = u; return; } }
    res.uncertainty = unavailable(BSPLINE_NOTE);
  } catch { /* the fit result stays as it is */ }
}
