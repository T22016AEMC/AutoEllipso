/** Public types of the unified auto-fit engine (src/autofit). */
import type { Uncertainty } from './uncertainty';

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
  /** Known thickness (nm): only n, k are fitted. null = fit the thickness. (Engine option; the page uses a layer's
   *  expected thickness with tolerance 0 instead — the two must not be given together.) */
  fixedThicknessNm: number | null;
  /** Fitted thickness stays inside [lo, hi] (set from a layer's expected thickness ± tolerance). */
  thicknessBoundsNm?: [number, number] | null;
  /** Target model of a single film: B-spline (default), Cauchy (transparent region only) or Gen-Osc. */
  targetModel?: TargetModel;
  /** Gen-Osc: oscillator kind and count (null = automatic, 1–10). */
  genosc?: { kind: OscKindName; count: number | null };
  /** Layers top → bottom (at most 3). Default: one film fitted with the target model. */
  layers?: LayerSpec[];
  /** B-spline with the Kramers–Kronig relation on (single layer, model 自動). false/absent = the plain B-spline. */
  kkSpline?: boolean;
  /** Auto page: after the normal fit add a surface roughness layer (effective medium, thickness only) and refit everything together. Absent = off. */
  surfaceRoughness?: boolean;
  /** Ultra-thin film mode (thinFilm.ts): n at a reference wavelength is given, the thickness is fitted. Absent = the normal fit. */
  thinFilm?: ThinFilmOptions;
  /** 空白片校正 of the normal fit (blankBase.ts): substrate, angle offset and residual come from a bare wafer. Absent = off. blank null: switched on without a file (the fit cannot run). */
  blankBase?: { blank: ThinFilmBlank | null };
  /** Fixed part of the angle offset (deg), under the fitted one. Set by blankBase.ts only. */
  baseShiftDeg?: number;
}

/** What 空白片校正 found on the bare wafer (fixed in the film's fit). */
export interface BlankBaseInfo { name: string; oxideNm: number; interfaceNm: number; aoiShiftDeg: number; mse: number }

/** Where the given n came from. */
export type ThinFilmNSource = 'user' | 'file' | 'assumed';
/** A measured bare wafer. */
export interface ThinFilmBlank { name: string; importedAt?: string; points: PsiDeltaPoint[] }
export interface ThinFilmOptions {
  /** Reference wavelength (nm) of the given n. */
  refNm: number;
  /** n at the reference wavelength; null = not given (the fit cannot run). */
  n: number | null;
  nSource: ThinFilmNSource;
  nSourceName?: string | null;
  /** k = 0 from this wavelength up (nm); null = no limit. */
  kZeroAboveNm: number | null;
  blank: ThinFilmBlank | null;
  /** Take the bare wafer's residual (model − measured) out of the film's data. */
  subtractBlank?: boolean;
}
export interface ThinFilmInfo {
  refNm: number; n: number; nSource: ThinFilmNSource; nSourceName: string | null;
  kZeroAboveNm: number | null;
  /** k at the reference wavelength. */
  kRef: number;
  /** Angle offset fitted with the film (deg). */
  aoiShiftDeg: number;
  /** Thickness for n − 0.1 and n + 0.1. thicknessNm null: that fit failed (note says why). */
  range: { n: number; thicknessNm: number | null; mse?: number; note?: string }[];
  blank: { name: string; oxideNm: number; interfaceNm: number; aoiShiftDeg: number; mse: number } | null;
  subtracted: boolean;
}

