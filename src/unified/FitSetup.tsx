/**
 * Step ② of 自動擬合: target model and layer structure (top → bottom, substrate fixed underneath), always visible.
 * - One layer of type 「膜」: the target model decides (自動 B-spline, 柯西 or Gen-Osc).
 * - Two or more layers, or one layer of a given type: each layer's type decides; the target model is disabled.
 * - Expected thickness blank = 自動 (scan as before); tolerance blank = 不限; 0 = fixed thickness.
 * Settings are kept for the browser session (sessionStorage) and survive a file change.
 */
import { useState } from 'react';
import { checkLayers, STACK_MAX_LAYERS } from '../autofit/stack';
import { AutofitOptions, DEFAULT_OPTIONS, LayerKind, LayerSpec, OscKindName, SubstrateSpec, TargetModel } from '../autofit/types';
import { parseCsv, toNumber } from '../semilab/csv';
import { formatNumber } from '../semilab/NumInput';

export type CauchyPreset = 'Al2O3' | 'SiO2' | 'custom';
export interface LayerRow extends LayerSpec { id: number; preset?: CauchyPreset }
export interface Setup { target: TargetModel; genosc: { kind: OscKindName; count: number | null }; layers: LayerRow[] }

export const CAUCHY_PRESETS: Record<Exclude<CauchyPreset, 'custom'>, { A: number; B: number }> = { Al2O3: { A: 1.65, B: 0.005 }, SiO2: { A: 1.45, B: 0.0035 } };
export const TARGET_LABEL: Record<TargetModel, string> = { auto: '自動（B-spline）', cauchy: '柯西（透明，k = 0）', genosc: 'Gen-Osc（振子）' };
export const OSC_KIND_LABEL: Record<OscKindName, string> = { gaussian: 'Gaussian', lorentz: 'Lorentz', 'tauc-lorentz': 'Tauc-Lorentz' };
export const LAYER_KIND_LABEL: Record<LayerKind, string> = { film: '膜（依目標模型）', cauchy: '透明', absorbing: '有吸收', nk: '已知 n/k' };

let nextId = 1;
const newRow = (r: LayerSpec & { preset?: CauchyPreset }): LayerRow => ({ ...r, id: nextId++ });
export const defaultSetup = (): Setup => ({ target: 'auto', genosc: { kind: 'gaussian', count: null }, layers: [newRow({ kind: 'film', expectedNm: null, tolPct: 20 })] });
const transparentRow = (preset: CauchyPreset): LayerRow =>
  newRow({ kind: 'cauchy', preset, name: preset === 'custom' ? '自訂' : preset, expectedNm: null, tolPct: 20, cauchy: { ...(preset === 'custom' ? CAUCHY_PRESETS.SiO2 : CAUCHY_PRESETS[preset]), fitIndex: true } });

/** The layers as the engine takes them. */
export const layerSpecs = (s: Setup): LayerSpec[] => s.layers.map(({ id: _id, preset: _p, ...l }) => l);
/** True when the target model applies (one layer of type 膜). */
export const targetApplies = (s: Setup) => s.layers.length === 1 && s.layers[0].kind === 'film';
/** Why the layers cannot be fitted (same rules and words as the engine), or null. */
export function layerProblem(s: Setup): string | null {
  try { checkLayers(layerSpecs(s)); return null; } catch (e) { return e instanceof Error ? e.message : String(e); }
}
export const layerName = (l: LayerSpec) => l.kind === 'film' ? '膜' : l.kind === 'cauchy' ? `${l.name ?? '透明'}（透明）` : l.kind === 'nk' ? `${l.name ?? 'n/k'}（已知 n/k）` : '有吸收';
export function structureText(layers: LayerSpec[], o: Pick<AutofitOptions, 'oxideNm' | 'substrate'>): string {
  return ['空氣', ...layers.map(layerName), ...(o.oxideNm > 0 ? [`SiO2 ${o.oxideNm} nm（固定）`] : []), o.substrate.kind === 'si' ? 'Si-final' : `基板 n/k「${o.substrate.name}」`].join(' / ');
}
export const expectedText = (l: LayerSpec) => l.expectedNm === null ? '自動' : l.tolPct === null ? `預計 ${l.expectedNm} nm（不限）` : l.tolPct === 0 ? `${l.expectedNm} nm（固定）` : `預計 ${l.expectedNm} nm ± ${l.tolPct}%`;

