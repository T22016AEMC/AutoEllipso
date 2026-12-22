import { useMemo, useState } from 'react';
import { DropZone, readTexts } from './DropZone';
import { AccuracyBanner, EstimateTable, NkChart, summaryLines } from './EstimateView';
import { downloadText } from './ExportPanel';
import { buildEstimateEFit, estimateFileName, estimateNkFileName, EstimateKind, pointsWithoutThickness } from './estimateExport';
import { buildNkCsv, nkGrid } from './exportSea';
import { classifyFile, FILE_KIND_LABEL, wrongFileMessage } from './fileImport';
import { estimateSites, EstimateRow, estimatorOptionsFor, fileDifferences, Material, materialAccuracy, rowsFromEfit } from './material';
import { MaterialSetForm } from './MaterialSetForm';
import { SeaFitFile } from './seaImport';

type Note = { kind: 'info' | 'warn' | 'error'; text: string };
interface Props { materials: Material[]; activeId: string | null; onActive: (id: string) => void; onChange: (next: Material[], activeId?: string) => void }

/**
 * 前 → 後: ① material, ② the 「前」 file, ③ the estimated 「後」 (table, n/k chart and the two downloads beside them).
 * With no material yet, step ① is the 「建立第一個材料」 form itself.
 */
export default function BeforeAfterTab({ materials, activeId, onActive, onChange }: Props) {
  const material = materials.find(m => m.id === activeId) ?? null;
  const [view, setView] = useState<'estimate' | 'after'>('estimate');
  const [creating, setCreating] = useState(false);
  const [pre, setPre] = useState<{ name: string; file: SeaFitFile } | null>(null);
  const [after, setAfter] = useState<{ name: string; file: SeaFitFile } | null>(null);
  const [selected, setSelected] = useState(0);
  const [notes, setNotes] = useState<Note[]>([]);
  const note = (kind: Note['kind'], text: string) => setNotes(p => [...p.slice(-5), { kind, text }]);

  const acc = useMemo(() => (material ? materialAccuracy(material) : null), [material]);
  const differences = useMemo(() => (material && pre ? fileDifferences(material, pre.file.sites) : []), [material, pre]);
  const estimate = useMemo(() => {
    if (view !== 'estimate' || !material || !pre || !acc || differences.length) return null;
    try { return estimateSites(material, pre.file.sites, estimatorOptionsFor(material, acc)); } catch (e) { return { rows: [] as EstimateRow[], skipped: [], error: e instanceof Error ? e.message : String(e) }; }
  }, [view, material, pre, acc, differences]);
  const rows: EstimateRow[] = view === 'estimate' ? estimate?.rows ?? [] : after ? rowsFromEfit(null, after.file) : [];
  const row = rows.find(r => r.no === selected) ?? rows[0];

  const onFile = async (files: File[]) => {
    const [t] = await readTexts(files.slice(0, 1));
    if (!t) return;
    const want = view === 'estimate' ? 'prefit' : 'efit';
    const c = classifyFile(t.name, t.text);
    const wrong = wrongFileMessage(c, want);
    if (wrong) { note('error', `「${t.name}」：${wrong}`); return; }
    if (!c.sea) { note('error', `「${t.name}」（${FILE_KIND_LABEL[c.kind]}）讀取失敗：${c.seaError}`); return; }
    setSelected(0); setNotes([]);
    if (want === 'prefit') {
      setPre({ name: t.name, file: c.sea });
      if (c.sea.sites.some(s => s.warnings.length)) note('warn', '前的 AOI Shift 接近 1°，可能卡在上限，不是有效結果（換算只用它當輸入）。');
    } else setAfter({ name: t.name, file: c.sea });
  };

  const exportEfit = (kind: EstimateKind) => {
    if (!material) return;
    try {
      const r = buildEstimateEFit(rows, kind, material);
      const name = estimateFileName(kind, material.name);
      downloadText(name, r.text);
      note('info', `已下載 ${name}（${r.written.length} 點）。這是${kind === 'estimate' ? '由材料資料換算的值' : '機台的擬合值'}。${r.thicknessAverageOnly ? '有點未計算膜厚，統計列的膜厚只輸出 Average。' : ''}`);
    } catch (e) { note('error', `下載失敗：${e instanceof Error ? e.message : String(e)}`); }
  };
  const exportNk = () => {
    if (!row) return;
    const text = buildNkCsv(row.params, nkGrid(null));
    const kind: EstimateKind = row.status === 'machine' ? 'machine' : 'estimate';
    const name = view === 'after' ? `${after?.name.replace(/\.csv$/i, '') ?? 'E-FIT'}-site${row.no}-E-FIT-NK_後.csv` : estimateNkFileName(kind, material?.name ?? '材料', row.no);
    downloadText(name, text);
    note('info', `已下載 ${name}（947 點；點 ${row.no}${view === 'estimate' && row.status !== 'machine' ? '；Lorentz[2] E0、Γ、Eps_inf 為材料平均' : ''}）。`);
  };

  const lines = view === 'estimate' ? summaryLines(rows) : [];
  const missing = view === 'estimate' ? pointsWithoutThickness(rows) : 0;
  const hasEstimated = rows.some(r => r.status === 'estimated'), hasMachine = rows.some(r => r.status === 'machine');
  const showCreate = materials.length === 0 || creating;
  const errors = notes.filter(n => n.kind === 'error');

  return (
    <div data-testid="sl-ba-tab">
      <section className="sl-card" aria-label="前到後">
        {view === 'estimate' ? (
          <>
            <div className="sl-step" data-testid="sl-ba-step1">
              <span className="sl-step-no">1</span>
              <div>
                <div className="sl-step-title">{materials.length === 0 ? '建立第一個材料' : '選材料'}</div>
                {materials.length > 0 && (
                  <div className="sl-buttons">
                    <select aria-label="材料" value={material?.id ?? ''} onChange={e => { onActive(e.target.value); setCreating(false); }} data-testid="sl-ba-material">
                      {materials.map(m => <option key={m.id} value={m.id}>{m.name}（{m.sets.length} 組，{m.sets.reduce((s, x) => s + x.points.length, 0)} 點）</option>)}
                    </select>
                    {!creating && <button id="sl-ba-new-material" onClick={() => setCreating(true)}>新材料</button>}
                    {material && acc && !creating && <span className="sl-muted" style={{ fontSize: 11 }}>{acc.sheets ? `換片 RMSE ${acc.sheets.rmse.toFixed(1)} nm` : acc.point ? `留一點法 RMSE ${acc.point.rmse.toFixed(1)} nm` : ''}</span>}
                  </div>
                )}
                {showCreate && (
                  <div style={{ marginTop: materials.length ? 8 : 0 }}>
                    <MaterialSetForm target={null} materials={materials} onChange={onChange} testId="sl-ba-create"
                      onDone={msg => { setCreating(false); note('info', msg); }} onCancel={materials.length ? () => setCreating(false) : undefined} />
                  </div>
                )}
              </div>
            </div>
            <div className="sl-step" data-testid="sl-ba-step2">
              <span className="sl-step-no">2</span>
              <div>
                <div className="sl-step-title">匯入「前」</div>
                <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                  <div style={{ flex: 1 }}>
                    <DropZone testId="sl-ba-drop-pre" accept=".csv,.txt" disabled={!material} compact onFiles={f => void onFile(f)}
                      title={material ? '拖放「前」到這裡，或點選' : '先完成第 1 步'} hint="機台匯出的「前」CSV（含 Thickness [nm]、Goodness Of Fit 欄）" />
                  </div>
                  <button className="sl-linkbtn" id="sl-ba-after-only" onClick={() => { setView('after'); setSelected(0); setNotes([]); }}>只看「後」的每點 n/k</button>
                </div>
                {pre && <div className="sl-muted" style={{ marginTop: 4 }}>「前」：{pre.name}（{pre.file.sites.length} 點）</div>}
              </div>
            </div>
          </>
        ) : (
          <div className="sl-step">
            <span className="sl-step-no">1</span>
            <div>
              <div className="sl-step-title">只看「後」的每點 n/k <button className="sl-linkbtn" id="sl-ba-back" onClick={() => { setView('estimate'); setSelected(0); setNotes([]); }}>← 回到從「前」換算</button></div>
              <DropZone testId="sl-ba-drop-after" accept=".csv,.txt" compact onFiles={f => void onFile(f)} title="拖放「後」到這裡，或點選" hint="SEA 的 -E-FIT.csv；數值全是檔案裡的，不換算" />
              {after && <div className="sl-muted" style={{ marginTop: 4 }}>「後」：{after.name}（{after.file.sites.length} 點）</div>}
            </div>
          </div>
        )}
        {differences.length > 0 && (
          <div className="sl-errbox" data-testid="sl-ba-reject">
            這份「前」與材料「{material?.name}」不一致，已拒絕換算（是不是選錯材料？）：
            <ul>{differences.slice(0, 6).map((d, i) => <li key={i}>{d}</li>)}</ul>
          </div>
        )}
        {estimate && 'error' in estimate && <div className="sl-errbox">{(estimate as { error: string }).error}</div>}
        {errors.map((n, i) => <div key={i} className="sl-errbox" role="alert">{n.text}</div>)}
      </section>

      {rows.length > 0 && (
        <section className="sl-card" aria-label="結果" style={{ marginTop: 12 }} data-testid="sl-ba-results">
          <div className="sl-result-head">
            <span className="sl-step-no">3</span>
            <h2>結果{view === 'estimate' ? '（換算的「後」）' : '（「後」）'}</h2>
            <span style={{ flex: 1 }} />
            {view === 'estimate' && <button id="sl-ba-export-efit" className="primary" disabled={!hasEstimated} onClick={() => exportEfit('estimate')} title="換算的 E-FIT（超出範圍的點不輸出）">下載 E-FIT</button>}
            {view === 'estimate' && hasMachine && <button id="sl-ba-export-machine" onClick={() => exportEfit('machine')}>下載 E-FIT（機台擬合）</button>}
            <button id="sl-ba-export-nk" className={view === 'after' ? 'primary' : undefined} disabled={!row} onClick={exportNk} title={row ? `點 ${row.no} 的 n/k` : undefined}>下載 E-FIT-NK（點 {row?.no ?? '—'}）</button>
          </div>
          {view === 'estimate' && <div className="sl-muted" data-testid="sl-ba-basis" style={{ fontSize: 12, marginBottom: 4 }}>由材料資料換算，± 為誤差範圍{rows.some(r => r.inMaterial) ? '；已排除自己再換算' : ''}</div>}
          {view === 'estimate' && material && acc && <div style={{ marginBottom: 6 }}><AccuracyBanner acc={acc} name={material.name} compact /></div>}
          {view === 'estimate' && missing > 0 && <div className="sl-st-warn" data-testid="sl-ba-no-uniformity">有 {missing} 點未計算，不提供均勻性</div>}
          <div className="sl-ba-grid">
            <div style={{ minWidth: 0 }}><EstimateTable rows={rows} view={view} selected={row?.no ?? 0} onSelect={setSelected} /></div>
            <div style={{ minWidth: 0 }}><NkChart row={row} /></div>
          </div>
          <details style={{ marginTop: 8 }} data-testid="sl-ba-details">
            <summary>詳細資訊</summary>
            <ul className="sl-notes" role="status" aria-label="訊息">
              {lines.map((l, i) => <li key={`s${i}`} className={l.startsWith('超出') ? 'warn' : undefined}>{l}</li>)}
              {view === 'estimate' && hasMachine && <li>Goodness Of Fit &gt; 0.9 的點是機台已擬合的結果，直接使用檔案的數值，不換算。</li>}
              {estimate && estimate.skipped.length > 0 && <li className="warn">略過 {estimate.skipped.length} 點（缺少必要欄位）。</li>}
              {notes.filter(n => n.kind !== 'error').map((n, i) => <li key={i} className={n.kind === 'info' ? undefined : n.kind}>{n.text}</li>)}
            </ul>
            {view === 'estimate' && <div className="sl-muted" style={{ marginTop: 6, fontSize: 11 }}>n/k：Lorentz[2] 的 E0、Γ 與 Eps_inf 是材料所有「後」的平均，不是該點的值；膜厚誤差是 95% 預測區間，且不小於留一法 RMSE 的 2 倍。</div>}
          </details>
        </section>
      )}
      {rows.length === 0 && notes.some(n => n.kind !== 'error') && (
        <ul className="sl-notes" role="status">{notes.filter(n => n.kind !== 'error').map((n, i) => <li key={i} className={n.kind === 'info' ? undefined : n.kind}>{n.text}</li>)}</ul>
      )}
    </div>
  );
}