export type TargetModel = 'auto' | 'cauchy' | 'genosc';
export type OscKindName = 'gaussian' | 'lorentz' | 'tauc-lorentz';
/** film: the film of a single-layer fit (target model). cauchy: transparent; absorbing: Drude + 3 Lorentz; nk: known n, k (fixed). */
export type LayerKind = 'film' | 'cauchy' | 'absorbing' | 'nk';
export interface LayerSpec {
  kind: LayerKind;
  /** Material label (e.g. Al2O3, SiO2, custom, or the n/k file name). */
  name?: string;
  /** Expected thickness (nm); null = automatic. */
  expectedNm: number | null;
  /** Allowed deviation from the expected thickness in %; 0 = thickness fixed; null = no limit. */
  tolPct: number | null;
  /** Transparent layer: Cauchy A, B (λ in µm) as start values or fixed values. */
  cauchy?: { A: number; B: number; fitIndex: boolean };
  /** Known n, k table. */
  nk?: { wavelengthNm: number[]; n: number[]; k: number[] };
  /** ── Layers of the main page (a model per layer). When `model` is absent the layer is an old-style one and `kind` decides. ── */
  model?: ModelKey;
  /** 自動 (default): the engine finds the start values. 自訂: start value, bounds and fit switch of every parameter. */
  start?: 'auto' | 'user';
  /** Gaussian / Lorentz / Tauc-Lorentz: oscillators (null = automatic, 1–10). */
  oscCount?: number | null;
  /** Thickness range in nm (lo = hi: fixed). With start 自動: null = scan. */
  rangeNm?: [number, number] | null;
  /** Start 自訂: thickness and parameter table. */
  /** search: the bounds are the engine's own search limits, not a range the user set (hitting them does not make the result unusable). */
  thickness?: { value: number; min: number; max: number; fit: boolean; search?: boolean };
  params?: ParamSpec[];
}

/** Model of a layer on the main page (the menu). */
export type ModelKey = 'auto' | 'cauchy' | 'sellmeier' | 'gaussian' | 'lorentz' | 'tauc-lorentz' | 'drude' | 'multi_oscillator' | 'custom' | 'nk';
export interface ParamSpec { id: string; name?: string; value: number; min: number; max: number; fit: boolean }
/** Parameters of a fitted layer, as the parameter table takes them back. */
export interface LayerFit {
  model: ModelKey; thicknessNm: number; thicknessFixed: boolean; thicknessRange: [number, number];
  /** Oscillator models: the number of oscillators. */
  oscCount?: number;
  params: ParamSpec[];
}
export const DEFAULT_LAYER: LayerSpec = { kind: 'film', expectedNm: null, tolPct: 20 };

export const DEFAULT_OPTIONS: AutofitOptions = {
  transparentMinNm: 430, fitMinNm: null, fitMaxNm: null, aois: null, nodeSpacingEv: null,
  fitAoiShift: false, thicknessMinNm: 20, thicknessMaxNm: 2000, oxideNm: 0, substrate: { kind: 'si' }, fixedThicknessNm: null,
};

