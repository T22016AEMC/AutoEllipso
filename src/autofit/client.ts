/** Main-thread side of the auto-fit worker. stop() terminates the worker immediately. */
import type { AutofitResponse } from './autofit.worker';
import { LONGWAVE_STOPPED_NOTE } from './longwaveText';
import type { AutofitOptions, AutofitProgress, AutofitResult, PsiDeltaPoint } from './types';

export class AutofitStopped extends Error { constructor() { super('已停止'); this.name = 'AbortError'; } }

export interface AutofitJob { promise: Promise<{ result: AutofitResult; workerMs: number }>; stop: () => void }

export function startAutofit(points: PsiDeltaPoint[], options: Partial<AutofitOptions>, onProgress?: (p: AutofitProgress) => void): AutofitJob {
  const worker = new Worker(new URL('./autofit.worker.ts', import.meta.url), { type: 'module' });
  const jobId = Math.random().toString(36).slice(2);
  let reject: (e: Error) => void = () => {}, resolve: (v: { result: AutofitResult; workerMs: number }) => void = () => {};
  let partial: AutofitResult | null = null;   // the normal result, complete, while the long-wave check is still running
  const promise = new Promise<{ result: AutofitResult; workerMs: number }>((res, rej) => {
    reject = rej; resolve = res;
    worker.onmessage = (e: MessageEvent<AutofitResponse>) => {
      const m = e.data;
      if (m.jobId !== jobId) return;
      if (m.type === 'progress') onProgress?.(m.progress);
      else if (m.type === 'partial') partial = m.result;
      else if (m.type === 'result') { worker.terminate(); res({ result: m.result, workerMs: m.workerMs }); }
      else { worker.terminate(); rej(new Error(m.message)); }
    };
    worker.onerror = ev => { ev.preventDefault(); worker.terminate(); rej(new Error('擬合中斷：' + (ev.message || '瀏覽器資源不足或程式載入失敗'))); };
  });
  worker.postMessage({ type: 'fit', jobId, points, options });
  // stopping while only the long-wave check is left keeps the normal result (the check was not finished, and it says so)
  return { promise, stop: () => {
    worker.terminate();
    if (partial) resolve({ result: { ...partial, notes: [...partial.notes, LONGWAVE_STOPPED_NOTE] }, workerMs: 0 });
    else reject(new AutofitStopped());
  } };
}
