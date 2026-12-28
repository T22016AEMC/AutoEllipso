/**
 * The model the user chose last on the auto page, kept in this browser only (localStorage). Never part of a project file.
 * Reading or writing can fail (private mode, storage off): nothing then changes for the user.
 */
import { MODEL_KEYS } from '../autofit/layerModels';
import type { ModelKey } from '../autofit/types';

export const LAST_MODEL_KEY = 'autoellipso.autoPage.lastModel';
/** What can be applied to a layer without anything else: no known-n/k (needs a file) and no mixed oscillators (not on this page). */
const REMEMBERABLE = MODEL_KEYS.filter(k => k !== 'nk' && k !== 'multi_oscillator');

export function readLastModel(): ModelKey | null {
  try {
    const v = globalThis.localStorage?.getItem(LAST_MODEL_KEY);
    return v && (REMEMBERABLE as string[]).includes(v) ? (v as ModelKey) : null;
  } catch { return null; }
}
export function rememberModel(m: ModelKey): void {
  try { if ((REMEMBERABLE as string[]).includes(m)) globalThis.localStorage?.setItem(LAST_MODEL_KEY, m); } catch { /* not remembered; the choice itself still works */ }
}
