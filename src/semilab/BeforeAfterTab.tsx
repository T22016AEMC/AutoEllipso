import { useMemo, useRef, useState } from 'react';
import { materialFromJson } from './materialStore';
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
 * 膜厚校正: ① material, ② the 機台量測值（Recipe） file, ③ the estimated SEA 重新擬合值（Refit） (table, n/k chart and the two downloads beside them).
 * With no material yet, step ① is the 「建立第一個校正模型」 form itself.
 */
export default function BeforeAfterTab({ materials, activeId, onActive, onChange }: Props) {
  const material = materials.find(m => m.id === activeId) ?? null;
  const [view, setView] = useState<'estimate' | 'after'>('estimate');
  const [creating, setCreating] = useState(false);
  const [pre, setPre] = useState<{ name: string; file: SeaFitFile } | null>(null);
  const [after, setAfter] = useState<{ name: string; file: SeaFitFile } | null>(null);
  const modelInput = useRef<HTMLInputElement>(null);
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
      if (c.sea.sites.some(s => s.warnings.length)) note('warn', '機台量測值的入射角偏移（Angle Offset）接近 1°，可能卡在上限，不是有效結果（膜厚校正只用它當輸入）。');
    } else setAfter({ name: t.name, file: c.sea });
  };

  /** 匯入模型檔: a .json saved by 「匯出模型檔」 (same file format as before). */
  const importModel = async (file: File) => {
    const text = await file.text();
    const wrong = wrongFileMessage(classifyFile(file.name, text), 'materialJson');
    if (wrong) { note('error', `「${file.name}」：${wrong}`); return; }
    try {
      let m = materialFromJson(text);
      const taken = new Set(materials.map(x => x.name));
      if (taken.has(m.name)) { let i = 2; while (taken.has(`${m.name} (${i})`)) i++; m = { ...m, name: `${m.name} (${i})` }; }
      onChange([...materials, m], m.id);
      note('info', `已匯入校正模型「${m.name}」（${m.sets.length} 個校正樣品）。`);
    } catch (e) { note('error', `匯入模型檔失敗：${e instanceof Error ? e.message : String(e)}`); }
  };

  const exportEfit = (kind: EstimateKind) => {
    if (!material) return;
    try {
      const r = buildEstimateEFit(rows, kind, material);
      const name = estimateFileName(kind, material.name);
      downloadText(name, r.text);
      note('info', `已下載 ${name}（${r.written.length} 點）。這是${kind === 'estimate' ? '由校正模型校正的值' : '機台的擬合值'}。${r.thicknessAverageOnly ? '有點未計算膜厚，統計列的膜厚只輸出 Average。' : ''}`);
    } catch (e) { note('error', `下載失敗：${e instanceof Error ? e.message : String(e)}`); }
  };
  const exportNk = () => {
    if (!row) return;
    const text = buildNkCsv(row.params, nkGrid(null));
    const kind: EstimateKind = row.status === 'machine' ? 'machine' : 'estimate';
    const name = view === 'after' ? `${after?.name.replace(/\.csv$/i, '') ?? 'E-FIT'}-site${row.no}-E-FIT-NK_後.csv` : estimateNkFileName(kind, material?.name ?? '校正模型', row.no);
    downloadText(name, text);
    note('info', `已下載 ${name}（947 點；點 ${row.no}${view === 'estimate' && row.status !== 'machine' ? '；Lorentz[2] E0、Γ、Eps_inf 為校正模型平均' : ''}）。`);
  };

  const lines = view === 'estimate' ? summaryLines(rows) : [];
  const missing = view === 'estimate' ? pointsWithoutThickness(rows) : 0;
  const hasEstimated = rows.some(r => r.status === 'estimated'), hasMachine = rows.some(r => r.status === 'machine');
  const showCreate = creating;
  const errors = notes.filter(n => n.kind === 'error');

  return (
    <div data-testid="sl-ba-tab">
      <section className="sl-card" aria-label="膜厚校正">
        {view === 'estimate' ? (
          <>
            <div className="sl-step" data-testid="sl-ba-step1">
              <span className="sl-step-no">1</span>
              <div>
                <div className="sl-step-title">建立校正模型（每種材料只需一次）</div>
                {materials.length === 0 && !creating && <div className="sl-muted" style={{ marginBottom: 6 }}>還沒有校正模型。用同一批樣品的「機台量測值」與「SEA 重新擬合值」建立；已有模型檔就直接匯入。</div>}
                {materials.length > 0 && (
                  <div className="sl-buttons">
                    <label>校正模型 <select aria-label="校正模型" value={material?.id ?? ''} onChange={e => { onActive(e.target.value); setCreating(false); }} data-testid="sl-ba-material">
                      {materials.map(m => <option key={m.id} value={m.id}>{m.name}（{m.sets.length} 個校正樣品，{m.sets.reduce((s, x) => s + x.points.length, 0)} 點）</option>)}
                    </select></label>
                    {material && acc && !creating && <span className="sl-muted" style={{ fontSize: 11 }}>{acc.sheets ? `逐片交叉驗證 RMSE ${acc.sheets.rmse.toFixed(1)} nm` : acc.point ? `逐點交叉驗證 RMSE ${acc.point.rmse.toFixed(1)} nm` : ''}</span>}
                  </div>
                )}
                {!showCreate && (
                  <div className="sl-buttons" style={{ marginTop: materials.length ? 6 : 0 }}>
                    <button id="sl-ba-new-material" className={materials.length ? undefined : 'primary'} onClick={() => setCreating(true)}>建立校正模型</button>
                    <button id="sl-ba-import-model" onClick={() => modelInput.current?.click()}>匯入模型檔</button>
                  </div>
                )}
                <input ref={modelInput} type="file" accept=".json,application/json" style={{ display: 'none' }} data-testid="sl-ba-model-input" onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void importModel(f); }} />
                {showCreate && (
                  <div style={{ marginTop: 8 }}>
                    <MaterialSetForm target={null} materials={materials} onChange={onChange} testId="sl-ba-create"
                      onDone={msg => { setCreating(false); note('info', msg); }} onCancel={() => setCreating(false)} />
                  </div>
                )}
              </div>
            </div>
            <div className="sl-step" data-testid="sl-ba-step2">
              <span className="sl-step-no">2</span>
              <div>
                <div className="sl-step-title">匯入待校正資料</div>
                <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                  <div style={{ flex: 1 }}>
                    <DropZone testId="sl-ba-drop-pre" accept=".csv,.txt" disabled={!material} compact onFiles={f => void onFile(f)}
                      title={material ? '待校正的機台量測值（Recipe CSV）：拖放或點選' : '先建立或匯入校正模型'} hint="機台匯出的 CSV（含 Thickness [nm]、Goodness Of Fit 欄）" />
                  </div>
                  <button className="sl-linkbtn" id="sl-ba-after-only" onClick={() => { setView('after'); setSelected(0); setNotes([]); }}>只看 SEA 重新擬合值的每點 n/k</button>
                </div>
                {pre && <div className="sl-muted" style={{ marginTop: 4 }}>待校正：{pre.name}（{pre.file.sites.length} 點）</div>}
              </div>
            </div>
          </>
        ) : (
          <div className="sl-step">
            <span className="sl-step-no">1</span>
            <div>
              <div className="sl-step-title">只看 SEA 重新擬合值的每點 n/k <button className="sl-linkbtn" id="sl-ba-back" onClick={() => { setView('estimate'); setSelected(0); setNotes([]); }}>← 回到從機台量測值（Recipe）膜厚校正</button></div>
              <DropZone testId="sl-ba-drop-after" accept=".csv,.txt" compact onFiles={f => void onFile(f)} title="拖放 SEA 重新擬合值（-E-FIT.csv）到這裡，或點選" hint="SEA 的 -E-FIT.csv；數值全是檔案裡的，不校正" />
              {after && <div className="sl-muted" style={{ marginTop: 4 }}>SEA 重新擬合值（Refit）：{after.name}（{after.file.sites.length} 點）</div>}
            </div>
          </div>
        )}
        {differences.length > 0 && (
          <div className="sl-errbox" data-testid="sl-ba-reject">
            這份機台量測值（Recipe）與校正模型「{material?.name}」不一致，已拒絕膜厚校正（是不是選錯校正模型？）：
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
            <h2>結果{view === 'estimate' ? '（膜厚校正後的值）' : '（SEA 重新擬合值）'}</h2>
            <span style={{ flex: 1 }} />
            {view === 'estimate' && <button id="sl-ba-export-efit" className="primary" disabled={!hasEstimated} onClick={() => exportEfit('estimate')} title="膜厚校正的 E-FIT（超出校正範圍的點不輸出）">下載 E-FIT</button>}
            {view === 'estimate' && hasMachine && <button id="sl-ba-export-machine" onClick={() => exportEfit('machine')}>下載 E-FIT（機台擬合）</button>}
            <button id="sl-ba-export-nk" className={view === 'after' ? 'primary' : undefined} disabled={!row} onClick={exportNk} title={row ? `點 ${row.no} 的 n/k` : undefined}>下載 E-FIT-NK（點 {row?.no ?? '—'}）</button>
          </div>
          {view === 'estimate' && <div className="sl-muted" data-testid="sl-ba-basis" style={{ fontSize: 12, marginBottom: 4 }}>由校正模型校正，± 為誤差範圍{rows.some(r => r.inMaterial) ? '；已排除自己再膜厚校正' : ''}</div>}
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
              {view === 'estimate' && hasMachine && <li>Goodness Of Fit &gt; 0.9 的點是機台已擬合的結果，直接使用檔案的數值，不校正。</li>}
              {estimate && estimate.skipped.length > 0 && <li className="warn">略過 {estimate.skipped.length} 點（缺少必要欄位）。</li>}
              {notes.filter(n => n.kind !== 'error').map((n, i) => <li key={i} className={n.kind === 'info' ? undefined : n.kind}>{n.text}</li>)}
            </ul>
            {view === 'estimate' && <div className="sl-muted" style={{ marginTop: 6, fontSize: 11 }}>n/k：Lorentz[2] 的 E0、Γ 與 Eps_inf 是校正模型所有 SEA 重新擬合值（Refit）的平均，不是該點的值；膜厚誤差是 95% 預測區間，且不小於逐點交叉驗證 RMSE 的 2 倍。</div>}
          </details>
        </section>
      )}
      {rows.length === 0 && notes.some(n => n.kind !== 'error') && (
        <ul className="sl-notes" role="status">{notes.filter(n => n.kind !== 'error').map((n, i) => <li key={i} className={n.kind === 'info' ? undefined : n.kind}>{n.text}</li>)}</ul>
      )}
    </div>
  );
}
