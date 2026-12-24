/**
 * Middle panel of the auto-fit page (original layout): the model menu of the selected layer, material library, thickness and bounds,
 * and the parameter table with current / initial / min / max / fit. Editing anything in the table switches the layer to
 * 「使用我的設定」 (the engine then uses the table as it is); 自動 lets the engine find the start and the table shows the result.
 */
import React from 'react';
import { Check, ChevronDown, ChevronUp, Info, Sliders } from 'lucide-react';
import { MODEL_KEYS, MODEL_LABEL, OSC_MAX, isOscModel, oscCountOf, resizeGenOsc } from '../autofit/layerModels';
import type { ModelKey } from '../autofit/types';
import { materialRegistry } from '../materialRegistry/materialRegistry';
import { modelRegistry } from '../modelRegistry/registry';
import { parseCsv, toNumber } from '../semilab/csv';
import type { AutoLayerSettings, EllipsometryProject, Layer, ParameterValue, Substrate } from '../types/ellipsometry';
import { autoOf, defaultOxide, hasTable, layerWithModel, onBound, opticalFixed, releaseOptical, toParamValues } from './autoBridge';

const MODEL_HINT: Record<ModelKey, string> = {
  auto: '單層：B-spline（再依設定開 KK）。多層：Drude + 3 個 Lorentz。',
  cauchy: '透明膜 n = A + B/λ² + C/λ⁴，k 由 k0 決定。',
  sellmeier: '透明膜的 Sellmeier 色散。',
  gaussian: '振子模型（ε∞、UV 極點、IR 極點加數個 Gaussian 振子）。多層時先用「自動」解出該層，再逐個加振子。',
  lorentz: '振子模型（ε∞、UV 極點、IR 極點加數個 Lorentz 振子）。',
  'tauc-lorentz': '振子模型（Tauc-Lorentz 振子，含能隙 Eg）。',
  drude: '自由載子（金屬或重摻雜）。',
  multi_oscillator: '混合振子（ε∞ 加 Lorentz 振子）。',
  custom: '自訂模型（折射率加指數吸收）。',
  nk: '已知的 n、k（CSV：波長 nm、n、k）。這一層的 n、k 固定，只擬合膜厚。',
};
const inp = 'bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 text-slate-100 font-mono text-[11px] focus:outline-none focus:border-cyan-500';

function Num({ value, onChange, label, w = 'w-full', step = 'any' }: { value: number; onChange: (v: number) => void; label: string; w?: string; step?: string }) {
  return <input type="number" aria-label={label} step={step} value={Number.isFinite(value) ? Number(value.toPrecision(9)) : ''} className={`${inp} ${w}`}
    onChange={e => { const v = e.target.valueAsNumber; if (Number.isFinite(v)) onChange(v); }} />;
}

interface Props {
  project: EllipsometryProject;
  selectedTarget: string;
  emax: number;
  disabled?: boolean;
  onUpdateLayer: (l: Layer) => void;
  onUpdateSubstrate: (s: Substrate) => void;
}

