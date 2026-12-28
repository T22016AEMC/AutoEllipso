import React, { useState } from 'react';
import { fixed } from '../autofit/numfmt';
import { MAX_OSCS, OSC_TYPES, OSC_TYPE_LABEL, type MModel, type MOsc, type MParam, type OscType } from '../autofit/manualFit';
import { uncParam, type Uncertainty } from '../autofit/uncertainty';
import { pmText } from './UncertaintyBits';

/** Display only: parameters 4 decimals, thickness 2. The value that is computed and saved keeps its full precision. */
export const showParam = (v: number) => (Number.isFinite(v) ? fixed(v, 4) : '—');
export const showThickness = (v: number) => (Number.isFinite(v) ? fixed(v, 2) : '—');
const full = (v: number) => String(+v.toPrecision(15));

export type ParamPatch = Partial<Pick<MParam, 'value' | 'min' | 'max' | 'fit'>>;

/** A number box. While it is not being edited it shows the rounded value; clicking in shows the exact one; only typing changes the number. */
export function Num({ label, value, onChange, disabled, testId, digits = 4, bold }: { label: string; value: number; onChange: (v: number) => void; disabled?: boolean; testId?: string; digits?: number; bold?: boolean }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input aria-label={label} data-testid={testId} type="text" inputMode="decimal" disabled={disabled} className={`mm-num${bold ? ' mm-fit' : ''}`}
      value={draft ?? (Number.isFinite(value) ? fixed(value, digits) : '')}
      onFocus={e => { setDraft(full(value)); requestAnimationFrame(() => e.target.select()); }}
      onChange={e => { setDraft(e.target.value); const t = e.target.value.trim(); const v = Number(t); if (t !== '' && Number.isFinite(v)) onChange(v); }}
      onBlur={() => setDraft(null)} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
  );
}

/** One parameter: (fit) mark that switches fitting on/off, the value, and a small button that opens its limits. */
export function Cell({ p, id, label, locked, onParam, open, onOpen, digits, pm }: { p: MParam | undefined; id: string; label: string; locked: boolean; onParam: (patch: ParamPatch) => void; open: boolean; onOpen: () => void; digits?: number; pm?: string }) {
  if (!p) return <td className="mm-empty" />;
  return (
    <td>
      <span className="mm-cell">
        <button type="button" className={`mm-fitmark ${p.fit ? 'on' : 'off'}`} data-testid={`${id}-fit`} aria-pressed={p.fit} aria-label={`${label} ${p.fit ? '擬合中，按一下改為固定' : '固定，按一下改為擬合'}`} disabled={locked} onClick={() => onParam({ fit: !p.fit })}>{p.fit ? '(fit)' : '(fix)'}</button>
        <Num label={`${label} 值`} testId={`${id}-value`} value={p.value} disabled={locked} bold={p.fit} digits={digits} onChange={v => onParam({ value: v })} />
        <button type="button" className="mm-more" aria-expanded={open} aria-label={`${label} 上下限`} data-testid={`${id}-bounds`} onClick={onOpen}>{open ? '▴' : '▾'}</button>
        {pm && <span className="mm-pm" data-testid={`${id}-pm`}>{pm}</span>}
      </span>
    </td>
  );
}
export function Bounds({ p, id, label, locked, onParam }: { p: MParam; id: string; label: string; locked: boolean; onParam: (patch: ParamPatch) => void }) {
  return (
    <span className="mm-bounds">{label}　下限 <Num label={`${label} 下限`} testId={`${id}-min`} value={p.min} disabled={locked} onChange={v => onParam({ min: v })} />　上限 <Num label={`${label} 上限`} testId={`${id}-max`} value={p.max} disabled={locked} onChange={v => onParam({ max: v })} /></span>
  );
}

export interface ModelEditorProps {
  model: MModel;
  locked: boolean;
  /** One line about the substrate and the oxide layer, and the button that opens 擬合設定. */
  substrateText: string;
  onOpenSettings: () => void;
  /** Several layers: the layer list shows the substrate, so the editor does not repeat it. */
  hideSubstrate?: boolean;
  /** Several layers or one: the layer list has the thickness (and its limits), so the editor does not repeat it. */
  hideThickness?: boolean;
  /** ± of the last 擬合 and the layer this editor belongs to. */
  unc?: Uncertainty | null;
  layerIndex?: number;
  onParam: (osc: string | null, param: string, patch: ParamPatch) => void;
  onThickness: (patch: Partial<MModel['thickness']>) => void;
  onType: (osc: string, type: OscType) => void;
  onAdd: (type: OscType) => void;
  onDuplicate: (osc: string) => void;
  onDelete: (osc: string) => void;
}

