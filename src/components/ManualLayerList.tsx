import React, { useState } from 'react';
import { uncThickness, type Uncertainty } from '../autofit/uncertainty';
import { pmText } from './UncertaintyBits';
import type { MLayer, MLayerType, MThickness } from '../autofit/manualFit';
import { LAYER_TYPE_LABEL, thicknessOf } from '../autofit/manualStack';
import { Num } from './ManualModelEditor';

export interface LayerListProps {
  layers: MLayer[];
  selected: number;
  locked: boolean;
  /** One line about the substrate and the oxide layer (the last row), and the button that opens 擬合設定. */
  substrateText: string;
  onOpenSettings: () => void;
  onSelect: (i: number) => void;
  onName: (i: number, name: string) => void;
  onType: (i: number, type: MLayerType) => void;
  onThickness: (i: number, patch: Partial<MThickness>) => void;
  onMove: (i: number, dir: -1 | 1) => void;
  onDuplicate: (i: number) => void;
  onDelete: (i: number) => void;
  onAdd: () => void;
  /** Why 新增層 cannot be used (null = it can). */
  addBlocked: string | null;
  /** ± of the last 擬合 (shown next to the thickness), or null. */
  unc?: Uncertainty | null;
}

/** The layers of the model, top → bottom, one row each; the last row is the substrate and oxide layer. */
export function LayerList(p: LayerListProps) {
  const n = p.layers.length;
  const [openD, setOpenD] = useState<Set<string>>(new Set());
  const toggleD = (k: string) => setOpenD(s => { const x = new Set(s); if (x.has(k)) x.delete(k); else x.add(k); return x; });
  return (
    <div className="mm-layers" data-testid="layer-list" aria-label="層">
      <table className="mm-table mm-layertable">
        <thead><tr><th>#</th><th>名稱</th><th>類型</th><th>膜厚 (nm)</th>
          <th className="mm-addcell"><span className="mm-add" role="group" aria-label="新增層">
            <button type="button" data-testid="layer-add" disabled={p.locked || !!p.addBlocked} title={p.addBlocked ?? '在選取的層上面新增一層（預設 Cauchy，50 nm）'} onClick={p.onAdd}>新增層</button>
            <span className="mm-muted" data-testid="layer-add-note">{p.addBlocked ?? `${n} / 3 層`}</span>
          </span></th></tr></thead>
        <tbody>
          {p.layers.map((l, i) => {
            const t = thicknessOf(l), id = `layer-${i}`;
            return (
              <tr key={l.id} data-testid={`layer-row-${i}`} className={i === p.selected ? 'mm-selected' : ''} aria-selected={i === p.selected} onClick={() => p.onSelect(i)}>
                <td><button type="button" className="mm-link" data-testid={`${id}-select`} aria-label={`選第 ${i + 1} 層`} onClick={() => p.onSelect(i)}>{i + 1}</button></td>
                <td><input aria-label={`第 ${i + 1} 層名稱`} data-testid={`${id}-name`} className="mm-name" disabled={p.locked} value={l.name} onChange={e => p.onName(i, e.target.value)} onFocus={() => p.onSelect(i)} /></td>
                <td>
                  <select aria-label={`第 ${i + 1} 層類型`} data-testid={`${id}-type`} className="mm-select" disabled={p.locked} value={l.type} onChange={e => p.onType(i, e.target.value as MLayerType)}>
                    {(Object.keys(LAYER_TYPE_LABEL) as MLayerType[]).map(k => <option key={k} value={k}>{LAYER_TYPE_LABEL[k]}</option>)}
                  </select>
                </td>
                <td>
                  <span className="mm-cell">
                    <button type="button" className={`mm-fitmark ${t.fit ? 'on' : 'off'}`} data-testid={`${id}-d-fit`} aria-pressed={t.fit} aria-label={`第 ${i + 1} 層膜厚 ${t.fit ? '擬合中，按一下改為固定' : '固定，按一下改為擬合'}`} disabled={p.locked} onClick={() => p.onThickness(i, { fit: !t.fit })}>{t.fit ? '(fit)' : '(fix)'}</button>
                    <Num label={`第 ${i + 1} 層膜厚 值`} testId={`${id}-d-value`} value={t.value} disabled={p.locked} bold={t.fit} digits={2} onChange={v => p.onThickness(i, { value: v })} />
                    <button type="button" className="mm-more" aria-expanded={openD.has(l.id)} aria-label={`第 ${i + 1} 層膜厚 上下限`} data-testid={`${id}-d-bounds`} onClick={e => { e.stopPropagation(); toggleD(l.id); }}>{openD.has(l.id) ? '▴' : '▾'}</button>
                    {pmText(uncThickness(p.unc, i)) && <span className="mm-pm mm-pm-inline" data-testid={`${id}-d-pm`}>{pmText(uncThickness(p.unc, i))}</span>}
                  </span>
                  {openD.has(l.id) && <span className="mm-bounds" onClick={e => e.stopPropagation()}>下限 <Num label={`第 ${i + 1} 層膜厚 下限`} testId={`${id}-d-min`} digits={2} value={t.min} disabled={p.locked} onChange={v => p.onThickness(i, { min: v })} />　上限 <Num label={`第 ${i + 1} 層膜厚 上限`} testId={`${id}-d-max`} digits={2} value={t.max} disabled={p.locked} onChange={v => p.onThickness(i, { max: v })} /></span>}
                </td>
                <td className="mm-actions">
                  <button type="button" data-testid={`${id}-up`} aria-label={`第 ${i + 1} 層上移`} disabled={p.locked || i === 0} onClick={e => { e.stopPropagation(); p.onMove(i, -1); }}>上移</button>
                  <button type="button" data-testid={`${id}-down`} aria-label={`第 ${i + 1} 層下移`} disabled={p.locked || i === n - 1} onClick={e => { e.stopPropagation(); p.onMove(i, 1); }}>下移</button>
                  <button type="button" data-testid={`${id}-dup`} aria-label={`複製第 ${i + 1} 層`} disabled={p.locked || n >= 3} title={n >= 3 ? '已有 3 層，最多 3 層' : undefined} onClick={e => { e.stopPropagation(); p.onDuplicate(i); }}>複製</button>
                  <button type="button" data-testid={`${id}-del`} aria-label={`刪除第 ${i + 1} 層`} disabled={p.locked || n <= 1} title={n <= 1 ? '至少要有一層' : undefined} onClick={e => { e.stopPropagation(); p.onDelete(i); }}>刪除</button>
                </td>
              </tr>
            );
          })}
          <tr className="mm-substraterow" data-testid="layer-substrate-row">
            <td />
            <td colSpan={4}><span className="mm-lab">基板與氧化層</span>　<span data-testid="substrate-text">{p.substrateText}</span>　<button type="button" className="mm-link" onClick={p.onOpenSettings}>修改…</button></td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}
