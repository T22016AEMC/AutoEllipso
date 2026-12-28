import React, { useEffect, useMemo, useRef, useState } from 'react';
import { download } from '../autofit/exports';
import {
  contextOf, initialSettings, newManualFit, plain, signature, snapshotOf, staleStages, stepOptions, withoutCandidates, MAX_LAYERS,
  type Ctx, type ManualCandidate, type ManualFitState, type MLayer, type MLayerType, type MModel, type MThickness,
} from '../autofit/manualFit';
import {
  addLayerAbove, deleteLayer, duplicateLayer, ensureLayers, evaluateStack, freeCount, hasMixed, layersBlocked, layersFromAuto, layersOf, layersToFileText, moveLayer, multiAbsorbing, MULTI_ABSORB_HINT, roughNotes, withMixPatch,
  newCauchyLayer, newLayerId, nkRanges, oscLayerOf, parseLayersFile, rangeOfLayers, replaceLayer, restoreOf, retypeLayer, snapshotLayers, stateWithLayers, summarizeStack, thicknessOf,
  totalThickness, withLayers, withParamPatch, withThicknessPatch, type StackEval,
} from '../autofit/manualStack';
import type { AutofitResult } from '../autofit/types';
import { totalNote, uncIface, uncRough, uncThickness, type Uncertainty } from '../autofit/uncertainty';
import { pmSuffix, UncertaintyNotes, UncMeaning, UncPoorTag, valueWithPm } from './UncertaintyBits';
import { useManualFitRun } from '../hooks/useManualFitRun';
import type { EllipsometryDataPoint, EllipsometryProject } from '../types/ellipsometry';
import { autoOf, coverageOf, dataProblemOf, manualOptionsOf, pointsOf } from '../unified/autoBridge';
import type { AutoNk } from './OpticalConstantsPanel';
import { VisualizerPanel } from './VisualizerPanel';
import { ModelEditor, showParam, showThickness } from './ManualModelEditor';
import { CauchyEditor, NkEditor } from './ManualLayerEditors';
import { LayerList, type MixPatch } from './ManualLayerList';
import { ManualWizard } from './ManualWizard';
import { UniquenessDialog } from './UniquenessDialog';
import { useEscClose } from './useEscClose';
import { editorHandlers } from './manualEditing';
import { ROUGH_AT_ZERO_MESSAGE as ROUGH_AT_ZERO, ROUGH_LIMIT_MESSAGE as ROUGH_LIMIT, ROUGH_OSC_NOTE } from '../autofit/manualStack';

interface Props {
  project: EllipsometryProject;
  onChange: (update: (p: EllipsometryProject) => EllipsometryProject) => void;
  disabled?: boolean;
  /** The auto-fit page's latest result and the solution it shows (for 從自動擬合帶入). */
  autoResult?: AutofitResult | null;
  autoSol?: number;
  /** The layer whose parameters are open (the page keeps it, because the E-FIT-NK download is that layer's). */
  selected?: number;
  onSelect?: (i: number) => void;
  /** Opens 擬合設定 (range, angles, substrate and oxide are shared with the auto-fit page). */
  onOpenSettings?: () => void;
  /** Kept so the earlier page's callers still compile; the steps run in the panel's own worker. */
  onCancel?: () => void; onRunStage?: (stage: number, onProgress: (p: never) => void) => Promise<void>;
}
const UNDO_LIMIT = 40;
const fmt3 = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(3));

