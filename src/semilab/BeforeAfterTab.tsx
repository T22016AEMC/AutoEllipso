import { useMemo, useRef, useState } from 'react';
import { AccuracyBanner, EstimateTable, NkChart, summaryLines } from './EstimateView';
import { downloadText } from './ExportPanel';
import { buildEstimateEFit, estimateFileName, estimateNkFileName, EstimateKind, pointsWithoutThickness } from './estimateExport';
import { buildNkCsv, nkGrid } from './exportSea';
import { estimateSites, EstimateRow, estimatorOptionsFor, fileDifferences, Material, materialAccuracy, rowsFromEfit } from './material';
import { parseSeaFitCsv, SeaFitFile } from './seaImport';

type Note = { kind: 'info' | 'warn' | 'error'; text: string };
interface Props { materials: Material[]; activeId: string | null; onActive: (id: string) => void; goMaterials: () => void }

export default function BeforeAfterTab({ materials, activeId, onActive, goMaterials }: Props) {
  const material = materials.find(m => m.id === activeId) ?? null;
  const [view, setView] = useState<'estimate' | 'after'>('estimate');
  const [pre, setPre] = useState<{ name: string; file: SeaFitFile } | null>(null);
  const [after, setAfter] = useState<{ name: string; file: SeaFitFile } | null>(null);
  const [selected, setSelected] = useState(0);
  const [notes, setNotes] = useState<Note[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);
  const kindRef = useRef<'pre' | 'after'>('pre');
  const note = (kind: Note['kind'], text: string) => setNotes(p => [...p.slice(-5), { kind, text }]);

  const acc = useMemo(() => (material ? materialAccuracy(material) : null), [material]);
  const differences = useMemo(() => (material && pre ? fileDifferences(material, pre.file.sites) : []), [material, pre]);
  const estimate = useMemo(() => {
    if (view !== 'estimate' || !material || !pre || !acc || differences.length) return null;
    try { return estimateSites(material, pre.file.sites, estimatorOptionsFor(material, acc)); } catch (e) { return { rows: [] as EstimateRow[], skipped: [], error: e instanceof Error ? e.message : String(e) }; }
  }, [view, material, pre, acc, differences]);
  const rows: EstimateRow[] = view === 'estimate' ? estimate?.rows ?? [] : after ? rowsFromEfit(null, after.file) : [];
  const row = rows.find(r => r.no === selected) ?? rows[0];

  const pick = (k: 'pre' | 'after') => { kindRef.current = k; if (fileRef.current) { fileRef.current.value = ''; fileRef.current.click(); } };
  const onFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const parsed = parseSeaFitCsv(await file.text());
      if (kindRef.current === 'pre') {
        if (parsed.format !== 'prefit') throw new Error('這不是「前」（機台匯出的 prefit CSV）。E-FIT 請用「看後（E-FIT）」。');
        setPre({ name: file.name, file: parsed }); setSelected(0);
        note('info', `已匯入「前」${file.name}：${parsed.sites.length} 點。`);
        if (parsed.sites.some(s => s.warnings.length)) note('warn', '前的 AOI Shift 接近 1°，可能卡在上限，不是有效結果（換算只用它當輸入）。');
      } else {
        if (parsed.format !== 'E-FIT') throw new Error('這不是 SEA 的 E-FIT CSV。');
        setAfter({ name: file.name, file: parsed }); setSelected(0);
        note('info', `已匯入「後」${file.name}：${parsed.sites.length} 點。`);
      }
    } catch (e) { note('error', `匯入「${file.name}」失敗：${e instanceof Error ? e.message : String(e)}`); }
  };

  const exportEfit = (kind: EstimateKind) => {
    if (!material) return;
    try {
      const r = buildEstimateEFit(rows, kind, material);
      const name = estimateFileName(kind, material.name);
      downloadText(name, r.text);
      note('info', `已匯出 ${name}（${r.written.length} 點：${r.written.join('、')}）。這是${kind === 'estimate' ? '由材料資料換算的值' : '機台的擬合值'}。${r.thicknessAverageOnly ? '有點未計算膜厚，統計列的膜厚只輸出 Average。' : ''}`);
    } catch (e) { note('error', `匯出失敗：${e instanceof Error ? e.message : String(e)}`); }
  };
  const exportNk = () => {
    if (!row) return;
    const text = buildNkCsv(row.params, nkGrid(null));
    const kind: EstimateKind = row.status === 'machine' ? 'machine' : 'estimate';
    const name = view === 'after' ? `${after?.name.replace(/\.csv$/i, '') ?? 'E-FIT'}-site${row.no}-E-FIT-NK_後.csv` : estimateNkFileName(kind, material?.name ?? '材料', row.no);
    downloadText(name, text);
    note('info', `已匯出 ${name}（947 點；點 ${row.no}${view === 'estimate' && row.status !== 'machine' ? '；Lorentz[2] E0、Γ、Eps_inf 為材料平均' : ''}）。`);
  };

  const lines = view === 'estimate' ? summaryLines(rows) : [];
  const missing = view === 'estimate' ? pointsWithoutThickness(rows) : 0;
  const hasEstimated = rows.some(r => r.status === 'estimated'), hasMachine = rows.some(r => r.status === 'machine');
  return (
    <div data-testid="sl-ba-tab">
      <input ref={fileRef} type="file" accept=".csv,.txt" data-testid="sl-ba-file" style={{ display: 'none' }} onChange={e => void onFile(e.target.files?.[0])} />
      <section className="sl-card" aria-label="前到後">
        <h2>前 → 後</h2>
        <div className="sl-fields" style={{ marginBottom: 10 }}>
          <label><input type="radio" name="sl-ba-view" checked={view === 'estimate'} onChange={() => { setView('estimate'); setSelected(0); }} /> 從「前」換算「後」</label>
          <label><input type="radio" name="sl-ba-view" checked={view === 'after'} onChange={() => { setView('after'); setSelected(0); }} /> 只看「後」（E-FIT）的每點 n/k</label>
        </div>
        {view === 'estimate' && (
          <>
            <div className="sl-buttons" data-testid="sl-ba-steps">
              <span><strong>1</strong> 材料</span>
              <select aria-label="材料" value={material?.id ?? ''} onChange={e => { onActive(e.target.value); }} data-testid="sl-ba-material">
                {materials.length === 0 && <option value="">（尚無材料）</option>}
                {materials.map(m => <option key={m.id} value={m.id}>{m.name}（{m.sets.length} 組，{m.sets.reduce((s, x) => s + x.points.length, 0)} 點）</option>)}
              </select>
              {materials.length === 0 && <button onClick={goMaterials}>到「材料」分頁建立</button>}
              <span><strong>2</strong></span>
              <button id="sl-ba-import-pre" className="primary" disabled={!material} onClick={() => pick('pre')}>匯入「前」（prefit CSV）</button>
              <span><strong>3</strong> 結果</span>
              <span><strong>4</strong></span>
              <button id="sl-ba-export-efit" disabled={!hasEstimated} onClick={() => exportEfit('estimate')} title="換算的 E-FIT（超出範圍的點不輸出）">匯出 E-FIT</button>
              {hasMachine && <button id="sl-ba-export-machine" onClick={() => exportEfit('machine')}>匯出 E-FIT（機台擬合）</button>}
              <button id="sl-ba-export-nk" disabled={!row} onClick={exportNk} title={row ? `點 ${row.no} 的 n/k` : undefined}>匯出 E-FIT-NK</button>
            </div>
            {pre && <div className="sl-muted" style={{ marginTop: 6 }}>「前」：{pre.name}（{pre.file.sites.length} 點）</div>}
          </>
        )}
        {view === 'after' && (
          <div className="sl-buttons">
            <button id="sl-ba-import-after" className="primary" onClick={() => pick('after')}>匯入「後」（E-FIT CSV）</button>
            <button id="sl-ba-export-nk" disabled={!row} onClick={exportNk} title={row ? `點 ${row.no} 的 n/k` : undefined}>匯出 E-FIT-NK</button>
            {after && <span className="sl-muted">「後」：{after.name}（{after.file.sites.length} 點）；數值全是檔案裡的，沒有換算。</span>}
          </div>
        )}
        {view === 'estimate' && material && acc && <div style={{ marginTop: 10 }}><AccuracyBanner acc={acc} name={material.name} compact /></div>}
        {view === 'estimate' && !material && <div className="sl-muted" style={{ marginTop: 10 }}>還沒有材料。到「材料」分頁用一組「前＋後」建立材料，再回到這裡匯入新的「前」。</div>}
        {differences.length > 0 && (
          <div className="sl-errbox" data-testid="sl-ba-reject">
            這份「前」與材料「{material?.name}」不一致，已拒絕換算：
            <ul>{differences.slice(0, 6).map((d, i) => <li key={i}>{d}</li>)}</ul>
          </div>
        )}
        {estimate && 'error' in estimate && <div className="sl-errbox">{(estimate as { error: string }).error}</div>}
        <ul className="sl-notes" role="status" aria-label="訊息">
          {lines.map((l, i) => <li key={`s${i}`} className={l.startsWith('超出') ? 'warn' : undefined}>{l}</li>)}
          {view === 'estimate' && missing > 0 && <li className="warn" data-testid="sl-ba-no-uniformity">有 {missing} 點未計算，不提供均勻性</li>}
          {view === 'estimate' && rows.some(r => r.status === 'machine') && <li>Goodness Of Fit &gt; 0.9 的點是機台已擬合的結果，直接使用檔案的數值，不換算。</li>}
          {estimate && estimate.skipped.length > 0 && <li className="warn">略過 {estimate.skipped.length} 點（缺少必要欄位）。</li>}
          {notes.map((n, i) => <li key={i} className={n.kind === 'info' ? undefined : n.kind}>{n.text}</li>)}
        </ul>
      </section>

      {rows.length > 0 && (
        <div className="sl-col" style={{ marginTop: 16 }}>
          <section className="sl-card" aria-label="各點結果" style={{ minWidth: 0 }}>
            <h2>各點結果{view === 'estimate' ? '（換算）' : '（後）'}</h2>
            {view === 'estimate' && <div className="sl-muted" data-testid="sl-ba-basis" style={{ fontSize: 11, marginBottom: 4 }}>由材料資料換算，± 為誤差範圍{rows.some(r => r.inMaterial) ? '；已排除自己再換算' : ''}</div>}
            <EstimateTable rows={rows} view={view} selected={row?.no ?? 0} onSelect={setSelected} />
            {view === 'estimate' && <div className="sl-muted" style={{ marginTop: 6, fontSize: 11 }}>n/k：Lorentz[2] 的 E0、Γ 與 Eps_inf 是材料所有「後」的平均，不是該點的值；膜厚誤差是 95% 預測區間，且不小於留一法 RMSE 的 2 倍。</div>}
          </section>
          <section className="sl-card" aria-label="n/k 圖" style={{ minWidth: 0 }}><NkChart row={row} /></section>
        </div>
      )}
    </div>
  );
}
