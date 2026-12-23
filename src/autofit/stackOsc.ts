/**
 * Oscillator layer in a stack (port of the validated prototype's genosc_layer).
 *
 * The layer is first solved with the automatic model (Drude + 3 Lorentz; stack.ts). Its n, k then become the target of the
 * oscillators: oscillators are added one by one where the ε2 misfit is largest, ε of the model is fitted to that target, and
 * the measured Ψ/Δ are refitted (all thicknesses free inside 0.5 … 2 × the start and inside the user's range; the other
 * layers keep their n, k). One such run is made from each distinct start of the first step (different thicknesses of the
 * layers), because a single start can stop in a worse solution; the lowest MSE wins.
 *
 * Automatic count: same rule as the single film (the base is the count with the lowest MSE; two more are always tried;
 * stop when they improve it by less than 5 %; at most 10).
 */
import { genOscModel, OSC_PARAMS } from './dispersion';
import { GENOSC_LOOKAHEAD, GENOSC_MAX, GENOSC_MIN_GAIN } from './genosc';
import { Layered, ModelLayer } from './layered';
import { genOscBounds, genOscIds } from './layerModels';
import { boundedLsq } from './lsq';
import { emaxOf, StackFit, StackLayerPlan } from './stack';
import type { Problem } from './problem';
import type { OscKindName } from './types';

export const STACK_OSC_MAX_STARTS = 4;
export const STACK_OSC_D_LIM: [number, number] = [0.5, 2];

export interface OscEnd {
  mse: number; S: number; x: Float64Array; nFree: number; count: number; start: number;
  L: Layered; plans: StackLayerPlan[];
}
export interface OscStartRun { start: number; steps: { count: number; mse: number; d: number[] }[]; chosen: number; reachedMax: boolean }

const fin = (v: number) => (Number.isFinite(v) ? v : 0);

