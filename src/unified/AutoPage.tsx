/**
 * 「自動擬合」: the original screen (layers left, model and parameters in the middle, charts right, toolbar on top, 擬合設定 window),
 * calculated by the engine in src/autofit. The result is shown below the workspace on the same screen.
 */
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AutofitStopped, startAutofit } from '../autofit/client';
import { describeSite } from '../autofit/importData';
import { download, efitLayerTag, efitNkCsv, nkCsv, peaksByHeight, psiDeltaCsv, solutionView, summaryText, UNDETERMINED_FILE_SUFFIX, unusableReason } from '../autofit/exports';
import type { AutofitResult, ThicknessScan } from '../autofit/types';
import { uncRough, uncThickness } from '../autofit/uncertainty';
import { valueWithPm } from '../components/UncertaintyBits';
import { UNDETERMINED_BY_SPECTRUM } from '../autofit/scanText';
import { ModelLibraryModal } from '../components/ModelLibraryModal';
import { SampleStackPanel } from '../components/SampleStackPanel';
import { TopToolbar } from '../components/TopToolbar';
import type { AutoNk } from '../components/OpticalConstantsPanel';
import { VisualizerPanel } from '../components/VisualizerPanel';
import { exportProjectJson } from '../data/export';
import type { EllipsometryDataPoint, Layer, Substrate, VisualizationSettings } from '../types/ellipsometry';
import { afterLayerCountChange, applyFit, autoOf, changedSettings, dataSignature, modelSummary, transparentWarning, emaxOfProject, inputSignature, layerWithModel, MAX_LAYERS, newAutoLayer, nkCoverage, opticalFixed, optionsOf, pointsOf, problemOf, releaseOptical, resetSettings } from './autoBridge';
import { AutoParamPanel } from './AutoParamPanel';
import { Result, ScanView } from './AutoResult';
import { AutoSettingsModal } from './AutoSettingsModal';
import { AutoParamModal } from './AutoParamModal';
import { thinResultLine } from '../autofit/thinFilmText';
import { fixed } from '../autofit/numfmt';
import { layersFromAuto } from '../autofit/manualStack';
import { ImportModal } from './ImportModal';
import { compareNotes, oscModelOf, oscMseHighNote } from '../autofit/flowText';
import { ModelHistoryTable, oscCountText, pushHistory, type HistEntry } from './ModelHistory';
import { MODEL_LABEL, modelLabelIn } from '../autofit/layerModels';
import type { SharedProject } from './useSharedProject';

interface SiteRun { label: string; status: 'waiting' | 'running' | 'done' | 'error' | 'stopped'; result?: AutofitResult; error?: string; stage?: string; workerMs?: number }
const fmt = (v: number, d = 2) => (Number.isFinite(v) ? fixed(v, d) : '—');
const baseName = (name: string) => name.replace(/\.[^.]+$/, '');

