import { useMemo, useState } from 'react';
import { DropZone, readTexts } from './DropZone';
import { fmt, nm1 } from './EstimateView';
import { FILM_TYPE_LABEL } from './film';
import { classifyFile, defaultSetName, FILE_KIND_LABEL, pairBeforeAfter, wrongFileMessage } from './fileImport';
import {
  AdditionPreview, buildSet, compactRanges, fileDifferences, fitStructureDifferences, Material, newMaterial, postFileFromFit, previewAddition, SetBuild,
} from './material';
import { SeaFitFile } from './seaImport';
import { SiteState } from './state';
import { PhaseType } from './types';

type Slot = { name: string; file: SeaFitFile };
type Post = Slot & { source: 'sea' | 'program'; phaseType?: PhaseType };
type Msg = { kind: 'info' | 'warn' | 'error'; text: string };

interface Props {
  /** null = create a new material; otherwise add a set to it. */
  target: Material | null;
  materials: Material[];
  onChange: (next: Material[], activeId?: string) => void;
  /** Ψ/Δ fit results that may serve as the 「後」 (material tab only). */
  fit?: { sites: readonly SiteState[]; phaseType: PhaseType };
  onDone?: (message: string) => void;
  onCancel?: () => void;
  testId: string;
}

/**
 * 「前」+「後」→ a new material or one more set. Both files can be dropped together or one by one, in either order: the pre-fit is
 * recognised as 「前」 and the E-FIT as 「後」. The set name is optional (empty = from the file names).
 */
