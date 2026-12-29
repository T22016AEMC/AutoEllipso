/**
 * Gen-Osc target model (port of the validated prototype): start from the B-spline n, k of the same data, add oscillators
 * one by one where the ε2 misfit is largest, fit ε to the B-spline ε after each addition, then refit the measured Ψ/Δ
 * (thickness within 0.7–1.3 × the B-spline thickness, and within the expected range if one is given).
 * Automatic count (at most 10): the count with the lowest MSE so far is the base. Two more oscillators are always tried after
 * it; if the lower MSE of those two still improves on the base by less than 5 %, stop and use the base count. An addition
 * that improves on the base by 5 % or more becomes the new base. Reaching 10 without stopping: the count with the lowest MSE.
 * A given count: exactly that many oscillators (unchanged).
 */
import { EpsModel, genOscModel, OSC_PARAMS, OscKind } from './dispersion';
import { Layered } from './layered';
import { boundedLsq } from './lsq';
import type { Problem } from './problem';
import { effectiveTaucGap } from '../models/taucLorentz';

export const GENOSC_MAX = 10;
export const GENOSC_MIN_GAIN = 0.05;
/** Automatic count: oscillators tried after the base before stopping. */
export const GENOSC_LOOKAHEAD = 2;

/** xe: the ε fit of this count (before its Ψ/Δ refit); the manual page's table starts from it. */
export interface GenOscStep { count: number; d: number; mse: number; S: number; x: Float64Array; nFree: number; layered: Layered; xe: Float64Array }
/** chosen: index into steps of the result. reachedMax: automatic count reached 10 without stopping. */
export interface GenOscRun { steps: GenOscStep[]; chosen: number; reachedMax: boolean }