// ── session storage ──
const KEY = 'autoellipso.autofit.settings.v1';
export function loadSession(): { opt: AutofitOptions; setup: Setup } {
  const fallback = { opt: DEFAULT_OPTIONS, setup: defaultSetup() };
  try {
    const raw = window.sessionStorage.getItem(KEY);
    if (!raw) return fallback;
    const v = JSON.parse(raw);
    const layers: LayerRow[] = Array.isArray(v?.setup?.layers) && v.setup.layers.length ? v.setup.layers.map((l: LayerSpec) => newRow(l)) : fallback.setup.layers;
    const setup: Setup = { target: v?.setup?.target ?? 'auto', genosc: { ...fallback.setup.genosc, ...v?.setup?.genosc }, layers };
    // the page sets a known thickness through the layer table (tolerance 0), never through fixedThicknessNm
    return { opt: { ...DEFAULT_OPTIONS, ...v?.opt, aois: null, fixedThicknessNm: null }, setup };
  } catch { return fallback; }
}
export function saveSession(opt: AutofitOptions, setup: Setup): void {
  try { window.sessionStorage.setItem(KEY, JSON.stringify({ opt: { ...opt, aois: null }, setup })); } catch { /* storage full or blocked: settings stay for this page only */ }
}

// ── inputs ──
/** Number field whose blank value means something (自動, 不限): commits null when cleared. */
function OptNum({ value, onCommit, label, placeholder, width = 64, min = 0, testId }: { value: number | null; onCommit: (v: number | null) => void; label: string; placeholder: string; width?: number; min?: number; testId?: string }) {
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? (value === null ? '' : formatNumber(value));
  return <input type="text" inputMode="decimal" aria-label={label} placeholder={placeholder} value={shown} style={{ width }} data-testid={testId}
    onFocus={() => setText(shown)}
    onChange={e => {
      setText(e.target.value);
      const t = e.target.value.trim(), v = Number(t);
      if (t === '') onCommit(null); else if (Number.isFinite(v) && v >= min) onCommit(v);
    }}
    onBlur={() => setText(null)} />;
}

const typeValue = (l: LayerRow) => l.kind === 'cauchy' ? `cauchy:${l.preset ?? 'custom'}` : l.kind;

