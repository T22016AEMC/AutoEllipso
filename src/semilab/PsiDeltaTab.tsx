import { useEffect, useMemo, useRef, useState } from 'react';
import './semilab.css';
import { NumInput } from './NumInput';
import { DropZone, readTexts } from './DropZone';
import { SemilabChart, ChartSeries } from './SemilabChart';
import { computeMetrics, FitMetrics, listParams, selectFitPoints } from './fit';
import { phaseNk, simulate, SUBSTRATE_DEFAULT_LABEL, wavelengthGrid } from './forward';
import { classifyFile, describeColumns, FILE_KIND_LABEL, parsePsiDeltaFile, PsiColumns, PsiNeedsMapping, PsiSite, wrongFileMessage, XUnit } from './fileImport';
import { filmBlocks, FILM_TYPE_LABEL, FILM_TYPE_NOTE, normalizeEma, normalizeFilm, SELLMEIER_MAX_TERMS } from './film';
import { newOscillatorId, parseNkFile } from './seaImport';
import { importSeaFile } from './importSites';
import { ExportPanel } from './ExportPanel';
import { LoadedImage, loadImageFile, ScreenshotPanel } from './ScreenshotPanel';
import { BatchProgress, SitesPanel } from './SitesPanel';
import { applyModelToAll, autoFitSiteCurve, curvePoints, fitSiteCurve, SiteFitResult } from './siteFit';
import { scanStep } from './scan';
import {
  activeSite, clearSavedState, composeModel, defaultState, fitIsCurrent, loadState, newSite, saveState, SemilabState, siteModel, splitModel, StartModel,
} from './state';
import { EmaMaterial, FilmParams, NkTable, OSCILLATOR_DEFAULTS, OSCILLATOR_PARAMS, oscillatorLabel, OscillatorType, PhaseType, SemilabModel } from './types';

type Note = { kind: 'info' | 'warn' | 'error'; text: string };
type Pick = 'seaNk' | 'nkAmbient' | 'nkPhase' | 'nkSubstrate' | 'emaM1' | 'emaM2';
interface Progress { stage: string; iter: number; mse: number; site: number; done: number; total: number }

const START_LABEL: Record<StartModel, string> = {
  transparent: '透明膜（Cauchy）',
  absorbing: '有吸收（Tauc-Lorentz＋Lorentz）',
  efit: '從 E-FIT 帶入',
  custom: '其他模型（在「調整模型」裡選）',
};
const PHASE_ORDER: PhaseType[] = ['cauchy', 'cauchyPeak', 'sellmeier', 'dispersion', 'ema', 'nkfile'];

/** Clone for editing: curves and SEA rows are immutable (always replaced, never edited), so they are shared instead of copied. */
function cloneState(prev: SemilabState): SemilabState {
  const { sites, ...rest } = prev;
  return { ...structuredClone(rest), sites: sites.map(s => ({ ...structuredClone({ ...s, curve: null, sea: null }), curve: s.curve, sea: s.sea })) };
}

/** Tallest interior local maximum of k in [lo, hi] (0.1 nm steps); null when k has no peak there. */
function kPeakOfModel(model: SemilabModel, lo: number, hi: number): { wl: number; k: number } | null {
  try {
    let best: { wl: number; k: number } | null = null, a = phaseNk(model, lo).k, b = phaseNk(model, lo + 0.1).k;
    for (let w = lo + 0.2; w <= hi; w += 0.1) { const c = phaseNk(model, w).k; if (b > a && b >= c && b > 1e-6 && (!best || b > best.k)) best = { wl: w - 0.1, k: b }; a = b; b = c; }
    return best;
  } catch { return null; }
}

const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
const fmt = (v: number | null | undefined, digits = 6) => v === null || v === undefined || !Number.isFinite(v) ? '—' : String(Number(v.toPrecision(digits)));

const HIDDEN_CAUCHY = ['D', 'E', 'F'];

