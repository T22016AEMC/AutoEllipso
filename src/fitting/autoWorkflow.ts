import {workflowStages} from './workflowStages';
import {safeAutomaticStatistics,automaticStability} from './statistics';
import {HC_EV_NM} from '../models/base';
import {fitManualBspline,uniqueEnergySpectrum} from './manualBspline';
import {ManualBsplineModel} from '../models/manualBspline';
import {materialRangeWarnings} from '../solver/materialRanges';
import {measurementResidual,objectiveMetrics,objectiveWeights,resolvedObjective,DEG2_TO_NCS,manualMse,bandMse,meetsTarget,targetMseUnit} from './measurementObjective';
import {diagnoseTransparentResidual} from './transparentResidual';
import {automaticStartingRange} from './automaticRange';
import {captureAutomaticExecution} from '../data/fitExecution';
import type {GenOscResult} from './genOscWorkflow';
import {describeSubstrateOxide} from '../solver/substrateOxide';
import {oxideThicknessVariable} from './oxideFit';
import {createBoundedLM,optimizePhysicalStart,PhysicalStartPool,StartPoolUnavailableError,startPoolSize,browserStartWorkerFactory,type PhysicalStartResult,type PhysicalStartTask,type StartWorkerFactory} from './multiStart';
import {chooseFreeFormOrigin,FreeFormRefinement} from './freeFormRefine';
import {runFreeFormLadder,freeFormSteps} from './freeFormLadder';
import {SPLINE_STAGES,effectiveSplineParameters,splineBic,continueSplineRefinement,bestSplineStage} from './splineRefinement';
import type {SplineStageResult} from './splineRefinement';
import type {PeakInitialization} from '../models/peakInitialization';
import { computeFitStatistics } from './statistics';
import {freeFormCurve,compareOpticalModels,assessFitAdequacy} from './freeFormOptics';
/**
 * AutoEllipso — Automated Spectroscopic Ellipsometry Thin-Film Fitting and Optical Constant Extraction
 *
 * Fixed Scientific Fitting Pipeline:
 *   Experimental Ψ / Δ
 *          ↓
 *   Data Validation & AOI Detection
 *          ↓
 *   Cauchy 0-point (Transparent region baseline n(λ) and initial thickness basin)
 *          ↓
 *   B-spline M1 range expansion + V3 energy-uniform control points (original cubic basis and knot ladder)
 *          ↓
 *   B-spline Diagnostic (Raw MSE, Regularization Penalty, Total Objective, RMSE, Psi RMSE, Delta RMSE)
 *          ↓
 *   Gen-Osc n/k parameterization of each selected registry model
 *          ↓
 *   Physical A/B starts (Gen-Osc / original peak detection), each retaining global search and multi-start
 *          ↓
 *   Physical Constraints (n >= 1, k >= 0, d > 0, E0 > Eg, etc.)
 *          ↓
 *   Effective Global Thickness Search (Multi-basin discovery + local index-thickness relaxation)
 *          ↓
 *   True Multi-Start Joint Optimization (>= 20 independent starts perturbing thickness + all oscillator params)
 *          ↓
 *   Fresh Forward Recalculation (rp/rs -> Ψcalc/Δcalc -> Final Raw MSE verification)
 *          ↓
 *   Export
 */

import { normalizeDeltaDeg } from '../solver/ellipsometricAngles';
import {
  Ambient,
  Layer,
  Substrate,
  EllipsometryDataPoint,
  FittingConfig,
  FittingResult,
  PhysicalStartGroup,
  FittedParameterResult,
  ParameterValue,
} from '../types/ellipsometry';
import { modelRegistry } from '../modelRegistry/registry';
import { calculateSpectrum, calculatePoint } from '../solver/calculator';
import {
  computeResidualMetrics as legacyMetrics,
  computeMultiAoiResidualMetrics,
  residualWeights as legacyWeights,
  circularDifferenceDeg,
  findLargestResidualRegion,
} from './residual';
import { ConvergenceStatus, FIT_NUMERICS } from './numerics';
import { optimizeBoundedLM as runBoundedLM, OptimizationVariable } from './optimizer';
import {
  evaluateAdaptiveSpline,
  computeBsplineSmoothness,
} from '../models/bspline';

export type WorkflowStage =
  | 'idle'
  | 'validating_data'
  | 'stage1_cauchy'
  | 'stage2_bspline'
  | 'stage_bspline_diagnostic'
  | 'stage_gen_osc'
  | 'stage3_physicalizing'
  | 'stage_thickness_search'
  | 'stage4_multilayer_optimizing'
  | 'stage_multistart'
  | 'stage5_final_rebuild'
  | 'stage_free_form_refine'
  | 'completed'
  | 'failed';

export interface WorkflowProgress {
  stage: WorkflowStage;
  stageName: string;
  stepNumber: number;
  totalSteps: number;
  progressPercent: number;
  iteration: number;
  currentMse: number;
  currentRmse: number;
  bestMse: number;
  /** @deprecated Retained for progress-event compatibility only. */
  targetMse?: number;
  currentThickness: number;
  message: string;
  currentModelName?: string;
  oscillatorsCount?: number;
  maxOscillators?: number;
  bsplineKnots?: number;
  maxBsplineKnots?: number;
  multiStartRun?: number;
  totalMultiStartRuns?: number;
  currentParams?: { name: string; value: number }[];
}

export interface ModelComparisonResult {
  modelId: string;
  modelName: string;
  startGroup: PhysicalStartGroup;
  finalMse: number;
  finalRmse: number;
  psiRmse: number;
  deltaRmse: number;
  finalThickness: number;
  iterations: number;
  converged: boolean;
  fittedParameters: FittedParameterResult[];
}

export type KnotStageRecord = SplineStageResult;

export interface MultiStartRunRecord {
  startIndex: number;
  initialThickness: number;
  finalThickness: number;
  rawMse: number;
  initialParams: Record<string, number>;
  finalParams: Record<string, number>;
}

export interface PipelineAuditData {
  experimentalAois: number[];
  cauchy0Point: {
    parameters: Record<string, number>;
    thicknessNm: number;
    rawMse: number;
  };
  bspline: {
    method: 'm1_v3'|'manual';
    manualWindows?:import('./manualBspline').ManualSplineWindow[];
    curve?:{wavelength:number;n:number;k:number}[];
    rangeExpansionHistory: KnotStageRecord[];
    skipped?: boolean;
    warning?: string;
    sourceModel?: string;
    nodeWavelengths: number[];
    nodeCoefficients: Record<string, number>;
    thicknessNm: number;
    rawMse: number;
    regularizationPenalty: number;
    weightedRegularizationPenalty?:number;
    weightedTotalObjective?:number;
    smoothN: number;
    smoothK: number;
    totalObjective: number;
    rmse: number;
    psiRmse: number;
    deltaRmse: number;
    knotRefinementHistory: KnotStageRecord[];
  };
  winningStartGroup:PhysicalStartGroup;
  selectedPhysicalModel: string;
  physicalModelParameters: Record<string, number>;
  finalThicknessNm: number;
  rawMse: number;
  rawRmse: number;
  psiRmse: number;
  deltaRmse: number;
  perAoiMse: Record<number, number>;
  multiStartSummary: {
    totalStarts: number;
    validStarts: number;
    bestStartIndex: number;
    bestRawMse: number;
    bestMseWoollam?:number;
    runs: MultiStartRunRecord[];
  };
  physicalModelMismatch?: boolean;
  freshCalculationVerified?: boolean;
}

export interface AutoFitWorkflowOptions {
  ambient: Ambient;
  layers: Layer[];
  substrate: Substrate;
  points: EllipsometryDataPoint[];
  config: FittingConfig;
  targetModelId?: string;
  selectedAois?: number[];
  onProgress?: (progress: WorkflowProgress) => void;
  shouldStop?: () => boolean;
  /** Independent physical multi-starts run in a Worker pool when a factory exists (browser default) and are
   *  otherwise run one after another in-process. Overrides are for tests. */
  physicalStartWorkers?: {factory?: StartWorkerFactory; hardwareConcurrency?: number};
}

export interface AutoFitWorkflowOutput {
  updatedLayers: Layer[];
  updatedSubstrate: Substrate;
  updatedPoints: EllipsometryDataPoint[];
  fittingResult: FittingResult;
  finalThickness: number;
  finalOpticalConstants: { wavelength: number; n: number; k: number }[];
  modelComparisons?: ModelComparisonResult[];
  workflowLog: string[];
  pipelineData: PipelineAuditData;
}

/**
 * Validates experimental data before starting fitting
 */
export function validateExperimentalData(
  points: EllipsometryDataPoint[],
  userPromptAoi?: number
): { isValid: boolean; errors: string[]; sanitizedPoints: EllipsometryDataPoint[]; aois: number[] } {
  const errors: string[] = [];
  if (!points || points.length === 0) {
    return { isValid: false, errors: ['資料庫為空，請先匯入實驗光譜資料 (Import Experimental Data)'], sanitizedPoints: [], aois: [] };
  }

  const sanitized: EllipsometryDataPoint[] = [];
  const seenWavelengthAoi = new Set<string>();

  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    let aoi = pt.aoi;
    if (aoi === undefined || isNaN(aoi) || aoi <= 0 || aoi >= 90) {
      if (userPromptAoi && userPromptAoi > 0 && userPromptAoi < 90) {
        aoi = userPromptAoi;
      } else {
        errors.push(`第 ${i + 1} 筆資料之入射角 AOI 缺失或不合法 (${aoi}°)。必須為 0° ~ 90°。`);
        break;
      }
    }

    if (isNaN(pt.wavelength) || pt.wavelength <= 0 || !isFinite(pt.wavelength)) {
      errors.push(`第 ${i + 1} 筆資料之波長無效或為空 (${pt.wavelength})。`);
      continue;
    }

    if (isNaN(pt.psiExp) || !isFinite(pt.psiExp) || pt.psiExp < 0 || pt.psiExp > 90) {
      errors.push(`第 ${i + 1} 筆資料之 Psi (Ψ) 超出物理範圍 [0°, 90°]: ${pt.psiExp}`);
      continue;
    }

    if (isNaN(pt.deltaExp) || !isFinite(pt.deltaExp)) {
      errors.push(`第 ${i + 1} 筆資料之 Delta (Δ) 為無效數值 (NaN/Inf)。`);
      continue;
    }

    const key = `${pt.wavelength}_${aoi}`;
    if (seenWavelengthAoi.has(key)) {
      continue;
    }
    seenWavelengthAoi.add(key);

    const normDelta = normalizeDeltaDeg(pt.deltaExp);

    sanitized.push({
      ...pt,
      aoi,
      deltaExp: normDelta,
    });
  }

  const detectedAois = Array.from(new Set(sanitized.map((p) => p.aoi))).sort((a, b) => a - b);

  if (detectedAois.length === 0) {
    errors.push('未能偵測到任何有效的入射角 AOI (Angle of Incidence)。');
  }

  return {
    isValid: errors.length === 0 && sanitized.length > 0,
    errors,
    sanitizedPoints: sanitized,
    aois: detectedAois,
  };
}

/**
 * Helper to compute individual Psi RMSE and Delta RMSE from evaluated points
 */
function computePsiDeltaRmse(evaluatedPoints: EllipsometryDataPoint[]): { psiRmse: number; deltaRmse: number } {
  if (!evaluatedPoints || evaluatedPoints.length === 0) {
    return { psiRmse: 0, deltaRmse: 0 };
  }
  let sumPsiSq = 0;
  let sumDeltaSq = 0;
  let count = 0;
  for (const pt of evaluatedPoints) {
    if (pt.psiCalc === undefined || pt.deltaCalc === undefined) continue;
    const pRes = pt.psiCalc - pt.psiExp;
    const dRes = circularDifferenceDeg(pt.deltaCalc, pt.deltaExp);
    sumPsiSq += pRes * pRes;
    sumDeltaSq += dRes * dRes;
    count++;
  }
  if (count === 0) return { psiRmse: 0, deltaRmse: 0 };
  return {
    psiRmse: Math.sqrt(sumPsiSq / count),
    deltaRmse: Math.sqrt(sumDeltaSq / count),
  };
}

/**
 * Generate a decimated subset of points for fast exploratory scanning while preserving spectral coverage
 */
function getSubsampledPoints(points: EllipsometryDataPoint[], maxCount: number = 32): EllipsometryDataPoint[] {
  if (points.length <= maxCount) return points;
  const step = Math.max(1, Math.floor(points.length / maxCount));
  const result: EllipsometryDataPoint[] = [];
  for (let i = 0; i < points.length; i += step) {
    result.push(points[i]);
  }
  if (result[result.length - 1] !== points[points.length - 1]) {
    result.push(points[points.length - 1]);
  }
  return result;
}

/**
 * Construct a distinct, physically self-consistent parameter set for Multi-Start #startIdx
 * Every start independently initializes and perturbs:
 *   eps_inf, oscillator amplitude (A), center energy (E0), broadening (sigma/gamma/C), bandgap (Eg),
 *   and 2nd/3rd oscillators (A2/E02/sigma2, A3/E03/sigma3) when enabled.
 */
