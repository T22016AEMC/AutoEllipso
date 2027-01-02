/**
 * Middle panel of the auto-fit page (original layout): the model menu of the selected layer, material library, thickness and bounds,
 * and the parameter table with current / initial / min / max / fit. Editing anything in the table switches the layer to
 * 「自訂」 (the engine then uses the table as it is); 自動 lets the engine find the start and the table shows the result.
 */
import React from 'react';
import { Check, ChevronDown, ChevronUp, Info, Sliders } from 'lucide-react';
import { AUTO_STACK_LABEL, BSPLINE_MENU_LABEL, MODEL_LABEL, OSC_MAX, isOscModel, oscCountOf, resizeGenOsc } from '../autofit/layerModels';
import type { ModelKey } from '../autofit/types';
import { materialRegistry } from '../materialRegistry/materialRegistry';
import { modelRegistry } from '../modelRegistry/registry';
import { nkSummaryText, readNkFile } from '../autofit/nkFile';
import type { AutoLayerSettings, EllipsometryProject, Layer, ParameterValue, Substrate } from '../types/ellipsometry';
import { autoOf, defaultOxide, hasTable, isUnchosen, layerWithModel, onBound, opticalFixed, releaseOptical, toParamValues } from './autoBridge';
import { rememberModel } from './modelChoice';

const MODEL_HINT: Record<ModelKey, string> = {
  auto: 'B-Spline：只求 n、k（再依設定開 KK），不做振子擬合。',
  cauchy: '透明膜 n = A + B/λ² + C/λ⁴，k 由 k0 決定。',
  sellmeier: '透明膜的 Sellmeier 色散。',
  gaussian: '振子模型（ε∞、UV 極點、IR 極點加數個 Gaussian 振子）。多層時先用 Drude＋3 Lorentz 解出該層，再逐個加振子。',
  lorentz: '振子模型（ε∞、UV 極點、IR 極點加數個 Lorentz 振子）。',
  'tauc-lorentz': '振子模型（Tauc-Lorentz 振子，含能隙 Eg）。',
  drude: '自由載子（金屬或重摻雜）。',
  multi_oscillator: '混合振子（ε∞ 加 Lorentz 振子）。',
  custom: '自訂模型（折射率加指數吸收）。',
  nk: '已知的 n、k（CSV：波長、n、k；也讀 Semilab E-FIT-NK）。這一層的 n、k 固定，只擬合膜厚。',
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
  /** 「進階參數…」: opens the parameter window (initial values, limits, fit switches). */
  onOpenParams: () => void;
}