export default function PsiDeltaTab({ onSites }: { onSites?: (sites: SemilabState['sites'], shared: SemilabState['shared']) => void }) {
  const [state, setState] = useState<SemilabState>(loadState);
  const stateRef = useRef(state);
  stateRef.current = state;
  const [notes, setNotes] = useState<Note[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);
  const imageRef = useRef<HTMLInputElement>(null);
  const pickRef = useRef<Pick>('seaNk');
  const stopRef = useRef(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [image, setImage] = useState<LoadedImage | null>(null);
  const [batch, setBatch] = useState<BatchProgress>({ running: false, done: 0, total: 0, current: null, message: '' });
  const [saveFailed, setSaveFailed] = useState(false);
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [mapping, setMapping] = useState<{ rest: { name: string; text: string }[]; done: PsiSite[]; need: PsiNeedsMapping; cols: PsiColumns } | null>(null);
  const [lastImport, setLastImport] = useState<string>('');

  useEffect(() => { onSites?.(state.sites, state.shared); }, [state.sites, state.shared]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = window.setTimeout(() => setSaveFailed(!saveState(state)), 300); return () => window.clearTimeout(t); }, [state]);

  const update = (fn: (draft: SemilabState) => void) => setState(prev => { const next = cloneState(prev); fn(next); return next; });
  /** Edit the active site's model (parameters) and the shared structure through one SemilabModel view. */
  const edit = (fn: (m: SemilabModel) => void) => update(d => {
    const site = activeSite(d), m = composeModel(d.shared, site.params);
    fn(m);
    const sp = splitModel(m);
    d.shared = sp.shared; site.params = sp.params;
  });
  const editFilm = (fn: (f: FilmParams) => void) => edit(m => { m.phase.film = normalizeFilm(m.phase.film); fn(m.phase.film); });
  const note = (kind: Note['kind'], text: string) => setNotes(prev => [...prev.slice(-11), { kind, text }]);
  const site = activeSite(state);
  const model = useMemo(() => siteModel(state), [state.shared, site.params]); // eslint-disable-line react-hooks/exhaustive-deps
  const busy = running || batch.running;

  // ───────────── ① Ψ/Δ import ─────────────
  const applyCurves = (sites: PsiSite[]) => {
    update(d => {
      const base = d.sites[0].params;
      if (d.seaFile) {
        // E-FIT sites keep their own parameters; the curves are matched in order
        const total = Math.max(sites.length, d.sites.length);
        for (let i = 0; i < total; i++) {
          if (i >= d.sites.length) d.sites.push(newSite(Math.max(0, ...d.sites.map(x => x.no)) + 1, structuredClone(base)));
          d.sites[i].curve = i < sites.length ? { ...sites[i].data, source: 'csv' } : null; d.sites[i].fit = null;
        }
      } else {
        d.sites = sites.map((x, i) => { const s = newSite(i + 1, structuredClone(d.sites[i]?.params ?? base)); s.curve = { ...x.data, source: 'csv' }; return s; });
      }
      d.active = 0;
      const opts = [...new Set(sites.flatMap(x => x.data.aoiOptions))];
      if (opts.length) d.shared.aoiDeg = opts.includes(d.shared.aoiDeg) ? d.shared.aoiDeg : opts[0];
    });
    const pts = sites.map(x => x.data.points.length);
    const multiAoi = sites.find(x => x.data.aoiOptions.length > 1);
    setLastImport(`${sites.length} 點（site）${sites.length > 1 ? `，每點 ${Math.min(...pts)}～${Math.max(...pts)} 個波長` : `，${pts[0]} 個波長`}；${sites.map(x => x.label).slice(0, 3).join('、')}${sites.length > 3 ? ' …' : ''}`);
    if (stateRef.current.seaFile) note('info', `Ψ/Δ 依序對應到 site 1～${sites.length}（E-FIT 的點）。`);
    if (multiAoi) note('warn', `「${multiAoi.label}」含多個 AOI（${multiAoi.data.aoiOptions.join('、')}°）；只擬合 AOI 欄等於目前 AOI 的資料。`);
  };

  const importPsi = (texts: { name: string; text: string }[], done: PsiSite[] = [], cols?: PsiColumns) => {
    const sites = [...done], errs: string[] = [];
    for (let i = 0; i < texts.length; i++) {
      const t = texts[i];
      try {
        const r = parsePsiDeltaFile(t.text, t.name, cols);
        if (r.status === 'needsMapping') {
          const p = r.partial;
          setMapping({ rest: texts.slice(i), done: sites, need: r, cols: { x: p.x ?? 0, unit: p.unit ?? 'nm', psi: p.psi ?? 1, delta: p.delta ?? 2, aoi: p.aoi ?? null, site: p.site ?? null } });
          setErrors(errs);
          return;
        }
        sites.push(...r.sites);
        r.notes.forEach(n => note('warn', `${t.name}：${n}`));
        if (cols) note('info', `${t.name}：依你指定的欄位讀入（${describeColumns(r.columns, r.header)}）。`);
      } catch (e) { errs.push(`「${t.name}」：${e instanceof Error ? e.message : String(e)}`); }
    }
    setMapping(null); setErrors(errs);
    if (sites.length) applyCurves(sites);
  };
  const onPsiFiles = async (files: File[]) => {
    const texts = (await readTexts(files)).sort((a, b) => natural(a.name, b.name));
    importPsi(texts);
  };

  // ───────────── E-FIT, n/k files, screenshot ─────────────
  const onEfit = async (files: File[]) => {
    const [t] = await readTexts(files.slice(0, 1));
    if (!t) return;
    const c = classifyFile(t.name, t.text);
    const wrong = c.kind === 'prefit' ? null : wrongFileMessage(c, 'efit');
    if (wrong) { setErrors([`「${t.name}」：${wrong}`]); return; }
    if (!c.sea) { setErrors([`「${t.name}」（${FILE_KIND_LABEL[c.kind]}）讀取失敗：${c.seaError}`]); return; }
    const draft = cloneState(stateRef.current);
    const msgs = importSeaFile(draft, t.name, c.sea);
    setState(draft); setErrors([]);
    note('info', `已帶入「${t.name}」（${c.sea.format}，${c.sea.sites.length} 點）的參數；每點從自己的值開始擬合。${c.sea.format === 'E-FIT' ? '2Sigma > 0 的參數設為擬合，其餘固定。' : ''}`);
    msgs.forEach(m => note(m.kind, m.text));
    c.sea.warnings.forEach(w => note('warn', w));
  };

  const openPicker = (kind: Pick) => { pickRef.current = kind; if (fileRef.current) { fileRef.current.value = ''; fileRef.current.click(); } };
  const onNkFile = async (file: File | undefined) => {
    if (!file) return;
    const kind = pickRef.current;
    try {
      const text = await file.text();
      const wrong = wrongFileMessage(classifyFile(file.name, text), 'nk');
      if (wrong) throw new Error(wrong);
      const table: NkTable = parseNkFile(text, file.name);
      if (kind === 'seaNk') update(d => { d.seaNk = table; });
      else if (kind === 'emaM1' || kind === 'emaM2') edit(m => { const e = normalizeEma(m.phase.ema); e[kind === 'emaM1' ? 'm1' : 'm2'] = { kind: 'nk', nk: table }; m.phase.ema = e; });
      else edit(m => {
        if (kind === 'nkAmbient') m.ambient.nk = table;
        else if (kind === 'nkSubstrate') m.substrate.nk = table;
        else { m.phase.nk = table; m.phase.type = 'nkfile'; }
      });
      note('info', `已匯入 n/k 檔「${file.name}」（${table.wavelengthNm.length} 點，${table.wavelengthNm[0].toFixed(2)}–${table.wavelengthNm.at(-1)!.toFixed(2)} nm）。`);
      setErrors([]);
    } catch (e) { setErrors([`「${file.name}」：${e instanceof Error ? e.message : String(e)}`]); }
  };
  const onImage = async (file: File | undefined) => {
    if (!file) return;
    const looks = classifyFile(file.name, /\.(png|jpe?g|bmp|gif|webp|tiff?)$/i.test(file.name) ? '' : await file.text());
    const wrong = wrongFileMessage(looks, 'image');
    if (wrong) { setErrors([`「${file.name}」：${wrong}`]); return; }
    try {
      const img = await loadImageFile(file);
      setImage(img);
      note('info', `已載入截圖「${file.name}」（${img.raster.width}×${img.raster.height}）。請選擇它屬於哪個 site，核對校正後按「讀出曲線」。`);
    } catch (e) { setErrors([`無法讀取圖檔「${file.name}」：${e instanceof Error ? e.message : String(e)}`]); }
  };

  // ───────────── ② start model ─────────────
  const chooseStart = (s: StartModel) => update(d => {
    d.start = s;
    if (s === 'transparent') d.shared.phase.type = 'cauchy';
    if (s === 'absorbing') d.shared.phase.type = 'dispersion';
  });
  const chooseType = (t: PhaseType) => update(d => {
    d.shared.phase.type = t;
    if (!(d.start === 'transparent' && t === 'cauchy') && !(d.start === 'efit' && t === 'dispersion')) d.start = 'custom';
  });

  // ───────────── derived curves ─────────────
  const pts = useMemo(() => curvePoints(site.curve, model.aoiDeg), [site.curve, model.aoiDeg]);
  const simGrid = useMemo(() => wavelengthGrid(state.sim.minNm, state.sim.maxNm, state.sim.stepNm), [state.sim]);
  const curve = useMemo(() => {
    const wl = pts.length ? pts.map(p => p.wavelengthNm) : simGrid;
    try { return { wl, ...simulate(model, wl), error: '' }; }
    catch (e) { return { wl, psi: [] as number[], delta: [] as number[], error: e instanceof Error ? e.message : String(e) }; }
  }, [model, pts, simGrid]);
  const nkCurve = useMemo(() => {
    const wl = simGrid.length > 600 ? simGrid.filter((_, i) => i % Math.ceil(simGrid.length / 600) === 0) : simGrid;
    try {
      const n: number[] = [], k: number[] = [];
      for (const w of wl) { const v = phaseNk(model, w); n.push(v.n); k.push(v.k); }
      return { wl, n, k, error: '' };
    } catch (e) { return { wl, n: [] as number[], k: [] as number[], error: e instanceof Error ? e.message : String(e) }; }
  }, [model, simGrid]);
  const seaNkCompare = useMemo(() => {
    if (!state.seaNk) return null;
    // every film type (phaseNk), not only the dispersion-law list
    let dn = 0, dk = 0;
    try {
      for (let i = 0; i < state.seaNk.wavelengthNm.length; i++) {
        const v = phaseNk(model, state.seaNk.wavelengthNm[i]);
        dn = Math.max(dn, Math.abs(v.n - state.seaNk.n[i])); dk = Math.max(dk, Math.abs(v.k - state.seaNk.k[i]));
      }
    } catch { return null; }
    return { dn, dk };
  }, [state.seaNk, model]);
  const xDomain: [number, number] = useMemo(() => {
    const lo = pts.length ? pts[0].wavelengthNm : state.sim.minNm, hi = pts.length ? pts[pts.length - 1].wavelengthNm : state.sim.maxNm;
    return hi > lo ? [lo, hi] : [200, 950];
  }, [pts, state.sim]);
  const peak = useMemo(() => kPeakOfModel(model, Math.max(state.fitRange.minNm, xDomain[0]), Math.min(state.fitRange.maxNm, xDomain[1])), [model, state.fitRange, xDomain]);

  const psiSeries: ChartSeries[] = [], deltaSeries: ChartSeries[] = [];
  if (pts.length) {
    const wrap = (d: number) => ((d + 90) % 360 + 360) % 360 - 90;
    const vis = pts.filter(p => !p.overlap), ov = pts.filter(p => p.overlap);
    for (const [name, set, color] of [[ov.length ? '量測（可見）' : '量測', vis, '#c2410c'], ['重疊處（讀到的是 SEA 擬合線）', ov, '#94a3b8']] as const) {
      if (!set.length) continue;
      psiSeries.push({ name: `${name} Ψ`, color, x: set.map(p => p.wavelengthNm), y: set.map(p => p.psi), kind: 'points' });
      deltaSeries.push({ name: `${name} Δ`, color, x: set.map(p => p.wavelengthNm), y: set.map(p => wrap(p.delta)), kind: 'points' });
    }
  }
  if (curve.psi.length) {
    psiSeries.push({ name: site.fit ? '擬合 Ψ' : '模擬 Ψ', color: '#0B6FBF', x: curve.wl, y: curve.psi, kind: 'line' });
    deltaSeries.push({ name: site.fit ? '擬合 Δ' : '模擬 Δ', color: '#0B6FBF', x: curve.wl, y: curve.delta, kind: 'line' });
  }
  const nkSeries: ChartSeries[] = [];
  if (nkCurve.n.length) {
    nkSeries.push({ name: 'n（左軸）', color: '#15803d', x: nkCurve.wl, y: nkCurve.n, kind: 'line' });
    nkSeries.push({ name: 'k（右軸）', color: '#6d28d9', x: nkCurve.wl, y: nkCurve.k, kind: 'line', axis: 'right' });
  }
  if (peak) nkSeries.push({ name: `k 峰 ${peak.wl.toFixed(1)} nm`, color: '#dc2626', x: [peak.wl], y: [peak.k], kind: 'points', axis: 'right' });
  if (state.seaNk) {
    nkSeries.push({ name: 'SEA n（對照）', color: '#86efac', x: state.seaNk.wavelengthNm, y: state.seaNk.n, kind: 'line', dash: '5 4' });
    nkSeries.push({ name: 'SEA k（對照）', color: '#c4b5fd', x: state.seaNk.wavelengthNm, y: state.seaNk.k, kind: 'line', axis: 'right', dash: '5 4' });
  }

  // ───────────── fitting ─────────────
  const fitPts = useMemo(() => selectFitPoints(pts, state.fitRange), [pts, state.fitRange]);
  const nFitParams = useMemo(() => listParams(model).filter(p => p.fitted).length, [model]);
  const liveMetrics: FitMetrics | null = useMemo(() => {
    if (!fitPts.length) return null;
    try { return computeMetrics(model, fitPts, nFitParams); } catch { return null; }
  }, [model, fitPts, nFitParams]);
  const stale = !!site.fit && !fitIsCurrent(site);
  const step = scanStep(model.phase.thicknessNm);
  const withCurve = state.sites.filter(s => s.curve && s.curve.points.length > 0);
  const fitBlocked = withCurve.length === 0 ? '需要匯入 Ψ/Δ' : state.start === 'efit' && !state.seaFile ? '需要匯入 E-FIT' : '';

  const storeResult = (siteNo: number, r: SiteFitResult) => update(d => { const s = d.sites.find(x => x.no === siteNo); if (s) { s.params = r.params; s.fit = r.record; } });
  const reportResult = (siteNo: number, r: SiteFitResult) => {
    note(r.record.ok ? 'info' : 'warn', `site ${siteNo} 擬合結束（${r.record.seconds.toFixed(1)} 秒）：${r.record.message}`);
  };

  const runFit = async () => {
    if (busy || fitBlocked) return;
    const st = stateRef.current;
    const list = st.sites.filter(s => s.curve && s.curve.points.length > 0);
    stopRef.current = false; setRunning(true); setErrors([]);
    const total = list.length;
    let current: Progress = { stage: '準備中…', iter: 0, mse: NaN, site: list[0].no, done: 0, total };
    const set = (p: Partial<Progress>) => { current = { ...current, ...p }; setProgress(current); };
    set({});
    const hooks = {
      onIteration: (iter: number, mse: number) => { if (iter % 3 === 0) set({ iter, mse }); },
      onStage: (stage: string) => set({ stage, iter: 0, mse: NaN }),
      shouldStop: () => stopRef.current,
    };
    try {
      if (st.start === 'efit') {
        // every site starts from its own E-FIT values
        for (let i = 0; i < list.length && !stopRef.current; i++) {
          set({ site: list[i].no, done: i, stage: '擬合…' });
          const r = await fitSiteCurve(st.shared, list[i].params, list[i].curve!, st.fitRange, st.scan, hooks);
          storeResult(list[i].no, r); reportResult(list[i].no, r);
        }
      } else {
        const first = list[0];
        set({ site: first.no, done: 0, stage: '第一點…' });
        let shared = st.shared, r: SiteFitResult;
        if (st.start === 'transparent' || st.start === 'absorbing') {
          const a = await autoFitSiteCurve(st.shared, first.params, first.curve!, st.fitRange, st.start, st.approxThicknessNm, hooks);
          shared = { ...st.shared, phase: { ...st.shared.phase, type: a.shared.phase.type } }; r = a;
          update(d => { d.shared.phase.type = a.shared.phase.type; });
        } else r = await fitSiteCurve(st.shared, first.params, first.curve!, st.fitRange, st.scan, hooks);
        storeResult(first.no, r); reportResult(first.no, r);
        const rest = list.slice(1);
        if (rest.length && !stopRef.current) {
          if (!r.record.ok) note('warn', `第一點（site ${first.no}）沒有成功，未套用到其他點。`);
          else {
            const src = { ...first, params: r.params };
            const entries = await applyModelToAll(shared, src, rest, st.fitRange, st.scan, {
              ...hooks,
              onSiteStart: (no, done) => set({ site: no, done: done + 1, stage: '套用到其他點…' }),
              onSiteDone: entry => { if (entry.result) storeResult(entry.siteNo, entry.result); },
            });
            const count = (k: string) => entries.filter(e => e.status === k).length;
            note(count('failed') || count('stopped') ? 'warn' : 'info', `套用到其他點：${count('done')} 點完成，${count('failed')} 點失敗，${count('stopped')} 點因停止未擬合。`);
            entries.filter(e => e.status === 'failed').forEach(e => note('warn', `site ${e.siteNo} 擬合失敗：${e.message}`));
          }
        }
      }
      if (stopRef.current) note('warn', '已停止；未擬合的點保持原樣。');
    } catch (e) {
      setErrors([`擬合失敗：${e instanceof Error ? e.message : String(e)}`]);
    } finally { setRunning(false); setProgress(null); }
  };

  const runBatch = async () => {
    if (busy) return;
    const src = structuredClone({ ...site, curve: null, sea: null }) as typeof site;
    stopRef.current = false;
    setBatch({ running: true, done: 0, total: withCurve.length, current: null, message: '準備中…' });
    try {
      const entries = await applyModelToAll(state.shared, src, state.sites, state.fitRange, state.scan, {
        onSiteStart: (no, done, total) => setBatch({ running: true, done, total, current: no, message: '掃描膜厚…' }),
        onStage: message => setBatch(b => ({ ...b, message })),
        onIteration: (iter, mse) => setBatch(b => (iter % 5 === 0 ? { ...b, message: `迭代 ${iter}${Number.isFinite(mse) ? ` · MSE ${mse.toPrecision(4)}` : ''}` } : b)),
        shouldStop: () => stopRef.current,
        onSiteDone: entry => { if (entry.result) storeResult(entry.siteNo, entry.result); },
      });
      const count = (k: string) => entries.filter(e => e.status === k).length;
      const text = `套用完成：${count('done')} 個已擬合，${count('failed')} 個失敗，${count('stopped')} 個因停止未擬合，${count('no-curve')} 個無曲線（未擬合）。`;
      setBatch({ running: false, done: 0, total: 0, current: null, message: '', finished: text });
      note(count('failed') || count('stopped') ? 'warn' : 'info', text);
    } catch (e) {
      setBatch({ running: false, done: 0, total: 0, current: null, message: '' });
      setErrors([`批次擬合失敗：${e instanceof Error ? e.message : String(e)}`]);
    }
  };

  // ───────────── editing helpers ─────────────
  const setOsc = (id: string, fn: (o: SemilabModel['phase']['dispersion']['oscillators'][number]) => void) =>
    edit(m => { const o = m.phase.dispersion.oscillators.find(x => x.id === id); if (o) fn(o); });
  const film = normalizeFilm(model.phase.film);
  const ema = normalizeEma(model.phase.ema);
  const emaName = (e: EmaMaterial) => (e.kind === 'air' ? '空氣（n = 1）' : e.nk ? e.nk.name : '尚未匯入 n/k 檔');
  const aoiInFile = withCurve.some(s => s.curve!.aoiOptions.length > 0);

  const shown = site.fit && !stale ? site.fit : null;
  const m = shown ? shown.metrics : liveMetrics;
  const refs = listParams(model);
  const thickness = refs.find(r => r.id === 'thickness')!;
  const sigmaOf = (id: string) => shown?.params.find(p => p.id === id)?.sigma2 ?? null;
  const absorbingResult = (shown?.auto === 'absorbing') || (state.start === 'absorbing' && !!shown);
  const shownWarnings = shown?.warnings ?? [];

  return (
    <div data-testid="sl-psidelta-tab">
      <input ref={fileRef} type="file" accept=".csv,.txt,.nk,.dat" data-testid="sl-file-input" style={{ display: 'none' }} onChange={e => void onNkFile(e.target.files?.[0])} />
      <input ref={imageRef} type="file" accept="image/png,image/jpeg,image/*" data-testid="sl-image-input" style={{ display: 'none' }} onChange={e => { void onImage(e.target.files?.[0]); e.target.value = ''; }} />

      <div className="sl-steps2">
        {/* ① */}
        <section className="sl-card" aria-label="匯入 Ψ/Δ">
          <div className="sl-step" style={{ paddingTop: 0 }}>
            <span className="sl-step-no">1</span>
            <div>
              <div className="sl-step-title">匯入 Ψ/Δ</div>
              <DropZone testId="sl-drop-psi" multiple accept=".csv,.txt,.dat" disabled={busy} onFiles={f => void onPsiFiles(f)}
                title="拖放 Ψ/Δ 檔到這裡，或點選（可多檔）" hint="CSV：波長（nm、µm）或能量（eV）、Ψ、Δ；可有 AOI、site 欄。每檔一點；有 site 欄時依該欄分點" />
              <div className="sl-fields" style={{ marginTop: 6 }} data-testid="sl-psi-status">
                {withCurve.length ? <span>已匯入：{lastImport || `${withCurve.length} 點（site）`}</span> : <span className="sl-muted">尚未匯入 Ψ/Δ</span>}
              </div>
              <div className="sl-fields" style={{ marginTop: 4 }}>
                <label>AOI <NumInput label="AOI (°)" value={model.aoiDeg} onCommit={v => edit(mm => { mm.aoiDeg = v; })} width={56} />°</label>
                <span className="sl-muted" data-testid="sl-aoi-note">{withCurve.length && aoiInFile ? `檔內 AOI：${[...new Set(withCurve.flatMap(s => s.curve!.aoiOptions))].join('、')}°` : '檔內沒有 AOI 欄時用 75°，可在這裡改'}</span>
              </div>
            </div>
          </div>
          {mapping && (
            <div className="sl-warnbox" style={{ fontWeight: 400, color: 'inherit' }} data-testid="sl-psi-mapping">
              <div style={{ fontWeight: 700, color: 'var(--warn)' }}>「{mapping.rest[0].name}」：{mapping.need.reason}</div>
              <div className="sl-scroll" style={{ maxHeight: 170, marginTop: 6, background: '#fff' }}>
                <table className="sl-table sl-map-table">
                  <thead><tr>{Array.from({ length: mapping.need.columnCount }, (_, i) => <th key={i}>第 {i + 1} 欄</th>)}</tr></thead>
                  <tbody>{mapping.need.preview.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
                </table>
              </div>
              <div className="sl-fields" style={{ marginTop: 6 }}>
                {(['x', 'psi', 'delta', 'aoi', 'site'] as const).map(k => (
                  <label key={k}>{{ x: '波長／能量', psi: 'Ψ', delta: 'Δ', aoi: 'AOI', site: 'site' }[k]}
                    <select aria-label={`${k} 欄`} value={mapping.cols[k] === null ? '' : String(mapping.cols[k])}
                      onChange={e => setMapping({ ...mapping, cols: { ...mapping.cols, [k]: e.target.value === '' ? null : Number(e.target.value) } })}>
                      {(k === 'aoi' || k === 'site') && <option value="">無</option>}
                      {Array.from({ length: mapping.need.columnCount }, (_, i) => <option key={i} value={i}>第 {i + 1} 欄</option>)}
                    </select></label>
                ))}
                <label>單位 <select aria-label="波長單位" value={mapping.cols.unit} onChange={e => setMapping({ ...mapping, cols: { ...mapping.cols, unit: e.target.value as XUnit } })}>
                  <option value="nm">波長 nm</option><option value="um">波長 µm</option><option value="eV">能量 eV</option></select></label>
                <button className="primary" id="sl-psi-mapping-ok" onClick={() => importPsi(mapping.rest, mapping.done, mapping.cols)}>用這些欄位讀入</button>
                <button onClick={() => { setMapping(null); if (mapping.done.length) applyCurves(mapping.done); }}>取消</button>
              </div>
              {mapping.rest.length > 1 && <div className="sl-muted" style={{ marginTop: 4 }}>同一批其餘 {mapping.rest.length - 1} 個檔也會用相同欄位讀入。</div>}
            </div>
          )}
        </section>

        {/* ② */}
        <section className="sl-card" aria-label="起始模型與擬合">
          <div className="sl-step" style={{ paddingTop: 0 }}>
            <span className="sl-step-no">2</span>
            <div>
              <div className="sl-step-title">起始模型</div>
              <div className="sl-fields" role="radiogroup" aria-label="起始模型">
                {(Object.keys(START_LABEL) as StartModel[]).map(s => (
                  <label key={s}><input type="radio" name="sl-start" value={s} checked={state.start === s} disabled={busy}
                    onChange={() => { chooseStart(s); if (s === 'custom') setAdjustOpen(true); }} /> {START_LABEL[s]}</label>
                ))}
              </div>
              {state.start === 'efit' && (
                <div style={{ marginTop: 6 }}>
                  <DropZone testId="sl-drop-efit" compact accept=".csv,.txt" disabled={busy} onFiles={f => void onEfit(f)} title="匯入 E-FIT：拖放或點選" hint="SEA 的 -E-FIT.csv（也可用機台的「前」CSV）" />
                  {state.seaFile && <div className="sl-muted" style={{ marginTop: 4 }}>已帶入：{state.seaFile.name}（{state.seaFile.format}，{state.sites.filter(s => s.sea).length} 點）</div>}
                </div>
              )}
              <div className="sl-fields" style={{ marginTop: 8 }}>
                {(state.start === 'transparent' || state.start === 'absorbing') && (
                  <label>大概膜厚（選填）<input type="text" inputMode="decimal" aria-label="大概膜厚 (nm)" style={{ width: 80 }} placeholder="不知道就空白"
                    defaultValue={state.approxThicknessNm ?? ''} key={String(state.approxThicknessNm)}
                    onBlur={e => { const v = Number(e.target.value); update(d => { d.approxThicknessNm = e.target.value.trim() !== '' && Number.isFinite(v) && v > 0 ? v : null; }); }} /> nm</label>
                )}
              </div>
              <div className="sl-buttons" style={{ marginTop: 8 }}>
                {!running
                  ? <button id="sl-fit" className="primary" disabled={!!fitBlocked || batch.running} onClick={() => void runFit()}>擬合{withCurve.length > 1 ? `（${withCurve.length} 點）` : ''}</button>
                  : <button id="sl-stop" className="danger" onClick={() => { stopRef.current = true; }}>停止</button>}
                <span className={fitBlocked ? 'sl-st-warn' : 'sl-muted'} role="status" aria-label="擬合進度" data-testid="sl-fit-status">
                  {running && progress
                    ? `site ${progress.site}（${progress.done + 1}/${progress.total}）· ${progress.stage}${progress.iter ? ` · 迭代 ${progress.iter}` : ''}`
                    : fitBlocked || (withCurve.length > 1 ? `先擬合第一點，再自動套用到其他 ${withCurve.length - 1} 點${state.start === 'efit' ? '（E-FIT：每點從自己的值開始）' : ''}` : '')}
                </span>
              </div>
              {running && progress && progress.total > 1 && <progress style={{ width: '100%', marginTop: 6 }} max={progress.total} value={progress.done} />}
            </div>
          </div>
          <details open={adjustOpen} onToggle={e => setAdjustOpen((e.target as HTMLDetailsElement).open)} data-testid="sl-adjust" style={{ marginTop: 8 }}>
            <summary>調整模型</summary>
            <div style={{ marginTop: 8 }}>
              <div data-testid="sl-structure-line"><strong>空氣 / 膜 / Si</strong>
                <span className="sl-muted">　空氣（{model.ambient.nk ? model.ambient.nk.name : 'n = 1'}）與 Si（<span data-testid="sl-substrate-label">{model.substrate.nk ? model.substrate.nk.name : SUBSTRATE_DEFAULT_LABEL}</span>）用程式內建值；要用自己的 n/k 檔再匯入。</span></div>
              <div className="sl-buttons" style={{ marginTop: 4 }}>
                <button onClick={() => openPicker('nkAmbient')}>匯入空氣的 n/k 檔</button>{model.ambient.nk && <button onClick={() => edit(mm => { mm.ambient.nk = null; })}>空氣還原內建</button>}
                <button onClick={() => openPicker('nkSubstrate')}>匯入基板的 n/k 檔</button>{model.substrate.nk && <button onClick={() => edit(mm => { mm.substrate.nk = null; })}>還原 Si-final</button>}
              </div>
              {!model.substrate.nk && <div className="sl-muted" style={{ fontSize: 11, marginTop: 2 }}>內建 Si-final 不是 SEA 的 si 檔，兩者可能略有差異。</div>}

              <div className="sl-fields" style={{ marginTop: 10 }}>
                <label>膜類型 <select aria-label="膜類型" value={model.phase.type} onChange={e => chooseType(e.target.value as PhaseType)} disabled={busy}>
                  {PHASE_ORDER.map(t => <option key={t} value={t}>{FILM_TYPE_LABEL[t]}</option>)}
                </select></label>
                <label>膜厚 (nm) <NumInput label="膜厚 (nm)" value={model.phase.thicknessNm} onCommit={v => edit(mm => { mm.phase.thicknessNm = v; })} width={80} />
                  <input type="checkbox" aria-label="擬合膜厚" checked={model.phase.fitThickness} onChange={e => edit(mm => { mm.phase.fitThickness = e.target.checked; })} /> 擬合</label>
              </div>
              {(state.start === 'transparent' || state.start === 'absorbing') && <div className="sl-muted" style={{ fontSize: 11, marginTop: 2 }}>起始模型為「{START_LABEL[state.start]}」時，擬合會自動決定起點；在這裡改膜類型會改用「其他模型」。</div>}
              {FILM_TYPE_NOTE[model.phase.type] && <div className="sl-muted" style={{ fontSize: 11, marginTop: 4 }} data-testid="sl-film-note">{FILM_TYPE_NOTE[model.phase.type]}</div>}

              {filmBlocks(model.phase.type, film).map(block => (
                <div className="sl-osc" key={block.name} style={{ marginTop: 8 }} data-testid={`sl-film-${block.name}`}>
                  <div className="sl-osc-head"><span>{block.title}</span>
                    {block.name === 'sellmeier' && <label style={{ fontWeight: 400 }}>項數 <select aria-label="Sellmeier 項數" value={film.sellmeier.terms} onChange={e => editFilm(f => { f.sellmeier.terms = Number(e.target.value); })}>
                      {Array.from({ length: SELLMEIER_MAX_TERMS }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}</select></label>}
                  </div>
                  <div className="sl-osc-params">
                    {/* Cauchy D, E, F (k terms) are not shown; they stay 0. Shown only if a loaded state has a non-zero or fitted one. */}
                    {block.specs.filter(spec => !(block.name === 'cauchy' && HIDDEN_CAUCHY.includes(spec.key) && film.cauchy.values[spec.key] === 0 && !film.cauchy.fit[spec.key])).map(spec => (
                      <div className="sl-param" key={spec.key}>
                        <span>{spec.label}{spec.unit ? ` (${spec.unit})` : ''}</span>
                        <span className="row">
                          <NumInput label={`${block.title} ${spec.label}`} value={film[block.name].values[spec.key]} onCommit={v => editFilm(f => { f[block.name].values[spec.key] = v; })} />
                          <input type="checkbox" aria-label={`擬合 ${block.title} ${spec.label}`} checked={!!film[block.name].fit[spec.key]} onChange={e => editFilm(f => { f[block.name].fit[spec.key] = e.target.checked; })} />
                        </span>
                      </div>
                    ))}
                  </div>
                  {block.name === 'ema' && (
                    <div style={{ marginTop: 6 }}>
                      {(['m1', 'm2'] as const).map((k, i) => (
                        <div className="sl-fields" key={k} style={{ marginTop: 4 }}>
                          <span>材料 {i + 1}{i === 0 ? '（比例 V）' : '（1 − V）'}</span>
                          <select aria-label={`EMA 材料 ${i + 1}`} value={ema[k].kind} onChange={e => edit(mm => { const x = normalizeEma(mm.phase.ema); x[k] = e.target.value === 'air' ? { kind: 'air' } : { kind: 'nk', nk: null }; mm.phase.ema = x; })}>
                            <option value="air">空氣</option><option value="nk">匯入 n/k 檔</option></select>
                          <span className={ema[k].kind === 'nk' && !(ema[k] as { nk: NkTable | null }).nk ? 'sl-st-error' : 'sl-muted'}>{emaName(ema[k])}</span>
                          {ema[k].kind === 'nk' && <button onClick={() => openPicker(k === 'm1' ? 'emaM1' : 'emaM2')}>匯入</button>}
                        </div>
                      ))}
                      <div className="sl-muted" style={{ fontSize: 11, marginTop: 4 }}>n/k 檔不外插：擬合範圍要在檔案的波長範圍內；未匯入時直接報錯，不用預設值。</div>
                    </div>
                  )}
                </div>
              ))}

              {model.phase.type === 'dispersion' && (
                <div style={{ marginTop: 8 }} data-testid="sl-dispersion">
                  {model.phase.dispersion.oscillators.map((osc, idx) => {
                    const label = oscillatorLabel(osc, idx);
                    return (
                      <div className="sl-osc" key={osc.id} data-testid={`osc-${idx + 1}`}>
                        <div className="sl-osc-head">
                          <span>{label}</span>
                          <select aria-label={`${label} 類型`} value={osc.type} onChange={e => setOsc(osc.id, o => { const t = e.target.value as OscillatorType; o.type = t; o.values = { ...OSCILLATOR_DEFAULTS[t] }; o.fit = Object.fromEntries(Object.keys(OSCILLATOR_DEFAULTS[t]).map(k => [k, false])); })}>
                            <option value="Tauc-Lorentz">Tauc-Lorentz</option><option value="Lorentz">Lorentz</option><option value="Drude">Drude</option>
                          </select>
                          <span className="spacer" />
                          <button className="danger" aria-label={`刪除 ${label}`} onClick={() => edit(mm => { mm.phase.dispersion.oscillators = mm.phase.dispersion.oscillators.filter(o => o.id !== osc.id); })}>刪除</button>
                        </div>
                        <div className="sl-osc-params">
                          {OSCILLATOR_PARAMS[osc.type].map(spec => (
                            <div className="sl-param" key={spec.key}>
                              <span>{spec.label}{spec.unit ? ` (${spec.unit})` : ''}</span>
                              <span className="row">
                                <NumInput label={`${label} ${spec.label}`} value={osc.values[spec.key]} onCommit={v => setOsc(osc.id, o => { o.values[spec.key] = v; })} />
                                <input type="checkbox" aria-label={`擬合 ${label} ${spec.label}`} checked={!!osc.fit[spec.key]} onChange={e => setOsc(osc.id, o => { o.fit[spec.key] = e.target.checked; })} />
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                  <div className="sl-fields" style={{ marginTop: 4 }}>
                    <label>Eps_inf <NumInput label="Eps_inf" value={model.phase.dispersion.epsInf} onCommit={v => edit(mm => { mm.phase.dispersion.epsInf = v; })} />
                      <input type="checkbox" aria-label="擬合 Eps_inf" checked={model.phase.dispersion.epsInfFit} onChange={e => edit(mm => { mm.phase.dispersion.epsInfFit = e.target.checked; })} /></label>
                    <button onClick={() => edit(mm => { mm.phase.dispersion.oscillators.push({ id: newOscillatorId(), type: 'Lorentz', values: { ...OSCILLATOR_DEFAULTS.Lorentz }, fit: { f: false, E0: false, G: false } }); })}>＋ 新增振子</button>
                  </div>
                  <div className="sl-muted" style={{ marginTop: 4, fontSize: 11 }}>ε = Eps_inf + Σ 振子。Lorentz：ε = f·E0²/(E0² − E² − iΓE)；Tauc-Lorentz 不含自己的 ε1(∞)（核對自 SEA 輸出）。Drude：ε = −Ep²/(E² + iΓE)，通用公式，未與 SEA 核對。</div>
                </div>
              )}
              {model.phase.type === 'nkfile' && (
                <div className="sl-fields" style={{ marginTop: 8 }}>膜的 n/k 檔：{model.phase.nk ? model.phase.nk.name : <span className="sl-st-error">尚未匯入</span>} <button onClick={() => openPicker('nkPhase')}>匯入</button></div>
              )}

              <div className="sl-fields" style={{ marginTop: 10 }}>
                <label>入射角偏移（Angle Offset）(°) <NumInput label="入射角偏移 (°)" value={model.aoiShiftDeg} onCommit={v => edit(mm => { mm.aoiShiftDeg = v; })} width={80} />
                  <input type="checkbox" aria-label="擬合入射角偏移" checked={model.fitAoiShift} onChange={e => edit(mm => { mm.fitAoiShift = e.target.checked; })} /> 擬合</label>
                <span>擬合波長 (nm)</span>
                <NumInput label="擬合下限 (nm)" value={state.fitRange.minNm} onCommit={v => update(d => { d.fitRange.minNm = v; })} width={70} />
                <span>到</span>
                <NumInput label="擬合上限 (nm)" value={state.fitRange.maxNm} onCommit={v => update(d => { d.fitRange.maxNm = v; })} width={70} />
              </div>
              <div className="sl-fields" style={{ marginTop: 8 }} data-testid="sl-scan-settings">
                <label><input type="checkbox" aria-label="擬合前掃膜厚" checked={state.scan.enabled} onChange={e => update(d => { d.scan.enabled = e.target.checked; })} /> 擬合前掃膜厚</label>
                <span>×</span><NumInput label="掃描下限倍數" value={state.scan.minFrac} onCommit={v => update(d => { d.scan.minFrac = v; })} width={50} />
                <span>到 ×</span><NumInput label="掃描上限倍數" value={state.scan.maxFrac} onCommit={v => update(d => { d.scan.maxFrac = v; })} width={50} />
                <span className="sl-muted">起始膜厚；步距 {step.toFixed(3)} nm（「其他模型」、「從 E-FIT 帶入」與套用到其他點時使用）</span>
              </div>
              <div className="sl-muted" style={{ fontSize: 11, marginTop: 4 }}>模型 AOI = AOI + 入射角偏移（推論：SE-2000 手冊只說 shift 為使用者修正量，未寫正負號）。</div>

              <details style={{ marginTop: 8 }} data-testid="sl-advanced">
                <summary>進階</summary>
                <div className="sl-buttons" style={{ marginTop: 6 }}>
                  <button id="sl-import-screenshot" onClick={() => { if (imageRef.current) { imageRef.current.value = ''; imageRef.current.click(); } }}>匯入 SEA 截圖（PNG）</button>
                  <span className="sl-muted">只在沒有 CSV 時使用：從 SEA 畫面截圖讀出曲線，準確度有限。</span>
                </div>
                <div className="sl-buttons" style={{ marginTop: 6 }}>
                  <button id="sl-import-sea-nk" onClick={() => openPicker('seaNk')}>匯入 SEA n/k（對照）</button>
                  {state.seaNk && <span className="sl-muted">{state.seaNk.name}</span>}
                </div>
                <div className="sl-fields" style={{ marginTop: 6 }}>
                  <span>模擬範圍 (nm)</span>
                  <NumInput label="模擬起 (nm)" value={state.sim.minNm} onCommit={v => update(d => { d.sim.minNm = v; })} width={70} />
                  <span>到</span><NumInput label="模擬迄 (nm)" value={state.sim.maxNm} onCommit={v => update(d => { d.sim.maxNm = v; })} width={70} />
                  <span>間隔</span><NumInput label="模擬間隔 (nm)" value={state.sim.stepNm} onCommit={v => update(d => { d.sim.stepNm = v; })} width={50} />
                </div>
                <div className="sl-buttons" style={{ marginTop: 6 }}>
                  {site.curve && <button onClick={() => update(d => { const s = activeSite(d); s.curve = null; s.fit = null; })}>清除 site {site.no} 的量測曲線</button>}
                  <button className="danger" onClick={() => { if (window.confirm('清除此頁的所有資料與設定？')) { clearSavedState(); setState(defaultState()); setNotes([]); setErrors([]); setImage(null); setLastImport(''); } }}>重設此頁</button>
                </div>
              </details>
            </div>
          </details>
        </section>
      </div>
      {saveFailed && <div className="sl-errbox">瀏覽器儲存空間不足，無法保存目前狀態（重新整理後曲線與結果會遺失）；請先下載需要的檔案。</div>}
      {errors.map((t, i) => <div key={i} className="sl-errbox" role="alert">{t}</div>)}
      {curve.error && <div className="sl-errbox" role="alert" data-testid="sl-model-error">{curve.error}</div>}

      {image && (
        <ScreenshotPanel image={image} sites={state.sites} activeIndex={state.active} onClose={() => setImage(null)}
          onApply={(index, c) => { update(d => { const s = d.sites[index]; s.curve = c; s.fit = null; d.active = index; }); note('info', `已把截圖讀出的 ${c.points.length} 點套用到 site ${state.sites[index].no}。${c.stats?.notice ?? ''}`); }} />
      )}

      {/* ③ */}
      <section className="sl-card" style={{ marginTop: 12 }} aria-label="結果" data-testid="sl-results">
        <div className="sl-result-head">
          <span className="sl-step-no">3</span>
          <h2>結果{state.sites.length > 1 ? `（site ${site.no}）` : ''}</h2>
          <span className="sl-badge">{shown ? '擬合結果' : site.fit ? '模型已修改：顯示目前模型' : withCurve.length ? '尚未擬合：顯示目前模型' : '沒有 Ψ/Δ：只顯示模擬曲線'}</span>
          {shown?.source === 'screenshot' && <span className="sl-badge" data-testid="sl-source-badge">來源：截圖（2σ 僅供參考）</span>}
        </div>
        {absorbingResult && <div className="sl-warnbox" data-testid="sl-compare-vendor">新材料的 n/k 請先和原廠比對。</div>}
        {shownWarnings.filter(w => !w.startsWith('來源：')).length > 0 && (
          <ul className="sl-notes" data-testid="sl-fit-warnings">{shownWarnings.filter(w => !w.startsWith('來源：')).map((w, i) => <li key={i} className="warn">⚠ {w}</li>)}</ul>
        )}
        <div className="sl-cards">
          <div className="sl-stat"><div className="label">膜厚 (nm)</div><div className="value" data-testid="sl-thickness">{fmt(thickness.value, 7)}</div><div className="sub">2σ {fmt(sigmaOf('thickness'), 3)}</div></div>
          <div className="sl-stat"><div className="label">R²</div><div className="value" data-testid="sl-r2">{fmt(m?.r2, 6)}</div><div className="sub">RMSE Ψ {fmt(m?.rmsePsi, 3)}° · Δ {fmt(m?.rmseDelta, 3)}°</div></div>
          <div className="sl-stat"><div className="label">k 峰位置／高度</div><div className="value" data-testid="sl-kpeak">{peak ? `${peak.wl.toFixed(1)} nm` : '無'}</div><div className="sub">{peak ? `k = ${peak.k.toPrecision(4)}` : '擬合範圍內 k 沒有峰'}</div></div>
          <div className="sl-stat"><div className="label">n / k @ 632.8 nm</div><div className="value">{(() => { try { const v = phaseNk(model, 632.8); return `${v.n.toFixed(4)} / ${v.k.toPrecision(3)}`; } catch { return '—'; } })()}</div><div className="sub">{shown ? `${shown.status} · ${shown.seconds.toFixed(1)} 秒` : '未擬合'}</div></div>
        </div>
        <div className="sl-charts3" style={{ marginTop: 10 }}>
          <SemilabChart title="Ψ（量測 vs 模型）" testId="chart-psi" series={psiSeries} xDomain={xDomain} yLabel="Ψ (°)" height={220} />
          <SemilabChart title="Δ（−90～270°）" testId="chart-delta" series={deltaSeries} xDomain={xDomain} yDomain={[-90, 270]} yTicks={[-90, 0, 90, 180, 270]} yLabel="Δ (°)" height={220} />
          <SemilabChart title="n / k" testId="chart-nk" series={nkSeries} xDomain={[state.sim.minNm, state.sim.maxNm]} yLabel="n" yRightLabel="k" height={220}
            note={seaNkCompare ? `與 SEA n/k：max|Δn| ${seaNkCompare.dn.toExponential(2)}，max|Δk| ${seaNkCompare.dk.toExponential(2)}` : nkCurve.error} />
        </div>
      </section>

      {state.sites.length > 1 && (
        <SitesPanel sites={state.sites} active={state.active} fitBusy={running} batch={batch}
          onSelect={i => update(d => { d.active = i; })} onApplyAll={() => void runBatch()} onStop={() => { stopRef.current = true; }}
          onAddSite={() => update(d => { const base = activeSite(d); const s = newSite(Math.max(0, ...d.sites.map(x => x.no)) + 1, structuredClone(base.params)); d.sites.push(s); d.active = d.sites.length - 1; })}
          onDeleteSite={() => update(d => { if (d.sites.length > 1) { d.sites.splice(d.active, 1); d.active = Math.min(d.active, d.sites.length - 1); } })} />
      )}

      <ExportPanel state={state} onNote={note} />

      <details className="sl-card" style={{ marginTop: 12 }} data-testid="sl-details">
        <summary>詳細資訊</summary>
        <ul className="sl-notes" role="status" aria-label="訊息">
          {state.seaFile?.warnings.map((w, i) => <li key={`w${i}`} className="warn">{w}</li>)}
          {notes.map((n, i) => <li key={i} className={n.kind === 'info' ? undefined : n.kind}>{n.text}</li>)}
          {notes.length === 0 && !state.seaFile?.warnings.length && <li className="sl-muted">（沒有訊息）</li>}
        </ul>
        <table className="sl-table" style={{ marginTop: 8 }} data-testid="sl-param-table">
          <thead><tr><th>參數</th><th>單位</th><th>起點</th><th>目前值</th><th>2σ</th><th>狀態</th></tr></thead>
          <tbody>
            {(shown ? shown.params : refs.map(r => ({ ...r, start: r.value, sigma2: null as number | null, atBound: false }))).map(p => (
              <tr key={p.id} data-testid={`sl-param-${p.label}`}>
                <td>{p.id === 'aoiShift' ? '入射角偏移（Angle Offset）' : p.label}</td><td>{p.unit || '—'}</td><td>{fmt(p.start, 8)}</td><td>{fmt(refs.find(r => r.id === p.id)?.value ?? p.value, 8)}</td>
                <td>{p.fitted ? fmt(p.sigma2, 3) : '—'}</td><td>{p.fitted ? (p.atBound ? '擬合（貼邊界）' : '擬合') : '固定'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {shown?.scan && (
          <div style={{ marginTop: 8 }} data-testid="sl-scan-report">
            <div className="sl-muted" style={{ fontSize: 12 }}>膜厚預掃：{shown.scan.minNm.toFixed(1)}–{shown.scan.maxNm.toFixed(1)} nm（{shown.scan.gridPoints} 格，用 {shown.scan.wavelengthsUsed} 個波長），共 {shown.scan.seconds.toFixed(1)} 秒。</div>
            <table className="sl-table" style={{ marginTop: 4, maxWidth: 640 }}>
              <thead><tr><th>候選起點 (nm)</th><th>掃描成本</th><th>擬合後膜厚 (nm)</th><th>擬合後成本</th><th>備註</th></tr></thead>
              <tbody>{shown.scan.candidates.map((c, i) => (
                <tr key={i}><td>{c.startNm.toFixed(1)}</td><td>{c.scanCost.toFixed(0)}</td><td>{fmt(c.fittedNm, 7)}</td><td>{fmt(c.finalCost, 6)}</td><td style={{ textAlign: 'left' }}>{c.status}</td></tr>))}</tbody>
            </table>
          </div>
        )}
        <div className="sl-muted" style={{ marginTop: 8, fontSize: 11, lineHeight: 1.6 }}>
          R² = 1 − SSE/SST（Ψ、Δ 合併；Δ 以 ±180° 環繞殘差，用未加權的度數殘差）：手冊沒有公式，此定義為推論。
          2σ = 2·√diag(s²(JᵀJ)⁻¹)，s² = SSE/(2n − m)（推論 SEA 的 2Sigma）。手冊 MSE（CompleteEASE 定義）{fmt(m?.manualMse, 6)}，僅供對照；n = {m?.nPoints ?? 0}，m = {m?.nParams ?? 0}。
        </div>
      </details>
    </div>
  );
}