function buildPerturbedPhysicalStartParams(
  modelId: string,
  baseParams: Record<string, ParameterValue>,
  bsplineSpectrum: { wavelength: number; n: number; k: number }[],
  startIdx: number,
  activeOscillatorCount: number
): Record<string, ParameterValue> {
  const params: Record<string, ParameterValue> = JSON.parse(JSON.stringify(baseParams));
  const modelDef = modelRegistry.get(modelId);
  if (!modelDef || bsplineSpectrum.length === 0) return params;

  const sorted = [...bsplineSpectrum].sort((a, b) => a.wavelength - b.wavelength);
  const minWl = sorted[0].wavelength;
  const maxEnergyEv = 1239.84 / Math.max(120, minWl);

  // Compute target eps1, eps2 at sampled wavelengths for fast least-squares amplitude/eps_inf matching
  const sampleStep = Math.max(1, Math.floor(sorted.length / 16));
  const sampled = sorted.filter((_, idx) => idx % sampleStep === 0);

  const clampAndSet = (key: string, val: number, fit?: boolean) => {
    if (!params[key]) return;
    const c = Math.max(params[key].min, Math.min(params[key].max, val));
    params[key].current = c;
    if (fit !== undefined) params[key].fit = fit;
  };

  // Helper to solve linear least squares for (eps_inf, A) given candidate shape parameters
  const matchBaseline = (
    shapeRecord: Record<string, number>,
    ampKey: string,
    ampPerturbFactor: number,
    epsInfDelta: number
  ) => {
    let s11 = sampled.length;
    let s12 = 0;
    let s22 = 0;
    let rhs1 = 0;
    let rhs2 = 0;
    const b1Arr: number[] = [];

    for (const pt of sampled) {
      const unitRec = { ...shapeRecord, eps_inf: 1.0, [ampKey]: 1.0, A2: 0, A3: 0 };
      const eps = modelDef.calculateEpsilon(pt.wavelength, unitRec);
      const b1 = eps.eps1 - 1.0;
      const b2 = eps.eps2;
      b1Arr.push(b1);
      const t1 = pt.n * pt.n - pt.k * pt.k;
      const t2 = 2 * pt.n * pt.k;
      s12 += b1;
      s22 += b1 * b1 + 2.5 * b2 * b2;
      rhs1 += t1;
      rhs2 += b1 * t1 + 2.5 * b2 * t2;
    }

    const det = s11 * s22 - s12 * s12;
    let estA = params[ampKey]?.current ?? 5.0;
    if (Math.abs(det) > 1e-9) {
      estA = (s11 * rhs2 - s12 * rhs1) / det;
    }
    const minA = params[ampKey]?.min ?? 0.05;
    const maxA = params[ampKey]?.max ?? 100.0;
    estA = Math.max(minA, Math.min(maxA, estA * ampPerturbFactor));

    const meanEps1 =
      sampled.reduce((acc, pt, idx) => {
        const t1 = pt.n * pt.n - pt.k * pt.k;
        return acc + (t1 - estA * b1Arr[idx]);
      }, 0) / sampled.length;

    const minEps = params['eps_inf']?.min ?? 1.0;
    const maxEps = params['eps_inf']?.max ?? 15.0;
    const estEpsInf = Math.max(minEps, Math.min(maxEps, meanEps1 + epsInfDelta));

    return { epsInf: estEpsInf, A: estA };
  };

  // Start 0 uses the exact B-spline feature-extracted parameters
  if (startIdx === 0) {
    return params;
  }

  // Deterministic multi-dimensional perturbation sequences for starts 1..25+
  const e0OffsetsInBand = [-0.6, -0.35, -0.18, -0.08, 0.08, 0.2, 0.38, 0.65, -0.45, 0.5];
  const vuvPoles = [7.4, 8.1, 8.8, 9.4, 10.0, 10.6, 11.2, 11.8, 12.5, 13.2];
  const widthScales = [0.65, 0.8, 0.92, 1.08, 1.25, 1.45, 0.55, 1.65];
  const ampScales = [0.75, 0.88, 0.96, 1.05, 1.15, 1.3, 0.65, 1.4];
  const epsDeltas = [-0.25, -0.12, -0.05, 0.0, 0.06, 0.14, 0.25, -0.18];

  const wScale = widthScales[startIdx % widthScales.length];
  const aScale = ampScales[(startIdx * 3) % ampScales.length];
  const epsDelta = epsDeltas[(startIdx * 5) % epsDeltas.length];

  // Decide whether this start explores VUV dielectric pole or in-band absorption resonance
  const useVuvPole = startIdx % 5 !== 4;

  if (modelId === 'gaussian') {
    const baseE0 = baseParams['E0']?.current ?? 3.6;
    const baseSigma = baseParams['sigma']?.current ?? 0.55;

    const targetE0 = useVuvPole
      ? vuvPoles[startIdx % vuvPoles.length]
      : Math.max(1.0, Math.min(13.5, baseE0 + e0OffsetsInBand[startIdx % e0OffsetsInBand.length]));
    const targetSigma = useVuvPole
      ? Math.max(0.18, Math.min(1.2, 0.45 * wScale))
      : Math.max(0.1, Math.min(3.0, baseSigma * wScale));

    const matched = matchBaseline({ E0: targetE0, sigma: targetSigma }, 'A', aScale, epsDelta);
    clampAndSet('eps_inf', matched.epsInf, true);
    clampAndSet('A', matched.A, true);
    clampAndSet('E0', targetE0, true);
    clampAndSet('sigma', targetSigma, true);

    if (activeOscillatorCount >= 2) {
      const baseA2 = Math.max(0.3, (baseParams['A2']?.current || matched.A * 0.25) * aScale);
      const baseE02 = Math.min(14.5, targetE0 + (startIdx % 2 === 0 ? 1.4 : -1.1));
      const baseSigma2 = Math.max(0.15, targetSigma * (0.8 + 0.1 * (startIdx % 4)));
      clampAndSet('A2', baseA2, true);
      clampAndSet('E02', Math.max(1.0, baseE02), true);
      clampAndSet('sigma2', baseSigma2, true);
    } else {
      clampAndSet('A2', 0.0, false);
      if (params['E02']) params['E02'].fit = false;
      if (params['sigma2']) params['sigma2'].fit = false;
    }

    if (activeOscillatorCount >= 3) {
      const baseA3 = Math.max(0.2, (baseParams['A3']?.current || matched.A * 0.15) * wScale);
      const baseE03 = Math.min(14.8, targetE0 + 2.4);
      const baseSigma3 = Math.max(0.2, targetSigma * 1.1);
      clampAndSet('A3', baseA3, true);
      clampAndSet('E03', Math.max(1.2, baseE03), true);
      clampAndSet('sigma3', baseSigma3, true);
    } else {
      clampAndSet('A3', 0.0, false);
      if (params['E03']) params['E03'].fit = false;
      if (params['sigma3']) params['sigma3'].fit = false;
    }
  } else if (modelId === 'lorentz') {
    const baseE0 = baseParams['E0']?.current ?? 3.8;
    const baseGamma = baseParams['gamma']?.current ?? 0.45;

    const targetE0 = useVuvPole
      ? vuvPoles[startIdx % vuvPoles.length]
      : Math.max(1.0, Math.min(13.5, baseE0 + e0OffsetsInBand[startIdx % e0OffsetsInBand.length]));
    const targetGamma = useVuvPole
      ? Math.max(0.002, Math.min(0.15, 0.015 * wScale))
      : Math.max(0.05, Math.min(3.5, baseGamma * wScale));

    const matched = matchBaseline({ E0: targetE0, gamma: targetGamma }, 'A', aScale, epsDelta);
    clampAndSet('eps_inf', matched.epsInf, true);
    clampAndSet('A', matched.A, true);
    clampAndSet('E0', targetE0, true);
    clampAndSet('gamma', targetGamma, true);

    if (activeOscillatorCount >= 2) {
      clampAndSet('A2', Math.max(0.3, matched.A * 0.25 * aScale), true);
      clampAndSet('E02', Math.max(1.0, Math.min(14.5, targetE0 + 1.3)), true);
      clampAndSet('gamma2', Math.max(0.05, targetGamma * 1.1), true);
    } else {
      clampAndSet('A2', 0.0, false);
      if (params['E02']) params['E02'].fit = false;
      if (params['gamma2']) params['gamma2'].fit = false;
    }

    if (activeOscillatorCount >= 3) {
      clampAndSet('A3', Math.max(0.2, matched.A * 0.15 * wScale), true);
      clampAndSet('E03', Math.max(1.2, Math.min(14.8, targetE0 + 2.4)), true);
      clampAndSet('gamma3', Math.max(0.05, targetGamma * 1.2), true);
    } else {
      clampAndSet('A3', 0.0, false);
      if (params['E03']) params['E03'].fit = false;
      if (params['gamma3']) params['gamma3'].fit = false;
    }
  } else if (modelId === 'tauc_lorentz') {
    const baseE0 = baseParams['E0']?.current ?? 3.65;
    const baseC = baseParams['C']?.current ?? 1.5;
    const baseEg = baseParams['Eg']?.current ?? 3.1;

    const egOffsets = [-0.35, -0.18, -0.08, 0.0, 0.08, 0.18, 0.35];
    const targetEg = useVuvPole
      ? Math.max(6.5, maxEnergyEv + 0.2 + 0.3 * (startIdx % 5))
      : Math.max(0.4, Math.min(8.5, baseEg + egOffsets[startIdx % egOffsets.length]));
    const targetE0 = useVuvPole
      ? Math.max(targetEg + 1.2, vuvPoles[startIdx % vuvPoles.length])
      : Math.max(targetEg + 0.25, Math.min(13.5, baseE0 + e0OffsetsInBand[startIdx % e0OffsetsInBand.length]));
    const targetC = Math.max(0.15, Math.min(4.5, baseC * wScale));

    const matched = matchBaseline({ E0: targetE0, C: targetC, Eg: targetEg }, 'A', aScale, epsDelta);
    clampAndSet('eps_inf', matched.epsInf, true);
    clampAndSet('A', matched.A, true);
    clampAndSet('E0', targetE0, true);
    clampAndSet('C', targetC, true);
    clampAndSet('Eg', targetEg, true);

    if (activeOscillatorCount >= 2) {
      clampAndSet('A2', Math.max(5.0, matched.A * 0.25 * aScale), true);
      clampAndSet('E02', Math.max(targetEg + 0.4, Math.min(14.5, targetE0 + 1.3)), true);
      clampAndSet('C2', Math.max(0.2, targetC * 1.1), true);
    } else {
      clampAndSet('A2', 0.0, false);
      if (params['E02']) params['E02'].fit = false;
      if (params['C2']) params['C2'].fit = false;
    }

    if (activeOscillatorCount >= 3) {
      clampAndSet('A3', Math.max(5.0, matched.A * 0.15 * wScale), true);
      clampAndSet('E03', Math.max(targetEg + 0.6, Math.min(14.8, targetE0 + 2.4)), true);
      clampAndSet('C3', Math.max(0.2, targetC * 1.2), true);
    } else {
      clampAndSet('A3', 0.0, false);
      if (params['E03']) params['E03'].fit = false;
      if (params['C3']) params['C3'].fit = false;
    }
  } else if (modelId === 'drude') {
    const baseEps = baseParams['eps_inf']?.current ?? 2.2;
    const baseWp = baseParams['wp']?.current ?? 1.5;
    const baseGamma = baseParams['gamma']?.current ?? 0.25;
    clampAndSet('eps_inf', baseEps + epsDelta * 1.5, true);
    clampAndSet('wp', baseWp * aScale, true);
    clampAndSet('gamma', baseGamma * wScale, true);
  } else {
    // Generic perturbation for any other physical model
    for (const [k, p] of Object.entries(params)) {
      if (p.fit) {
        const span = p.max - p.min;
        const delta = ((startIdx % 7) - 3) * 0.04 * span;
        clampAndSet(k, p.current + delta, true);
      }
    }
  }

  return params;
}

/**
 * Execute AutoEllipso fitting workflow
 */
export function createWorkflowRuntime(options: AutoFitWorkflowOptions) {

 const counters={totalOptimizerIterations:0,bestProgressMse:Infinity,safeguardAutomatic:false};

  const {
    ambient,
    layers,
    substrate:inputSubstrate,
    points,
    config,
    targetModelId,
    selectedAois,
    onProgress,
    shouldStop,
    physicalStartWorkers,
  } = options;

  // 暫時換算，階段 3/5 依手冊重新檢討：25 (Cauchy rescue), 200 (B warning),
  // 1e-3 (fresh cost difference). targetMse uses manual MSE directly in NCS, no conversion.
  // NCS compares RSS/(3n) against c*threshold; ratios (.25), ΔBIC=10 and LM numerics stay unchanged.
  // The fresh cost-difference test is a heuristic: the residual bound does not bound differences of two costs.
  if(inputSubstrate.measured?.kind==='pseudo')throw new Error('逐角度 pseudo 基板已不支援（手冊p18）；請使用預設基板或實測裸晶圓 n/k 表。');
  const objective=resolvedObjective(config),useNcs=objective==='ncs',unit=useNcs?DEG2_TO_NCS:1;
  const computeResidualMetrics:typeof legacyMetrics=(p,w,ps,de,m)=>objectiveMetrics(p,w,ps,de,m,objective);
  const residualWeights:typeof legacyWeights=(p,c)=>objectiveWeights(p,c as FittingConfig,objective);
  const thresholdDecisions:NonNullable<FittingResult['thresholdDecisions']>=[];
  const recordThreshold=(name:string,rawValue:number,ncsValue:number,rawThreshold:number,less=false,inclusive=false)=>{
    const ncsThreshold=DEG2_TO_NCS*rawThreshold;
    thresholdDecisions.push({name,rawValue,ncsValue,rawThreshold,ncsThreshold,
      psiDelta:less?(inclusive?rawValue<=rawThreshold:rawValue<rawThreshold):rawValue>rawThreshold,ncs:less?(inclusive?ncsValue<=ncsThreshold:ncsValue<ncsThreshold):ncsValue>ncsThreshold});
  };
  const fitOxide=!!oxideThicknessVariable(inputSubstrate);
  const substrate=fitOxide?structuredClone(inputSubstrate):inputSubstrate;
  const oxideSeed=substrate.oxide?.thicknessNm;

  const numericalFailures:{stage:string;message:string}[]=[];
  const optimizeBoundedLM:typeof runBoundedLM=createBoundedLM({useNcs,numericalSafety:()=>counters.safeguardAutomatic,fitOxide,substrate});
  const logs: string[] = [];
  const log = (msg: string) => {
    logs.push(`[${new Date().toISOString().substring(11, 19)}] ${msg}`);
  };

  // NCS target is the manual MSE (1000*sqrt(RSS/(3n-m))); psiDelta retains degree².
  // This is only a result comparison, never an optimizer stopping condition.
  const TARGET_MSE = config.bsplineMethod==='legacy'?(config.targetMse??10):10;
  if(!Number.isFinite(TARGET_MSE)||TARGET_MSE<0)throw new Error('targetMse 必須為有限非負數');
  const isAggressiveMode = config.fittingStrategy !== 'standard';
  const psiWeight = config.psiWeight ?? 1.0;
  const deltaWeight = config.deltaWeight ?? 1.0;

  if (layers.length === 0) {
    throw new Error('未定義任何薄膜層，請先新增至少一層薄膜 (At least 1 layer required)');
  }

  // Sample Structure: Default Single Layer (Ambient -> Film Layer -> Substrate)
  const isSingleLayerMode = (config.sampleStructure ?? 'single_layer') === 'single_layer';
  const workingLayers: Layer[] = isSingleLayerMode
    ? [JSON.parse(JSON.stringify(layers[0]))]
    : JSON.parse(JSON.stringify(layers));

  const primaryLayerIndex = 0;
  const primaryLayer = workingLayers[primaryLayerIndex];

  // Determine physical model (Cauchy and B-spline are fixed preprocessing stages, never the final physical model)
  const rawModelId = targetModelId || primaryLayer.modelId;
  if(rawModelId==='kk_bspline')throw new Error('KK ε₂ B-spline is available in Expert Mode; Automatic model selection is unchanged.');
  const isAutoSelection = rawModelId === 'auto';
  const selectedPhysicalModelId =
    !isAutoSelection && rawModelId && rawModelId !== 'bspline' && rawModelId !== 'cauchy'
      ? rawModelId
      : 'gaussian';

  log('========================================================================');
  log(`【AutoEllipso — 核心光學反演引擎啟動】`);
  log(`樣品結構模式: ${isSingleLayerMode ? 'Single Layer (單層膜薄膜反演，預設)' : 'Multi-Layer Stack (多層結構)'}`);
  log(`流程固定前處理: [Cauchy 0-point] → [Progressive Regularized B-spline n/k] → [B-spline Diagnostic]`);
  log(`目標物理模型: 【${isAutoSelection ? 'Automatic (多模型自動比對)' : selectedPhysicalModelId}】`);
  log(`擬合策略: ${isAggressiveMode ? 'Aggressive (強制擬合)' : 'Standard (標準擬合)'}`);
  log('========================================================================');

  // =========================================================================



const reportProgress = (p: Partial<WorkflowProgress>) => {
    if(p.currentMse!==undefined)counters.bestProgressMse=Math.min(counters.bestProgressMse,p.currentMse);
    onProgress?.({
      stage: p.stage ?? 'stage1_cauchy',
      stageName: p.stageName ?? '',
      stepNumber: p.stepNumber ?? 1,
      totalSteps: 8,
      progressPercent: p.progressPercent ?? Math.round(((p.stepNumber ?? 1) / 8) * 100),
      iteration: p.iteration ?? counters.totalOptimizerIterations,
      currentMse: p.currentMse ?? 0,
      currentRmse: p.currentRmse ?? 0,
      bestMse: p.bestMse ?? (Number.isFinite(counters.bestProgressMse)?counters.bestProgressMse:0),
      targetMse:config.bsplineMethod==='legacy'?TARGET_MSE:config.engineeringTargetMse,
      currentThickness: p.currentThickness ?? workingLayers[primaryLayerIndex].thickness,
      message: p.message ?? '',
      currentModelName: p.currentModelName ?? modelRegistry.get(workingLayers[primaryLayerIndex].modelId)?.name,
      oscillatorsCount: p.oscillatorsCount,
      maxOscillators: config.maxOscillators ?? 3,
      bsplineKnots: p.bsplineKnots,
      maxBsplineKnots: config.maxBsplineKnots ?? 40,
      multiStartRun: p.multiStartRun,
      totalMultiStartRuns: p.totalMultiStartRuns,
      currentParams: p.currentParams,
    });
  };
return {physicalStartWorkers,ambient,layers,inputSubstrate,points,config,targetModelId,selectedAois,onProgress,shouldStop,objective,useNcs,unit,computeResidualMetrics,residualWeights,thresholdDecisions,recordThreshold,fitOxide,substrate,oxideSeed,numericalFailures,optimizeBoundedLM,logs,log,TARGET_MSE,isAggressiveMode,psiWeight,deltaWeight,workingLayers,primaryLayerIndex,primaryLayer,rawModelId,isAutoSelection,selectedPhysicalModelId,reportProgress,counters};
}
export type WorkflowRuntime=ReturnType<typeof createWorkflowRuntime>;

export async function executeDataStage(runtime: WorkflowRuntime) {
let {ambient,layers,inputSubstrate,points,config,targetModelId,selectedAois,onProgress,shouldStop,unit,substrate,log,TARGET_MSE,workingLayers,primaryLayerIndex,primaryLayer,rawModelId,reportProgress,counters} = runtime;
// STEP 1: Data Validation & AOI Detection
  // =========================================================================
  if (shouldStop?.()) throw new Error('使用者中止擬合');

  const valResult = validateExperimentalData(points);
  if (!valResult.isValid) {
    throw new Error(`實驗資料校驗失敗: ${valResult.errors.join('; ')}`);
  }

  const datasetPoints = valResult.sanitizedPoints;
  const detectedAois = valResult.aois;
  const activeAois =
    selectedAois && selectedAois.length > 0
      ? selectedAois.filter((a) => detectedAois.includes(a))
      : detectedAois;

  const fitWlMin = config.fitWavelengthMin ?? Math.min(...datasetPoints.map((p) => p.wavelength));
  const fitWlMax = config.fitWavelengthMax ?? Math.max(...datasetPoints.map((p) => p.wavelength));

  const fittingPoints = datasetPoints.filter(
    (p) => activeAois.includes(p.aoi) && p.wavelength >= fitWlMin && p.wavelength <= fitWlMax
  );
  if(!Number.isFinite(fitWlMin)||!Number.isFinite(fitWlMax)||fitWlMin<=0||fitWlMin>=fitWlMax||fittingPoints.length<6)throw new Error('擬合範圍無效或少於6個量測點');
  for(const layer of workingLayers)if(layer.modelId==='bspline'&&layer.parameters._knot0===undefined) {
    for(const [id,current] of [['_fitWavelengthMin',fitWlMin],['_fitWavelengthMax',fitWlMax]] as const)
      layer.parameters[id]={id,name:id,unit:'nm',current,initial:current,min:current,max:current,fit:false};
  }
  const rangeWarnings=materialRangeWarnings(substrate,datasetPoints);
  rangeWarnings.forEach(w=>log('⚠ '+w));
  // Preflight every point: final forward/export evaluates all imported points, not only fit points.
  if(substrate.measured)for(const p of datasetPoints)calculatePoint(ambient,workingLayers,substrate,p.wavelength,p.aoi);
  const startingRange=automaticStartingRange(config,fittingPoints,fitWlMin,fitWlMax);
  const execution=await captureAutomaticExecution({ambient,layers,substrate:inputSubstrate,points,config,targetModelId:rawModelId,
    selectedAois:activeAois,fitRangeNm:[fitWlMin,fitWlMax],startingRange});
  if(startingRange.warning)log('⚠ '+startingRange.warning);
  const fastScanPoints = getSubsampledPoints(fittingPoints, 28);

  const tMin = Math.max(0.1, config.minThickness ?? primaryLayer.thicknessMin ?? 0.1);
  const tMax = Math.min(5000.0, config.maxThickness ?? primaryLayer.thicknessMax ?? 5000.0);






  reportProgress({
    stage: 'validating_data',
    stageName: 'Data Validation & AOI Detection',
    stepNumber: 1,
    progressPercent: 8,
    message: `[1/8] 驗證實驗光譜：涵蓋 ${fitWlMin.toFixed(0)}~${fitWlMax.toFixed(0)} nm，AOI: ${activeAois.map((a) => `${a}°`).join(', ')}...`,
  });

  // =========================================================================

return {datasetPoints,detectedAois,activeAois,fitWlMin,fitWlMax,fittingPoints,rangeWarnings,startingRange,execution,fastScanPoints,tMin,tMax};
}
export type DataStageOutput=Awaited<ReturnType<typeof executeDataStage>>;

