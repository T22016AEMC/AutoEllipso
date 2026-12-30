import type {TransparentDisclosure} from '../fitting/transparentResidual';
import type {PeakInitialization} from '../models/peakInitialization';
import type { FitStatistics } from '../fitting/statistics';
import type { ConvergenceStatus } from '../fitting/numerics';
/**
 * Core type definitions for Thin-Film Spectroscopic Ellipsometry
 */

export interface ComplexNumber {
  re: number;
  im: number;
}

export interface OpticalConstants {
  n: number;
  k: number;
  eps1?: number;
  eps2?: number;
}

export type ModelType = 'dispersion' | 'oscillator' | 'tabulated' | 'effective_medium' | 'custom';

export interface ModelValidRange {
  minWavelengthNm: number;
  maxWavelengthNm: number;
  minEnergyEv?: number;
  maxEnergyEv?: number;
}

export interface ParameterDef {
  id: string;
  name: string;
  symbol: string;
  unit: string;
  description: string;
  defaultValue: number;
  min: number;
  max: number;
  step?: number;
  fitSupported: boolean;
  isFittingCandidate?: boolean;
}

export interface ParameterValue {
  id: string;
  name: string;
  symbol?: string;
  unit: string;
  current: number;
  initial: number;
  min: number;
  max: number;
  fit: boolean;
  fitSupported?: boolean;
}

export interface ModelDefinition {
  id: string;
  name: string;
  type: ModelType;
  category?: ModelType; // Backward-compatible alias
  description: string;
  reference: string;
  equation: string;
  equationDoc?: string; // Backward-compatible alias
  parameters: ParameterDef[];
  validRange: ModelValidRange;
  version: string;
  fitSupported: boolean;
  isVerified: boolean;
  // Discrete evaluation helpers
  calculateN: (wavelengthNm: number, params: Record<string, number>) => number;
  calculateK: (wavelengthNm: number, params: Record<string, number>) => number;
  calculateEpsilon: (wavelengthNm: number, params: Record<string, number>) => { eps1: number; eps2: number };
  // Full optical constants evaluation
  calculate: (wavelengthNm: number, params: Record<string, number>) => OpticalConstants;
}

export interface MaterialDefinition {
  id: string;
  name: string;
  category: 'dielectric' | 'semiconductor' | 'conductor' | 'glass' | 'polymer';
  description: string;
  defaultModelId: string;
  defaultParameters: Record<string, number>;
  reference: string;
  validRange: {
    minWavelengthNm: number;
    maxWavelengthNm: number;
  };
}

export interface Layer {
  id: string;
  name: string;
  materialName: string;
  thickness: number; // in nm
  thicknessFit: boolean;
  thicknessMin: number;
  thicknessMax: number;
  thicknessInitial: number;
  modelId: string;
  parameters: Record<string, ParameterValue>;
  roughness?: number; // optional surface roughness in nm
  /** Auto-fit page: what the engine does with this layer. Absent in older projects (read as model 自動). The manual tab ignores it. */
  auto?: AutoLayerSettings;
}

/** Per-layer settings of the auto-fit page. */
export interface AutoLayerSettings {
  /** The user has not chosen a model for this layer yet (a new layer, new data): 「請選擇模型」, the fit cannot start. Absent: chosen (also every layer of an old project). */
  unchosen?: boolean;
  /** The target model of the layer (the model menu). The layer's own modelId/parameters stay valid registry data for the manual tab. */
  model: import('../autofit/types').ModelKey;
  /** 自動: the engine finds the start values (the table shows the result). 自訂: table value / min / max / fit switch are used. */
  start: 'auto' | 'user';
  /** Gaussian / Lorentz / Tauc-Lorentz: oscillator count (null = automatic, 1–10). */
  oscCount: number | null;
  /** Start 自動: scan the thickness (true) or search only between thicknessMin and thicknessMax. */
  scan: boolean;
  /** Known n/k: the imported table. */
  nk?: { name: string; wavelengthNm: number[]; n: number[]; k: number[] };
}

/** Settings of the auto-fit page that are not part of the layers (the 擬合設定 window). Wavelength range and angles are fittingConfig's. */
export interface AutoFitSettings {
  /** Shortest wavelength treated as transparent (nm). */
  transparentMinNm: number;
  /** B-spline node spacing in eV; null = automatic. */
  nodeSpacingEv: number | null;
  /** B-spline with the Kramers–Kronig relation. */
  kk: boolean;
  fitAoiShift: boolean;
  /** Thickness scan range of a layer left on 自動 (nm). */
  thicknessMinNm: number;
  thicknessMaxNm: number;
  /** Surface roughness layer (effective medium) added after the normal fit. Absent = off. */
  surfaceRoughness?: boolean;
  /** Ultra-thin film mode (about 10 nm and below). Absent or on = false: off. */
  thinFilm?: ThinFilmSettings;
}