/** CompleteEASE-like model table: thickness, substrate, ε∞ and poles, then one row per oscillator (any mix of types). */
export function ModelEditor(p: ModelEditorProps) {
  const { model: m, locked } = p;
  const [addType, setAddType] = useState<OscType>('gaussian');
  const [openKeys, setOpenKeys] = useState<Set<string>>(new Set());
  const [freeOpen, setFreeOpen] = useState<Set<string>>(new Set());
  const toggle = (k: string) => setOpenKeys(s => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const toggleFree = (k: string) => setFreeOpen(s => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const t = m.thickness;
  const eps = (id: string) => m.eps.find(e => e.id === id);
  const pmOf = (id: string) => (p.unc ? pmText(uncParam(p.unc, p.layerIndex ?? 0, id)) : '');
  const epsCell = (id: string, label: string, digits?: number) => {
    const q = eps(id)!, key = `eps:${id}`;
    return (
      <div className="mm-field" key={id}>
        <span className="mm-lab">{label}</span>
        <span className="mm-cell">
          <button type="button" className={`mm-fitmark ${q.fit ? 'on' : 'off'}`} data-testid={`eps-${id}-fit`} aria-pressed={q.fit} aria-label={`${label} ${q.fit ? '擬合中，按一下改為固定' : '固定，按一下改為擬合'}`} disabled={locked} onClick={() => p.onParam(null, id, { fit: !q.fit })}>{q.fit ? '(fit)' : '(fix)'}</button>
          <Num label={`${label} 值`} testId={`eps-${id}-value`} value={q.value} disabled={locked} bold={q.fit} digits={digits} onChange={v => p.onParam(null, id, { value: v })} />
          <button type="button" className="mm-more" aria-expanded={openKeys.has(key)} aria-label={`${label} 上下限`} data-testid={`eps-${id}-bounds`} onClick={() => toggle(key)}>{openKeys.has(key) ? '▴' : '▾'}</button>
          {pmOf(key) && <span className="mm-pm" data-testid={`eps-${id}-pm`}>{pmOf(key)}</span>}
        </span>
        {openKeys.has(key) && <Bounds p={q} id={`eps-${id}`} label={label} locked={locked} onParam={patch => p.onParam(null, id, patch)} />}
      </div>
    );
  };
  return (
    <div className="mm-editor" aria-label="模型" data-testid="osc-editor">
      {!(p.hideThickness && p.hideSubstrate) && <section className="mm-block" aria-label="膜厚、基板與氧化層">
        {!p.hideThickness && <div className="mm-field">
          <span className="mm-lab">膜厚 (nm)</span>
          <span className="mm-cell">
            <button type="button" className={`mm-fitmark ${t.fit ? 'on' : 'off'}`} data-testid="d-fit" aria-pressed={t.fit} aria-label={`膜厚 ${t.fit ? '擬合中，按一下改為固定' : '固定，按一下改為擬合'}`} disabled={locked} onClick={() => p.onThickness({ fit: !t.fit })}>{t.fit ? '(fit)' : '(fix)'}</button>
            <Num label="膜厚 值" testId="d-value" value={t.value} disabled={locked} bold={t.fit} digits={2} onChange={v => p.onThickness({ value: v })} />
            <button type="button" className="mm-more" aria-expanded={openKeys.has('d')} aria-label="膜厚 上下限" data-testid="d-bounds" onClick={() => toggle('d')}>{openKeys.has('d') ? '▴' : '▾'}</button>
          </span>
          {openKeys.has('d') && (
            <span className="mm-bounds">下限 <Num label="膜厚 下限" testId="d-min" digits={2} value={t.min} disabled={locked} onChange={v => p.onThickness({ min: v })} />　上限 <Num label="膜厚 上限" testId="d-max" digits={2} value={t.max} disabled={locked} onChange={v => p.onThickness({ max: v })} /></span>
          )}
        </div>}
        {!p.hideSubstrate && <div className="mm-field mm-wide"><span className="mm-lab">基板與氧化層</span><span data-testid="substrate-text">{p.substrateText}</span> <button type="button" className="mm-link" onClick={p.onOpenSettings}>修改…</button></div>}
      </section>}
      <section className="mm-block" aria-label="ε∞ 與極點">
        {epsCell('eps_inf', 'ε∞')}
        {epsCell('uv_amp', 'UV 極點 振幅')}
        {epsCell('uv_e', 'UV 極點 能量 (eV)')}
        {epsCell('ir_amp', 'IR 極點 振幅')}
      </section>
      <table className="mm-table" aria-label="振子">
        <thead><tr><th>#</th><th>類型</th><th>振幅</th><th>中心能量 (eV)</th><th>寬度 (eV)</th><th>Eg (eV)</th><th>操作</th></tr></thead>
        <tbody>
          {m.oscs.length === 0 && <tr><td colSpan={7} className="mm-none">還沒有振子；用下面的「新增」加一個。</td></tr>}
          {m.oscs.map((o: MOsc, i) => {
            const id = `osc-${i}`, label = `項 ${i + 1}`;
            const typeSel = (
              <select aria-label={`${label} 類型`} data-testid={`${id}-type`} className="mm-select" disabled={locked} value={o.type} onChange={e => p.onType(o.id, e.target.value as OscType)}>
                {OSC_TYPES.map(k => <option key={k} value={k}>{OSC_TYPE_LABEL[k]}</option>)}
              </select>
            );
            const actions = (
              <td className="mm-actions">
                <button type="button" data-testid={`${id}-dup`} disabled={locked || m.oscs.length >= MAX_OSCS} onClick={() => p.onDuplicate(o.id)}>複製</button>
                <button type="button" data-testid={`${id}-del`} disabled={locked} onClick={() => p.onDelete(o.id)}>刪除</button>
              </td>
            );
            if (o.type === 'free') {
              const nFit = o.params.filter(q => q.fit).length, isOpen = freeOpen.has(o.id), n = o.knots?.length ?? 0;
              return (
                <React.Fragment key={o.id}>
                  <tr data-testid={id}>
                    <td>{i + 1}</td><td>{typeSel}</td>
                    <td colSpan={4} className="mm-freesum">{n} 個控制點（{o.knots?.[0]?.toFixed(0)}–{o.knots?.[n - 1]?.toFixed(0)} nm），δε1 與 δε2 各一組；擬合中 {nFit}／{o.params.length}　<button type="button" className="mm-link" data-testid={`${id}-expand`} aria-expanded={isOpen} onClick={() => toggleFree(o.id)}>{isOpen ? '收起控制點' : '展開控制點'}</button></td>
                    {actions}
                  </tr>
                  {isOpen && (
                    <tr><td /><td colSpan={6}>
                      <table className="mm-sub"><thead><tr><th>波長 (nm)</th><th>δε1</th><th>δε2</th></tr></thead>
                        <tbody>{(o.knots ?? []).map((w, j) => {
                          const R = o.params[j], I = o.params[n + j];
                          return <tr key={j}><td>{w.toFixed(0)}</td>
                            <Cell p={R} id={`${id}-${R.id}`} label={`${label} δε1 @ ${w.toFixed(0)} nm`} locked={locked} digits={4} open={openKeys.has(`${o.id}:${R.id}`)} onOpen={() => toggle(`${o.id}:${R.id}`)} onParam={patch => p.onParam(o.id, R.id, patch)} />
                            <Cell p={I} id={`${id}-${I.id}`} label={`${label} δε2 @ ${w.toFixed(0)} nm`} locked={locked} digits={4} open={openKeys.has(`${o.id}:${I.id}`)} onOpen={() => toggle(`${o.id}:${I.id}`)} onParam={patch => p.onParam(o.id, I.id, patch)} />
                          </tr>;
                        })}</tbody></table>
                      {o.params.filter(q => openKeys.has(`${o.id}:${q.id}`)).map(q => <div key={q.id}><Bounds p={q} id={`${id}-${q.id}`} label={q.name} locked={locked} onParam={patch => p.onParam(o.id, q.id, patch)} /></div>)}
                    </td></tr>
                  )}
                </React.Fragment>
              );
            }
            const get = (k: string) => o.params.find(q => q.id === k);
            // Drude: strength in the 振幅 column, collision rate in the 寬度 column
            const cols: (string | null)[] = o.type === 'drude' ? ['P', null, 'G', null] : o.type === 'tauc-lorentz' ? ['A', 'E', 'C', 'Eg'] : ['A', 'E', 'W', null];
            const open = o.params.filter(q => openKeys.has(`${o.id}:${q.id}`));
            return (
              <React.Fragment key={o.id}>
                <tr data-testid={id}>
                  <td>{i + 1}</td><td>{typeSel}</td>
                  {cols.map((k, c) => k ? <Cell key={c} p={get(k)} id={`${id}-${k}`} label={`${label} ${get(k)?.name ?? k}`} locked={locked} open={openKeys.has(`${o.id}:${k}`)} onOpen={() => toggle(`${o.id}:${k}`)} pm={pmOf(`${o.id}:${k}`)} onParam={patch => p.onParam(o.id, k, patch)} /> : <td key={c} className="mm-empty" />)}
                  {actions}
                </tr>
                {open.length > 0 && <tr className="mm-boundrow"><td /><td colSpan={6}>{open.map(q => <Bounds key={q.id} p={q} id={`${id}-${q.id}`} label={q.name} locked={locked} onParam={patch => p.onParam(o.id, q.id, patch)} />)}</td></tr>}
              </React.Fragment>
            );
          })}
        </tbody>
      </table>
      <div className="mm-add" role="group" aria-label="新增振子">
        <select aria-label="新增振子的類型" data-testid="osc-add-type" className="mm-select" disabled={locked} value={addType} onChange={e => setAddType(e.target.value as OscType)}>
          {OSC_TYPES.map(k => <option key={k} value={k}>{OSC_TYPE_LABEL[k]}</option>)}
        </select>
        <button type="button" data-testid="osc-add" disabled={locked || m.oscs.length >= MAX_OSCS} onClick={() => p.onAdd(addType)}>新增</button>
        <span className="mm-muted">{m.oscs.length} / {MAX_OSCS} 個</span>
      </div>
    </div>
  );
}
