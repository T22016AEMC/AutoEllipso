import { useEffect, useMemo, useRef, useState } from 'react';
import './semilab.css';
import { NumInput } from './NumInput';
import { SemilabChart, ChartSeries } from './SemilabChart';
import { dispersionNk } from './dispersion';
import { computeMetrics, FitMetrics, listParams, selectFitPoints } from './fit';
import { phaseNk, simulate, SUBSTRATE_DEFAULT_LABEL, wavelengthGrid } from './forward';
import { parseMeasuredCsv } from './measured';
import { newOscillatorId, parseNkFile, parseSeaFitCsv } from './seaImport';
import { importSeaFile } from './importSites';
import { ExportPanel } from './ExportPanel';
import { LoadedImage, loadImageFile, ScreenshotPanel } from './ScreenshotPanel';
import { BatchProgress, SitesPanel } from './SitesPanel';
import { applyModelToAll, curvePoints, fitSiteCurve } from './siteFit';
import { scanStep } from './scan';
import {
  activeSite, clearSavedState, composeModel, defaultState, fitIsCurrent, loadState, newSite, saveState, SemilabState, siteModel, SiteCurve, splitModel,
} from './state';
import { OSCILLATOR_DEFAULTS, OSCILLATOR_PARAMS, oscillatorLabel, OscillatorType, PhaseType, SemilabModel } from './types';

type Note = { kind: 'info' | 'warn' | 'error'; text: string };
type Pick = 'sea' | 'seaNk' | 'measured' | 'nkAmbient' | 'nkPhase' | 'nkSubstrate';

/** Clone for editing: curves and SEA rows are immutable (always replaced, never edited), so they are shared instead of copied. */
function cloneState(prev: SemilabState): SemilabState {
  const { sites, ...rest } = prev;
  return { ...structuredClone(rest), sites: sites.map(s => ({ ...structuredClone({ ...s, curve: null, sea: null }), curve: s.curve, sea: s.sea })) };
}

