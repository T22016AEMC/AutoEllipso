/**
 * High-level Spectroscopic Ellipsometry Calculator
 * Evaluates the full layer stack across experimental or simulated spectra.
 */
import {
  Ambient,
  Layer,
  Substrate,
  EllipsometryDataPoint,
} from '../types/ellipsometry';
import { Complex } from '../optics/complex';
import { modelRegistry } from '../modelRegistry/registry';
import { solveEllipsometryTMM, LayerOpticalState, SolverResult } from './transferMatrix';
import {expandSubstrateOxide} from './substrateOxide';
import {measuredSubstrateIndex} from './measuredSubstrate';

/**
 * Extract active optical constants for a given layer at a specific wavelength
 */
export function evaluateLayerOpticalConstants(
  layer: Layer,
  wavelengthNm: number
): Complex {
  const model = modelRegistry.get(layer.modelId);
  if (!model) {
    throw new Error(`Unknown layer model ID: ${layer.modelId}`);
  }

  const paramValues: Record<string, number> = {};
  for (const [key, p] of Object.entries(layer.parameters)) {
    paramValues[key] = p.current;
  }

  const opt = model.calculate(wavelengthNm, paramValues);
  return new Complex(opt.n, opt.k);
}

/** Complex is immutable, so cached instances may be shared. Cleared wholesale if it ever grows unreasonably. */
const MAX_CACHED_WAVELENGTHS = 100_000;
const siliconIndexCache = new Map<number, Complex>();

/**
 * Extract optical constants for the substrate at a specific wavelength
 */
export function evaluateSubstrateOpticalConstants(
  substrate: Substrate,
  wavelengthNm: number,aoiDeg?:number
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

  const paramValues: Record<string, number> = {};
  for (const [key, p] of Object.entries(substrate.parameters)) {
    paramValues[key] = p.current;
  }

  const opt = model.calculate(wavelengthNm, paramValues);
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
  aoiDeg: number
): SolverResult {
  const ambientN = new Complex(ambient.n, ambient.k);
  if(substrate.measured&&substrate.oxide?.enabled)throw new Error('實測裸晶圓基板已包含表面效應，不另加氧化層');
  if(substrate.measured?.kind==='pseudo'&&(substrate.measured.ambient.n!==ambient.n||substrate.measured.ambient.k!==ambient.k))throw new Error('逐角度基板的反算環境與薄膜環境不一致，請重新匯入裸晶圓');
  const substrateN = evaluateSubstrateOpticalConstants(substrate, wavelengthNm,aoiDeg);

  const layerStates: LayerOpticalState[] = layers.map((l) => ({
    thicknessNm: l.thickness,
    N: evaluateLayerOpticalConstants(l, wavelengthNm),
  }));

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
  return points.map((pt) => {
    const res = calculatePoint(ambient, layers, substrate, pt.wavelength, pt.aoi);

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
