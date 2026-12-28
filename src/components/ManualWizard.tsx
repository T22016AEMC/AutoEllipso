import React, { useMemo, useRef, useState } from 'react';
import { cauchyN } from '../autofit/cauchy';
import { contextOf, evaluate, plain, runManualFitStage, stepOptions, type Ctx, type ManualFitState, type ManualOp } from '../autofit/manualFit';
import type { AutofitOptions, PsiDeltaPoint, ThicknessScan } from '../autofit/types';
import { useManualFitRun } from '../hooks/useManualFitRun';
import { ThicknessScanChart } from '../unified/ThicknessScanChart';
import { ManualCurves } from './ManualCurves';
import { ModelEditor, showParam, showThickness } from './ManualModelEditor';
import { editorHandlers } from './manualEditing';

const STEPS = ['初始值', 'B-Spline', 'Gen-Osc', '完成'] as const;
const btn = 'mw-btn';
const fmt = (v: number | null | undefined, d = 3) => (v === null || v === undefined ? '—' : Number.isFinite(v) ? v.toFixed(d) : '無法計算');

export interface WizardProps {
  points: PsiDeltaPoint[];
  /** Engine options for the film; `range` replaces the thickness range of the layer (a thickness picked on the scan). */
  optionsFor: (range?: [number, number] | null) => Partial<AutofitOptions>;
  initial: ManualFitState;
  substrateText: string;
  onOpenSettings: () => void;
  /** 完成: the working state (model, B-spline result…) goes back to the main screen. */
  onFinish: (st: ManualFitState) => void;
  onCancel: () => void;
}

