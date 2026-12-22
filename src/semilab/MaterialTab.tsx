import { useMemo, useRef, useState } from 'react';
import { AccuracyBanner, fmt, nm1 } from './EstimateView';
import { downloadText } from './ExportPanel';
import {
  AdditionPreview, buildSet, compactRanges, fileDifferences, Material, materialAccuracy, newMaterial, postFileFromFit, previewAddition, SetBuild,
} from './material';
import { materialFromJson, materialToJson } from './materialStore';
import { parseSeaFitCsv, SeaFitFile } from './seaImport';
import { SiteState } from './state';

type Note = { kind: 'info' | 'warn' | 'error'; text: string };
interface Props {
  materials: Material[]; activeId: string | null; storageFailed: boolean;
  onActive: (id: string) => void; onChange: (next: Material[], activeId?: string) => void;
  fitSites: readonly SiteState[];
}

export default function MaterialTab({ materials, activeId, storageFailed, onActive, onChange, fitSites }: Props) {
  const material = materials.find(m => m.id === activeId) ?? null;
  const [target, setTarget] = useState<'new' | 'add'>('new');
  const [name, setName] = useState('');
  const [pre, setPre] = useState<{ name: string; file: SeaFitFile } | null>(null);
  const [post, setPost] = useState<{ name: string; file: SeaFitFile; source: 'sea' | 'program' } | null>(null);
  const [label, setLabel] = useState('');
  const [notes, setNotes] = useState<Note[]>([]);
  const fileRef = useRef<HTMLInputElement>(null), jsonRef = useRef<HTMLInputElement>(null);
  const kindRef = useRef<'pre' | 'post'>('pre');
  const note = (kind: Note['kind'], text: string) => setNotes(p => [...p.slice(-5), { kind, text }]);
  const adding = target === 'add' && !!material;

  const acc = useMemo(() => (material ? materialAccuracy(material) : null), [material]);
  const built = useMemo(() => {
    if (!pre || !post) return null;
    try {
      const b = buildSet(pre.file, post.file, label || pre.name.replace(/\.csv$/i, ''), pre.name, post.name, post.source);
      const problems = adding ? fileDifferences(material!, pre.file.sites) : fileDifferences({ aoiDeg: b.aoiDeg, oscillators: b.oscillators }, pre.file.sites);
      const preview: AdditionPreview | null = adding && !problems.length && b.set.points.length ? previewAddition(material!, pre.file, b) : null;
      return { build: b, problems, preview, error: '' };
    } catch (e) { return { build: null as SetBuild | null, problems: [] as string[], preview: null, error: e instanceof Error ? e.message : String(e) }; }
  }, [pre, post, label, adding, material]);

  const pick = (k: 'pre' | 'post') => { kindRef.current = k; if (fileRef.current) { fileRef.current.value = ''; fileRef.current.click(); } };
  const onFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const parsed = parseSeaFitCsv(await file.text());
      if (kindRef.current === 'pre') {
        if (parsed.format !== 'prefit') throw new Error('這不是「前」（機台匯出的 prefit CSV）。');
        setPre({ name: file.name, file: parsed });
      } else {
        if (parsed.format !== 'E-FIT') throw new Error('這不是 SEA 的 E-FIT CSV。');
        setPost({ name: file.name, file: parsed, source: 'sea' });
      }
      note('info', `已讀入 ${file.name}（${parsed.sites.length} 點）。`);
    } catch (e) { note('error', `匯入「${file.name}」失敗：${e instanceof Error ? e.message : String(e)}`); }
  };
  const useFit = () => {
    const { file, skipped } = postFileFromFit(fitSites);
    if (!file.sites.length) { note('error', 'Ψ/Δ 擬合頁沒有可用的擬合結果（需成功擬合、且有 X、Y）。'); return; }
    setPost({ name: 'Ψ/Δ 擬合結果（程式）', file, source: 'program' });
    note('info', `用 Ψ/Δ 擬合結果當「後」：${file.sites.length} 點（來源：程式擬合，不是 SEA）${skipped.length ? `；略過 ${skipped.length} 點（${compactRanges(skipped.map(s => s.no))}）` : ''}。`);
  };

  const commit = () => {
    const b = built?.build;
    if (!b || !pre || !post) return;
    if (built!.problems.length) { note('error', '「前」與材料不一致，拒絕加入。'); return; }
    if (b.set.points.length === 0) { note('error', '沒有任何一點能對應，無法加入。'); return; }
    try {
      if (adding) {
        const next = materials.map(m => (m.id === material!.id ? { ...m, sets: [...m.sets, b.set] } : m));
        onChange(next, material!.id);
        note('info', `已把「${b.set.label}」（${b.set.points.length} 點，來源：${b.set.source === 'sea' ? 'SEA' : '程式擬合'}）加入材料「${material!.name}」。`);
      } else {
        const nm = name.trim();
        if (!nm) { note('error', '請先替材料取名。'); return; }
        const m = newMaterial(nm, b);
        onChange([...materials, m], m.id);
        note('info', `已建立材料「${nm}」（${b.set.points.length} 點）。`);
      }
      setPre(null); setPost(null); setLabel('');
    } catch (e) { note('error', e instanceof Error ? e.message : String(e)); }
  };

  const exportJson = () => { if (material) { downloadText(`${material.name.replace(/[\\/:*?"<>|]+/g, '_')}-材料.json`, materialToJson(material)); note('info', `已匯出材料「${material.name}」。`); } };
  const importJson = async (file: File | undefined) => {
    if (!file) return;
    try {
      let m = materialFromJson(await file.text());
      const taken = new Set(materials.map(x => x.name));
      if (taken.has(m.name)) { let i = 2; while (taken.has(`${m.name} (${i})`)) i++; m = { ...m, name: `${m.name} (${i})` }; }
      onChange([...materials, m], m.id);
      note('info', `已匯入材料「${m.name}」（${m.sets.length} 組）。`);
    } catch (e) { note('error', `匯入材料失敗：${e instanceof Error ? e.message : String(e)}`); }
  };
  const removeSet = (id: string) => { if (material) { const sets = material.sets.filter(s => s.id !== id); onChange(materials.map(m => (m.id === material.id ? { ...m, sets } : m))); note('info', '已刪除一組。'); } };
  const removeMaterial = () => { if (material && window.confirm(`刪除材料「${material.name}」？`)) { onChange(materials.filter(m => m.id !== material.id)); note('info', `已刪除材料「${material.name}」。`); } };

  const b = built?.build;
  return (
    <div data-testid="sl-material-tab">
      <input ref={fileRef} type="file" accept=".csv,.txt" data-testid="sl-mat-file" style={{ display: 'none' }} onChange={e => void onFile(e.target.files?.[0])} />
      <input ref={jsonRef} type="file" accept=".json,application/json" data-testid="sl-mat-json" style={{ display: 'none' }} onChange={e => { void importJson(e.target.files?.[0]); e.target.value = ''; }} />
      {storageFailed && <div className="sl-errbox" data-testid="sl-mat-storage-failed">瀏覽器的儲存空間不足或被禁止，材料沒有保存；重新整理後會消失。請先按「匯出材料檔」另存。</div>}

      <div className="sl-ba-grid">
        <section className="sl-card" aria-label="建立或加入">
          <h2>建立材料／加入一組「前＋後」</h2>
          <div className="sl-fields">
            <label><input type="radio" name="sl-mat-target" checked={target === 'new'} onChange={() => setTarget('new')} /> 建立新材料</label>
            <label><input type="radio" name="sl-mat-target" disabled={!material} checked={adding} onChange={() => setTarget('add')} /> 加入「{material?.name ?? '—'}」</label>
          </div>
          <div className="sl-fields" style={{ marginTop: 8 }}>
            {!adding && <label>材料名稱 <input type="text" aria-label="材料名稱" style={{ width: 150 }} value={name} onChange={e => setName(e.target.value)} placeholder="例如 PR_(2)" /></label>}
            <label>這一組的名稱 <input type="text" aria-label="這一組的名稱" style={{ width: 150 }} value={label} onChange={e => setLabel(e.target.value)} placeholder="例如 晶圓 A" /></label>
          </div>
          <div className="sl-buttons" style={{ marginTop: 8 }}>
            <button id="sl-mat-import-pre" onClick={() => pick('pre')}>匯入「前」（prefit CSV）</button>
            <button id="sl-mat-import-post" onClick={() => pick('post')}>匯入「後」（E-FIT CSV）</button>
            <button id="sl-mat-use-fit" disabled={!fitSites.some(s => s.fit?.ok)} onClick={useFit} title="用 Ψ/Δ 擬合分頁的結果當「後」（標示為程式擬合，不是 SEA）">用 Ψ/Δ 擬合結果當「後」</button>
          </div>
          <div className="sl-muted" style={{ marginTop: 6 }}>前：{pre ? `${pre.name}（${pre.file.sites.length} 點）` : '尚未匯入'}　後：{post ? `${post.name}（${post.file.sites.length} 點，來源：${post.source === 'sea' ? 'SEA' : '程式擬合'}）` : '尚未匯入'}</div>
          {built?.error && <div className="sl-errbox">{built.error}</div>}
          {b && (
            <div style={{ marginTop: 8 }} data-testid="sl-mat-build">
              <div>前後以 X、Y（0.01 mm 內）對應：<strong>{b.set.points.length}</strong> 點可用
                {b.unmatchedPre.length > 0 && <span className="sl-st-warn">；「前」略過 {compactRanges(b.unmatchedPre.map(u => u.no))}（{b.unmatchedPre[0].why}）</span>}
                {b.unmatchedPost.length > 0 && <span className="sl-st-warn">；「後」略過 {compactRanges(b.unmatchedPost.map(u => u.no))}（{b.unmatchedPost[0].why}）</span>}。</div>
              {built!.problems.length > 0 && (
                <div className="sl-errbox" data-testid="sl-mat-reject">與{adding ? `材料「${material!.name}」` : '同一份「前」的其他點'}不一致，拒絕{adding ? '加入' : '建立'}：
                  <ul>{built!.problems.slice(0, 6).map((d, i) => <li key={i}>{d}</li>)}</ul></div>
              )}
              {built!.preview && (
                <div data-testid="sl-mat-preview" style={{ marginTop: 6 }}>
                  <div>先用加入前的材料換算這一組，與它的「後」比較：{built!.preview.rmse === null ? '沒有可比較的點（全部超出範圍或只有 n/k）' : <>逐點差 RMSE <strong>{nm1(built!.preview.rmse)} nm</strong>，最大 {nm1(built!.preview.max)} nm</>}
                    {built!.preview.blocked > 0 && `；${built!.preview.blocked} 點超出範圍`}。請確認後再加入。</div>
                  <div className="sl-scroll" style={{ maxHeight: 200, marginTop: 4 }}>
                    <table className="sl-table"><thead><tr><th>點</th><th>X</th><th>Y</th><th>換算 (nm)</th><th>後 (nm)</th><th>差 (nm)</th></tr></thead>
                      <tbody>{built!.preview.rows.map(r => <tr key={r.no}><td>{r.no}</td><td>{fmt(r.x, 5)}</td><td>{fmt(r.y, 5)}</td><td>{r.estimateNm === null ? (r.status === 'out-of-range' ? '超出範圍' : '—') : nm1(r.estimateNm)}</td><td>{nm1(r.postNm)}</td><td>{nm1(r.diffNm)}</td></tr>)}</tbody></table>
                  </div>
                </div>
              )}
              <div className="sl-buttons" style={{ marginTop: 8 }}>
                <button id="sl-mat-commit" className="primary" disabled={!b.set.points.length || built!.problems.length > 0 || (!adding && !name.trim())} onClick={commit}>{adding ? '確認加入' : '建立材料'}</button>
              </div>
            </div>
          )}
          <ul className="sl-notes" role="status" aria-label="訊息">{notes.map((n, i) => <li key={i} className={n.kind === 'info' ? undefined : n.kind}>{n.text}</li>)}</ul>
        </section>

        <section className="sl-card" aria-label="材料與準確度">
          <h2>材料與準確度</h2>
          <div className="sl-buttons">
            <select aria-label="材料" value={material?.id ?? ''} onChange={e => onActive(e.target.value)} data-testid="sl-mat-select">
              {materials.length === 0 && <option value="">（尚無材料）</option>}
              {materials.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
            <button disabled={!material} onClick={exportJson}>匯出材料檔（JSON）</button>
            <button onClick={() => jsonRef.current?.click()}>匯入材料檔</button>
            <button className="danger" disabled={!material} onClick={removeMaterial}>刪除材料</button>
          </div>
          {material && acc && (
            <>
              <div style={{ marginTop: 10 }}><AccuracyBanner acc={acc} name={material.name} /></div>
              <table className="sl-table" style={{ marginTop: 10 }} data-testid="sl-mat-accuracy">
                <tbody>
                  <tr><td>組數／點數</td><td>{acc.sets} 組／{acc.points} 點</td></tr>
                  <tr><td>膜厚涵蓋範圍（後）</td><td>{acc.thicknessRangeNm ? `${fmt(acc.thicknessRangeNm[0], 7)} ～ ${fmt(acc.thicknessRangeNm[1], 7)} nm` : '—'}</td></tr>
                  <tr><td>留一點法 RMSE／最大誤差</td><td>{acc.point ? `${acc.point.rmse.toFixed(2)} nm／${acc.point.max.toFixed(2)} nm` : '—（少於 15 點）'}</td></tr>
                  <tr><td>直接猜平均的 RMSE</td><td>{acc.point ? `${acc.point.baselineRmse.toFixed(2)} nm` : '—'}</td></tr>
                  <tr><td>加範圍檢查後：被擋下／通過者的 RMSE</td><td>{acc.point ? `${acc.point.blocked} 點被擋下／${acc.point.passed ? `${acc.point.passed.rmse.toFixed(2)} nm（最大 ${acc.point.passed.max.toFixed(2)}）` : '—'}` : '—'}</td></tr>
                  <tr><td>換片（拿掉一整片）RMSE／最大</td><td>{acc.sheets ? `${acc.sheets.rmse.toFixed(2)} nm／${acc.sheets.max.toFixed(2)} nm` : '—（需要兩組以上）'}</td></tr>
                </tbody>
              </table>
              <h2 style={{ marginTop: 12 }}>已加入的組</h2>
              <div className="sl-scroll" style={{ maxHeight: 220 }}>
                <table className="sl-table" data-testid="sl-mat-sets">
                  <thead><tr><th>名稱</th><th>點數</th><th>來源</th><th>前／後檔</th><th /></tr></thead>
                  <tbody>{material.sets.map(s => <tr key={s.id}><td>{s.label}</td><td>{s.points.length}</td><td>{s.source === 'sea' ? 'SEA' : '程式擬合（不是 SEA）'}</td><td style={{ textAlign: 'left' }}>{s.preFile}／{s.postFile}</td><td><button className="danger" onClick={() => removeSet(s.id)}>刪除</button></td></tr>)}</tbody>
                </table>
              </div>
              {acc.sheets && (
                <table className="sl-table" style={{ marginTop: 8 }}><thead><tr><th>拿掉的片</th><th>點數</th><th>RMSE (nm)</th><th>最大 (nm)</th><th>猜平均 (nm)</th></tr></thead>
                  <tbody>{acc.sheets.perSheet.map(p => <tr key={p.label}><td>{p.label}</td><td>{p.n}</td><td>{p.rmse.toFixed(2)}</td><td>{p.max.toFixed(2)}</td><td>{p.baselineRmse.toFixed(2)}</td></tr>)}</tbody></table>
              )}
            </>
          )}
          {!material && <div className="sl-muted" style={{ marginTop: 10 }}>尚無材料。左邊匯入一組「前」與「後」後按「建立材料」。</div>}
        </section>
      </div>
    </div>
  );
}
