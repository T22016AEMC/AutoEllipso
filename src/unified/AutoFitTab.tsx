/**
 * 「自動擬合」: ① drop Ψ/Δ → ② settings (target model, layer structure) and fit → ③ result and downloads.
 * Default (自動, one film, no expected thickness): the same fit as before. Settings stay for the session and survive a file change.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { DropZone } from '../semilab/DropZone';
import { NumInput } from '../semilab/NumInput';
import { ChartSeries, SemilabChart } from '../semilab/SemilabChart';
import { describeColumns, PsiColumns } from '../semilab/fileImport';
import { AutofitStopped, startAutofit } from '../autofit/client';
import { describeSite, DEFAULT_AOI, importBytes, ImportNeedsMapping, ImportOk, withAoi } from '../autofit/importData';
import { download, efitLayerTag, efitNkCsv, nkCsv, nkCurve, peaksByHeight, psiDeltaCsv, solutionView, summaryText, UNDETERMINED_FILE_SUFFIX, unusableReason, UNUSABLE_NO_SEA } from '../autofit/exports';
import { seToCsv } from '../autofit/seFile';
import { AutofitOptions, AutofitResult, DEFAULT_OPTIONS, SubstrateSpec } from '../autofit/types';
import { defaultSetup, FitSetup, layerProblem, layerSpecs, loadSession, OSC_KIND_LABEL, saveSession, Setup, structureText, targetApplies } from './FitSetup';
import { parseCsv, toNumber } from '../semilab/csv';

interface SiteRun { label: string; status: 'waiting' | 'running' | 'done' | 'error' | 'stopped'; result?: AutofitResult; error?: string; stage?: string; workerMs?: number }
const COLORS = ['#0f766e', '#2563eb', '#c2410c', '#7c3aed', '#be123c', '#4d7c0f'];
const fmt = (v: number, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '—');
const baseName = (name: string) => name.replace(/\.[^.]+$/, '');

export default function AutoFitTab() {
  const [file, setFile] = useState<{ name: string; buf: ArrayBuffer } | null>(null);
  const [data, setData] = useState<ImportOk | null>(null);
  const [mapping, setMapping] = useState<ImportNeedsMapping | null>(null);
  const [cols, setCols] = useState<PsiColumns | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [aoi, setAoi] = useState(DEFAULT_AOI);
  const [session] = useState(loadSession);
  const [opt, setOpt] = useState<AutofitOptions>(session.opt);
  const [setup, setSetupState] = useState<Setup>(session.setup);
  const [useAngles, setUseAngles] = useState<number[] | null>(null);
  const [runs, setRuns] = useState<SiteRun[]>([]);
  const [selected, setSelected] = useState(0);
  const [busy, setBusy] = useState(false);
  const [optChanged, setOptChanged] = useState(false);
  const stopRef = useRef<{ stop: () => void; stopped: boolean } | null>(null);

  useEffect(() => saveSession(opt, setup), [opt, setup]);
  const sites = useMemo(() => (data ? (data.needsAoi ? withAoi(data.sites, aoi) : data.sites) : []), [data, aoi]);
  const info = useMemo(() => (sites.length ? describeSite(sites[0].points) : null), [sites]);

  const load = (name: string, buf: ArrayBuffer, columns?: PsiColumns) => {
    setError(null); setRuns([]); setSelected(0); setMapping(null); setData(null); setUseAngles(null); setOptChanged(false);
    try {
      const r = importBytes(name, buf, columns);
      if (r.status === 'needsMapping') { setMapping(r); setCols({ x: r.partial.x ?? 0, unit: r.partial.unit ?? 'nm', psi: r.partial.psi ?? 1, delta: r.partial.delta ?? 2, aoi: r.partial.aoi ?? null, site: r.partial.site ?? null }); return; }
      setData(r);
      setRuns(r.sites.map(s => ({ label: s.label, status: 'waiting' })));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const onFiles = async (files: File[]) => {
    const f = files[0];
    const buf = await f.arrayBuffer();
    setFile({ name: f.name, buf });
    load(f.name, buf);
  };
  const setOption = <K extends keyof AutofitOptions>(k: K, v: AutofitOptions[K]) => { setOpt(o => ({ ...o, [k]: v })); if (runs.some(r => r.result)) setOptChanged(true); };
  const setSetup = (s: Setup) => { setSetupState(s); if (runs.some(r => r.result)) setOptChanged(true); };
  const resetAll = () => { setOpt(DEFAULT_OPTIONS); setSetupState(defaultSetup()); setUseAngles(null); if (runs.some(r => r.result)) setOptChanged(true); };
  const problem = layerProblem(setup);

  const fit = async () => {
    if (!sites.length || problem) return;
    setBusy(true); setOptChanged(false);
    const ctl = { stop: () => {}, stopped: false };
    stopRef.current = ctl;
    const options: AutofitOptions = { ...opt, aois: useAngles && info && useAngles.length < info.angles.length ? useAngles : null,
      targetModel: targetApplies(setup) ? setup.target : 'auto', genosc: setup.genosc, layers: layerSpecs(setup) };
    const next: SiteRun[] = sites.map(s => ({ label: s.label, status: 'waiting' }));
    setRuns(next.map(x => ({ ...x })));
    for (let i = 0; i < sites.length; i++) {
      if (ctl.stopped) { next[i].status = 'stopped'; continue; }
      next[i].status = 'running'; setRuns(next.map(x => ({ ...x })));
      const job = startAutofit(sites[i].points, options, p => { next[i].stage = p.stage; setRuns(next.map(x => ({ ...x }))); });
      ctl.stop = job.stop;
      try {
        const { result, workerMs } = await job.promise;
        next[i] = { ...next[i], status: 'done', result, workerMs };
        if (i === 0 || !next[selected]?.result) setSelected(i);
      } catch (e) {
        next[i] = { ...next[i], status: e instanceof AutofitStopped ? 'stopped' : 'error', error: e instanceof Error ? e.message : String(e) };
      }
      setRuns(next.map(x => ({ ...x })));
    }
    setBusy(false); stopRef.current = null;
  };
  const stop = () => { const c = stopRef.current; if (c) { c.stopped = true; c.stop(); } };

  const cur = runs[selected]?.result ?? null;
  const multi = sites.length > 1;
  const name = file ? baseName(file.name) : 'autofit';
  const siteTag = multi ? `-${selected + 1}` : '';

  return (
    <div className="uf-auto">
      <section className="sl-card" aria-label="自動擬合">
        <div className="sl-steps2">
          <div className="sl-step" data-testid="af-step1">
            <span className="sl-step-no">1</span>
            <div>
              <div className="sl-step-title">匯入 Ψ/Δ</div>
              <DropZone title="拖放 Ψ/Δ 檔到這裡，或點選" hint="CompleteEASE .SE、直式 CSV（波長、AOI、Ψ、Δ）、橫式 CSV（Psi 65.00、Delta 65.00…）；nm、µm 或 eV" testId="af-drop"
                accept=".se,.SE,.csv,.txt,.dat" disabled={busy} onFiles={onFiles} />
              {data && info && <div className="uf-fileinfo" data-testid="af-fileinfo">
                <b>{data.fileName}</b>：{data.format === 'se' ? 'CompleteEASE .SE' : data.format === 'horizontal' ? '橫式表格' : '直式表格'}；
                {multi ? `${sites.length} 點；` : ''}角度 {info.angles.length ? info.angles.map(a => `${a}°`).join('、') : '—'}；波長 {fmt(info.minNm, 1)}–{fmt(info.maxNm, 1)} nm；{info.count} 筆{multi ? '（第 1 點）' : ''}
                {data.se && <> ；量測時間 <span data-testid="af-se-time">{data.se.measuredAt ?? '（檔內沒有）'}</span>
                  <button className="sl-linkbtn" style={{ marginLeft: 8 }} data-testid="af-se-csv" onClick={() => download(`${name}_Psi_Delta.csv`, seToCsv(data.se!))}>Ψ/Δ 另存 CSV</button></>}
                {data.needsAoi && <div style={{ marginTop: 4 }}><label>檔內沒有入射角，使用 <NumInput label="入射角 (°)" value={aoi} onCommit={v => { if (v > 0 && v < 90) setAoi(v); }} width={60} /> °</label></div>}
                {data.notes.length > 0 && <ul className="sl-notes">{data.notes.map((n, i) => <li key={i} className="sl-muted">{n}</li>)}</ul>}
              </div>}
              {mapping && cols && <ColumnMapper m={mapping} cols={cols} setCols={setCols} onUse={() => file && load(file.name, file.buf, cols)} />}
              {error && <div className="sl-errbox" role="alert" data-testid="af-error">{error}</div>}
            </div>
          </div>
          <div className="sl-step" data-testid="af-step2">
            <span className="sl-step-no">2</span>
            <div>
              <div className="sl-step-title">設定與擬合</div>
              <FitSetup setup={setup} onChange={setSetup} opt={opt} disabled={busy} />
              <div className="sl-buttons" style={{ marginTop: 6 }}>
                <button className="primary" data-testid="af-fit" disabled={!sites.length || busy || !!problem} onClick={fit}>擬合{multi ? `（${sites.length} 點）` : ''}</button>
                <button data-testid="af-stop" disabled={!busy} onClick={stop}>停止</button>
                <button data-testid="af-reset" disabled={busy} onClick={resetAll} title="目標模型、層結構與進階設定都回到預設">恢復預設</button>
                <span className="sl-muted" data-testid="af-progress" role="status">{busy ? progressText(runs) : !sites.length ? '先匯入 Ψ/Δ 檔' : runs.some(r => r.status === 'done') ? `完成 ${runs.filter(r => r.status === 'done').length}／${runs.length} 點` : `結構：${structureText(layerSpecs(setup), opt)}`}</span>
              </div>
              {optChanged && <div className="sl-muted" style={{ color: 'var(--warn)', marginTop: 4 }}>設定已變更，下方結果是舊設定的，請重新擬合。</div>}
              <Advanced opt={opt} setOption={setOption} angles={info?.angles ?? []} useAngles={useAngles} setUseAngles={a => { setUseAngles(a); if (runs.some(r => r.result)) setOptChanged(true); }} disabled={busy} />
            </div>
          </div>
        </div>
      </section>

      {(multi || runs.some(r => r.status === 'error')) && runs.length > 0 && <section className="sl-card" style={{ marginTop: 12 }} aria-label="各點">
        <h2>各點結果</h2>
        <div className="sl-scroll" style={{ maxHeight: 260 }}>
          <table className="sl-table sl-sites-table" data-testid="af-sites"><thead><tr><th>#</th><th>點</th><th>膜厚 (nm)</th><th>MSE</th><th>k 峰</th><th>狀態</th></tr></thead>
            <tbody>{runs.map((r, i) => <tr key={i} className={i === selected ? 'sl-row-active' : ''} onClick={() => r.result && setSelected(i)} style={{ cursor: r.result ? 'pointer' : undefined }}>
              <td>{i + 1}</td><td>{r.label}</td>
              <td>{r.result ? (r.result.thicknessUndetermined ? '無法決定' : r.result.stack ? `${r.result.stack.solutions[0].layers.map(l => fmt(l.thicknessNm)).join(' / ')}${r.result.stack.nonUnique ? '（候選）' : ''}` : fmt(r.result.thicknessNm)) : ''}</td>
              <td>{r.result ? fmt(r.result.mse) : ''}</td>
              <td>{r.result && peaksByHeight(r.result.peaks).map((p, j) => `${j === 0 ? '主峰 ' : ''}${fmt(p.wavelengthNm, 1)}/${fmt(p.k, 3)}`).join('　')}</td>
              <td className={r.status === 'error' || r.result?.warnings.length ? 'sl-st-warn' : ''}>{r.status === 'done' ? (r.result!.warnings.length ? `⚠ ${r.result!.warnings.length} 個警示` : '完成') : r.status === 'running' ? `擬合中：${r.stage ?? ''}` : r.status === 'waiting' ? '等待' : r.status === 'stopped' ? '已停止' : r.error}</td>
            </tr>)}</tbody></table>
        </div>
      </section>}

      {cur && <Result key={`${selected}-${cur.seconds}`} r={cur} label={runs[selected].label} onDownload={(kind, sol) => {
        const src = { fileName: data?.fileName ?? '', site: runs[selected].label, measuredAt: data?.se?.measuredAt ?? null };
        const view = solutionView(cur, sol), bad = unusableReason(cur);
        // not usable (undetermined, not unique, on the user's range boundary): marked file names, a note in each CSV, no SEA file
        const sfx = bad ? UNDETERMINED_FILE_SUFFIX : '', solTag = cur.stack?.nonUnique ? `_候選${sol + 1}` : '';
        if (kind === 'nk') download(`${name}${siteTag}${solTag}_nk${sfx}.csv`, nkCsv(view, cur.stack?.solutions[sol]));
        if (kind === 'psi') download(`${name}${siteTag}${solTag}_Psi_Delta_fit${sfx}.csv`, psiDeltaCsv(view));
        if (kind === 'efitnk' && !bad) download(`${name}${siteTag}${efitLayerTag(cur)?.file ?? ''}-E-FIT-NK.csv`, efitNkCsv(view), 'text/csv', false);
        if (kind === 'summary') download(`${name}${siteTag}${solTag}_summary${sfx}.txt`, summaryText(view, src, sol), 'text/plain');
      }} />}
    </div>
  );
}

function progressText(runs: SiteRun[]): string {
  const i = runs.findIndex(r => r.status === 'running');
  if (i < 0) return '準備中…';
  return `${runs.length > 1 ? `第 ${i + 1}／${runs.length} 點：` : ''}${runs[i].stage ?? '開始'}…`;
}

function Advanced({ opt, setOption, angles, useAngles, setUseAngles, disabled }: {
  opt: AutofitOptions; setOption: <K extends keyof AutofitOptions>(k: K, v: AutofitOptions[K]) => void;
  angles: number[]; useAngles: number[] | null; setUseAngles: (a: number[] | null) => void; disabled: boolean;
}) {
  const [subErr, setSubErr] = useState<string | null>(null);
  const on = useAngles ?? angles;
  const loadSubstrate = async (files: File[]) => {
    setSubErr(null);
    try {
      const f = files[0], rows = parseCsv(await f.text()).map(r => r.map(toNumber)).filter(r => r.length >= 3 && r.slice(0, 3).every(Number.isFinite));
      if (rows.length < 5) throw new Error('需要至少 5 列「波長 (nm)、n、k」。');
      const s: SubstrateSpec = { kind: 'nk', name: f.name, wavelengthNm: rows.map(r => r[0]), n: rows.map(r => r[1]), k: rows.map(r => r[2]) };
      setOption('substrate', s);
    } catch (e) { setSubErr(e instanceof Error ? e.message : String(e)); }
  };
  return (
    <details className="uf-advanced" data-testid="af-advanced" style={{ marginTop: 8 }}>
      <summary>進階設定</summary>
      <fieldset disabled={disabled} style={{ border: 0, padding: 0, margin: '6px 0 0' }}>
        <div className="sl-fields">
          <label>透明區 ≥ <NumInput label="透明區起點 (nm)" value={opt.transparentMinNm} onCommit={v => v > 0 && setOption('transparentMinNm', v)} width={60} /> nm</label>
          <label>擬合波長 <NumInput label="擬合波長下限 (nm)" value={opt.fitMinNm ?? NaN} onCommit={v => setOption('fitMinNm', v > 0 ? v : null)} width={60} />–<NumInput label="擬合波長上限 (nm)" value={opt.fitMaxNm ?? NaN} onCommit={v => setOption('fitMaxNm', v > 0 ? v : null)} width={60} /> nm（0＝不限）</label>
          <label>節點間距 <select aria-label="節點間距" value={opt.nodeSpacingEv ?? ''} onChange={e => setOption('nodeSpacingEv', e.target.value ? Number(e.target.value) : null)}>
            <option value="">自動（0.05、0.07、0.1 eV 取 MSE 最低）</option>{[0.03, 0.05, 0.07, 0.1, 0.15].map(v => <option key={v} value={v}>{v} eV</option>)}</select></label>
          <label><input type="checkbox" aria-label="擬合 AOI shift" checked={opt.fitAoiShift} onChange={e => setOption('fitAoiShift', e.target.checked)} /> 擬合 AOI shift</label>
          <label>膜厚掃描 <NumInput label="膜厚下限 (nm)" value={opt.thicknessMinNm} onCommit={v => v > 0 && setOption('thicknessMinNm', v)} width={50} />–<NumInput label="膜厚上限 (nm)" value={opt.thicknessMaxNm} onCommit={v => v > opt.thicknessMinNm && setOption('thicknessMaxNm', v)} width={60} /> nm</label>
          <span className="sl-muted" style={{ fontSize: 11 }}>已知膜厚：在上方層結構填預計膜厚、容許 ± 填 0。</span>
          <label>氧化層 SiO2 <NumInput label="氧化層 (nm)" value={opt.oxideNm} onCommit={v => v >= 0 && setOption('oxideNm', v)} width={50} /> nm（0＝不加，固定不擬合）
            <span className="sl-muted" data-testid="af-oxide-note" style={{ display: 'block', fontSize: 11, marginTop: 2 }}>預設 0。若實際有氧化層而未填，膜厚會偏大約氧化層的厚度，且 MSE 不一定看得出來。</span></label>
        </div>
        {angles.length > 1 && <div className="sl-fields" style={{ marginTop: 6 }}>使用的角度：
          {angles.map(a => <label key={a}><input type="checkbox" aria-label={`使用 ${a}°`} checked={on.includes(a)} onChange={e => { const n = e.target.checked ? [...on, a].sort((x, y) => x - y) : on.filter(x => x !== a); if (n.length) setUseAngles(n.length === angles.length ? null : n); }} /> {a}°</label>)}</div>}
        <div className="sl-fields" style={{ marginTop: 6 }}>基板：<b>{opt.substrate.kind === 'si' ? 'Si-final（程式內建）' : `n/k 檔「${opt.substrate.name}」`}</b>
          {opt.substrate.kind !== 'si' && <button onClick={() => setOption('substrate', { kind: 'si' })}>改回 Si-final</button>}
          <span style={{ minWidth: 260 }}><DropZone compact title="匯入基板 n/k 檔" hint="CSV：波長 (nm)、n、k" testId="af-substrate" accept=".csv,.txt" onFiles={loadSubstrate} /></span>
          {subErr && <span className="sl-st-error">{subErr}</span>}</div>
        <div className="sl-muted" style={{ fontSize: 11, marginTop: 4 }}>不會加入任何壓低 k 或偏好 k = 0 的項目。</div>
      </fieldset>
    </details>
  );
}

function ColumnMapper({ m, cols, setCols, onUse }: { m: ImportNeedsMapping; cols: PsiColumns; setCols: (c: PsiColumns) => void; onUse: () => void }) {
  const opts = Array.from({ length: m.columnCount }, (_, i) => <option key={i} value={i}>第 {i + 1} 欄{m.header[i] ? `「${m.header[i]}」` : ''}</option>);
  const sel = (label: string, v: number | null, f: (x: number | null) => void, optional = false) => (
    <label>{label} <select aria-label={label} value={v ?? ''} onChange={e => f(e.target.value === '' ? null : Number(e.target.value))}>{optional && <option value="">無</option>}{opts}</select></label>);
  return (
    <div className="sl-warnbox" style={{ fontWeight: 400, marginTop: 6 }} data-testid="af-mapping">
      <div style={{ fontWeight: 700 }}>{m.reason}</div>
      <div className="sl-scroll" style={{ maxHeight: 120, margin: '6px 0', background: '#fff' }}><table className="sl-table sl-map-table"><tbody>{m.preview.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody></table></div>
      <div className="sl-fields">
        {sel('波長／能量', cols.x, x => setCols({ ...cols, x: x ?? 0 }))}
        <label>單位 <select aria-label="單位" value={cols.unit} onChange={e => setCols({ ...cols, unit: e.target.value as PsiColumns['unit'] })}><option value="nm">nm</option><option value="um">µm</option><option value="eV">eV</option></select></label>
        {sel('Ψ', cols.psi, x => setCols({ ...cols, psi: x ?? 0 }))}
        {sel('Δ', cols.delta, x => setCols({ ...cols, delta: x ?? 0 }))}
        {sel('AOI', cols.aoi, x => setCols({ ...cols, aoi: x }), true)}
        {sel('site', cols.site, x => setCols({ ...cols, site: x }), true)}
        <button className="primary" data-testid="af-mapping-use" onClick={onUse}>使用這些欄位</button>
      </div>
      <div className="sl-muted" style={{ fontSize: 11, marginTop: 4 }}>{describeColumns(cols, m.header)}</div>
    </div>
  );
}

function Result({ r: full, label, onDownload }: { r: AutofitResult; label: string; onDownload: (k: 'nk' | 'psi' | 'efitnk' | 'summary', sol: number) => void }) {
  const st = full.stack;
  const [sol, setSol] = useState(0);
  const [layerShown, setLayerShown] = useState(st?.mainLayer ?? 0);
  const r = solutionView(full, sol);
  const angles = [...new Set(r.points.map(p => p.aoiDeg))].sort((a, b) => a - b);
  const xd: [number, number] = [r.wavelengthNm[0], r.wavelengthNm[r.wavelengthNm.length - 1]];
  const series = (key: 'psi' | 'delta'): ChartSeries[] => angles.flatMap((a, i) => {
    const pts = r.points.filter(p => p.aoiDeg === a).sort((x, y) => x.wavelengthNm - y.wavelengthNm);
    const c = COLORS[i % COLORS.length];
    return [
      { name: `${a}° 量測`, color: c, kind: 'points' as const, x: pts.map(p => p.wavelengthNm), y: pts.map(p => (key === 'psi' ? p.psiExp : p.deltaExp)) },
      { name: `${a}° 計算`, color: c, kind: 'line' as const, x: pts.map(p => p.wavelengthNm), y: pts.map(p => (key === 'psi' ? p.psiCalc : p.deltaCalc)), dash: '5 3' },
    ];
  });
  const shownLayer = st ? st.solutions[sol].layers[layerShown] : null;
  const nk = shownLayer ? { w: r.wavelengthNm, n: shownLayer.n, k: shownLayer.k } : nkCurve(r);
  const undetermined = r.thicknessUndetermined;
  const bad = unusableReason(full);
  const peaks = peaksByHeight(r.peaks);
  const go = r.genosc;
  const cand = st?.nonUnique ? '（候選）' : '';
  return (
    <section className="sl-card" style={{ marginTop: 12 }} aria-label="結果" data-testid="af-result">
      <div className="sl-result-head"><h2>③ 結果{label ? `：${label}` : ''}</h2>
        <div className="sl-buttons">
          <button data-testid="af-dl-nk" onClick={() => onDownload('nk', sol)}>下載 n/k</button>
          <button data-testid="af-dl-psi" onClick={() => onDownload('psi', sol)}>下載 Ψ/Δ 對照</button>
          <button data-testid="af-dl-efitnk" disabled={!!bad} aria-describedby={bad ? 'af-dl-efitnk-why' : undefined} onClick={() => onDownload('efitnk', sol)}>下載 E-FIT-NK（SEA{efitLayerTag(full) ? `，${efitLayerTag(full)!.label}` : ''}）</button>
          {bad && <span id="af-dl-efitnk-why" className="sl-muted" style={{ color: 'var(--warn)' }} data-testid="af-dl-efitnk-why">{UNUSABLE_NO_SEA[bad]}</span>}
          <button data-testid="af-dl-summary" onClick={() => onDownload('summary', sol)}>下載摘要</button>
        </div>
      </div>
      {r.warnings.length > 0 && <div data-testid="af-warnings">{r.warnings.map((w, i) => <div key={i} className="sl-warnbox" role="alert" data-code={w.code}>⚠ {w.message}{w.detail && <div style={{ fontWeight: 400, fontSize: 12 }}>{w.detail}</div>}</div>)}</div>}
      <div className="sl-cards">
        {st ? st.solutions[sol].layers.map((l, i) => <div key={i} className="sl-stat" data-testid="af-layer-thickness"><div className="label">第 {i + 1} 層 {l.name}{l.kind === 'cauchy' ? '（透明）' : l.kind === 'absorbing' ? '（有吸收）' : '（已知 n/k）'}</div>
            <div className="value" style={st.nonUnique ? { color: 'var(--warn)' } : undefined}>{fmt(l.thicknessNm, 2)} nm{cand && <span style={{ fontSize: 12 }}>{cand}</span>}</div>
            <div className="sub">{l.fixed ? '固定' : `範圍 ${fmt(l.range.lo, 1)}–${fmt(l.range.hi, 1)} nm${l.range.user ? '（你設定的）' : ''}`}</div>
            {l.cauchy && <div className="sub">A {fmt(l.cauchy.A, 4)}、B {fmt(l.cauchy.B, 5)}{l.cauchy.fitted ? '（擬合）' : '（固定）'}</div>}</div>)
          : <div className="sl-stat" data-testid="af-thickness"><div className="label">膜厚</div>
          {undetermined ? <><div className="value" style={{ color: 'var(--warn)' }}>無法決定</div><div className="sub">不可當成結果</div></>
            : <><div className="value" style={bad ? { color: 'var(--warn)' } : undefined}>{fmt(r.thicknessNm, 2)} nm</div><div className="sub">{r.thicknessFixed ? '使用者固定' : r.thicknessRange ? `預計範圍 ${fmt(r.thicknessRange.lo, 1)}–${fmt(r.thicknessRange.hi, 1)} nm${r.thicknessRange.atBound ? '，停在邊界' : ''}` : `柯西起點 ${fmt(r.cauchy?.thicknessNm ?? NaN, 1)} nm`}</div></>}</div>}
        <div className="sl-stat" data-testid="af-mse"><div className="label">MSE（手冊定義）</div><div className="value">{fmt(r.mse, 3)}</div><div className="sub">N、C、S ×1000</div></div>
        <div className="sl-stat" data-testid="af-peaks"><div className="label">k 峰（位置／高度）{st ? `：第 ${st.mainLayer + 1} 層` : ''}</div>
          {peaks.length ? <>
            <div className="value" style={{ fontSize: 15 }} data-testid="af-peak-main"><span className="sl-muted" style={{ fontSize: 11, fontWeight: 700, marginRight: 4 }}>主峰</span>{fmt(peaks[0].wavelengthNm, 1)} nm／{fmt(peaks[0].k, 4)}</div>
            {peaks.slice(1).map((p, i) => <div key={i} className="sub" data-testid="af-peak-other">{fmt(p.wavelengthNm, 1)} nm／{fmt(p.k, 4)}</div>)}
          </> : <div className="value">無</div>}</div>
        {r.options.fitAoiShift && <div className="sl-stat"><div className="label">AOI shift</div><div className="value">{fmt(r.aoiShiftDeg, 3)}°</div></div>}
        {go && <div className="sl-stat" data-testid="af-genosc-compare"><div className="label">對照：B-spline</div><div className="sub">膜厚 {fmt(go.bspline.thicknessNm, 2)} nm</div><div className="sub">MSE {fmt(go.bspline.mse, 3)}</div>
          <div className="sub">主峰 {go.bspline.mainPeak ? `${fmt(go.bspline.mainPeak.wavelengthNm, 1)} nm／${fmt(go.bspline.mainPeak.k, 4)}` : '無'}</div></div>}
        <div className="sl-stat" data-testid="af-model"><div className="label">模型</div>
          <div className="sub">{st ? '多層（各層類型）' : go ? `Gen-Osc ${OSC_KIND_LABEL[go.kind]} ${go.count} 個${go.auto ? '（自動）' : ''}` : r.model === 'cauchy' ? '柯西（k = 0）' : '自動（B-spline）'}</div>
          {r.cauchyRangeNm && <div className="sub" data-testid="af-cauchy-range">只用 {fmt(r.cauchyRangeNm[0], 1)}–{fmt(r.cauchyRangeNm[1], 1)} nm</div>}
          {(!r.model || r.model === 'bspline' || go) && <div className="sub">節點 {r.settings?.nodeSpacingEv ?? '—'} eV／視窗 {r.settings?.windowNm ?? '—'} nm</div>}
          {r.cauchy && <div className="sub">透明區 ≥ {r.cauchy.transparentMinNm} nm</div>}
          <div className="sub">{fmt(r.seconds, 1)} s</div></div>
      </div>
      {st && st.solutions.length > 1 && <div style={{ marginTop: 10 }}>
        <div className="sl-step-title">候選解（點選查看曲線與 n/k）</div>
        <table className="sl-table" data-testid="af-candidates"><thead><tr><th>#</th>{st.solutions[0].layers.map((l, i) => <th key={i}>第 {i + 1} 層 {l.name} (nm)</th>)}<th>MSE</th><th>主峰</th></tr></thead>
          <tbody>{st.solutions.map((c, i) => { const p = peaksByHeight(c.peaks)[0]; return <tr key={i} className={i === sol ? 'sl-row-active' : ''} style={{ cursor: 'pointer' }} onClick={() => setSol(i)} data-testid="af-candidate">
            <td>{i + 1}</td>{c.layers.map((l, j) => <td key={j}>{fmt(l.thicknessNm, 2)}</td>)}<td>{fmt(c.mse, 3)}</td><td>{p ? `${fmt(p.wavelengthNm, 1)} nm／${fmt(p.k, 4)}` : '無'}</td></tr>; })}</tbody></table>
      </div>}
      {go && <div style={{ marginTop: 10 }} data-testid="af-oscillators">
        <div className="sl-step-title">振子表（{OSC_KIND_LABEL[go.kind]}）</div>
        <table className="sl-table"><thead><tr><th>#</th><th>振幅</th><th>中心能量 (eV)</th><th>寬度 (eV)</th>{go.kind === 'tauc-lorentz' && <th>Eg (eV)</th>}</tr></thead>
          <tbody>{go.oscillators.map((o, i) => <tr key={i}><td>{i + 1}</td><td>{fmt(o.amp, 4)}</td><td>{fmt(o.energyEv, 3)}</td><td>{fmt(o.widthEv, 3)}</td>{go.kind === 'tauc-lorentz' && <td>{fmt(o.egEv ?? NaN, 3)}</td>}</tr>)}</tbody></table>
        <div className="sl-muted" style={{ fontSize: 12, marginTop: 4 }}>ε∞ {fmt(go.poles.epsInf, 3)}；UV 極點 {fmt(go.poles.uvAmp, 3)} @ {fmt(go.poles.uvEnergyEv, 3)} eV；IR 極點 {fmt(go.poles.irAmp, 4)}。每加一個振子的 MSE：{go.steps.map(s => `${s.count} 個 ${fmt(s.mse, 2)}`).join('、')}</div>
      </div>}
      {r.notes.length > 0 && <ul className="sl-notes">{r.notes.map((n, i) => <li key={i} className="sl-muted">ℹ {n}</li>)}</ul>}
      {st && <div className="sl-buttons" style={{ marginTop: 8 }} role="group" aria-label="n、k 顯示哪一層">n、k 顯示：
        {st.solutions[sol].layers.map((l, i) => <button key={i} data-testid="af-nk-layer" aria-pressed={i === layerShown} className={i === layerShown ? 'primary' : ''} onClick={() => setLayerShown(i)}>第 {i + 1} 層 {l.name}</button>)}</div>}
      <div className="sl-charts3" style={{ marginTop: 10 }}>
        <SemilabChart title="Ψ（點：量測，虛線：計算）" testId="af-chart-psi" series={series('psi')} xDomain={xd} yLabel="Ψ (°)" height={260} />
        <SemilabChart title="Δ（點：量測，虛線：計算）" testId="af-chart-delta" series={series('delta')} xDomain={xd} yLabel="Δ (°)" height={260} />
        <SemilabChart title={undetermined ? 'n、k（膜厚無法決定，僅供參考）' : shownLayer ? `n、k：第 ${layerShown + 1} 層 ${shownLayer.name}${cand}` : 'n、k'} testId="af-chart-nk" xDomain={xd} yLabel="n" yRightLabel="k" height={260}
          series={[{ name: 'n', color: '#0f766e', kind: 'line', x: nk.w, y: nk.n }, { name: 'k', color: '#6d28d9', kind: 'line', x: nk.w, y: nk.k, axis: 'right' }]} />
      </div>
    </section>
  );
}