/** Settings of the ultra-thin film mode as the project keeps them (the bare wafer's data is stored with them). */
export interface ThinFilmSettings {
  on: boolean;
  refNm: number;
  n: number | null;
  nSource: import('../autofit/types').ThinFilmNSource;
  nSourceName?: string | null;
  kZeroOn: boolean;
  kZeroNm: number | null;
  blank: import('../autofit/types').ThinFilmBlank | null;
  subtractBlank: boolean;
  /** 空白片校正 of the normal fit, with the same bare wafer. Used only while the ultra-thin mode is off. Absent = off. */
  forNormalFit?: boolean;
}

export interface Substrate {
  measured?: {kind:'nk'|'pseudo';source:string;ambient:Ambient;tables:{aoi?:number;points:{wavelength:number;n:number;k:number}[]}[]};
  oxide?: {enabled:boolean;thicknessNm:number;material:string;userSet?:boolean;fit?:boolean;minNm?:number;maxNm?:number};
  name: string;
  materialType: 'tabulated' | 'cauchy' | 'constant';
  modelId: string;
  parameters: Record<string, ParameterValue>;
}

export interface SubstrateOxideInfo {
  fit?:boolean;minNm?:number;maxNm?:number;stdError?:number|null;ci95?:[number,number]|null;boundaryHit?:boolean;warning?:string;
  enabled:boolean;thicknessNm:number;material:string;name:string;reference:string;source:string;license:string;rangeNm?:[number,number];
}

export interface Ambient {
  name: string;
  n: number;
  k: number;
}

export interface EllipsometryDataPoint {
  id: string;
  wavelength: number; // in nm
  aoi: number; // Angle of Incidence in degrees (e.g. 70°)
  psiExp: number; // in degrees [0, 90]
  deltaExp: number; // in degrees [0, 360]
  psiSigma?: number; // degrees, >0
  deltaSigma?: number; // degrees, >0
  psiCalc?: number;
  deltaCalc?: number;
  psiResidual?: number;
  deltaResidual?: number;
  weight?: number;
}

export interface ExperimentDataset {
  deltaConvention: 'standard' | 'reversed';
  filename: string;
  importedAt: string;
  points: EllipsometryDataPoint[];
  angles: number[]; // Distinct angles of incidence
  wavelengthMin: number;
  wavelengthMax: number;
}

export interface FittingConfig {
  bsplineMethod?:'manual'|'legacy'; // Automatic; absent resolves to manual.
  bsplineResolutionEv?:number; // p83 nominal energy spacing; default .3 eV.
  bsplineKkMode?:'auto'|'on'|'off';
  bsplineForcePositive?:boolean;
  bsplineTransparentMin?:number;
  bsplineTransparentMax?:number;
  engineeringTargetMse?:number;
  bsplineKk?:boolean; // Legacy saved boolean; maps to forced on/off when bsplineKkMode is absent.
  bsplineGlobalNk?:boolean; // Default false; fixed 20×3 n/k starts.
  fitObjective?: 'ncs'|'psiDelta'; // Automatic only; absent resolves to ncs.
  maxIterations: number;
  tolerance: number; // stopping criteria on gradient or residual reduction
  dampingFactor: number; // initial Levenberg-Marquardt lambda
  fitWeighting: 'uniform' | 'standard_deviation' | 'psi_dominant';
  fitWavelengthMin?: number; // Fitting wavelength lower bound in nm (default: 190)
  fitWavelengthMax?: number; // Fitting wavelength upper bound in nm (default: 900)
  activeFitAois?: number[]; // Selected AOIs participating in fitting (defaults to all available)
  startingWavelengthMin?: number; // Automatic only; both absent retain the original Cauchy/M1 rule.
  startingWavelengthMax?: number;
  // Aggressive / Forced Fit Controls
  fittingStrategy?: 'standard' | 'aggressive';
  /** Result comparison only; never an optimizer stop or adequacy criterion. */
  targetMse?: number; // Default 10; ncs: manual MSE ×1000, psiDelta: raw deg².
  maxOscillators?: number; // Default 3 (1 to 3)
  sampleStructure?: 'single_layer' | 'multi_layer'; // Default 'single_layer'
  knotMode?: 'auto' | 'manual'; // Default 'auto'
  knotCount?: number; // 8, 12, 16, 20, 24, 32, 40
  oscillatorComplexity?: 'auto' | 1 | 2 | 3; // Default 'auto'
  minThickness?: number; // Default 0.1 nm
  maxThickness?: number; // Default 5000 nm
  maxBsplineKnots?: number; // Default 40 (8 to 40)
  enableMultiStart?: boolean; // Default true
  enableAdaptiveModel?: boolean; // Default true
  enablePhysicalConstraints?: boolean; // Default true
  psiWeight?: number; // Default 1.0
  deltaWeight?: number; // Default 1.0
  finalPhysicalModelSelection?: 'current_layer' | 'auto' | string; // User-selected final physical model or 'auto'
}