export async function executeCoarseStage(runtime: WorkflowRuntime,data: DataStageOutput) {
let {ambient,config,shouldStop,computeResidualMetrics,substrate,log,psiWeight,deltaWeight,workingLayers,primaryLayerIndex,primaryLayer,reportProgress,counters} = runtime;
let {fitWlMin,fitWlMax,fittingPoints,startingRange,execution,fastScanPoints,tMin,tMax} = data;
// STEP 2: Cauchy 0-point Initialization (Transparent Region + Full Spectrum)
  // =========================================================================
  if (shouldStop?.()) throw new Error('使用者中止擬合');

  reportProgress({
    stage: 'stage1_cauchy',
    stageName: 'Cauchy 0-point Initialization',
    stepNumber: 2,
    progressPercent: 16,
    message: '[2/8] Cauchy 0-point 基準建立：搜尋透明區正常色散 n(λ) 與初始膜厚盆地...',
  });
  log('[2/8] Cauchy 0-point initialization: 建立透明區正常色散 baseline n(λ) 與初始厚度盆地');

  const cauchyLayers: Layer[] = JSON.parse(JSON.stringify(workingLayers));
  const cauchyParams = modelRegistry.createParameterSet('cauchy');
  cauchyLayers[primaryLayerIndex].modelId = 'cauchy';
  cauchyLayers[primaryLayerIndex].parameters = cauchyParams;
  cauchyLayers[primaryLayerIndex].thicknessFit = true;

  // Existing Stage 1 long-wavelength window; it does not classify or constrain the subsequent k curve.
  const longWavelengthThreshold = Math.max(420, fitWlMin + 0.4 * (fitWlMax - fitWlMin));
  const longWavelengthPoints = fittingPoints.filter((p) => p.wavelength >= longWavelengthThreshold);
  const cauchyScanPts = startingRange.source==='configured'
    ?fittingPoints.filter(p=>p.wavelength>=startingRange.effective![0]&&p.wavelength<=startingRange.effective![1])
    :longWavelengthPoints.length >= 6 ? longWavelengthPoints : fastScanPoints;
  if(startingRange.source!=='configured')execution.startingRange.effective=[Math.min(...cauchyScanPts.map(p=>p.wavelength)),Math.max(...cauchyScanPts.map(p=>p.wavelength))];
  const cauchyRefinementPoints=startingRange.source==='configured'?cauchyScanPts:fittingPoints;

  // 2D coarse scan over thickness and refractive index A so both low-n (SiO2 ~ 1.46) and high-n (TiO2 ~ 2.4) find their true basin
  const candidateAs = [1.45, 1.65, 1.95, 2.35];
  const maxCoarseT = Math.min(tMax, Math.max(300.0, primaryLayer.thickness * 2.5));
  const scanSteps = 45;

  let bestCauchyT = cauchyLayers[primaryLayerIndex].thickness;
  let bestCauchyA = 1.46;
  let bestCauchyB = 0.004;
  let lowestCoarseMse = Infinity;
  const scanResults:{thicknessNm:number;initialN:number;manualMse:number|null;rawMse:number}[]=[];

  // Also explicitly include the current layer thickness in the coarse scan
  const testThicknesses: number[] = [primaryLayer.thickness];
  for (let s = 0; s <= scanSteps; s++) {
    testThicknesses.push(tMin + (s / scanSteps) * (maxCoarseT - tMin));
  }

  for (const aVal of candidateAs) {
    const bVal = aVal > 2.0 ? 0.035 : 0.004;
    cauchyLayers[primaryLayerIndex].parameters['A'].current = aVal;
    cauchyLayers[primaryLayerIndex].parameters['B'].current = bVal;
    cauchyLayers[primaryLayerIndex].parameters['C'].current = 0.0001;
    for (const testT of testThicknesses) {
      cauchyLayers[primaryLayerIndex].thickness = testT;
      const calcPts = calculateSpectrum(ambient, cauchyLayers, substrate, cauchyScanPts);
      const m = computeResidualMetrics(calcPts, config.fitWeighting, psiWeight, deltaWeight, 2);
      scanResults.push({thicknessNm:testT,initialN:aVal,manualMse:manualMse(calcPts,2).mse,rawMse:m.rawMse});
      if (m.weightedMse < lowestCoarseMse) {
        lowestCoarseMse = m.weightedMse;
        bestCauchyT = testT;
        bestCauchyA = aVal;
        bestCauchyB = bVal;
      }
    }
  }


return {cauchyLayers,cauchyScanPts,cauchyRefinementPoints,bestCauchyT,bestCauchyA,bestCauchyB,scanResults};
}
export type CoarseStageOutput=Awaited<ReturnType<typeof executeCoarseStage>>;

export async function executeCauchyStage(runtime: WorkflowRuntime,data: DataStageOutput,coarse: CoarseStageOutput) {
let {ambient,config,shouldStop,objective,useNcs,unit,computeResidualMetrics,residualWeights,thresholdDecisions,recordThreshold,substrate,optimizeBoundedLM,log,psiWeight,deltaWeight,primaryLayerIndex,reportProgress,counters} = runtime;
let {fittingPoints,tMin,tMax} = data;
let {cauchyLayers,cauchyScanPts,cauchyRefinementPoints,bestCauchyT,bestCauchyA,bestCauchyB} = coarse;
// First optimize Cauchy on the long-wavelength normal-dispersion window (enforcing B >= 0)
  cauchyLayers[primaryLayerIndex].thickness = bestCauchyT;
  cauchyLayers[primaryLayerIndex].parameters['A'].current = bestCauchyA;
  cauchyLayers[primaryLayerIndex].parameters['B'].current = bestCauchyB;
  cauchyLayers[primaryLayerIndex].parameters['C'].current = 0.0001;

  const cauchyLongVars: OptimizationVariable[] = [
    { id: 'thickness', name: 'Thickness', value: bestCauchyT, min: tMin, max: tMax },
    { id: 'A', name: 'Cauchy A', value: bestCauchyA, min: 1.05, max: 3.5 },
    { id: 'B', name: 'Cauchy B', value: bestCauchyB, min: 0.0, max: 0.15 },
    { id: 'C', name: 'Cauchy C', value: 0.0001, min: -0.005, max: 0.05 },
  ];

  const cauchyLongOpt = await optimizeBoundedLM(
    cauchyLongVars,
    (params: number[]) => {
      cauchyLayers[primaryLayerIndex].thickness = params[0];
      cauchyLayers[primaryLayerIndex].parameters['A'].current = params[1];
      cauchyLayers[primaryLayerIndex].parameters['B'].current = params[2];
      cauchyLayers[primaryLayerIndex].parameters['C'].current = params[3];
      const residuals: number[] = [];
      for (const pt of cauchyScanPts) {
        const calc = calculatePoint(ambient, cauchyLayers, substrate, pt.wavelength, pt.aoi);
        residuals.push(...measurementResidual(calc.psiDeg,calc.deltaDeg,pt,objective));
      }
      return residuals;
    },
    { maxIterations: 25, tolerance: 1e-5, residualWeights:residualWeights(cauchyScanPts,config).weights, shouldStop }
  );
  counters.totalOptimizerIterations += cauchyLongOpt.iterations;

  // Next refine Cauchy on the full spectrum with normal dispersion (B >= 0)
  const cauchyFullVars: OptimizationVariable[] = [
    { id: 'thickness', name: 'Thickness', value: cauchyLongOpt.finalParams[0], min: tMin, max: tMax },
    { id: 'A', name: 'Cauchy A', value: cauchyLongOpt.finalParams[1], min: 1.05, max: 3.5 },
    { id: 'B', name: 'Cauchy B', value: cauchyLongOpt.finalParams[2], min: 0.0, max: 0.15 },
    { id: 'C', name: 'Cauchy C', value: cauchyLongOpt.finalParams[3], min: -0.005, max: 0.05 },
  ];

  const cauchyFullOpt = await optimizeBoundedLM(
    cauchyFullVars,
    (params: number[]) => {
      cauchyLayers[primaryLayerIndex].thickness = params[0];
      cauchyLayers[primaryLayerIndex].parameters['A'].current = params[1];
      cauchyLayers[primaryLayerIndex].parameters['B'].current = params[2];
      cauchyLayers[primaryLayerIndex].parameters['C'].current = params[3];
      const residuals: number[] = [];
      for (const pt of cauchyRefinementPoints) {
        const calc = calculatePoint(ambient, cauchyLayers, substrate, pt.wavelength, pt.aoi);
        residuals.push(...measurementResidual(calc.psiDeg,calc.deltaDeg,pt,objective));
      }
      return residuals;
    },
    {
      maxIterations: 25,
      residualWeights:residualWeights(cauchyRefinementPoints,config).weights,
      tolerance: 1e-5,
      shouldStop,
      onIteration: (iter, cost, _prev, _params, _raw, _reg, weightedCost) => {
        counters.totalOptimizerIterations++;
        reportProgress({
          stage: 'stage1_cauchy',
          stageName: 'Cauchy 0-point Initialization',
          stepNumber: 2,
          progressPercent: 16 + Math.min(8, iter * 0.35),
          currentMse: (useNcs?1000:1)*Math.sqrt(weightedCost!*(useNcs?3:2)*cauchyRefinementPoints.length/Math.max(1,(useNcs?3:2)*cauchyRefinementPoints.length-cauchyFullVars.length)),
          currentThickness: cauchyLayers[primaryLayerIndex].thickness,
          message: `[2/8] Cauchy 優化中: 膜厚 = ${cauchyLayers[primaryLayerIndex].thickness.toFixed(2)} nm, ${useNcs?'NCS mean squared residual':'Raw MSE'} = ${cost.toFixed(4)}`,
        });
      },
    }
  );

  // If full-spectrum Cauchy has large residual (strong UV absorption like TiO2), preserve long-wavelength normal-dispersion baseline
  const auditCauchy=(v:number[],pts=cauchyRefinementPoints)=>{const l=structuredClone(cauchyLayers);l[primaryLayerIndex].thickness=v[0];['A','B','C'].forEach((k,i)=>l[primaryLayerIndex].parameters[k].current=v[i+1]);return calculateSpectrum(ambient,l,substrate,pts);};
  const fullCauchyEval=auditCauchy(cauchyFullOpt.finalParams),longCauchyEval=auditCauchy(cauchyLongOpt.finalParams,cauchyScanPts);
  const fullCauchyNcs=manualMse(fullCauchyEval),longCauchyNcs=manualMse(longCauchyEval);
  recordThreshold('Cauchy full >25',legacyMetrics(fullCauchyEval).rawMse,manualMse(fullCauchyEval).rss/(3*fullCauchyEval.length),25);
  const useLongWlBaseline = cauchyFullOpt.finalRawMse > 25.0*unit && cauchyLongOpt.finalWeightedCost < cauchyFullOpt.finalWeightedCost * 0.25;
  const chosenCauchyParams = useLongWlBaseline ? cauchyLongOpt.finalParams : cauchyFullOpt.finalParams;

  thresholdDecisions.push({name:'Cauchy preserve long (combined)',rawValue:legacyMetrics(fullCauchyEval).rawMse,ncsValue:fullCauchyNcs.rss/(3*fullCauchyNcs.n),rawThreshold:25,ncsThreshold:25*DEG2_TO_NCS,
    psiDelta:legacyMetrics(fullCauchyEval).rawMse>25&&legacyMetrics(longCauchyEval,config.fitWeighting,psiWeight,deltaWeight).weightedMse<legacyMetrics(fullCauchyEval,config.fitWeighting,psiWeight,deltaWeight).weightedMse*.25,
    ncs:fullCauchyNcs.rss/(3*fullCauchyNcs.n)>25*DEG2_TO_NCS&&longCauchyNcs.rss/longCauchyNcs.n<fullCauchyNcs.rss/fullCauchyNcs.n*.25});
  const finalCauchyThickness = chosenCauchyParams[0];
  const finalCauchyA = chosenCauchyParams[1];
  const finalCauchyB = chosenCauchyParams[2];
  const finalCauchyC = chosenCauchyParams[3];

  cauchyLayers[primaryLayerIndex].thickness = finalCauchyThickness;
  cauchyLayers[primaryLayerIndex].parameters['A'].current = finalCauchyA;
  cauchyLayers[primaryLayerIndex].parameters['B'].current = finalCauchyB;
  cauchyLayers[primaryLayerIndex].parameters['C'].current = finalCauchyC;

  const cauchyEval = calculateSpectrum(ambient, cauchyLayers, substrate, fittingPoints);
  const cauchyMetrics = computeResidualMetrics(cauchyEval, config.fitWeighting, psiWeight, deltaWeight, cauchyFullVars.length);
  const cauchyFinalMse = cauchyMetrics.rawMse;

  log(
    `[2/8] Cauchy 0-point 完成: 膜厚 = ${finalCauchyThickness.toFixed(2)} nm, A = ${finalCauchyA.toFixed(4)}, B = ${finalCauchyB.toFixed(5)}, C = ${finalCauchyC.toFixed(6)}, Full Raw MSE = ${cauchyFinalMse.toFixed(4)}`
  );

  // =========================================================================

return {finalCauchyThickness,finalCauchyA,finalCauchyB,finalCauchyC,cauchyMetrics,cauchyFinalMse,cauchyLayers,cauchyEval};
}
export type CauchyStageOutput=Awaited<ReturnType<typeof executeCauchyStage>>;

