/** Texts and thresholds of the long-wave check (longwave.ts) that the screen, the client and the summary share. No imports. */
/** The free-k result is adopted when its MSE is at most (1 − LONGWAVE_GAIN) × the normal fit's MSE. */
export const LONGWAVE_GAIN = 0.10;
export const LONGWAVE_STAGE = '檢查長波吸收';
/** The user stopped the check: the normal result is what is shown. */
export const LONGWAVE_STOPPED_NOTE = '長波吸收檢查被停止，沒有做完；結果是原假設（透明波段 k = 0）的結果。';

import type { AutofitResult } from './types';
/** The line shown when the free-k result was adopted (null: not the case). */
export function longwaveAdoptedNote(res: AutofitResult): string | null {
  const lw = res.longwave;
  if (!lw?.adopted || !lw.other) return null;
  return `這片膜在長波仍有吸收，已不假設長波透明。原假設下：膜厚 ${lw.other.thicknessNm.toFixed(2)} nm、MSE ${lw.other.mse.toFixed(2)}。`;
}
/** The normal result was kept and the free-k thickness differs from it by more than the ±: the line for the detailed result (null: nothing to say). */
export function longwaveKeptNote(res: AutofitResult): string | null {
  const lw = res.longwave;
  if (!lw || lw.adopted || !lw.other) return null;
  const e = res.uncertainty?.entries.find(q => q.role === 'thickness'), pm = e?.status === 'ok' && e.pm !== undefined ? e.pm : 0;
  if (!(Math.abs(lw.other.thicknessNm - res.thicknessNm) > pm) || lw.other.thicknessNm.toFixed(2) === res.thicknessNm.toFixed(2)) return null;
  return `若不假設長波透明：膜厚 ${lw.other.thicknessNm.toFixed(2)} nm、MSE ${lw.other.mse.toFixed(2)}。改善不到 ${Math.round(LONGWAVE_GAIN * 100)}%，未採用。`;
}
/** The line of the summary TXT: which result was adopted and the other one's thickness and MSE (null: the check did not run). */
export function longwaveSummaryLine(res: AutofitResult): string | null {
  const lw = res.longwave;
  if (!lw) return null;
  if (lw.adopted && lw.other) return `長波吸收檢查：採用「不假設長波透明」的結果（所有 k 節點放開，MSE 降低 ${(100 * (lw.gain ?? 0)).toFixed(1)}%）；原假設（透明波段 k = 0）：膜厚 ${lw.other.thicknessNm.toFixed(3)} nm、MSE ${lw.other.mse.toFixed(3)}`;
  if (lw.other) return `長波吸收檢查：採用原假設（透明波段 k = 0）的結果；不假設長波透明：膜厚 ${lw.other.thicknessNm.toFixed(3)} nm、MSE ${lw.other.mse.toFixed(3)}（MSE 降低 ${(100 * (lw.gain ?? 0)).toFixed(1)}%，不到 ${Math.round(LONGWAVE_GAIN * 100)}%，未採用）`;
  return '長波吸收檢查：採用原假設（透明波段 k = 0）的結果；放開 k 後 MSE 幾乎沒有降低，沒有再往下算。';
}
