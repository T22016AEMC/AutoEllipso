/**
 * 「匯入」: the importer of both fit pages. CompleteEASE .SE, vertical and horizontal CSV, drag-and-drop, column mapping and
 * multi-site files. Nothing is changed in the project until 「使用這份資料」 is pressed.
 */
import { useEffect, useMemo, useState } from 'react';
import { describeColumns, PsiColumns } from '../semilab/fileImport';
import { DropZone } from '../semilab/DropZone';
import { NumInput } from '../semilab/NumInput';
import { download } from '../autofit/exports';
import { describeSite, DEFAULT_AOI, importBytes, ImportedSite, ImportNeedsMapping, ImportOk, withAoi } from '../autofit/importData';
import { seToCsv } from '../autofit/seFile';
import { ColumnMapper } from './AutoResult';
import { useEscClose } from '../components/useEscClose';

export interface ImportedData { fileName: string; sites: ImportedSite[]; notes: string[] }
const fmt = (v: number, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : '—');

export function ImportModal({ open, onClose, onImported, initialFile }: { open: boolean; onClose: () => void; onImported: (d: ImportedData) => void; initialFile?: File | null }) {
  const [file, setFile] = useState<{ name: string; buf: ArrayBuffer } | null>(null);
  const [data, setData] = useState<ImportOk | null>(null);
  const [mapping, setMapping] = useState<ImportNeedsMapping | null>(null);
  const [cols, setCols] = useState<PsiColumns | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [aoi, setAoi] = useState(DEFAULT_AOI);

  const load = (name: string, buf: ArrayBuffer, columns?: PsiColumns) => {
    setError(null); setMapping(null); setData(null);
    try {
      const r = importBytes(name, buf, columns);
      if (r.status === 'needsMapping') { setMapping(r); setCols({ x: r.partial.x ?? 0, unit: r.partial.unit ?? 'nm', psi: r.partial.psi ?? 1, delta: r.partial.delta ?? 2, aoi: r.partial.aoi ?? null, site: r.partial.site ?? null }); return; }
      setData(r);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const onFiles = async (files: File[]) => { const f = files[0]; if (!f) return; const buf = await f.arrayBuffer(); setFile({ name: f.name, buf }); load(f.name, buf); };
  useEffect(() => { if (open && initialFile) void onFiles([initialFile]); else if (!open) { setFile(null); setData(null); setMapping(null); setError(null); } /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [open, initialFile]);

  const sites = useMemo(() => (data ? (data.needsAoi ? withAoi(data.sites, aoi) : data.sites) : []), [data, aoi]);
  const info = useMemo(() => (sites.length ? describeSite(sites[0].points) : null), [sites]);
  useEscClose(open, onClose, !!file || !!data || !!mapping);   // a file is loaded and not used yet: Esc does not throw it away
  if (!open) return null;
  const name = file ? file.name.replace(/\.[^.]+$/, '') : '';

  return (
    <div className="ui1-surface ui1-modal fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4" role="dialog" aria-label="匯入量測資料" data-testid="import-modal">
      <div className="sl-card" style={{ width: 'min(760px, 100%)', maxHeight: '92vh', overflow: 'auto', margin: 0 }}>
        <div className="sl-result-head" style={{ flexWrap: 'nowrap' }}><h2>匯入 Ψ/Δ 量測資料</h2><button onClick={onClose} aria-label="關閉" data-testid="import-close" style={{ marginLeft: 'auto' }}>✕</button></div>
        <DropZone title="拖放 Ψ/Δ 檔到這裡，或點選" hint="CompleteEASE .SE、直式 CSV（波長、AOI、Ψ、Δ）、橫式 CSV（Psi 65.00、Delta 65.00…）；nm、µm 或 eV" testId="af-drop" accept=".se,.SE,.csv,.txt,.dat" onFiles={onFiles} />
        {data && info && <div className="uf-fileinfo" data-testid="af-fileinfo">
          <b>{data.fileName}</b>：{data.format === 'se' ? 'CompleteEASE .SE' : data.format === 'horizontal' ? '橫式表格' : '直式表格'}；
          {sites.length > 1 ? `${sites.length} 點；` : ''}角度 {info.angles.length ? info.angles.map(a => `${a}°`).join('、') : '—'}；波長 {fmt(info.minNm)}–{fmt(info.maxNm)} nm；{info.count} 筆{sites.length > 1 ? '（第 1 點）' : ''}
          {data.se && <> ；量測時間 <span data-testid="af-se-time">{data.se.measuredAt ?? '（檔內沒有）'}</span>
            <button className="sl-linkbtn" style={{ marginLeft: 8 }} data-testid="af-se-csv" onClick={() => download(`${name}_Psi_Delta.csv`, seToCsv(data.se!))}>Ψ/Δ 另存 CSV</button></>}
          {data.needsAoi && <div style={{ marginTop: 4 }}><label>檔內沒有入射角，使用 <NumInput label="入射角 (°)" value={aoi} onCommit={v => { if (v > 0 && v < 90) setAoi(v); }} width={60} /> °</label></div>}
          {data.notes.length > 0 && <ul className="sl-notes">{data.notes.map((n, i) => <li key={i} className="sl-muted">{n}</li>)}</ul>}
        </div>}
        {mapping && cols && <ColumnMapper m={mapping} cols={cols} setCols={setCols} onUse={() => file && load(file.name, file.buf, cols)} />}
        {error && <div className="sl-errbox" role="alert" data-testid="af-error">{error}</div>}
        <div className="sl-buttons" style={{ marginTop: 10 }}>
          <button className="primary" data-testid="import-use" disabled={!data || !sites.length} onClick={() => { if (data) { onImported({ fileName: data.fileName, sites, notes: data.notes }); onClose(); } }}>使用這份資料</button>
          <button onClick={onClose}>取消</button>
          <span className="sl-muted" style={{ fontSize: 11 }}>{mapping ? describeColumns(cols!, mapping.header) : '多個量測點的檔案會逐點擬合；手動擬合用第 1 點。'}</span>
        </div>
      </div>
    </div>
  );
}