export function FitSetup({ setup, onChange, opt, disabled }: { setup: Setup; onChange: (s: Setup) => void; opt: AutofitOptions; disabled: boolean }) {
  const [nkErr, setNkErr] = useState<string | null>(null);
  const rows = setup.layers, applies = targetApplies(setup), problem = layerProblem(setup);
  const setRows = (layers: LayerRow[]) => onChange({ ...setup, layers });
  const update = (i: number, patch: Partial<LayerRow>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const setType = (i: number, v: string) => {
    const r = rows[i];
    if (v.startsWith('cauchy:')) { const p = v.slice(7) as CauchyPreset, t = transparentRow(p); update(i, { kind: 'cauchy', preset: p, name: t.name, cauchy: p === 'custom' && r.kind === 'cauchy' ? { ...r.cauchy!, fitIndex: r.cauchy!.fitIndex } : { ...t.cauchy!, fitIndex: r.cauchy?.fitIndex ?? true }, nk: undefined }); }
    else update(i, { kind: v as LayerKind, preset: undefined, cauchy: undefined, name: v === 'nk' ? r.nk ? r.name : undefined : undefined, nk: v === 'nk' ? r.nk : undefined });
  };
  const add = () => {
    // a new layer goes on top; a 「膜」 row becomes 「有吸收」 (with two or more layers every layer needs a type)
    setRows([transparentRow('SiO2'), ...rows.map(r => (r.kind === 'film' ? { ...r, kind: 'absorbing' as const } : r))]);
  };
  const move = (i: number, d: -1 | 1) => { const n = [...rows]; [n[i], n[i + d]] = [n[i + d], n[i]]; setRows(n); };
  const loadNk = async (i: number, files: FileList | null) => {
    setNkErr(null);
    const f = files?.[0]; if (!f) return;
    try {
      const t = parseCsv(await f.text()).map(r => r.map(toNumber)).filter(r => r.length >= 3 && r.slice(0, 3).every(Number.isFinite)).sort((a, b) => a[0] - b[0]);
      if (t.length < 5) throw new Error('需要至少 5 列「波長 (nm)、n、k」。');
      update(i, { name: f.name.replace(/\.[^.]+$/, ''), nk: { wavelengthNm: t.map(r => r[0]), n: t.map(r => r[1]), k: t.map(r => r[2]) } });
    } catch (e) { setNkErr(e instanceof Error ? e.message : String(e)); }
  };
  const sub: SubstrateSpec = opt.substrate;
  return (
    <fieldset disabled={disabled} className="uf-setup" data-testid="af-setup">
      <div className="sl-fields uf-target">
        <label>目標模型 <select aria-label="目標模型" data-testid="af-target" value={setup.target} disabled={!applies} onChange={e => onChange({ ...setup, target: e.target.value as TargetModel })}>
          {(Object.keys(TARGET_LABEL) as TargetModel[]).map(t => <option key={t} value={t}>{TARGET_LABEL[t]}</option>)}</select></label>
        {applies && setup.target === 'genosc' && <>
          <label>振子 <select aria-label="振子種類" data-testid="af-osc-kind" value={setup.genosc.kind} onChange={e => onChange({ ...setup, genosc: { ...setup.genosc, kind: e.target.value as OscKindName } })}>
            {(Object.keys(OSC_KIND_LABEL) as OscKindName[]).map(k => <option key={k} value={k}>{OSC_KIND_LABEL[k]}</option>)}</select></label>
          <label>個數 <select aria-label="振子個數" data-testid="af-osc-count" title="自動：以 MSE 最低的個數為基準，再多加 2 個仍改善不到 5% 才停止並採用基準的個數；到 10 個仍未停止則用 MSE 最低的個數。" value={setup.genosc.count ?? ''} onChange={e => onChange({ ...setup, genosc: { ...setup.genosc, count: e.target.value ? Number(e.target.value) : null } })}>
            <option value="">自動（1–10）</option>{Array.from({ length: 10 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}</select></label>
        </>}
        {!applies && <span className="sl-muted" data-testid="af-target-why">{rows.length > 1 ? '兩層以上時，模型由各層的類型決定。' : '這一層選了類型，模型由類型決定；要用目標模型請把類型改回「膜」。'}</span>}
      </div>
      <table className="sl-table uf-layers" data-testid="af-layers">
        <thead><tr><th>層</th><th>材料／類型</th><th>預計膜厚 (nm)</th><th>容許 ±%</th><th>順序</th><th></th></tr></thead>
        <tbody>
          {rows.map((r, i) => <tr key={r.id} data-testid="af-layer-row">
            <td>{i + 1}</td>
            <td>
              <select aria-label={`第 ${i + 1} 層類型`} data-testid="af-layer-type" value={typeValue(r)} onChange={e => setType(i, e.target.value)}>
                {rows.length === 1 && <option value="film">{LAYER_KIND_LABEL.film}</option>}
                <option value="cauchy:Al2O3">透明 Al2O3</option><option value="cauchy:SiO2">透明 SiO2</option><option value="cauchy:custom">透明（自訂 A、B）</option>
                <option value="absorbing">有吸收（Drude + 3 Lorentz）</option><option value="nk">已知 n/k（匯入檔）</option>
              </select>
              {r.kind === 'cauchy' && r.cauchy && <span className="uf-layer-sub">
                {r.preset === 'custom'
                  ? <>A <OptNum label={`第 ${i + 1} 層 A`} value={r.cauchy.A} placeholder="A" width={46} min={1} onCommit={v => v !== null && update(i, { cauchy: { ...r.cauchy!, A: v } })} />
                    B <OptNum label={`第 ${i + 1} 層 B`} value={r.cauchy.B} placeholder="B" width={52} onCommit={v => v !== null && update(i, { cauchy: { ...r.cauchy!, B: v } })} /></>
                  : <span className="sl-muted">A {r.cauchy.A}、B {r.cauchy.B}</span>}
                <label title="擬合時 A 限起始值 ± 0.2"><input type="checkbox" aria-label={`第 ${i + 1} 層擬合折射率`} checked={r.cauchy.fitIndex} onChange={e => update(i, { cauchy: { ...r.cauchy!, fitIndex: e.target.checked } })} /> 擬合折射率</label>
              </span>}
              {r.kind === 'nk' && <span className="uf-layer-sub">
                <label className="sl-linkbtn">{r.nk ? `${r.name}（${r.nk.wavelengthNm.length} 點）` : '匯入 n/k 檔'}<input type="file" accept=".csv,.txt" hidden data-testid="af-layer-nk" onChange={e => { void loadNk(i, e.target.files); e.target.value = ''; }} /></label>
              </span>}
            </td>
            <td><OptNum label={`第 ${i + 1} 層預計膜厚`} testId="af-layer-expected" value={r.expectedNm} placeholder="自動" onCommit={v => update(i, { expectedNm: v === null || v > 0 ? v : r.expectedNm })} /></td>
            <td><OptNum label={`第 ${i + 1} 層容許 ±%`} testId="af-layer-tol" value={r.tolPct} placeholder="不限" width={48} onCommit={v => update(i, { tolPct: v })} />
              {r.expectedNm !== null && r.tolPct === 0 && <span className="sl-muted uf-hint">固定</span>}</td>
            <td className="uf-order">
              <button aria-label={`第 ${i + 1} 層上移`} disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
              <button aria-label={`第 ${i + 1} 層下移`} disabled={i === rows.length - 1} onClick={() => move(i, 1)}>↓</button></td>
            <td><button aria-label={`刪除第 ${i + 1} 層`} data-testid="af-layer-delete" disabled={rows.length === 1} onClick={() => setRows(rows.filter((_, j) => j !== i))}>刪除</button></td>
          </tr>)}
          {opt.oxideNm > 0 && <tr className="uf-fixed-row"><td></td><td>SiO2 氧化層（進階設定）</td><td>{opt.oxideNm}（固定）</td><td></td><td></td><td></td></tr>}
          <tr className="uf-fixed-row"><td>基板</td><td>{sub.kind === 'si' ? 'Si（Si-final，固定）' : `n/k「${sub.name}」（進階設定）`}</td><td></td><td></td><td></td><td></td></tr>
        </tbody>
      </table>
      <div className="sl-buttons uf-layer-actions">
        <button data-testid="af-layer-add" disabled={rows.length >= STACK_MAX_LAYERS} onClick={add}>＋加一層</button>
        <span className="sl-muted">由上到下；預計膜厚空白＝自動掃描；容許 ± 空白＝不限、0＝固定膜厚。最多 {STACK_MAX_LAYERS} 層、最多一層「有吸收」。</span>
      </div>
      {(problem || nkErr) && <div className="sl-errbox" role="alert" data-testid="af-layer-problem">{problem ?? nkErr}</div>}
    </fieldset>
  );
}
