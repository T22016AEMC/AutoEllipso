/** Public types of the unified auto-fit engine (src/autofit). */

/** One measured point. Angles may have different wavelength lists. */
export interface PsiDeltaPoint { wavelengthNm: number; aoiDeg: number; psiDeg: number; deltaDeg: number }

export type SubstrateSpec =
  | { kind: 'si' }
  | { kind: 'nk'; name: string; wavelengthNm: number[]; n: number[]; k: number[] };

export interface AutofitOptions {
  /** Shortest wavelength treated as transparent for the Cauchy step (nm). */
  transparentMinNm: number;
  /** Wavelength range used in the fit (nm); null = all. */
  fitMinNm: number | null;
  fitMaxNm: number | null;
  /** Angles used; null = all angles in the data. */
  aois: number[] | null;
  /** B-spline node spacing (eV); null = automatic (several spacings, lowest MSE). */
  nodeSpacingEv: number | null;
  /** Fit one common AOI offset. */
  fitAoiShift: boolean;
  /** Thickness scan range of the Cauchy step (nm). */
  thicknessMinNm: number;
  thicknessMaxNm: number;
  /** SiO2 layer between film and substrate (nm); 0 = none. Fixed, not fitted. */
  oxideNm: number;
  substrate: SubstrateSpec;
  /** Known thickness (nm): only n, k are fitted. null = fit the thickness. */
  fixedThicknessNm: number | null;
}

export const DEFAULT_OPTIONS: AutofitOptions = {
  transparentMinNm: 430, fitMinNm: null, fitMaxNm: null, aois: null, nodeSpacingEv: null,
  fitAoiShift: false, thicknessMinNm: 20, thicknessMaxNm: 2000, oxideNm: 0, substrate: { kind: 'si' }, fixedThicknessNm: null,
};

export type WarningCode = 'thickness' | 'kk' | 'jump' | 'mse' | 'transparent' | 'range';
export interface AutofitWarning { code: WarningCode; message: string; detail?: string }

export interface Peak { wavelengthNm: number; k: number }

export interface AutofitResult {
  thicknessNm: number;
  /** No transparent region found: the thickness cannot be determined from this spectrum alone (do not show it as a result). */
  thicknessUndetermined: boolean;
  thicknessFixed: boolean;
  mse: number;
  aoiShiftDeg: number;
  /** Union of measured wavelengths used in the fit, ascending. */
  wavelengthNm: number[];
  n: number[];
  k: number[];
  peaks: Peak[];
  /** Spline description to evaluate n, k anywhere in the fitted range. */
  spline: { e0: number; h: number; nCoef: number[]; kCoef: number[]; eMin: number; eMax: number };
  cauchy: { thicknessNm: number; A: number; B: number; C: number; mse: number; transparentMinNm: number };
  /** Per point, measured and model Ψ/Δ. */
  points: { wavelengthNm: number; aoiDeg: number; psiExp: number; deltaExp: number; psiCalc: number; deltaCalc: number }[];
  settings: { windowNm: number; nodeSpacingEv: number };
  nodes: number;
  /** Alternative solutions considered (thickness, MSE, KK deviation), for the summary. */
  candidates: { thicknessNm: number; mse: number; kkDev: number; peakK: number; source: string }[];
  /** checked = false: range too narrow for the Kramers–Kronig check (it then neither passes nor fails a candidate). */
  kk: { maxDevN: number; rmsDevN: number; consistent: boolean; checked: boolean };
  maxJumpN: number;
  warnings: AutofitWarning[];
  /** Things done automatically that are not problems (e.g. transparent region moved). */
  notes: string[];
  seconds: number;
  options: AutofitOptions;
}

export interface AutofitProgress { stage: string; fraction: number }
