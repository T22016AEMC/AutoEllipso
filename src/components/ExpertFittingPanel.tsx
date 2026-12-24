import React, { useEffect, useMemo, useRef, useState } from 'react';
import { download } from '../autofit/exports';
import {
  contextOf, evaluate, initialSettings, modelFromAuto, modelToFileText, newManualFit, parseModelFile, plain, signature, snapshotOf, staleStages, stepOptions, summarize, withoutCandidates,
  type Ctx, type ManualCandidate, type ManualFitState, type MModel,
} from '../autofit/manualFit';
import type { AutofitResult } from '../autofit/types';
import { useManualFitRun } from '../hooks/useManualFitRun';
import type { EllipsometryDataPoint, EllipsometryProject } from '../types/ellipsometry';
import { autoOf, manualOptionsOf, pointsOf, problemOf } from '../unified/autoBridge';
import type { AutoNk } from './OpticalConstantsPanel';
import { VisualizerPanel } from './VisualizerPanel';
import { ModelEditor, showParam, showThickness } from './ManualModelEditor';
import { ManualWizard } from './ManualWizard';
import { editorHandlers } from './manualEditing';

interface Props {
  project: EllipsometryProject;
  onChange: (update: (p: EllipsometryProject) => EllipsometryProject) => void;
  disabled?: boolean;
  /** The auto-fit page's latest result (for 從自動擬合帶入). */
  autoResult?: AutofitResult | null;
  /** Opens 擬合設定 (range, angles, substrate and oxide are shared with the auto-fit page). */
  onOpenSettings?: () => void;
  /** Kept so the earlier page's callers still compile; the steps run in the panel's own worker. */
  onCancel?: () => void; onRunStage?: (stage: number, onProgress: (p: never) => void) => Promise<void>;
}
const UNDO_LIMIT = 40;
const fmt3 = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(3));

