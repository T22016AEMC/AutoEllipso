import React, { useEffect, useMemo, useRef, useState } from 'react';
import { cauchyN } from '../autofit/cauchy';
import { download, nkCsv, psiDeltaCsv } from '../autofit/exports';
import {
  MANUAL_STAGES, MAX_OSCS, addOsc, changeType, contextOf, deleteOsc, duplicateOsc, evaluate, initialSettings, newManualFit, newOscFor, plain, resultOf, restoreSnapshot,
  setOscFit, setParam, setThickness, signature, snapshotOf, staleStages, stepOptions, withoutCandidates,
  type Ctx, type ManualFitState, type ManualOp, type ManualStageId, type OscType,
} from '../autofit/manualFit';
import { useManualFitRun } from '../hooks/useManualFitRun';
import type { EllipsometryProject } from '../types/ellipsometry';
import { autoOf, manualOptionsOf, pointsOf, problemOf, settingsOf } from '../unified/autoBridge';
import { ManualCurves, type CurveSeries } from './ManualCurves';
import { OscEditor } from './ManualOscEditor';

interface Props {
  project: EllipsometryProject; onChange: (update: (p: EllipsometryProject) => EllipsometryProject) => void; disabled?: boolean;
  /** Kept so the earlier page's callers still compile; the steps now run in the panel's own worker. */
  onCancel?: () => void; onRunStage?: (stage: number, onProgress: (p: never) => void) => Promise<void>;
}
const btn = 'expert-button border expert-border expert-card rounded';
const fmt = (v: number | null | undefined, d = 4) => (v === null || v === undefined ? '—' : Number.isFinite(v) ? String(+v.toPrecision(d + 2)) : '無法計算');
const COLORS = { exp: 'var(--measurement)', calc: 'var(--primary)', a: 'var(--accent)', b: 'var(--primary)' };
const UNDO_LIMIT = 40;

