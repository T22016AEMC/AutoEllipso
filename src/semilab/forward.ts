/**
 * Semilab forward model: structure (ambient / one phase / substrate) → Ψ, Δ at the SEA display convention.
 * Reuses only the lowest-level Fresnel / transfer-matrix kernel; no CompleteEASE dispersion model, B-spline or fit code.
 */
import { Complex } from '../optics/complex';
import { solveEllipsometryTMM } from '../solver/transferMatrix';
import { getSiliconOpticalConstants } from '../optics/materials';
import { dispersionNk } from './dispersion';
import { defaultFilm, filmNk } from './film';
import { nkTableAt } from './nkTable';
import { isFilmType, SemilabModel } from './types';

/** SEA plots Δ on −90…270°. */
export function wrapDeltaSea(deltaDeg: number): number {
  return ((deltaDeg + 90) % 360 + 360) % 360 - 90;
}

export const SUBSTRATE_DEFAULT_LABEL = 'Si-final（程式內建）';

export function ambientNk(model: SemilabModel, wavelengthNm: number): { n: number; k: number } {
  return model.ambient.nk ? nkTableAt(model.ambient.nk, wavelengthNm) : { n: 1, k: 0 };
}

export function substrateNk(model: SemilabModel, wavelengthNm: number): { n: number; k: number } {
  if (model.substrate.nk) return nkTableAt(model.substrate.nk, wavelengthNm);
  const si = getSiliconOpticalConstants(wavelengthNm);
  return { n: si.n, k: si.k };
}

export function phaseNk(model: SemilabModel, wavelengthNm: number): { n: number; k: number } {
  if (model.phase.type === 'nkfile') {
    if (!model.phase.nk) throw new Error('Phase 類型為 nkfile，但尚未匯入 nk 檔。');
    return nkTableAt(model.phase.nk, wavelengthNm);
  }
  if (isFilmType(model.phase.type)) return filmNk(model.phase.type, model.phase.film ?? defaultFilm(), wavelengthNm, model.phase.ema);
  return dispersionNk(model.phase.dispersion, wavelengthNm);
}

export function effectiveAoiDeg(model: SemilabModel): number {
  return model.aoiDeg + model.aoiShiftDeg;
}

export interface Spectrum { psi: number[]; delta: number[] }

export function simulatePoint(model: SemilabModel, wavelengthNm: number): { psi: number; delta: number } {
  const a = ambientNk(model, wavelengthNm), p = phaseNk(model, wavelengthNm), s = substrateNk(model, wavelengthNm);
  const r = solveEllipsometryTMM(
    new Complex(a.n, a.k),
    [{ thicknessNm: model.phase.thicknessNm, N: new Complex(p.n, p.k), name: model.phase.description }],
    new Complex(s.n, s.k), wavelengthNm, effectiveAoiDeg(model));
  return { psi: r.psiDeg, delta: wrapDeltaSea(r.deltaDeg) };
}

export function simulate(model: SemilabModel, wavelengthsNm: readonly number[]): Spectrum {
  const psi: number[] = [], delta: number[] = [];
  for (const wl of wavelengthsNm) { const q = simulatePoint(model, wl); psi.push(q.psi); delta.push(q.delta); }
  return { psi, delta };
}

export function wavelengthGrid(minNm: number, maxNm: number, stepNm: number): number[] {
  const out: number[] = [];
  if (!(stepNm > 0) || !(maxNm >= minNm)) return out;
  const n = Math.floor((maxNm - minNm) / stepNm + 1e-9);
  for (let i = 0; i <= n; i++) out.push(minNm + i * stepNm);
  return out;
}