export async function executeBsplineStage(runtime: WorkflowRuntime,data: DataStageOutput,coarse: CoarseStageOutput,cauchy: CauchyStageOutput) {
let {ambient,layers,points,config,shouldStop,objective,useNcs,unit,computeResidualMetrics,residualWeights,substrate,optimizeBoundedLM,log,psiWeight,deltaWeight,workingLayers,primaryLayerIndex,reportProgress,counters} = runtime;
let {fitWlMin,fitWlMax,fittingPoints,startingRange,tMin,tMax} = data;
let {cauchyLayers,cauchyScanPts} = coarse;
let {finalCauchyThickness,finalCauchyA,finalCauchyB,finalCauchyC,cauchyMetrics,cauchyFinalMse} = cauchy;
// STEP 3: Adaptive B-spline n/k with 2nd-Order Smoothness Regularization
  //         & Progressive Knot Refinement (Stage 1: 8 -> 12 -> 16 -> 20 -> 24 -> 32 -> 40 Knots)
  // =========================================================================
  if (shouldStop?.()) throw new Error('使用者中止擬合');

  const cauchyDef = modelRegistry.get('cauchy')!;
  const evalBaselineN = (w: number) =>
    cauchyDef.calculateN(w, { A: finalCauchyA, B: finalCauchyB, C: finalCauchyC });

  // M1 starts from the existing Cauchy result; Automatic no longer runs TL prefit.
  const bsplineInitialThickness = finalCauchyThickness;
  const rangeExpansionHistory: KnotStageRecord[] = [];
  // Progressive Knot Refinement Schedule: Stage 1 (8) -> Stage 2 (12) -> Stage 3 (16) -> Stage 4 (20)
  const maxAllowedKnots = Math.max(8, Math.min(40, config.maxBsplineKnots ?? config.knotCount ?? 40));
  const allKnotStages = [...SPLINE_STAGES];
  // Retain the validated scan's conversion and operation order for bitwise compatibility.
  const maxFitEnergy=1239.841984/fitWlMin;
  const cauchyWindowMaxEnergy=Math.min(maxFitEnergy,Math.max(...cauchyScanPts.map(p=>1239.841984/p.wavelength)));
  const expansionWindows=startingRange.source==='configured'
    ?[0,.25,.5,.75].map((fraction,i)=>({prefix:true,index:i-4,knots:8,fraction,
      lower:i===0?startingRange.effective![0]:startingRange.effective![0]===fitWlMin?fitWlMin:1239.841984/(1239.841984/startingRange.effective![0]+fraction*(maxFitEnergy-1239.841984/startingRange.effective![0])),
      upper:i===0?startingRange.effective![1]:startingRange.effective![1]===fitWlMax?fitWlMax:1239.841984/(1239.841984/startingRange.effective![1]+fraction*(1239.841984/fitWlMax-1239.841984/startingRange.effective![1]))})).filter(w=>w.lower>fitWlMin||w.upper<fitWlMax)
    :[0,.25,.5,.75].map((fraction,i)=>({prefix:true,index:i-4,knots:8,fraction,lower:1239.841984/(cauchyWindowMaxEnergy+fraction*(maxFitEnergy-cauchyWindowMaxEnergy)),upper:fitWlMax})).filter(w=>w.lower>fitWlMin);
  const manualMode=config.bsplineMethod!=='legacy';counters.safeguardAutomatic=manualMode;
  const splinePlan=manualMode?[]:[...expansionWindows,...allKnotStages.map((knots,index)=>({prefix:false,index,knots,fraction:1,lower:fitWlMin,upper:fitWlMax}))];

  // Regularization weights:
  //   regularizedObjective = rawMse + lambdaN * smoothN + lambdaK * smoothK
  const lambdaN = 0.25;
  const lambdaK = 0.6;
  let previousBic:number|undefined;
  let refinementStopped=false;

  let activeKnots: number[] = Array.from({length:8},(_,i)=>i===0?fitWlMin:i===7?fitWlMax:1/(1/fitWlMin+(1/fitWlMax-1/fitWlMin)*i/7));
  let activeNCoeffs: number[] = activeKnots.map((wl) =>
    evalBaselineN(wl)
  );
  let activeKCoeffs: number[] = activeKnots.map((wl) =>
    1e-3
  );
  let activeBsplineThickness = bsplineInitialThickness;
  let activeBsplineRawMse = cauchyFinalMse;
  let activeBsplineMseWoollam=cauchyMetrics.mseWoollam;
  let activeBsplineRegPenalty = 0;
  let activeWeightedRegPenalty=0;
  let activeBsplineSmoothN = 0;
  let activeBsplineSmoothK = 0;
  let activeBsplineTotalObj = cauchyMetrics.weightedMse;

  const knotRefinementHistory: KnotStageRecord[] = [];
  const bsplineLayers: Layer[] = JSON.parse(JSON.stringify(workingLayers));
  let bestSplineVariables: OptimizationVariable[] = [];
  let bestSplineResidual: (p:number[])=>number[] = ()=>[];
  let bestSplineRegularization: (p:number[])=>number[] = ()=>[];
  bsplineLayers[primaryLayerIndex].modelId = 'bspline';
  bsplineLayers[primaryLayerIndex].thicknessFit = true;

  for(let stepIndex=0;stepIndex<splinePlan.length;stepIndex++){
    const rangeStep=splinePlan[stepIndex],stageIdx=rangeStep.index,isExpansionWindow=rangeStep.prefix;
    const stageFittingPoints=fittingPoints.filter(p=>p.wavelength>=rangeStep.lower&&p.wavelength<=rangeStep.upper);
    if (shouldStop?.()) throw new Error('使用者中止擬合');

    const stageKnotCount = rangeStep.knots;
    // Conservative admission: all candidate coefficients may become interior during fitting.
    const candidateParameters=1+2*stageKnotCount;
    const skipReason=stageKnotCount>maxAllowedKnots?'Configured knot limit '+maxAllowedKnots:(!isExpansionWindow&&refinementStopped)?'BIC evidence improvement ≤ 10':candidateParameters>stageFittingPoints.length?
      'Candidate free parameter count '+candidateParameters+' exceeds half of '+(2*stageFittingPoints.length)+' data residuals':undefined;
    if(skipReason){(isExpansionWindow?rangeExpansionHistory:knotRefinementHistory).push({knots:stageKnotCount,skipped:true,skipReason,selected:false,elapsedMs:0});continue;}
    const stageStarted=performance.now();
    const stageKnots = Array.from({length:stageKnotCount},(_,i)=>i===0?rangeStep.lower:i===stageKnotCount-1?rangeStep.upper:1/(1/rangeStep.lower+(1/rangeStep.upper-1/rangeStep.lower)*i/(stageKnotCount-1)));

    // Interpolate initial N and K coefficients from previous stage spline (or baseline for Stage 1)
    let initNCoeffs: number[];
    let initKCoeffs: number[];
    if (stepIndex === 0) {
      initNCoeffs = stageKnots.map((wl) => (evalBaselineN(wl)));
      initKCoeffs = stageKnots.map((wl) => (1e-3));
    } else {
      initNCoeffs = stageKnots.map((wl) =>
        Math.max(1.0, evaluateAdaptiveSpline(Math.max(activeKnots[0],Math.min(activeKnots[activeKnots.length-1],wl)), activeKnots, activeNCoeffs))
      );
      initKCoeffs = stageKnots.map((wl) =>
        Math.max(1e-12, evaluateAdaptiveSpline(Math.max(activeKnots[0],Math.min(activeKnots[activeKnots.length-1],wl)), activeKnots, activeKCoeffs))
      );
    }



    reportProgress({
      stage: 'stage2_bspline',
      stageName: isExpansionWindow||stageIdx===0?`B-spline 範圍擴展 ${Math.round(rangeStep.fraction*100)}% (${stageKnotCount} 節點)`:`B-spline 能量節點階梯 (${stageKnotCount} 節點)`,
      stepNumber: 3,
      progressPercent: 26 + Math.min(19,stepIndex*2),
      bsplineKnots: stageKnotCount,
      currentMse: (useNcs?1000:1)*activeBsplineMseWoollam,
      currentThickness: activeBsplineThickness,
      message: `[3/8] B-spline M1/V3：範圍 ${rangeStep.lower.toFixed(1)}–${rangeStep.upper.toFixed(1)} nm，${stageKnotCount} 節點；膜厚與 n/k 聯立擬合...`,
    });

    // Build clean parameter dictionary containing ONLY active knots 0 .. stageKnotCount-1
    const stageParamDict: Record<string, ParameterValue> = {
      _knotCount: {
        id: '_knotCount',
        name: 'Active Knot Count',
        unit: '',
        current: stageKnotCount,
        initial: stageKnotCount,
        min: 4,
        max: 40,
        fit: false,
      },
    };

    stageKnots.forEach((w,i)=>stageParamDict[`_knot${i}`]={id:`_knot${i}`,name:'Knot',unit:'nm',current:w,initial:w,min:150,max:2500,fit:false});
    for(const [id,current] of [['_fitWavelengthMin',rangeStep.lower],['_fitWavelengthMax',rangeStep.upper]] as const)
      stageParamDict[id]={id,name:id,unit:'nm',current,initial:current,min:current,max:current,fit:false};
    const stageVars: OptimizationVariable[] = [
      { id: 'thickness', name: 'Thickness', value: activeBsplineThickness, min: tMin, max: tMax },
    ];

    for (let i = 0; i < stageKnotCount; i++) {
      const nInit = initNCoeffs[i];
      const nMin = Math.max(1.0, nInit - 0.8);
      const nMax = Math.min(5.5, nInit + 0.8);
      stageParamDict[`N${i}`] = {
        id: `N${i}`,
        name: `Refractive Index Node ${i + 1}`,
        symbol: `N_${i}`,
        unit: '',
        current: nInit,
        initial: nInit,
        min: nMin,
        max: nMax,
        fit: true,
      };
      stageVars.push({
        id: `N${i}`,
        name: `N${i}`,
        value: nInit,
        min: nMin,
        max: nMax,
      });
    }

    for (let i = 0; i < stageKnotCount; i++) {
      const kInit = initKCoeffs[i];
      const kMax = Math.min(3.5, Math.max(0.4, kInit + 1.2));
      stageParamDict[`K${i}`] = {
        id: `K${i}`,
        name: `Extinction Node ${i + 1}`,
        symbol: `K_${i}`,
        unit: '',
        current: kInit,
        initial: kInit,
        min: 0.0,
        max: kMax,
        fit: true,
      };
      stageVars.push({
        id: `K${i}`,
        name: `K${i}`,
        value: kInit,
        min: 0.0,
        max: kMax,
      });
    }

    bsplineLayers[primaryLayerIndex].parameters = stageParamDict;
    bsplineLayers[primaryLayerIndex].thickness = activeBsplineThickness;

    const mExpObs = Math.max(1, stageFittingPoints.length * (useNcs?3:2));
    const scaleN = Math.sqrt(mExpObs * lambdaN*unit);
    const scaleK = Math.sqrt(mExpObs * lambdaK*unit);

    const bsplineExpResidualFn = (params: number[]) => {
      bsplineLayers[primaryLayerIndex].thickness = params[0];
      bsplineLayers[primaryLayerIndex].parameters['_knotCount'].current = stageKnotCount;
      for (let i = 0; i < stageKnotCount; i++) {
        bsplineLayers[primaryLayerIndex].parameters[`N${i}`].current = params[1 + i];
        bsplineLayers[primaryLayerIndex].parameters[`K${i}`].current = params[1 + stageKnotCount + i];
      }
      const residuals: number[] = [];
      for (const pt of stageFittingPoints) {
        const calc = calculatePoint(ambient, bsplineLayers, substrate, pt.wavelength, pt.aoi);
        residuals.push(...measurementResidual(calc.psiDeg,calc.deltaDeg,pt,objective));
      }
      return residuals;
    };

    const bsplineRegResidualFn = (params: number[]) => {
      const nArr = params.slice(1, 1 + stageKnotCount);
      const kArr = params.slice(1 + stageKnotCount, 1 + 2 * stageKnotCount);
      const regResiduals: number[] = [];
      // Second-order smoothness: n(i+1) - 2*n(i) + n(i-1)
      for (let i = 1; i < stageKnotCount - 1; i++) {
        regResiduals.push(scaleN * (nArr[i + 1] - 2 * nArr[i] + nArr[i - 1]));
      }
      // Second-order smoothness: k(i+1) - 2*k(i) + k(i-1)
      for (let i = 1; i < stageKnotCount - 1; i++) {
        regResiduals.push(scaleK * (kArr[i + 1] - 2 * kArr[i] + kArr[i - 1]));
      }
      return regResiduals;
    };

    const stageOpt = await optimizeBoundedLM(stageVars, bsplineExpResidualFn, {
      residualWeights:residualWeights(stageFittingPoints,config).weights,
      maxIterations: 22,
      tolerance: 1e-5,
      regularizationResidualsFn: bsplineRegResidualFn,
      shouldStop,
      onIteration: (iter, rawMseVal, _prev, _params, _raw, regPenVal, weightedCost) => {
        counters.totalOptimizerIterations++;
        reportProgress({
          stage: 'stage2_bspline',
          stageName: isExpansionWindow||stageIdx===0?`B-spline 範圍擴展 ${Math.round(rangeStep.fraction*100)}% (${stageKnotCount} 節點)`:`B-spline 能量節點階梯 (${stageKnotCount} 節點)`,
          stepNumber: 3,
          progressPercent: 26 + Math.min(19,stepIndex*2+Math.min(1,iter*0.05)),
          bsplineKnots: stageKnotCount,
          currentMse: (useNcs?1000:1)*Math.sqrt(weightedCost!*(useNcs?3:2)*stageFittingPoints.length/Math.max(1,(useNcs?3:2)*stageFittingPoints.length-stageVars.length)),
          currentThickness: bsplineLayers[primaryLayerIndex].thickness,
          message: `[3/8] B-spline (${stageKnotCount} knots) #${iter}: d=${bsplineLayers[primaryLayerIndex].thickness.toFixed(2)} nm, ${useNcs?'NCS mean squared residual':'Raw MSE'}=${rawMseVal.toFixed(4)}, Reg=${(regPenVal ?? 0).toFixed(4)}`,
        });
      },
    });

    const stageT = stageOpt.finalParams[0];
    const stageN = stageOpt.finalParams.slice(1, 1 + stageKnotCount);
    const stageK = stageOpt.finalParams.slice(1 + stageKnotCount, 1 + 2 * stageKnotCount);

    bsplineLayers[primaryLayerIndex].thickness = stageT;
    for (let i = 0; i < stageKnotCount; i++) {
      bsplineLayers[primaryLayerIndex].parameters[`N${i}`].current = stageN[i];
      bsplineLayers[primaryLayerIndex].parameters[`K${i}`].current = stageK[i];
    }

    const stageEval = calculateSpectrum(ambient, bsplineLayers, substrate, stageFittingPoints);
    const stageEffectiveParameters=effectiveSplineParameters(stageVars,stageOpt.finalParams);
    const stageMetrics = computeResidualMetrics(stageEval, config.fitWeighting, psiWeight, deltaWeight, stageEffectiveParameters);
    const bic=splineBic((useNcs?3:2)*stageFittingPoints.length,stageEffectiveParameters,stageMetrics.chiSquare,
      useNcs?stageMetrics.chiSquare:stageMetrics.rawMse*2*stageFittingPoints.length,stageMetrics.weightingMode==='sigma');
    const deltaBic=previousBic===undefined?null:previousBic-bic;
    const stageRawMse = stageMetrics.rawMse;
    const smoothInfo = computeBsplineSmoothness(stageN, stageK, lambdaN, lambdaK);
    const stageRegPenalty = stageOpt.finalRegularizationPenalty;
    const stageTotalObj = stageMetrics.weightedMse + stageRegPenalty;

    (isExpansionWindow?rangeExpansionHistory:knotRefinementHistory).push({
      ...(startingRange.source==='configured'?{wavelengthRangeNm:[rangeStep.lower,rangeStep.upper] as [number,number]}:{}),
      knots: stageKnotCount,skipped:false,selected:false,elapsedMs:performance.now()-stageStarted,
      iterations:stageOpt.iterations,status:stageOpt.status,converged:stageOpt.converged,
      mseWoollam:stageMetrics.mseWoollam,reducedChiSquare:stageMetrics.reducedChiSquare,
      effectiveParameters:stageEffectiveParameters,bic,deltaBic,
      rawMse: stageRawMse,
      // Preserve the legacy Raw diagnostic contract; weighted fields are the optimized objective.
      regularizationPenalty: smoothInfo.regularizationPenalty,
      totalObjective: (stageRawMse+smoothInfo.regularizationPenalty),
      weightedRegularizationPenalty:stageRegPenalty,weightedTotalObjective:stageTotalObj,
      thicknessNm: stageT,
    });

    log(
      `[3/8] B-spline ${isExpansionWindow?'範圍擴展 '+Math.round(rangeStep.fraction*100)+'%':'Stage '+(stageIdx+1)} (${stageKnotCount} knots): d = ${stageT.toFixed(2)} nm, Raw MSE = ${stageRawMse.toFixed(4)}, Reg Penalty = ${stageRegPenalty.toFixed(4)}, Total Obj = ${stageTotalObj.toFixed(4)}`
    );

    if (isExpansionWindow || bestSplineStage(knotRefinementHistory) === knotRefinementHistory.length-1) {
      bestSplineVariables=structuredClone(stageVars);
      bestSplineResidual=bsplineExpResidualFn;
      bestSplineRegularization=bsplineRegResidualFn;
      activeKnots = stageKnots;
      activeNCoeffs = stageN;
      activeKCoeffs = stageK;
      activeBsplineThickness = stageT;
      activeBsplineRawMse = stageRawMse;
      activeBsplineMseWoollam=stageMetrics.mseWoollam;
      activeBsplineRegPenalty = smoothInfo.regularizationPenalty;
      activeWeightedRegPenalty=stageRegPenalty;
      activeBsplineSmoothN = smoothInfo.smoothN;
      activeBsplineSmoothK = smoothInfo.smoothK;
      activeBsplineTotalObj = stageTotalObj;
    }
    const keepRefining=continueSplineRefinement(previousBic,bic);
    log('[3/8] BIC='+bic+', ΔBIC='+deltaBic+', M_eff='+stageEffectiveParameters+
      (isExpansionWindow?'：擴展窗診斷，繼續至完整範圍':keepRefining?'：繼續加密':'：ΔBIC ≤ 10，停止加密'));
    if(!isExpansionWindow){previousBic=bic;refinementStopped=!keepRefining;}
  }
  const selectedStage=bestSplineStage(knotRefinementHistory);
  const freeFormWarning=!manualMode&&selectedStage<0
    ? `資料點數不足（${fittingPoints.length} 點），自由形式 n/k 已略過；其餘階段使用 Cauchy 結果繼續。`
    : undefined;
  if(selectedStage>=0)knotRefinementHistory[selectedStage].selected=true;
  else if(!manualMode)log('⚠ '+freeFormWarning);

  // Restore best B-spline state cleanly

  const finalBsplineParamDict: Record<string, ParameterValue> = {};
  const finalBsplineCoeffRecord: Record<string, number> = {};
  if(!manualMode&&!freeFormWarning) {
  for (let i = 0; i < activeKnots.length; i++) {
    finalBsplineCoeffRecord[`N${i}`] = activeNCoeffs[i];
    finalBsplineParamDict[`N${i}`] = {
      id: `N${i}`,
      name: `Refractive Index Node ${i + 1}`,
      symbol: `N_${i}`,
      unit: '',
      current: activeNCoeffs[i],
      initial: activeNCoeffs[i],
      min: 1.0,
      max: 5.5,
      fit: true,
    };
  }
  for (let i = 0; i < activeKnots.length; i++) {
    finalBsplineCoeffRecord[`K${i}`] = activeKCoeffs[i];
    finalBsplineParamDict[`K${i}`] = {
      id: `K${i}`,
      name: `Extinction Node ${i + 1}`,
      symbol: `K_${i}`,
      unit: '',
      current: activeKCoeffs[i],
      initial: activeKCoeffs[i],
      min: 0.0,
      max: 3.5,
      fit: true,
    };
  }

  finalBsplineParamDict._knotCount={id:'_knotCount',name:'Count',unit:'',current:activeKnots.length,initial:activeKnots.length,min:4,max:40,fit:false};
  activeKnots.forEach((w,i)=>finalBsplineParamDict[`_knot${i}`]={id:`_knot${i}`,name:'Knot',unit:'nm',current:w,initial:w,min:150,max:2500,fit:false});
  for(const [id,current] of [['_fitWavelengthMin',fitWlMin],['_fitWavelengthMax',fitWlMax]] as const)
    finalBsplineParamDict[id]={id,name:id,unit:'nm',current,initial:current,min:current,max:current,fit:false};
  bsplineLayers[primaryLayerIndex].parameters = finalBsplineParamDict;
  for(const variable of bestSplineVariables)if(variable.id!=='thickness') {
    finalBsplineParamDict[variable.id].min=variable.min;
    finalBsplineParamDict[variable.id].max=variable.max;
  }
  bsplineLayers[primaryLayerIndex].thickness = activeBsplineThickness;
  } else if(!manualMode) {
    // No admissible spline was fitted: hand the actual Cauchy model to physical initialization.
    bsplineLayers[primaryLayerIndex]=structuredClone(cauchyLayers[primaryLayerIndex]);
    activeBsplineThickness=finalCauchyThickness;
    activeKnots=[];
  }
  const manualFit=manualMode?await fitManualBspline({ambient,layers:workingLayers,substrate,points:fittingPoints,config,primaryLayerIndex,
    baseline:w=>cauchyDef.calculate(w,{A:finalCauchyA,B:finalCauchyB,C:finalCauchyC,k0:0}),thicknessNm:finalCauchyThickness,thicknessBounds:{min:tMin,max:tMax},startingRange,
    automaticRange:[Math.min(...cauchyScanPts.map(p=>p.wavelength)),Math.max(...cauchyScanPts.map(p=>p.wavelength))],shouldStop,
    onWindow:r=>{rangeExpansionHistory.push({knots:r.knots,wavelengthRangeNm:r.wavelengthRangeNm,skipped:false,selected:true,elapsedMs:r.elapsedMs,iterations:r.iterations,status:r.status,converged:r.converged,thicknessNm:r.thicknessNm,mseWoollam:(r.manualMse.mse??0)/1000,regularizationPenalty:0});
      reportProgress({stage:'stage2_bspline',stageName:'B-spline（手冊方法，ε／KK）',stepNumber:3,progressPercent:26+Math.min(16,rangeExpansionHistory.length),bsplineKnots:r.knots,maxBsplineKnots:r.knots,currentMse:r.manualMse.mse??0,currentThickness:r.thicknessNm,message:`ε B-spline ${r.wavelengthRangeNm.map(v=>v.toFixed(1)).join('–')} nm；${r.knots} 節點；${r.converged?'收斂':'未收斂'} ${r.status}，${r.iterations} 次`});}}):undefined;
  if(manualFit){bsplineLayers[primaryLayerIndex]=manualFit.layer;activeKnots=manualFit.coreEnergy.map(E=>HC_EV_NM/E).reverse();activeNCoeffs=activeKnots.map(w=>ManualBsplineModel.calculate(w,Object.fromEntries(Object.entries(manualFit.layer.parameters).map(([k,v])=>[k,v.current]))).n);activeKCoeffs=activeKnots.map(w=>ManualBsplineModel.calculate(w,Object.fromEntries(Object.entries(manualFit.layer.parameters).map(([k,v])=>[k,v.current]))).k);
    activeBsplineThickness=manualFit.layer.thickness;activeBsplineRawMse=manualFit.metrics.rawMse;activeBsplineMseWoollam=manualFit.metrics.mseWoollam;activeBsplineTotalObj=manualFit.metrics.weightedMse;
    bestSplineVariables=manualFit.variables;bestSplineResidual=manualFit.residual;Object.assign(finalBsplineParamDict,manualFit.layer.parameters);Object.assign(finalBsplineCoeffRecord,Object.fromEntries(Object.entries(manualFit.layer.parameters).map(([k,v])=>[k,v.current])));}
  const finalBsplineThickness = activeBsplineThickness;
  const splineVector=manualFit?manualFit.params:[finalBsplineThickness,...activeNCoeffs,...activeKCoeffs];
  let freeFormStatistics=manualFit?manualFit.statistics:freeFormWarning?undefined:computeFitStatistics(bestSplineVariables.map(v=>({...v,splineCoefficient:/^[NK]\d+$/.test(v.id)})),
    splineVector,bestSplineResidual,{...(useNcs?{isAngularResidual:()=>false}:{}),weights:residualWeights(fittingPoints,config).weights,regularizationResidualsFn:bestSplineRegularization});
  let freeFormModel=freeFormWarning?undefined:{primaryLayerIndex,layers:structuredClone(bsplineLayers),
    variables:bestSplineVariables.map((v,i)=>({...v,value:splineVector[i]})),lambdaN:manualMode?0:lambdaN*unit,lambdaK:manualMode?0:lambdaK*unit};
  let freeFormCoefficientBounds=bestSplineVariables.filter(v=>v.id.startsWith('K')).map((v,i)=>{
    const value=activeKCoeffs[i],u=(value-v.min)/(v.max-v.min);
    return {id:v.id,value,min:v.min,max:v.max,boundaryHit:u<=FIT_NUMERICS.boundaryEpsilon||u>=1-FIT_NUMERICS.boundaryEpsilon};
  });
  const freeWavelengths=manualFit?manualFit.curve.map(p=>p.wavelength):Array.from(new Set([...fittingPoints.map(p=>p.wavelength),fitWlMax,
    ...Array.from({length:Math.floor(fitWlMax-fitWlMin)+1},(_,i)=>fitWlMin+i)])).sort((a,b)=>a-b);
  let freeFormOpticalConstants=manualFit?manualFit.curve:freeFormStatistics?freeFormCurve(freeWavelengths,activeKnots,activeNCoeffs,activeKCoeffs,freeFormStatistics,residualWeights(fittingPoints,config).mode):undefined;

  // =========================================================================
  // STEP 4: B-spline Diagnostic
  // =========================================================================
  reportProgress({
    stage: 'stage_bspline_diagnostic',
    stageName: 'B-spline Diagnostic',
    stepNumber: 4,
    progressPercent: 46,
    bsplineKnots: activeKnots.length,
    currentMse: (useNcs?1000:1)*activeBsplineMseWoollam,
    currentThickness: finalBsplineThickness,
    message: '[4/8] B-spline 診斷：分離檢核 Raw MSE、平滑正則化懲罰項與總目標函數...',
  });

  const bsplineEval = calculateSpectrum(ambient, bsplineLayers, substrate, fittingPoints);
  const bsplineMetrics = computeResidualMetrics(bsplineEval, config.fitWeighting, psiWeight, deltaWeight, manualFit?manualFit.variables.filter(v=>v.max>v.min).length:1+2*activeKnots.length);
  const bsplineFinalMse = bsplineMetrics.rawMse;
  const bsplineFinalRmse = bsplineMetrics.rawRmse;
  const { psiRmse: bsplinePsiRmse, deltaRmse: bsplineDeltaRmse } = computePsiDeltaRmse(bsplineEval);

  log(
    `[B-spline Diagnostic] Knots: ${activeKnots.length}, Thickness: ${finalBsplineThickness.toFixed(2)} nm, Raw MSE: ${bsplineFinalMse.toFixed(4)}, Reg Penalty: ${activeBsplineRegPenalty.toFixed(4)}, Total Objective: ${(bsplineFinalMse + activeBsplineRegPenalty).toFixed(4)}, Psi RMSE: ${bsplinePsiRmse.toFixed(3)}°, Delta RMSE: ${bsplineDeltaRmse.toFixed(3)}°`
  );
  if ((useNcs?bsplineMetrics.weightedMse:bsplineFinalMse) > 200.0*unit) {
    log(`⚠️ [B-spline 診斷警告] B-spline 本身無法擬合 (Raw MSE > 200)。問題在於實驗數據品質、AOI 偏差、基板模型或薄膜厚度盆地，而非振盪子模型選擇。`);
  }

  // Extract continuous B-spline spectrum spanning full experimental range
  const bsplineDef = modelRegistry.get('bspline')!;
  const bsplineContinuousSpectrum: { wavelength: number; n: number; k: number }[] = [];
  const stepWl = Math.max(1, Math.round((fitWlMax - fitWlMin) / 80));
  if(manualFit)bsplineContinuousSpectrum.push(...uniqueEnergySpectrum(manualFit.curve)); // Roundoff-equivalent energies caused 0/0 in the unchanged peak initializer.
  for (let w = fitWlMin; !manualFit&&w <= fitWlMax; w += stepWl) {
    const opt = freeFormWarning
      ? modelRegistry.get(bsplineLayers[primaryLayerIndex].modelId)!.calculate(w,Object.fromEntries(Object.entries(bsplineLayers[primaryLayerIndex].parameters).map(([id,p])=>[id,p.current])))
      : bsplineDef.calculate(w, { ...finalBsplineCoeffRecord, _knotCount: activeKnots.length, ...Object.fromEntries(activeKnots.map((w,i)=>[`_knot${i}`,w])) });
    bsplineContinuousSpectrum.push({
      wavelength: w,
      n: opt.n,
      k: opt.k,
    });
  }

  // =========================================================================


return {rangeExpansionHistory,manualMode,activeKnots,activeBsplineRegPenalty,activeWeightedRegPenalty,activeBsplineSmoothN,activeBsplineSmoothK,activeBsplineTotalObj,knotRefinementHistory,bsplineLayers,freeFormWarning,finalBsplineCoeffRecord,manualFit,finalBsplineThickness,freeFormStatistics,freeFormModel,freeFormCoefficientBounds,freeWavelengths,freeFormOpticalConstants,bsplineEval,bsplineFinalMse,bsplineFinalRmse,bsplinePsiRmse,bsplineDeltaRmse,bsplineContinuousSpectrum};
}
export type BsplineStageOutput=Awaited<ReturnType<typeof executeBsplineStage>>;

