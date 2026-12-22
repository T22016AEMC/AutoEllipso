/**
 * Semilab (SEA) page: model types. Independent of the CompleteEASE models; the only shared code is the
 * Fresnel / transfer-matrix kernel (solveEllipsometryTMM), used in forward.ts.
 */
export type OscillatorType = 'Tauc-Lorentz' | 'Lorentz';

export interface ParamSpec { key: string; label: string; unit: string }

/** Parameter names, symbols and units as printed by SEA (E-FIT.csv headers). */
export const OSCILLATOR_PARAMS: Record<OscillatorType, ParamSpec[]> = {
  'Tauc-Lorentz': [
    { key: 'A', label: 'A', unit: 'eV' },
    { key: 'E0', label: 'E0', unit: 'eV' },
    { key: 'C', label: 'C', unit: 'eV' },
    { key: 'Eg', label: 'Eg', unit: 'eV' },
  ],
  Lorentz: [
    { key: 'f', label: 'f', unit: '' },
    { key: 'E0', label: 'E0', unit: 'eV' },
    { key: 'G', label: 'Γ', unit: 'eV' },
  ],
};

export const OSCILLATOR_DEFAULTS: Record<OscillatorType, Record<string, number>> = {
  'Tauc-Lorentz': { A: 40, E0: 6, C: 2, Eg: 3 },
  Lorentz: { f: 0.1, E0: 5, G: 0.5 },
};

export interface Oscillator {
  id: string;
  type: OscillatorType;
  values: Record<string, number>;
  fit: Record<string, boolean>;
}

export interface DispersionLaw {
  /** SEA "Eps_inf": the single constant added to ε1. Tauc-Lorentz contributes no ε1(∞) of its own. */
  epsInf: number;
  epsInfFit: boolean;
  oscillators: Oscillator[];
}

/** n/k table versus wavelength (nm), ascending. */
export interface NkTable { name: string; wavelengthNm: number[]; n: number[]; k: number[] }

export type PhaseType = 'dispersion' | 'nkfile';

export interface SemilabModel {
  /** nk === null: void, n = 1, k = 0. */
  ambient: { description: string; nk: NkTable | null };
  phase: { description: string; type: PhaseType; thicknessNm: number; fitThickness: boolean; dispersion: DispersionLaw; nk: NkTable | null };
  /** nk === null: the program's Si-final table (NOT an SEA "si" file). */
  substrate: { description: string; nk: NkTable | null };
  /** Nominal angle of incidence of the measurement (single AOI). */
  aoiDeg: number;
  /** SEA "AOI Shift": the model uses aoiDeg + aoiShiftDeg. */
  aoiShiftDeg: number;
  fitAoiShift: boolean;
}

export interface MeasuredPoint {
  wavelengthNm: number; psi: number; delta: number; aoi?: number;
  /** Optional 1σ of Ψ / Δ in degrees. Without them every calculation is the unweighted one it always was. */
  sigmaPsi?: number; sigmaDelta?: number;
  /** Screenshot readings only: the measured (bright red) line was hidden by the SEA fit line, so the value is the fit line's. */
  overlap?: boolean;
}
export interface MeasuredData { name: string; points: MeasuredPoint[]; aoiOptions: number[] }

export function oscillatorLabel(osc: Oscillator, index: number): string {
  return `${osc.type}[${index + 1}]`;
}