/** The step-by-step manual fit. Steps run src/autofit (the auto-fit page's functions); Gen-Osc and the last step hold the mixed-model editor. */
export function ExpertFittingPanel({ project, onChange, disabled = false }: Props) {
  const points = useMemo(() => pointsOf(project), [project.experimentData]); // eslint-disable-line react-hooks/exhaustive-deps
  const baseOpts = useMemo(() => manualOptionsOf(project), [project.experimentData, project.fittingConfig, project.substrate, project.autoFit, project.layers]); // eslint-disable-line react-hooks/exhaustive-deps
  const layer = project.layers[0];
  const defaults = useMemo(() => { const a = layer ? autoOf(layer) : null; return initialSettings(a?.model, a?.oscCount); }, [layer]);
  const st: ManualFitState = project.manualFit ?? newManualFit(defaults);
  const stRef = useRef(st); stRef.current = st;
  const [selected, setSelected] = useState(() => Math.min(MANUAL_STAGES.length - 1, st.stage));
  const [error, setError] = useState('');
  // the history lives in refs (a quick second click must see the first one's result); `tick` only repaints the buttons
  const undoRef = useRef<ManualFitState[]>([]), redoRef = useRef<ManualFitState[]>([]);
  const [, setTick] = useState(0);
  const undo = undoRef.current, redo = redoRef.current;
  const [candidateName, setCandidateName] = useState('手動候選');
  const [aoi, setAoi] = useState<number | null>(null);
  const runner = useManualFitRun();
  const lastEdit = useRef({ key: '', at: 0 });

  const problem = project.layers.length > 1 ? '手動分步擬合目前只支援單層膜；多層請用自動擬合頁。' : problemOf(project);
  const locked = disabled || runner.busy;
  const stage = MANUAL_STAGES[selected], id = stage.id as ManualStageId;

  // what the steps read: the options of the project; steps whose inputs changed are out of date
  const sig = useMemo(() => signature(points, stepOptions(baseOpts, st.settings), 'final'), [points, baseOpts, st.settings]);
  const stale = useMemo(() => staleStages(st, sig), [st, sig]);
  const isStale = (s: ManualStageId) => stale.includes(s);

  // the table as it is: curves and MSE of every edit, without a fit
  const hasModel = !!st.model;
  const ctx: Ctx | null = useMemo(() => {
    if (!hasModel || problem) return null;
    try { const c = contextOf(points, baseOpts); if (st.base) c.P.setShift(st.base.aoiShiftDeg); return c; } catch { return null; }
  }, [hasModel, st.base, points, baseOpts, problem]);
  const live = useMemo(() => { if (!ctx || !st.model) return null; try { return evaluate(ctx, st.model); } catch { return null; } }, [ctx, st.model]);

  function apply(next: ManualFitState) { stRef.current = next; onChange(p => ({ ...p, manualFit: next })); }
  function remember(prev: ManualFitState) { undoRef.current = [...undoRef.current.slice(-(UNDO_LIMIT - 1)), withoutCandidates(prev)]; redoRef.current = []; setTick(t => t + 1); }
  /** A change of the page: one undo step. */
  function commit(next: ManualFitState) { remember(stRef.current); apply(next); }
  /** A change of the table: typing in one box is one undo step. */
  function edit(key: string, next: ManualFitState) {
    const now = Date.now(), same = lastEdit.current.key === key && now - lastEdit.current.at < 2000;
    if (!same) remember(stRef.current);
    lastEdit.current = { key, at: now };
    apply({ ...next, fitted: false });
  }
  function patchModel(key: string, f: (m: NonNullable<ManualFitState['model']>) => NonNullable<ManualFitState['model']>) {
    const cur = stRef.current; if (!cur.model) return;
    try { edit(key, { ...cur, model: f(cur.model) }); setError(''); } catch (e) { setError((e as Error).message); }
  }

  const aois = useMemo(() => [...new Set(points.map(p => p.aoiDeg))].sort((a, b) => a - b), [points]);
  const viewAoi = aoi !== null && aois.includes(aoi) ? aoi : aois[0] ?? 0;

  async function run(op: ManualOp) {
    setError('');
    try {
      const next = await runner.run({ op, points, options: baseOpts, state: plain(withoutCandidates(stRef.current)) });
      commit({ ...next, candidates: stRef.current.candidates });
    } catch (e) {
      setError((e as Error).name === 'AbortError' ? '已停止執行；保留已完成的結果。' : (e as Error).message);
    }
  }
  const setSettings = (patch: Partial<ManualFitState['settings']>) => commit({ ...stRef.current, settings: { ...stRef.current.settings, ...patch } });
  const setShared = (patch: Partial<ReturnType<typeof settingsOf>>) => onChange(p => ({ ...p, autoFit: { ...p.autoFit, ...patch } }));

  // keep the shown step inside the list when a project is opened
  useEffect(() => { setSelected(s => Math.min(MANUAL_STAGES.length - 1, s)); }, [project.id]);

  const requires: Partial<Record<ManualStageId, string | null>> = {
    genosc: st.done.bspline && st.base ? null : '請先完成 B-Spline 步驟。',
    final: st.model ? null : '請先在 Gen-Osc 建立振子表（或新增振子）。',
  };
  const blocked = problem ?? requires[id] ?? null;

  const ec = ctx;
  function onAdd(type: OscType) {
    patchModel(`add${Date.now()}`, m => addOsc(m, newOscFor(ec ?? contextOf(points, baseOpts), m, type, st.target ?? st.base ?? null)));
  }
  function saveCandidate() {
    const cur = stRef.current;
    if (!cur.model) return;
    apply({ ...cur, candidates: [...cur.candidates, { id: `c${Date.now().toString(36)}${cur.candidates.length}`, name: candidateName.trim() || '手動候選', stage: selected, snapshot: snapshotOf(cur) }] });
  }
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

  // ── charts ──
  const expPts = useMemo(() => points.filter(p => p.aoiDeg === viewAoi).sort((a, b) => a.wavelengthNm - b.wavelengthNm), [points, viewAoi]);
  const calcPts = (list: { wavelengthNm: number; aoiDeg: number; psiCalc: number; deltaCalc: number }[] | undefined) => (list ?? []).filter(p => p.aoiDeg === viewAoi).sort((a, b) => a.wavelengthNm - b.wavelengthNm);
  const psiDelta = (calc: ReturnType<typeof calcPts>): CurveSeries[][] => (['psi', 'delta'] as const).map(key => [
    { name: '量測', color: COLORS.exp, dots: true, points: expPts.map(p => [p.wavelengthNm, key === 'psi' ? p.psiDeg : p.deltaDeg] as [number, number]) },
    ...(calc.length ? [{ name: '模型', color: COLORS.calc, points: calc.map(p => [p.wavelengthNm, key === 'psi' ? p.psiCalc : p.deltaCalc] as [number, number]) }] : []),
  ]);
  const nkSeries = (w: number[], n: number[], k: number[], tag: string, dash = false): CurveSeries[] => [
    { name: `n ${tag}`, color: COLORS.a, dash, points: w.map((x, i) => [x, n[i]]) }, { name: `k ${tag}`, color: COLORS.b, dash, points: w.map((x, i) => [x, k[i]]) },
  ];
  const baseNk = st.base ? nkSeries(st.base.wavelengthNm, st.base.n, st.base.k, 'B-Spline', true) : [];
  const targetNk = st.target && st.base ? nkSeries(st.base.wavelengthNm, st.target.n, st.target.k, 'KK B-Spline（目標）', true) : baseNk;

  const charts = (() => {
    const tds = (calc: ReturnType<typeof calcPts>) => psiDelta(calc).map((s, i) => <ManualCurves key={i} title={`${i === 0 ? 'Ψ' : 'Δ'}（度）— ${viewAoi}°`} series={s} testId={`chart-${i === 0 ? 'psi' : 'delta'}`} />);
    if (id === 'data') return <>{tds([])}</>;
    if (id === 'coarse') {
      return st.coarse && !isStale('coarse') ? (
        <ManualCurves title="粗掃：MSE 對膜厚" unit="nm" testId="chart-coarse"
          series={st.coarse.curves.map((c, i) => ({ name: `起點 n=${c.n0}`, color: ['var(--accent)', 'var(--primary)', 'var(--measurement)', 'var(--warn)', 'var(--ok)'][i % 5], points: c.thicknessNm.map((d, j) => [d, c.mse[j]] as [number, number]) }))} />
      ) : null;
    }
    if (id === 'cauchy') {
      const c = st.cauchy && !isStale('cauchy') ? st.cauchy : null;
      const wl = st.base?.wavelengthNm ?? [];
      return <>
        {c && <ManualCurves title="Cauchy 的 n（k = 0）" testId="chart-cauchy-n" series={[{ name: 'n', color: COLORS.a, points: (wl.length ? wl : [c.transparentMinNm, 1000]).filter(x => x >= c.transparentMinNm).map(x => [x, cauchyN(c, x)] as [number, number]) }]} />}
        {tds(c ? calcPts(c.points) : [])}
      </>;
    }
    if (id === 'bspline') {
      const b = st.base && !isStale('bspline') ? st.base : null;
      return <>{b && <ManualCurves title="B-Spline 的 n、k" testId="chart-nk" series={nkSeries(b.wavelengthNm, b.n, b.k, 'B-Spline')} />}{tds(b ? calcPts(b.points) : [])}</>;
    }
    return <>
      {live && <ManualCurves title="混合模型的 n、k（虛線＝B-Spline 目標）" testId="chart-nk" series={[...nkSeries(live.wavelengthNm, live.n, live.k, '模型'), ...targetNk]} />}
      {tds(calcPts(live?.points))}
    </>;
  })();

  function downloadCsv(kind: 'nk' | 'psi') {
    if (!ec || !st.model || !st.base) return;
    const r = resultOf(ec, st.base, st.model, live ?? evaluate(ec, st.model));
    if (kind === 'nk') download('手動擬合_nk.csv', nkCsv(r)); else download('手動擬合_PsiDelta.csv', psiDeltaCsv(r));
  }

  const c = st.cauchy, b = st.base, g = st.genosc;
  const status = (s: ManualStageId) => (st.done[s] ? (isStale(s) ? '過期' : '已完成') : '尚未執行');
  const shared = settingsOf(project);
  const num = (label: string, value: number, onSet: (v: number) => void, testId?: string) => (
    <label className="flex flex-col gap-1">{label}
      <input aria-label={label} data-testid={testId} className="expert-input p-2 border expert-border rounded" type="number" step="any" disabled={locked} value={value} onChange={e => { const v = Number(e.target.value); if (e.target.value !== '' && Number.isFinite(v)) onSet(v); }} />
    </label>
  );

  return (
    <div className="ui1-surface expert-panel expert-card expert-muted manual-stage-panel p-4" role="region" aria-label="手動分步擬合">
      <div className="expert-content max-w-[1500px] mx-auto space-y-3 text-sm">
        <h2 className="text-xl font-bold expert-text">手動分步擬合</h2>
        <p className="expert-info" data-testid="manual-note">和自動擬合頁是同一個計算；這裡可以一步一步看，並在 Gen-Osc 與最後一步自己改振子表（多種類型混用）。</p>
        {problem && <p role="alert" data-testid="manual-problem">{problem}</p>}
        <nav className="expert-stages flex flex-wrap" aria-label="擬合步驟">
          {MANUAL_STAGES.map((s, i) => (
            <button key={s.id} type="button" disabled={locked} aria-current={selected === i ? 'step' : undefined} data-testid={`stage-tab-${s.id}`}
              className={`${btn} ${selected === i ? 'expert-stage-current' : ''}`} onClick={() => { setSelected(i); setError(''); }}>
              {i + 1}. {s.name}{st.done[s.id] ? (isStale(s.id) ? '（過期）' : ' ✓') : ''}
            </button>
          ))}
        </nav>
        <div className="manual-stage-actions flex flex-wrap gap-2 items-center" aria-label="步驟操作" data-testid="manual-actions">
          <button className={`${btn} expert-primary`} data-testid="stage-run" disabled={locked || !!blocked || id === 'genosc' || id === 'final'} hidden={id === 'genosc' || id === 'final'} onClick={() => run(id)}>執行</button>
          <button className={btn} disabled={locked || selected === 0} onClick={() => { setSelected(selected - 1); setError(''); }}>上一步</button>
          <button className={btn} disabled={locked || selected === MANUAL_STAGES.length - 1} onClick={() => { setSelected(selected + 1); setError(''); }}>下一步</button>
          <button className={`${btn} expert-stop`} data-testid="stage-stop" disabled={!runner.busy} onClick={runner.stop}>停止</button>
          <button className={btn} data-testid="undo" disabled={locked || !undo.length} onClick={doUndo}>復原</button>
          <button className={btn} data-testid="redo" disabled={locked || !redo.length} onClick={doRedo}>重做</button>
          <input aria-label="候選名稱" className="expert-input border expert-border p-2 rounded" value={candidateName} onChange={e => setCandidateName(e.target.value)} />
          <button className={btn} data-testid="candidate-save" disabled={locked || !st.model} onClick={saveCandidate}>儲存候選</button>
          {st.candidates.map(cd => (
            <button className={btn} key={cd.id} data-testid="candidate-restore" disabled={locked} onClick={() => { commit(restoreSnapshot(stRef.current, cd)); setSelected(Math.min(MANUAL_STAGES.length - 1, Math.max(4, cd.stage))); }}>還原 {cd.name}</button>
          ))}
        </div>
        {runner.busy && (
          <p role="status" data-testid="manual-progress">
            {stage.name}執行中：{runner.progress?.stage ?? '準備中…'}
            <progress className="ml-2" max={1} value={runner.progress?.fraction ?? 0} />
          </p>
        )}
        {error && <p role="alert" data-testid="manual-error">{error}</p>}
        {stale.length > 0 && <p role="alert" data-testid="manual-stale">資料或擬合設定已改變，這些步驟的結果已過期：{stale.map(s => MANUAL_STAGES.find(x => x.id === s)!.name).join('、')}。振子表保留；要更新請重新執行。</p>}

        <section data-stage-page={id} aria-label={`${stage.name}步驟`}>
          <h3 className="text-lg font-bold expert-text">{selected + 1}. {stage.name}</h3>
          <p>{stage.description}</p>
          <p role="status" className="manual-compact" data-testid="stage-status">{status(id)}{blocked && !problem ? `；${blocked}` : ''}</p>
          <div className="manual-stage-grid">
            <div className="space-y-4 min-w-0" aria-label={`${stage.name}控制項`}>
              {id === 'data' && (
                <>
                  {st.data && !isStale('data') ? (
                    <dl className="space-y-1" data-testid="data-summary">
                      <dt>量測點數</dt><dd>{st.data.nObs}（{st.data.nWavelengths} 個波長）</dd>
                      <dt>入射角</dt><dd>{st.data.aois.join('／')}°</dd>
                      <dt>擬合波長範圍</dt><dd>{fmt(st.data.wlMin, 5)}–{fmt(st.data.wlMax, 5)} nm</dd>
                      <dt>基板</dt><dd>{st.data.substrate}</dd>
                      <dt>氧化層</dt><dd>{st.data.oxideNm > 0 ? `${st.data.oxideNm} nm` : '關閉'}</dd>
                      {st.data.warnings.map((w, i) => <dd key={i} role="alert">{w}</dd>)}
                    </dl>
                  ) : <p>按「執行」檢查資料。</p>}
                  <p className="expert-muted">範圍、入射角與基板在頂部「擬合設定」改，兩個擬合頁共用。</p>
                </>
              )}
              {id === 'coarse' && (
                <>
                  {num('粗掃膜厚下限（nm）', shared.thicknessMinNm, v => setShared({ thicknessMinNm: v }), 'coarse-min')}
                  {num('粗掃膜厚上限（nm）', shared.thicknessMaxNm, v => setShared({ thicknessMaxNm: v }), 'coarse-max')}
                  {st.coarse && !isStale('coarse') && <p data-testid="coarse-best">最低 MSE 在膜厚 {fmt(st.coarse.best.thicknessNm)} nm、起點 n = {st.coarse.best.n0}（MSE {fmt(st.coarse.best.mse)}）。</p>}
                </>
              )}
              {id === 'cauchy' && (
                <>
                  {num('透明區起點（nm）', shared.transparentMinNm, v => setShared({ transparentMinNm: v }), 'cauchy-tr')}
                  {c && !isStale('cauchy') && (
                    <div data-testid="cauchy-result" className="space-y-1">
                      <p>膜厚 {fmt(c.thicknessNm)} nm；Cauchy A／B／C = {fmt(c.A)}／{fmt(c.B)}／{fmt(c.C)}；MSE {fmt(c.mse)}（{c.nObs} 點）。</p>
                      <p>使用的透明區：≥ {c.transparentMinNm} nm{c.transparentMinNm !== c.requestedNm ? `（原設定 ${c.requestedNm} nm）` : ''}。</p>
                      {c.notes.map((t, i) => <p key={i}>{t}</p>)}
                      {c.warnings.map((w, i) => <p key={i} role="alert">{w.message}{w.detail ? `（${w.detail}）` : ''}</p>)}
                    </div>
                  )}
                </>
              )}
              {id === 'bspline' && (
                <>
                  <label className="block"><input type="checkbox" data-testid="bspline-kk" disabled={locked} checked={st.settings.kk} onChange={e => setSettings({ kk: e.target.checked })} /> KK 一致的 B-spline（手動擬合自己的開關，預設關）</label>
                  {b && !isStale('bspline') && (
                    <div data-testid="bspline-result" className="space-y-1">
                      <p>{b.thicknessUndetermined ? '膜厚無法決定' : `膜厚 ${fmt(b.thicknessNm)} nm`}；MSE {fmt(b.mse)}；{b.scan ? '整段都吸收的膜：已做膜厚掃描' : b.fullBandAbsorbing ? '整段都吸收：用固定膜厚' : '透明區 + 吸收區'}。</p>
                      {b.scan && <p role="alert" data-testid="bspline-scan-note">吸收膜的膜厚與 n/k 會互相補償，這個膜厚僅供參考；請用 TEM、XRR 或已知膜厚確認。</p>}
                      {b.notes.map((t, i) => <p key={i}>{t}</p>)}
                      {b.warnings.map((w, i) => <p key={i} role="alert">{w.message}</p>)}
                    </div>
                  )}
                </>
              )}
              {(id === 'genosc' || id === 'final') && (
                <>
                  {id === 'genosc' && (
                    <div className="space-y-2" data-testid="genosc-build">
                      <div className="flex flex-wrap gap-2 items-end">
                        <label>自動建立的類型
                          <select aria-label="自動建立的振子類型" data-testid="build-kind" className="expert-input p-2 border expert-border rounded" disabled={locked} value={st.settings.oscKind} onChange={e => setSettings({ oscKind: e.target.value as ManualFitState['settings']['oscKind'] })}>
                            <option value="gaussian">Gaussian</option><option value="lorentz">Lorentz</option><option value="tauc-lorentz">Tauc-Lorentz</option>
                          </select>
                        </label>
                        <label>個數
                          <select aria-label="自動建立的振子個數" data-testid="build-count" className="expert-input p-2 border expert-border rounded" disabled={locked} value={st.settings.oscCount ?? 'auto'} onChange={e => setSettings({ oscCount: e.target.value === 'auto' ? null : Number(e.target.value) })}>
                            <option value="auto">自動</option>{Array.from({ length: 10 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
                          </select>
                        </label>
                        <button className={`${btn} expert-primary`} data-testid="genosc-build-run" disabled={locked || !!blocked} onClick={() => run('genosc')}>自動建立</button>
                        <button className={btn} data-testid="genosc-fit-eps" disabled={locked || !st.model || !st.base} onClick={() => run('genosc-fit')}>依目前表格擬合 ε</button>
                      </div>
                      <p className="expert-muted">「自動建立」逐個加振子（和自動擬合同一個函式）；之後可在下方改類型、新增、刪除、鎖定。「依目前表格擬合 ε」只讓表格逼近 B-spline 的 n、k，不動 Ψ/Δ。</p>
                      {g && st.model && <p data-testid="genosc-summary">{g.auto ? '自動個數' : '指定個數'}：{st.model.oscs.length} 項；各個數的 MSE：{g.steps.map(s => `${s.count}→${fmt(s.mse, 3)}`).join('、')}。{g.notes.join(' ')}</p>}
                      {st.model && st.epsRms && <p data-testid="eps-rms">與 B-spline ε 的均方根差：ε1 {fmt(st.epsRms.eps1)}、ε2 {fmt(st.epsRms.eps2)}。</p>}
                    </div>
                  )}
                  {id === 'final' && (
                    <div className="space-y-2" data-testid="final-run">
                      <div className="flex flex-wrap gap-2">
                        <button className={`${btn} expert-primary`} data-testid="final-fit" disabled={locked || !!blocked} onClick={() => run('final')}>擬合 Ψ/Δ</button>
                        <button className={btn} data-testid="dl-nk" disabled={!st.model || !st.base} onClick={() => downloadCsv('nk')}>下載 n/k CSV</button>
                        <button className={btn} data-testid="dl-psi" disabled={!st.model || !st.base} onClick={() => downloadCsv('psi')}>下載 Ψ/Δ CSV</button>
                      </div>
                      <p className="expert-muted">用目前的表格（含鎖定與界線）直接擬合量測的 Ψ/Δ。{st.fitted ? '表格是這一步擬合的結果。' : '表格有改動或還沒擬合：下面的 MSE 是目前數值的，不是擬合後的。'}</p>
                    </div>
                  )}
                  {st.model ? (
                    <>
                      <OscEditor model={st.model} locked={locked}
                        onParam={(osc, param, patch) => patchModel(`p:${osc}:${param}:${Object.keys(patch).join(',')}`, m => setParam(m, { osc, param }, patch))}
                        onThickness={patch => patchModel(`d:${Object.keys(patch).join(',')}`, m => setThickness(m, patch))}
                        onOscFit={(osc, fit) => patchModel(`lock${Date.now()}`, m => setOscFit(m, osc, fit))}
                        onType={(osc, type) => patchModel(`type${Date.now()}`, m => changeType(m, osc, type, ec?.emax ?? 6.2, type === 'free' ? newOscFor(ec ?? contextOf(points, baseOpts), m, 'free', null).knots : undefined))}
                        onAdd={onAdd}
                        onDuplicate={osc => patchModel(`dup${Date.now()}`, m => duplicateOsc(m, osc))}
                        onDelete={osc => patchModel(`del${Date.now()}`, m => deleteOsc(m, osc))} />
                    </>
                  ) : <p role="status" className="manual-compact">還沒有振子表。{id === 'genosc' ? '完成 B-Spline 後按「自動建立」。' : '請先在 Gen-Osc 步驟建立。'}</p>}
                </>
              )}
            </div>
            <div className="space-y-4 min-w-0" aria-label={`${stage.name}圖表`}>
              {aois.length > 1 && (
                <label>顯示角度
                  <select aria-label="顯示角度" className="expert-input p-2 border expert-border rounded" value={viewAoi} onChange={e => setAoi(+e.target.value)}>{aois.map(a => <option key={a} value={a}>{a}°</option>)}</select>
                </label>
              )}
              {(id === 'genosc' || id === 'final') && live && st.model && (
                <div className="expert-metrics flex flex-wrap gap-4" role="status" aria-label="目前表格的結果" data-testid="live-metrics">
                  <b data-testid="live-mse">MSE {fmt(live.mse)}</b>
                  <span data-testid="live-thickness">膜厚 {fmt(st.model.thickness.value)} nm</span>
                  <span>自由參數 {live.nFree}</span>
                  {!st.fitted && id === 'final' && <span>（尚未擬合 Ψ/Δ 或表格已改）</span>}
                  {live.minEps2 < -1e-10 && <span role="alert">ε2 有負值（最小 {fmt(live.minEps2, 3)}）</span>}
                </div>
              )}
              {id === 'bspline' && b && !isStale('bspline') && <div className="expert-metrics flex flex-wrap gap-4" role="status" data-testid="bspline-metrics"><b>MSE {fmt(b.mse)}</b><span>膜厚 {fmt(b.thicknessNm)} nm</span></div>}
              {charts}
            </div>
          </div>
        </section>
        <p className="expert-muted text-xs">最多 {MAX_OSCS} 項。{st.candidates.length ? `已存 ${st.candidates.length} 個候選。` : ''}</p>
      </div>
    </div>
  );
}