export interface FittedParameterResult {
  layerId: string;
  layerName: string;
  paramId: string;
  paramName: string;
  initialValue: number;
  finalValue: number;
  min: number;
  max: number;
  unit: string;
  fitted: boolean;
  confidenceInterval?: number;
}

export type PhysicalStartGroup = 'A' | 'B';
export interface AutomaticPipelineDisclosure {
  physicalConvergenceWarning?:string;
  bsplineMethod?: 'm1_v3'|'manual';
  bsplineComparisonLabel?:string;
  bsplinePasses?:{off:Omit<Awaited<ReturnType<typeof import('../fitting/manualBspline').fitManualPass>>,'residual'>;on:Omit<Awaited<ReturnType<typeof import('../fitting/manualBspline').fitManualPass>>,'residual'>};
  bsplineSelection?:{mode:string;selected:'on'|'off';ratio:number|null;reason:string};
  bsplineConversion?:unknown;
  numericalFailures?:{stage:string;message:string}[];
  parameterStability?:ReturnType<typeof import('../fitting/statistics').automaticStability>;
  engineeringTargetComparison?:{target:number;actual:number|null;difference:number|null};
  residualSpectrum?:EllipsometryDataPoint[];
  projectImportWarnings?:string[];
  manualBspline?:{kk:boolean;resolutionEv:number;windows:import('../fitting/manualBspline').ManualSplineWindow[];globalStarts?:{n:number;k:number;cost:number;converged:boolean;status:string;iterations:number}[]};
  winningStartGroup?: PhysicalStartGroup;
  physicalCandidates?: {
    modelId:string;startGroup:PhysicalStartGroup;rawMse:number;weightedMse:number;
    thicknessNm:number;converged:boolean;status:ConvergenceStatus;iterations?:number;actualIterations?:number;
    runs?:{stage:'multi-start'|'polish';startIndex:number;n:number;iterations:number;maxIterations:number;converged:boolean;status:ConvergenceStatus;ftol:number;xtol:number;gtol:number}[];
  }[];
}

export interface FittingResult extends TransparentDisclosure, AutomaticPipelineDisclosure {
  targetMseUnit?:string;
  materialRangeWarnings?:string[];
  fitObjective?: 'ncs'|'psiDelta';
  objectiveDefaulted?:boolean;
  manualMse?:import('../fitting/measurementObjective').ManualMse;
  bandMse?:ReturnType<typeof import('../fitting/measurementObjective').bandMse>;
  thresholdDecisions?:{name:string;rawValue:number;ncsValue:number;rawThreshold:number;ncsThreshold:number;psiDelta:boolean;ncs:boolean}[];
  mainResultSource?: 'physical';
  execution?: AutomaticExecution;
  genOsc?:import('../fitting/genOscWorkflow').GenOscResult;
  genOscByModel?:import('../fitting/genOscWorkflow').GenOscResult[];
  substrateOxide?:SubstrateOxideInfo;
  underdetermined?: boolean;
  freeFormUnderdetermined?: boolean;
  fitAdequacy?: import('../fitting/freeFormOptics').FitAdequacy;
  fitAdequacyWarning?:string;
  freeFormFitAdequacy?: import('../fitting/freeFormOptics').FitAdequacy;
  freeFormFitAdequacyWarning?:string;
  freeFormWarning?:string;
  freeFormOrigin?:import('../fitting/freeFormRefine').FreeFormOrigin;
  freeFormRefinement?:import('../fitting/freeFormRefine').FreeFormRefinement;
  /** Legacy B-spline path only: snapshot from which the free-form comparison can be computed on demand. */
  freeFormComparisonContext?:import('../fitting/freeFormComparison').FreeFormComparisonContext;
  freeFormOpticalConstants?: import('../fitting/freeFormOptics').OpticalConstantPoint[];
  finalOpticalConstants?: import('../fitting/freeFormOptics').OpticalConstantPoint[];
  freeFormStatistics?: FitStatistics;
  freeFormModel?: {primaryLayerIndex:number;layers:Layer[];variables:import('../fitting/optimizer').OptimizationVariable[];lambdaN:number;lambdaK:number};
  freeFormCoefficientBounds?: {id:string;value:number;min:number;max:number;boundaryHit:boolean}[];
  opticalModelComparison?: import('../fitting/freeFormOptics').OpticalModelComparison;
  initialization?: PeakInitialization;
  statistics?: FitStatistics;
  convergenceStatus?: ConvergenceStatus;
  improved?: boolean;
  mseWoollam?: number;
  reducedChiSquare?: number;
  chiSquare?: number;
  dof?: number;
  weightingMode?: 'sigma'|'uniform'|'psi_dominant';
  weightingWarning?: string;
  converged?: boolean;
  perAoiMseWoollam?: Record<number,number>;
  status:
    | 'idle'
    | 'running'
    | 'converged'
    | 'stopped'
    | 'failed'
    | 'max_iter'
    /** @deprecated Compatibility only; use fitAdequacy for assessment. */
    | 'target_achieved'
    /** @deprecated Compatibility only; use fitAdequacy for assessment. */
    | 'target_not_achieved'
    | 'not_converged';
  iterations: number;
  initialMse: number;
  finalMse: number; // Raw MSE
  initialRmse: number;
  finalRmse: number;
  rawMse?: number;
  rawRmse?: number;
  psiRmse?: number;
  deltaRmse?: number;
  weightedMse?: number;
  /** @deprecated Legacy compatibility field; not a fit-adequacy criterion. */
  targetMse?: number;
  /** @deprecated Legacy compatibility field; not a fit-adequacy criterion. */
  targetAchieved?: boolean;
  aic?: number;
  bic?: number;
  numParameters?: number;
  isOverfitting?: boolean;
  largestResidualRegion?: string;
  possibleCauses?: string[];
  executionTimeMs: number;
  parameters: FittedParameterResult[];
  message: string;
  fittingMode?: 'single_aoi' | 'multi_aoi';
  selectedAois?: number[];
  perAoiMse?: Record<number, number>;
  bsplineDiagnostic?: {
    method?: 'm1_v3'|'manual';
    rangeExpansionHistory?: import('../fitting/splineRefinement').SplineStageResult[];
    skipped?: boolean;
    warning?: string;
    sourceModel?: string;
    rawMse: number;
    rawRmse: number;
    psiRmse: number;
    deltaRmse: number;
    regularizationPenalty?: number;
    weightedRegularizationPenalty?:number;
    weightedTotalObjective?:number;
    smoothN?: number;
    smoothK?: number;
    totalObjective?: number;
    activeKnots?: number;
    knotRefinementHistory?: import('../fitting/splineRefinement').SplineStageResult[];
  };
  multiStartSummary?: {
    totalStarts: number;
    validStarts: number;
    bestStartIndex: number;
    bestRawMse: number;
    bestMseWoollam?: number;
  };
  physicalModelMismatch?: boolean;
  freshCalculationVerified?: boolean;
}

