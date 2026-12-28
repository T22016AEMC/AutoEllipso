import { useCallback, useEffect, useRef, useState } from 'react';
import type { UniqResult } from '../autofit/uniqueness';
import type { UniqInput, UniqWorkerResponse } from '../workers/uniqueness.worker';

/** Runs the 唯一性檢查 in a worker; `stop` terminates it (the calculation is synchronous). Nothing of the page's model is shared with it. */
export function useUniquenessRun() {
  const worker = useRef<Worker | null>(null), reject = useRef<((e: Error) => void) | null>(null);
  const [busy, setBusy] = useState(false), [progress, setProgress] = useState<{ stage: string; fraction: number } | null>(null);
  const end = useCallback(() => { worker.current?.terminate(); worker.current = null; reject.current = null; }, []);
  const stop = useCallback(() => { const r = reject.current; end(); r?.(Object.assign(new Error('已停止'), { name: 'AbortError' })); }, [end]);
  useEffect(() => () => end(), [end]);
  const run = useCallback((input: UniqInput): Promise<UniqResult> => {
    stop(); setBusy(true); setProgress(null);
    return new Promise<UniqResult>((resolve, rej) => {
      let w: Worker;
      try { w = new Worker(new URL('../workers/uniqueness.worker.ts', import.meta.url), { type: 'module' }); } catch (e) { setBusy(false); rej(new Error('無法啟動計算：' + String(e))); return; }
      worker.current = w; reject.current = rej;
      const done = () => { if (worker.current === w) end(); setBusy(false); setProgress(null); };
      w.onmessage = (ev: MessageEvent<UniqWorkerResponse>) => {
        const r = ev.data;
        if (r.type === 'progress') setProgress({ stage: r.stage, fraction: r.fraction });
        else if (r.type === 'result') { done(); resolve(r.result); }
        else { done(); rej(Object.assign(new Error(r.message), { name: r.name })); }
      };
      w.onerror = ev => { ev.preventDefault(); done(); rej(new Error('計算中斷：' + (ev.message || '瀏覽器資源不足或腳本載入失敗'))); };
      w.postMessage({ type: 'run', input });
    }).finally(() => { setBusy(false); setProgress(null); });
  }, [stop]);
  return { run, stop, busy, progress };
}
