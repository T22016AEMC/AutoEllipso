/**
 * 「用空白片求氧化層」: the thickness of one SiO2 layer on the built-in Si, fitted to a bare wafer together with the angle offset.
 *
 * It is asked from a bare wafer and never from a coated one: under a film the oxide can hardly be told from the film itself
 * (similar n), and the lowest MSE then often points to no oxide at all.
 * One SiO2 layer (no interface layer) because that is the layer the fits of films use.
 */
import { ncsFromPsiDelta } from './kernel';
import { ncsStack } from './layered';
import { boundedLsq } from './lsq';
import { Problem } from './problem';
import { DEFAULT_OXIDE_MATERIAL, getOxideMaterial } from '../optics/oxideMaterials';
import type { PsiDeltaPoint } from './types';

/** Above this wavelength light reflected from the back of a silicon wafer can reach the detector. */
export const BLANK_MAX_NM = 1000;
export const BLANK_OXIDE_MAX_NM = 20;
export const BLANK_OXIDE_POOR_MSE = 10;
/** Thicker than a native oxide usually is: still usable (thermal oxide), but the file may be a coated wafer. */
export const NATIVE_OXIDE_MAX_NM = 4;
const SHIFT_DEG = 1, MIN_POINTS = 10;

export interface BlankOxide { oxideNm: number; aoiShiftDeg: number; mse: number; nPoints: number; rangeNm: [number, number]; aoisDeg: number[] }

/** Throws an Error with a message for the user when the file cannot give an oxide thickness. */
export function oxideFromBlank(points: readonly PsiDeltaPoint[]): BlankOxide {
  const use = points.filter(p => p.wavelengthNm <= BLANK_MAX_NM && [p.wavelengthNm, p.aoiDeg, p.psiDeg, p.deltaDeg].every(Number.isFinite));
  if (use.length < MIN_POINTS) throw new Error(`空白片在 ${BLANK_MAX_NM} nm 以下的數據太少，不能求氧化層。`);
  const P = new Problem(use, { fitMinNm: null, fitMaxNm: null, aois: null, oxideNm: 0, substrate: { kind: 'si' } });
  const nw = P.wl.length, mat = getOxideMaterial(DEFAULT_OXIDE_MATERIAL), m = 3 * P.nObs;
  const re = new Float64Array(nw), im = new Float64Array(nw), meas = new Float64Array(m);
  for (let i = 0; i < nw; i++) { const v = mat.calculate(P.wl[i]); re[i] = v.n * v.n - v.k * v.k; im[i] = 2 * v.n * v.k; }
  P.source.forEach((p, o) => ncsFromPsiDelta(p.psiDeg, p.deltaDeg, meas, 3 * o));
  const q1 = new Float64Array(3), q2 = new Float64Array(3), eR = new Float64Array(1), eI = new Float64Array(1), d = new Float64Array(1);
  const f = (x: ArrayLike<number>) => {
    P.setShift(x[1]);
    const out = new Float64Array(m);
    d[0] = x[0];
    for (let o = 0; o < P.nObs; o++) { const w = P.obsW[o]; eR[0] = re[w]; eI[0] = im[w]; ncsStack(1, eR, eI, d, P.wl[w], P.sin2(o), P.subR[w], P.subI[w], q1, q2, out, 3 * o); }
    for (let i = 0; i < m; i++) out[i] -= meas[i];
    return out;
  };
  const q = [1, 3, 10].map(d0 => boundedLsq({ f }, [d0, 0], { lb: [0, -SHIFT_DEG], ub: [BLANK_OXIDE_MAX_NM, SHIFT_DEG], xScale: [1, 0.1], maxNfev: 200, ftol: 1e-12 })).reduce((a, b) => (b.S < a.S ? b : a));
  const mse = 1000 * Math.sqrt(q.S / Math.max(1, m - 2));
  if (!(mse <= BLANK_OXIDE_POOR_MSE) || q.x[0] >= BLANK_OXIDE_MAX_NM - 1e-6) throw new Error(`這份數據不像只有氧化層的空白片（MSE ${mse.toFixed(1)}），沒有填入。請確認檔案是沒有塗膜的矽晶圓。`);
  return { oxideNm: q.x[0], aoiShiftDeg: q.x[1], mse, nPoints: P.nObs, rangeNm: [P.wl[0], P.wl[nw - 1]], aoisDeg: [...P.aois] };
}

/** What was found, in one line, and what to look at (null = nothing). */
export function blankOxideText(name: string, r: BlankOxide): { line: string; note: string | null } {
  const notes = [
    r.oxideNm > NATIVE_OXIDE_MAX_NM ? `比一般自然氧化層（1–3 nm）厚，請確認檔案是沒有塗膜的空白片。` : '',
    Math.abs(r.aoiShiftDeg) >= 0.05 ? `這台橢圓儀的入射角偏移約 ${r.aoiShiftDeg.toFixed(3)}°，單層膜擬合建議開啟「空白片校正」或勾選「入射角偏移」。` : '',
  ].filter(Boolean);
  return { line: `已填入 ${r.oxideNm.toFixed(2)} nm，由「${name}」求出（MSE ${r.mse.toFixed(2)}，${r.rangeNm[0].toFixed(0)}–${r.rangeNm[1].toFixed(0)} nm）`, note: notes.join('') || null };
}