export function fitStackOsc(P: Problem, f1: StackFit, target: number, kind: OscKindName, count: number | null, o: { shouldStop?: () => boolean; onStep?: (start: number, nStarts: number, count: number, mse: number) => void }): { ends: OscEnd[]; runs: OscStartRun[]; starts: number } {
  const E = P.E, nw = E.length, emax = emaxOf(P), B = genOscBounds(kind, emax, 'stack'), np = OSC_PARAMS[kind];
  const reps = f1.distinct.slice(0, STACK_OSC_MAX_STARTS);
  const ends: OscEnd[] = [], runs: OscStartRun[] = [];
  const max = count ?? GENOSC_MAX;
  const eR = new Float64Array(nw), eI = new Float64Array(nw), dR = new Float64Array(nw), dI = new Float64Array(nw);
  reps.forEach((rep, si) => {
    const nk = f1.full.nkOf(rep.x, target);
    const tR = new Float64Array(nw), tI = new Float64Array(nw);
    for (let i = 0; i < nw; i++) { const n = nk.n[i], k = nk.k[i]; tR[i] = n * n - k * k; tI[i] = 2 * n * k; }
    const d1 = f1.mls.map(m => rep.x[m.dIdx]);
    let x = [1.5, 60, 11, 0.01].map((v, i) => Math.min(B.ub0[i], Math.max(B.lb0[i], v)));
    const steps: OscEnd[] = [];
    let chosen = -1, reachedMax = false, base = 0;
    for (let k = 1; k <= max; k++) {
      genOscModel(kind, k - 1).eval(E, x, eR, eI);
      let j = 0, best = -Infinity;
      for (let i = 0; i < nw; i++) { const m = tI[i] - eI[i]; if (m > best) { best = m; j = i; } }
      const E0 = E[j], amp = Math.max(best, 0.01);
      if (kind === 'tauc-lorentz') { const C = 0.4, Eg = Math.max(0, E0 - 1); x.push(amp * C * E0 * E0 / ((E0 - Eg) ** 2), E0, C, Eg); } else x.push(amp, E0, 0.6);
      const lb = [...B.lb0], ub = [...B.ub0];
      for (let q = 0; q < k; q++) { lb.push(...B.oscLb); ub.push(...B.oscUb); }
      const model = genOscModel(kind, k);
      // ε of the oscillators fitted to the first step's n, k
      const xe = x.map((v, i) => Math.min(ub[i] - 1e-9, Math.max(lb[i] + 1e-9, v)));
      const epsFit = boundedLsq({
        f: xx => { model.eval(E, xx, eR, eI); const r = new Float64Array(2 * nw); for (let i = 0; i < nw; i++) { r[i] = eR[i] - tR[i]; r[nw + i] = eI[i] - tI[i]; } return r; },
        jac: (xx, _r, free) => Array.from(free, p => { model.deriv(E, xx, p, dR, dI); const c = new Float64Array(2 * nw); for (let i = 0; i < nw; i++) { c[i] = fin(dR[i]); c[nw + i] = fin(dI[i]); } return c; }),
      }, xe, { lb, ub, xScale: xe.map(v => Math.max(Math.abs(v), 0.05)), maxNfev: 200, shouldStop: o.shouldStop });
      x = Array.from(epsFit.x);
      // measured Ψ/Δ: all layers' thicknesses; the oscillator layer's parameters; user-set layers keep their own switches
      const mls: ModelLayer[] = [], zl: number[] = [], zu: number[] = [], z0: number[] = [], plans: StackLayerPlan[] = [];
      f1.plans.forEach((p, i) => {
        const off = zl.length, m1 = f1.mls[i];
        mls.push({ model: i === target ? model : p.model, dIdx: off, pOff: off + 1 });
        const d = d1[i];
        let dlo = p.lo, dhi = p.hi;
        if (!p.fixed) { dlo = Math.max(p.lo, STACK_OSC_D_LIM[0] * d); dhi = Math.min(p.hi, STACK_OSC_D_LIM[1] * d); if (dlo > dhi) dlo = dhi = Math.min(p.hi, Math.max(p.lo, d)); }
        if (i === target) {
          zl.push(dlo, ...lb); zu.push(dhi, ...ub); z0.push(Math.min(dhi, Math.max(dlo, d)), ...x);
          plans.push({ ...p, model, lo: dlo, hi: dhi, plb: lb, pub: ub, pStarts: [x], ids: genOscIds(kind, k), key: kind, strict: true, oscKind: undefined, userStart: false, fixed: p.fixed });
        } else {
          const cur = Array.from(rep.x.subarray(m1.pOff, m1.pOff + p.model.nParams));
          const flexible = !!p.userStart;
          const plb = flexible ? p.plb : cur, pub = flexible ? p.pub : cur;
          zl.push(dlo, ...plb); zu.push(dhi, ...pub); z0.push(Math.min(dhi, Math.max(dlo, d)), ...cur);
          plans.push({ ...p, lo: dlo, hi: dhi, plb: [...plb], pub: [...pub], pStarts: [cur], strict: true });
        }
      });
      const L = new Layered(P, mls);
      const q = boundedLsq({ f: L.f, jac: L.jac }, z0, { lb: zl, ub: zu, xScale: z0.map(v => Math.max(Math.abs(v), 0.05)), maxNfev: 80, shouldStop: o.shouldStop });
      const nFree = zl.filter((v, i) => zu[i] > v).length;
      const mse = L.mse(q.S, nFree);
      steps.push({ mse, S: q.S, x: q.x, nFree, count: k, start: si, L, plans });
      o.onStep?.(si, reps.length, k, mse);
      x = Array.from(q.x.subarray(mls[target].pOff, mls[target].pOff + model.nParams));
      if (count === null) {
        const i = k - 1;
        if (i > base && mse <= (1 - GENOSC_MIN_GAIN) * steps[base].mse) base = i;
        else if (i === base + GENOSC_LOOKAHEAD) { chosen = base; break; }
      }
    }
    if (chosen < 0) {
      if (count === null) { chosen = steps.reduce((b, s, i) => (s.mse < steps[b].mse ? i : b), 0); reachedMax = steps.length === GENOSC_MAX; }
      else chosen = steps.length - 1;
    }
    ends.push(steps[chosen]);
    runs.push({ start: si, steps: steps.map(s => ({ count: s.count, mse: s.mse, d: s.plans.map((_, i) => s.x[s.L.layers[i].dIdx]) })), chosen, reachedMax });
  });
  void np;
  return { ends, runs, starts: reps.length };
}
