/** Short notes about what a result does and does not contain. Words only: nothing here changes a result. */
import type { AutofitResult } from './types';

/** From this thickness on, a missing native oxide (1–3 nm) is at most a few percent of the film and is not mentioned. */
export const OXIDE_NOTE_MAX_NM = 100;

/** Single film on the built-in Si table without any oxide: the oxide of the wafer is then counted as film. null = nothing to say. */
export function oxideNote(r: AutofitResult): string | null {
  const layers = r.stack?.solutions[0]?.layers.length ?? 1;
  if (layers !== 1 || r.options.substrate.kind !== 'si' || r.options.oxideNm > 0 || r.blankBase || r.thinFilm?.blank) return null;
  return r.thicknessNm < OXIDE_NOTE_MAX_NM ? '氧化層：未設定，膜厚可能包含基板的氧化層（通常 1–3 nm）。可在「擬合設定」用空白片求出' : null;
}

/**
 * What became of 「入射角偏移」 when it was switched on:
 * fitted = the value was found; kept = looked for, but it did not improve the fit enough, so 0 stays; none = this kind of fit has no angle offset.
 */
export function angleState(r: AutofitResult): 'fitted' | 'kept' | 'none' | null {
  if (r.thinFilm || r.blankBase) return 'fitted';
  if (!r.options.fitAoiShift) return null;
  if (r.aoiShiftDeg !== 0) return 'fitted';
  const known = !!r.stack && r.stack.solutions[0].layers.every(l => l.model === 'nk');   // known n, k in every layer: the angle was looked for (target.ts)
  return (r.stack && !known) || r.scan ? 'none' : 'kept';
}
export const ANGLE_NONE = '沒有擬合';
export const ANGLE_NONE_WHY = '要擬合 n/k 的多層膜與膜厚掃描不支援入射角偏移';
export const ANGLE_KEPT_WHY = '已找過，擬合沒有明顯改善，維持 0';
