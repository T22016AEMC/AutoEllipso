import { useMemo, useState } from 'react';
import { DropZone, readTexts } from './DropZone';
import { AccuracyBanner, fmt } from './EstimateView';
import { downloadText } from './ExportPanel';
import { classifyFile, wrongFileMessage } from './fileImport';
import { Material, materialAccuracy } from './material';
import { MaterialSetForm } from './MaterialSetForm';
import { materialFromJson, materialToJson } from './materialStore';
import { SiteState } from './state';
import { PhaseType } from './types';

type Note = { kind: 'info' | 'warn' | 'error'; text: string };
interface Props {
  materials: Material[]; activeId: string | null; storageFailed: boolean;
  onActive: (id: string) => void; onChange: (next: Material[], activeId?: string) => void;
  fitSites: readonly SiteState[]; fitPhaseType: PhaseType;
}

/** 校正模型管理: add a set, delete sets / materials, export / import material files, accuracy. */
export default function MaterialTab({ materials, activeId, storageFailed, onActive, onChange, fitSites, fitPhaseType }: Props) {
  const material = materials.find(m => m.id === activeId) ?? null;
  const [mode, setMode] = useState<'add' | 'new' | null>(null);
  const [notes, setNotes] = useState<Note[]>([]);
  const note = (kind: Note['kind'], text: string) => setNotes(p => [...p.slice(-5), { kind, text }]);
  const acc = useMemo(() => (material ? materialAccuracy(material) : null), [material]);

  const exportJson = () => { if (material) { downloadText(`${material.name.replace(/[\\/:*?"<>|]+/g, '_')}-校正模型.json`, materialToJson(material)); note('info', `已匯出校正模型「${material.name}」。`); } };
  const importJson = async (files: File[]) => {
    const [t] = await readTexts(files.slice(0, 1));
    if (!t) return;
    const wrong = wrongFileMessage(classifyFile(t.name, t.text), 'materialJson');
    if (wrong) { note('error', `「${t.name}」：${wrong}`); return; }
    try {
      let m = materialFromJson(t.text);
      const taken = new Set(materials.map(x => x.name));
      if (taken.has(m.name)) { let i = 2; while (taken.has(`${m.name} (${i})`)) i++; m = { ...m, name: `${m.name} (${i})` }; }
      onChange([...materials, m], m.id);
      note('info', `已匯入校正模型「${m.name}」（${m.sets.length} 組）。`);
    } catch (e) { note('error', `匯入校正模型失敗：${e instanceof Error ? e.message : String(e)}`); }
  };
  const removeSet = (id: string) => {
    if (!material) return;
    const set = material.sets.find(s => s.id === id);
    if (!set || !window.confirm(`從校正模型「${material.name}」刪除「${set.label}」（${set.points.length} 點）？`)) return;
    onChange(materials.map(m => (m.id === material.id ? { ...m, sets: m.sets.filter(s => s.id !== id) } : m)));
    note('info', `已刪除「${set.label}」。`);
  };
  const removeMaterial = () => { if (material && window.confirm(`刪除校正模型「${material.name}」？`)) { onChange(materials.filter(m => m.id !== material.id)); note('info', `已刪除校正模型「${material.name}」。`); } };

  return (
    <div data-testid="sl-material-tab">
      {storageFailed && <div className="sl-errbox" data-testid="sl-mat-storage-failed">瀏覽器的儲存空間不足或被禁止，校正模型沒有保存；重新整理後會消失。請先按「匯出模型檔」另存。</div>}
      <section className="sl-card" aria-label="校正模型">
        <div className="sl-buttons">
          <select aria-label="校正模型" value={material?.id ?? ''} onChange={e => { onActive(e.target.value); setMode(null); }} data-testid="sl-mat-select">
            {materials.length === 0 && <option value="">（尚無校正模型）</option>}
            {materials.map(m => <option key={m.id} value={m.id}>{m.name}（{m.sets.length} 組）</option>)}
          </select>
          <button id="sl-mat-add" className="primary" disabled={!material} onClick={() => setMode('add')}>加入一個校正樣品</button>
          <button id="sl-mat-new" onClick={() => setMode('new')}>新校正模型</button>
          <button disabled={!material} onClick={exportJson}>匯出模型檔</button>
          <button className="danger" disabled={!material} onClick={removeMaterial}>刪除校正模型</button>
          <span style={{ flex: 1 }} />
          <div style={{ minWidth: 260 }}>
            <DropZone testId="sl-mat-json" compact accept=".json,application/json" onFiles={f => void importJson(f)} title="匯入模型檔：拖放或點選" hint="本頁「匯出模型檔」存下的 .json" />
          </div>
        </div>
        {mode && (
          <div style={{ marginTop: 12 }} className="sl-osc">
            <div className="sl-step-title">{mode === 'add' ? `加入一個校正樣品到「${material?.name}」` : '建立新校正模型'}</div>
            <MaterialSetForm target={mode === 'add' ? material : null} materials={materials} onChange={onChange} testId={mode === 'add' ? 'sl-mat-addform' : 'sl-mat-newform'}
              fit={{ sites: fitSites, phaseType: fitPhaseType }} onDone={msg => { setMode(null); note('info', msg); }} onCancel={() => setMode(null)} />
          </div>
        )}
        {notes.length > 0 && <ul className="sl-notes" role="status" aria-label="訊息">{notes.map((n, i) => <li key={i} className={n.kind === 'info' ? undefined : n.kind}>{n.text}</li>)}</ul>}
      </section>

      {material && acc && (
        <div className="sl-ba-grid" style={{ marginTop: 12 }}>
          <section className="sl-card" aria-label="已加入的組">
            <h2>已加入的組</h2>
            <div className="sl-scroll" style={{ maxHeight: 320 }}>
              <table className="sl-table" data-testid="sl-mat-sets">
                <thead><tr><th>名稱</th><th>點數</th><th>來源</th><th>機台量測值／SEA 重新擬合值檔</th><th /></tr></thead>
                <tbody>{material.sets.map(s => <tr key={s.id}><td>{s.label}</td><td>{s.points.length}</td><td>{s.source === 'sea' ? 'SEA' : '程式擬合（不是 SEA）'}</td><td style={{ textAlign: 'left' }}>{s.preFile}／{s.postFile}</td><td><button className="danger" onClick={() => removeSet(s.id)}>刪除</button></td></tr>)}</tbody>
              </table>
            </div>
          </section>
          <section className="sl-card" aria-label="準確度">
            <h2>準確度</h2>
            <AccuracyBanner acc={acc} name={material.name} />
            <table className="sl-table" style={{ marginTop: 10 }} data-testid="sl-mat-accuracy">
              <tbody>
                <tr><td>組數／點數</td><td>{acc.sets} 組／{acc.points} 點</td></tr>
                <tr><td>膜厚涵蓋範圍（SEA 重新擬合值）</td><td>{acc.thicknessRangeNm ? `${fmt(acc.thicknessRangeNm[0], 7)} ～ ${fmt(acc.thicknessRangeNm[1], 7)} nm` : '—'}</td></tr>
                <tr><td>逐點交叉驗證 RMSE／最大誤差</td><td>{acc.point ? `${acc.point.rmse.toFixed(2)} nm／${acc.point.max.toFixed(2)} nm` : '—（少於 15 點）'}</td></tr>
                <tr><td>基準誤差（以平均值預測）的 RMSE</td><td>{acc.point ? `${acc.point.baselineRmse.toFixed(2)} nm` : '—'}</td></tr>
                <tr><td>加範圍檢查後：被擋下／通過者的 RMSE</td><td>{acc.point ? `${acc.point.blocked} 點被擋下／${acc.point.passed ? `${acc.point.passed.rmse.toFixed(2)} nm（最大 ${acc.point.passed.max.toFixed(2)}）` : '—'}` : '—'}</td></tr>
                <tr><td>逐片交叉驗證RMSE／最大</td><td>{acc.sheets ? `${acc.sheets.rmse.toFixed(2)} nm／${acc.sheets.max.toFixed(2)} nm` : '—（需要兩組以上）'}</td></tr>
              </tbody>
            </table>
            {acc.sheets && (
              <table className="sl-table" style={{ marginTop: 8 }}><thead><tr><th>逐片驗證時留出的片</th><th>點數</th><th>RMSE (nm)</th><th>最大 (nm)</th><th>基準誤差 (nm)</th></tr></thead>
                <tbody>{acc.sheets.perSheet.map(p => <tr key={p.label}><td>{p.label}</td><td>{p.n}</td><td>{p.rmse.toFixed(2)}</td><td>{p.max.toFixed(2)}</td><td>{p.baselineRmse.toFixed(2)}</td></tr>)}</tbody></table>
            )}
          </section>
        </div>
      )}
      {!material && <div className="sl-muted" style={{ marginTop: 10 }}>尚無校正模型。按「新校正模型」，或到「膜厚校正」分頁建立第一個校正模型。</div>}
    </div>
  );
}