export default function PsiDeltaTab({ onSites }: { onSites?: (sites: SemilabState['sites'], shared: SemilabState['shared']) => void }) {
  const [state, setState] = useState<SemilabState>(loadState);
  const stateRef = useRef(state);
  stateRef.current = state;
  const [notes, setNotes] = useState<Note[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);
  const imageRef = useRef<HTMLInputElement>(null);
  const pickRef = useRef<Pick>('sea');
  const stopRef = useRef(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ iter: number; mse: number; stage: string } | null>(null);
  const [image, setImage] = useState<LoadedImage | null>(null);
  const [batch, setBatch] = useState<BatchProgress>({ running: false, done: 0, total: 0, current: null, message: '' });
  const [saveFailed, setSaveFailed] = useState(false);

  useEffect(() => { document.title = 'AutoEllipso — Semilab（SEA 模型）'; }, []);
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
  const note = (kind: Note['kind'], text: string) => setNotes(prev => [...prev.slice(-7), { kind, text }]);
  const site = activeSite(state);
  const model = useMemo(() => siteModel(state), [state.shared, site.params]); // eslint-disable-line react-hooks/exhaustive-deps

  // ───────────── imports ─────────────
  const openPicker = (kind: Pick) => { pickRef.current = kind; if (fileRef.current) { fileRef.current.value = ''; fileRef.current.click(); } };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    const kind = pickRef.current;
    try {
      const text = await file.text();
      if (kind === 'sea') {
        const parsed = parseSeaFitCsv(text);
        const draft = cloneState(stateRef.current);
        const msgs = importSeaFile(draft, file.name, parsed);
        setState(draft);
        note('info', `已匯入 SEA 結果「${file.name}」（${parsed.format}，${parsed.sites.length} 個 site）。` + (parsed.format === 'E-FIT' ? ' E-FIT.csv 不含入射角，沿用目前 AOI；2Sigma > 0 的參數設為擬合，其餘固定。' : ' prefit.csv 不含 2Sigma。'));
        msgs.forEach(m => note(m.kind, m.text));
        parsed.warnings.forEach(w => note('warn', w));
        parsed.sites.flatMap(s => s.warnings).slice(0, 1).forEach(w => note('warn', w));
      } else if (kind === 'seaNk') {
        const table = parseNkFile(text, file.name);
        update(d => { d.seaNk = table; });
        note('info', `已匯入 SEA n/k「${file.name}」（${table.wavelengthNm.length} 點，${table.wavelengthNm[0].toFixed(2)}–${table.wavelengthNm.at(-1)!.toFixed(2)} nm），畫在 n/k 圖上對照，並作為匯出 E-FIT-NK 的波長格點。`);
      } else if (kind === 'measured') {
        const { data, warnings } = parseMeasuredCsv(text, file.name);
        const curve: SiteCurve = { ...data, source: 'csv' };
        update(d => {
          const s = activeSite(d);
          s.curve = curve; s.fit = null;
          if (data.aoiOptions.length > 0) d.shared.aoiDeg = data.aoiOptions.includes(d.shared.aoiDeg) ? d.shared.aoiDeg : data.aoiOptions[0];
          d.fitRange = { minNm: Math.max(d.fitRange.minNm, 0), maxNm: d.fitRange.maxNm };
        });
        note('info', `已匯入量測「${file.name}」到 site ${site.no}：${data.points.length} 點，${data.points[0].wavelengthNm.toFixed(2)}–${data.points.at(-1)!.wavelengthNm.toFixed(2)} nm` + (data.aoiOptions.length ? `；檔內 AOI：${data.aoiOptions.join('、')}°` : '；檔內無 AOI 欄，請在「AOI」欄手動輸入。'));
        if (data.aoiOptions.length > 1) note('warn', `檔案含多個 AOI（${data.aoiOptions.join('、')}°）；目前只擬合 AOI = ${data.aoiOptions[0]}° 的資料（單一 AOI），可改 AOI 欄切換。`);
        warnings.forEach(w => note('warn', w));
      } else {
        const table = parseNkFile(text, file.name);
        edit(m => {
          if (kind === 'nkAmbient') m.ambient.nk = table;
          else if (kind === 'nkSubstrate') m.substrate.nk = table;
          else { m.phase.nk = table; m.phase.type = 'nkfile'; }
        });
        note('info', `已匯入 nk 檔「${file.name}」（${table.wavelengthNm.length} 點，${table.wavelengthNm[0].toFixed(2)}–${table.wavelengthNm.at(-1)!.toFixed(2)} nm）。`);
      }
    } catch (e) {
      note('error', `匯入「${file.name}」失敗：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const onImage = async (file: File | undefined) => {
    if (!file) return;
    try {
      const img = await loadImageFile(file);
      setImage(img);
      note('info', `已載入截圖「${file.name}」（${img.raster.width}×${img.raster.height}）。請選擇它屬於哪個 site，核對校正後按「讀出曲線」。圖檔不會存入瀏覽器儲存，只保存讀出的數據點。`);
    } catch (e) { note('error', `無法讀取圖檔「${file.name}」：${e instanceof Error ? e.message : String(e)}`); }
  };

  const chooseSite = (index: number) => update(d => { d.active = index; });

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
    if (!state.seaNk || model.phase.type !== 'dispersion') return null;
    let dn = 0, dk = 0;
    for (let i = 0; i < state.seaNk.wavelengthNm.length; i++) {
      const v = dispersionNk(model.phase.dispersion, state.seaNk.wavelengthNm[i]);
      dn = Math.max(dn, Math.abs(v.n - state.seaNk.n[i])); dk = Math.max(dk, Math.abs(v.k - state.seaNk.k[i]));
    }
    return { dn, dk };
  }, [state.seaNk, model.phase]);

  const xDomain: [number, number] = useMemo(() => {
    const lo = pts.length ? pts[0].wavelengthNm : state.sim.minNm, hi = pts.length ? pts[pts.length - 1].wavelengthNm : state.sim.maxNm;
    return hi > lo ? [lo, hi] : [200, 950];
  }, [pts, state.sim]);

  const psiSeries: ChartSeries[] = [];
  const deltaSeries: ChartSeries[] = [];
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
    psiSeries.push({ name: '模擬 Ψ', color: '#0B6FBF', x: curve.wl, y: curve.psi, kind: 'line' });
    deltaSeries.push({ name: '模擬 Δ', color: '#0B6FBF', x: curve.wl, y: curve.delta, kind: 'line' });
  }
  const nkSeries: ChartSeries[] = [];
  if (nkCurve.n.length) {
    nkSeries.push({ name: 'n（左軸）', color: '#15803d', x: nkCurve.wl, y: nkCurve.n, kind: 'line' });
    nkSeries.push({ name: 'k（右軸）', color: '#6d28d9', x: nkCurve.wl, y: nkCurve.k, kind: 'line', axis: 'right' });
  }
  if (state.seaNk) {
    nkSeries.push({ name: 'SEA n（對照）', color: '#86efac', x: state.seaNk.wavelengthNm, y: state.seaNk.n, kind: 'line', dash: '5 4' });
    nkSeries.push({ name: 'SEA k（對照）', color: '#c4b5fd', x: state.seaNk.wavelengthNm, y: state.seaNk.k, kind: 'line', axis: 'right', dash: '5 4' });
  }

  // ───────────── fitting and quality ─────────────
  const fitPts = useMemo(() => selectFitPoints(pts, state.fitRange), [pts, state.fitRange]);
  const nFitParams = useMemo(() => listParams(model).filter(p => p.fitted).length, [model]);
  const liveMetrics: FitMetrics | null = useMemo(() => {
    if (!fitPts.length) return null;
    try { return computeMetrics(model, fitPts, nFitParams); } catch { return null; }
  }, [model, fitPts, nFitParams]);
  const stale = !!site.fit && !fitIsCurrent(site);
  const step = scanStep(model.phase.thicknessNm);

  const runFit = async () => {
    if (running || batch.running || !site.curve) return;
    const siteNo = site.no;
    setRunning(true); setProgress(null); stopRef.current = false;
    try {
      const res = await fitSiteCurve(state.shared, site.params, site.curve, state.fitRange, state.scan, {
        onIteration: (iter, mse) => setProgress(p => ({ iter, mse, stage: p?.stage ?? '' })),
        onStage: stage => setProgress({ iter: 0, mse: NaN, stage }),
        shouldStop: () => stopRef.current,
      });
      update(d => { const s = d.sites.find(x => x.no === siteNo); if (s) { s.params = res.params; s.fit = res.record; } });
      note(res.record.ok ? 'info' : 'warn', `site ${siteNo} 擬合結束（${res.record.seconds.toFixed(1)} 秒）：${res.record.message}`);
      res.record.warnings.filter(w => !w.startsWith('來源：')).forEach(w => note('warn', `site ${siteNo}：${w}`));
    } catch (e) {
      note('error', `擬合失敗：${e instanceof Error ? e.message : String(e)}`);
    } finally { setRunning(false); setProgress(null); }
  };

  const runBatch = async () => {
    if (running || batch.running) return;
    const src = structuredClone({ ...site, curve: null, sea: null }) as typeof site;
    stopRef.current = false;
    setBatch({ running: true, done: 0, total: state.sites.filter(s => s.curve?.points.length).length, current: null, message: '準備中…' });
    try {
      const entries = await applyModelToAll(state.shared, src, state.sites, state.fitRange, state.scan, {
        onSiteStart: (no, done, total) => setBatch({ running: true, done, total, current: no, message: '掃描膜厚…' }),
        onStage: message => setBatch(b => ({ ...b, message })),
        onIteration: (iter, mse) => setBatch(b => (iter % 5 === 0 ? { ...b, message: `迭代 ${iter}${Number.isFinite(mse) ? ` · MSE ${mse.toPrecision(4)}` : ''}` } : b)),
        shouldStop: () => stopRef.current,
        onSiteDone: entry => {
          if (!entry.result) return;
          const r = entry.result;
          update(d => { const s = d.sites.find(x => x.no === entry.siteNo); if (s) { s.params = r.params; s.fit = r.record; } });
        },
      });
      const count = (k: string) => entries.filter(e => e.status === k).length;
      const text = `套用完成：${count('done')} 個已擬合，${count('failed')} 個失敗，${count('stopped')} 個因停止未擬合，${count('no-curve')} 個無曲線（未擬合）。`;
      setBatch({ running: false, done: 0, total: 0, current: null, message: '', finished: text });
      note(count('failed') || count('stopped') ? 'warn' : 'info', text);
      entries.filter(e => e.status === 'failed').forEach(e => note('warn', `site ${e.siteNo} 擬合失敗：${e.message}`));
    } catch (e) {
      setBatch({ running: false, done: 0, total: 0, current: null, message: '' });
      note('error', `批次擬合失敗：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  // ───────────── editing helpers ─────────────
  const setOsc = (id: string, fn: (o: SemilabModel['phase']['dispersion']['oscillators'][number]) => void) =>
    edit(m => { const o = m.phase.dispersion.oscillators.find(x => x.id === id); if (o) fn(o); });
  const substrateIsDefault = !model.substrate.nk;
  const busy = running || batch.running;

  return (
    <div data-testid="sl-psidelta-tab">
      <input ref={fileRef} type="file" accept=".csv,.txt,.nk,.dat" data-testid="sl-file-input" style={{ display: 'none' }}
        onChange={e => void onFile(e.target.files?.[0])} />
      <input ref={imageRef} type="file" accept="image/png,image/jpeg,image/*" data-testid="sl-image-input" style={{ display: 'none' }}
        onChange={e => { void onImage(e.target.files?.[0]); e.target.value = ''; }} />
      {state.sites.length > 1 && <div className="sl-muted" style={{ margin: '-6px 0 10px' }} data-testid="sl-active-label">目前編輯：site {site.no}{site.x !== null ? `（X=${site.x}, Y=${site.y}）` : ''}；結構、色散公式、圖表、擬合都針對這個 site（在下方 Site 清單選取）。</div>}

      <div className="sl-grid">
        <div className="sl-col">
          <section className="sl-card" aria-label="結構">
            <h2>結構（Structure）</h2>
            <table className="sl-structure">
              <thead><tr><th>Phase</th><th>描述</th><th>厚度 (nm)</th><th>擬合</th><th>類型</th><th>nk 檔</th></tr></thead>
              <tbody>
                <tr>
                  <td>Ambient</td>
                  <td><input type="text" style={{ width: 84 }} aria-label="Ambient 描述" value={model.ambient.description} onChange={e => edit(m => { m.ambient.description = e.target.value; })} /></td>
                  <td className="sl-fixed">∞</td><td className="sl-fixed">—</td>
                  <td>nkfile</td>
                  <td>{model.ambient.nk ? model.ambient.nk.name : 'void（n=1, k=0）'} <button onClick={() => openPicker('nkAmbient')}>匯入</button>{model.ambient.nk && <button onClick={() => edit(m => { m.ambient.nk = null; })}>還原</button>}</td>
                </tr>
                <tr>
                  <td>Phase 1</td>
                  <td><input type="text" style={{ width: 84 }} aria-label="Phase 1 描述" value={model.phase.description} onChange={e => edit(m => { m.phase.description = e.target.value; })} /></td>
                  <td><NumInput label="Phase 1 厚度 (nm)" value={model.phase.thicknessNm} onCommit={v => edit(m => { m.phase.thicknessNm = v; })} /></td>
                  <td><input type="checkbox" aria-label="擬合 Phase 1 厚度" checked={model.phase.fitThickness} onChange={e => edit(m => { m.phase.fitThickness = e.target.checked; })} /></td>
                  <td>
                    <select aria-label="Phase 1 類型" value={model.phase.type} onChange={e => edit(m => { m.phase.type = e.target.value as PhaseType; })}>
                      <option value="dispersion">Dispersion laws</option><option value="nkfile">nkfile</option>
                      <option value="cauchy">Cauchy</option><option value="cauchyPeak">Cauchy＋吸收峰</option><option value="sellmeier">Sellmeier</option><option value="ema">EMA</option>
                    </select>
                  </td>
                  <td>{model.phase.type === 'nkfile' ? <>{model.phase.nk ? model.phase.nk.name : '未匯入'} <button onClick={() => openPicker('nkPhase')}>匯入</button></> : <span className="sl-muted">色散公式（下表）</span>}</td>
                </tr>
                <tr>
                  <td>Substrate</td>
                  <td><input type="text" style={{ width: 84 }} aria-label="Substrate 描述" value={model.substrate.description} onChange={e => edit(m => { m.substrate.description = e.target.value; })} /></td>
                  <td className="sl-fixed">∞</td><td className="sl-fixed">—</td>
                  <td>nkfile</td>
                  <td>
                    <span data-testid="sl-substrate-label">{substrateIsDefault ? SUBSTRATE_DEFAULT_LABEL : model.substrate.nk!.name}</span>
                    {substrateIsDefault && <span className="sl-badge">非 SEA si 檔</span>}
                    {' '}<button onClick={() => openPicker('nkSubstrate')}>匯入 nk 檔</button>
                    {!substrateIsDefault && <button onClick={() => edit(m => { m.substrate.nk = null; })}>還原 Si-final</button>}
                  </td>
                </tr>
              </tbody>
            </table>
            <div className="sl-fields" style={{ marginTop: 10 }}>
              <label>AOI (°) <NumInput label="AOI (°)" value={model.aoiDeg} onCommit={v => edit(m => { m.aoiDeg = v; })} width={70} /></label>
              <label>AOI shift (°) <NumInput label="AOI shift (°)" value={model.aoiShiftDeg} onCommit={v => edit(m => { m.aoiShiftDeg = v; })} width={110} />
                <input type="checkbox" aria-label="擬合 AOI shift" checked={model.fitAoiShift} onChange={e => edit(m => { m.fitAoiShift = e.target.checked; })} /> 擬合</label>
            </div>
            <div className="sl-muted" style={{ marginTop: 6, fontSize: 11 }}>模型 AOI = AOI + AOI shift（推論：SE-2000 手冊 Model Options 只說 shift 為使用者修正量，未寫正負號）。AOI、ambient、substrate 與 nk 檔是所有 site 共用的；厚度、色散參數與擬合勾選每個 site 各自一份。</div>
          </section>

          <section className="sl-card" aria-label="色散公式">
            <h2>色散公式（Dispersion Laws）</h2>
            {model.phase.type !== 'dispersion' && <div className="sl-muted" style={{ marginBottom: 8 }}>Phase 1 目前使用 nkfile；色散公式表暫不參與計算。</div>}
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
                    <button className="danger" aria-label={`刪除 ${label}`} onClick={() => edit(m => { m.phase.dispersion.oscillators = m.phase.dispersion.oscillators.filter(o => o.id !== osc.id); })}>刪除</button>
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
              <label>Eps_inf <NumInput label="Eps_inf" value={model.phase.dispersion.epsInf} onCommit={v => edit(m => { m.phase.dispersion.epsInf = v; })} />
                <input type="checkbox" aria-label="擬合 Eps_inf" checked={model.phase.dispersion.epsInfFit} onChange={e => edit(m => { m.phase.dispersion.epsInfFit = e.target.checked; })} /></label>
              <button onClick={() => edit(m => { m.phase.dispersion.oscillators.push({ id: newOscillatorId(), type: 'Lorentz', values: { ...OSCILLATOR_DEFAULTS.Lorentz }, fit: { f: false, E0: false, G: false } }); })}>＋ 新增振子</button>
            </div>
            <div className="sl-muted" style={{ marginTop: 6, fontSize: 11 }}>ε = Eps_inf + Σ 振子；Lorentz：ε = f·E0²/(E0² − E² − iΓE)（Γ 為全寬）；Tauc-Lorentz 不含自己的 ε1(∞)。核對自 SEA 輸出，手冊本身沒有這章。</div>
          </section>

          <section className="sl-card" aria-label="匯入與設定">
            <h2>匯入</h2>
            <div className="sl-buttons">
              <button id="sl-import-sea" onClick={() => openPicker('sea')}>匯入 SEA 結果</button>
              <button id="sl-import-measured" onClick={() => openPicker('measured')} title={`匯入到 site ${site.no}`}>匯入量測 Ψ/Δ（site {site.no}）</button>
              <button id="sl-import-sea-nk" onClick={() => openPicker('seaNk')}>匯入 SEA n/k（對照）</button>
            </div>
            <details style={{ marginTop: 8 }} data-testid="sl-advanced">
              <summary>進階</summary>
              <div className="sl-buttons" style={{ marginTop: 6 }}>
                <button id="sl-import-screenshot" onClick={() => { if (imageRef.current) { imageRef.current.value = ''; imageRef.current.click(); } }}>匯入 SEA 截圖（PNG）</button>
                <span className="sl-muted">只在沒有 CSV 時使用：從 SEA 畫面截圖讀出曲線，準確度有限（開發用）。</span>
              </div>
            </details>
            <div className="sl-buttons" style={{ marginTop: 10 }}>
              {!running
                ? <button id="sl-fit" className="primary" disabled={!fitPts.length || batch.running} title={fitPts.length ? '' : '先匯入量測 Ψ/Δ 或截圖（且擬合範圍內要有資料）'} onClick={() => void runFit()}>擬合 site {site.no}</button>
                : <button id="sl-stop" className="danger" onClick={() => { stopRef.current = true; }}>停止</button>}
              <span className="sl-muted" role="status" aria-label="擬合進度">
                {running ? `${progress?.stage ? `${progress.stage} · ` : ''}迭代 ${progress?.iter ?? 0}${progress && Number.isFinite(progress.mse) ? ` · MSE ${progress.mse.toPrecision(5)}` : ''}` : `擬合點數 ${fitPts.length}，擬合參數 ${nFitParams} 個`}
              </span>
            </div>
            <div className="sl-fields" style={{ marginTop: 10 }} data-testid="sl-scan-settings">
              <label><input type="checkbox" aria-label="擬合前掃膜厚" checked={state.scan.enabled} onChange={e => update(d => { d.scan.enabled = e.target.checked; })} /> 擬合前掃膜厚</label>
              <span>範圍 ×</span>
              <NumInput label="掃描下限倍數" value={state.scan.minFrac} onCommit={v => update(d => { d.scan.minFrac = v; })} width={56} />
              <span>到 ×</span>
              <NumInput label="掃描上限倍數" value={state.scan.maxFrac} onCommit={v => update(d => { d.scan.maxFrac = v; })} width={56} />
              <span className="sl-muted">起始膜厚；步距 {step.toFixed(3)} nm；取成本最低且相距 ≥ 3% 的 5 個候選各自擬合</span>
            </div>
            {state.seaFile && (
              <div className="sl-muted" style={{ marginTop: 8 }}>已匯入 SEA 檔：{state.seaFile.name}（{state.seaFile.format}，{state.sites.length} 個 site）</div>
            )}
            <div className="sl-fields" style={{ marginTop: 10 }}>
              <span>擬合波長範圍 (nm)</span>
              <NumInput label="擬合下限 (nm)" value={state.fitRange.minNm} onCommit={v => update(d => { d.fitRange.minNm = v; })} width={80} />
              <span>到</span>
              <NumInput label="擬合上限 (nm)" value={state.fitRange.maxNm} onCommit={v => update(d => { d.fitRange.maxNm = v; })} width={80} />
            </div>
            <div className="sl-fields" style={{ marginTop: 8 }}>
              <span>模擬範圍 (nm)</span>
              <NumInput label="模擬起 (nm)" value={state.sim.minNm} onCommit={v => update(d => { d.sim.minNm = v; })} width={80} />
              <span>到</span>
              <NumInput label="模擬迄 (nm)" value={state.sim.maxNm} onCommit={v => update(d => { d.sim.maxNm = v; })} width={80} />
              <span>間隔</span>
              <NumInput label="模擬間隔 (nm)" value={state.sim.stepNm} onCommit={v => update(d => { d.sim.stepNm = v; })} width={60} />
            </div>
            <div className="sl-buttons" style={{ marginTop: 10 }}>
              {site.curve && <button onClick={() => update(d => { const s = activeSite(d); s.curve = null; s.fit = null; })}>清除 site {site.no} 的量測曲線</button>}
              <button className="danger" onClick={() => { clearSavedState(); setState(defaultState()); setNotes([]); setImage(null); }}>重設此頁</button>
            </div>
            <ul className="sl-notes" role="status" aria-label="訊息">
              {saveFailed && <li className="warn">瀏覽器儲存空間不足，無法保存目前狀態（重新整理後曲線與結果會遺失）；請先匯出需要的檔案。</li>}
              {state.seaFile?.warnings.map((w, i) => <li key={`w${i}`} className="warn">{w}</li>)}
              {notes.map((n, i) => <li key={i} className={n.kind === 'info' ? undefined : n.kind}>{n.text}</li>)}
              {curve.error && <li className="error">{curve.error}</li>}
            </ul>
          </section>
        </div>

        <div className="sl-col">
          <section className="sl-card" aria-label="圖表">
            <SemilabChart title={`Ψ（量測 vs 模擬）— site ${site.no}`} testId="chart-psi" series={psiSeries} xDomain={xDomain} yLabel="Ψ (°)" />
            <SemilabChart title={`Δ（量測 vs 模擬，−90～270°）— site ${site.no}`} testId="chart-delta" series={deltaSeries} xDomain={xDomain} yDomain={[-90, 270]} yTicks={[-90, 0, 90, 180, 270]} yLabel="Δ (°)" />
            <SemilabChart title="n / k" testId="chart-nk" series={nkSeries} xDomain={[state.sim.minNm, state.sim.maxNm]} yLabel="n" yRightLabel="k" height={230}
              note={seaNkCompare ? `與 SEA n/k 比對：max|Δn| = ${seaNkCompare.dn.toExponential(2)}，max|Δk| = ${seaNkCompare.dk.toExponential(2)}` : nkCurve.error} />
          </section>
        </div>
      </div>

      <SitesPanel
        sites={state.sites} active={state.active} fitBusy={running} batch={batch}
        onSelect={chooseSite} onApplyAll={() => void runBatch()} onStop={() => { stopRef.current = true; }}
        onAddSite={() => update(d => { const base = activeSite(d); const s = newSite(Math.max(0, ...d.sites.map(x => x.no)) + 1, structuredClone(base.params)); d.sites.push(s); d.active = d.sites.length - 1; })}
        onDeleteSite={() => update(d => { if (d.sites.length > 1) { d.sites.splice(d.active, 1); d.active = Math.min(d.active, d.sites.length - 1); } })}
      />

      {image && (
        <ScreenshotPanel
          image={image} sites={state.sites} activeIndex={state.active}
          onClose={() => setImage(null)}
          onApply={(index, c) => {
            update(d => { const s = d.sites[index]; s.curve = c; s.fit = null; d.active = index; });
            note('info', `已把截圖讀出的 ${c.points.length} 點套用到 site ${state.sites[index].no}。${c.stats?.notice ?? ''}`);
          }}
        />
      )}

      <section className="sl-card" style={{ marginTop: 16 }} aria-label="結果" data-testid="sl-results">
        <h2>結果（site {site.no}）
          <span className="sl-badge">{site.fit ? (stale ? '模型已修改：2σ 為前次擬合' : '擬合結果') : '目前模型（尚未擬合）'}</span>
          {site.fit && !stale && site.fit.source === 'screenshot' && <span className="sl-badge" data-testid="sl-source-badge">來源：截圖（2σ 僅供參考）</span>}
        </h2>
        {(() => {
          const shown = site.fit && !stale ? site.fit : null;
          const m = shown ? shown.metrics : liveMetrics;
          const refs = listParams(model);
          const sigmaOf = (id: string) => shown?.params.find(p => p.id === id)?.sigma2 ?? null;
          const fmt = (v: number | null | undefined, digits = 6) => v === null || v === undefined || !Number.isFinite(v) ? '—' : String(Number(v.toPrecision(digits)));
          const thickness = refs.find(r => r.id === 'thickness')!, shift = refs.find(r => r.id === 'aoiShift')!;
          const json = JSON.stringify(shown ? {
            r2: m?.r2, r2Psi: m?.r2Psi, r2Delta: m?.r2Delta, manualMse: m?.manualMse, thicknessNm: thickness.value, thicknessSigma2: sigmaOf('thickness'),
            aoiShiftDeg: shift.value, aoiShiftSigma2: sigmaOf('aoiShift'), iterations: shown.iterations, status: shown.status, nPoints: m?.nPoints, nParams: m?.nParams,
            source: shown.source, weighted: shown.weighted, warnings: shown.warnings, scan: shown.scan ? { bestNm: shown.scan.bestNm, ambiguous: shown.scan.ambiguous, candidates: shown.scan.candidates } : null,
            params: shown.params.filter(p => p.fitted).map(p => ({ label: p.label, start: p.start, value: p.value, sigma2: p.sigma2, atBound: p.atBound })),
          } : null);
          const shownWarnings = (shown?.warnings ?? []);
          return <>
            {shownWarnings.length > 0 && (
              <ul className="sl-notes" data-testid="sl-fit-warnings">
                {shownWarnings.map((w, i) => <li key={i} className={w.startsWith('來源：') ? undefined : 'warn'}>{w.startsWith('來源：') ? w : `⚠ ${w}`}</li>)}
              </ul>
            )}
            <div className="sl-cards" data-json={json}>
              <div className="sl-stat"><div className="label">R²（Ψ+Δ 合併，推論定義）</div><div className="value" data-testid="sl-r2">{fmt(m?.r2, 8)}</div><div className="sub">Ψ {fmt(m?.r2Psi, 8)} · Δ {fmt(m?.r2Delta, 8)}</div></div>
              <div className="sl-stat"><div className="label">膜厚 (nm)</div><div className="value" data-testid="sl-thickness">{fmt(thickness.value, 8)}</div><div className="sub">2σ {fmt(sigmaOf('thickness'), 3)}</div></div>
              <div className="sl-stat"><div className="label">AOI shift (°)</div><div className="value" data-testid="sl-aoishift">{fmt(shift.value, 6)}</div><div className="sub">2σ {fmt(sigmaOf('aoiShift'), 3)}</div></div>
              <div className="sl-stat"><div className="label">手冊 MSE（CompleteEASE 定義，對照用）</div><div className="value" data-testid="sl-mse">{fmt(m?.manualMse, 6)}</div><div className="sub">n = {m?.nPoints ?? 0} · m = {m?.nParams ?? 0}</div></div>
              <div className="sl-stat"><div className="label">RMSE Ψ / Δ (°)</div><div className="value">{fmt(m?.rmsePsi, 4)} / {fmt(m?.rmseDelta, 4)}</div><div className="sub">{shown ? `${shown.status} · ${shown.iterations} 次迭代${shown.weighted ? ' · σ 加權 + soft-L1' : ''}` : '未擬合'}</div></div>
            </div>
            <table className="sl-table" style={{ marginTop: 12 }} data-testid="sl-param-table">
              <thead><tr><th>參數</th><th>單位</th><th>起點</th><th>目前值</th><th>2σ</th><th>狀態</th></tr></thead>
              <tbody>
                {(shown ? shown.params : refs.map(r => ({ ...r, start: r.value, sigma2: null as number | null, atBound: false }))).map(p => (
                  <tr key={p.id} data-testid={`sl-param-${p.label}`}>
                    <td>{p.label}</td><td>{p.unit || '—'}</td><td>{fmt(p.start, 8)}</td><td>{fmt(refs.find(r => r.id === p.id)?.value ?? p.value, 8)}</td>
                    <td>{p.fitted ? fmt(p.sigma2, 3) : '—'}</td><td>{p.fitted ? (p.atBound ? '擬合（貼邊界）' : '擬合') : '固定'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {shown?.scan && (
              <div style={{ marginTop: 10 }} data-testid="sl-scan-report">
                <div className="sl-muted" style={{ fontSize: 12 }}>
                  膜厚預掃：範圍 {shown.scan.minNm.toFixed(1)}–{shown.scan.maxNm.toFixed(1)} nm，步距 {shown.scan.stepNm.toFixed(3)} nm（{shown.scan.gridPoints} 格，掃描用 {shown.scan.wavelengthsUsed} 個波長；最後擬合用全部點），共 {shown.scan.seconds.toFixed(1)} 秒。
                </div>
                <table className="sl-table" style={{ marginTop: 4, maxWidth: 560 }}>
                  <thead><tr><th>候選起點 (nm)</th><th>掃描成本</th><th>擬合後膜厚 (nm)</th><th>擬合後成本</th></tr></thead>
                  <tbody>{shown.scan.candidates.map((c, i) => (
                    <tr key={i} style={c.fittedNm !== null && c.fittedNm === shown.scan!.bestNm ? { fontWeight: 700 } : undefined}>
                      <td>{c.startNm.toFixed(1)}</td><td>{c.scanCost.toFixed(0)}</td><td>{fmt(c.fittedNm, 7)}</td><td>{fmt(c.finalCost, 6)}</td>
                    </tr>))}</tbody>
                </table>
              </div>
            )}
            <div className="sl-muted" style={{ marginTop: 8, fontSize: 11, lineHeight: 1.6 }}>
              R² = 1 − SSE/SST（Ψ、Δ 合併；Δ 取 −90～270° 並以 ±180° 環繞殘差，永遠用未加權的度數殘差）。SE-2000 手冊 Section 2 §5（PDF 第 31 頁）只提到 coefficients of determination 與 unbiased MSE，沒有公式，此定義為推論，未與 SEA 的 R² 數值核對。
              2σ = 2·√diag(s²(JᵀJ)⁻¹)，s² = SSE/(2n − m)（推論 SEA 的 2Sigma；有 σ 的資料則用 σ 加權並經 soft-L1 轉換後的殘差計算）。手冊 MSE = 1000·√(Σ‖(N,C,S)模擬 − (N,C,S)量測‖²/(3n − m))，僅供與 CompleteEASE 對照。
            </div>
          </>;
        })()}
      </section>

      <ExportPanel state={state} onNote={note} />
    </div>
  );
}