export type WarningCode = 'thickness' | 'kk' | 'jump' | 'mse' | 'transparent' | 'range' | 'bound' | 'peak' | 'nonunique' | 'roughness';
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
  /** Spline description to evaluate n, k anywhere in the fitted range (B-spline results only). */
  spline?: { e0: number; h: number; nCoef: number[]; kCoef: number[]; eMin: number; eMax: number };
  /** Cauchy step (absent for multi-layer results). */
  cauchy?: { thicknessNm: number; A: number; B: number; C: number; mse: number; transparentMinNm: number };
  /** Per point, measured and model Ψ/Δ. */
  points: { wavelengthNm: number; aoiDeg: number; psiExp: number; deltaExp: number; psiCalc: number; deltaCalc: number }[];
  /** B-spline settings used (B-spline and Gen-Osc results). */
  settings?: { windowNm: number; nodeSpacingEv: number };
  nodes?: number;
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
  /** Ultra-thin film mode result (model 'bspline'); absent for every other fit. */
  thinFilm?: ThinFilmInfo;
  /** 空白片校正 was used; aoiShiftDeg of the result is then the whole offset (bare wafer + what the film's fit added). */
  blankBase?: BlankBaseInfo;
  /** Which fit produced the result (absent = B-spline, the default engine). */
  model?: 'bspline' | 'cauchy' | 'genosc' | 'stack';
  /** Thickness search range from the expected thickness (nm), and whether the result sits on its boundary. */
  thicknessRange?: { lo: number; hi: number; atBound: boolean } | null;
  /** Cauchy target: wavelength range actually fitted (transparent region). */
  cauchyRangeNm?: [number, number];
  genosc?: GenOscInfo;
  stack?: StackInfo;
  /** Main page: the fitted layers (thickness and parameters) of the best solution, top → bottom. */
  layerFits?: LayerFit[];
  /** The fit that an oscillator layer of a stack, or a registry formula of one film, started from (thickness per layer and Ψ/Δ MSE): the first step of 擬合步驟. Absent: no earlier step. */
  flowStart?: { thicknessNm: number[]; mse: number };
  /** Single film that absorbs over the whole range: the thickness scan (absent otherwise). */
  scan?: ThicknessScan;
  /** The Cauchy step found no transparent region (thickness scanned or fixed): k is free at every wavelength. */
  fullBandAbsorbing?: boolean;
  /** ± (90 % confidence interval) of the fitted parameters, calculated after the fit (uncertainty.ts). Absent in results from before it existed. */
  uncertainty?: Uncertainty;
  /** Surface roughness layer and interface layers (effective medium) of this result, when any is on. Absent: none. */
  mixed?: MixedInfo;
  /** Surface roughness on the auto page: MSE and thickness of the normal fit (without the roughness layer), for the two-line comparison. */
  roughFit?: { mse: number; mseWithout: number; thicknessWithoutNm: number };
  /** Auto page, plain B-spline: the check for absorption at long wavelengths (longwave.ts). Absent: the check did not run. */
  longwave?: LongwaveInfo;
  /** B-spline with KK on: every node spacing tried. */
  kkSpline?: { tried: { nodeSpacingEv: number; mse: number; thicknessNm: number }[]; chosenEv: number; userSpacing: boolean; plain: { thicknessNm: number; mse: number } };
}

/** What the long-wave check found. */
export interface LongwaveInfo {
  /** true: the shown result is the one with k free at every wavelength (the user pressed 「不假設長波透明」); false: the normal result (k = 0 on the transparent band) is shown. */
  adopted: boolean;
  /**
   * All three conditions hold (MSE down ≥ 10 %, ≥ 2 angles, thickness ± ≤ 5 %): the free-k result is only OFFERED. The default result is the
   * transparent one; `alt` is the complete result with k free (it carries `adopted: true`, `userChosen: true` and the same `offer`).
   */
  offer?: { transparent: { thicknessNm: number; mse: number }; free: { thicknessNm: number; mse: number } };
  alt?: AutofitResult;
  /** On `alt`: it is shown because the user asked for it. */
  userChosen?: boolean;
  /** The other result's thickness (nm) and MSE. Absent when the quick pass saw no gain and the check ended there. */
  other?: { thicknessNm: number; mse: number };
  /** MSE decrease of the free-k fit against the normal fit (0.086 = 8.6 %). Present with `other`. */
  gain?: number;
  /** Only one incidence angle took part in the fit: the check was not run (a single angle cannot tell the thickness from absorption at long wavelengths). */
  singleAngle?: boolean;
  /**
   * The MSE fell by LONGWAVE_GAIN or more but the free-k thickness was not adopted: its ± is missing, is on a limit or is larger than
   * LONGWAVE_MAX_PM of the new thickness (the data cannot fix the thickness). `newPm`: that ± (nm) when there is one.
   */
  refused?: { newPm?: number };
}

/** The thickness of a mixed layer (surface roughness or interface layer) in a result. */
export interface MixedThickness { thicknessNm: number; fixed: boolean; lo: number; hi: number }
/** `surface`: the roughness layer on top of the first layer; `interfaces[i]`: the interface layer below layer i (null: none). */
export interface MixedInfo { surface?: MixedThickness; interfaces: (MixedThickness | null)[] }

