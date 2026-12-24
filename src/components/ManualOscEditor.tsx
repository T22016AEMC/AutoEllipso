import React, { useState } from 'react';
import { MAX_OSCS, OSC_TYPES, OSC_TYPE_LABEL, type MModel, type MOsc, type MParam, type OscType } from '../autofit/manualFit';

const show = (v: number) => String(+v.toPrecision(8));
/** A number box: the typed text is kept while it is being typed; every valid number is applied at once (curves and MSE follow without a fit). */
function Num({ label, value, onChange, disabled, testId }: { label: string; value: number; onChange: (v: number) => void; disabled?: boolean; testId?: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input aria-label={label} data-testid={testId} type="text" inputMode="decimal" disabled={disabled} className="expert-input manual-num border expert-border rounded"
      value={draft ?? show(value)}
      onChange={e => { setDraft(e.target.value); const t = e.target.value.trim(); const v = Number(t); if (t !== '' && Number.isFinite(v)) onChange(v); }}
      onBlur={() => setDraft(null)} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
  );
}

export interface EditorProps {
  model: MModel;
  locked: boolean;
  onParam: (osc: string | null, param: string, patch: Partial<Pick<MParam, 'value' | 'min' | 'max' | 'fit'>>) => void;
  onThickness: (patch: Partial<MModel['thickness']>) => void;
  onOscFit: (osc: string, fit: boolean) => void;
  onType: (osc: string, type: OscType) => void;
  onAdd: (type: OscType) => void;
  onDuplicate: (osc: string) => void;
  onDelete: (osc: string) => void;
}

function Rows({ params, prefix, label, locked, onParam }: { params: MParam[]; prefix: string; label: string; locked: boolean; onParam: (param: string, patch: Partial<Pick<MParam, 'value' | 'min' | 'max' | 'fit'>>) => void }) {
  return (
    <>
      {params.map(p => (
        <tr key={p.id}>
          <th scope="row" className="manual-param-name">{p.name}</th>
          <td><input type="checkbox" aria-label={`鎖定 ${label} ${p.name}`} data-testid={`${prefix}-${p.id}-lock`} disabled={locked} checked={!p.fit} onChange={e => onParam(p.id, { fit: !e.target.checked })} /></td>
          <td><Num label={`${label} ${p.name} 值`} testId={`${prefix}-${p.id}-value`} value={p.value} disabled={locked} onChange={v => onParam(p.id, { value: v })} /></td>
          <td><Num label={`${label} ${p.name} 下限`} testId={`${prefix}-${p.id}-min`} value={p.min} disabled={locked} onChange={v => onParam(p.id, { min: v })} /></td>
          <td><Num label={`${label} ${p.name} 上限`} testId={`${prefix}-${p.id}-max`} value={p.max} disabled={locked} onChange={v => onParam(p.id, { max: v })} /></td>
        </tr>
      ))}
    </>
  );
}
const Head = () => <thead><tr><th>參數</th><th>鎖定</th><th>值</th><th>下限</th><th>上限</th></tr></thead>;

/** The oscillator table of Gen-Osc and the last step: terms of different types, locks, values and limits, add / duplicate / delete. */
export function OscEditor(p: EditorProps) {
  const { model: m, locked } = p;
  const [addType, setAddType] = useState<OscType>('gaussian');
  const t = m.thickness;
  return (
    <div className="manual-editor space-y-3" aria-label="混合模型編輯器" data-testid="osc-editor">
      <section className="border expert-border rounded p-2">
        <h4>基本項與膜厚</h4>
        <table className="manual-params">
          <Head />
          <tbody>
            <Rows params={m.eps} prefix="eps" label="基本項" locked={locked} onParam={(id, patch) => p.onParam(null, id, patch)} />
            <tr>
              <th scope="row" className="manual-param-name">膜厚 (nm)</th>
              <td><input type="checkbox" aria-label="鎖定 膜厚" data-testid="d-lock" disabled={locked} checked={!t.fit} onChange={e => p.onThickness({ fit: !e.target.checked })} /></td>
              <td><Num label="膜厚 值" testId="d-value" value={t.value} disabled={locked} onChange={v => p.onThickness({ value: v })} /></td>
              <td><Num label="膜厚 下限" testId="d-min" value={t.min} disabled={locked} onChange={v => p.onThickness({ min: v })} /></td>
              <td><Num label="膜厚 上限" testId="d-max" value={t.max} disabled={locked} onChange={v => p.onThickness({ max: v })} /></td>
            </tr>
          </tbody>
        </table>
      </section>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="新增振子">
        <label>類型
          <select aria-label="新增振子的類型" data-testid="osc-add-type" className="expert-input p-2 border expert-border rounded" disabled={locked} value={addType} onChange={e => setAddType(e.target.value as OscType)}>
            {OSC_TYPES.map(k => <option key={k} value={k}>{OSC_TYPE_LABEL[k]}</option>)}
          </select>
        </label>
        <button type="button" className="expert-button border expert-border rounded" data-testid="osc-add" disabled={locked || m.oscs.length >= MAX_OSCS} onClick={() => p.onAdd(addType)}>新增</button>
        <span className="expert-muted">{m.oscs.length} / {MAX_OSCS} 項</span>
      </div>
      {m.oscs.length === 0 && <p role="status">表格裡沒有振子；用上面的「新增」加一個。</p>}
      {m.oscs.map((o: MOsc, i) => {
        const label = `項 ${i + 1}`, allLocked = o.params.every(q => !q.fit);
        return (
          <section key={o.id} className="border expert-border rounded p-2" data-testid={`osc-${i}`} aria-label={`${label} ${OSC_TYPE_LABEL[o.type]}`}>
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="font-bold">{label}</h4>
              <select aria-label={`${label} 類型`} data-testid={`osc-${i}-type`} className="expert-input p-2 border expert-border rounded" disabled={locked} value={o.type} onChange={e => p.onType(o.id, e.target.value as OscType)}>
                {OSC_TYPES.map(k => <option key={k} value={k}>{OSC_TYPE_LABEL[k]}</option>)}
              </select>
              <label><input type="checkbox" aria-label={`${label} 全部鎖定`} data-testid={`osc-${i}-lockall`} disabled={locked} checked={allLocked} onChange={e => p.onOscFit(o.id, !e.target.checked)} /> 全部鎖定</label>
              <button type="button" className="expert-button border expert-border rounded" data-testid={`osc-${i}-dup`} disabled={locked || m.oscs.length >= MAX_OSCS} onClick={() => p.onDuplicate(o.id)}>複製</button>
              <button type="button" className="expert-button border expert-border rounded" data-testid={`osc-${i}-del`} disabled={locked} onClick={() => p.onDelete(o.id)}>刪除</button>
            </div>
            <table className="manual-params">
              <Head />
              <tbody><Rows params={o.params} prefix={`osc-${i}`} label={label} locked={locked} onParam={(id, patch) => p.onParam(o.id, id, patch)} /></tbody>
            </table>
          </section>
        );
      })}
    </div>
  );
}
