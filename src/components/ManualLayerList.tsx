import React, { useState } from 'react';
import { uncIface, uncRough, uncThickness, type Uncertainty } from '../autofit/uncertainty';
import { pmText } from './UncertaintyBits';
import type { MLayer, MLayerType, MMix, MThickness } from '../autofit/manualFit';
import { ifaceOf, LAYER_TYPE_LABEL, surfaceOf, thicknessOf } from '../autofit/manualStack';
import { Num } from './ManualModelEditor';

/** A change of a mixed layer: switched on or off, or its thickness, limits or fit switch. */
export type MixPatch = { on?: boolean } & Partial<MThickness>;

/** The thickness of a mixed layer (surface roughness or interface): (fit) mark, value, limits and ±; shown only while the layer is on. */
function MixThickness({ id, label, m, locked, pm, onChange }: { id: string; label: string; m: MMix; locked: boolean; pm: string; onChange: (p: MixPatch) => void }) {
  const [open, setOpen] = useState(false), t = m.thickness;
  return (
    <>
      <span className="mm-cell">
        <button type="button" className={`mm-fitmark ${t.fit ? 'on' : 'off'}`} data-testid={`${id}-d-fit`} aria-pressed={t.fit} aria-label={`${label}厚度 ${t.fit ? '擬合中，按一下改為固定' : '固定，按一下改為擬合'}`} disabled={locked} onClick={() => onChange({ fit: !t.fit })}>{t.fit ? '(fit)' : '(fix)'}</button>
        <Num label={`${label}厚度 值`} testId={`${id}-d-value`} value={t.value} disabled={locked} bold={t.fit} digits={2} onChange={v => onChange({ value: v })} />
        <button type="button" className="mm-more" aria-expanded={open} aria-label={`${label}厚度 上下限`} data-testid={`${id}-d-bounds`} onClick={e => { e.stopPropagation(); setOpen(o => !o); }}>{open ? '▴' : '▾'}</button>
        {pm && <span className="mm-pm mm-pm-inline" data-testid={`${id}-d-pm`}>{pm}</span>}
      </span>
      {open && <span className="mm-bounds" onClick={e => e.stopPropagation()}>下限 <Num label={`${label}厚度 下限`} testId={`${id}-d-min`} digits={2} value={t.min} disabled={locked} onChange={v => onChange({ min: v })} />　上限 <Num label={`${label}厚度 上限`} testId={`${id}-d-max`} digits={2} value={t.max} disabled={locked} onChange={v => onChange({ max: v })} /></span>}
    </>
  );
}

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
  /** Surface roughness layer (the fixed first row) and the interface layers (one per layer, under its row). */
  onSurface: (patch: MixPatch) => void;
  onIface: (i: number, patch: MixPatch) => void;
}

/** The layers of the model, top → bottom, one row each; the last row is the substrate and oxide layer. */
export function LayerList(p: LayerListProps) {
  const n = p.layers.length;
  const [openD, setOpenD] = useState<Set<string>>(new Set());
  const toggleD = (k: string) => setOpenD(s => { const x = new Set(s); if (x.has(k)) x.delete(k); else x.add(k); return x; });
  const [openI, setOpenI] = useState<Set<string>>(new Set());   // layers whose interface layer row is expanded
  const toggleI = (k: string) => setOpenI(s => { const x = new Set(s); if (x.has(k)) x.delete(k); else x.add(k); return x; });
  const surface = surfaceOf(p.layers);
  return (
    <div className="mm-layers" data-testid="layer-list" aria-label="層">
      <table className="mm-table mm-layertable">
        <thead><tr><th>#</th><th>名稱</th><th>類型</th><th>膜厚 (nm)</th>
          <th className="mm-addcell"><span className="mm-add" role="group" aria-label="新增層">
            <button type="button" data-testid="layer-add" disabled={p.locked || !!p.addBlocked} title={p.addBlocked ?? '在選取的層上面新增一層（預設 Cauchy，50 nm）'} onClick={p.onAdd}>新增層</button>
            <span className="mm-muted" data-testid="layer-add-note">{p.addBlocked ?? `${n} / 3 層`}</span>
          </span></th></tr></thead>
        <tbody>
          <tr className="mm-mixrow" data-testid="surface-row">
            <td />
            <td colSpan={2}>
              <label className="mm-mixlabel" title="最上層材料與 50% 空氣的 Bruggeman 有效介質層；只擬合厚度。">
                <input type="checkbox" data-testid="surface-on" disabled={p.locked} checked={surface.on} onChange={e => p.onSurface({ on: e.target.checked })} /> 表面粗糙層
              </label>
              {!surface.on && <span className="mm-muted"> （最上層材料＋50% 空氣，預設關閉）</span>}
            </td>
            <td>{surface.on ? <MixThickness id="surface" label="表面粗糙層" m={surface} locked={p.locked} pm={pmText(uncRough(p.unc))} onChange={p.onSurface} /> : <span className="mm-muted">關閉</span>}</td>
            <td />
          </tr>
          {p.layers.map((l, i) => {
            const t = thicknessOf(l), id = `layer-${i}`, iface = ifaceOf(l), ifaceOpen = iface.on || openI.has(l.id);
            return (
              <React.Fragment key={l.id}>
              <tr data-testid={`layer-row-${i}`} className={i === p.selected ? 'mm-selected' : ''} aria-selected={i === p.selected} onClick={() => p.onSelect(i)}>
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
                    <button type="button" className="mm-more mm-ifacebtn" aria-expanded={ifaceOpen} aria-label={`第 ${i + 1} 層下方介面層`} data-testid={`${id}-iface-toggle`} onClick={e => { e.stopPropagation(); toggleI(l.id); }}>介面層{iface.on ? ' ✓' : ''}{ifaceOpen ? ' ▴' : ' ▾'}</button>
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
              {ifaceOpen && (
                <tr className="mm-mixrow" data-testid={`iface-row-${i}`}>
                  <td />
                  <td colSpan={2}>
                    <label className="mm-mixlabel" title="這一層與其下方介質（下一層、氧化層或基板）各 50% 的 Bruggeman 有效介質層；只擬合厚度，厚度計入總膜厚。">
                      <input type="checkbox" data-testid={`${id}-iface-on`} disabled={p.locked} checked={iface.on} onChange={e => p.onIface(i, { on: e.target.checked })} /> 下方介面層
                    </label>
                    {!iface.on && <span className="mm-muted"> （上下兩種材料各 50%，預設關閉）</span>}
                  </td>
                  <td>{iface.on ? <MixThickness id={`${id}-iface`} label={`第 ${i + 1} 層下方介面層`} m={iface} locked={p.locked} pm={pmText(uncIface(p.unc, i))} onChange={patch => p.onIface(i, patch)} /> : <span className="mm-muted">關閉</span>}</td>
                  <td />
                </tr>
              )}
              </React.Fragment>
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
