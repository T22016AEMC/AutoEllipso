/// <reference lib="webworker" />
// One step of the manual page (src/autofit/manualFit.ts). The calculation is synchronous; stopping terminates the worker.
import type { ManualFitState, ManualInput } from '../autofit/manualFit';
import { runManualStep } from '../autofit/manualStack';
export type ManualWorkerRequest = { type: 'run'; input: ManualInput };
export type ManualWorkerResponse =
  | { type: 'progress'; stage: string; fraction: number }
  | { type: 'result'; state: ManualFitState }
  | { type: 'error'; name: string; message: string };
const scope = self as unknown as DedicatedWorkerGlobalScope;
scope.onmessage = (event: MessageEvent<ManualWorkerRequest>) => {
  if (event.data.type !== 'run') return;
  try {
    const state = runManualStep(event.data.input, { onProgress: p => scope.postMessage({ type: 'progress', ...p } satisfies ManualWorkerResponse) });
    scope.postMessage({ type: 'result', state } satisfies ManualWorkerResponse);
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e));
    scope.postMessage({ type: 'error', name: err.name, message: err.message } satisfies ManualWorkerResponse);
  }
};