export function MaterialSetForm({ target, materials, onChange, fit, onDone, onCancel, testId }: Props) {
  const [name, setName] = useState('');
  const [label, setLabel] = useState('');
  const [pre, setPre] = useState<Slot | null>(null);
  const [post, setPost] = useState<Post | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const adding = !!target;

  const onFiles = async (files: File[]) => {
    const texts = await readTexts(files);
    const out: Msg[] = [];
    if (texts.length === 2) {
      try {
        const p = pairBeforeAfter(texts);
        setPre(p.pre); setPost({ ...p.post, source: 'sea' });
        out.push({ kind: 'info', text: `「前」= ${p.pre.name}（${p.pre.file.sites.length} 點），「後」= ${p.post.name}（${p.post.file.sites.length} 點）。` });
      } catch (e) { out.push({ kind: 'error', text: e instanceof Error ? e.message : String(e) }); }
    } else {
      for (const t of texts.slice(0, 2)) {
        const c = classifyFile(t.name, t.text);
        const wrong = wrongFileMessage(c, 'beforeAfter');
        if (wrong) { out.push({ kind: 'error', text: `「${t.name}」：${wrong}` }); continue; }
        if (c.seaError || !c.sea) { out.push({ kind: 'error', text: `「${t.name}」（${FILE_KIND_LABEL[c.kind]}）讀取失敗：${c.seaError}` }); continue; }
        if (c.kind === 'prefit') { setPre({ name: t.name, file: c.sea }); out.push({ kind: 'info', text: `「前」= ${t.name}（${c.sea.sites.length} 點）。` }); }
        else { setPost({ name: t.name, file: c.sea, source: 'sea' }); out.push({ kind: 'info', text: `「後」= ${t.name}（${c.sea.sites.length} 點）。` }); }
      }
      if (texts.length > 2) out.push({ kind: 'error', text: `一次最多 2 個檔（「前」與「後」），收到 ${texts.length} 個；只讀了前 2 個。` });
    }
    setMsgs(out);
  };

  const useFit = () => {
    if (!fit) return;
    const { file, skipped } = postFileFromFit(fit.sites);
    if (!file.sites.length) { setMsgs([{ kind: 'error', text: 'Ψ/Δ 擬合頁沒有可用的擬合結果（需成功擬合、且有 X、Y）。' }]); return; }
    setPost({ name: 'Ψ/Δ 擬合結果（程式）', file, source: 'program', phaseType: fit.phaseType });
    setMsgs([{ kind: 'info', text: `用 Ψ/Δ 擬合結果當「後」：${file.sites.length} 點（來源：程式擬合，不是 SEA）${skipped.length ? `；略過 ${skipped.length} 點（${compactRanges(skipped.map(s => s.no))}）` : ''}。` }]);
  };

  const built = useMemo(() => {
    if (!pre || !post) return null;
    try {
      const setLabel = label.trim() || defaultSetName(pre.name, post.name);
      const b = buildSet(pre.file, post.file, setLabel, pre.name, post.name, post.source);
      const ref = adding ? target! : { aoiDeg: b.aoiDeg, oscillators: b.oscillators };
      const problems = fileDifferences(ref, pre.file.sites);
      // a Ψ/Δ fit as the 「後」: its model type and oscillator structure must be the material's
      if (post.source === 'program' && fit) problems.push(...fitStructureDifferences(post.phaseType ?? fit.phaseType, fit.sites, ref, t => FILM_TYPE_LABEL[t]));
      const preview: AdditionPreview | null = adding && !problems.length && b.set.points.length ? previewAddition(target!, pre.file, b) : null;
      return { build: b, problems, preview, error: '' };
    } catch (e) { return { build: null as SetBuild | null, problems: [] as string[], preview: null, error: e instanceof Error ? e.message : String(e) }; }
  }, [pre, post, label, adding, target, fit]);

  const b = built?.build;
  const materialName = name.trim();
  const commit = () => {
    if (!b || built!.problems.length || !b.set.points.length) return;
    try {
      if (adding) {
        onChange(materials.map(m => (m.id === target!.id ? { ...m, sets: [...m.sets, b.set] } : m)), target!.id);
        onDone?.(`已把「${b.set.label}」（${b.set.points.length} 點，來源：${b.set.source === 'sea' ? 'SEA' : '程式擬合'}）加入材料「${target!.name}」。`);
      } else {
        const m = newMaterial(materialName, b);
        onChange([...materials, m], m.id);
        onDone?.(`已建立材料「${materialName}」（${b.set.points.length} 點）。`);
      }
      setPre(null); setPost(null); setLabel(''); setName(''); setMsgs([]);
    } catch (e) { setMsgs([{ kind: 'error', text: e instanceof Error ? e.message : String(e) }]); }
  };

  return (
    <div data-testid={testId}>
      <div className="sl-fields">
        {!adding && <label>材料名稱 <input type="text" aria-label="材料名稱" style={{ width: 160 }} value={name} onChange={e => setName(e.target.value)} placeholder="必填" /></label>}
        <label>這一組的名稱（選填） <input type="text" aria-label="這一組的名稱" style={{ width: 150 }} value={label} onChange={e => setLabel(e.target.value)} placeholder="空白用檔名" /></label>
      </div>
      <div style={{ marginTop: 8 }}>
        <DropZone testId={`${testId}-drop`} multiple accept=".csv,.txt" onFiles={f => void onFiles(f)}
          title="拖放「前」與「後」兩個檔到這裡，或點選"
          hint="「前」= 機台匯出的 CSV，「後」= SEA 的 -E-FIT.csv；兩檔一起或分開放都可以，順序不拘，會自動分辨" />
      </div>
      <div className="sl-muted" style={{ marginTop: 6 }} data-testid={`${testId}-slots`}>
        前：{pre ? `${pre.name}（${pre.file.sites.length} 點）` : '尚未放入'}　後：{post ? `${post.name}（${post.file.sites.length} 點${post.source === 'program' ? '，來源：程式擬合' : ''}）` : '尚未放入'}
        {fit && <> <button className="sl-linkbtn" disabled={!fit.sites.some(s => s.fit?.ok)} onClick={useFit} title="用 Ψ/Δ 擬合分頁的結果當「後」（標示為程式擬合，不是 SEA）">改用 Ψ/Δ 擬合結果當「後」</button></>}
      </div>
      {built?.error && <div className="sl-errbox">{built.error}</div>}
      {b && (
        <div style={{ marginTop: 6 }}>
          <div>前後以 X、Y（0.01 mm 內）對應：<strong>{b.set.points.length}</strong> 點可用
            {b.unmatchedPre.length > 0 && <span className="sl-st-warn">；「前」略過 {compactRanges(b.unmatchedPre.map(u => u.no))}（{b.unmatchedPre[0].why}）</span>}
            {b.unmatchedPost.length > 0 && <span className="sl-st-warn">；「後」略過 {compactRanges(b.unmatchedPost.map(u => u.no))}（{b.unmatchedPost[0].why}）</span>}。</div>
          {built!.problems.length > 0 && (
            <div className="sl-errbox" data-testid={`${testId}-reject`}>與{adding ? `材料「${target!.name}」` : '同一份「前」的其他點'}不一致，拒絕{adding ? '加入' : '建立'}：
              <ul>{built!.problems.slice(0, 6).map((d, i) => <li key={i}>{d}</li>)}</ul></div>
          )}
          {built!.preview && (
            <details style={{ marginTop: 6 }} data-testid={`${testId}-preview`}>
              <summary>加入前先用目前的材料換算這一組：{built!.preview.rmse === null ? '沒有可比較的點' : `逐點差 RMSE ${nm1(built!.preview.rmse)} nm，最大 ${nm1(built!.preview.max)} nm`}{built!.preview.blocked > 0 ? `；${built!.preview.blocked} 點超出範圍` : ''}</summary>
              <div className="sl-scroll" style={{ maxHeight: 200, marginTop: 4 }}>
                <table className="sl-table"><thead><tr><th>點</th><th>X</th><th>Y</th><th>換算 (nm)</th><th>後 (nm)</th><th>差 (nm)</th></tr></thead>
                  <tbody>{built!.preview.rows.map(r => <tr key={r.no}><td>{r.no}</td><td>{fmt(r.x, 5)}</td><td>{fmt(r.y, 5)}</td><td>{r.estimateNm === null ? (r.status === 'out-of-range' ? '超出範圍' : '—') : nm1(r.estimateNm)}</td><td>{nm1(r.postNm)}</td><td>{nm1(r.diffNm)}</td></tr>)}</tbody></table>
              </div>
            </details>
          )}
        </div>
      )}
      <div className="sl-buttons" style={{ marginTop: 8 }}>
        <button id={`${testId}-commit`} className="primary" disabled={!b || !b.set.points.length || built!.problems.length > 0 || (!adding && !materialName)} onClick={commit}>{adding ? '加入這一組' : '建立'}</button>
        {onCancel && <button onClick={onCancel}>取消</button>}
        {(!b || (!adding && !materialName)) && <span className="sl-muted">{!pre && !post ? '放入兩個檔後才能' + (adding ? '加入' : '建立') : !pre ? '還缺「前」' : !post ? '還缺「後」' : '請填材料名稱'}</span>}
      </div>
      {msgs.length > 0 && <ul className="sl-notes" role="status">{msgs.map((m, i) => <li key={i} className={m.kind === 'info' ? undefined : m.kind}>{m.text}</li>)}</ul>}
    </div>
  );
}
