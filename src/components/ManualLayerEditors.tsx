import React, { useRef, useState } from 'react';
import type { MCauchyLayer, MNkLayer, MParam, MThickness } from '../autofit/manualFit';
import { nkSummaryText, readNkFile } from '../autofit/nkFile';
import { Bounds, Cell, Num, type ParamPatch } from './ManualModelEditor';

/** Thickness with its limits (the same boxes and test ids as the oscillator table's). */
export function ThicknessField({ t, locked, onThickness }: { t: MThickness; locked: boolean; onThickness: (patch: Partial<MThickness>) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mm-field">
      <span className="mm-lab">膜厚 (nm)</span>
      <span className="mm-cell">
        <button type="button" className={`mm-fitmark ${t.fit ? 'on' : 'off'}`} data-testid="d-fit" aria-pressed={t.fit} aria-label={`膜厚 ${t.fit ? '擬合中，按一下改為固定' : '固定，按一下改為擬合'}`} disabled={locked} onClick={() => onThickness({ fit: !t.fit })}>{t.fit ? '(fit)' : '(fix)'}</button>
        <Num label="膜厚 值" testId="d-value" value={t.value} disabled={locked} bold={t.fit} digits={2} onChange={v => onThickness({ value: v })} />
        <button type="button" className="mm-more" aria-expanded={open} aria-label="膜厚 上下限" data-testid="d-bounds" onClick={() => setOpen(o => !o)}>{open ? '▴' : '▾'}</button>
      </span>
      {open && <span className="mm-bounds">下限 <Num label="膜厚 下限" testId="d-min" digits={2} value={t.min} disabled={locked} onChange={v => onThickness({ min: v })} />　上限 <Num label="膜厚 上限" testId="d-max" digits={2} value={t.max} disabled={locked} onChange={v => onThickness({ max: v })} /></span>}
    </div>
  );
}

/** Cauchy layer: n = A + B/λ² + C/λ⁴ (λ in µm), k = 0; C is fixed at 0 until it is released. */
export function CauchyEditor({ layer, locked, onParam, onThickness }: { layer: MCauchyLayer; locked: boolean; onParam: (id: string, patch: ParamPatch) => void; onThickness: (patch: Partial<MThickness>) => void }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (k: string) => setOpen(s => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  return (
    <div className="mm-editor" aria-label="Cauchy 層" data-testid="cauchy-editor">
      <section className="mm-block"><ThicknessField t={layer.thickness} locked={locked} onThickness={onThickness} /></section>
      <table className="mm-table" aria-label="Cauchy 參數">
        <thead><tr>{layer.params.map(p => <th key={p.id}>{p.name}</th>)}</tr></thead>
        <tbody>
          <tr>{layer.params.map((p: MParam) => <Cell key={p.id} p={p} id={`cauchy-${p.id}`} label={p.id} locked={locked} digits={p.id === 'A' ? 4 : 5} open={open.has(p.id)} onOpen={() => toggle(p.id)} onParam={patch => onParam(p.id, patch)} />)}</tr>
          {layer.params.some(p => open.has(p.id)) && <tr className="mm-boundrow"><td colSpan={3}>{layer.params.filter(p => open.has(p.id)).map(p => <Bounds key={p.id} p={p} id={`cauchy-${p.id}`} label={p.id} locked={locked} onParam={patch => onParam(p.id, patch)} />)}</td></tr>}
        </tbody>
      </table>
      <p className="mm-muted">n = A + B/λ² + C/λ⁴（λ 以 µm 計），k = 0。C 預設固定為 0。</p>
    </div>
  );
}

/** Known n/k layer: the table from a file (n, k fixed); only the thickness is fitted. */
export function NkEditor({ layer, locked, onImport, onThickness }: { layer: MNkLayer; locked: boolean; onImport: (nk: MNkLayer['nk']) => void; onThickness: (patch: Partial<MThickness>) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const has = layer.nk.wavelengthNm.length > 0;
  const pick = async (f: File) => {
    try {
      const t = readNkFile(await f.text(), f.name);
      setError(''); onImport({ name: t.name, wavelengthNm: t.wavelengthNm, n: t.n, k: t.k });
    } catch (e) { setError(`無法讀取「${f.name}」：${(e as Error).message}目前的 n/k 沒有改動。`); }
  };
  return (
    <div className="mm-editor" aria-label="已知 n/k 層" data-testid="nk-editor">
      <section className="mm-block"><ThicknessField t={layer.thickness} locked={locked} onThickness={onThickness} /></section>
      <div className="mm-add">
        <input ref={input} type="file" accept=".csv,.txt,.dat,.nk,.tsv,text/plain,text/csv" style={{ display: 'none' }} data-testid="nk-layer-file" onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void pick(f); }} />
        <button type="button" data-testid="nk-layer-import" disabled={locked} onClick={() => input.current?.click()}>{has ? '換一個 n/k 檔…' : '匯入 n/k 檔…'}</button>
        <span data-testid="nk-layer-summary" className={has ? '' : 'mm-none'}>{has ? nkSummaryText(layer.nk.name, layer.nk) : '還沒有 n/k 檔；n、k 固定，只擬合膜厚。'}</span>
      </div>
      {error && <p role="alert" className="mp-alert" data-testid="nk-layer-error">{error}</p>}
    </div>
  );
}
