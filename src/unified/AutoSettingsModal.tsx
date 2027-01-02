/**
 * 「擬合設定」 of the auto-fit page. Only options the new engine reads are here; every one of them changes the calculation.
 * (The target model is the layer's model menu, so it is not repeated here.)
 */
import React from 'react';
import { SlidersHorizontal, RotateCcw } from 'lucide-react';
import { isOscModel } from '../autofit/layerModels';
import { nkSummaryText, readNkFile } from '../autofit/nkFile';
import { DropZone } from '../semilab/DropZone';
import { useEscClose } from '../components/useEscClose';
import type { AutoFitSettings, EllipsometryProject, Substrate } from '../types/ellipsometry';
import { autoOf, AUTO_DEFAULTS, defaultOxide, fitRangeOf, layerHasRange, resetSettings, settingsOf, transparentWarning, WAVELENGTH_RANGE_PROBLEM } from './autoBridge';
import { OxideFromBlank } from './OxideFromBlank';
import { ThinFilmSettingsRows } from './ThinFilmSettingsRows';

const SPACINGS = [0.03, 0.05, 0.06, 0.07, 0.1, 0.15];
const field = 'bg-slate-800 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs w-24';

function N({ value, onCommit, label, w = 'w-24', allowBlank, disabled }: { value: number | undefined; onCommit: (v: number | undefined) => void; label: string; w?: string; allowBlank?: boolean; disabled?: boolean }) {
  return <input type="number" step="any" aria-label={label} disabled={disabled} className={`${field} ${w}${disabled ? ' opacity-50' : ''}`} value={value === undefined || !Number.isFinite(value) ? '' : Number(value.toPrecision(9))}
    onChange={e => { if (e.target.value === '') { if (allowBlank) onCommit(undefined); return; } const v = e.target.valueAsNumber; if (Number.isFinite(v)) onCommit(v); }} />;
}
/** A wavelength box: shows 1 decimal while idle; clicking in shows the exact stored number; only typing changes it. */
function NWl({ value, onCommit, label, allowBlank, disabled }: { value: number | undefined; onCommit: (v: number | undefined) => void; label: string; allowBlank?: boolean; disabled?: boolean }) {
  const [draft, setDraft] = React.useState<string | null>(null);
  const ok = value !== undefined && Number.isFinite(value);
  return <input type="text" inputMode="decimal" aria-label={label} disabled={disabled} className={`${field} w-24`} value={draft ?? (ok ? value!.toFixed(1) : '')}
    onFocus={e => { setDraft(ok ? String(Number(value!.toPrecision(12))) : ''); requestAnimationFrame(() => e.target.select()); }}
    onBlur={() => setDraft(null)} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
    onChange={e => { setDraft(e.target.value); const t = e.target.value.trim(); if (t === '') { if (allowBlank) onCommit(undefined); return; } const v = Number(t); if (Number.isFinite(v)) onCommit(v); }} />;
}
const Row = ({ title, hint, children }: { title: string; hint?: React.ReactNode; children: React.ReactNode }) =>
  <div className="space-y-1 border-b border-slate-800 pb-3"><div className="font-semibold text-slate-100">{title}</div><div className="flex flex-wrap items-center gap-2 text-slate-300">{children}</div>{hint && <div className="text-[11px] text-slate-400">{hint}</div>}</div>;