export interface VisualizationSettings {
  showExperimental: boolean;
  showCalculated: boolean;
  showResiduals: boolean;
  selectedAoi: number | 'all';
  activeTab: 'psi' | 'delta' | 'both' | 'residuals';
  zoomState?: {
    xMin: number;
    xMax: number;
    yMin: number;
    yMax: number;
  };
}

export interface EllipsometryProject {
  /** The step-by-step manual fit (src/autofit/manualFit.ts): step results, the mixed oscillator table and the saved candidates. */
  manualFit?:import('../autofit/manualFit').ManualFitState;
  manualWorkflow?:import('../fitting/manualStages').ManualStageState&{stage:number;candidates:import('../fitting/expertWorkflow').ExpertCandidate[]};
  importWarnings?:string[];
  automaticPartialResults?:{message:string;completedResults:unknown;numericalFailures?:unknown};
  mainResultSource?:'physical';
  automaticFit?: {execution?:AutomaticExecution;result:FittingResult;invalidation?:{changedAt:string;reasons:string[]}};
  deltaConventionVersion?: number; // 2: standard measured/instrument Delta convention
  expert?: import('../fitting/expertWorkflow').ExpertSession;
  id: string;
  name: string;
  version: string;
  createdAt: string;
  updatedAt: string;
  description: string;
  sampleStructure?: 'single_layer' | 'multi_layer';
  ambient: Ambient;
  layers: Layer[];
  substrate: Substrate;
  experimentData: ExperimentDataset | null;
  fittingConfig: FittingConfig;
  /** Auto-fit page settings; absent = defaults. */
  autoFit?: Partial<AutoFitSettings>;
  fittingResult: FittingResult | null;
  visualizationSettings: VisualizationSettings;
}

export interface AutomaticStartingRange {
  source:'automatic'|'configured'|'fallback';
  requested?:[number|undefined,number|undefined];
  effective?:[number,number];
  warning?:string;
}
export interface AutomaticExecution {
  startedAt:string;completedAt?:string;buildCommit:string;
  fittingConfig:FittingConfig;selectedAois:number[];fitRangeNm:[number,number];
  startingRange:AutomaticStartingRange;
  ambient:Ambient;initialLayers:Layer[];substrate:Substrate;targetModelId:string;
  inputDataHash:{algorithm:'SHA-256';canonicalization:string;value:string};
  summary?:{thicknessNm:number[];rawMse:number;mseWoollam:number;mainResultSource:'physical'};
}