export const AutoParamPanel: React.FC<Props> = ({ project, selectedTarget, emax, disabled, onUpdateLayer, onUpdateSubstrate, onOpenParams }) => {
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
        <div className="text-slate-400">不知道厚度時，到「擬合設定」用空白片求出。實測基板 n/k 也在那裡匯入。</div>
      </div>
    </aside>;
  }
  const layer = project.layers.find(l => l.id === selectedTarget);
  if (!layer) return <aside id="parameter-panel" className={aside}><div className="p-4 text-xs text-slate-400">請先在左邊選一層。</div></aside>;

  const a = autoOf(layer), m = a.model, table = hasTable(m), user = table && a.start === 'user';
  const lock = !!disabled;
  const setAuto = (patch: Partial<AutoLayerSettings>, l: Layer = layer): Layer => ({ ...l, auto: { ...autoOf(l), ...patch } });
  const params = Object.values(layer.parameters);
  // the thickness range of an automatic start is the range of the search, not a model value: typing it keeps the start 自動
  const setThickness = (patch: Partial<Layer>) => onUpdateLayer({ ...layer, ...patch });
  const count = isOscModel(m) ? oscCountOf(m, params) : 0;
  const bound = onBound(layer.thickness, layer.thicknessMin, layer.thicknessMax);

  const changeModel = (key: ModelKey) => { rememberModel(key); onUpdateLayer(layerWithModel(layer, key, a.oscCount, emax)); };
  const multi = project.layers.length > 1, unchosen = isUnchosen(layer);
  const changeCount = (v: number | null) => {
    if (!isOscModel(m)) return;
    if (v === null) return onUpdateLayer(setAuto({ oscCount: null }));
    const t = resizeGenOsc(m, params.map(q => ({ id: q.id, name: q.name, value: q.current, min: q.min, max: q.max, fit: q.fit })), v, emax);
    onUpdateLayer(setAuto({ oscCount: v }, { ...layer, parameters: toParamValues(t, layer.parameters) }));
  };
  const loadMaterial = (id: string) => {
    const mat = materialRegistry.get(id);
    if (!mat) return;
    const key = ({ cauchy: 'cauchy', sellmeier: 'sellmeier', drude: 'drude', multi_oscillator: 'multi_oscillator', custom: 'custom', gaussian: 'gaussian', lorentz: 'lorentz', tauc_lorentz: 'tauc-lorentz' } as Record<string, ModelKey>)[mat.defaultModelId] ?? autoOf(layer).model;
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
      const f = readNkFile(await file.text(), file.name);
      onUpdateLayer(setAuto({ nk: { name: f.name, wavelengthNm: f.wavelengthNm, n: f.n, k: f.k } }));
    } catch (e) { setNkError(e instanceof Error ? e.message : String(e)); }
  };

  return (
    <aside id="parameter-panel" className={aside}>
      <div className="p-3 border-b border-slate-800 flex items-center space-x-2"><Sliders className="w-4 h-4 text-cyan-400" /><span className="text-xs font-semibold text-slate-200 tracking-wider">這一層的設定</span></div>
      <fieldset disabled={lock} className="p-3 space-y-3 text-xs border-0 min-w-0">
        <label className="block text-slate-400 font-medium">薄膜層名稱<input type="text" aria-label="薄膜層名稱" value={layer.name} onChange={e => onUpdateLayer({ ...layer, name: e.target.value })} style={{ width: '100%' }} className="block w-full bg-slate-800 border border-slate-700 rounded px-2 py-1 text-slate-100 mt-1" /></label>
        <label className="block text-slate-400 font-medium">從材料庫載入（選填）
          <select aria-label="從材料庫載入" value="" onChange={e => e.target.value && loadMaterial(e.target.value)} className="w-full bg-slate-800/80 border border-slate-700 rounded px-2 py-1 text-slate-300 text-xs mt-1">
            <option value="">-- 套用標準材料基準值 --</option>
            {materialRegistry.getAll().map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select></label>

        <div className="p-2.5 bg-slate-800/60 rounded-lg border border-slate-700 space-y-2">
          <div className="flex items-end gap-2">
            <label className="flex-1 min-w-0 text-[11px] font-bold text-slate-200">這一層的模型
              <select aria-label="這一層的模型" data-testid="layer-model" value={unchosen ? '' : m} onChange={e => changeModel(e.target.value as ModelKey)} className="mt-1 w-full bg-slate-900 border border-cyan-700/70 text-cyan-200 font-medium rounded px-2 py-1 text-xs">
                {unchosen && <option value="" disabled>請選擇模型</option>}
                <optgroup label="振子模型">{(['gaussian', 'lorentz', 'tauc-lorentz'] as ModelKey[]).map(k => <option key={k} value={k}>{MODEL_LABEL[k]}</option>)}</optgroup>
                <optgroup label="透明膜">{(['cauchy', 'sellmeier'] as ModelKey[]).map(k => <option key={k} value={k}>{MODEL_LABEL[k]}</option>)}</optgroup>
                <optgroup label="其他">
                  <option value="drude">{MODEL_LABEL.drude}</option><option value="nk">{MODEL_LABEL.nk}</option><option value="custom">{MODEL_LABEL.custom}</option>
                  <option value="auto">{multi ? AUTO_STACK_LABEL : BSPLINE_MENU_LABEL}</option>
                </optgroup>
              </select></label>
            {isOscModel(m) && <label className="text-[11px] font-bold text-slate-200">振子數
              <select aria-label="振子數" data-testid="osc-count" value={user ? count : (a.oscCount ?? '')} onChange={e => changeCount(e.target.value === '' ? null : Number(e.target.value))} className="mt-1 block bg-slate-900 border border-slate-700 text-slate-100 rounded px-2 py-1 text-xs">
                {!user && <option value="">自動</option>}
                {Array.from({ length: OSC_MAX }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}
              </select></label>}
          </div>
          <div className="text-[11px] text-slate-300" data-testid="model-guide">有吸收的膜選振子模型；可見光到近紅外都透明的膜選 Cauchy。</div>
          {unchosen ? <div className="text-[11px] text-amber-300" role="status" data-testid="model-unchosen">請選擇模型（選了才能按「自動擬合」）。</div>
            : <div className="flex items-start gap-1.5 text-[11px] text-slate-400"><Info className="w-3.5 h-3.5 text-cyan-400 shrink-0 mt-0.5" /><span>{m === 'auto' && multi ? '多層時這個模型是 Drude＋3 Lorentz；B-Spline 只用於單層。' : MODEL_HINT[m]}</span></div>}
          {m === 'nk' && <div className="text-[11px] space-y-1">
            <label className="block text-slate-300">匯入已知 n/k 檔<input type="file" accept=".mat,.csv,.txt" aria-label="匯入已知 n/k 檔" onChange={e => void loadNk(e.target.files?.[0])} className="mt-1 block w-full text-slate-300" /></label>
            {a.nk ? <div className="text-slate-300" data-testid="nk-summary">已匯入{nkSummaryText(a.nk.name, a.nk)}</div> : <div className="text-amber-300">尚未匯入 n/k 檔；要先匯入才能擬合。</div>}
            {nkError && <div className="text-rose-300" role="alert">{nkError}</div>}
          </div>}
        </div>

        {opticalFixed(layer) && <div className="uf-fixed-note" role="status" data-testid="optical-fixed-note">
          <span>{layer.thicknessFit ? '折射率已固定，只會擬合膜厚' : '折射率與膜厚都已固定，沒有可擬合的參數'}</span>
          <button type="button" data-testid="release-fit" onClick={() => onUpdateLayer(releaseOptical(layer))} className="rounded border border-amber-700 bg-white text-amber-900" title={layer.parameters.A ? '把 A、B 的擬合開關打開' : '把這一層的擬合開關打開'}>放開擬合</button>
        </div>}

        {/* thickness: only the range; the starting value is part of 編輯參數 */}
        <div className="p-2.5 bg-slate-800/80 rounded-lg border border-slate-700 space-y-2" data-testid="thickness-box">
          <div className="font-semibold text-slate-100">膜厚範圍 <span className="text-slate-400 font-mono text-[11px]">nm</span></div>
          {!user && <label className="flex items-center gap-1.5 text-slate-200"><input type="checkbox" aria-label="膜厚自動搜尋" data-testid="thickness-scan" checked={a.scan} onChange={e => onUpdateLayer(setAuto({ scan: e.target.checked }))} /><span>膜厚自動搜尋（不知道大約多厚時）</span></label>}
          {!user && !a.scan && <div className="text-[11px] text-slate-400">輸入預計膜厚的下限與上限；只在範圍內搜尋，下限＝上限就是固定膜厚。</div>}
          {(user || !a.scan) && <div className="grid grid-cols-2 gap-1.5 text-[11px]">
            <div><span className="text-slate-500 block">下限</span><Num value={layer.thicknessMin} label="膜厚下限" onChange={v => setThickness({ thicknessMin: v })} /></div>
            <div><span className="text-slate-500 block">上限</span><Num value={layer.thicknessMax} label="膜厚上限" onChange={v => setThickness({ thicknessMax: v })} /></div>
          </div>}
          {user && layer.thicknessFit && bound && <div className="text-[11px] text-amber-300" data-testid="thickness-bound">⚠ 膜厚停在{bound === 'min' ? '下限' : '上限'}（{layer.thickness.toFixed(2)} nm）：真值可能在範圍外。</div>}
        </div>

        {table && <div className="text-[11px] rounded px-2 py-1 bg-slate-900/60 text-slate-300" data-testid="start-note">
          初始值：<b>{user ? '自訂' : '自動'}</b>{user ? <>（照「進階參數」表的數值、上下限與擬合開關）　<button type="button" data-testid="start-auto" className="uf-linkbtn" onClick={() => onUpdateLayer(setAuto({ start: 'auto' }))}>恢復自動</button></> : '（引擎自己找起點）'}
        </div>}
        <button type="button" data-testid="open-params" className="uf-linkbtn" onClick={onOpenParams}>進階參數…</button>
      </fieldset>
    </aside>
  );
};
