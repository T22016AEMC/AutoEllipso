/// <reference lib="webworker" />
/** Runs the auto-fit (target model, layers) off the main thread. One job per message; stopping = the client terminates the worker. */
import { runAutofit } from './target';
import type { AutofitOptions, AutofitProgress, AutofitResult, PsiDeltaPoint } from './types';

export type AutofitRequest = { type: 'fit'; jobId: string; points: PsiDeltaPoint[]; options: Partial<AutofitOptions> };
export type AutofitResponse =
  | { type: 'progress'; jobId: string; progress: AutofitProgress }
  | { type: 'partial'; jobId: string; result: AutofitResult }
  | { type: 'result'; jobId: string; result: AutofitResult; workerMs: number }
  | { type: 'error'; jobId: string; message: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;
ctx.onmessage = (e: MessageEvent<AutofitRequest>) => {
  const m = e.data;
  if (m.type !== 'fit') return;
  const t0 = performance.now();
  try {
    const result = runAutofit(m.points, m.options, { onProgress: progress => ctx.postMessage({ type: 'progress', jobId: m.jobId, progress } satisfies AutofitResponse), onPartial: r => ctx.postMessage({ type: 'partial', jobId: m.jobId, result: r } satisfies AutofitResponse) });
    ctx.postMessage({ type: 'result', jobId: m.jobId, result, workerMs: performance.now() - t0 } satisfies AutofitResponse);
  } catch (err) {
    ctx.postMessage({ type: 'error', jobId: m.jobId, message: err instanceof Error ? err.message : String(err) } satisfies AutofitResponse);
  }
};