export function AutoSettingsModal({ open, onClose, project, onChange, busy }: { open: boolean; onClose: () => void; project: EllipsometryProject; onChange: (f: (p: EllipsometryProject) => EllipsometryProject) => void; busy: boolean }) {
  const [subErr, setSubErr] = React.useState<string | null>(null);
  useEscClose(open, onClose, busy);   // a fit is running: the window stays as it is
  if (!open) return null;
  const s = settingsOf(project), d = project.experimentData, cfg = project.fittingConfig;
  const set = (patch: Partial<AutoFitSettings>) => onChange(p => ({ ...p, autoFit: { ...p.autoFit, ...patch } }));
  const angles = d?.angles ?? [], active = cfg.activeFitAois ?? angles;
  const single = project.layers.length === 1, m = autoOf(project.layers[0]).model, userStart = autoOf(project.layers[0]).start === 'user';
  const splineUsed = single && !userStart && (m === 'auto' || isOscModel(m) || m === 'sellmeier' || m === 'drude' || m === 'multi_oscillator' || m === 'custom');
  const kkUsed = single && m === 'auto';
  const tw = transparentWarning(project);
  const fr = fitRangeOf(project), badRange = !!fr && !(fr[0] < fr[1]);
  // a layer with its own lower and upper limit already says where to look: the range here would be a second, conflicting setting
  const rangeLocked = project.layers.length > 0 && project.layers.every(layerHasRange);
  const oxide = project.substrate.oxide?.enabled ? project.substrate.oxide.thicknessNm : 0;
  const substrateTable = project.substrate.measured?.tables[0]?.points ?? [];
  const loadSubstrate = async (files: File[]) => {
    setSubErr(null);
    try {
      const f = readNkFile(await files[0].text(), files[0].name);
      const measured: NonNullable<Substrate['measured']> = { kind: 'nk', source: f.name, ambient: project.ambient, tables: [{ points: f.wavelengthNm.map((w, i) => ({ wavelength: w, n: f.n[i], k: f.k[i] })) }] };
      onChange(p => ({ ...p, substrate: { ...p.substrate, measured } }));
    } catch (e) { setSubErr(e instanceof Error ? e.message : String(e)); }
  };

  return (
    <div className="ui1-surface ui1-modal fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4" role="dialog" aria-label="擬合設定" data-testid="settings-modal">
      <div className="bg-slate-900 border border-slate-700 rounded-xl shadow-2xl w-full max-w-2xl overflow-hidden flex flex-col max-h-[92vh]">
        <div className="px-5 py-3 bg-slate-800/80 border-b border-slate-700 flex items-center justify-between">
          <div className="flex items-center space-x-2.5"><SlidersHorizontal className="w-5 h-5 text-cyan-400" /><h2 className="text-sm font-bold text-slate-100">擬合設定</h2><span className="text-[11px] text-slate-400">每一項都會改變計算；目標模型在各層的模型選單</span></div>
          <button onClick={onClose} aria-label="關閉" className="text-slate-400 hover:text-white p-1 rounded hover:bg-slate-700 text-sm">✕</button>
        </div>
        <div className="overflow-y-auto min-h-0 flex-1" data-testid="settings-scroll"><fieldset disabled={busy} className="p-5 space-y-3 text-xs text-slate-200 border-0 min-w-0">
          <ThinFilmSettingsRows project={project} onChange={onChange} Row={Row} Num={N} />
          <Row title="擬合波長範圍 (nm)" hint={d ? `資料：${d.wavelengthMin.toFixed(1)}–${d.wavelengthMax.toFixed(1)} nm。範圍外的點不參與擬合。` : '先匯入資料。'}>
            <NWl value={cfg.fitWavelengthMin ?? d?.wavelengthMin} label="擬合波長下限 (nm)" onCommit={v => onChange(p => ({ ...p, fittingConfig: { ...p.fittingConfig, fitWavelengthMin: v ?? p.experimentData?.wavelengthMin } }))} allowBlank />
            <span>–</span>
            <NWl value={cfg.fitWavelengthMax ?? d?.wavelengthMax} label="擬合波長上限 (nm)" onCommit={v => onChange(p => ({ ...p, fittingConfig: { ...p.fittingConfig, fitWavelengthMax: v ?? p.experimentData?.wavelengthMax } }))} allowBlank />
            {badRange && <span role="alert" data-testid="fit-range-problem" className="text-amber-300">⚠ {WAVELENGTH_RANGE_PROBLEM}，目前不能按擬合</span>}
          </Row>
          {angles.length > 1 && <Row title="參與擬合的入射角" hint="至少選一個。">
            {angles.map(a => <label key={a} className="flex items-center gap-1"><input type="checkbox" aria-label={`使用 ${a}°`} checked={active.includes(a)} onChange={e => {
              const next = e.target.checked ? [...active, a].sort((x, y) => x - y) : active.filter(x => x !== a);
              if (next.length) onChange(p => ({ ...p, fittingConfig: { ...p.fittingConfig, activeFitAois: next } }));
            }} />{a}°</label>)}
          </Row>}
          <Row title="透明波段下限 (nm)" hint="從這個波長往長波長的部分當成不吸收（k = 0），用來先決定膜厚與起點。預設 430。">
            <NWl value={s.transparentMinNm} label="透明波段下限 (nm)" onCommit={v => v !== undefined && v > 0 && set({ transparentMinNm: v })} />
            {tw && <span role="alert" data-testid="transparent-warning" className="text-amber-300">⚠ {tw}</span>}
          </Row>
          <Row title="膜厚初值搜尋範圍 (nm)" hint={rangeLocked ? '要改範圍，請到該層的膜厚欄位（下限與上限）。' : '只決定「膜厚自動搜尋」找起點的範圍，之後的細擬合可以走出這個範圍；要把最終膜厚限制在某區間，請在該層設膜厚下限與上限。只對選「膜厚自動搜尋」的層有用。'}>
            <N value={s.thicknessMinNm} label="膜厚初值搜尋下限 (nm)" disabled={rangeLocked} onCommit={v => v !== undefined && v > 0 && set({ thicknessMinNm: v })} />
            <span>–</span>
            <N value={s.thicknessMaxNm} label="膜厚初值搜尋上限 (nm)" disabled={rangeLocked} onCommit={v => v !== undefined && v > s.thicknessMinNm && set({ thicknessMaxNm: v })} />
            {rangeLocked && <span className="text-cyan-300" data-testid="range-locked">已使用該層填的範圍{project.layers.length === 1 ? `（${project.layers[0].thicknessMin}–${project.layers[0].thicknessMax} nm）` : ''}</span>}
          </Row>
          <Row title="B-Spline 解析度（eV）" hint={<>「自動」會試數種間距取 MSE 最低的。你指定的間距若讓 MSE 偏高，結果裡會建議改回「自動」。{!splineUsed && <span className="text-amber-300">　目前的結構（{single ? (userStart ? '自訂' : '這個模型') : '多層'}）用不到 B-spline。</span>}</>}>
            <select aria-label="B-Spline 解析度（eV）" value={s.nodeSpacingEv ?? ''} onChange={e => set({ nodeSpacingEv: e.target.value ? Number(e.target.value) : null })} className="bg-slate-800 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs">
              <option value="">自動</option>{SPACINGS.map(v => <option key={v} value={v}>{v} eV</option>)}
            </select>
          </Row>
          <Row title="KK（Kramers–Kronig 一致的 B-spline，只用於 B-Spline）" hint={<>只用於模型選「B-Spline」的單層；選振子模型、Cauchy 等時這個設定不會用到。開啟：ε₂ 係數 ≥ 0，ε₁ 由 KK 算出，另加 ε∞、UV 與 IR 極點；自動試 0.05、0.06、0.07、0.1 eV 取 MSE 最低（指定間距時只用該間距）。{!kkUsed && <span className="text-amber-300" data-testid="kk-not-used">　目前的模型不是 B-Spline，這個設定不會用到。</span>}</>}>
            <label className="flex items-center gap-1.5"><input type="checkbox" aria-label="KK" checked={s.kk} onChange={e => set({ kk: e.target.checked })} />開啟 KK</label>
          </Row>
          <Row title="入射角偏移（Angle Offset）" hint="額外擬合一個共同的入射角偏移（度）。單層膜可用；多層膜只有每一層都是「已知 n/k」時可用。"><label className="flex items-center gap-1.5"><input type="checkbox" aria-label="擬合 入射角偏移（Angle Offset）" checked={s.fitAoiShift} onChange={e => set({ fitAoiShift: e.target.checked })} />擬合 入射角偏移（Angle Offset）</label></Row>
          {/* a bare wafer dropped here must not reach the page, which takes it as new sample data */}
          <div data-testid="oxide-row" onDrop={e => { e.preventDefault(); e.stopPropagation(); }}>
          <Row title="基板上的氧化層（SiO₂，nm）" hint="0＝不加。固定厚度、不擬合。若實際有氧化層而未填，膜厚會偏大約氧化層的厚度。不知道厚度時，可用同一批、沒有塗膜的矽晶圓求出；程式不會從有膜的樣品判斷氧化層，因為和膜分不開。">
            <N value={oxide} label="氧化層 (nm)" onCommit={v => v !== undefined && v >= 0 && onChange(p => ({ ...p, substrate: { ...p.substrate, oxide: defaultOxide(v) } }))} />
            <OxideFromBlank project={project} oxide={oxide} onChange={onChange} />
          </Row>
          </div>
          {/* a file dropped beside the box must not reach the page, which takes it as new sample data */}
          <div data-testid="substrate-row" onDrop={e => { e.preventDefault(); e.stopPropagation(); }}>
          <Row title="實測基板 n/k" hint={project.substrate.measured ? (oxide > 0 ? `目前另外加了 ${oxide} nm 氧化層。裸晶圓的 n/k 若已含表面氧化層，請把氧化層改成 0，以免重複計算。` : undefined) : '預設用程式內建的 Si-final。要用自己量的裸晶圓，匯入 CompleteEASE 的 B-Spline .mat，或 CSV：波長 (nm)、n、k。'}>
            <span data-testid="substrate-summary">{project.substrate.measured ? (substrateTable.length ? `使用${nkSummaryText(project.substrate.measured.source, { wavelengthNm: substrateTable.map(q => q.wavelength), n: substrateTable.map(q => q.n), k: substrateTable.map(q => q.k) })}` : `使用「${project.substrate.measured.source}」`) : 'Si-final（程式內建）'}</span>
            {project.substrate.measured && <button type="button" onClick={() => onChange(p => ({ ...p, substrate: { ...p.substrate, measured: undefined } }))} className="px-2 py-1 rounded border border-slate-700 bg-slate-800 hover:bg-slate-700">改回 Si-final</button>}
            <span style={{ minWidth: 240 }}><DropZone compact title="匯入基板 n/k 檔" hint="CompleteEASE B-Spline .mat，或 CSV：波長 (nm)、n、k" testId="af-substrate" accept=".mat,.csv,.txt" onFiles={f => void loadSubstrate(f)} /></span>
            {subErr && <span className="text-rose-300" role="alert">{subErr}</span>}
          </Row>
          </div>
          <div className="text-[11px] text-slate-400">不會加入任何壓低 k 或偏好 k = 0 的項目。</div>
        </fieldset></div>
        <div className="px-5 py-3 border-t border-slate-700 flex items-center justify-between bg-slate-800/50">
          <button type="button" data-testid="settings-reset" disabled={busy} onClick={() => onChange(resetSettings)} className="px-3 py-1.5 rounded border border-slate-600 text-slate-200 hover:bg-slate-700 text-xs flex items-center gap-1.5"><RotateCcw className="w-3.5 h-3.5" />恢復預設</button>
          <span className="text-[11px] text-slate-500">預設：{AUTO_DEFAULTS.transparentMinNm} nm、節點自動、KK 關、氧化層 0</span>
          <button type="button" onClick={onClose} className="px-4 py-1.5 rounded bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-semibold">完成</button>
        </div>
      </div>
    </div>
  );
}
