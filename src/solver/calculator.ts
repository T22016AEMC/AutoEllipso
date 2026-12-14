/**
 * High-level Spectroscopic Ellipsometry Calculator
 * Evaluates the full layer stack across experimental or simulated spectra.
 */
import {
  Ambient,
  Layer,
  Substrate,
  EllipsometryDataPoint,
  ParameterValue,
} from '../types/ellipsometry';
import { Complex } from '../optics/complex';
import { modelRegistry } from '../modelRegistry/registry';
import { solveEllipsometryTMM, nonFiniteOpticalError, LayerOpticalState, SolverResult } from './transferMatrix';
import {expandSubstrateOxide} from './substrateOxide';
import {measuredSubstrateIndex} from './measuredSubstrate';

/** Current parameter values as the plain {id: current} record the model templates read. */
export function parameterValues(parameters: Record<string, ParameterValue>): Record<string, number> {
  const paramValues: Record<string, number> = {};
  for (const [key, p] of Object.entries(parameters)) {
    paramValues[key] = p.current;
  }
  return paramValues;
}

/**
 * Parameter records of a whole stack, built once and reused for every wavelength / angle of one spectrum.
 * A snapshot: valid only while no `current` value changes, so a caller that moves parameters (an optimizer
 * residual) builds a new one after each update. Passing none keeps the per-call behaviour.
 */
export interface StackParameterValues {
  layers: Record<string, number>[];
  substrate: Record<string, number>;
}
export function stackParameterValues(layers: Layer[], substrate: Substrate): StackParameterValues {
  return {
    layers: layers.map((l) => parameterValues(l.parameters)),
    substrate: parameterValues(substrate.parameters),
  };
}

/**
 * Extract active optical constants for a given layer at a specific wavelength.
 * `paramValues` may be passed when the same layer is evaluated at many wavelengths (identical numbers, built once).
 */
export function evaluateLayerOpticalConstants(
  layer: Layer,
  wavelengthNm: number,
  paramValues: Record<string, number> = parameterValues(layer.parameters)
): Complex {
  const opt = rawLayerNk(layer, wavelengthNm, paramValues);
  return new Complex(opt.n, opt.k);
}

/** Model output before Complex's non-finite → 0 sanitising, so calculatePoint can reject it. */
function rawLayerNk(layer: Layer, wavelengthNm: number, paramValues: Record<string, number>): { n: number; k: number } {
  const model = modelRegistry.get(layer.modelId);
  if (!model) {
    throw new Error(`Unknown layer model ID: ${layer.modelId}`);
  }
  return model.calculate(wavelengthNm, paramValues);
}

/** Complex is immutable, so cached instances may be shared. Cleared wholesale if it ever grows unreasonably. */
const MAX_CACHED_WAVELENGTHS = 100_000;
const siliconIndexCache = new Map<number, Complex>();

/**
 * Extract optical constants for the substrate at a specific wavelength
 */
export function evaluateSubstrateOpticalConstants(
  substrate: Substrate,
  wavelengthNm: number,aoiDeg?:number,
  substrateValues?: Record<string, number>,
  /** calculatePoint passes true: a non-finite model n/k throws instead of silently becoming 0. */
  rejectNonFinite = false
): Complex {
  if(substrate.measured)return measuredSubstrateIndex(substrate.measured,wavelengthNm,aoiDeg);
  const model = modelRegistry.get(substrate.modelId);
  if (!model) {
    throw new Error(`Unknown substrate model ID: ${substrate.modelId}`);
  }

  // Si-final (tabulated_si) is a fixed material with no fittable parameters: its n/k depends only on the
  // wavelength, so it is memoised per wavelength. Every other substrate model is evaluated as before.
  const memo = substrate.modelId === 'tabulated_si' ? siliconIndexCache : undefined;
  const cached = memo?.get(wavelengthNm);
  if (cached) return cached;

  const opt = model.calculate(wavelengthNm, substrateValues ?? parameterValues(substrate.parameters));
  if (rejectNonFinite && !(Number.isFinite(opt.n) && Number.isFinite(opt.k))) {
    throw nonFiniteOpticalError('基板', `n=${opt.n}, k=${opt.k}`, wavelengthNm, aoiDeg);
  }
  const index = new Complex(opt.n, opt.k);
  if (memo) {
    if (memo.size >= MAX_CACHED_WAVELENGTHS) memo.clear();
    memo.set(wavelengthNm, index);
  }
  return index;
}

/**
 * Calculate single point Psi and Delta for a given state
 */
export function calculatePoint(
  ambient: Ambient,
  layers: Layer[],
  substrate: Substrate,
  wavelengthNm: number,
  aoiDeg: number,
  values?: StackParameterValues
): SolverResult {
  if (!(Number.isFinite(ambient.n) && Number.isFinite(ambient.k))) {
    throw nonFiniteOpticalError('環境介質', `n=${ambient.n}, k=${ambient.k}`, wavelengthNm, aoiDeg);
  }
  const ambientN = new Complex(ambient.n, ambient.k);
  if(substrate.measured&&substrate.oxide?.enabled)throw new Error('實測裸晶圓基板已包含表面效應，不另加氧化層');
  if(substrate.measured?.kind==='pseudo'&&(substrate.measured.ambient.n!==ambient.n||substrate.measured.ambient.k!==ambient.k))throw new Error('逐角度基板的反算環境與薄膜環境不一致，請重新匯入裸晶圓');
  const substrateN = evaluateSubstrateOpticalConstants(substrate, wavelengthNm,aoiDeg,values?.substrate,true);

  const layerStates: LayerOpticalState[] = layers.map((l, i) => {
    const opt = rawLayerNk(l, wavelengthNm, values?.layers[i] ?? parameterValues(l.parameters));
    if (!(Number.isFinite(opt.n) && Number.isFinite(opt.k) && Number.isFinite(l.thickness))) {
      throw nonFiniteOpticalError(`第 ${i + 1} 層「${l.name}」`, `n=${opt.n}, k=${opt.k}, 厚度=${l.thickness} nm`, wavelengthNm, aoiDeg);
    }
    return { thicknessNm: l.thickness, N: new Complex(opt.n, opt.k), name: l.name };
  });

  return solveEllipsometryTMM(ambientN, expandSubstrateOxide(layerStates,substrate,wavelengthNm), substrateN, wavelengthNm, aoiDeg);
}

/**
 * Evaluate spectrum for all experimental data points
 */
export function calculateSpectrum(
  ambient: Ambient,
  layers: Layer[],
  substrate: Substrate,
  points: EllipsometryDataPoint[]
): EllipsometryDataPoint[] {
  const values = stackParameterValues(layers, substrate);
  return points.map((pt) => {
    const res = calculatePoint(ambient, layers, substrate, pt.wavelength, pt.aoi, values);

    // Delta shortest circular difference
    let deltaDiff = res.deltaDeg - pt.deltaExp;
    while (deltaDiff > 180) deltaDiff -= 360;
    while (deltaDiff < -180) deltaDiff += 360;

    const psiDiff = res.psiDeg - pt.psiExp;

    return {
      ...pt,
      psiCalc: res.psiDeg,
      deltaCalc: res.deltaDeg,
      psiResidual: psiDiff,
      deltaResidual: deltaDiff,
    };
  });
}
