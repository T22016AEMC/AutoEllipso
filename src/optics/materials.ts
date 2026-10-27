/** Si-final: Herzinger et al., J. Appl. Phys. 83, 3323 (1998), doi:10.1063/1.367101. */
import { OpticalConstants } from '../types/ellipsometry';
import { HC_EV_NM, dielectricToRefractiveIndex } from '../models/base';
import { SI_FINAL_DATA } from './siFinalData';

export const SI_FINAL_REFERENCE = 'Herzinger et al. (1998). Ellipsometric determination of optical constants for silicon and thermally grown silicon dioxide via a multi-sample, multi-wavelength, multi-angle investigation. J. Appl. Phys. 83, 3323–3336. doi:10.1063/1.367101.';
export const SI_FINAL_RANGE = {
  minEnergyEv: SI_FINAL_DATA[0][0],
  maxEnergyEv: SI_FINAL_DATA[SI_FINAL_DATA.length - 1][0],
  minWavelengthNm: HC_EV_NM / SI_FINAL_DATA[SI_FINAL_DATA.length - 1][0],
  maxWavelengthNm: HC_EV_NM / SI_FINAL_DATA[0][0],
};

// Wavelength/n/k view retained for the existing stage4_9a diagnostic knot inventory.
// Runtime lookup below interpolates the original epsilon table, never this view.
export const SI_SUBSTRATE_DATA: [number, number, number][] = SI_FINAL_DATA.map(([energy, eps1, eps2]) => {
  const {n, k} = dielectricToRefractiveIndex(eps1, eps2);
  return [HC_EV_NM / energy, n, k] as [number, number, number];
}).reverse();

// PCHIP: Fritsch–Butland weighted harmonic interior slopes and limited one-sided endpoints.
// https://docs.scipy.org/doc/scipy/reference/generated/scipy.interpolate.PchipInterpolator.html
const energies = SI_FINAL_DATA.map(row => row[0]);
const widths = energies.slice(1).map((e, i) => e - energies[i]);
function pchipSlopes(column: 1 | 2): number[] {
  const secants = widths.map((h, i) => (SI_FINAL_DATA[i + 1][column] - SI_FINAL_DATA[i][column]) / h);
  function endpoint(h0: number, h1: number, d0: number, d1: number): number {
    const slope = ((2 * h0 + h1) * d0 - h0 * d1) / (h0 + h1);
    if (Math.sign(slope) !== Math.sign(d0)) return 0;
    if (Math.sign(d0) !== Math.sign(d1) && Math.abs(slope) > 3 * Math.abs(d0)) return 3 * d0;
    return slope;
  }
  const last = secants.length - 1;
  const slopes = [endpoint(widths[0], widths[1], secants[0], secants[1])];
  for (let i = 1; i <= last; i++) {
    const before = secants[i - 1], after = secants[i];
    if (before === 0 || after === 0 || Math.sign(before) !== Math.sign(after)) slopes.push(0);
    else {
      const w1 = 2 * widths[i] + widths[i - 1], w2 = widths[i] + 2 * widths[i - 1];
      slopes.push((w1 + w2) / (w1 / before + w2 / after));
    }
  }
  slopes.push(endpoint(widths[last], widths[last - 1], secants[last], secants[last - 1]));
  return slopes;
}
const eps1Slopes = pchipSlopes(1), eps2Slopes = pchipSlopes(2);

/** Interpolate epsilon1/epsilon2 in photon energy, then convert epsilon to n + ik. */
export function getSiliconOpticalConstants(wavelengthNm: number): OpticalConstants {
  if (!Number.isFinite(wavelengthNm) || wavelengthNm < SI_FINAL_RANGE.minWavelengthNm || wavelengthNm > SI_FINAL_RANGE.maxWavelengthNm) {
    throw new RangeError(`Si-final wavelength ${wavelengthNm} nm outside supported range [${SI_FINAL_RANGE.minWavelengthNm}, ${SI_FINAL_RANGE.maxWavelengthNm}] nm (0.2–6.6 eV); extrapolation and endpoint fallback are disabled.`);
  }
  const energy = HC_EV_NM / wavelengthNm;
  let lo = 0, hi = energies.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1;
    if (energies[mid] <= energy) lo = mid;
    else hi = mid;
  }
  const h = widths[lo], t = (energy - energies[lo]) / h;
  const t2 = t * t, t3 = t2 * t;
  function epsilon(column: 1 | 2, slopes: number[]): number {
    return (2 * t3 - 3 * t2 + 1) * SI_FINAL_DATA[lo][column]
      + (t3 - 2 * t2 + t) * h * slopes[lo]
      + (-2 * t3 + 3 * t2) * SI_FINAL_DATA[hi][column]
      + (t3 - t2) * h * slopes[hi];
  }
  return dielectricToRefractiveIndex(epsilon(1, eps1Slopes), epsilon(2, eps2Slopes));
}

/**
 * Standard Glass / Quartz substrate
 */
export function getGlassOpticalConstants(wavelengthNm: number): OpticalConstants {
  // Schott BK7 Sellmeier approximation
  const um = wavelengthNm / 1000;
  const umSq = um * um;
  const nSq = 1 + (1.03961212 * umSq) / (umSq - 0.00600069867) + (0.231792344 * umSq) / (umSq - 0.0200179144) + (1.01046945 * umSq) / (umSq - 103.560653);
  return { n: Math.sqrt(Math.max(1.0, nSq)), k: 0 };
}