export function fitGenOsc(P: Problem, start: { n: ArrayLike<number>; k: ArrayLike<number>; d: number }, o: {
  kind: OscKind; count: number | null; dBounds: [number, number] | null; fixedD: number | null;
  shouldStop?: () => boolean; onStep?: (count: number, mse: number) => void;
  /** Where the next count starts: 'data' (default) = the Ψ/Δ refit of the previous count; 'eps' = its fit to the B-spline ε. */
  chain?: 'data' | 'eps';
}): GenOscRun {
  const E = P.E, nw = E.length;
  let Emax = 0; for (let i = 0; i < nw; i++) Emax = Math.max(Emax, E[i]);
  const tR = new Float64Array(nw), tI = new Float64Array(nw);
  for (let i = 0; i < nw; i++) { const n = start.n[i], k = start.k[i]; tR[i] = n * n - k * k; tI[i] = 2 * n * k; }
  const lb0 = [0.5, 0, Emax + 0.3, 0], ub0 = [5, 1000, Math.max(20, Emax + 5), 5];
  const oscLb = o.kind === 'tauc-lorentz' ? [0, 0.3, 0.05, 0] : [0, 0.3, 0.05];
  const oscUb = o.kind === 'tauc-lorentz' ? [1000, Emax + 2, 5, Emax + 2] : [30, Emax + 2, 5];
  // thickness bounds of the Ψ/Δ refit
  const d0 = o.fixedD ?? start.d;
  let dLo = 0.7 * d0, dHi = 1.3 * d0;
  if (o.fixedD !== null) { dLo = dHi = o.fixedD; }
  else if (o.dBounds) { dLo = Math.max(dLo, o.dBounds[0]); dHi = Math.min(dHi, o.dBounds[1]); if (dLo > dHi) dLo = dHi = Math.min(o.dBounds[1], Math.max(o.dBounds[0], d0)); }

  let x = [1.5, 60, 11, 0.01].map((v, i) => Math.min(ub0[i], Math.max(lb0[i], v)));
  const steps: GenOscStep[] = [];
  const max = o.count ?? GENOSC_MAX;
  const eR = new Float64Array(nw), eI = new Float64Array(nw), dR = new Float64Array(nw), dI = new Float64Array(nw);
  let chosen = -1, reachedMax = false, base = 0;
  for (let k = 1; k <= max; k++) {
    // new oscillator where the ε2 misfit is largest
    genOscModel(o.kind, k - 1).eval(E, x, eR, eI);
    let j = 0, best = -Infinity;
    for (let i = 0; i < nw; i++) { const m = tI[i] - eI[i]; if (m > best) { best = m; j = i; } }
    const E0 = E[j], amp = Math.max(best, 0.01);
    if (o.kind === 'tauc-lorentz') {
      const C = 0.4, Eg = Math.max(0, E0 - 1);
      x.push(amp * C * E0 * E0 / ((E0 - Eg) ** 2), E0, C, Eg);
    } else x.push(amp, E0, 0.4);
    const lb = [...lb0], ub = [...ub0];
    for (let q = 0; q < k; q++) { lb.push(...oscLb); ub.push(...oscUb); }
    const model = genOscModel(o.kind, k);
    // 1. ε of the model fitted to the B-spline ε (imaginary part weighted 2×, as in the prototype)
    const xe = x.map((v, i) => Math.min(ub[i] - 1e-9, Math.max(lb[i] + 1e-9, v)));
    const epsFit = boundedLsq({
      f: xx => { model.eval(E, xx, eR, eI); const r = new Float64Array(2 * nw); for (let i = 0; i < nw; i++) { r[i] = eR[i] - tR[i]; r[nw + i] = 2 * (eI[i] - tI[i]); } return r; },
      jac: (xx, _r, free) => Array.from(free, p => { model.deriv(E, xx, p, dR, dI); const c = new Float64Array(2 * nw); for (let i = 0; i < nw; i++) { c[i] = fin(dR[i]); c[nw + i] = fin(2 * dI[i]); } return c; }),
    }, xe, { lb, ub, xScale: xe.map(v => Math.max(Math.abs(v), 0.05)), maxNfev: 200, shouldStop: o.shouldStop });
    x = Array.from(epsFit.x);
    const xeFit = Float64Array.from(x);
    // 2. measured Ψ/Δ, thickness free within its bounds
    const layered = new Layered(P, [{ model, dIdx: 0, pOff: 1 }]);
    const x0 = [Math.min(dHi, Math.max(dLo, d0)), ...x];
    const lbq = [dLo, ...lb], ubq = [dHi, ...ub];
    const q = boundedLsq({ f: layered.f, jac: layered.jac }, x0, { lb: lbq, ub: ubq, xScale: x0.map(v => Math.max(Math.abs(v), 0.05)), maxNfev: 60, shouldStop: o.shouldStop });
    const nFree = lbq.filter((v, i) => ubq[i] > v).length;
    const mse = layered.mse(q.S, nFree);
    steps.push({ count: k, d: q.x[0], mse, S: q.S, x: q.x, nFree, layered, xe: xeFit });
    o.onStep?.(k, mse);
    x = Array.from(o.chain === 'eps' ? xeFit : q.x.subarray(1));
    if (o.count === null) {
      const i = k - 1;
      if (i > base && mse <= (1 - GENOSC_MIN_GAIN) * steps[base].mse) base = i;
      else if (i === base + GENOSC_LOOKAHEAD) { chosen = base; break; }
    }
  }
  if (chosen < 0) {
    if (o.count === null) {
      // 10 oscillators without stopping: the count with the lowest MSE
      chosen = steps.reduce((b, s, i) => (s.mse < steps[b].mse ? i : b), 0);
      reachedMax = steps.length === GENOSC_MAX;
    } else chosen = steps.length - 1;
  }
  return { steps, chosen, reachedMax };
}

export function oscillatorTable(kind: OscKind, x: ArrayLike<number>, count: number): { amp: number; energyEv: number; widthEv: number; egEv?: number }[] {
  const np = OSC_PARAMS[kind], out = [];
  for (let i = 0; i < count; i++) {
    const o = 1 + 4 + np * i; // x[0] is the thickness
    out.push(kind === 'tauc-lorentz' ? { amp: x[o], energyEv: x[o + 1], widthEv: x[o + 2], egEv: effectiveTaucGap(x[o + 1], x[o + 2], x[o + 3]) } : { amp: x[o], energyEv: x[o + 1], widthEv: x[o + 2] });
  }
  return out;
}

export function modelOf(kind: OscKind, count: number): EpsModel { return genOscModel(kind, count); }
const fin = (v: number) => (Number.isFinite(v) ? v : 0);
