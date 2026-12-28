/**
 * 「編輯參數」 / 「進階參數…」 of the auto-fit page: the starting values, limits and fit switches of one layer (thickness and the model's
 * parameter table). Nothing reaches the project until 「套用」; 「取消」 changes nothing. Applying switches the layer to 自訂 initial values.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { fixed } from '../autofit/numfmt';
import { isOscModel, modelLabelIn } from '../autofit/layerModels';
import type { ParameterValue, Layer } from '../types/ellipsometry';
import { autoOf, hasTable } from './autoBridge';
import { useEscClose } from '../components/useEscClose';

/** A number box: 4 decimals while idle (full precision kept), exact number on focus, only typing changes it. */
function NumBox({ value, onChange, label, digits = 4 }: { value: number; onChange: (v: number) => void; label: string; digits?: number }) {
  const [draft, setDraft] = useState<string | null>(null);
  return <input type="text" inputMode="decimal" aria-label={label} className="ap-num" value={draft ?? (Number.isFinite(value) ? fixed(value, digits) : '')}
    onFocus={e => { setDraft(String(+value.toPrecision(15))); requestAnimationFrame(() => e.target.select()); }} onBlur={() => setDraft(null)}
    onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
    onChange={e => { setDraft(e.target.value); const t = e.target.value.trim(), v = Number(t); if (t !== '' && Number.isFinite(v)) onChange(v); }} />;
}

export interface ParamModalProps {
  open: boolean;
  layers: Layer[];
  layerId: string | null;
  disabled?: boolean;
  onClose: () => void;
  /** The edited layer (start = 自訂); refit = 套用並重新擬合. */
  onApply: (l: Layer, refit: boolean) => void;
}

export function AutoParamModal({ open, layers, layerId, disabled, onClose, onApply }: ParamModalProps) {
  const [id, setId] = useState<string | null>(layerId);
  useEffect(() => { if (open) setId(layerId ?? layers[0]?.id ?? null); }, [open, layerId]);   // eslint-disable-line react-hooks/exhaustive-deps
  const base = layers.find(l => l.id === id) ?? layers[0];
  const [draft, setDraft] = useState<Layer | null>(null);
  useEffect(() => { if (open && base) setDraft(JSON.parse(JSON.stringify(base)) as Layer); }, [open, base?.id]);   // eslint-disable-line react-hooks/exhaustive-deps
  const l = draft;
  const m = l ? autoOf(l).model : 'auto';
  const table = hasTable(m);
  const params = useMemo(() => (l ? Object.values(l.parameters) : []), [l]);
  // Esc closes the window only when nothing was edited (an unapplied edit is not thrown away by a key) and no fit is running
  const edited = !!l && !!base && JSON.stringify(l) !== JSON.stringify(base);
  useEscClose(open, onClose, edited || !!disabled);
  if (!open || !l || !base) return null;
  const setParam = (pid: string, patch: Partial<ParameterValue>) => setDraft({ ...l, parameters: { ...l.parameters, [pid]: { ...l.parameters[pid], ...patch } } });
  const setStart = (pid: string, v: number) => setParam(pid, { current: v, initial: v });
  const apply = (refit: boolean) => onApply(table ? { ...l, auto: { ...autoOf(l), start: 'user' } } : { ...l, auto: { ...autoOf(l), scan: false } }, refit);
  return (
    <div className="ui1-surface ui1-modal fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4" role="dialog" aria-modal="true" aria-label="編輯參數" data-testid="param-modal">
      <div className="ap-box">
        <div className="ap-head"><h2>編輯參數</h2>
          {layers.length > 1 && <label>層 <select aria-label="要編輯的層" value={base.id} onChange={e => setId(e.target.value)}>{layers.map((x, i) => <option key={x.id} value={x.id}>第 {i + 1} 層 {x.name}</option>)}</select></label>}
          <span className="ap-sub">{l.name}：{modelLabelIn(m, layers.length > 1)}</span>
          <button type="button" className="ap-x" aria-label="取消" onClick={onClose}>✕</button></div>
        <div className="ap-body">
          <p className="ap-note">改下面的初始值、上下限與擬合開關，再按「套用」。套用後這一層的初始值改為自訂（引擎照這張表擬合，關掉擬合的參數不會動，結果不會超出上下限）。</p>
          <table className="ap-table" data-testid="param-edit-table">
            <thead><tr><th>參數</th><th>初始值</th><th>下限</th><th>上限</th><th>擬合</th></tr></thead>
            <tbody>
              <tr data-testid="param-edit-thickness"><td>膜厚 (nm)</td>
                <td>{table ? <NumBox value={l.thickness} digits={2} label="膜厚 初始值" onChange={v => setDraft({ ...l, thickness: v, thicknessInitial: v })} /> : <span className="ap-muted">自動</span>}</td>
                <td><NumBox value={l.thicknessMin} digits={2} label="膜厚 下限" onChange={v => setDraft({ ...l, thicknessMin: v })} /></td>
                <td><NumBox value={l.thicknessMax} digits={2} label="膜厚 上限" onChange={v => setDraft({ ...l, thicknessMax: v })} /></td>
                <td>{table ? <input type="checkbox" aria-label="膜厚 擬合" checked={l.thicknessFit} onChange={e => setDraft({ ...l, thicknessFit: e.target.checked })} /> : null}</td></tr>
              {table && params.map(q => <tr key={q.id} data-testid="param-edit-row" data-param={q.id}><td title={q.name}>{q.name}</td>
                <td><NumBox value={q.current} label={`${q.id} 初始值`} onChange={v => setStart(q.id, v)} /></td>
                <td><NumBox value={q.min} label={`${q.id} 下限`} onChange={v => setParam(q.id, { min: v })} /></td>
                <td><NumBox value={q.max} label={`${q.id} 上限`} onChange={v => setParam(q.id, { max: v })} /></td>
                <td><input type="checkbox" aria-label={`${q.id} 擬合`} checked={q.fit} onChange={e => setParam(q.id, { fit: e.target.checked })} /></td></tr>)}
            </tbody>
          </table>
          {!table && <p className="ap-note">這個模型（{modelLabelIn(m, layers.length > 1)}）沒有參數表；只有膜厚範圍可以改。</p>}
          {table && isOscModel(m) && <p className="ap-note">振子個數在設定區的「振子數」改；改了個數會重建參數表。</p>}
        </div>
        <div className="ap-foot">
          <button type="button" data-testid="param-cancel" onClick={onClose}>取消</button>
          <span className="ap-spacer" />
          <button type="button" data-testid="param-apply" disabled={disabled} onClick={() => apply(false)}>只套用</button>
          <button type="button" className="primary" data-testid="param-apply-refit" disabled={disabled} onClick={() => apply(true)}>套用並重新擬合</button>
        </div>
      </div>
    </div>
  );
}