export async function executePhysicalStage(runtime: WorkflowRuntime,data: DataStageOutput,cauchy: CauchyStageOutput,bspline: BsplineStageOutput) {
let {physicalStartWorkers,ambient,layers,points,config,onProgress,shouldStop,objective,useNcs,unit,computeResidualMetrics,residualWeights,fitOxide,substrate,oxideSeed,numericalFailures,optimizeBoundedLM,log,isAggressiveMode,psiWeight,deltaWeight,workingLayers,primaryLayerIndex,primaryLayer,isAutoSelection,selectedPhysicalModelId,reportProgress,counters} = runtime;
let {activeAois,fittingPoints,fastScanPoints,tMin,tMax} = data;
let {finalCauchyThickness} = cauchy;
let {manualMode,bsplineLayers,finalBsplineThickness,bsplineContinuousSpectrum} = bspline;
// STEP 5, 6, 7: Physical Model Initialization, Effective Global Thickness Search
  //               & >= 20 Independent Multi-Start Joint Optimization
  // =========================================================================
  const genOscByModel:GenOscResult[]=[];
  const candidateModelIds: string[] = isAutoSelection
    ? ['gaussian', 'lorentz', 'tauc_lorentz', 'drude']
    : [selectedPhysicalModelId];

  const minIndependentStarts = config.enableMultiStart === false ? 1 : isAutoSelection ? 20 : isAggressiveMode ? 24 : 20;

  log(
    `[5/8] 物理模型初始化與全域反演: 【${candidateModelIds.join(', ')}】(每個模型執行 ${minIndependentStarts} 組獨立 Multi-Start 聯立尋優)`
  );

  interface CandidateEvaluation {
    startGroup:PhysicalStartGroup;
    oxideThicknessNm?:number;
    initialization?:PeakInitialization;
    modelId: string;
    modelName: string;
    layers: Layer[];
    thickness: number;
    rawMse: number;
    rawRmse: number;
    mseWoollam:number;
    converged:boolean;
    improved:boolean;
    convergenceStatus:ConvergenceStatus;
    psiRmse: number;
    deltaRmse: number;
    weightedMse: number;
    points: EllipsometryDataPoint[];
    parametersRecord: FittedParameterResult[];
    iterations: number;
    multiStartRuns: MultiStartRunRecord[];
    bestStartIndex: number;
  }

  const evaluatedCandidates: CandidateEvaluation[] = [];
  const physicalRuns=new Map<string,NonNullable<NonNullable<FittingResult['physicalCandidates']>[number]['runs']>>();

  // Worker pool for the independent multi-starts (see multiStart.ts); created on first use, released in `finally`.
  const startWorkerFactory = physicalStartWorkers?.factory ?? browserStartWorkerFactory();
  const startPoolWorkers = startWorkerFactory ? startPoolSize(minIndependentStarts, physicalStartWorkers?.hardwareConcurrency) : 0;
  let startPool: PhysicalStartPool | undefined;
  let startPoolBroken = false;
  const getStartPool = () => {
    // A pool of one worker would only add messaging overhead: run in-process (identical results).
    if (!startWorkerFactory || startPoolWorkers < 2 || startPoolBroken) return undefined;
    if (!startPool) {
      startPool = new PhysicalStartPool(startWorkerFactory, startPoolWorkers, shouldStop);
      log(`[多起點平行化] Worker 池 ${startPoolWorkers} 個（每個模型/起點組 ${minIndependentStarts} 組起點）`);
    }
    return startPool;
  };

  try {
  for (const cModelId of candidateModelIds) {
    if (shouldStop?.()) throw new Error('使用者中止擬合');

    const cModelDef = modelRegistry.get(cModelId);
    if (!cModelDef) continue;

    const gen=await workflowStages.genosc.execute({numericalSafety:manualMode,modelId:cModelId,spectrum:bsplineContinuousSpectrum,bsplineThicknessNm:finalBsplineThickness,
      maximum:config.oscillatorComplexity==='auto'||config.oscillatorComplexity===undefined?config.maxOscillators??4:config.oscillatorComplexity,
      shouldStop,onProgress:message=>reportProgress({stage:'stage_gen_osc',stageName:'Gen-Osc 參數化',stepNumber:4,progressPercent:50,message,currentModelName:cModelDef.name})});
    genOscByModel.push(gen);


    // Each group retains its own original global-thickness search and perturbation schedule.
    for (const startGroup of ['A', 'B'] as const) {
    const runs:NonNullable<NonNullable<FittingResult['physicalCandidates']>[number]['runs']>=[];
    physicalRuns.set(cModelId+startGroup,runs);
    let initialization:PeakInitialization|undefined;
    const basePhysicalParams=startGroup==='A'?gen.parameters:modelRegistry.initializePhysicalModelFromBSpline(cModelId,bsplineContinuousSpectrum,undefined,{maximum:config.oscillatorComplexity==='auto'||config.oscillatorComplexity===undefined?config.maxOscillators??4:config.oscillatorComplexity,onInitialization:v=>initialization=v});
    if(startGroup==='A')initialization=gen.initialization;

    if(manualMode&&Object.values(basePhysicalParams).some(p=>!Number.isFinite(p.current))){numericalFailures.push({stage:cModelId+'/'+startGroup,message:'Skipped nonfinite initial physical parameters'});continue;}
    reportProgress({
      stage: 'stage3_physicalizing',
      stageName: `物理雙起點 ${startGroup}：${cModelDef.name}`,
      stepNumber: 5,
      progressPercent: 54,
      currentModelName: cModelDef.name,
      message: `[5/8] 自 B-spline 光譜萃取物理特徵並建立【${cModelDef.name}】初始參數...`,
    });

    const requestedComplexity = config.oscillatorComplexity ?? 'auto';
    const initialOscCount = requestedComplexity === 'auto' ? initialization?.oscillatorsUsed??1 : requestedComplexity;

    const testLayers: Layer[] = JSON.parse(JSON.stringify(workingLayers));
    testLayers[primaryLayerIndex].modelId = cModelId;
    testLayers[primaryLayerIndex].parameters = JSON.parse(JSON.stringify(basePhysicalParams));
    testLayers[primaryLayerIndex].thickness = finalBsplineThickness;
    testLayers[primaryLayerIndex].thicknessFit = true;

    // =======================================================================
    // STEP 6: Effective Global Thickness Search (Multi-Basin Discovery + Local Index-Thickness Relaxation)
    // =======================================================================
    reportProgress({
      stage: 'stage_thickness_search',
      stageName: `全域膜厚搜尋 ${startGroup}：${cModelDef.name}`,
      stepNumber: 6,
      progressPercent: 60,
      currentModelName: cModelDef.name,
      message: `[6/8] Effective Global Thickness Search：結合 B-spline 與物理色散進行多盆地掃描與局部折射率弛豫...`,
    });

    const rawGridSet = new Set<number>();
    rawGridSet.add(finalBsplineThickness);
    rawGridSet.add(finalCauchyThickness);
    rawGridSet.add(primaryLayer.thickness);

    // Interference phase-period harmonics: D_pi = lambda_avg / (2 * sqrt(n^2 - sin^2(theta)))
    const avgN =
      bsplineContinuousSpectrum.reduce((s, p) => s + p.n, 0) / Math.max(1, bsplineContinuousSpectrum.length);
    const avgAoiRad = ((activeAois[0] ?? 70) * Math.PI) / 180;
    const effCos = Math.sqrt(Math.max(0.2, avgN * avgN - Math.pow(Math.sin(avgAoiRad), 2)));
    const halfWavePeriodNm = 500.0 / (2 * effCos);

    for (const refD of [finalBsplineThickness, finalCauchyThickness]) {
      for (const mult of [-2, -1, -0.5, -0.15, -0.06, 0.06, 0.15, 0.5, 1, 2]) {
        const cand = refD + mult * halfWavePeriodNm;
        if (cand >= tMin && cand <= tMax) {
          rawGridSet.add(cand);
        }
      }
    }

    // Logarithmic + dense linear grid across [tMin, tMax]
    const logSeeds = [1, 2, 5, 10, 18, 25, 35, 50, 70, 85, 100, 125, 150, 200, 300, 450, 650, 1000, 1800, 3000];
    for (const s of logSeeds) {
      if (s >= tMin && s <= tMax) rawGridSet.add(s);
    }

    const linearSearchMax = Math.min(tMax, Math.max(600.0, finalCauchyThickness * 3.0));
    const linearSteps = 60;
    for (let s = 0; s <= linearSteps; s++) {
      const val = tMin + (s / linearSteps) * (linearSearchMax - tMin);
      rawGridSet.add(val);
    }

    const sortedGrid = Array.from(rawGridSet).sort((a, b) => a - b);

    // Evaluate thickness landscape using BOTH B-spline dispersion AND Physical Model dispersion
    const landscape: { thickness: number; mse: number }[] = [];
    for (const tVal of sortedGrid) {
      testLayers[primaryLayerIndex].thickness = tVal;
      const physPts = calculateSpectrum(ambient, testLayers, substrate, fastScanPoints);
      const physMse = computeResidualMetrics(physPts, config.fitWeighting, psiWeight, deltaWeight, 1).weightedMse;

      bsplineLayers[primaryLayerIndex].thickness = tVal;
      const bspPts = calculateSpectrum(ambient, bsplineLayers, substrate, fastScanPoints);
      const bspMse = computeResidualMetrics(bspPts, config.fitWeighting, psiWeight, deltaWeight, 1).weightedMse;

      landscape.push({ thickness: tVal, mse: Math.min(physMse, bspMse) });
    }
    bsplineLayers[primaryLayerIndex].thickness = finalBsplineThickness;

    // Extract distinct local minima basins + global best candidates
    const localMinima: { thickness: number; mse: number }[] = [];
    for (let i = 0; i < landscape.length; i++) {
      const prevMse = i > 0 ? landscape[i - 1].mse : Infinity;
      const nextMse = i < landscape.length - 1 ? landscape[i + 1].mse : Infinity;
      if (landscape[i].mse <= prevMse && landscape[i].mse <= nextMse) {
        localMinima.push(landscape[i]);
      }
    }
    localMinima.sort((a, b) => a.mse - b.mse);

    // Ensure distinct thickness basins (separated by at least max(2.0 nm, 3% of thickness))
    const distinctBasins: number[] = [finalBsplineThickness, finalCauchyThickness];
    for (const item of [...localMinima, ...[...landscape].sort((a, b) => a.mse - b.mse)]) {
      if (distinctBasins.length >= 10) break;
      const minSep = Math.max(1.5, item.thickness * 0.025);
      const tooClose = distinctBasins.some((existing) => Math.abs(existing - item.thickness) < minSep);
      if (!tooClose) {
        distinctBasins.push(item.thickness);
      }
    }

    // Perform fast local joint relaxation (thickness + eps_inf + amplitude) on each candidate basin
    const relaxedBasins: { thickness: number; mse: number }[] = [];
    for (const basinT of distinctBasins.slice(0, 8)) {
      const relaxLayers: Layer[] = JSON.parse(JSON.stringify(testLayers));
      relaxLayers[primaryLayerIndex].thickness = basinT;
      const relaxVars: OptimizationVariable[] = [
        { id: 'thickness', name: 'd', value: basinT, min: tMin, max: tMax },
      ];
      if (relaxLayers[primaryLayerIndex].parameters['eps_inf']) {
        const p = relaxLayers[primaryLayerIndex].parameters['eps_inf'];
        relaxVars.push({ id: 'eps_inf', name: 'eps_inf', value: p.current, min: p.min, max: p.max });
      }
      if (relaxLayers[primaryLayerIndex].parameters['A']) {
        const p = relaxLayers[primaryLayerIndex].parameters['A'];
        relaxVars.push({ id: 'A', name: 'A', value: p.current, min: p.min, max: p.max });
      }

      const relaxOpt = await optimizeBoundedLM(
        relaxVars,
        (pVec: number[]) => {
          relaxLayers[primaryLayerIndex].thickness = pVec[0];
          if (pVec[1] !== undefined && relaxLayers[primaryLayerIndex].parameters['eps_inf']) {
            relaxLayers[primaryLayerIndex].parameters['eps_inf'].current = pVec[1];
          }
          if (pVec[2] !== undefined && relaxLayers[primaryLayerIndex].parameters['A']) {
            relaxLayers[primaryLayerIndex].parameters['A'].current = pVec[2];
          }
          const r: number[] = [];
          for (const pt of fastScanPoints) {
            const c = calculatePoint(ambient, relaxLayers, substrate, pt.wavelength, pt.aoi);
            r.push(...measurementResidual(c.psiDeg,c.deltaDeg,pt,objective));
          }
          return r;
        },
        { maxIterations: 5, tolerance: 1e-4, residualWeights:residualWeights(fastScanPoints,config).weights, shouldStop }
      );
      if(manualMode&&relaxOpt.status==='numerical_failure'){numericalFailures.push({stage:cModelId+'/'+startGroup+'/thickness basin',message:JSON.stringify(relaxOpt.numericalDiagnostics)});continue;}
      counters.totalOptimizerIterations += relaxOpt.iterations;
      relaxedBasins.push({ thickness: relaxOpt.finalParams[0], mse: relaxOpt.finalWeightedCost });
    }

    relaxedBasins.sort((a, b) => a.mse - b.mse);
    const topThicknessBasins = relaxedBasins.map((b) => b.thickness);
    if (topThicknessBasins.length === 0) {
      topThicknessBasins.push(finalBsplineThickness);
    }

    log(
      `[Global Thickness Search - ${cModelDef.name}] 弛豫後最佳膜厚盆地: ${topThicknessBasins
        .slice(0, 6)
        .map((t) => `${t.toFixed(2)} nm`)
        .join(', ')}`
    );

    // =======================================================================
    // STEP 7: True Multi-Start Joint Optimization (>= 20 Independent Starts)
    // =======================================================================
    reportProgress({
      stage: 'stage_multistart',
      stageName: `物理多起點 ${startGroup}：${cModelDef.name}`,
      stepNumber: 7,
      progressPercent: 68,
      currentModelName: cModelDef.name,
      totalMultiStartRuns: minIndependentStarts,
      message: `[7/8] 執行 ${minIndependentStarts} 組獨立起點 Multi-Start 聯立優化 (同時擾動膜厚與所有物理振盪子參數)...`,
    });

    const multiStartRuns: MultiStartRunRecord[] = [];
    const thicknessPerturbFactors = [
      1.0, 0.985, 1.015, 0.96, 1.04, 0.92, 1.08, 0.85, 1.15, 0.78, 1.22,
    ];

    interface StartCandidateState {
      oxideThicknessNm?:number;
      startIndex: number;
      initialThickness: number;
      initialParamsRecord: Record<string, number>;
      layers: Layer[];
      rawMse: number;
      weightedMse: number;
      converged:boolean;
    improved:boolean;
    convergenceStatus:ConvergenceStatus;
      iterations: number;
    }

    const startStates: StartCandidateState[] = [];

    // The starts are mutually independent: everything a start needs is fixed here, before any of them runs.
    const buildStart = (startIdx: number, isolateSubstrate: boolean) => {
      if(fitOxide)substrate.oxide!.thicknessNm=oxideSeed!;
      if (shouldStop?.()) throw new Error('使用者中止擬合');

      // 1. Select base thickness from Global Thickness Search basins + bounded perturbation
      let startT: number;
      if (startIdx === 0) {
        startT = topThicknessBasins[0];
      } else if (startIdx === 1) {
        startT = finalBsplineThickness;
      } else if (startIdx === 2) {
        startT = finalCauchyThickness;
      } else {
        const basinT = topThicknessBasins[startIdx % topThicknessBasins.length];
        const factor = thicknessPerturbFactors[startIdx % thicknessPerturbFactors.length];
        startT = Math.max(tMin, Math.min(tMax, basinT * factor));
      }

      // 2. Construct independently initialized & perturbed physical model parameters for this start
      const oscCountForStart =
        requestedComplexity !== 'auto'
          ? requestedComplexity
          : startIdx >= Math.floor(minIndependentStarts * 0.75)
          ? Math.max(2,initialOscCount)
          : initialOscCount;

      const startParams = buildPerturbedPhysicalStartParams(
        cModelId,
        basePhysicalParams,
        bsplineContinuousSpectrum,
        startIdx,
        oscCountForStart
      );

      const startLayers: Layer[] = JSON.parse(JSON.stringify(testLayers));
      startLayers[primaryLayerIndex].thickness = startT;
      startLayers[primaryLayerIndex].parameters = startParams;

      const initialParamsRecord: Record<string, number> = {};
      const activeVars: OptimizationVariable[] = [
        { id: 'thickness', name: 'Thickness', value: startT, min: tMin, max: tMax },
      ];

      for (const [pKey, pVal] of Object.entries(startLayers[primaryLayerIndex].parameters)) {
        initialParamsRecord[pKey] = pVal.current;
        if (pVal.fit) {
          activeVars.push({
            id: pKey,
            name: pVal.name || pKey,
            value: pVal.current,
            min: pVal.min,
            max: pVal.max,
          });
        }
      }

      // Use subsampled points for rapid basin convergence across all 20+ starts, then full points on top basins
      const useFullPtsImmediately = startIdx < 3;
      const ptsForStart = useFullPtsImmediately ? fittingPoints : fastScanPoints;

      const task: PhysicalStartTask = {
        cModelId,primaryLayerIndex,ambient,
        // A pooled start reads the substrate when it is dispatched, which may be after the oxide thickness of an
        // earlier start was written back: give each such start its own copy of the seeded substrate.
        substrate: isolateSubstrate&&fitOxide ? structuredClone(substrate) : substrate,
        fitOxide,startLayers,activeVars,points:ptsForStart,
        weights:residualWeights(ptsForStart,config).weights,
        objective,useNcs,numericalSafety:counters.safeguardAutomatic,
        maxIterations: useFullPtsImmediately ? 100 : 56,
        tolerance: 1e-5,
      };
      return {startIdx,startT,initialParamsRecord,ptsForStart,useFullPtsImmediately,activeVars,task};
    };
    type BuiltStart = ReturnType<typeof buildStart>;

    const reportStartIteration = (b: BuiltStart, iter: number, cost: number, weightedCost: number|undefined, thicknessNm: number) => {
      if (iter % 4 === 0) {
        reportProgress({
          stage: 'stage_multistart',
          stageName: `物理多起點 ${startGroup}：${cModelDef.name}`,
          stepNumber: 7,
          progressPercent: 68 + Math.min(20, Math.round(((b.startIdx + 1) / minIndependentStarts) * 20)),
          currentMse: (useNcs?1000:1)*Math.sqrt(weightedCost!*(useNcs?3:2)*b.ptsForStart.length/Math.max(1,(useNcs?3:2)*b.ptsForStart.length-b.activeVars.length)),
          currentThickness: thicknessNm,
          currentModelName: cModelDef.name,
          multiStartRun: b.startIdx + 1,
          totalMultiStartRuns: minIndependentStarts,
          message: `[7/8] [${cModelDef.name}] Start #${b.startIdx + 1}/${minIndependentStarts}: d = ${thicknessNm.toFixed(2)} nm, ${useNcs?'NCS mean squared residual':'Raw MSE'} = ${cost.toFixed(4)}`,
        });
      }
    };

    // Post-processing of one finished start; always applied in start order.
    const finishStart = (b: BuiltStart, run: PhysicalStartResult) => {
      const {startIdx,startT,initialParamsRecord,ptsForStart,useFullPtsImmediately,activeVars}=b;
      const {optRes,startLayers}=run;
      if(fitOxide&&run.oxideThicknessNm!==undefined)substrate.oxide!.thicknessNm=run.oxideThicknessNm;

      runs.push({stage:'multi-start',startIndex:startIdx+1,n:ptsForStart.length,iterations:optRes.iterations,maxIterations:useFullPtsImmediately?100:56,converged:optRes.converged,status:optRes.status,ftol:1e-5,xtol:FIT_NUMERICS.xtol,gtol:FIT_NUMERICS.gtol});
      startLayers[primaryLayerIndex].thickness = optRes.finalParams[0];
      let vIdx = 1;
      for (const [pKey, pVal] of Object.entries(startLayers[primaryLayerIndex].parameters)) {
        if (pVal.fit) {
          startLayers[primaryLayerIndex].parameters[pKey].current = optRes.finalParams[vIdx++];
        }
      }

      // Evaluate exact full-spectrum Raw MSE for this start
      const fullEvalPts = calculateSpectrum(ambient, startLayers, substrate, fittingPoints);
      const fullMetrics = computeResidualMetrics(fullEvalPts, config.fitWeighting, psiWeight, deltaWeight, activeVars.length+Number(fitOxide));

      const finalParamsRecord: Record<string, number> = {};
      for (const [pKey, pVal] of Object.entries(startLayers[primaryLayerIndex].parameters)) {
        finalParamsRecord[pKey] = pVal.current;
      }

      multiStartRuns.push({
        startIndex: startIdx + 1,
        initialThickness: startT,
        finalThickness: startLayers[primaryLayerIndex].thickness,
        rawMse: fullMetrics.rawMse,
        initialParams: initialParamsRecord,
        finalParams: finalParamsRecord,
      });

      startStates.push({
        ...(fitOxide?{oxideThicknessNm:substrate.oxide!.thicknessNm}:{}),
        startIndex: startIdx + 1,
        initialThickness: startT,
        initialParamsRecord,
        layers: startLayers,
        rawMse: fullMetrics.rawMse,
        weightedMse:fullMetrics.weightedMse,converged:optRes.converged,improved:optRes.improved,convergenceStatus:optRes.status,
        iterations: optRes.iterations,
      });
    };

    const runInProcess = (b: BuiltStart) => optimizePhysicalStart(b.task, {
      shouldStop,
      onIteration: (iter, cost, weightedCost, thicknessNm) => {
        counters.totalOptimizerIterations++;
        reportStartIteration(b, iter, cost, weightedCost, thicknessNm);
      },
    });

    const pool = getStartPool();
    if (!pool) {
      // Workers unavailable (Node, older browsers) or a single worker would add nothing: one start after another.
      for (let startIdx = 0; startIdx < minIndependentStarts; startIdx++) {
        const built = buildStart(startIdx, false);
        finishStart(built, await runInProcess(built));
      }
    } else {
      // Dispatch every start to the pool; results are consumed in start order, so the winner selection (stable sort
      // on index order), run records and progress are exactly those of the sequential execution.
      const builtStarts = Array.from({length: minIndependentStarts}, (_, startIdx) => buildStart(startIdx, true));
      const submitted = builtStarts.map(b => pool.submit(b.task, (iter, cost, weightedCost, thicknessNm) => reportStartIteration(b, iter, cost, weightedCost, thicknessNm)));
      for (let i = 0; i < builtStarts.length; i++) {
        let run: PhysicalStartResult;
        try {
          run = await submitted[i];
          counters.totalOptimizerIterations += run.iterationCount;
        } catch (error) {
          if (!(error instanceof StartPoolUnavailableError)) throw error;
          // A worker could not run (script blocked/crashed): the remaining starts fall back to in-process execution.
          startPoolBroken = true;
          startPool?.dispose();
          run = await runInProcess(builtStarts[i]);
        }
        finishStart(builtStarts[i], run);
      }
    }

    if(manualMode&&!startStates.length){numericalFailures.push({stage:cModelId+'/'+startGroup,message:'No finite independent starts; completed B-spline retained'});continue;}
    // Sort all 20+ starts by true full-spectrum Raw MSE ascending
    startStates.sort((a, b) => a.weightedMse - b.weightedMse);

    // Polish the top 2 winning starts on the complete experimental spectrum with tight tolerance
    let bestStartState = startStates[0];
    for (let polishIdx = 0; polishIdx < Math.min(2, startStates.length); polishIdx++) {
      const candidate = startStates[polishIdx];
      if(fitOxide)substrate.oxide!.thicknessNm=candidate.oxideThicknessNm!;
      const polishLayers: Layer[] = JSON.parse(JSON.stringify(candidate.layers));
      const polishVars: OptimizationVariable[] = [
        { id: 'thickness', name: 'Thickness', value: polishLayers[primaryLayerIndex].thickness, min: tMin, max: tMax },
      ];
      for (const [pKey, pVal] of Object.entries(polishLayers[primaryLayerIndex].parameters)) {
        if (pVal.fit) {
          polishVars.push({ id: pKey, name: pVal.name || pKey, value: pVal.current, min: pVal.min, max: pVal.max });
        }
      }

      const polishOpt = await optimizeBoundedLM(
        polishVars,
        (params: number[]) => {
          polishLayers[primaryLayerIndex].thickness = params[0];
          let vIdx = 1;
          for (const [pKey, pVal] of Object.entries(polishLayers[primaryLayerIndex].parameters)) {
            if (pVal.fit) {
              polishLayers[primaryLayerIndex].parameters[pKey].current = params[vIdx++];
            }
          }
          const residuals: number[] = [];
          for (const pt of fittingPoints) {
            const calc = calculatePoint(ambient, polishLayers, substrate, pt.wavelength, pt.aoi);
            residuals.push(...measurementResidual(calc.psiDeg,calc.deltaDeg,pt,objective));
          }
          return residuals;
        },
        { maxIterations: 400, tolerance: 1e-6, residualWeights:residualWeights(fittingPoints,config).weights, shouldStop }
      );
      runs.push({stage:'polish',startIndex:candidate.startIndex,n:fittingPoints.length,iterations:polishOpt.iterations,maxIterations:400,converged:polishOpt.converged,status:polishOpt.status,ftol:1e-6,xtol:FIT_NUMERICS.xtol,gtol:FIT_NUMERICS.gtol});
      if(manualMode&&polishOpt.status==='numerical_failure'){numericalFailures.push({stage:cModelId+'/'+startGroup+'/polish '+candidate.startIndex,message:JSON.stringify(polishOpt.numericalDiagnostics)});continue;}
      counters.totalOptimizerIterations += polishOpt.iterations;

      polishLayers[primaryLayerIndex].thickness = polishOpt.finalParams[0];
      let vIdx = 1;
      for (const [pKey, pVal] of Object.entries(polishLayers[primaryLayerIndex].parameters)) {
        if (pVal.fit) {
          polishLayers[primaryLayerIndex].parameters[pKey].current = polishOpt.finalParams[vIdx++];
        }
      }

      const evalPts = calculateSpectrum(ambient, polishLayers, substrate, fittingPoints);
      const metrics = computeResidualMetrics(evalPts, config.fitWeighting, psiWeight, deltaWeight, polishVars.length+Number(fitOxide));
      if (metrics.weightedMse <= bestStartState.weightedMse) {
        bestStartState = {
          ...candidate,
          ...(fitOxide?{oxideThicknessNm:substrate.oxide!.thicknessNm}:{}),
          layers: polishLayers,
          rawMse: metrics.rawMse,
          weightedMse:metrics.weightedMse,converged:polishOpt.converged,improved:candidate.improved||polishOpt.improved,convergenceStatus:polishOpt.status,
          iterations: candidate.iterations + polishOpt.iterations,
        };
      }
    }

    // Update the corresponding record in multiStartRuns
    const winRunRecord = multiStartRuns.find((r) => r.startIndex === bestStartState.startIndex);
    if (winRunRecord) {
      winRunRecord.finalThickness = bestStartState.layers[primaryLayerIndex].thickness;
      winRunRecord.rawMse = bestStartState.rawMse;
    }

    if(fitOxide)substrate.oxide!.thicknessNm=bestStartState.oxideThicknessNm!;
    const bestEvalPts = calculateSpectrum(ambient, bestStartState.layers, substrate, fittingPoints);
    const bestMetrics = computeResidualMetrics(bestEvalPts, config.fitWeighting, psiWeight, deltaWeight, 1+Object.values(bestStartState.layers[primaryLayerIndex].parameters).filter(p=>p.fit).length+Number(fitOxide));
    const { psiRmse: candPsiRmse, deltaRmse: candDeltaRmse } = computePsiDeltaRmse(bestEvalPts);

    log(
      `[${cModelDef.name}] ${minIndependentStarts} 組 Multi-Start 完成！最佳 Start #${bestStartState.startIndex}: 膜厚 = ${bestStartState.layers[primaryLayerIndex].thickness.toFixed(2)} nm, Raw MSE = ${bestMetrics.rawMse.toFixed(4)} (Ψ RMSE = ${candPsiRmse.toFixed(3)}°, Δ RMSE = ${candDeltaRmse.toFixed(3)}°)`
    );

    // Build parameter record
    const candidateParamsRecord: FittedParameterResult[] = [
      {
        layerId: bestStartState.layers[primaryLayerIndex].id,
        layerName: bestStartState.layers[primaryLayerIndex].name,
        paramId: 'thickness',
        paramName: '膜層厚度 (Thickness)',
        initialValue: bestStartState.initialThickness,
        finalValue: bestStartState.layers[primaryLayerIndex].thickness,
        min: tMin,
        max: tMax,
        unit: 'nm',
        fitted: true,
      },
    ];

    for (const [pKey, pVal] of Object.entries(bestStartState.layers[primaryLayerIndex].parameters)) {
      if (pVal.fit) {
        candidateParamsRecord.push({
          layerId: bestStartState.layers[primaryLayerIndex].id,
          layerName: bestStartState.layers[primaryLayerIndex].name,
          paramId: pKey,
          paramName: pVal.name || pKey,
          initialValue: (bestStartState.initialParamsRecord[pKey] ?? pVal.initial),
          finalValue: pVal.current,
          min: pVal.min,
          max: pVal.max,
          unit: pVal.unit || '',
          fitted: true,
        });
      }
    }

    if(fitOxide){const v=oxideThicknessVariable(substrate)!;candidateParamsRecord.push({layerId:'substrate',layerName:'Substrate',paramId:'oxideThickness',paramName:v.name,initialValue:oxideSeed!,finalValue:substrate.oxide!.thicknessNm,min:v.min,max:v.max,unit:'nm',fitted:true});}
    evaluatedCandidates.push({
      startGroup,
      ...(fitOxide?{oxideThicknessNm:substrate.oxide!.thicknessNm}:{}),
      initialization,
      modelId: cModelId,
      modelName: cModelDef.name,
      layers: bestStartState.layers,
      thickness: bestStartState.layers[primaryLayerIndex].thickness,
      rawMse: bestMetrics.rawMse,
      rawRmse: bestMetrics.rawRmse,
      psiRmse: candPsiRmse,
      deltaRmse: candDeltaRmse,
      weightedMse: bestMetrics.weightedMse,
      mseWoollam:bestMetrics.mseWoollam,converged:bestStartState.converged,improved:bestStartState.improved,convergenceStatus:bestStartState.convergenceStatus,
      points: bestEvalPts,
      parametersRecord: candidateParamsRecord,
      iterations: bestStartState.iterations,
      multiStartRuns,
      bestStartIndex: bestStartState.startIndex,
    });
    }
  }

  } finally {
    startPool?.dispose();
  }

return {genOscByModel,evaluatedCandidates,physicalRuns};
}
export type PhysicalStageOutput=Awaited<ReturnType<typeof executePhysicalStage>>;