export const AutoParamPanel: React.FC<Props> = ({ project, selectedTarget, emax, disabled, onUpdateLayer, onUpdateSubstrate }) => {
  const [open, setOpen] = React.useState(false);
  const [nkError, setNkError] = React.useState<string | null>(null);
  const aside = 'ui1-surface parameter-panel auto-param-panel w-[22rem] bg-slate-900 border-l border-slate-800 flex flex-col h-full select-none shrink-0 overflow-y-auto';

  if (selectedTarget === 'ambient') {
    return <aside id="parameter-panel" className={aside}>
      <div className="p-3 border-b border-slate-800 flex items-center space-x-2"><Sliders className="w-4 h-4 text-cyan-400" /><span className="text-xs font-semibold text-slate-200 uppercase tracking-wider">入射環境介質 (Ambient)</span></div>
      <div className="p-4 text-xs text-slate-300 space-y-2"><div>空氣：n = 1、k = 0。</div><div className="text-slate-400">自動擬合固定用空氣當入射環境，沒有可改的設定。</div></div>
    </aside>;
  }
  if (selectedTarget === 'substrate') {
    const s = project.substrate, ox = s.oxide?.enabled ? s.oxide.thicknessNm : 0;
    return <aside id="parameter-panel" className={aside}>
      <div className="p-3 border-b border-slate-800 flex items-center space-x-2"><Sliders className="w-4 h-4 text-cyan-400" /><span className="text-xs font-semibold text-slate-200 uppercase tracking-wider">基板 (Substrate)</span></div>
      <div className="p-4 text-xs text-slate-300 space-y-3">
        <div>{s.measured ? `實測基板 n/k：${s.measured.source}` : 'Si-final（程式內建的矽 n/k）'}</div>
        <label className="block text-slate-400">基板上的氧化層 SiO₂ 厚度 (nm)，0＝不加（固定，不擬合）
          <Num value={ox} label="氧化層 (nm)" onChange={v => v >= 0 && onUpdateSubstrate({ ...s, oxide: defaultOxide(v) })} />
        </label>
        <div className="text-slate-400">預設 0。若實際有氧化層而未填，膜厚會偏大約氧化層的厚度，MSE 不一定看得出來。</div>
        <div className="text-slate-400">實測基板 n/k 在上方工具列「擬合設定」裡匯入。</div>
      </div>
    </aside>;
  }
  const layer = project.layers.find(l => l.id === selectedTarget);
  if (!layer) return <aside id="parameter-panel" className={aside}><div className="p-4 text-xs text-slate-400">請先在左邊選一層。</div></aside>;

  const a = autoOf(layer), m = a.model, table = hasTable(m), user = table && a.start === 'user';
  const lock = !!disabled;
  const setAuto = (patch: Partial<AutoLayerSettings>, l: Layer = layer): Layer => ({ ...l, auto: { ...autoOf(l), ...patch } });
  const params = Object.values(layer.parameters);
  const edit = (next: Layer) => onUpdateLayer(table ? setAuto({ start: 'user' }, next) : next);   // any edit of a value = 使用我的設定
  const setParam = (id: string, patch: Partial<ParameterValue>) => edit({ ...layer, parameters: { ...layer.parameters, [id]: { ...layer.parameters[id], ...patch } } });
  // the thickness range of an automatic start is the range of the search, not a model value: typing it keeps the start 自動
  const setThickness = (patch: Partial<Layer>) => onUpdateLayer({ ...layer, ...patch });
  const count = isOscModel(m) ? oscCountOf(m, params) : 0;

  const changeModel = (key: ModelKey) => onUpdateLayer(layerWithModel(layer, key, a.oscCount, emax));
  const changeCount = (v: number | null) => {
    if (!isOscModel(m)) return;
    if (v === null) return onUpdateLayer(setAuto({ oscCount: null }));
    const t = resizeGenOsc(m, params.map(q => ({ id: q.id, name: q.name, value: q.current, min: q.min, max: q.max, fit: q.fit })), v, emax);
    onUpdateLayer(setAuto({ oscCount: v }, { ...layer, parameters: toParamValues(t, layer.parameters) }));
  };
  const restore = () => onUpdateLayer(setAuto({ start: 'user' }, { ...layer, thickness: layer.thicknessInitial, parameters: Object.fromEntries(params.map(q => [q.id, { ...q, current: q.initial }])) }));
  const loadMaterial = (id: string) => {
    const mat = materialRegistry.get(id);
    if (!mat) return;
    const key = ({ cauchy: 'cauchy', sellmeier: 'sellmeier', drude: 'drude', multi_oscillator: 'multi_oscillator', custom: 'custom', gaussian: 'gaussian', lorentz: 'lorentz', tauc_lorentz: 'tauc-lorentz' } as Record<string, ModelKey>)[mat.defaultModelId] ?? 'auto';
    let next = { ...layerWithModel(layer, key, null, emax), materialName: mat.name };
    if (hasTable(key) && !isOscModel(key)) {
      const ps = modelRegistry.createParameterSet(mat.defaultModelId);
      for (const [k, v] of Object.entries(mat.defaultParameters)) if (ps[k]) { ps[k].current = v; ps[k].initial = v; }
      // a library material of a known dispersion formula: its optical parameters stay at the material's values until the user turns the switches on
      if (mat.defaultModelId === 'cauchy' || mat.defaultModelId === 'sellmeier') for (const q of Object.values(ps)) q.fit = false;
      next = setAuto({ start: 'user' }, { ...next, parameters: ps });
    }
    onUpdateLayer(next);
  };
  const loadNk = async (file: File | undefined) => {
    setNkError(null);
    if (!file) return;
    try {
      const rows = parseCsv(await file.text()).map(r => r.map(toNumber)).filter(r => r.length >= 3 && r.slice(0, 3).every(Number.isFinite));
      if (rows.length < 5) throw new Error('需要至少 5 列「波長 (nm)、n、k」。');
      onUpdateLayer(setAuto({ nk: { name: file.name, wavelengthNm: rows.map(r => r[0]), n: rows.map(r => r[1]), k: rows.map(r => r[2]) } }));
    } catch (e) { setNkError(e instanceof Error ? e.message : String(e)); }
  };

  const th = { v: layer.thickness, bound: onBound(layer.thickness, layer.thicknessMin, layer.thicknessMax) };
  return (
    <aside id="parameter-panel" className={aside}>
      <div className="p-3 border-b border-slate-800 flex items-center space-x-2"><Sliders className="w-4 h-4 text-cyan-400" /><span className="text-xs font-semibold text-slate-200 uppercase tracking-wider">薄膜層參數設定 (Parameters)</span></div>
      <fieldset disabled={lock} className="p-3 space-y-3 text-xs border-0 min-w-0">
        <div className="grid grid-cols-2 gap-2">
          <label className="block text-slate-400 font-medium">薄膜層名稱<input type="text" aria-label="薄膜層名稱" value={layer.name} onChange={e => onUpdateLayer({ ...layer, name: e.target.value })} className="w-full bg-slate-800 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs" /></label>
          <label className="block text-slate-400 font-medium">材料種類<input type="text" aria-label="材料種類" value={layer.materialName} onChange={e => onUpdateLayer({ ...layer, materialName: e.target.value })} className="w-full bg-slate-800 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs" /></label>
        </div>
        <label className="block text-slate-400 font-medium">從材料庫載入（選填）
          <select aria-label="從材料庫載入" value="" onChange={e => e.target.value && loadMaterial(e.target.value)} className="w-full bg-slate-800/80 border border-slate-700 rounded px-2 py-1 text-slate-300 text-xs">
            <option value="">-- 套用標準材料基準值 --</option>
            {materialRegistry.getAll().map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select></label>

        <div className="p-2.5 bg-slate-800/60 rounded-lg border border-slate-700 space-y-2">
          <div className="flex items-center gap-2">
            <label className="flex-1 min-w-0 text-[11px] font-bold text-slate-200">這一層的模型
              <select aria-label="這一層的模型" data-testid="layer-model" value={m} onChange={e => changeModel(e.target.value as ModelKey)} className="mt-1 w-full bg-slate-900 border border-cyan-700/70 text-cyan-200 font-medium rounded px-2 py-1 text-xs">
                {MODEL_KEYS.map(k => <option key={k} value={k}>{MODEL_LABEL[k]}</option>)}
              </select></label>
            {isOscModel(m) && <label className="text-[11px] font-bold text-slate-200">振子數
              <select aria-label="振子數" data-testid="osc-count" value={user ? count : (a.oscCount ?? '')} onChange={e => changeCount(e.target.value === '' ? null : Number(e.target.value))} className="mt-1 block bg-slate-900 border border-slate-700 text-slate-100 rounded px-2 py-1 text-xs">
                {!user && <option value="">自動</option>}
                {Array.from({ length: OSC_MAX }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}
              </select></label>}
          </div>
          <div className="flex items-start gap-1.5 text-[11px] text-slate-400"><Info className="w-3.5 h-3.5 text-cyan-400 shrink-0 mt-0.5" /><span>{MODEL_HINT[m]}</span></div>
          {m === 'nk' && <div className="text-[11px] space-y-1">
            <input type="file" accept=".csv,.txt" aria-label="匯入已知 n/k 檔" onChange={e => void loadNk(e.target.files?.[0])} className="text-slate-300" />
            {a.nk ? <div className="text-slate-300">已匯入「{a.nk.name}」：{a.nk.wavelengthNm.length} 列，{Math.min(...a.nk.wavelengthNm)}–{Math.max(...a.nk.wavelengthNm)} nm</div> : <div className="text-amber-300">尚未匯入 n/k 檔。</div>}
            {nkError && <div className="text-rose-300" role="alert">{nkError}</div>}
          </div>}
          {table && <div role="radiogroup" aria-label="起始值" className="flex items-center gap-3 text-[11px] text-slate-200 pt-1">
            <span className="font-bold">起始值</span>
            <label className="flex items-center gap-1"><input type="radio" name="start" checked={a.start === 'auto'} onChange={() => onUpdateLayer(setAuto({ start: 'auto' }))} />自動</label>
            <label className="flex items-center gap-1"><input type="radio" name="start" data-testid="start-user" checked={a.start === 'user'} onChange={() => onUpdateLayer(setAuto({ start: 'user' }))} />使用我的設定</label>
          </div>}
          {table && <div className={`text-[11px] rounded px-2 py-1 ${user ? 'bg-amber-950/50 text-amber-200 border border-amber-800/60' : 'bg-slate-900/60 text-slate-400'}`} data-testid="start-note">
            {user ? '使用我的設定：引擎照下表的數值、上下限與擬合開關擬合（膜厚也是）；關掉擬合的參數不會動，結果不會超出上下限。改任何數值都會自動切到這裡。' : '自動：引擎自己找起點，擬合後這裡會顯示結果（振子個數不固定）。'}
          </div>}
        </div>

        {opticalFixed(layer) && <div className="uf-fixed-note" role="status" data-testid="optical-fixed-note">
          <span>{layer.thicknessFit ? '折射率已固定，只會擬合膜厚' : '折射率與膜厚都已固定，沒有可擬合的參數'}</span>
          <button type="button" data-testid="release-fit" onClick={() => onUpdateLayer(releaseOptical(layer))} className="rounded border border-amber-700 bg-white text-amber-900" title={layer.parameters.A ? '把 A、B 的擬合開關打開' : '把這一層所有參數的擬合開關打開'}>放開擬合</button>
        </div>}

        {/* thickness */}
        <div className="p-2.5 bg-slate-800/80 rounded-lg border border-slate-700 space-y-2" data-testid="thickness-box">
          <div className="flex items-center justify-between"><span className="font-semibold text-slate-100">薄膜厚度 (d) <span className="text-slate-400 font-mono text-[11px]">nm</span></span>
            {user && <label className="flex items-center gap-1 cursor-pointer"><input type="checkbox" aria-label="擬合膜厚" checked={layer.thicknessFit} onChange={e => setThickness({ thicknessFit: e.target.checked })} /><span className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${layer.thicknessFit ? 'bg-emerald-950 text-emerald-400 border-emerald-800' : 'bg-slate-900 text-slate-500 border-slate-800'}`}>擬合 {layer.thicknessFit ? '開' : '關'}</span></label>}
          </div>
          {!user && <label className="flex items-center gap-1.5 text-slate-200"><input type="checkbox" aria-label="自動掃描膜厚" data-testid="thickness-scan" checked={a.scan} onChange={e => onUpdateLayer(setAuto({ scan: e.target.checked }))} />自動掃描（預設）</label>}
          {user && <div className="flex items-center gap-2"><span className="text-[11px] text-slate-400 w-14">當前膜厚</span><Num value={layer.thickness} label="當前膜厚" onChange={v => setThickness({ thickness: v })} /></div>}
          {!user && !a.scan && <div className="text-[11px] text-slate-400">輸入預計膜厚的下限與上限；只在範圍內搜尋，下限＝上限就是固定膜厚。</div>}
          {(user || !a.scan) && <div className={`grid ${user ? 'grid-cols-3' : 'grid-cols-2'} gap-1.5 text-[11px]`}>
            {user && <div><span className="text-slate-500 block">初始值</span><Num value={layer.thicknessInitial} label="膜厚初始值" onChange={v => setThickness({ thicknessInitial: v })} /></div>}
            <div><span className="text-slate-500 block">下限 Min</span><Num value={layer.thicknessMin} label="膜厚下限" onChange={v => setThickness({ thicknessMin: v })} /></div>
            <div><span className="text-slate-500 block">上限 Max</span><Num value={layer.thicknessMax} label="膜厚上限" onChange={v => setThickness({ thicknessMax: v })} /></div>
          </div>}
          {user && layer.thicknessFit && th.bound && <div className="text-[11px] text-amber-300" data-testid="thickness-bound">⚠ 膜厚停在{th.bound === 'min' ? '下限' : '上限'}（{th.v.toFixed(2)} nm）：真值可能在範圍外。</div>}
        </div>

        {table && <div className="model-parameters space-y-2">
          <button type="button" className="parameter-disclosure w-full flex items-center justify-between text-slate-100 font-semibold" aria-expanded={open} aria-controls="model-parameter-fields" onClick={() => setOpen(v => !v)}>
            <span>色散模型參數 (Model Parameters)</span><span className="font-mono text-[11px]">{params.length} 個參數{isOscModel(m) ? `、${count} 個振子` : ''}</span>{open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </button>
          <div id="model-parameter-fields" hidden={!open} className="space-y-2">
            {/* one block per parameter: the full name (with its unit) and the bound tag on top, the five entries under it, so nothing covers the name */}
            <div className="param-list text-[11px]" data-testid="param-table">
              {params.map(q => { const b = q.fit ? onBound(q.current, q.min, q.max) : null; return (
                <div key={q.id} data-testid="param-row" data-param={q.id} className={`param-item${b ? ' at-bound' : ''}`}>
                  <div className="param-name text-slate-200"><span title={q.name}>{q.name}</span>{b && <span className="bound-tag" data-testid="param-bound">（停在{b === 'min' ? '下限' : '上限'}）</span>}</div>
                  <div className="param-fields">
                    <div><span className="cap">當前值</span><Num value={q.current} label={`${q.id} 當前值`} onChange={v => setParam(q.id, { current: v })} /></div>
                    <div><span className="cap">初始值</span><Num value={q.initial} label={`${q.id} 初始值`} onChange={v => setParam(q.id, { initial: v })} /></div>
                    <div><span className="cap">下限</span><Num value={q.min} label={`${q.id} 下限`} onChange={v => setParam(q.id, { min: v })} /></div>
                    <div><span className="cap">上限</span><Num value={q.max} label={`${q.id} 上限`} onChange={v => setParam(q.id, { max: v })} /></div>
                    <div className="fit-cell"><input type="checkbox" aria-label={`${q.id} 擬合`} checked={q.fit} onChange={e => setParam(q.id, { fit: e.target.checked })} /><span className="cap">擬合</span></div>
                  </div>
                </div>); })}
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={restore} className="px-2 py-1 rounded border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-100 text-[11px]" title="把當前值與膜厚改回「初始值」欄的數值">還原為初始值</button>
              {user && isOscModel(m) && <>
                <button type="button" disabled={count >= OSC_MAX} onClick={() => changeCount(count + 1)} className="px-2 py-1 rounded border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-100 text-[11px] disabled:opacity-40">＋ 增加振子</button>
                <button type="button" disabled={count <= 1} onClick={() => changeCount(count - 1)} className="px-2 py-1 rounded border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-100 text-[11px] disabled:opacity-40">－ 刪除最後一個</button>
              </>}
            </div>
          </div>
        </div>}
        {!table && <div className="flex items-center gap-1 text-[11px] text-slate-500"><Check className="w-3 h-3" />此模型沒有參數表。</div>}
      </fieldset>
    </aside>
  );
};
