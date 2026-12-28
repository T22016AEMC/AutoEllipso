/// <reference lib="webworker" />
// The 唯一性檢查 of the manual page (src/autofit/uniqueness.ts). Synchronous; stopping terminates the worker. It works on a copy of the layers.
import type { AutofitOptions, PsiDeltaPoint } from '../autofit/types';
import { contextOf, stepOptions, type ManualFitState } from '../autofit/manualFit';
import { ensureLayers, layersOf } from '../autofit/manualStack';
import { uniqTargets, uniquenessScan, type UniqResult } from '../autofit/uniqueness';
export interface UniqInput { points: PsiDeltaPoint[]; options: Partial<AutofitOptions>; state: ManualFitState; targetKey: string; lo: number; hi: number; n: number }
export type UniqWorkerRequest = { type: 'run'; input: UniqInput };
export type UniqWorkerResponse =
  | { type: 'progress'; stage: string; fraction: number }
  | { type: 'result'; result: UniqResult }
  | { type: 'error'; name: string; message: string };
const scope = self as unknown as DedicatedWorkerGlobalScope;
scope.onmessage = (event: MessageEvent<UniqWorkerRequest>) => {
  if (event.data.type !== 'run') return;
  try {
    const inp = event.data.input, st = ensureLayers(inp.state), layers = layersOf(st);
    const ctx = contextOf(inp.points, stepOptions(inp.options, st.settings));
    if (st.base) ctx.P.setShift(st.base.aoiShiftDeg);
    const target = uniqTargets(layers).find(t => t.key === inp.targetKey);
    if (!target) throw new Error('找不到要掃描的參數（它可能已不是 fit 狀態）。');
    const result = uniquenessScan(ctx, layers, target, inp.lo, inp.hi, inp.n, { onProgress: p => scope.postMessage({ type: 'progress', ...p } satisfies UniqWorkerResponse) });
    scope.postMessage({ type: 'result', result } satisfies UniqWorkerResponse);
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e));
    scope.postMessage({ type: 'error', name: err.name, message: err.message } satisfies UniqWorkerResponse);
  }
};