/** 手動擬合: open data, open a model, press 擬合. New materials: 建立新模型. */
export function ExpertFittingPanel({ project, onChange, disabled = false, autoResult = null, onOpenSettings = () => {} }: Props) {
  const points = useMemo(() => pointsOf(project), [project.experimentData]); // eslint-disable-line react-hooks/exhaustive-deps
  const baseOpts = useMemo(() => manualOptionsOf(project), [project.experimentData, project.fittingConfig, project.substrate, project.autoFit, project.layers]); // eslint-disable-line react-hooks/exhaustive-deps
  const layer = project.layers[0];
  const defaults = useMemo(() => { const a = layer ? autoOf(layer) : null; return initialSettings(a?.model, a?.oscCount); }, [layer]);
  const st: ManualFitState = project.manualFit ?? newManualFit(defaults);
  const stRef = useRef(st); stRef.current = st;
  const [error, setError] = useState(''), [info, setInfo] = useState('');
  const undoRef = useRef<ManualFitState[]>([]), redoRef = useRef<ManualFitState[]>([]);
  const [, setTick] = useState(0);
  const [candidateName, setCandidateName] = useState('候選');
  const [wizard, setWizard] = useState(false), [compare, setCompare] = useState(false);
  const [stamp, setStamp] = useState(0);
  const runner = useManualFitRun();
  const lastEdit = useRef({ key: '', at: 0 });
  const fileInput = useRef<HTMLInputElement>(null);

  // a notice stays a few seconds; errors stay until the next action
  useEffect(() => { if (!info) return; const t = setTimeout(() => setInfo(''), 8000); return () => clearTimeout(t); }, [info]);

  const multi = project.layers.length > 1;
  const problem = multi ? null : problemOf(project);
  const locked = disabled || runner.busy;
  const model = st.model ?? null;

  const sig = useMemo(() => signature(points, stepOptions(baseOpts, st.settings), 'final'), [points, baseOpts, st.settings]);
  const stale = useMemo(() => staleStages(st, sig), [st, sig]);

  const hasModel = !!model;
  const ctx: Ctx | null = useMemo(() => {
    if (!hasModel || problem || multi) return null;
    try { const c = contextOf(points, baseOpts); if (st.base) c.P.setShift(st.base.aoiShiftDeg); return c; } catch { return null; }
  }, [hasModel, st.base, points, baseOpts, problem, multi, stamp]);   // eslint-disable-line react-hooks/exhaustive-deps
  const live = useMemo(() => { if (!ctx || !model) return null; try { return evaluate(ctx, model); } catch { return null; } }, [ctx, model]);

  function apply(next: ManualFitState) { stRef.current = next; onChange(p => ({ ...p, manualFit: next })); }
  function remember(prev: ManualFitState) { undoRef.current = [...undoRef.current.slice(-(UNDO_LIMIT - 1)), withoutCandidates(prev)]; redoRef.current = []; setTick(t => t + 1); }
  function commit(next: ManualFitState) { remember(stRef.current); apply(next); }
  function edit(key: string, m: MModel) {
    const now = Date.now(), same = lastEdit.current.key === key && now - lastEdit.current.at < 2000;
    if (!same) remember(stRef.current);
    lastEdit.current = { key, at: now };
    apply({ ...stRef.current, model: m, fitted: false });
    setError(''); setInfo('');
  }
  const handlers = editorHandlers({
    getModel: () => stRef.current.model!, apply: edit, ctx: () => ctx, target: () => stRef.current.target ?? stRef.current.base ?? null,
    fallbackCtx: () => contextOf(points, baseOpts), fail: setError,
  });

  function doUndo() {
    const prev = undoRef.current.at(-1); if (!prev) return;
    redoRef.current = [...redoRef.current, withoutCandidates(stRef.current)]; undoRef.current = undoRef.current.slice(0, -1);
    lastEdit.current = { key: '', at: 0 };
    apply({ ...prev, candidates: stRef.current.candidates }); setTick(t => t + 1);
  }
  function doRedo() {
    const nxt = redoRef.current.at(-1); if (!nxt) return;
    undoRef.current = [...undoRef.current, withoutCandidates(stRef.current)]; redoRef.current = redoRef.current.slice(0, -1);
    lastEdit.current = { key: '', at: 0 };
    apply({ ...nxt, candidates: stRef.current.candidates }); setTick(t => t + 1);
  }

  // ── the three buttons ──
  const calculate = () => { setStamp(s => s + 1); setError(''); setInfo(live ? `已用目前參數計算：MSE ${fmt3(live.mse)}（沒有改動任何參數）。` : '已重新計算。'); };
  async function fit() {
    if (!stRef.current.model) return;
    setError(''); setInfo('');
    try {
      const next = await runner.run({ op: 'final', points, options: baseOpts, state: plain(withoutCandidates(stRef.current)) });
      commit({ ...next, candidates: stRef.current.candidates });
    } catch (e) { setError((e as Error).name === 'AbortError' ? '已停止；參數維持擬合前的數值。' : (e as Error).message); }
  }
  const restoreParams = () => { const r = stRef.current.restore; if (!r) return; commit({ ...stRef.current, model: plain(r), fitted: false }); setInfo('已還原到擬合前的參數。'); setError(''); };

  // ── model files ──
  const saveModel = () => { if (model) download('模型.json', modelToFileText(model), 'application/json', false); };
  const openModel = async (f: File) => {
    const parsed = parseModelFile(await f.text());
    if (!parsed.model) { setError(`無法開啟「${f.name}」：${parsed.error ?? '格式不符。'}目前的模型沒有改動。`); setInfo(''); return; }
    commit({ ...withoutCandidates(stRef.current), candidates: stRef.current.candidates, model: parsed.model, base: undefined, genosc: undefined, target: null, restore: null, fitted: false, done: {}, sig: {}, source: 'file', stage: 4 });
    setError(''); setInfo(`已開啟模型「${f.name}」，套用到目前資料；可以直接按「擬合」。`);
  };
  const fromAuto = useMemo(() => modelFromAuto(autoResult), [autoResult]);
  const importAuto = () => {
    if (!fromAuto.model) return;
    commit({ ...stRef.current, model: plain(fromAuto.model), base: undefined, genosc: undefined, target: null, restore: null, fitted: false, done: {}, sig: {}, source: 'auto', stage: 4 });
    setError(''); setInfo('已用自動擬合的結果當模型；可以直接按「擬合」。');
  };

  // ── candidates ──
  function saveCandidate() {
    const cur = stRef.current; if (!cur.model) return;
    apply({ ...cur, candidates: [...cur.candidates, { id: `c${Date.now().toString(36)}${cur.candidates.length}`, name: candidateName.trim() || '候選', stage: 4, snapshot: snapshotOf(cur) }] });
    setInfo('已儲存候選。');
  }
  function restoreCandidate(c: ManualCandidate) {
    if (!c.snapshot.model) return;
    commit({ ...stRef.current, model: plain(c.snapshot.model), fitted: c.snapshot.fitted, restore: null });
    setCompare(false); setInfo(`已還原候選「${c.name}」。`); setError('');
  }
  const comparison = useMemo(() => {
    if (!compare || !ctx) return null;
    const rows: { name: string; id: string; cand: ManualCandidate | null; s: ReturnType<typeof summarize> }[] = [];
    if (model) rows.push({ name: '目前', id: 'now', cand: null, s: summarize(ctx, model) });
    for (const c of st.candidates) if (c.snapshot.model) { try { rows.push({ name: c.name, id: c.id, cand: c, s: summarize(ctx, c.snapshot.model) }); } catch { /* skip */ } }
    return rows;
  }, [compare, ctx, model, st.candidates]);

  // ── charts: the same panel and colours as the auto-fit page; the model curves come from the table as it is ──
  const chartPoints: EllipsometryDataPoint[] = useMemo(() => {
    const pts = project.experimentData?.points ?? [];
    const strip = (p: EllipsometryDataPoint) => { const { psiCalc, deltaCalc, psiResidual, deltaResidual, ...rest } = p; return rest as EllipsometryDataPoint; };
    if (!live) return pts.map(strip);
    const by = new Map(live.points.map(q => [`${q.wavelengthNm}|${q.aoiDeg}`, q]));
    const wrap = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;
    return pts.map(p => { const q = by.get(`${p.wavelength}|${p.aoi}`), s = strip(p); return q ? { ...s, psiCalc: q.psiCalc, deltaCalc: q.deltaCalc, psiResidual: q.psiCalc - q.psiExp, deltaResidual: wrap(q.deltaCalc - q.deltaExp) } : s; });
  }, [project.experimentData, live]);
  const autoNk: AutoNk | null = useMemo(() => (live ? { wavelengthNm: live.wavelengthNm, layers: [{ name: 'n、k', n: live.n, k: live.k }] } : null), [live]);
  const toggleAoi = (a: number) => onChange(p => {
    const all = p.experimentData?.angles ?? [], cur = p.fittingConfig.activeFitAois ?? all;
    const next = cur.includes(a) ? cur.filter(x => x !== a) : [...cur, a].sort((x, y) => x - y);
    return next.length ? { ...p, fittingConfig: { ...p.fittingConfig, activeFitAois: next } } : p;
  });

  const oxide = project.substrate.oxide?.enabled ? `氧化層 ${project.substrate.oxide.thicknessNm} nm（固定）` : '無氧化層';
  const substrateText = `${project.substrate.measured ? `實測基板「${project.substrate.measured.source}」` : 'Si-final'}；${oxide}`;
  const nFit = model ? [...model.eps, ...model.oscs.flatMap(o => o.params)].filter(p => p.fit).length + (model.thickness.fit ? 1 : 0) : 0;

  // ── wizard ──
  const wizardInitial: ManualFitState = useMemo(() => newManualFit(st.settings), [st.settings]);
  const finishWizard = (w: ManualFitState) => {
    commit({ ...w, candidates: stRef.current.candidates, restore: null, source: 'built', stage: 4 });
    setWizard(false); setInfo('已把新模型帶回主畫面。'); setError('');
  };
  const optionsFor = (range?: [number, number] | null) => manualOptionsOf(project, range);

  if (multi) {
    return <div className="mp-root" data-testid="manual-panel"><p role="alert" className="mp-alert" data-testid="manual-multilayer">手動擬合目前支援單層，多層請用自動擬合。</p></div>;
  }
  return (
    <div className="mp-root" data-testid="manual-panel" aria-label="手動擬合">
      <input ref={fileInput} type="file" accept=".json,application/json" className="hidden" style={{ display: 'none' }} data-testid="model-file-input" onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void openModel(f); }} />
      <div className="mp-bar" data-testid="manual-actions" role="toolbar" aria-label="手動擬合操作">
        <span className="mp-group">
          <button type="button" className="mp-btn" data-testid="btn-calc" disabled={locked || !model || !!problem} onClick={calculate}>計算</button>
          <button type="button" className="mp-btn primary" data-testid="btn-fit" disabled={locked || !model || !!problem} onClick={() => void fit()}>擬合</button>
          <button type="button" className="mp-btn" data-testid="btn-restore" disabled={locked || !st.restore} onClick={restoreParams}>還原</button>
          {runner.busy && <button type="button" className="mp-btn stop" data-testid="stage-stop" onClick={runner.stop}>停止</button>}
        </span>
        <span className="mp-group">
          <button type="button" className="mp-btn" data-testid="undo" disabled={locked || !undoRef.current.length} onClick={doUndo}>復原</button>
          <button type="button" className="mp-btn" data-testid="redo" disabled={locked || !redoRef.current.length} onClick={doRedo}>重做</button>
        </span>
        <span className="mp-group">
          <button type="button" className="mp-btn" data-testid="btn-open-model" disabled={locked} onClick={() => fileInput.current?.click()}>開啟模型</button>
          <button type="button" className="mp-btn" data-testid="btn-save-model" disabled={!model} onClick={saveModel}>儲存模型</button>
        </span>
        <span className="mp-group">
          <button type="button" className="mp-btn" data-testid="btn-new-model" disabled={locked || !!problem} onClick={() => setWizard(true)}>建立新模型</button>
          <button type="button" className="mp-btn" data-testid="btn-from-auto" disabled={locked || !fromAuto.model} title={fromAuto.model ? '用自動擬合頁的結果當模型' : fromAuto.reason} onClick={importAuto}>從自動擬合帶入</button>
        </span>
        {model && <span className="mp-group">
          <input aria-label="候選名稱" className="mp-name" value={candidateName} onChange={e => setCandidateName(e.target.value)} />
          <button type="button" className="mp-btn" data-testid="candidate-save" disabled={locked} onClick={saveCandidate}>儲存候選</button>
          <button type="button" className="mp-btn" data-testid="candidate-compare" disabled={locked || !st.candidates.length} onClick={() => setCompare(true)}>比較候選（{st.candidates.length}）</button>
        </span>}
        {model && live && <span className="mp-metrics" role="status" aria-label="目前模型的結果" data-testid="live-metrics">
          <b data-testid="live-mse">MSE {live.mse.toFixed(3)}</b>
          <span data-testid="live-thickness">膜厚 {showThickness(model.thickness.value)} nm</span>
          <span>擬合中的參數 {nFit} 個</span>
        </span>}
      </div>
      {runner.busy && <p role="status" className="mp-note" data-testid="manual-progress">擬合中：{runner.progress?.stage ?? '準備中…'}　<progress max={1} value={runner.progress?.fraction ?? 0} /></p>}
      {error && <p role="alert" className="mp-alert" data-testid="manual-error">{error}</p>}
      {info && !error && <p role="status" className="mp-note" data-testid="manual-info">{info}</p>}
      {stale.length > 0 && model && <p role="alert" className="mp-alert" data-testid="manual-stale">資料或擬合設定已改變，結果未更新，請重新擬合。</p>}
      {problem && <p role="alert" className="mp-alert" data-testid="manual-problem">{problem}</p>}

      {!model ? (
        <div className="mp-empty" data-testid="manual-empty">
          <h2>還沒有模型</h2>
          <p>選一種方式開始：已有模型檔就直接開啟；自動擬合頁剛擬合完可以直接帶入；新材料才需要建立新模型。</p>
          <div className="mp-choices">
            <button type="button" data-testid="choice-open" disabled={locked} onClick={() => fileInput.current?.click()}><b>開啟模型</b><span>讀入之前儲存的模型檔，套用到目前資料</span></button>
            <button type="button" data-testid="choice-auto" disabled={locked || !fromAuto.model} onClick={importAuto}><b>從自動擬合帶入</b><span>{fromAuto.model ? '用自動擬合頁的結果當模型' : fromAuto.reason}</span></button>
            <button type="button" data-testid="choice-new" disabled={locked || !!problem} onClick={() => setWizard(true)}><b>建立新模型</b><span>{problem ?? '遇到新材料時，依步驟建立初始值、B-Spline 與振子'}</span></button>
          </div>
        </div>
      ) : (
        <div className="mp-main">
          <div className="mp-model" data-testid="model-area">
            <ModelEditor model={model} locked={locked} substrateText={substrateText} onOpenSettings={onOpenSettings} {...handlers} />
          </div>
          <div className="mp-chart" data-testid="chart-area">
            <VisualizerPanel viewRevision={0} opticalProject={project} opticalBusy={runner.busy} points={chartPoints} angles={project.experimentData?.angles || [70]}
              settings={project.visualizationSettings} onUpdateSettings={v => onChange(p => ({ ...p, visualizationSettings: v }))} activeFitAois={project.fittingConfig.activeFitAois}
              calcState={live ? (stale.length ? 'stale' : 'fresh') : 'none'} angleColors autoNk={autoNk} onToggleFitAoi={toggleAoi}
              onSelectAllFitAois={all => onChange(p => ({ ...p, fittingConfig: { ...p.fittingConfig, activeFitAois: all ? [...(p.experimentData?.angles ?? [])] : (p.experimentData?.angles ?? []).slice(0, 1) } }))} />
          </div>
        </div>
      )}

      {compare && (
        <div className="mw-overlay" role="dialog" aria-modal="true" aria-label="比較候選" data-testid="compare-dialog">
          <div className="mw-box mw-small">
            <header className="mw-head"><h2>比較候選</h2><button type="button" className="mw-x" aria-label="關閉" onClick={() => setCompare(false)}>✕</button></header>
            <div className="mw-body">
              <table className="mm-table" data-testid="compare-table"><thead><tr><th>名稱</th><th>膜厚 (nm)</th><th>MSE</th><th>主要吸收峰</th><th /></tr></thead>
                <tbody>{(comparison ?? []).map(r => <tr key={r.id}><td>{r.name}</td><td>{showThickness(r.s.thicknessNm)}</td><td>{r.s.mse.toFixed(3)}</td>
                  <td>{r.s.peak ? `${r.s.peak.wavelengthNm.toFixed(1)} nm／k ${showParam(r.s.peak.k)}` : '無'}</td>
                  <td>{r.cand && <button type="button" data-testid="candidate-restore" onClick={() => restoreCandidate(r.cand!)}>還原</button>}</td></tr>)}</tbody></table>
            </div>
          </div>
        </div>
      )}
      {wizard && (
        <ManualWizard points={points} optionsFor={optionsFor} initial={wizardInitial} substrateText={substrateText} onOpenSettings={onOpenSettings}
          onFinish={finishWizard} onCancel={() => setWizard(false)} />
      )}
    </div>
  );
}
