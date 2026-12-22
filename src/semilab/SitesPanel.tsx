import { fitIsCurrent, SiteState } from './state';

export interface BatchProgress { running: boolean; done: number; total: number; current: number | null; message: string; finished?: string }

interface Props {
  sites: SiteState[];
  active: number;
  fitBusy: boolean;
  batch: BatchProgress;
  onSelect: (index: number) => void;
  onApplyAll: () => void;
  onStop: () => void;
  onAddSite: () => void;
  onDeleteSite: () => void;
}

const fmt = (v: number | null | undefined, digits = 6) => v === null || v === undefined || !Number.isFinite(v) ? '—' : String(Number(v.toPrecision(digits)));
const SOURCE: Record<string, string> = { screenshot: '截圖', csv: 'CSV', synthetic: '合成資料' };

export function siteStatus(s: SiteState): { text: string; kind: 'ok' | 'warn' | 'error' | 'none' } {
  if (!s.curve || s.curve.points.length === 0) return { text: '無曲線，未擬合', kind: 'none' };
  if (!s.fit) return { text: '有曲線，尚未擬合', kind: 'warn' };
  if (!fitIsCurrent(s)) return { text: '參數已修改，結果過時', kind: 'warn' };
  if (!s.fit.ok) return { text: `擬合未成功：${s.fit.status}`, kind: 'error' };
  return s.fit.warnings.some(w => !w.startsWith('來源：')) ? { text: '已擬合（有警示）', kind: 'warn' } : { text: '已擬合', kind: 'ok' };
}

/** Columns of the result table = the union of fitted parameters over all fits (matched by their label). */
function fittedColumns(sites: SiteState[]): string[] {
  const cols: string[] = [];
  for (const s of sites) for (const p of s.fit?.params ?? []) if (p.fitted && !cols.includes(p.label)) cols.push(p.label);
  return cols;
}

export function SitesPanel({ sites, active, fitBusy, batch, onSelect, onApplyAll, onStop, onAddSite, onDeleteSite }: Props) {
  const cols = fittedColumns(sites);
  const withCurve = sites.filter(s => s.curve && s.curve.points.length > 0).length;
  const src = sites[active];
  return (
    <section className="sl-card" style={{ marginTop: 16 }} aria-label="Site 清單與結果" data-testid="sl-sites">
      <h2>Site 清單與擬合結果 <span className="sl-badge">{sites.length} 個 site，{withCurve} 個有量測曲線</span></h2>
      <div className="sl-buttons">
        <button id="sl-apply-all" className="primary" disabled={batch.running || fitBusy || withCurve === 0 || !src}
          title={withCurve === 0 ? '沒有任何 site 有量測曲線' : ''} onClick={onApplyAll}>以這點的模型套用到全部點</button>
        {batch.running && <button id="sl-batch-stop" className="danger" onClick={onStop}>停止</button>}
        <button onClick={onAddSite} disabled={batch.running}>＋ 新增 site（複製目前參數）</button>
        <button className="danger" onClick={onDeleteSite} disabled={batch.running || sites.length <= 1}>刪除目前 site</button>
        <span className="sl-muted" role="status" aria-label="批次進度" data-testid="sl-batch-status">
          {batch.running ? `第 ${batch.done + 1}/${batch.total} 個（site ${batch.current}）：${batch.message}` : batch.finished ?? `以 site ${src?.no ?? ''} 為模型；固定參數全部複製，勾選的參數在每點各自擬合並各自掃膜厚；只處理有曲線的點。`}
        </span>
      </div>
      {batch.running && <progress style={{ width: '100%', marginTop: 6 }} max={Math.max(1, batch.total)} value={batch.done} />}
      <div className="sl-scroll" style={{ marginTop: 10 }}>
        <table className="sl-table sl-sites-table" data-testid="sl-sites-table">
          <thead>
            <tr>
              <th>選取</th><th>#</th><th>X</th><th>Y</th><th>Z</th><th>曲線</th>
              <th>膜厚 (nm) ±2σ</th>
              {cols.filter(c => !/厚度$/.test(c)).map(c => <th key={c}>{c} ±2σ</th>)}
              <th>R²</th><th>n@248</th><th>k@248</th><th>n@632.8</th><th>k@632.8</th><th>資料來源</th><th>狀態</th>
            </tr>
          </thead>
          <tbody>
            {sites.map((s, i) => {
              const st = siteStatus(s), f = s.fit && s.fit.ok ? s.fit : null;
              const cell = (label: string) => {
                if (!f) return '—';
                const p = f.params.find(q => q.label === label);
                if (!p || !p.fitted) return p ? `${fmt(p.value)}（固定）` : '—';
                return `${fmt(p.value, 7)} ± ${fmt(p.sigma2, 2)}`;
              };
              const thick = f?.params.find(p => p.kind === 'thickness');
              return (
                <tr key={s.no} className={i === active ? 'sl-row-active' : undefined} data-testid={`sl-site-row-${s.no}`} onClick={() => onSelect(i)} style={{ cursor: 'pointer' }}>
                  <td><input type="radio" name="sl-site" aria-label={`選取 site ${s.no}`} checked={i === active} onChange={() => onSelect(i)} /></td>
                  <td>{s.no}</td><td>{fmt(s.x, 5)}</td><td>{fmt(s.y, 5)}</td><td>{fmt(s.z, 5)}</td>
                  <td>{s.curve ? `${SOURCE[s.curve.source]} ${s.curve.points.length} 點` : '—'}</td>
                  <td>{f && thick ? (thick.fitted ? `${fmt(thick.value, 7)} ± ${fmt(thick.sigma2, 2)}` : `${fmt(thick.value, 7)}（固定）`) : '—'}</td>
                  {cols.filter(c => !/厚度$/.test(c)).map(c => <td key={c}>{cell(c)}</td>)}
                  <td>{f ? fmt(f.metrics.r2, 6) : '—'}</td>
                  <td>{f ? fmt(f.n248, 5) : '—'}</td><td>{f ? fmt(f.k248, 4) : '—'}</td><td>{f ? fmt(f.n6328, 5) : '—'}</td><td>{f ? fmt(f.k6328, 4) : '—'}</td>
                  <td>{f ? `來源：${SOURCE[f.source]}${f.source === 'screenshot' ? '（2σ 僅供參考）' : ''}` : s.seaFormat ? `SEA ${s.seaFormat}（匯入值）` : '—'}</td>
                  <td className={st.kind === 'error' ? 'sl-st-error' : st.kind === 'warn' ? 'sl-st-warn' : undefined}>{st.text}{f && f.warnings.some(w => !w.startsWith('來源：')) ? ' ⚠' : ''}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="sl-muted" style={{ marginTop: 6, fontSize: 11 }}>
        沒有曲線的點不會被擬合，也不會填入任何看起來像擬合結果的數值；表中只列程式擬合的結果（SEA 匯入值不在此表，見各點的「資料來源」）。
      </div>
    </section>
  );
}