/** 建立新模型: the stages of the engine shown as four steps (資料檢查與粗掃在背景做；有問題才提示). Nothing reaches the main screen until 完成. */
export function ManualWizard(w: WizardProps) {
  const [step, setStep] = useState(0);
  const [ws, setWs] = useState<ManualFitState>(() => ({ ...w.initial, candidates: [], done: {}, sig: {}, model: undefined, base: undefined, genosc: undefined, restore: null, fitted: false }));
  const wsRef = useRef(ws); wsRef.current = ws;
  const [range, setRange] = useState<[number, number] | null | undefined>(undefined);   // thickness picked on the scan
  const [pickedNm, setPickedNm] = useState<number | null>(null);
  const [scanKept, setScanKept] = useState<ThicknessScan | null>(null);   // the curve stays on screen after a thickness was picked from it
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);   // a chain of steps is running (the worker is idle for a moment between two of them)
  const runner = useManualFitRun();
  const options = useMemo(() => w.optionsFor(range), [w, range]);
  const set = (next: ManualFitState) => { wsRef.current = next; setWs(next); };

  const exec = async (op: ManualOp, opts = options): Promise<ManualFitState> => {
    const next = await runner.run({ op, points: w.points, options: opts, state: plain(wsRef.current) });
    set(next);
    return next;
  };
  const guard = async (f: () => Promise<void>) => {
    setError(''); setWorking(true);
    try { await f(); } catch (e) { setError((e as Error).name === 'AbortError' ? '已停止。' : (e as Error).message); } finally { setWorking(false); }
  };

  /** 初始值: data check, coarse scan and Cauchy in the background; a film with no transparent region also gets its thickness scan. */
  const computeInitial = () => guard(async () => {
    setRange(undefined); setPickedNm(null); setScanKept(null);
    const opts = w.optionsFor(undefined);
    await exec('data', opts); await exec('coarse', opts);
    const s = await exec('cauchy', opts);
    if (s.cauchy?.noTransparent) await exec('bspline', opts);
  });
  const pick = (nm: number) => guard(async () => {
    setScanKept(wsRef.current.base?.scan ?? scanKept); setRange([nm, nm]); setPickedNm(nm);
    const opts = w.optionsFor([nm, nm]);
    await exec('bspline', opts);
  });

  const ctx: Ctx | null = useMemo(() => {
    if (!ws.model) return null;
    try { const c = contextOf(w.points, options); if (ws.base) c.P.setShift(ws.base.aoiShiftDeg); return c; } catch { return null; }
  }, [!!ws.model, ws.base, w.points, options]);   // eslint-disable-line react-hooks/exhaustive-deps
  const live = useMemo(() => (ctx && ws.model ? evaluate(ctx, ws.model) : null), [ctx, ws.model]);
  const handlers = editorHandlers({
    getModel: () => wsRef.current.model!, apply: (_k, m) => set({ ...wsRef.current, model: m, fitted: false }), ctx: () => ctx, target: () => wsRef.current.target ?? wsRef.current.base ?? null,
    fallbackCtx: () => contextOf(w.points, options), fail: setError,
  });

  const c = ws.cauchy, b = ws.base;
  const busy = runner.busy || working;
  const nextDisabled = busy || (step === 0 && !ws.done.cauchy) || (step === 1 && !(ws.done.bspline && b)) || (step === 2 && !ws.model);
  const setSettings = (patch: Partial<ManualFitState['settings']>) => set({ ...wsRef.current, settings: { ...wsRef.current.settings, ...patch } });
  const stage = runner.progress?.stage;
  const o2 = stepOptions(options, ws.settings);
  void o2;

  return (
    <div className="mw-overlay" role="dialog" aria-modal="true" aria-label="建立新模型" data-testid="wizard">
      <div className="mw-box">
        <header className="mw-head">
          <h2>建立新模型</h2>
          <span className="mw-sub" data-testid="wizard-subtitle">先建立一層，完成後可再新增其他層</span>
          <ol className="mw-steps" aria-label="步驟">{STEPS.map((s, i) => <li key={s} aria-current={step === i ? 'step' : undefined} className={step === i ? 'on' : i < step ? 'done' : ''}>{i + 1}. {s}</li>)}</ol>
          <button type="button" className="mw-x" aria-label="取消建立新模型" data-testid="wizard-cancel-x" onClick={w.onCancel}>✕</button>
        </header>
        <div className="mw-body">
          {busy && <p role="status" className="mw-note" data-testid="wizard-progress">{stage ?? '計算中…'}　<progress max={1} value={runner.progress?.fraction ?? 0} /></p>}
          {error && <p role="alert" className="mw-alert" data-testid="wizard-error">{error}</p>}
          {step === 0 && (
            <section data-testid="wizard-step-0">
              <p>先決定膜厚與折射率的初始值。資料檢查與粗掃會在背景自動做，有問題才會提示。</p>
              <button type="button" className={`${btn} primary`} data-testid="wizard-initial" disabled={busy} onClick={() => void computeInitial()}>計算初始值</button>
              {ws.data && ws.data.warnings.map((t, i) => <p key={i} role="alert" className="mw-alert">{t}</p>)}
              {ws.done.cauchy && c && (
                <div className="mw-result" data-testid="wizard-initial-result">
                  <p>資料：{ws.data?.nObs} 點、入射角 {ws.data?.aois.join('／')}°、{fmt(ws.data?.wlMin, 1)}–{fmt(ws.data?.wlMax, 1)} nm。</p>
                  <p>粗掃最低 MSE 在膜厚 {fmt(ws.coarse?.best.thicknessNm, 0)} nm。Cauchy（透明波段 ≥ {c.transparentMinNm} nm）：膜厚 {showThickness(c.thicknessNm)} nm，A／B／C = {showParam(c.A)}／{showParam(c.B)}／{showParam(c.C)}，MSE {fmt(c.mse)}。</p>
                  {c.notes.map((t, i) => <p key={i}>{t}</p>)}
                  {c.warnings.map((x, i) => <p key={i} role="alert" className="mw-alert">{x.message}{x.detail ? `（${x.detail}）` : ''}</p>)}
                  <div className="mw-charts">
                    {ws.coarse && <ManualCurves title="粗掃：MSE 對膜厚" testId="wizard-coarse" series={ws.coarse.curves.map((cv, i) => ({ name: `起點 n=${cv.n0}`, color: ['var(--accent)', 'var(--primary)', 'var(--measurement)', 'var(--warn)', 'var(--ok)'][i % 5], points: cv.thicknessNm.map((d, j) => [d, cv.mse[j]] as [number, number]) }))} />}
                    <ManualCurves title="Cauchy 的 n（k = 0）" testId="wizard-cauchy" series={[{ name: 'n', color: 'var(--accent)', points: Array.from({ length: 60 }, (_, i) => c.transparentMinNm + (1000 - c.transparentMinNm) * i / 59).map(x => [x, cauchyN(c, x)] as [number, number]) }]} />
                  </div>
                  {(b?.scan ?? scanKept) && (
                    <div data-testid="wizard-scan">
                      <p role="alert" className="mw-alert">這片膜整段波長都有吸收，膜厚用掃描找。點圖上的點可以固定膜厚再算一次；膜厚與 n/k 會互相補償，僅供參考。</p>
                      <ThicknessScanChart scan={(b?.scan ?? scanKept)!} adoptedNm={b?.thicknessNm ?? pickedNm ?? 0} pickedNm={pickedNm} busy={busy} onPick={nm => void pick(nm)} />
                    </div>
                  )}
                </div>
              )}
            </section>
          )}
          {step === 1 && (
            <section data-testid="wizard-step-1">
              <p>自由形式的 n、k（B-Spline），和自動擬合同一個計算。</p>
              <label><input type="checkbox" data-testid="wizard-kk" disabled={busy} checked={ws.settings.kk} onChange={e => setSettings({ kk: e.target.checked })} /> KK 一致的 B-Spline（預設關）</label>{' '}
              <button type="button" className={`${btn} primary`} data-testid="wizard-bspline" disabled={busy} onClick={() => void guard(async () => { await exec('bspline'); })}>{b ? '重新計算 B-Spline' : '計算 B-Spline'}</button>
              {b && (
                <div className="mw-result" data-testid="wizard-bspline-result">
                  <p>{b.thicknessUndetermined ? '膜厚無法唯一決定，僅供參考' : `膜厚 ${showThickness(b.thicknessNm)} nm`}；MSE {fmt(b.mse)}。</p>
                  {b.scan && <p role="alert" className="mw-alert">吸收膜的膜厚與 n/k 會互相補償，這個膜厚僅供參考；請用 TEM、XRR 或已知膜厚確認。</p>}
                  {b.notes.map((t, i) => <p key={i}>{t}</p>)}
                  {b.warnings.map((x, i) => <p key={i} role="alert" className="mw-alert">{x.message}</p>)}
                  <ManualCurves title="B-Spline 的 n、k" testId="wizard-nk" series={[{ name: 'n', color: 'var(--accent)', points: b.wavelengthNm.map((x, i) => [x, b.n[i]] as [number, number]) }, { name: 'k', color: 'var(--primary)', points: b.wavelengthNm.map((x, i) => [x, b.k[i]] as [number, number]) }]} />
                </div>
              )}
            </section>
          )}
          {step === 2 && (
            <section data-testid="wizard-step-2">
              <p>用振子逼近 B-Spline 的 n、k。可以自動建立，也可以直接改下面的表（多種類型混用）。</p>
              <div className="mw-row">
                <label>類型 <select aria-label="自動建立的振子類型" data-testid="build-kind" disabled={busy} value={ws.settings.oscKind} onChange={e => setSettings({ oscKind: e.target.value as ManualFitState['settings']['oscKind'] })}>
                  <option value="gaussian">Gaussian</option><option value="lorentz">Lorentz</option><option value="tauc-lorentz">Tauc-Lorentz</option></select></label>
                <label>個數 <select aria-label="自動建立的振子個數" data-testid="build-count" disabled={busy} value={ws.settings.oscCount ?? 'auto'} onChange={e => setSettings({ oscCount: e.target.value === 'auto' ? null : Number(e.target.value) })}>
                  <option value="auto">自動</option>{Array.from({ length: 10 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}</select></label>
                <button type="button" className={`${btn} primary`} data-testid="genosc-build-run" disabled={busy || !b} onClick={() => void guard(async () => { await exec('genosc'); })}>自動建立</button>
                <button type="button" className={btn} data-testid="genosc-fit-eps" disabled={busy || !ws.model || !b} onClick={() => void guard(async () => { await exec('genosc-fit'); })}>依目前表格擬合 ε</button>
              </div>
              {ws.genosc && <p data-testid="genosc-summary">{ws.genosc.auto ? '自動個數' : '指定個數'}：{ws.model?.oscs.length} 個；各個數的 MSE：{ws.genosc.steps.map(s => `${s.count}→${fmt(s.mse)}`).join('、')}。{ws.genosc.notes.join(' ')}</p>}
              {ws.model && <ModelEditor model={ws.model} locked={busy} substrateText={w.substrateText} onOpenSettings={w.onOpenSettings} {...handlers} />}
            </section>
          )}
          {step === 3 && (
            <section data-testid="wizard-step-3">
              <p>最終擬合（Final Fit）：用目前的模型擬合量測的 Ψ/Δ。</p>
              <button type="button" className={`${btn} primary`} data-testid="final-fit" disabled={busy || !ws.model} onClick={() => void guard(async () => { await exec('final'); })}>最終擬合</button>
              {live && ws.model && <p data-testid="wizard-final-result">MSE {fmt(live.mse)}；膜厚 {showThickness(ws.model.thickness.value)} nm；自由參數 {live.nFree}。{ws.fitted ? '' : '（模型尚未做最終擬合）'}</p>}
              {live && <ManualCurves title="n、k" testId="wizard-final-nk" series={[{ name: 'n', color: 'var(--accent)', points: live.wavelengthNm.map((x, i) => [x, live.n[i]] as [number, number]) }, { name: 'k', color: 'var(--primary)', points: live.wavelengthNm.map((x, i) => [x, live.k[i]] as [number, number]) }]} />}
            </section>
          )}
        </div>
        <footer className="mw-foot">
          <button type="button" className={btn} data-testid="wizard-cancel" onClick={w.onCancel}>取消</button>
          {busy && <button type="button" className={`${btn} stop`} data-testid="wizard-stop" onClick={runner.stop}>停止</button>}
          <span className="mw-spacer" />
          <button type="button" className={btn} disabled={busy || step === 0} onClick={() => { setStep(step - 1); setError(''); }}>上一步</button>
          {step < 3
            ? <button type="button" className={`${btn} primary`} data-testid="wizard-next" disabled={nextDisabled} onClick={() => { setStep(step + 1); setError(''); }}>下一步</button>
            : <button type="button" className={`${btn} primary`} data-testid="wizard-finish" disabled={busy || !ws.model} onClick={() => w.onFinish(wsRef.current)}>完成並帶回主畫面</button>}
        </footer>
      </div>
    </div>
  );
}

// runManualFitStage is re-exported so a test can drive the same steps without the worker
export { runManualFitStage };
