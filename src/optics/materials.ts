/** Si-final: Herzinger et al., J. Appl. Phys. 83, 3323 (1998), doi:10.1063/1.367101. */
import { OpticalConstants } from '../types/ellipsometry';
import { HC_EV_NM, dielectricToRefractiveIndex } from '../models/base';
import { SI_FINAL_DATA } from './siFinalData';
import {createEpsilonPchip} from './epsilonPchip';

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

// Shared epsilon/energy PCHIP; never interpolate the wavelength/n/k diagnostic view.
export const getSiliconOpticalConstants=createEpsilonPchip(SI_FINAL_DATA,'Si-final',SI_FINAL_RANGE);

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
