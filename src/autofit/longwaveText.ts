/** Texts and thresholds of the long-wave check (longwave.ts) that the screen, the client and the summary share. No imports. */
/** The free-k result is adopted when its MSE is at most (1 − LONGWAVE_GAIN) × the normal fit's MSE. */
export const LONGWAVE_GAIN = 0.10;
/**
 * The free-k thickness is adopted only when its own ± exists and is at most this fraction of the new thickness (a thickness that is held
 * fixed is exempt). Basis: single-angle synthetic data, 24 sets, of which 18 gave a worse thickness with free k, the largest deviation
 * 21 %; a ± above 5 % means the data cannot fix the thickness.
 */
export const LONGWAVE_MAX_PM = 0.05;
/** The fit and the normal-fit warnings count at this MSE and above for the single-angle note. */
export const LONGWAVE_SINGLE_ANGLE_MSE = 1.5;
export const LONGWAVE_STAGE = '檢查長波吸收';
/** The user stopped the check: the normal result is what is shown. */
export const LONGWAVE_STOPPED_NOTE = '長波吸收檢查被停止，沒有做完；結果是原假設（透明波段 k = 0）的結果。';

import type { AutofitResult } from './types';
export const LONGWAVE_BUTTON_FREE = '不假設長波透明';
export const LONGWAVE_BUTTON_BACK = '改回假設長波透明';
/** The offer (all three conditions hold): what both assumptions give. Shown while the transparent result is on screen, next to the button (null: no offer). */
export function longwaveOfferNote(res: AutofitResult): string | null {
  const o = res.longwave?.offer;
  if (!o || res.longwave?.adopted) return null;
  return `長波可能有吸收。假設長波透明：膜厚 ${o.transparent.thicknessNm.toFixed(2)} nm、MSE ${o.transparent.mse.toFixed(2)}；不假設：${o.free.thicknessNm.toFixed(2)} nm、MSE ${o.free.mse.toFixed(2)}。`;
}
/** The line shown when the free-k result is on screen because the user pressed the button (null: not the case). */
export function longwaveAdoptedNote(res: AutofitResult): string | null {
  const lw = res.longwave;
  if (!lw?.adopted || !lw.other) return null;
  return `這片膜在長波仍有吸收，已不假設長波透明。原假設下：膜厚 ${lw.other.thicknessNm.toFixed(2)} nm、MSE ${lw.other.mse.toFixed(2)}。`;
}
/** One angle only, and the fit is poor (MSE above LONGWAVE_SINGLE_ANGLE_MSE or any fit warning): the detailed result says the check could not be made (null: nothing to say). */
export const LONGWAVE_SINGLE_ANGLE_NOTE = '只用 1 個角度，無法檢查長波是否有吸收。';
export function longwaveSingleAngleNote(res: AutofitResult): string | null {
  if (!res.longwave?.singleAngle) return null;
  return res.mse > LONGWAVE_SINGLE_ANGLE_MSE || res.warnings.length > 0 ? LONGWAVE_SINGLE_ANGLE_NOTE : null;
}
/** The MSE fell enough but the data cannot fix the thickness again: the shown result stays; a reminder, not an error (null: not the case). */
export const LONGWAVE_INSUFFICIENT_NOTE = '長波可能有吸收，但這份資料不足以重新決定膜厚，目前的 ± 可能偏小。建議增加量測角度。';
export function longwaveInsufficientNote(res: AutofitResult): string | null {
  return res.longwave?.refused ? LONGWAVE_INSUFFICIENT_NOTE : null;
}
/** The normal result was kept and the free-k thickness differs from it by more than the ±: the line for the detailed result (null: nothing to say). */
export function longwaveKeptNote(res: AutofitResult): string | null {
  const lw = res.longwave;
  if (!lw || lw.adopted || !lw.other || lw.refused || lw.offer) return null;
  const e = res.uncertainty?.entries.find(q => q.role === 'thickness'), pm = e?.status === 'ok' && e.pm !== undefined ? e.pm : 0;
  if (!(Math.abs(lw.other.thicknessNm - res.thicknessNm) > pm) || lw.other.thicknessNm.toFixed(2) === res.thicknessNm.toFixed(2)) return null;
  return `若不假設長波透明：膜厚 ${lw.other.thicknessNm.toFixed(2)} nm、MSE ${lw.other.mse.toFixed(2)}。改善不到 ${Math.round(LONGWAVE_GAIN * 100)}%，未採用。`;
}
/** The line of the summary TXT: which result was adopted and the other one's thickness and MSE (null: the check did not run). */
export function longwaveSummaryLine(res: AutofitResult): string | null {
  const lw = res.longwave;
  if (!lw) return null;
  if (lw.offer && !lw.adopted) return `長波吸收檢查：目前採用「假設長波透明」的結果（預設，不是使用者選的）；不假設長波透明：膜厚 ${lw.offer.free.thicknessNm.toFixed(3)} nm、MSE ${lw.offer.free.mse.toFixed(3)}（MSE 降低 ${(100 * (lw.gain ?? 0)).toFixed(1)}%，三個條件都成立）。結果區的按鈕「${LONGWAVE_BUTTON_FREE}」可以改用那一個。`;
  if (lw.adopted && lw.userChosen) return `長波吸收檢查：採用「不假設長波透明」的結果（使用者按了「${LONGWAVE_BUTTON_FREE}」選的；所有 k 節點放開，MSE 降低 ${(100 * (lw.gain ?? 0)).toFixed(1)}%）；假設長波透明（預設）：膜厚 ${lw.other!.thicknessNm.toFixed(3)} nm、MSE ${lw.other!.mse.toFixed(3)}`;
  if (lw.singleAngle) { const t = longwaveSingleAngleNote(res); return t ? `長波吸收檢查：沒有做；${t}` : null; }
  if (lw.refused && lw.other) {
    const pm = lw.refused.newPm;
    return `長波吸收檢查：採用原假設（透明波段 k = 0）的結果；不假設長波透明：膜厚 ${lw.other.thicknessNm.toFixed(3)} nm、MSE ${lw.other.mse.toFixed(3)}（MSE 降低 ${(100 * (lw.gain ?? 0)).toFixed(1)}%，但新膜厚的 ± ${pm === undefined ? '無法判定或停在邊界' : `${pm.toFixed(3)} nm，超過新膜厚的 ${Math.round(LONGWAVE_MAX_PM * 100)}%`}，這份資料不足以重新決定膜厚，未採用；長波可能有吸收，目前的 ± 可能偏小，建議增加量測角度。採用的是「假設長波透明」的結果，預設，不是使用者選的）`;
  }
  if (lw.adopted && lw.other) return `長波吸收檢查：採用「不假設長波透明」的結果（所有 k 節點放開，MSE 降低 ${(100 * (lw.gain ?? 0)).toFixed(1)}%）；原假設（透明波段 k = 0）：膜厚 ${lw.other.thicknessNm.toFixed(3)} nm、MSE ${lw.other.mse.toFixed(3)}`;
  if (lw.other) return `長波吸收檢查：採用原假設（透明波段 k = 0）的結果；不假設長波透明：膜厚 ${lw.other.thicknessNm.toFixed(3)} nm、MSE ${lw.other.mse.toFixed(3)}（MSE 降低 ${(100 * (lw.gain ?? 0)).toFixed(1)}%，不到 ${Math.round(LONGWAVE_GAIN * 100)}%，未採用；預設，不是使用者選的）`;
  return '長波吸收檢查：採用原假設（透明波段 k = 0）的結果；放開 k 後 MSE 幾乎沒有降低，沒有再往下算（預設，不是使用者選的）。';
}
