/**
 * Gen-Osc for a film that absorbs over the whole measured range (after the thickness scan, or at a fixed thickness when the
 * Cauchy step finds no transparent region). Used only in those cases; every other Gen-Osc fit is genosc.ts, unchanged.
 *
 * Start: the KK B-spline of the scan (its ε) at its best thickness. Oscillators are added one at a time. Each addition is fitted
 * to the B-spline ε only (thickness fixed), from several centres and widths, and the best of them is kept; after each addition the
 * measured Ψ/Δ are fitted (thickness within 0.7–1.3 × the start and the user's range) to get the MSE of that count.
 *
 * Limits are wider than in genosc.ts (this film needs them): ε∞ 0.5–10, UV pole amplitude ≤ 1000 at ≥ Emax + 0.3 eV (up to 20 eV),
 * IR pole ≤ 20, oscillator amplitude ≤ 200 (Tauc-Lorentz 1000), centre 0 … Emax + 3 eV, width ≤ 15 eV.
 *
 * Automatic count (at most 10): as genosc.ts — the count with the lowest MSE so far is the base; two more are always tried; if the
 * best of those two improves on the base by less than 5 % the base count is used — except that it never stops while the MSE is still
 * above twice the MSE of the KK B-spline it started from. Reaching 10 without stopping: the count with the lowest MSE.
 */
import { genOscModel, OscKind } from './dispersion';
import { GENOSC_LOOKAHEAD, GENOSC_MAX, GENOSC_MIN_GAIN, GenOscRun, GenOscStep } from './genosc';
import { Layered } from './layered';
import { genOscBounds } from './layerModels';
import { boundedLsq } from './lsq';
import type { Problem } from './problem';

/** Stop only when the MSE of the base count is within this factor of the KK B-spline's MSE. */
export const ABSORB_STOP_FACTOR = 2;
const fin = (v: number) => (Number.isFinite(v) ? v : 0);


export function fitGenOscAbsorbing(P: Problem, start: { n: ArrayLike<number>; k: ArrayLike<number>; d: number; mse: number }, o: {
  kind: OscKind; count: number | null; dBounds: [number, number] | null; fixedD: number | null;
  shouldStop?: () => boolean; onStep?: (count: number, mse: number) => void;
}): GenOscRun {
  const E = P.E, nw = E.length, tl = o.kind === 'tauc-lorentz';
  let Em = 0; for (let i = 0; i < nw; i++) Em = Math.max(Em, E[i]);
  const tR = new Float64Array(nw), tI = new Float64Array(nw);
  for (let i = 0; i < nw; i++) { const n = start.n[i], k = start.k[i]; tR[i] = n * n - k * k; tI[i] = 2 * n * k; }
  const { lb0, ub0, oscLb, oscUb } = genOscBounds(o.kind, Em, 'absorbing');
  const d0 = o.fixedD ?? start.d;
  let dLo = 0.7 * d0, dHi = 1.3 * d0;
  if (o.fixedD !== null) { dLo = dHi = o.fixedD; }
  else if (o.dBounds) { dLo = Math.max(dLo, o.dBounds[0]); dHi = Math.min(dHi, o.dBounds[1]); if (dLo > dHi) dLo = dHi = Math.min(o.dBounds[1], Math.max(o.dBounds[0], d0)); }

  let x = [1.5, 60, 11, 0.01];
  const steps: GenOscStep[] = [];
  const max = o.count ?? GENOSC_MAX;
  const eR = new Float64Array(nw), eI = new Float64Array(nw), dR = new Float64Array(nw), dI = new Float64Array(nw);
  let chosen = -1, reachedMax = false, base = 0;
  for (let k = 1; k <= max; k++) {
    // where the ε2 of the KK B-spline is missing most
    genOscModel(o.kind, k - 1).eval(E, x, eR, eI);
    let jp = 0, resMax = -Infinity;
    for (let i = 0; i < nw; i++) { const r = tI[i] - eI[i]; if (r > resMax) { resMax = r; jp = i; } }
    const lb = [...lb0], ub = [...ub0];
    for (let q = 0; q < k; q++) { lb.push(...oscLb); ub.push(...oscUb); }
    const model = genOscModel(o.kind, k);
    let bst: { x: Float64Array; S: number } | null = null;
    for (const [E0, W] of [[E[jp], 0.4], [E[jp], 1.5], [E[jp], 4], [0.3, 1.5], [(Em + 0.7) / 2, 3]]) {
      const amp = Math.max(resMax, 0.3), Eg = Math.max(0, E0 - 1);
      const add = tl ? [amp * W * E0 * E0 / Math.max(0.05, (E0 - Eg) ** 2), Math.max(E0, 0.1), W, Eg] : [amp, E0, W];
      const xe = [...x, ...add].map((v, i) => Math.min(ub[i] - 1e-9, Math.max(lb[i] + 1e-9, v)));
      const f = boundedLsq({
        f: xx => { model.eval(E, xx, eR, eI); const r = new Float64Array(2 * nw); for (let i = 0; i < nw; i++) { r[i] = fin(eR[i] - tR[i]); r[nw + i] = fin(eI[i] - tI[i]); } return r; },
        jac: (xx, _r, free) => Array.from(free, p => { model.deriv(E, xx, p, dR, dI); const c = new Float64Array(2 * nw); for (let i = 0; i < nw; i++) { c[i] = fin(dR[i]); c[nw + i] = fin(dI[i]); } return c; }),
      }, xe, { lb, ub, xScale: xe.map(v => Math.max(Math.abs(v), 0.05)), maxNfev: 120, shouldStop: o.shouldStop });
      if (!bst || f.S < bst.S) bst = f;
    }
    x = Array.from(bst!.x);
    // measured Ψ/Δ
    const layered = new Layered(P, [{ model, dIdx: 0, pOff: 1 }]);
    const x0 = [Math.min(dHi, Math.max(dLo, d0)), ...x];
    const lbq = [dLo, ...lb], ubq = [dHi, ...ub];
    const q = boundedLsq({ f: layered.f, jac: layered.jac }, x0, { lb: lbq, ub: ubq, xScale: x0.map(v => Math.max(Math.abs(v), 0.05)), maxNfev: 80, shouldStop: o.shouldStop });
    const nFree = lbq.filter((v, i) => ubq[i] > v).length;
    const mse = layered.mse(q.S, nFree);
    steps.push({ count: k, d: q.x[0], mse, S: q.S, x: q.x, nFree, layered, xe: Float64Array.from(bst!.x) });
    o.onStep?.(k, mse);
    if (o.count === null) {
      const i = k - 1;
      if (i > base && mse <= (1 - GENOSC_MIN_GAIN) * steps[base].mse) base = i;
      else if (i >= base + GENOSC_LOOKAHEAD && steps[base].mse <= ABSORB_STOP_FACTOR * start.mse) { chosen = base; break; }
    }
  }
  if (chosen < 0) {
    if (o.count === null) {
      chosen = steps.reduce((b, s, i) => (s.mse < steps[b].mse ? i : b), 0);
      reachedMax = steps.length === GENOSC_MAX;
    } else chosen = steps.length - 1;
  }
  return { steps, chosen, reachedMax };
}
