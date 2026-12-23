/**
 * Tauc-Lorentz for the Gen-Osc target model: computeTaucLorentzEps1/2 (src/models/taucLorentz.ts, the shared formulas)
 * for one parameter set at many energies. The parameter-only parts (domain projection, α, the log/atan brackets, log D)
 * are computed once; every remaining operation is the same, in the same order, so each value is bit-identical to the
 * shared functions. Where either of them throws, this returns NaN for both. Checked bit for bit against the shared
 * functions in scripts/target-checks.ts (check T); the shared file is unchanged.
 */
import { safeTaucLorentzDomain } from '../models/taucLorentz';

export function prepareTaucLorentz(A: number, E0: number, C: number, Eg: number): (E: number, out: Float64Array) => void {
  const bad = (_E: number, out: Float64Array) => { out[0] = NaN; out[1] = NaN; };
  if (!Number.isFinite(A) || A < 0 || ![E0, C, Eg].every(Number.isFinite) || E0 <= 0) return bad;
  ({ E0, C, Eg } = safeTaucLorentzDomain(E0, C, Eg));
  const k = A * E0 * C, E0sq = E0 * E0;
  const g2 = E0 * E0 - C * C / 2, alpha = Math.sqrt(4 * E0 * E0 - C * C);
  const q = alpha * alpha * C * C / 4, c1 = Eg * Eg - E0 * E0, c2 = Eg * Eg * C * C, c3 = E0 * E0 * (E0 * E0 + 3 * Eg * Eg), s = E0 * E0 + Eg * Eg;
  const logRatio = Math.log1p(2 * alpha * Eg / (E0 * E0 + Eg * Eg - alpha * Eg));
  const AC = A * C, d1 = 2 * alpha * E0, negA = -A, k3 = 2 * A * E0;
  const br2 = Math.PI - Math.atan((2 * Eg + alpha) / C) + Math.atan((-2 * Eg + alpha) / C);
  const br3 = Math.PI + 2 * Math.atan(2 * (g2 - Eg * Eg) / (alpha * C));
  const D = Math.hypot(E0 * E0 - Eg * Eg, Eg * C), seriesLog = Math.log(Eg * Eg / D), twoEgLogD = 2 * Eg * Math.log(D);
  return (E, out) => {
    if (!Number.isFinite(E) || E < 0) { out[0] = NaN; out[1] = NaN; return; }
    // ε2
    let eps2: number;
    if (E <= Eg) eps2 = 0;
    else {
      eps2 = k * Math.pow(E - Eg, 2) / (Math.pow(E * E - E0sq, 2) + C * C * E * E) / E;
      if (!Number.isFinite(eps2)) { out[0] = NaN; out[1] = NaN; return; }
    }
    // ε1
    let eps1: number;
    if (A === 0) eps1 = 0;
    else {
      const energy = Math.abs(E - Eg) < 1e-9 ? Eg + 1e-9 : E, e2 = energy * energy;
      const z4 = (e2 - g2) ** 2 + q;
      const aln = c1 * e2 + c2 - c3;
      const at = (e2 - E0sq) * s + c2;
      const t1 = AC / (Math.PI * z4) * aln / d1 * logRatio;
      const t2 = negA / (Math.PI * z4) * at / E0 * br2;
      const t3 = k3 / (Math.PI * z4 * alpha) * Eg * (e2 - g2) * br3;
      let logs: number;
      if (Eg === 0) logs = 0;
      else if (energy < Eg * 1e-4) {
        const x = energy / Eg, x2 = x * x;
        logs = 2 * Eg * (1 + seriesLog + x2 / 3 + x2 * x2 / 30);
      } else {
        const delta = Math.abs(energy - Eg), sum = energy + Eg;
        logs = -((energy - Eg) ** 2) / energy * Math.log(delta) + sum * sum / energy * Math.log(sum) - twoEgLogD;
      }
      eps1 = t1 + t2 + t3 + k / (Math.PI * z4) * logs;
      if (!Number.isFinite(eps1)) { out[0] = NaN; out[1] = NaN; return; }
    }
    out[0] = eps1; out[1] = eps2;
  };
}