/** 「60.94 ± 0.03」 for the thickness of a layer of the result on screen; undefined when there is no ± (an old result, an earlier candidate, a result that is out of date, B-spline, 僅供參考). */
function thicknessPm(cur: AutofitResult, sol: number, stale: boolean, layer: number): string | undefined {
  const e = !stale && sol === 0 ? uncThickness(cur.uncertainty, layer) : undefined;
  return e?.status === 'ok' ? valueWithPm(e, x => fmt(x)) : undefined;
}
export default function AutoPage({ shared, active, onResult, onSendToManual }: { shared: SharedProject; active: boolean; onResult?: (r: AutofitResult | null, sol?: number) => void; onSendToManual?: (r: AutofitResult, sol: number) => void }) {
  const { compute, siteData, notices, setNotices } = shared;
  const { project, setProject } = compute;
  const [selected, setSelected] = useState<string>(() => project.layers[0]?.id ?? 'ambient');
  const [importOpen, setImportOpen] = useState(false);
  const [dropFile, setDropFile] = useState<File | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [paramOpen, setParamOpen] = useState(false);
  const [pendingRefit, setPendingRefit] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [tick, setTick] = useState(0);
  const t0 = useRef(0);
  const [runs, setRuns] = useState<SiteRun[]>([]);
  const [shownRun, setShownRun] = useState(0);
  const [history, setHistory] = useState<HistEntry[]>([]);   // 「模型比較」: earlier fits of the same data (memory only)
  const [histPick, setHistPick] = useState<number | null>(null);   // a row of it put back on screen
  const histSeq = useRef(0);
  const [lwOn, setLwOn] = useState(false);   // the free-k result of the long-wave offer is on screen (the user pressed the button)
  const [solIdx, setSolIdx] = useState(0);   // the candidate shown in the result (the charts on the right follow it)
  const [busy, setBusy] = useState(false);
  const [resultSig, setResultSig] = useState<string | null>(null);
  const [runSig, setRunSig] = useState<string | null>(null);   // the input of the last run: its error stays on screen only while the input is still the same
  // thickness picked on the scan curve: the fit that follows is a fixed-thickness fit, and the curve stays on screen with the pick marked
  const [pick, setPick] = useState<{ nm: number; scan: ThicknessScan } | null>(null);
  const [pendingPick, setPendingPick] = useState<{ nm: number; scan: ThicknessScan } | null>(null);
  const stopRef = useRef<{ stop: () => void; stopped: boolean } | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const importSeq = useRef(0);
  const runSeq = useRef(0);   // a fit may write its result back only while its number is still the current one

  // project files of the old version (or of the manual page) have layers without the auto-fit settings
  useEffect(() => {
    if (project.layers.some(l => !l.auto)) setProject(p => ({ ...p, layers: p.layers.map(l => (l.auto ? l : { ...l, auto: autoOf(l) })) }));
    // 「混合振子」 is no longer a model of the auto page (any mix of oscillators is the manual page's table): an old project's layer asks for a new choice
    if (project.layers.some(l => autoOf(l).model === 'multi_oscillator')) {
      setProject(p => ({ ...p, layers: p.layers.map(l => (autoOf(l).model === 'multi_oscillator' ? { ...layerWithModel(l, 'auto', null, emaxOfProject(p)), auto: { ...autoOf(layerWithModel(l, 'auto', null, emaxOfProject(p))), unchosen: true } } : l)) }));
      setNotices([...notices, '這個專案用了「混合振子」，自動擬合已不提供；那一層請重新選擇模型。要混合多種振子，請到「手動擬合」建立模型。']);
    }
    if (selected !== 'ambient' && selected !== 'substrate' && !project.layers.some(l => l.id === selected)) setSelected(project.layers[0]?.id ?? 'ambient');
  }, [project.layers, selected, setProject]);

  const problem = useMemo(() => problemOf(project), [project]);
  const sig = useMemo(() => inputSignature(project), [project]);
  const changed = useMemo(() => changedSettings(project), [project]);
  const emax = useMemo(() => emaxOfProject(project), [project]);
  const hasResult = runs.some(r => r.result);
  const stale = hasResult && resultSig !== null && resultSig !== sig && histPick === null;
  const sites = siteData?.sites ?? (project.experimentData?.points.length ? [{ label: project.experimentData.filename, points: pointsOf(project) }] : []);
  const info = useMemo(() => (project.experimentData?.points.length ? describeSite(pointsOf(project)) : null), [project.experimentData]);

  // ── layer operations ──
  const updateLayers = (f: (ls: Layer[]) => Layer[]) => setProject(p => ({ ...p, layers: f(p.layers) }));
  // a new layer has no chosen model (「請選擇模型」); 'auto' is B-Spline for one layer and Drude + 3 Lorentz for several, so it does not survive a change between one and several
  const addLayer = () => { if (project.layers.length >= MAX_LAYERS) return; const l = newAutoLayer(project.layers.length + 1); setProject(p => ({ ...p, layers: afterLayerCountChange(p.layers, [...p.layers, l]) })); setSelected(l.id); };
  const deleteLayer = (id: string) => { if (project.layers.length <= 1) return; setProject(p => ({ ...p, layers: afterLayerCountChange(p.layers, p.layers.filter(l => l.id !== id)) })); if (selected === id) setSelected(project.layers.find(l => l.id !== id)!.id); };
  const duplicateLayer = (id: string) => {
    if (project.layers.length >= MAX_LAYERS) return;
    const t = project.layers.find(l => l.id === id); if (!t) return;
    const l: Layer = { ...JSON.parse(JSON.stringify(t)), id: `layer_${Date.now()}`, name: `${t.name} (副本)` };
    setProject(p => ({ ...p, layers: afterLayerCountChange(p.layers, [...p.layers, l]) })); setSelected(l.id);
  };
  const move = (i: number, d: -1 | 1) => updateLayers(ls => { const c = [...ls], j = i + d; if (j < 0 || j >= c.length) return ls; [c[i], c[j]] = [c[j], c[i]]; return c; });
  const updateLayer = (l: Layer) => updateLayers(ls => ls.map(x => (x.id === l.id ? l : x)));
  const updateSubstrate = (s: Substrate) => setProject(p => ({ ...p, substrate: s }));
  const updateViz = (v: VisualizationSettings) => setProject(p => ({ ...p, visualizationSettings: v }));
  const toggleAoi = (a: number) => setProject(p => {
    const all = p.experimentData?.angles ?? [], cur = p.fittingConfig.activeFitAois ?? all;
    const next = cur.includes(a) ? cur.filter(x => x !== a) : [...cur, a].sort((x, y) => x - y);
    return next.length ? { ...p, fittingConfig: { ...p.fittingConfig, activeFitAois: next } } : p;
  });

  const goResult = () => { const box = scrollRef.current, el = resultRef.current; if (box && el) box.scrollTo({ top: el.offsetTop - box.offsetTop, behavior: 'smooth' }); };

  // ── a new file, a project opened, a new project: nothing of the old one stays (a running fit is stopped and can no longer write back) ──
  const resetRun = () => {
    runSeq.current++;
    const c = stopRef.current;
    stopRef.current = null;
    if (c) { c.stopped = true; c.stop(); }
    setBusy(false); setRuns([]); setShownRun(0); setSolIdx(0); setHistory([]); setHistPick(null); setLwOn(false); setResultSig(null); setRunSig(null); setPick(null); setPendingPick(null);
  };
  const lastEpoch = useRef(shared.epoch);
  useLayoutEffect(() => { if (lastEpoch.current === shared.epoch) return; lastEpoch.current = shared.epoch; resetRun(); });   // eslint-disable-line react-hooks/exhaustive-deps

  // ── fit ──
  const fit = async (picked: { nm: number; scan: ThicknessScan } | null = null) => {
    if (busy || problemOf(project)) return;
    const seq = ++runSeq.current, live = () => seq === runSeq.current;
    setPick(picked); setHistPick(null); setLwOn(false);
    const p = project, list = sites;
    setRunSig(inputSignature(p));
    let options: ReturnType<typeof optionsOf>;
    try { options = optionsOf(p); }
    catch (e) { setRuns([{ label: list[0]?.label ?? '', status: 'error', error: e instanceof Error ? e.message : String(e) }]); setShownRun(0); return; }   // the message is shown, not swallowed
    setBusy(true); t0.current = Date.now();
    const ctl = { stop: () => {}, stopped: false };
    stopRef.current = ctl;
    const next: SiteRun[] = list.map(s => ({ label: s.label, status: 'waiting' }));
    setRuns(next.map(x => ({ ...x }))); setShownRun(0);
    for (let i = 0; i < list.length; i++) {
      if (!live()) return;
      if (ctl.stopped) { next[i].status = 'stopped'; continue; }
      next[i].status = 'running'; setRuns(next.map(x => ({ ...x })));
      const job = startAutofit(list[i].points, options, pr => { if (!live()) return; next[i].stage = pr.stage; setRuns(next.map(x => ({ ...x }))); });
      ctl.stop = job.stop;
      try {
        const { result, workerMs } = await job.promise;
        if (!live()) return;
        next[i] = { ...next[i], status: 'done', result, workerMs };
        if (i === 0 && list.length === 1) {
          // 「模型比較」 keeps one row per model for this data (a file with several sites is not compared)
          const multiL = p.layers.length > 1;
          setHistory(h => pushHistory(h, { id: ++histSeq.current, model: p.layers.map(l => modelLabelIn(autoOf(l).model, multiL)).join('＋'), count: oscCountText(result), result, dataSig: dataSignature(p) }));
        }
        if (i === 0) {
          // the fit of site 1 (the project's own data) is written back: thickness and the parameter table of every layer
          setProject(prev => { const out = { ...prev, layers: applyFit(prev.layers, result) }; const s = inputSignature(out); setResultSig(s); setRunSig(s); return out; });
        }
      } catch (e) {
        if (!live()) return;
        next[i] = { ...next[i], status: e instanceof AutofitStopped ? 'stopped' : 'error', error: e instanceof Error ? e.message : String(e) };
      }
      setRuns(next.map(x => ({ ...x })));
    }
    if (!live()) return;
    setBusy(false); stopRef.current = null;   // the screen stays where it is (no scrolling to the result)
  };
  const stop = () => { const c = stopRef.current; if (c) { c.stopped = true; c.stop(); } };

  // ── thickness scan: pick a thickness on the curve → fit again with that thickness fixed ──
  const refitAt = (nm: number, scan: ThicknessScan) => {
    const l0 = project.layers[0];
    if (busy || !l0 || project.layers.length !== 1) return;
    updateLayer({ ...l0, thicknessMin: nm, thicknessMax: nm, auto: { ...autoOf(l0), scan: false } });   // range lower = upper: the engine fixes the thickness
    setPendingPick({ nm, scan });
  };
  useEffect(() => { if (!busy) return; const id = setInterval(() => setTick(t => t + 1), 500); return () => clearInterval(id); }, [busy]);
  useEffect(() => {
    if (!pendingRefit || busy) return;
    setPendingRefit(false);
    void fit();
  }, [pendingRefit]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!pendingPick || busy) return;
    const p = pendingPick;
    setPendingPick(null);
    void fit(p);
  }, [pendingPick]);   // eslint-disable-line react-hooks/exhaustive-deps
  // 請填預計膜厚範圍: show the layer's thickness fields (start with the range that was scanned) and put the cursor in the lower limit
  const goRange = (scan: ThicknessScan) => {
    const l0 = project.layers[0];
    if (!l0) return;
    setSelected(l0.id);
    updateLayer({ ...l0, thicknessMin: scan.rangeNm[0], thicknessMax: scan.rangeNm[1], auto: { ...autoOf(l0), scan: false } });
    scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    setTimeout(() => { const el = document.querySelector<HTMLInputElement>('[aria-label="膜厚下限"]'); el?.focus(); el?.select(); }, 200);
  };

  const multi = sites.length > 1;
  const dsig = useMemo(() => dataSignature(project), [project]);
  useEffect(() => { setHistory(h => (h.length && h[0].dataSig !== dsig ? [] : h)); setHistPick(null); }, [dsig]);   // other data, range, angles, substrate or oxide: the comparison starts again
  const picked = histPick !== null ? history.find(h => h.id === histPick) ?? null : null;
  const baseRes = picked ? picked.result : runs[shownRun]?.result ?? null;
  useEffect(() => setLwOn(false), [baseRes]);
  const cur = lwOn && baseRes?.longwave?.alt ? baseRes.longwave.alt : baseRes;
  const compare = useMemo(() => {   // plain notes of the comparison (only numbers); a file with several sites has no table, so only the first note
    const m = baseRes ? oscModelOf(baseRes) : null;
    return baseRes && m ? compareNotes(baseRes, multi ? [] : history, picked?.model ?? (multi ? MODEL_LABEL[m] : history[history.length - 1]?.model ?? MODEL_LABEL[m]), !!oscMseHighNote(baseRes)) : [];
  }, [baseRes, history, picked]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setSolIdx(0), [cur]);
  const shownModel = multi || !baseRes ? null : (picked ?? history[history.length - 1])?.model ?? null;   // the model of the result on screen, not of the menu
  const name = baseName(siteData?.fileName ?? project.experimentData?.filename ?? 'autofit');
  const siteTag = multi ? `-${shownRun + 1}` : '';
  const doDownload = (kind: 'nk' | 'psi' | 'efitnk' | 'summary', sol: number) => {
    if (!cur) return;
    const src = { fileName: siteData?.fileName ?? project.experimentData?.filename ?? '', site: runs[shownRun].label, measuredAt: null, pick: pick ? { nm: pick.nm, scan: pick.scan } : null };
    const view = solutionView(cur, sol), bad = unusableReason(cur);
    const sfx = bad ? UNDETERMINED_FILE_SUFFIX : '', solTag = cur.stack?.nonUnique ? `_候選${sol + 1}` : '';
    if (kind === 'nk') download(`${name}${siteTag}${solTag}_nk${sfx}.csv`, nkCsv(view, cur.stack?.solutions[sol]));
    if (kind === 'psi') download(`${name}${siteTag}${solTag}_Psi_Delta_fit${sfx}.csv`, psiDeltaCsv(view));
    if (kind === 'efitnk' && !bad) download(`${name}${siteTag}${efitLayerTag(cur)?.file ?? ''}-E-FIT-NK.csv`, efitNkCsv(view), 'text/csv', false);
    if (kind === 'summary') download(`${name}${siteTag}${solTag}_summary${sfx}.txt`, summaryText(view, src, sol), 'text/plain');
  };

  // ── files ──
  const openProjectFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]; e.target.value = '';
    if (!f) return;
    const seq = ++importSeq.current;
    const reader = new FileReader();
    reader.onerror = () => alert('無法讀取專案檔案');
    reader.onload = () => {
      if (seq !== importSeq.current) return;
      try { shared.openProject(String(reader.result)); resetRun(); setSelected(''); } catch (err) { alert('專案載入失敗: ' + (err instanceof Error ? err.message : String(err))); }
    };
    reader.readAsText(f);
  };

  // the right-hand charts show the measured data; the model curve only where the table describes the layer (自動 / known n/k have no table)
  // Ψ/Δ model curves and residuals always come from the selected fit result (any model, any number of layers, the chosen candidate, the chosen site);
  // before a fit there are none (the residual plots say 尚未擬合 rather than drawing zeros).
  const solShown = cur ? Math.min(solIdx, (cur.stack?.solutions.length ?? 1) - 1) : 0;
  useEffect(() => { onResult?.(cur && !busy ? cur : null, solShown); }, [cur, busy, solShown]);   // eslint-disable-line react-hooks/exhaustive-deps
  const points: EllipsometryDataPoint[] = useMemo(() => {
    const pts = project.experimentData?.points ?? [];
    const strip = (p: EllipsometryDataPoint) => { const { psiCalc, deltaCalc, psiResidual, deltaResidual, ...rest } = p; return rest as EllipsometryDataPoint; };
    if (!cur) return pts.map(strip);
    const by = new Map(solutionView(cur, solShown).points.map(q => [`${q.wavelengthNm}|${q.aoiDeg}`, q]));
    const wrap = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;
    return pts.map(p => {
      const q = by.get(`${p.wavelength}|${p.aoi}`), s = strip(p);
      if (!q) return s;
      return { ...s, ...(shownRun > 0 ? { psiExp: q.psiExp, deltaExp: q.deltaExp } : {}), psiCalc: q.psiCalc, deltaCalc: q.deltaCalc, psiResidual: q.psiCalc - q.psiExp, deltaResidual: wrap(q.deltaCalc - q.deltaExp) };
    });
  }, [project.experimentData, cur, solShown, shownRun]);

  // the n/k tab of the right-hand charts: the n, k of the result on screen (the table the n/k CSV holds), the candidate chosen below
  const noRange = !!cur?.scan && cur.scan.rangeSource === 'default';   // an absorbing film fitted without a thickness range of the user
  const autoNk: AutoNk | null = useMemo(() => {
    if (!cur) return null;
    const st = cur.stack, v = solutionView(cur, solShown), bad = unusableReason(cur);
    const cand = st?.nonUnique ? `（候選 ${solShown + 1}）` : '';
    const layers = st ? st.solutions[solShown].layers.map((l, i) => ({ name: `第 ${i + 1} 層 ${l.name}${cand}`, n: l.n, k: l.k })) : [{ name: 'n、k', n: v.n, k: v.k }];
    const notes = [stale ? '結果未更新，請重新擬合。' : '', bad ? '這個結果不可當結果（膜厚無法唯一決定，僅供參考、不唯一或停在邊界），n、k 僅供參考。' : '', noRange ? '沒填膜厚範圍，膜厚與 n、k 僅供參考。' : ''].filter(Boolean);
    return { wavelengthNm: v.wavelengthNm, layers, ...(notes.length ? { note: notes.join('') } : {}) };
  }, [cur, solShown, stale, noRange]);

  // one line under the toolbar: the result in short (undetermined / non-unique / unusable are said, not only the numbers)
  // each chip is a complete piece of text (a bracket opened in a chip is closed in the same chip)
  const resultChips: string[] | null = cur && !busy ? (() => {
    const v = solutionView(cur, solShown), st = cur.stack, bad = unusableReason(cur), pk = peaksByHeight(v.peaks)[0];
    const stackLayers = st ? st.solutions[solShown].layers : null;
    const thk = (i: number, nm: number) => thicknessPm(cur, solShown, stale, i) ?? fmt(nm);
    const th = v.thinFilm ? thinResultLine(v.thicknessNm, v.thinFilm) : v.thicknessUndetermined ? (v.scan ? `膜厚 ${UNDETERMINED_BY_SPECTRUM}（採用 ${fmt(v.thicknessNm)} nm${noRange ? '，僅供參考' : ''}；符合的區間 ${v.scan.intervals.map(q => `${fmt(q.loNm, 1)}–${fmt(q.hiNm, 1)}`).join('、')} nm）` : '膜厚無法唯一決定，僅供參考')
      : stackLayers ? `膜厚 ${stackLayers.length === 1 ? `${thk(0, stackLayers[0].thicknessNm)} nm` : stackLayers.map((l, i) => `第 ${i + 1} 層 ${thk(i, l.thicknessNm)} nm`).join('、')}`
      : `膜厚 ${thk(0, v.thicknessNm)} nm${noRange ? '（僅供參考）' : ''}`;
    const tags = [v.thicknessUndetermined ? '僅供參考' : '', st?.nonUnique ? `不唯一（${st.solutions.length} 個候選解，目前看候選 ${solShown + 1}）` : '', bad && !v.thicknessUndetermined ? '不可當結果' : ''].filter(Boolean);
    const rf = v.mixed?.surface ? (() => { const t = v.mixed!.surface!, e = !stale && solShown === 0 ? uncRough(cur.uncertainty) : undefined; return `粗糙層 ${e?.status === 'ok' && e.pm !== undefined ? valueWithPm(e, x => fmt(x)) : fmt(t.thicknessNm)} nm${t.thicknessNm <= t.lo + 1e-6 ? '（停在邊界）' : ''}`; })() : null;
    return [th, ...(rf ? [rf] : []), `MSE ${fmt(v.mse, 3)}`, pk ? `主要吸收峰 ${fmt(pk.wavelengthNm, 1)} nm／${fmt(pk.k, 3)}` : '主要吸收峰 無', `警示 ${cur.warnings.length} 個${stale ? '（結果未更新，請重新擬合）' : ''}`, ...tags];
  })() : null;
  // a fit that failed: the message is on this row (not only in the table of sites below the fold); it goes away when the input changes or a new fit starts
  const failures = !busy && runSig !== null && runSig === sig ? runs.map((r, i) => ({ r, i })).filter(({ r }) => r.status === 'error') : [];
  const cover = useMemo(() => (info ? nkCoverage(project) : null), [project, info]);
  const useOverlap = () => { const o = cover?.overlap; if (!o) return; setProject(p => ({ ...p, fittingConfig: { ...p.fittingConfig, fitWavelengthMin: o[0], fitWavelengthMax: o[1] } })); };

  // the thickness each layer card shows after a fit (and 結果未更新，請重新擬合 once a setting changed)
  const cardFit: ({ nm: number; note?: string; pm?: string } | null)[] | undefined = cur && !busy ? project.layers.map((_, i) => {
    const v = solutionView(cur, solShown);
    if (cur.stack) { const l = cur.stack.solutions[solShown]?.layers[i]; return l && cur.stack.solutions[solShown].layers.length === project.layers.length ? { nm: l.thicknessNm, note: cur.stack.nonUnique ? '候選解' : undefined, pm: thicknessPm(cur, solShown, stale, i) } : null; }
    return i === 0 && project.layers.length === 1 ? { nm: v.thicknessNm, pm: thicknessPm(cur, solShown, stale, 0), note: v.thicknessUndetermined ? (v.scan ? UNDETERMINED_BY_SPECTRUM : '無法唯一決定，僅供參考') : noRange ? '僅供參考（沒填膜厚範圍）' : undefined } : null;
  }) : undefined;
  const scanShown: ThicknessScan | null = cur && project.layers.length === 1 ? (cur.scan ?? pick?.scan ?? null) : null;
  const scanView: ScanView | null = scanShown ? { scan: scanShown, pickedNm: pick && !cur?.scan ? pick.nm : null, busy, onPick: nm => refitAt(nm, scanShown), onGoRange: () => goRange(scanShown) } : null;
  // every layer whose optical parameters are all fixed: only its thickness can be fitted
  const fixedLayers = project.layers.map((l, i) => ({ l, i })).filter(({ l }) => opticalFixed(l));

  const downloads = cur ? [
    { id: 'nk', label: 'n/k CSV', sub: '波長、n、k（多層：每層一組）', onClick: () => doDownload('nk', 0) },
    { id: 'psi', label: 'Ψ/Δ 量測數據與模型擬合 CSV', sub: '量測值、擬合曲線', onClick: () => doDownload('psi', 0) },
    { id: 'efitnk', label: 'E-FIT-NK（SEA）', sub: unusableReason(cur) ? '這個結果不可當結果，不提供' : 'SEA 匯入格式', disabled: !!unusableReason(cur), onClick: () => doDownload('efitnk', 0) },
    { id: 'summary', label: '摘要 TXT', sub: '設定、膜厚、MSE、參數、警示', onClick: () => doDownload('summary', 0) },
  ] : [];

  return (
    <div className="uf-autopage" data-testid="autopage" hidden={!active}
      onDragOver={e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
      onDrop={e => { const f = e.dataTransfer.files[0]; if (f) { e.preventDefault(); setDropFile(f); setImportOpen(true); } }}>
      <input type="file" ref={fileInput} accept=".json" className="hidden" onChange={openProjectFile} />
      <TopToolbar
        project={project} isFitting={busy || compute.busy} mode="automatic" onModeChange={() => {}} manualOnly={false}
        autoPage={{ changed: changed.length, problem, downloads }}
        onNewProject={t => { shared.newProject(t); resetRun(); setSelected(''); }}
        onOpenProject={() => fileInput.current?.click()} onSaveProject={() => exportProjectJson(project)}
        onOpenCsvModal={() => { setDropFile(null); setImportOpen(true); }}
        onExportResults={() => doDownload('psi', 0)} onExportNk={() => doDownload('nk', 0)} onExportParametersJson={() => doDownload('summary', 0)}
        onAutoFit={() => void fit()} onStopFit={stop}
        onOpenModelLibrary={() => setLibraryOpen(true)} onOpenTestsModal={() => {}} onOpenStrategyModal={() => setSettingsOpen(true)}
      />
      <div className="uf-summary ui1-surface" role="status" data-testid="af-summary">
        <span data-testid="af-project-name">專案：<b>{project.name}</b></span>
        {info ? <span data-testid="af-datainfo">資料：{siteData?.fileName ?? project.experimentData?.filename}；角度 {info.angles.map(a => `${a}°`).join('、')}；波長 {fmt(info.minNm, 1)}–{fmt(info.maxNm, 1)} nm；{info.count} 筆{multi ? `；${sites.length} 點` : ''}</span> : <span className="text-slate-400">尚未匯入資料（工具列「匯入」，或把檔案拖進來）</span>}
        <span data-testid="af-model-chip">{picked ? '設定的模型（下次擬合用）' : '模型'}：<b>{modelSummary(project)}</b></span>
        <span data-testid="af-changed">{changed.length ? <>已改設定：{changed.join('；')} <button type="button" data-testid="af-reset" className="uf-linkbtn" onClick={() => setProject(resetSettings)} disabled={busy}>恢復預設</button></> : '擬合設定：預設'}</span>
        {transparentWarning(project) && <span className="text-amber-300" role="alert" data-testid="af-transparent-warning">透明波段下限低於資料最短波長：{transparentWarning(project)}</span>}
        {problem && info && <span className="text-amber-300" role="alert" data-testid="af-problem">{problem}</span>}
        {cover?.overlap && <button type="button" className="uf-linkbtn" data-testid="af-use-overlap" disabled={busy} onClick={useOverlap}>改用重疊的波長範圍</button>}
        {fixedLayers.map(({ l, i }) => <span key={l.id} className="uf-fixed-note" role="status" data-testid="af-fixed-note">
          {project.layers.length > 1 ? `第 ${i + 1} 層` : ''}{l.thicknessFit ? '折射率已固定，只會擬合膜厚' : '折射率與膜厚都已固定，沒有可擬合的參數'}
          <button type="button" data-testid="af-release-fit" disabled={busy} onClick={() => updateLayer(releaseOptical(l))} className="rounded border border-amber-700 bg-white text-amber-900">放開擬合</button></span>)}
        {stale && <span className="text-amber-300 font-semibold" data-testid="af-stale-bar">結果未更新，請重新擬合</span>}
        <span className="uf-privacy">資料只在本分頁記憶體；未儲存、不上傳。</span>
      </div>
      {notices.length > 0 && <div className="uf-notices ui1-surface" role="status" data-testid="af-notices">{notices.map((n, i) => <span key={i}>ℹ {n}</span>)}<button type="button" className="uf-linkbtn" onClick={() => setNotices([])}>知道了</button></div>}
      {compute.error && <div role="alert" className="uf-notices ui1-surface text-red-400">{compute.error}</div>}
      {failures.length > 0 && <div className="uf-resultrow uf-errorrow ui1-surface" role="alert" data-testid="af-error">
        {failures.slice(0, 3).map(({ r, i }) => <span key={i} className="uf-errtext">{runs.length > 1 ? `第 ${i + 1} 點（${r.label}）` : ''}擬合失敗：{r.error}</span>)}
        {failures.length > 3 && <span className="uf-errtext">另有 {failures.length - 3} 點也失敗，原因在下方「各點結果」。</span>}
      </div>}
      {(busy || resultChips) && <div className="uf-resultrow ui1-surface" role="status" data-testid="af-result-row">
        {busy ? <span className="text-cyan-300" data-testid="af-progress">擬合中：{progressText(runs)}　已用 {Math.floor((Date.now() - t0.current) / 1000)} 秒</span>
          : <>
            {resultChips!.map((t, i) => <span key={i} className="uf-chip" data-testid={i === 0 ? 'af-result-line' : undefined}>{t}</span>)}
            {shownModel && <span className="uf-chip" data-testid="af-result-model">這個結果的模型：{shownModel}</span>}
            {cur && oscMseHighNote(cur) && <span className="uf-chip uf-chip-warn" role="note" data-testid="af-result-mse-high">MSE 偏高，可換另一種振子模型比較</span>}
            <span className="uf-menu">
              <button type="button" data-testid="af-row-download" aria-expanded={menuOpen} onClick={() => setMenuOpen(v => !v)}>下載 ▾</button>
              {menuOpen && <div className="uf-menu-list" role="menu">{downloads.map(d => <button key={d.id} type="button" role="menuitem" data-testid={`af-row-${d.id}`} disabled={d.disabled} onClick={() => { d.onClick(); setMenuOpen(false); }}>{d.label}</button>)}</div>}
            </span>
            <button type="button" className="uf-linkbtn" data-testid="af-goto-result" onClick={goResult}>看詳細結果</button>
          </>}
      </div>}
      <div className="uf-scroll" ref={scrollRef}>
        {!info && <div className="uf-welcome ui1-surface" data-testid="af-welcome">
          <h2>開始自動擬合</h2>
          <ol><li>1　匯入 Ψ/Δ 檔</li><li>2　選這一層的模型（有吸收的膜選 Gaussian、Lorentz 或 Tauc-Lorentz；可見光到近紅外都透明的膜選 Cauchy）與膜厚範圍</li><li>3　按自動擬合：Cauchy → B-Spline → Gen-Osc → Final Fit 一次做完</li></ol>
          <div className="uf-welcome-actions">
            <button type="button" className="primary" data-testid="welcome-import" onClick={() => { setDropFile(null); setImportOpen(true); }}>匯入</button>
            <button type="button" data-testid="welcome-sample" onClick={() => { shared.newProject('sio2_multi'); resetRun(); setSelected(''); }}>用範例試試</button>
          </div>
          <p className="sl-muted">也可以把檔案直接拖進這個視窗。支援 CompleteEASE .SE、直式／橫式 CSV。</p>
        </div>}
        <div className="workspace uf-workspace flex overflow-hidden min-h-0" hidden={!info}>
          <SampleStackPanel autoPage onUpdateSubstrate={updateSubstrate} ambient={project.ambient} layers={project.layers} substrate={project.substrate}
            selectedLayerId={selected} onSelectLayer={setSelected} onAddLayer={addLayer} onDeleteLayer={deleteLayer} onDuplicateLayer={duplicateLayer}
            onMoveLayerUp={i => move(i, -1)} onMoveLayerDown={i => move(i, 1)} fitInfo={cardFit} fitStale={stale}
            surfaceRoughness={!!project.autoFit?.surfaceRoughness} roughnessDisabled={busy}
            onSurfaceRoughness={on => setProject(p => ({ ...p, autoFit: { ...p.autoFit, surfaceRoughness: on || undefined } }))} />
          <AutoParamPanel project={project} selectedTarget={selected} emax={emax} disabled={busy} onUpdateLayer={updateLayer} onUpdateSubstrate={updateSubstrate} onOpenParams={() => setParamOpen(true)} />
          <VisualizerPanel viewRevision={0} opticalProject={project} opticalBusy={busy || compute.busy} points={points} angles={project.experimentData?.angles || [70]}
            settings={project.visualizationSettings} onUpdateSettings={updateViz} activeFitAois={project.fittingConfig.activeFitAois}
            calcState={cur ? (stale ? 'stale' : 'fresh') : 'none'} angleColors autoNk={autoNk} onToggleFitAoi={toggleAoi} onSelectAllFitAois={all => setProject(p => ({ ...p, fittingConfig: { ...p.fittingConfig, activeFitAois: all ? [...(p.experimentData?.angles ?? [])] : (p.experimentData?.angles ?? []).slice(0, 1) } }))} perAoiMetrics={{}} />
        </div>
        <div ref={resultRef} className="uf-results" data-testid="af-results">
          {(multi || runs.some(r => r.status === 'error')) && runs.length > 0 && <section className="sl-card" aria-label="各點">
            <h2>各點結果</h2>
            <div className="sl-scroll" style={{ maxHeight: 220 }}>
              <table className="sl-table sl-sites-table" data-testid="af-sites"><thead><tr><th>#</th><th>點</th><th>膜厚 (nm)</th><th>MSE</th><th>k 峰</th><th>狀態</th></tr></thead>
                <tbody>{runs.map((r, i) => <tr key={i} className={i === shownRun ? 'sl-row-active' : ''} onClick={() => r.result && setShownRun(i)} style={{ cursor: r.result ? 'pointer' : undefined }}>
                  <td>{i + 1}</td><td>{r.label}</td>
                  <td>{r.result ? (r.result.thicknessUndetermined ? '無法唯一決定，僅供參考' : r.result.stack ? `${r.result.stack.solutions[0].layers.map(l => fmt(l.thicknessNm)).join(' / ')}${r.result.stack.nonUnique ? '（候選）' : ''}` : fmt(r.result.thicknessNm)) : ''}</td>
                  <td>{r.result ? fmt(r.result.mse, 3) : ''}</td>
                  <td>{r.result && peaksByHeight(r.result.peaks).map((p, j) => `${j === 0 ? '主要吸收峰 ' : ''}${fmt(p.wavelengthNm, 1)}/${fmt(p.k, 3)}`).join('　')}</td>
                  <td className={r.status === 'error' || r.result?.warnings.length ? 'sl-st-warn' : ''}>{r.status === 'done' ? (r.result!.warnings.length ? `⚠ ${r.result!.warnings.length} 個警示` : '完成') : r.status === 'running' ? `擬合中：${r.stage ?? ''}` : r.status === 'waiting' ? '等待' : r.status === 'stopped' ? '已停止' : r.error}</td>
                </tr>)}</tbody></table>
            </div>
          </section>}
          {history.length >= 2 && !multi && <ModelHistoryTable entries={history} activeId={picked?.id ?? history[history.length - 1].id} onPick={id => setHistPick(id)} />}
          {multi && hasResult && <div className="sl-muted" style={{ fontSize: 12 }} data-testid="af-history-multi">多點檔不提供「模型比較」表（只比較單點資料）；換模型再擬合會取代目前的結果。</div>}
          {cur ? <Result key={`${shownRun}-${cur.seconds}`} r={cur} onLongwave={setLwOn} compare={compare} label={runs[shownRun].label} stale={stale} sol={solShown} onSol={setSolIdx} onDownload={doDownload} scanView={scanView}
            onEditParams={() => setParamOpen(true)} toManual={onSendToManual ? (() => { const c = layersFromAuto(cur, solShown); return { disabled: !c.layers, reason: c.reason ?? '', go: () => onSendToManual(cur, solShown) }; })() : undefined} />
            : runs.some(r => r.status === 'error') ? null : <div className="sl-muted uf-empty" data-testid="af-noresult">結果會顯示在這裡（膜厚、MSE、主要吸收峰、各層結果、候選解、警示、振子表、Ψ/Δ 與 n/k 圖，和四個下載）。</div>}
        </div>
      </div>
      <AutoParamModal open={paramOpen} layers={project.layers} layerId={project.layers.some(l => l.id === selected) ? selected : null} disabled={busy} onClose={() => setParamOpen(false)}
        onApply={(l, refit) => { updateLayer(l); setSelected(l.id); setParamOpen(false); if (refit) setPendingRefit(true); }} />
      <AutoSettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} project={project} onChange={setProject} busy={busy} />
      <ImportModal open={importOpen} initialFile={dropFile} onClose={() => { setImportOpen(false); setDropFile(null); }} onImported={d => { shared.importData(d); resetRun(); }} />
      <ModelLibraryModal isOpen={libraryOpen} onClose={() => setLibraryOpen(false)} />
    </div>
  );
}

function progressText(runs: SiteRun[]): string {
  const i = runs.findIndex(r => r.status === 'running');
  if (i < 0) return '準備中…';
  return `${runs.length > 1 ? `第 ${i + 1}／${runs.length} 點：` : ''}${runs[i].stage ?? '開始'}…`;
}