/** Thickness scan of a film that absorbs over the whole range (absorbScan.ts). */
export interface ThicknessScan {
  /** Scanned thickness range (nm) and where it came from: the layer's own limits or the default 5–250 nm. */
  rangeNm: [number, number];
  rangeSource: 'user' | 'default';
  /** MSE of each scanned thickness (thickness fixed, KK B-spline, subsampled wavelengths), ascending thickness. */
  curve: { thicknessNm: number; mse: number }[];
  minMse: number;
  /** Scanned thickness with the lowest MSE (the final fit starts here). */
  bestNm: number;
  /** Thickness intervals with MSE ≤ goodRatio × minMse (adjacent points merged; there may be several). */
  intervals: { loNm: number; hiNm: number }[];
  goodRatio: number;
  /** Thickness of the reported result. */
  adoptedNm: number;
  /** Every n-th wavelength was used in the scan; node spacing (eV) of the scan. */
  subsample: number;
  nodeSpacingEv: number;
}

export interface GenOscInfo {
  kind: OscKindName;
  auto: boolean;
  /** Every step: oscillators, thickness, MSE, main peak. */
  steps: { count: number; thicknessNm: number; mse: number; peak: Peak | null }[];
  count: number;
  reachedMax: boolean;
  poles: { epsInf: number; uvAmp: number; uvEnergyEv: number; irAmp: number };
  /** Per oscillator: amplitude, centre energy (eV), width (eV); Tauc-Lorentz also Eg (eV). */
  oscillators: { amp: number; energyEv: number; widthEv: number; egEv?: number }[];
  /** The B-spline fit it started from, for comparison. */
  bspline: { thicknessNm: number; mse: number; mainPeak: Peak | null };
}

export interface StackLayerResult {
  kind: Exclude<LayerKind, 'film'>;
  name: string;
  thicknessNm: number;
  range: { lo: number; hi: number; user: boolean };
  fixed: boolean;
  n: number[]; k: number[];
  /** aFitted / bFitted: set for layers with a model; each says whether that value was fitted or stayed at the user's value. */
  cauchy?: { A: number; B: number; fitted: boolean; aFitted?: boolean; bFitted?: boolean };
  params?: number[];
  /** Main page: the model of the layer and its fitted values (for the parameter table). */
  model?: ModelKey;
  fit?: LayerFit;
}
export interface StackSolution {
  mse: number;
  layers: StackLayerResult[];
  points: AutofitResult['points'];
  peaks: Peak[];
  /** Surface roughness (nm) of this solution, when the auto page's roughness layer is on. */
  roughnessNm?: number;
}
export interface StackInfo {
  /** Best solution first, then the other distinct solutions within 1.3 × the best MSE whose thickness differs > 10 %. */
  solutions: StackSolution[];
  nonUnique: boolean;
  /** True when a layer's absorption and thickness are both fitted in a stack: they compensate each other (the result page and summary carry a fixed reminder). */
  thicknessCompensation?: boolean;
  /** Every end point of the multi-start fit (MSE and thicknesses), best first. */
  endPoints: { mse: number; thicknessNm: number[] }[];
  /** Index of the layer whose n, k is shown by default (the absorbing layer, else the top one). */
  mainLayer: number;
  /** Oscillator layer (Gaussian / Lorentz / Tauc-Lorentz in a stack): per oscillator count the lowest MSE of the best start. */
  oscLayer?: { layer: number; kind: OscKindName; auto: boolean; count: number; reachedMax: boolean; steps: { count: number; mse: number; thicknessNm: number[] }[]; starts: number };
}

export interface AutofitProgress { stage: string; fraction: number }

/** Why a result must not be used as a result: thickness undetermined, not unique, or on the user's range boundary; null = usable. */
export type UnusableReason = 'undetermined' | 'nonunique' | 'bound';
export function unusableReason(r: AutofitResult): UnusableReason | null {
  return r.thicknessUndetermined ? 'undetermined' : r.stack?.nonUnique ? 'nonunique' : r.thicknessRange?.atBound ? 'bound' : null;
}
