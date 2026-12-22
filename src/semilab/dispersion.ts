/**
 * Semilab (SEA) dispersion laws.
 *
 * Definitions were fixed by matching SEA's own output, not taken from the SE-2000 manual (that PDF has no dispersion-law
 * chapter). Verified against a SEA E-FIT-NK.csv export (n and k agree to < 2e-5 over the export's wavelength grid, using the
 * parameters of the matching E-FIT.csv).
 *
 * Convention: N = n + ik, ε = ε1 + iε2 = N², photon energy E in eV, E = HC_EV_NM / λ.
 *
 *   ε(E) = Eps_inf + Σ_i ε_i(E)
 *
 *   Lorentz        ε = f·E0² / (E0² − E² − iΓE)        Γ = full width (eV), f dimensionless
 *   Tauc-Lorentz   Jellison & Modine, Appl. Phys. Lett. 69, 371 (1996) + erratum 69, 2137 (1996)
 *                  ε2 = A·E0·C·(E − Eg)² / [E·((E² − E0²)² + C²E²)]  for E > Eg, 0 otherwise
 *                  ε1 = closed-form Kramers–Kronig integral of ε2 (below) WITHOUT the ε1(∞) constant;
 *                  the constant is the shared Eps_inf.                                  (inference: SEA's Eps_inf plays the role of ε1(∞))
 *
 * Constraint: the closed form requires C < 2·E0 (α² = 4E0² − C² > 0). evalTaucLorentz clamps C to 1.999·E0.
 */
import { DispersionLaw, Oscillator } from './types';

/** hc in eV·nm (the value that reproduces SEA's E-FIT-NK.csv to < 2e-5). */
export const HC_EV_NM = 1239.841984;

export interface Epsilon { e1: number; e2: number }

export function lorentzEpsilon(E: number, f: number, E0: number, gamma: number): Epsilon {
  const re = E0 * E0 - E * E, im = gamma * E;
  const den = re * re + im * im;
  if (den === 0) return { e1: 0, e2: 0 };
  const num = f * E0 * E0;
  return { e1: num * re / den, e2: num * im / den };
}

export function taucLorentzEpsilon(Ein: number, A: number, E0: number, Cin: number, Eg: number): Epsilon {
  const C = Math.min(Cin, 1.999 * E0);
  let E = Ein;
  if (Math.abs(E - Eg) < 1e-9) E = Eg + 1e-9; // ln|E − Eg| is singular exactly at the gap
  const E2 = E * E, E02 = E0 * E0, Eg2 = Eg * Eg, C2 = C * C;
  const e2 = E > Eg ? A * E0 * C * (E - Eg) * (E - Eg) / ((E2 - E02) * (E2 - E02) + C2 * E2) / E : 0;
  const alpha = Math.sqrt(4 * E02 - C2);
  const gamma = Math.sqrt(E02 - C2 / 2);
  const zeta4 = (E2 - gamma * gamma) * (E2 - gamma * gamma) + alpha * alpha * C2 / 4;
  const aLn = (Eg2 - E02) * E2 + Eg2 * C2 - E02 * (E02 + 3 * Eg2);
  const aAtan = (E2 - E02) * (E02 + Eg2) + Eg2 * C2;
  const pi = Math.PI;
  const t1 = A * C / (pi * zeta4) * aLn / (2 * alpha * E0) * Math.log((E02 + Eg2 + alpha * Eg) / (E02 + Eg2 - alpha * Eg));
  const t2 = -A / (pi * zeta4) * aAtan / E0 * (pi - Math.atan((2 * Eg + alpha) / C) + Math.atan((-2 * Eg + alpha) / C));
  const t3 = 2 * A * E0 / (pi * zeta4 * alpha) * Eg * (E2 - gamma * gamma) * (pi + 2 * Math.atan(2 * (gamma * gamma - Eg2) / (alpha * C)));
  const t4 = -A * E0 * C / (pi * zeta4) * (E2 + Eg2) / E * Math.log(Math.abs(E - Eg) / (E + Eg));
  const t5 = 2 * A * E0 * C / (pi * zeta4) * Eg * Math.log(Math.abs(E - Eg) * (E + Eg) / Math.sqrt((E02 - Eg2) * (E02 - Eg2) + Eg2 * C2));
  return { e1: t1 + t2 + t3 + t4 + t5, e2 };
}

/**
 * Drude (general formula, NOT checked against SEA): ε = −Ep² / (E² + iΓE), Ep and Γ in eV.
 * = −Ep²/(E² + Γ²) + i·Ep²·Γ / (E·(E² + Γ²)).
 */
export function drudeEpsilon(E: number, Ep: number, gamma: number): Epsilon {
  const d = E * E + gamma * gamma;
  if (!(d > 0) || !(E > 0)) return { e1: 0, e2: 0 };
  return { e1: -Ep * Ep / d, e2: Ep * Ep * gamma / (E * d) };
}

export function oscillatorEpsilon(osc: Oscillator, E: number): Epsilon {
  const v = osc.values;
  if (osc.type === 'Drude') return drudeEpsilon(E, v.Ep, v.G);
  return osc.type === 'Tauc-Lorentz'
    ? taucLorentzEpsilon(E, v.A, v.E0, v.C, v.Eg)
    : lorentzEpsilon(E, v.f, v.E0, v.G);
}

export function dispersionEpsilon(law: DispersionLaw, E: number): Epsilon {
  let e1 = law.epsInf, e2 = 0;
  for (const osc of law.oscillators) {
    const e = oscillatorEpsilon(osc, E);
    e1 += e.e1;
    e2 += e.e2;
  }
  return { e1, e2 };
}

/** n, k ≥ 0 from ε (principal square root, k taken positive). */
export function epsilonToNk(e1: number, e2: number): { n: number; k: number } {
  const norm = Math.hypot(e1, e2);
  return { n: Math.sqrt(Math.max(0, (norm + e1) / 2)), k: Math.sqrt(Math.max(0, (norm - e1) / 2)) };
}

export function dispersionNk(law: DispersionLaw, wavelengthNm: number): { n: number; k: number } {
  const e = dispersionEpsilon(law, HC_EV_NM / wavelengthNm);
  return epsilonToNk(e.e1, e.e2);
}