export async function executeRebuildStage(runtime: WorkflowRuntime,data: DataStageOutput,cauchy: CauchyStageOutput,bspline: BsplineStageOutput,physical: PhysicalStageOutput):Promise<AutoFitWorkflowOutput> {
let {ambient,layers,points,config,selectedAois,shouldStop,objective,useNcs,unit,computeResidualMetrics,residualWeights,thresholdDecisions,recordThreshold,fitOxide,substrate,numericalFailures,logs,log,TARGET_MSE,psiWeight,deltaWeight,primaryLayerIndex,reportProgress,counters} = runtime;
let {datasetPoints,detectedAois,activeAois,fitWlMin,fitWlMax,fittingPoints,rangeWarnings,execution,tMin,tMax} = data;
let {finalCauchyThickness,finalCauchyA,finalCauchyB,finalCauchyC,cauchyFinalMse} = cauchy;
let {rangeExpansionHistory,manualMode,activeKnots,activeBsplineRegPenalty,activeWeightedRegPenalty,activeBsplineSmoothN,activeBsplineSmoothK,activeBsplineTotalObj,knotRefinementHistory,freeFormWarning,finalBsplineCoeffRecord,manualFit,finalBsplineThickness,freeFormStatistics,freeFormModel,freeFormCoefficientBounds,freeWavelengths,freeFormOpticalConstants,bsplineEval,bsplineFinalMse,bsplineFinalRmse,bsplinePsiRmse,bsplineDeltaRmse} = bspline;
let {genOscByModel,evaluatedCandidates,physicalRuns} = physical;
evaluatedCandidates.sort((a, b) => a.weightedMse - b.weightedMse);
  if(!evaluatedCandidates.length){const error=new Error('No finite physical candidates; completed B-spline and Gen-Osc results retained');Object.assign(error,{completedResults:{bspline:manualFit,genOsc:genOscByModel},numericalFailures});throw error;}
  const winningCandidate = evaluatedCandidates[0];
  const physicalConvergenceWarning=winningCandidate.converged?undefined:`物理主結果未收斂：${winningCandidate.modelId}/${winningCandidate.startGroup}，停止原因 ${winningCandidate.convergenceStatus}；已達安全上限或停滯，不能視為已收斂解。`;
  if(physicalConvergenceWarning)log('⚠ '+physicalConvergenceWarning);
  if(fitOxide)substrate.oxide!.thicknessNm=winningCandidate.oxideThicknessNm!;

  const finalLayers: Layer[] = JSON.parse(JSON.stringify(winningCandidate.layers));
  const finalThickness = winningCandidate.thickness;
  const finalModelId = finalLayers[primaryLayerIndex].modelId;
  const finalModelDef = modelRegistry.get(finalModelId)!;

  // =========================================================================
  // STEP 8: Fresh Forward Recalculation & Discrepancy Verification
  // =========================================================================
  reportProgress({
    stage: 'stage5_final_rebuild',
    stageName: 'Fresh Forward Recalculation',
    stepNumber: 8,
    progressPercent: 95,
    currentThickness: finalThickness,
    currentModelName: finalModelDef.name,
    message: `[8/8] 驗證最終光學常數與真實正向回算 (Fresh Forward Calculation)...`,
  });

  const finalAllPoints = calculateSpectrum(
    ambient,
    finalLayers,
    substrate,
    datasetPoints
  );

  const finalFittingPoints = finalAllPoints.filter(
    (p) => activeAois.includes(p.aoi) && p.wavelength >= fitWlMin && p.wavelength <= fitWlMax
  );

  const numActiveParams=useNcs?winningCandidate.parametersRecord.filter(p=>p.fitted&&p.max>p.min).length:winningCandidate.parametersRecord.length;

  const finalMetrics = computeResidualMetrics(
    finalFittingPoints,
    config.fitWeighting,
    psiWeight,
    deltaWeight,
    numActiveParams
  );
  const { psiRmse: finalPsiRmse, deltaRmse: finalDeltaRmse } = computePsiDeltaRmse(finalFittingPoints);

  // Check discrepancy between optimizer state and fresh recalculation
  const winningNcs=manualMse(winningCandidate.points);
  const rawDiscrepancy=Math.abs(finalMetrics.rawMse-winningCandidate.rawMse);
  const ncsDiscrepancy=Math.abs(manualMse(finalFittingPoints).rss/(3*finalFittingPoints.length)-winningNcs.rss/(3*winningNcs.n));
  const discrepancy = useNcs?ncsDiscrepancy:rawDiscrepancy;
  const freshCalculationVerified = discrepancy < 1e-3*unit;
  if (!freshCalculationVerified) {
    log(`⚠️ 數值警告: 正向回算與優化器終態存在數值差異 (${discrepancy.toExponential(2)})`);
  }

  // Physical Model Mismatch Diagnostic:
  // If B-spline MSE <= TARGET_MSE, but Physical Model MSE > TARGET_MSE:
  const bTargetValue=useNcs?manualMse(bsplineEval,manualFit?manualFit.variables.filter(v=>v.max>v.min).length:1+2*activeKnots.length).mse:bsplineFinalMse;
  const finalTargetValue=useNcs?manualMse(finalFittingPoints,numActiveParams).mse:finalMetrics.rawMse;
  const isPhysicalModelMismatch = !manualMode&&bTargetValue!==null&&finalTargetValue!==null&&bTargetValue<=TARGET_MSE&&finalTargetValue>TARGET_MSE;
  if (isPhysicalModelMismatch) {
    log(
      `⚠️ 【Physical Model Mismatch 警示】B-spline 能精準擬合實驗資料 (MSE = ${bsplineFinalMse.toFixed(2)})，但當前物理模型【${finalModelDef.name}】無法以現有振盪子數目充份再現光學常數。建議增加振盪子複雜度 (+1 oscillator)！`
    );
  }

  // Breakdown per AOI
  const perAoiMse: Record<number, number> = {};
  for (const aoi of activeAois) {
    const aoiPts = finalFittingPoints.filter((p) => p.aoi === aoi);
    if (aoiPts.length > 0) {
      perAoiMse[aoi] = computeResidualMetrics(aoiPts, finalMetrics.weightingMode==='sigma'?'standard_deviation':finalMetrics.weightingMode, psiWeight, deltaWeight, numActiveParams).rawMse;
    }
  }

  const resRegionInfo = findLargestResidualRegion(finalFittingPoints);

  // Extract continuous fitted n(λ) and k(λ)
  const finalParamRecord: Record<string, number> = {};
  for (const [k, p] of Object.entries(finalLayers[primaryLayerIndex].parameters)) {
    finalParamRecord[k] = p.current;
  }

  const finalOpticalConstants: { wavelength: number; n: number; k: number }[] = [];
  const minW = fitWlMin;
  const maxW = fitWlMax;

  for (let w = minW; w <= maxW; w += 1.0) {
    const opt = finalModelDef.calculate(w, finalParamRecord);
    finalOpticalConstants.push({
      wavelength: w,
      n: opt.n,
      k: opt.k,
    });
  }

  // Only the selected final model gets a new final-point Jacobian (all measured fit points).
  if(finalOpticalConstants.at(-1)!.wavelength<maxW)finalOpticalConstants.push({wavelength:maxW,...finalModelDef.calculate(maxW,finalParamRecord)});
  const statisticsLayers:Layer[]=JSON.parse(JSON.stringify(finalLayers));
  const statisticalVariables=winningCandidate.parametersRecord.filter(p=>p.fitted).map(p=>{
    if(p.layerId==='substrate')return {...oxideThicknessVariable(substrate)!,locked:p.max===p.min};
    const layer=statisticsLayers.find(l=>l.id===p.layerId)!;
    return {id:`${p.layerId}.${p.paramId}`,name:p.paramName,min:p.min,max:p.max,
      value:p.paramId==='thickness'?layer.thickness:layer.parameters[p.paramId].current,locked:p.max===p.min};
  });
  const statistics=(manualMode?safeAutomaticStatistics:computeFitStatistics)(statisticalVariables,statisticalVariables.map(v=>v.value),vector=>{
    statisticalVariables.forEach((v,i)=>{const record=winningCandidate.parametersRecord.filter(p=>p.fitted)[i];
      if(record.layerId==='substrate'){substrate.oxide!.thicknessNm=vector[i];return;}
      const l=statisticsLayers.find(l=>l.id===record.layerId)!;
      if(record.paramId==='thickness')l.thickness=vector[i];else l.parameters[record.paramId].current=vector[i];});
    return finalFittingPoints.flatMap(pt=>{const c=calculatePoint(ambient,statisticsLayers,substrate,pt.wavelength,pt.aoi);
      return measurementResidual(c.psiDeg,c.deltaDeg,pt,objective);});
  },{...(useNcs?{isAngularResidual:()=>false}:{}),weights:residualWeights(finalFittingPoints,config).weights});
  let selectedFreeMetrics=computeResidualMetrics(bsplineEval,config.fitWeighting,psiWeight,deltaWeight,freeFormStatistics?.covariance.ids.length??0);
  const freeFormRefinement:FreeFormRefinement=manualFit?{origin:'manual',ladder:{mseWoollam:manualFit.metrics.mseWoollam,rawMse:manualFit.metrics.rawMse}}:freeFormWarning?{skipped:true,warning:freeFormWarning}:
    {origin:'ladder',ladder:{mseWoollam:selectedFreeMetrics.mseWoollam,rawMse:selectedFreeMetrics.rawMse}};
  if(!manualFit&&freeFormWarning) {
    const skipped=await runFreeFormLadder({ambient,layers:finalLayers,substrate,primaryLayerIndex,points:fittingPoints,config,objective,thicknessBounds:{min:tMin,max:tMax},shouldStop},
      finalMetrics.weightingMode==='sigma'?'sigma':'sigmaHat',()=>{});
    freeFormRefinement.ladderV2=skipped.selection;
  }
  if(!manualFit&&!freeFormWarning) {
    reportProgress({stage:'stage_free_form_refine',stageName:'自由形式精修',stepNumber:8,progressPercent:96,
      currentThickness:finalThickness,message:'物理模型僅作起點：全資料自由形式精修'});
    try {
      // The existing M2 is the identical (40,1) source; reuse it instead of fitting it twice.
      const fullLadder=freeFormSteps(2*fittingPoints.length)[0].count===40;
      const sigma=finalMetrics.weightingMode==='sigma',N=(useNcs?3:2)*fittingPoints.length;
      const ladder=await runFreeFormLadder({ambient,layers:finalLayers,substrate,primaryLayerIndex,points:fittingPoints,config,objective,
        outputWavelengths:freeWavelengths,thicknessBounds:{min:tMin,max:tMax},shouldStop},sigma?'sigma':'sigmaHat',(step,index,total)=>{
          reportProgress({stage:'stage_free_form_refine',stageName:'自由形式階梯',stepNumber:8,
            progressPercent:96+2*(index+1)/total,currentThickness:finalThickness,
            message:`自由形式階梯 ${index+1}/${total}：M=${step.count}，s=${step.scale}，${step.status}`});
        });
      const refined=fullLadder?ladder.baseline:undefined;
      if(refined)freeFormRefinement.physicalSeeded={mseWoollam:refined.metrics.mseWoollam,rawMse:refined.metrics.rawMse,
        thickness:refined.model.layers[primaryLayerIndex].thickness,converged:refined.result.converged,
        status:refined.result.status,iterations:refined.result.iterations,elapsedMs:refined.elapsedMs};
      freeFormRefinement.ladderV2=ladder.selection;
      const score=(metrics:typeof selectedFreeMetrics)=>sigma?metrics.mseWoollam:
        ladder.selection.sigmaHat2===null||metrics.dof<=0?null:Math.sqrt((useNcs?metrics.chiSquare:metrics.rawMse*N)/ladder.selection.sigmaHat2/metrics.dof);
      const oldScore=score(selectedFreeMetrics),seedScore=refined?score(refined.metrics):null,newScore=ladder.output?score(ladder.output.metrics):null;
      freeFormRefinement.comparisonScores={ladder:oldScore,physical_seeded:seedScore,ladder_v2:newScore};
      freeFormRefinement.origin=refined?chooseFreeFormOrigin(oldScore??Infinity,seedScore??Infinity):'ladder';
      let chosen=freeFormRefinement.origin==='physical_seeded'?refined:undefined;
      freeFormRefinement.selectedSetting=chosen?{count:40,scale:1}:{count:activeKnots.length,scale:1};
      // Ties with the existing sources retain their established source rule.
      if(ladder.output&&(ladder.selection.fallback||(newScore!==null&&newScore<Math.min(oldScore??Infinity,seedScore??Infinity)))) {
        chosen=ladder.output;freeFormRefinement.origin=chosen===refined?'physical_seeded':'ladder_v2';freeFormRefinement.selectedSetting=ladder.selection.selected!;
      }
      if(ladder.selection.noAvailableCandidate){
        freeFormRefinement.warning='無可用候選（小節點階梯基準不合法）；未執行 fallback';
        freeFormRefinement.skipped=true;freeFormRefinement.origin=undefined;freeFormRefinement.selectedSetting=undefined;
        freeFormOpticalConstants=undefined;freeFormStatistics=undefined;freeFormModel=undefined;freeFormCoefficientBounds=[];
      }
      else if(ladder.selection.sigmaUnavailable)freeFormRefinement.warning='σ̂不可用，退回階梯基準';
      if(chosen) {
        freeFormOpticalConstants=chosen.curve;freeFormStatistics=chosen.statistics;
        freeFormModel=chosen.model;freeFormCoefficientBounds=chosen.coefficientBounds;selectedFreeMetrics=chosen.metrics;
      }
    } catch(error) {
      if(shouldStop?.())throw error;
      freeFormRefinement.warning=`自由形式精修失敗，保留階梯結果：${error instanceof Error?error.message:String(error)}`;
      log('⚠ '+freeFormRefinement.warning);
    }
    freeFormOpticalConstants=freeFormOpticalConstants?.map(p=>({...p,freeFormOrigin:freeFormRefinement.origin,underdetermined:selectedFreeMetrics.underdetermined}));
    log(`自由形式來源：${freeFormRefinement.origin}；階梯 MSE_W=${freeFormRefinement.ladder!.mseWoollam}；精修 MSE_W=${freeFormRefinement.physicalSeeded?.mseWoollam??'未取得'}`);
  }
  const physicalAdequacy=assessFitAdequacy(statistics,finalMetrics.weightingMode);
  const freeAdequacy=freeFormStatistics?assessFitAdequacy(freeFormStatistics,residualWeights(fittingPoints,config).mode):undefined;
  const freeCount=freeFormStatistics?.covariance.ids.length??0,physicalCount=statistics.covariance.ids.length;
  const physicalComparisonCurve=freeWavelengths.map(wavelength=>({wavelength,...finalModelDef.calculate(wavelength,finalParamRecord)}));
  const opticalModelComparison=freeFormOpticalConstants?compareOpticalModels(freeFormOpticalConstants,physicalComparisonCurve,
    selectedFreeMetrics,
    computeResidualMetrics(finalFittingPoints,config.fitWeighting,psiWeight,deltaWeight,physicalCount),freeCount,physicalCount,objective):undefined;

  if(!manualMode)for(const [name,pts,m,inclusive] of [['targetMse',finalFittingPoints,numActiveParams,false],['B <= targetMse',bsplineEval,manualFit?manualFit.variables.filter(v=>v.max>v.min).length:1+2*activeKnots.length,true]] as const) {
    const rawValue=legacyMetrics(pts).rawMse,ncsValue=manualMse(pts,m).mse??Infinity;
    thresholdDecisions.push({name,rawValue,ncsValue,rawThreshold:TARGET_MSE,ncsThreshold:TARGET_MSE,psiDelta:meetsTarget(pts,m,'psiDelta',TARGET_MSE,inclusive),ncs:meetsTarget(pts,m,'ncs',TARGET_MSE,inclusive)});
  }
  recordThreshold('B diagnostic',bsplineFinalMse,manualMse(bsplineEval).rss/(3*bsplineEval.length),200);
  recordThreshold('fresh verification',rawDiscrepancy,ncsDiscrepancy,1e-3,true);
  const targetAchieved = finalTargetValue!==null&&finalTargetValue<TARGET_MSE;
  const finalStatus: FittingResult['status'] = manualMode?(winningCandidate.converged?'converged':'not_converged'):targetAchieved ? 'target_achieved' : 'target_not_achieved';

  const statusMsg = `${physicalConvergenceWarning??''}${manualMode?'':`；targetMse=${TARGET_MSE} ${targetMseUnit(objective)}`}；MSE_W=${finalMetrics.mseWoollam.toPrecision(6)}；Raw MSE=${finalMetrics.rawMse.toPrecision(6)} deg²；fitAdequacy=${physicalAdequacy.fitAdequacy}；${physicalAdequacy.warning??'依量測 σ 與 reduced χ² 評估為充分'}；模型：${finalModelDef.name}；膜厚：${finalThickness.toFixed(2)} nm`;

  log('========================================================================');
  log(statusMsg);
  log('========================================================================');

  reportProgress({
    stage: 'completed',
    stageName: 'Fitting Completed',
    stepNumber: 8,
    progressPercent: 100,
    currentMse: (useNcs?1000:1)*finalMetrics.mseWoollam,
    currentRmse: finalMetrics.rawRmse,
    currentThickness: finalThickness,
    currentModelName: finalModelDef.name,
    message: statusMsg,
  });

  const MODEL_NAMES: Record<string, string> = {
    cauchy: 'Cauchy (透明色散)',
    bspline: 'B-Spline (數值平滑)',
    gaussian: 'Gaussian (高斯振盪子)',
    lorentz: 'Lorentz (洛倫茲振盪子)',
    tauc_lorentz: 'Tauc-Lorentz (非晶半導體)',
    drude: 'Drude (自由載子)',
    multi_oscillator: 'Multi-Oscillator (複合振盪子)',
  };

  const pipelineData: PipelineAuditData = {
    experimentalAois: detectedAois,
    cauchy0Point: {
      parameters: {
        A: finalCauchyA,
        B: finalCauchyB,
        C: finalCauchyC,
      },
      thicknessNm: finalCauchyThickness,
      rawMse: cauchyFinalMse,
    },
    bspline: {
      method:manualMode?'manual':'m1_v3',rangeExpansionHistory,...(manualFit?{manualWindows:manualFit.records,curve:manualFit.curve}:{}),
      skipped:freeFormWarning?true:undefined,warning:freeFormWarning,
      sourceModel:freeFormWarning?'cauchy':undefined,
      nodeWavelengths: activeKnots,
      nodeCoefficients: finalBsplineCoeffRecord,
      thicknessNm: finalBsplineThickness,
      rawMse: bsplineFinalMse,
      regularizationPenalty: activeBsplineRegPenalty,
      smoothN: activeBsplineSmoothN,
      smoothK: activeBsplineSmoothK,
      totalObjective: (bsplineFinalMse + activeBsplineRegPenalty),
      weightedRegularizationPenalty:activeWeightedRegPenalty,weightedTotalObjective:activeBsplineTotalObj,
      rmse: bsplineFinalRmse,
      psiRmse: bsplinePsiRmse,
      deltaRmse: bsplineDeltaRmse,
      knotRefinementHistory,
    },
    winningStartGroup:winningCandidate.startGroup,
    selectedPhysicalModel: MODEL_NAMES[finalModelId] || finalModelDef.name,
    physicalModelParameters: finalParamRecord,
    finalThicknessNm: finalThickness,
    rawMse: finalMetrics.rawMse,
    rawRmse: finalMetrics.rawRmse,
    psiRmse: finalPsiRmse,
    deltaRmse: finalDeltaRmse,
    perAoiMse,
    multiStartSummary: {
      totalStarts: winningCandidate.multiStartRuns.length,
      validStarts: winningCandidate.multiStartRuns.length,
      bestStartIndex: winningCandidate.bestStartIndex,
      bestRawMse: winningCandidate.rawMse,
      bestMseWoollam:finalMetrics.mseWoollam,
      runs: winningCandidate.multiStartRuns,
    },
    physicalModelMismatch: isPhysicalModelMismatch,
    freshCalculationVerified,
  };

  const transparentDisclosure=await diagnoseTransparentResidual({objective,ambient,layers:finalLayers,substrate,points:finalFittingPoints,primaryLayerIndex,shouldStop});
  execution.completedAt=new Date().toISOString();
  execution.summary={thicknessNm:finalLayers.map(l=>l.thickness),rawMse:finalMetrics.rawMse,mseWoollam:finalMetrics.mseWoollam,mainResultSource:'physical'};

  return {
    updatedLayers: finalLayers,
    updatedSubstrate: substrate,
    updatedPoints: finalAllPoints,
    fittingResult: {
      mainResultSource:'physical',execution,
      ...(manualFit?{numericalFailures,parameterStability:automaticStability(statistics),residualSpectrum:finalFittingPoints,bsplinePasses:manualFit.passes,bsplineSelection:manualFit.selection,bsplineConversion:manualFit.conversion,...(config.engineeringTargetMse!==undefined?{engineeringTargetComparison:{target:config.engineeringTargetMse,actual:manualMse(finalFittingPoints,numActiveParams).mse,difference:manualMse(finalFittingPoints,numActiveParams).mse===null?null:manualMse(finalFittingPoints,numActiveParams).mse!-config.engineeringTargetMse}}:{})}:{}),
      bsplineMethod:manualMode?'manual':'m1_v3',...(manualFit?{bsplineComparisonLabel:'B-spline（手冊方法，ε／KK）',manualBspline:{kk:manualFit.selection.selected==='on',resolutionEv:config.bsplineResolutionEv??.3,windows:manualFit.records,globalStarts:manualFit.globalStarts}}:{}),winningStartGroup:winningCandidate.startGroup,
      physicalConvergenceWarning,materialRangeWarnings:rangeWarnings,targetMseUnit:manualMode?undefined:targetMseUnit(objective),
      physicalCandidates:evaluatedCandidates.map(c=>({modelId:c.modelId,startGroup:c.startGroup,rawMse:c.rawMse,weightedMse:c.weightedMse,thicknessNm:c.thickness,converged:c.converged,status:c.convergenceStatus,iterations:c.iterations,actualIterations:physicalRuns.get(c.modelId+c.startGroup)!.reduce((n,r)=>n+r.iterations,0),runs:physicalRuns.get(c.modelId+c.startGroup)})),
      genOsc:genOscByModel.find(g=>g.modelId===finalModelId),genOscByModel,
      ...transparentDisclosure,
      substrateOxide:describeSubstrateOxide(substrate,statistics),
      initialization:winningCandidate.initialization,
      statistics,fitAdequacy:physicalAdequacy.fitAdequacy,fitAdequacyWarning:physicalAdequacy.warning,
      freeFormWarning:freeFormWarning??(freeFormRefinement.skipped?freeFormRefinement.warning:undefined),freeFormOrigin:freeFormRefinement.origin,freeFormRefinement,
      freeFormFitAdequacy:freeAdequacy?.fitAdequacy,freeFormFitAdequacyWarning:freeAdequacy?.warning,
      freeFormStatistics,freeFormOpticalConstants,freeFormCoefficientBounds,opticalModelComparison,freeFormModel,
      finalOpticalConstants:physicalComparisonCurve.map(p=>({...p,fitAdequacy:physicalAdequacy.fitAdequacy,underdetermined:finalMetrics.underdetermined})),
      underdetermined:finalMetrics.underdetermined,freeFormUnderdetermined:selectedFreeMetrics.underdetermined,
      fitObjective:objective,objectiveDefaulted:config.fitObjective===undefined,manualMse:manualMse(finalFittingPoints,numActiveParams),bandMse:bandMse(finalFittingPoints),thresholdDecisions,
      mseWoollam:finalMetrics.mseWoollam,reducedChiSquare:finalMetrics.reducedChiSquare,chiSquare:finalMetrics.chiSquare,dof:finalMetrics.dof,
      weightingMode:finalMetrics.weightingMode,weightingWarning:finalMetrics.weightingWarning,converged:winningCandidate.converged,improved:winningCandidate.improved,convergenceStatus:winningCandidate.convergenceStatus,
      perAoiMseWoollam:Object.fromEntries(Object.entries(computeMultiAoiResidualMetrics(finalFittingPoints,activeAois,config.fitWeighting,psiWeight,deltaWeight,numActiveParams).perAoi).map(([a,m])=>[a,m.mseWoollam])),
      status: finalStatus,
      iterations: counters.totalOptimizerIterations,
      initialMse: cauchyFinalMse,
      finalMse: finalMetrics.rawMse,
      initialRmse: Math.sqrt(cauchyFinalMse),
      finalRmse: finalMetrics.rawRmse,
      rawMse: finalMetrics.rawMse,
      rawRmse: finalMetrics.rawRmse,
      psiRmse: finalPsiRmse,
      deltaRmse: finalDeltaRmse,
      weightedMse: finalMetrics.weightedMse,
      ...(!manualMode?{targetMse:TARGET_MSE,targetAchieved}:{}),
      aic: finalMetrics.aic,
      bic: finalMetrics.bic,
      numParameters: numActiveParams,
      isOverfitting: false,
      largestResidualRegion: resRegionInfo.regionDescription,
      possibleCauses: physicalAdequacy.fitAdequacy==='good'||physicalAdequacy.fitAdequacy==='unknown'
        ? []
        : opticalModelComparison?.warning
        ? [opticalModelComparison.warning]
        : ['實驗資料偏離或膜厚全域盆地邊界受限'],
      executionTimeMs: 0,
      parameters: winningCandidate.parametersRecord,
      message: statusMsg,
      fittingMode: activeAois.length > 1 ? 'multi_aoi' : 'single_aoi',
      selectedAois: activeAois,
      perAoiMse,
      bsplineDiagnostic: {
        method:manualMode?'manual':'m1_v3',rangeExpansionHistory,...(manualFit?{manualWindows:manualFit.records,curve:manualFit.curve}:{}),
        skipped:freeFormWarning?true:undefined,warning:freeFormWarning,
        sourceModel:freeFormWarning?'cauchy':undefined,
        rawMse: bsplineFinalMse,
        rawRmse: bsplineFinalRmse,
        psiRmse: bsplinePsiRmse,
        deltaRmse: bsplineDeltaRmse,
        regularizationPenalty: activeBsplineRegPenalty,
        smoothN: activeBsplineSmoothN,
        smoothK: activeBsplineSmoothK,
        totalObjective: (bsplineFinalMse + activeBsplineRegPenalty),
      weightedRegularizationPenalty:activeWeightedRegPenalty,weightedTotalObjective:activeBsplineTotalObj,
        activeKnots: activeKnots.length,
        knotRefinementHistory,
      },
      multiStartSummary: {
        totalStarts: winningCandidate.multiStartRuns.length,
        validStarts: winningCandidate.multiStartRuns.length,
        bestStartIndex: winningCandidate.bestStartIndex,
        bestRawMse: winningCandidate.rawMse,
      bestMseWoollam:finalMetrics.mseWoollam,
      },
      physicalModelMismatch: isPhysicalModelMismatch,
      freshCalculationVerified,
    },
    finalThickness,
    finalOpticalConstants:finalOpticalConstants.map(p=>({...p,fitAdequacy:physicalAdequacy.fitAdequacy,underdetermined:finalMetrics.underdetermined})),
    modelComparisons: evaluatedCandidates.map((c) => ({
      startGroup: c.startGroup,
      modelId: c.modelId,
      modelName: c.modelName,
      finalMse: c.rawMse,
      finalRmse: c.rawRmse,
      psiRmse: c.psiRmse,
      deltaRmse: c.deltaRmse,
      finalThickness: c.thickness,
      iterations: c.iterations,
      converged: c.converged,
      fittedParameters: c.parametersRecord,
    })),
    workflowLog: logs,
    pipelineData,
  };

}

export async function runAutomatedEllipsometryFit(options:AutoFitWorkflowOptions):Promise<AutoFitWorkflowOutput>{
const runtime=createWorkflowRuntime(options);
const data=await workflowStages.data.execute({runtime});
const coarse=await workflowStages.coarse.execute({runtime,data});
const cauchy=await workflowStages.cauchy.execute({runtime,data,coarse});
const bspline=await workflowStages.bspline.execute({runtime,data,coarse,cauchy});
return workflowStages.physical.execute({runtime,data,coarse,cauchy,bspline});
}