/** 手動擬合: open data, open a model, press 擬合. New materials: 建立新模型. The model is 1–3 layers. */
export function ExpertFittingPanel({ project, onChange, disabled = false, autoResult = null, autoSol = 0, selected = 0, onSelect = () => {}, onOpenSettings = () => {} }: Props) {
  const points = useMemo(() => pointsOf(project), [project.experimentData]); // eslint-disable-line react-hooks/exhaustive-deps
  const layer0 = project.layers[0];
  const defaults = useMemo(() => { const a = layer0 ? autoOf(layer0) : null; return initialSettings(a?.model, a?.oscCount); }, [layer0]);
  const st: ManualFitState = project.manualFit ?? newManualFit(defaults);
  const stRef = useRef(st); stRef.current = st;
  const layers = useMemo(() => layersOf(st), [st.layers, st.model]);   // eslint-disable-line react-hooks/exhaustive-deps
  const sel = Math.min(Math.max(0, selected), Math.max(0, layers.length - 1));
  const selRef = useRef(sel); selRef.current = sel;
  const [error, setError] = useState(''), [info, setInfo] = useState('');
  const undoRef = useRef<ManualFitState[]>([]), redoRef = useRef<ManualFitState[]>([]);
  const [, setTick] = useState(0);
  const [candidateName, setCandidateName] = useState('候選');
  const [wizard, setWizard] = useState(false), [compare, setCompare] = useState(false), [uniq, setUniq] = useState(false);
  useEscClose(compare, () => setCompare(false));
  const [stamp, setStamp] = useState(0);
  const runner = useManualFitRun();
  const lastEdit = useRef({ key: '', at: 0 });
  const fileInput = useRef<HTMLInputElement>(null);

  // a notice stays a few seconds; errors stay until the next action
  useEffect(() => { if (!info) return; const t = setTimeout(() => setInfo(''), 8000); return () => clearTimeout(t); }, [info]);

  const problem = dataProblemOf(project);
  const locked = disabled || runner.busy;
  const hasModel = layers.length > 0;
  // the engine options: the signature of the steps (stale marking) and the options of the calculation. A state saved by the single-table page keeps its old signature.
  const signOpts = useMemo(() => (st.layers ? manualOptionsOf(project, null) : manualOptionsOf(project)), [project.experimentData, project.fittingConfig, project.substrate, project.autoFit, project.layers, st.layers]); // eslint-disable-line react-hooks/exhaustive-deps
  const range = useMemo(() => rangeOfLayers(layers), [layers]);
  const evalOpts = useMemo(() => manualOptionsOf(project, range), [project.experimentData, project.fittingConfig, project.substrate, project.autoFit, project.layers, range]); // eslint-disable-line react-hooks/exhaustive-deps

  const sig = useMemo(() => signature(points, stepOptions(signOpts, st.settings), 'final'), [points, signOpts, st.settings]);
  const stale = useMemo(() => staleStages(st, sig), [st, sig]);
  // ± of the last 擬合: only while nothing changed since (an edit clears it in the state; changed data or settings clear it here)
  const unc: Uncertainty | null = st.fitted && st.uncertainty && !stale.length ? st.uncertainty : null;
  useEffect(() => { if (st.uncertainty && stale.length) apply({ ...stRef.current, uncertainty: undefined }); }, [!!st.uncertainty, stale.length]);   // eslint-disable-line react-hooks/exhaustive-deps

  // known n/k layers must cover the wavelengths of the fit (same message and button as the auto page)
  const cover = useMemo(() => coverageOf(project, nkRanges(layers).map(({ i, a, b }) => ({ i, a, b })), layers.length > 1), [project, layers]);
  const blocked = useMemo(() => layersBlocked(layers), [layers]);
  const useOverlap = () => { const o = cover?.overlap; if (!o) return; onChange(p => ({ ...p, fittingConfig: { ...p.fittingConfig, fitWavelengthMin: o[0], fitWavelengthMax: o[1] } })); };
  const calcProblem = problem ?? cover?.message ?? blocked;
  const nFree = useMemo(() => freeCount(layers), [layers]);
  const absorbHint = multiAbsorbing(layers);

  const ctx: Ctx | null = useMemo(() => {
    if (!hasModel || problem) return null;
    try { const c = contextOf(points, evalOpts); if (st.base) c.P.setShift(st.base.aoiShiftDeg); return c; } catch { return null; }
  }, [hasModel, st.base, points, evalOpts, problem, stamp]);   // eslint-disable-line react-hooks/exhaustive-deps
  const live: StackEval | null = useMemo(() => { if (!ctx || !layers.length || cover || blocked) return null; try { return evaluateStack(ctx, layers); } catch { return null; } }, [ctx, layers, cover, blocked]);

  function apply(next: ManualFitState) { stRef.current = next; onChange(p => ({ ...p, manualFit: next })); }
  function remember(prev: ManualFitState) { undoRef.current = [...undoRef.current.slice(-(UNDO_LIMIT - 1)), withoutCandidates(prev)]; redoRef.current = []; setTick(t => t + 1); }
  function commit(next: ManualFitState) { remember(stRef.current); apply(next); }
  /** Change the layers: the same key twice in a row (typing in one box) is one undo step. */
  function editLayers(key: string, next: MLayer[], structural = false) {
    const now = Date.now(), same = !structural && lastEdit.current.key === key && now - lastEdit.current.at < 2000;
    if (!same) remember(stRef.current);
    lastEdit.current = structural ? { key: '', at: 0 } : { key, at: now };
    apply(withLayers(stRef.current, next, { fitted: false, ...(structural ? { restoreLayers: null, restore: null } : {}) }));
    setError(''); setInfo('');
  }
  const cur = () => layersOf(stRef.current);

  const emax = ctx?.emax ?? 6.2;
  const oscAt = (i: number) => { const l = cur()[i]; return l?.type === 'osc' ? l : null; };
  const handlers = editorHandlers({
    getModel: () => oscAt(selRef.current)!.model,
    apply: (k, m: MModel) => { const i = selRef.current, l = oscAt(i); if (l) editLayers(`${k}@${l.id}`, replaceLayer(cur(), i, { ...l, model: m })); },
    ctx: () => ctx, target: () => stRef.current.target ?? stRef.current.base ?? null,
    fallbackCtx: () => contextOf(points, evalOpts), fail: setError,
  });

  const list = {
    onSelect: (i: number) => { if (i !== selRef.current) onSelect(i); },
    onName: (i: number, name: string) => { const l = cur()[i]; if (l) editLayers(`name:${l.id}`, replaceLayer(cur(), i, { ...l, name })); },
    onType: (i: number, type: MLayerType) => { const l = cur()[i]; if (l && l.type !== type) { editLayers('type', replaceLayer(cur(), i, retypeLayer(l, type, emax)), true); onSelect(i); } },
    onThickness: (i: number, patch: Partial<MThickness>) => { const l = cur()[i]; if (l) editLayers(`d:${l.id}:${Object.keys(patch).join(',')}`, replaceLayer(cur(), i, withThicknessPatch(l, patch))); },
    onMove: (i: number, dir: -1 | 1) => { editLayers('move', moveLayer(cur(), i, dir), true); onSelect(Math.min(Math.max(0, i + dir), cur().length - 1)); },
    onDuplicate: (i: number) => { try { editLayers('dup', duplicateLayer(cur(), i), true); onSelect(i + 1); } catch (e) { setError((e as Error).message); } },
    onDelete: (i: number) => { try { const next = deleteLayer(cur(), i); editLayers('del', next, true); onSelect(Math.min(selRef.current > i ? selRef.current - 1 : selRef.current, next.length - 1)); } catch (e) { setError((e as Error).message); } },
    onAdd: () => { try { editLayers('add', addLayerAbove(cur(), selRef.current), true); onSelect(selRef.current); } catch (e) { setError((e as Error).message); } },
    onSurface: (patch: MixPatch) => editLayers(`surface:${Object.keys(patch).join(',')}`, withMixPatch(cur(), 'surface', patch), patch.on !== undefined),
    onIface: (i: number, patch: MixPatch) => { const l = cur()[i]; if (l) editLayers(`iface:${l.id}:${Object.keys(patch).join(',')}`, withMixPatch(cur(), i, patch), patch.on !== undefined); },
  };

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
  const fitBlocked = calcProblem ?? (nFree === 0 ? '沒有任何參數設為擬合（fit）：請先把膜厚或參數改成 fit，擬合才會動。' : null);
  async function fit() {
    if (!hasModel) return;
    setError(''); setInfo('');
    try {
      const start = ensureLayers(stRef.current);
      const next = await runner.run({ op: 'final', points, options: signOpts, state: plain(withoutCandidates(start)) });
      commit({ ...next, candidates: stRef.current.candidates });
    } catch (e) { setError((e as Error).name === 'AbortError' ? '已停止；參數維持擬合前的數值。' : (e as Error).message); }
  }
  const restore = restoreOf(st);
  const restoreParams = () => { const r = restoreOf(stRef.current); if (!r) return; commit(withLayers(stRef.current, plain(r), { fitted: false })); setInfo('已還原到擬合前的參數。'); setError(''); };

  // ── model files (version 2: 1–3 layers; version 1 files open as one layer) ──
  const saveModel = () => { if (hasModel) download('模型.json', layersToFileText(layers), 'application/json', false); };
  const openModel = async (f: File) => {
    const parsed = parseLayersFile(await f.text());
    if (!parsed.layers) { setError(`無法開啟「${f.name}」：${parsed.error ?? '格式不符。'}目前的模型沒有改動。`); setInfo(''); return; }
    commit(stateWithLayers(stRef.current, parsed.layers, 'file', newManualFit(stRef.current.settings)));
    onSelect(0); setError(''); setInfo(`已開啟模型「${f.name}」（${parsed.layers.length} 層），套用到目前資料；可以直接按「擬合」。`);
  };
  const fromAuto = useMemo(() => layersFromAuto(autoResult, autoSol), [autoResult, autoSol]);
  const importAuto = () => {
    if (!fromAuto.layers) return;
    commit(stateWithLayers(stRef.current, fromAuto.layers, 'auto', newManualFit(stRef.current.settings)));
    onSelect(0); setError(''); setInfo(`已用自動擬合的結果當模型（${fromAuto.layers.length} 層）；沒有重新擬合，可以直接按「擬合」。${fromAuto.note ?? ''}`);
  };
  const startBlank = () => {
    commit(stateWithLayers(stRef.current, [newCauchyLayer()], 'edited', newManualFit(stRef.current.settings)));
    onSelect(0); setError(''); setInfo('已建立一層 Cauchy；可以調整參數，或在層列表改類型、新增層。');
  };

  // ── candidates ──
  function saveCandidate() {
    const cur0 = stRef.current; if (!layersOf(cur0).length) return;
    const s = ensureLayers(cur0);
    apply({ ...cur0, candidates: [...cur0.candidates, { id: `c${Date.now().toString(36)}${cur0.candidates.length}`, name: candidateName.trim() || '候選', stage: 4, snapshot: snapshotOf(s) }] });
    setInfo('已儲存候選。');
  }
  function restoreCandidate(c: ManualCandidate) {
    const ls = snapshotLayers(c.snapshot); if (!ls) return;
    commit(withLayers(stRef.current, plain(ls), { fitted: c.snapshot.fitted, restoreLayers: null, restore: null }));
    onSelect(0); setCompare(false); setInfo(`已還原候選「${c.name}」。`); setError('');
  }
  const comparison = useMemo(() => {
    if (!compare || !ctx) return null;
    const rows: { name: string; id: string; cand: ManualCandidate | null; s: ReturnType<typeof summarizeStack>; u: Uncertainty | null }[] = [];
    if (layers.length) rows.push({ name: '目前', id: 'now', cand: null, s: summarizeStack(ctx, layers), u: unc });
    for (const c of st.candidates) { const ls = snapshotLayers(c.snapshot); if (ls) { try { rows.push({ name: c.name, id: c.id, cand: c, s: summarizeStack(ctx, ls), u: c.snapshot.fitted ? c.snapshot.uncertainty ?? null : null }); } catch { /* skip */ } } }
    return rows;
  }, [compare, ctx, layers, st.candidates, unc]);
  const manyLayersCmp = !!comparison?.some(r => r.s.thicknessesNm.length > 1);

  // ── charts: the same panel and colours as the auto-fit page; the model curves come from the layers as they are ──
  const chartPoints: EllipsometryDataPoint[] = useMemo(() => {
    const pts = project.experimentData?.points ?? [];
    const strip = (p: EllipsometryDataPoint) => { const { psiCalc, deltaCalc, psiResidual, deltaResidual, ...rest } = p; return rest as EllipsometryDataPoint; };
    if (!live) return pts.map(strip);
    const by = new Map(live.points.map(q => [`${q.wavelengthNm}|${q.aoiDeg}`, q]));
    const wrap = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;
    return pts.map(p => { const q = by.get(`${p.wavelength}|${p.aoi}`), s = strip(p); return q ? { ...s, psiCalc: q.psiCalc, deltaCalc: q.deltaCalc, psiResidual: q.psiCalc - q.psiExp, deltaResidual: wrap(q.deltaCalc - q.deltaExp) } : s; });
  }, [project.experimentData, live]);
  const autoNk: AutoNk | null = useMemo(() => (live ? { wavelengthNm: live.wavelengthNm, layers: live.layers.map((c, i) => ({ name: layers.length > 1 ? `第 ${i + 1} 層 ${layers[i].name}` : 'n、k', n: c.n, k: c.k })) } : null), [live, layers]);
  const toggleAoi = (a: number) => onChange(p => {
    const all = p.experimentData?.angles ?? [], cur1 = p.fittingConfig.activeFitAois ?? all;
    const next = cur1.includes(a) ? cur1.filter(x => x !== a) : [...cur1, a].sort((x, y) => x - y);
    return next.length ? { ...p, fittingConfig: { ...p.fittingConfig, activeFitAois: next } } : p;
  });

  const oxide = project.substrate.oxide?.enabled ? `氧化層 ${project.substrate.oxide.thicknessNm} nm（固定）` : '無氧化層';
  const substrateText = `${project.substrate.measured ? `實測基板「${project.substrate.measured.source}」` : 'Si-final'}；${oxide}`;
  const nFit = layers.reduce((s, l, i) => s + (l.type === 'osc' ? [...l.model.eps, ...l.model.oscs.flatMap(o => o.params)].filter(p => p.fit).length : l.type === 'cauchy' ? l.params.filter(p => p.fit).length : 0) + (thicknessOf(l).fit ? 1 : 0)
    + (i === 0 && l.surface?.on && l.surface.thickness.fit ? 1 : 0) + (l.iface?.on && l.iface.thickness.fit ? 1 : 0), 0);

  // ── wizard: builds one layer ──
  const wizardInitial: ManualFitState = useMemo(() => newManualFit(st.settings), [st.settings]);
  const finishWizard = (w: ManualFitState) => {
    if (!w.model) { setWizard(false); return; }
    commit({ ...w, layers: [oscLayerOf(w.model, '膜', newLayerId())], model: undefined, candidates: stRef.current.candidates, restore: null, restoreLayers: null, source: 'built', stage: 4 });
    onSelect(0); setWizard(false); setInfo('已把新模型帶回主畫面（一層）；需要的話可以再新增其他層。'); setError('');
  };
  const optionsFor = (r?: [number, number] | null) => manualOptionsOf(project, r);

  const selLayer = layers[sel];
  const addBlocked = layers.length >= MAX_LAYERS ? `已有 ${MAX_LAYERS} 層，最多 ${MAX_LAYERS} 層；要再加請先刪除一層。` : null;
  const dText = (i: number) => { const e = uncThickness(unc, i), v = thicknessOf(layers[i]).value; return e?.status === 'ok' ? valueWithPm(e, showThickness) : `${showThickness(v)}${e?.status === 'reference' ? '（僅供參考）' : pmSuffix(e) ? `（${pmSuffix(e)}）` : ''}`; };
  const totalText = () => { const t = unc?.total; return t?.status === 'ok' ? valueWithPm({ value: t.value, status: 'ok', pm: t.pm, role: 'thickness' }, showThickness) : `${showThickness(totalThickness(layers))}${t && (t.status === 'bound' || t.status === 'undetermined') ? `（${t.status === 'bound' ? '停在邊界' : '無法判定'}）` : ''}`; };
  // surface roughness layer and interface layers: listed apart from the layers; the total contains the interface layers and not the roughness layer
  const mixed = hasMixed(layers), surfaceOn = !!layers[0]?.surface?.on, ifaceOn = layers.some(l => l.iface?.on);
  const mixText = (e: ReturnType<typeof uncRough>, v: number) => (e?.status === 'ok' ? valueWithPm(e, showThickness) : `${showThickness(v)}${pmSuffix(e) ? `（${pmSuffix(e)}）` : ''}`);
  const roughText = () => mixText(uncRough(unc), layers[0].surface!.thickness.value);
  const ifaceText = (i: number) => mixText(uncIface(unc, i), layers[i].iface!.thickness.value);
  const rNotes = roughNotes(layers, !!st.fitted, uncRough(unc)?.pm);
  const metrics = live && layers.length ? (
    <>
      {layers.length === 1 && !ifaceOn
        ? <span data-testid="live-thickness">膜厚 {dText(0)} nm{surfaceOn ? '（不含粗糙層）' : ''}</span>
        : <span data-testid="live-thickness">{layers.map((l, i) => `${layers.length > 1 ? `第 ${i + 1} 層 ` : '膜厚 '}${dText(i)} nm`).join('、')}；總膜厚 {totalText()} nm{totalNote(ifaceOn, surfaceOn)}</span>}
      {surfaceOn && <span data-testid="live-rough">表面粗糙層 {roughText()} nm{rNotes.atZero ? `；${ROUGH_AT_ZERO}` : ''}{rNotes.osc ? <span data-testid="manual-rough-osc">；{ROUGH_OSC_NOTE}</span> : null}</span>}
      {ifaceOn && <span data-testid="live-iface">{layers.map((l, i) => (l.iface?.on ? `${layers.length > 1 ? `第 ${i + 1} 層下方` : ''}介面層 ${ifaceText(i)} nm` : '')).filter(Boolean).join('、')}（厚度計入總膜厚）</span>}
    </>
  ) : null;
  void mixed;

  return (
    <div className="mp-root" data-testid="manual-panel" aria-label="手動擬合">
      <input ref={fileInput} type="file" accept=".json,application/json" className="hidden" style={{ display: 'none' }} data-testid="model-file-input" onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void openModel(f); }} />
      <div className="mp-bar" data-testid="manual-actions" role="toolbar" aria-label="手動擬合操作">
        <span className="mp-group">
          <button type="button" className="mp-btn" data-testid="btn-calc" disabled={locked || !hasModel || !!calcProblem} title={calcProblem ?? undefined} onClick={calculate}>計算</button>
          <button type="button" className="mp-btn primary" data-testid="btn-fit" disabled={locked || !hasModel || !!fitBlocked} title={fitBlocked ?? undefined} onClick={() => void fit()}>擬合</button>
          <button type="button" className="mp-btn" data-testid="btn-restore" disabled={locked || !restore} onClick={restoreParams}>還原</button>
          {runner.busy && <button type="button" className="mp-btn stop" data-testid="stage-stop" onClick={runner.stop}>停止</button>}
          <button type="button" className="mp-btn" data-testid="btn-uniqueness" disabled={locked || !hasModel || !!calcProblem} title={calcProblem ?? '固定一個參數、重新擬合其餘參數，看 MSE 怎麼變（不改動目前的模型）'} onClick={() => setUniq(true)}>唯一性檢查</button>
        </span>
        <span className="mp-group">
          <button type="button" className="mp-btn" data-testid="undo" disabled={locked || !undoRef.current.length} onClick={doUndo}>復原</button>
          <button type="button" className="mp-btn" data-testid="redo" disabled={locked || !redoRef.current.length} onClick={doRedo}>重做</button>
        </span>
        <span className="mp-group">
          <button type="button" className="mp-btn" data-testid="btn-open-model" disabled={locked} onClick={() => fileInput.current?.click()}>開啟模型</button>
          <button type="button" className="mp-btn" data-testid="btn-save-model" disabled={!hasModel} onClick={saveModel}>儲存模型</button>
        </span>
        <span className="mp-group">
          <button type="button" className="mp-btn" data-testid="btn-new-model" disabled={locked || !!problem} onClick={() => setWizard(true)}>建立新模型</button>
          <button type="button" className="mp-btn" data-testid="btn-from-auto" disabled={locked || !fromAuto.layers} title={fromAuto.layers ? '用自動擬合頁目前顯示的結果當模型' : fromAuto.reason} onClick={importAuto}>從自動擬合帶入</button>
        </span>
        {hasModel && <span className="mp-group">
          <input aria-label="候選名稱" className="mp-name" value={candidateName} onChange={e => setCandidateName(e.target.value)} />
          <button type="button" className="mp-btn" data-testid="candidate-save" disabled={locked} onClick={saveCandidate}>儲存候選</button>
          <button type="button" className="mp-btn" data-testid="candidate-compare" disabled={locked || !st.candidates.length} onClick={() => setCompare(true)}>比較候選（{st.candidates.length}）</button>
        </span>}
        {hasModel && live && <UncMeaning u={unc} testId="manual-unc-meaning" />}
        {hasModel && live && <span className="mp-metrics" role="status" aria-label="目前模型的結果" data-testid="live-metrics">
          <b data-testid="live-mse">MSE {live.mse.toFixed(3)}</b>
          {metrics}
          <span>擬合中的參數 {nFit} 個</span>
          <UncPoorTag u={unc} testId="manual-unc-poor" />
        </span>}
      </div>
      {!fromAuto.layers && fromAuto.reason && autoResult && <p className="mp-note" data-testid="from-auto-why">「從自動擬合帶入」不能用：{fromAuto.reason}</p>}
      {runner.busy && <p role="status" className="mp-note" data-testid="manual-progress">擬合中：{runner.progress?.stage ?? '準備中…'}　<progress max={1} value={runner.progress?.fraction ?? 0} /></p>}
      {error && <p role="alert" className="mp-alert" data-testid="manual-error">{error}</p>}
      {info && !error && <p role="status" className="mp-note" data-testid="manual-info">{info}</p>}
      {stale.length > 0 && hasModel && <p role="alert" className="mp-alert" data-testid="manual-stale">資料或擬合設定已改變，結果未更新，請重新擬合。</p>}
      {problem && <p role="alert" className="mp-alert" data-testid="manual-problem">{problem}</p>}
      {!problem && cover && hasModel && <p role="alert" className="mp-alert" data-testid="manual-nk-cover">{cover.message}{cover.overlap && <>　<button type="button" className="mm-link" data-testid="manual-use-overlap" disabled={locked} onClick={useOverlap}>改用重疊的波長範圍</button></>}</p>}
      {!problem && !cover && blocked && hasModel && <p role="alert" className="mp-alert" data-testid="manual-blocked">{blocked}</p>}
      {absorbHint && <p role="status" className="mp-alert" data-testid="manual-multiabsorb">{MULTI_ABSORB_HINT}</p>}
      {hasModel && !problem && !calcProblem && nFree === 0 && <p role="status" className="mp-note" data-testid="manual-nofit">{fitBlocked}</p>}
      {unc && <UncertaintyNotes u={unc} testId="manual-unc" compact />}
      {rNotes.tooThick && <p role="status" className="mp-alert" data-testid="manual-rough-thick">{ROUGH_LIMIT}</p>}

      {!hasModel ? (
        <div className="mp-empty" data-testid="manual-empty">
          <h2>還沒有模型</h2>
          <p>選一種方式開始：已有模型檔就直接開啟；自動擬合頁剛擬合完可以直接帶入；新材料才需要建立新模型；也可以從一層空白的 Cauchy 開始。</p>
          <div className="mp-choices">
            <button type="button" data-testid="choice-open" disabled={locked} onClick={() => fileInput.current?.click()}><b>開啟模型</b><span>讀入之前儲存的模型檔，套用到目前資料</span></button>
            <button type="button" data-testid="choice-auto" disabled={locked || !fromAuto.layers} onClick={importAuto}><b>從自動擬合帶入</b><span>{fromAuto.layers ? '用自動擬合頁目前顯示的結果當模型' : fromAuto.reason}</span></button>
            <button type="button" data-testid="choice-blank" disabled={locked} onClick={startBlank}><b>從空白模型開始</b><span>直接給一層 Cauchy，再自己加層、改類型</span></button>
            <button type="button" data-testid="choice-new" disabled={locked || !!problem} onClick={() => setWizard(true)}><b>建立新模型</b><span>{problem ?? '遇到新材料時，依步驟建立初始值、B-Spline 與振子（先建立一層）'}</span></button>
          </div>
        </div>
      ) : (
        <div className="mp-main">
          <div className="mp-model" data-testid="model-area">
            <LayerList layers={layers} selected={sel} locked={locked} substrateText={substrateText} onOpenSettings={onOpenSettings} addBlocked={addBlocked} unc={unc} {...list} />
            {selLayer?.type === 'osc' && <ModelEditor model={selLayer.model} locked={locked} substrateText={substrateText} onOpenSettings={onOpenSettings} hideSubstrate hideThickness unc={unc} layerIndex={sel} {...handlers} />}
            {selLayer?.type === 'cauchy' && <CauchyEditor layer={selLayer} locked={locked} unc={unc} layerIndex={sel}
              onParam={(id, patch) => editLayers(`p:${selLayer.id}:${id}:${Object.keys(patch).join(',')}`, replaceLayer(cur(), sel, withParamPatch(selLayer, id, patch)))} />}
            {selLayer?.type === 'nk' && <NkEditor layer={selLayer} locked={locked}
              onImport={nk => editLayers('nk', replaceLayer(cur(), sel, { ...selLayer, nk, name: !selLayer.name || selLayer.name === '已知 n/k' || selLayer.name === selLayer.nk.name ? nk.name : selLayer.name }), true)} />}
          </div>
          <div className="mp-chart" data-testid="chart-area">
            <VisualizerPanel viewRevision={0} opticalProject={project} opticalBusy={runner.busy} points={chartPoints} angles={project.experimentData?.angles || [70]}
              settings={project.visualizationSettings} onUpdateSettings={v => onChange(p => ({ ...p, visualizationSettings: v }))} activeFitAois={project.fittingConfig.activeFitAois}
              calcState={live ? (stale.length ? 'stale' : 'fresh') : 'none'} angleColors fitHeight autoNk={autoNk} onToggleFitAoi={toggleAoi}
              onSelectAllFitAois={all => onChange(p => ({ ...p, fittingConfig: { ...p.fittingConfig, activeFitAois: all ? [...(p.experimentData?.angles ?? [])] : (p.experimentData?.angles ?? []).slice(0, 1) } }))} />
          </div>
        </div>
      )}

      {compare && (
        <div className="mw-overlay" role="dialog" aria-modal="true" aria-label="比較候選" data-testid="compare-dialog">
          <div className="mw-box mw-small">
            <header className="mw-head"><h2>比較候選</h2><button type="button" className="mw-x" aria-label="關閉" onClick={() => setCompare(false)}>✕</button></header>
            <div className="mw-body">
              <table className="mm-table" data-testid="compare-table"><thead><tr><th>名稱</th>{manyLayersCmp ? <><th>各層膜厚 (nm)</th><th>總膜厚 (nm)</th></> : <th>膜厚 (nm)</th>}<th>MSE</th><th>主要吸收峰</th><th /></tr></thead>
                <tbody>{(comparison ?? []).map(r => <tr key={r.id}><td>{r.name}</td>
                  {manyLayersCmp ? <><td>{r.s.thicknessesNm.map((v, i) => { const e = uncThickness(r.u, i); return e?.status === 'ok' ? valueWithPm(e, showThickness) : showThickness(v); }).join(' / ')}</td><td data-testid="compare-total">{r.u?.total?.status === 'ok' ? valueWithPm({ value: r.u.total.value, status: 'ok', pm: r.u.total.pm, role: 'thickness' }, showThickness) : showThickness(r.s.totalNm)}</td></> : <td data-testid="compare-d">{(() => { const e = uncThickness(r.u, 0); return e?.status === 'ok' ? valueWithPm(e, showThickness) : showThickness(r.s.totalNm); })()}</td>}
                  <td>{r.s.mse.toFixed(3)}</td>
                  <td>{r.s.peak ? `${r.s.peak.wavelengthNm.toFixed(1)} nm／k ${showParam(r.s.peak.k)}` : '無'}</td>
                  <td>{r.cand && <button type="button" data-testid="candidate-restore" onClick={() => restoreCandidate(r.cand!)}>還原</button>}</td></tr>)}</tbody></table>
            </div>
          </div>
        </div>
      )}
      {uniq && (
        <UniquenessDialog layers={layers} onClose={() => setUniq(false)}
          buildInput={(targetKey, lo, hi, n) => ({ points, options: signOpts, state: plain(withoutCandidates(ensureLayers(stRef.current))), targetKey, lo, hi, n })}
          onUse={ls => { commit(withLayers(stRef.current, plain(ls), { fitted: false })); setInfo('已改用唯一性檢查找到的解（參數已更新，可按「擬合」再細修；「復原」回到原來的參數）。'); setError(''); }} />
      )}
      {wizard && (
        <ManualWizard points={points} optionsFor={optionsFor} initial={wizardInitial} substrateText={substrateText} onOpenSettings={onOpenSettings}
          onFinish={finishWizard} onCancel={() => setWizard(false)} />
      )}
    </div>
  );
}
