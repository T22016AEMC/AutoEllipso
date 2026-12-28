/**
 * AutoEllipso — Fitting Strategy & Configuration Modal
 *
 * Settings are grouped by the manual's stages (values, defaults and saved field names unchanged):
 *  ① 樣品與基板  ② 資料  ③ 流程參數 (Cauchy → B-Spline → Gen-Osc／物理模型)  ④ 進階
 * Old-flow options (kept for comparison) are folded inside ④ under 「舊流程（對照用）」.
 */

import React from 'react';
import { useEscClose } from './useEscClose';
import {
  SlidersHorizontal,
  Flame,
  Zap,
  Disc,
  Layers3,
  RotateCcw,
} from 'lucide-react';
import { Ambient, EllipsometryDataPoint, FittingConfig, Substrate } from '../types/ellipsometry';
import {automaticStartingRange} from '../fitting/automaticRange';
import {MeasuredSubstrateControls} from './MeasuredSubstrateControls';
import {SubstrateOxideControls} from './SubstrateOxideControls';
import {BSPLINE_RESOLUTION_HINT} from './uiText';

interface FittingStrategyModalProps {
  isOpen: boolean;
  onClose: () => void;
  config: FittingConfig;
  onUpdateConfig: (config: FittingConfig) => void;
  onStartFit: () => void;
  isFitting: boolean;
  points?:EllipsometryDataPoint[];
  aois?:number[];
  /** Substrate / oxide controls are shown in zone ① when these are given. */
  substrate?:Substrate;
  ambient?:Ambient;
  onUpdateSubstrate?:(substrate:Substrate)=>void;
  /** The manual tab runs step by step: there is no "standard / aggressive" run strategy and no run button here. */
  stepwise?:boolean;
}

function Zone({id,title,subtitle,open=true,children}:{id:string;title:string;subtitle?:string;open?:boolean;children:React.ReactNode}) {
  return (
    <details open={open} data-testid={`settings-zone-${id}`} className="settings-zone rounded-lg border border-slate-700 bg-slate-900/60">
      <summary className="cursor-pointer select-none px-3 py-2 font-semibold text-slate-100 flex items-baseline gap-2">
        <span>{title}</span>{subtitle&&<span className="text-[10px] font-normal text-slate-400">{subtitle}</span>}
      </summary>
      <div className="space-y-3 border-t border-slate-800 p-3">{children}</div>
    </details>
  );
}
const Sub=({title,children}:{title:string;children:React.ReactNode})=><fieldset className="space-y-2 rounded border border-slate-800 p-2"><legend className="px-1 text-slate-300 font-semibold">{title}</legend>{children}</fieldset>;

export const FittingStrategyModal: React.FC<FittingStrategyModalProps> = ({
  isOpen,
  onClose,
  config,
  onUpdateConfig,
  onStartFit,
  isFitting,
  points=[],aois=[],
  substrate,ambient,onUpdateSubstrate,stepwise=false,
}) => {
  useEscClose(isOpen, onClose, isFitting);   // a fit is running: the window stays
  if (!isOpen) return null;

  const sampleStructure = config.sampleStructure ?? 'single_layer';
  const mode = config.fittingStrategy || 'aggressive';
  const knotCount = config.maxBsplineKnots ?? config.knotCount ?? 40;
  const minThickness = config.minThickness ?? 0.1;
  const maxThickness = config.maxThickness ?? 5000.0;
  const enableMultiStart = config.enableMultiStart ?? true;
  const enablePhysicalConstraints = config.enablePhysicalConstraints ?? true;
  const finalModel = config.finalPhysicalModelSelection ?? 'auto';
  const lo=config.fitWavelengthMin??(points.length?Math.min(...points.map(p=>p.wavelength)):undefined);
  const hi=config.fitWavelengthMax??(points.length?Math.max(...points.map(p=>p.wavelength)):undefined);
  const selectedAois=config.activeFitAois??aois,selectedPoints=points.filter(p=>selectedAois.includes(p.aoi));
  const startingRange=lo!==undefined&&hi!==undefined?automaticStartingRange(config,selectedPoints,lo,hi):undefined;
  const fitLo=lo??NaN,fitHi=hi??NaN;
  const invalidRange=!(fitLo>0&&fitHi>fitLo)||selectedPoints.filter(p=>p.wavelength>=fitLo&&p.wavelength<=fitHi).length<6;

  const handleResetDefaults = () => {
    onUpdateConfig({
      ...config,
      sampleStructure: 'single_layer',
      fittingStrategy: 'aggressive',
      engineeringTargetMse:undefined,fitObjective:'ncs',bsplineMethod:'manual',bsplineResolutionEv:.3,bsplineKkMode:'auto',bsplineKk:undefined,bsplineGlobalNk:false,bsplineForcePositive:true,bsplineTransparentMin:undefined,bsplineTransparentMax:undefined,
      maxOscillators: 3,
      knotCount: 40,
      maxBsplineKnots: 40,
      minThickness: 0.1,
      maxThickness: 5000.0,
      enableMultiStart: true,
      enableAdaptiveModel: true,
      enablePhysicalConstraints: true,
      psiWeight: 1.0,
      deltaWeight: 1.0,
      finalPhysicalModelSelection: 'auto',
      startingWavelengthMin:undefined,startingWavelengthMax:undefined,
    });
  };

  return (
    <div className="ui1-surface ui1-modal fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="bg-slate-900 border border-slate-700 rounded-xl shadow-2xl w-full max-w-3xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="px-5 py-4 bg-slate-800/80 border-b border-slate-700 flex items-center justify-between">
          <div className="flex items-center space-x-2.5">
            <SlidersHorizontal className="w-5 h-5 text-cyan-400" />
            <div>
              <h2 className="text-sm font-bold text-slate-100 flex items-center space-x-2">
                <span>AutoEllipso 擬合設定與樣品結構</span>
                {!stepwise && (                mode === 'aggressive' ? (
                  <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-rose-500/20 text-rose-300 border border-rose-500/40 flex items-center space-x-1">
                    <Flame className="w-3 h-3 text-rose-400" />
                    <span>積極擬合</span>
                  </span>
                ) : (
                  <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-slate-700 text-slate-300 border border-slate-600">
                    標準擬合
                  </span>
                ))}
              </h2>
              <p className="text-[11px] text-slate-400 mt-0.5">
                單層反演優先、固定前處理 (Cauchy → B-spline) 與全域厚度多起點聯立最佳化
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-white p-1 rounded hover:bg-slate-700 text-sm"
          >
            ✕
          </button>
        </div>

        {/* Content Body */}
        <div className="p-5 space-y-3 overflow-y-auto text-xs text-slate-200">
          {/* ① 樣品與基板 */}
          <Zone id="sample" title="① 樣品與基板" subtitle="層結構、基板（Si-final／實測晶圓）、氧化層">
            <div className="space-y-2">
              <label className="text-xs font-semibold text-slate-200 flex items-center justify-between">
                <span>樣品結構 (Sample Structure)</span>
                <span className="text-[10px] text-cyan-400 font-mono">
                  {sampleStructure === 'single_layer' ? '★ Single Layer 模式' : 'Multi-Layer 模式'}
                </span>
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label
                  className={`p-3 rounded-lg border cursor-pointer flex flex-col space-y-1 transition-all ${
                    sampleStructure === 'single_layer'
                      ? 'bg-cyan-950/50 border-cyan-500 text-cyan-100 ring-1 ring-cyan-500/40'
                      : 'bg-slate-800/60 border-slate-700 text-slate-300 hover:border-slate-600'
                  }`}
                >
                  <div className="flex items-center space-x-2 font-semibold">
                    <input
                      type="radio"
                      name="sampleStructure"
                      checked={sampleStructure === 'single_layer'}
                      onChange={() => onUpdateConfig({ ...config, sampleStructure: 'single_layer' })}
                      className="text-cyan-500 focus:ring-0"
                    />
                    <span className="flex items-center space-x-1.5">
                      <Disc className="w-3.5 h-3.5 text-cyan-400" />
                      <span>○ Single Layer (預設推薦)</span>
                    </span>
                  </div>
                  <span className="text-[11px] text-slate-400 pl-5">
                    Ambient → Film → Substrate。聚焦於單一未知薄膜之 Thickness 與 n(λ), k(λ) 聯立反演。
                  </span>
                </label>

                <label
                  className={`p-3 rounded-lg border cursor-pointer flex flex-col space-y-1 transition-all ${
                    sampleStructure === 'multi_layer'
                      ? 'bg-indigo-950/50 border-indigo-500 text-indigo-100 ring-1 ring-indigo-500/40'
                      : 'bg-slate-800/60 border-slate-700 text-slate-300 hover:border-slate-600'
                  }`}
                >
                  <div className="flex items-center space-x-2 font-semibold">
                    <input
                      type="radio"
                      name="sampleStructure"
                      checked={sampleStructure === 'multi_layer'}
                      onChange={() => onUpdateConfig({ ...config, sampleStructure: 'multi_layer' })}
                      className="text-indigo-500 focus:ring-0"
                    />
                    <span className="flex items-center space-x-1.5">
                      <Layers3 className="w-3.5 h-3.5 text-indigo-400" />
                      <span>● Multi-Layer (多層堆疊)</span>
                    </span>
                  </div>
                  <span className="text-[11px] text-slate-400 pl-5">
                    Ambient → Layer 1 → Layer 2 → ... → Substrate。啟用多層膜傳遞矩陣進階管理。
                  </span>
                </label>
              </div>
            </div>
            {substrate&&ambient&&onUpdateSubstrate?<>
              <p data-testid="settings-substrate-summary" className="font-semibold">基板：{substrate.name}（{substrate.measured?'使用者實測裸晶圓 n/k 表':substrate.modelId}）</p>
              <MeasuredSubstrateControls substrate={substrate} ambient={ambient} points={points} onChange={onUpdateSubstrate}/>
              <SubstrateOxideControls substrate={substrate} onChange={onUpdateSubstrate} prefix="擬合設定：" testId="strategy-substrate-oxide-settings"/>
            </>:<p className="text-slate-400">基板與氧化層請在左側樣品結構面板設定。</p>}
          </Zone>

          {/* ② 資料 */}
          <Zone id="data" title="② 資料" subtitle="AOI、波長範圍">
            <p className="font-semibold">目前擬合範圍：{lo??'—'}–{hi??'—'} nm；AOI：{selectedAois.join(' / ')||'未選擇'}°</p>
            <div className="grid grid-cols-2 gap-3">
              <label>擬合最小波長 (nm)<input aria-label="擬合最小波長" type="number" step="any" value={lo??''} onChange={e=>onUpdateConfig({...config,fitWavelengthMin:e.target.value===''?undefined:Number(e.target.value)})} className="block w-full bg-slate-800 border rounded p-1"/></label>
              <label>擬合最大波長 (nm)<input aria-label="擬合最大波長" type="number" step="any" value={hi??''} onChange={e=>onUpdateConfig({...config,fitWavelengthMax:e.target.value===''?undefined:Number(e.target.value)})} className="block w-full bg-slate-800 border rounded p-1"/></label>
            </div>
            <fieldset><legend>擬合 AOI</legend><div className="flex gap-3">{aois.map(a=><label key={a}><input type="checkbox" checked={selectedAois.includes(a)} onChange={e=>onUpdateConfig({...config,activeFitAois:e.target.checked?[...selectedAois,a].sort((x,y)=>x-y):selectedAois.filter(v=>v!==a)})}/>{a}°</label>)}</div></fieldset>
            {invalidRange&&<p role="alert" className="text-red-300">擬合範圍須有效，且所選 AOI／範圍至少包含6個量測點。</p>}
          </Zone>

          {/* ③ 流程參數（手冊順序） */}
          <Zone id="stages" title="③ 流程參數" subtitle="依手冊順序：Cauchy → B-Spline → Gen-Osc／物理模型">
            <Sub title="Cauchy">
              <div className="grid grid-cols-2 gap-3">
                <label>Cauchy／擴展起始最小波長 (nm)<input aria-label="起始最小波長" type="number" step="any" placeholder="自動" value={config.startingWavelengthMin??''} onChange={e=>onUpdateConfig({...config,startingWavelengthMin:e.target.value===''?undefined:Number(e.target.value)})} className="block w-full bg-slate-800 border rounded p-1"/></label>
                <label>Cauchy／擴展起始最大波長 (nm)<input aria-label="起始最大波長" type="number" step="any" placeholder="自動" value={config.startingWavelengthMax??''} onChange={e=>onUpdateConfig({...config,startingWavelengthMax:e.target.value===''?undefined:Number(e.target.value)})} className="block w-full bg-slate-800 border rounded p-1"/></label>
              </div>
              <p>留空＝自動。請選擇膜層透明的波段，例如有機膜常用 300–900 nm</p>
              {startingRange?.warning&&<p role="alert" className="text-amber-300">{startingRange.warning}</p>}
              <label className="block">Assume Transparent Region 最小 nm（留空＝關）<input aria-label="透明波段最小 nm" type="number" value={config.bsplineTransparentMin??''} onChange={e=>onUpdateConfig({...config,bsplineTransparentMin:e.target.value===''?undefined:Number(e.target.value)})}/></label>
              <label className="block">Assume Transparent Region 最大 nm<input aria-label="透明波段最大 nm" type="number" value={config.bsplineTransparentMax??''} onChange={e=>onUpdateConfig({...config,bsplineTransparentMax:e.target.value===''?undefined:Number(e.target.value)})}/></label>
              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-slate-300 font-semibold flex items-center justify-between"><span>厚度搜尋下限 (Min d)</span><span className="text-slate-400 font-mono text-[11px]">{minThickness} nm</span></span>
                  <input
                    type="number"
                    step="0.5"
                    min="0.05"
                    max="100.0"
                    value={minThickness}
                    onChange={(e) =>
                      onUpdateConfig({ ...config, minThickness: Math.max(0.05, parseFloat(e.target.value) || 0.1) })
                    }
                    className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-1.5 font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
                  />
                  <span className="text-[10px] text-slate-500 mt-1 block">全域搜尋最小膜厚</span>
                </label>
                <label className="block">
                  <span className="text-slate-300 font-semibold flex items-center justify-between"><span>厚度搜尋上限 (Max d)</span><span className="text-slate-400 font-mono text-[11px]">{maxThickness} nm</span></span>
                  <input
                    type="number"
                    step="50"
                    min="100.0"
                    max="10000.0"
                    value={maxThickness}
                    onChange={(e) =>
                      onUpdateConfig({ ...config, maxThickness: Math.min(10000.0, parseFloat(e.target.value) || 5000.0) })
                    }
                    className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-1.5 font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
                  />
                  <span className="text-[10px] text-slate-500 mt-1 block">全域搜尋最大膜厚 (上限 5000 nm)</span>
                </label>
              </div>
            </Sub>

            <Sub title="B-Spline（手冊方法）">
              <label className="block">解析度 (eV)<input aria-label="B-spline 解析度（eV）" type="number" step="0.01" min="0.001" value={config.bsplineResolutionEv??.3} onChange={e=>onUpdateConfig({...config,bsplineResolutionEv:Number(e.target.value)})} className="block bg-slate-800"/></label>
              <p className="text-[11px] text-slate-400" data-testid="bspline-resolution-hint">{BSPLINE_RESOLUTION_HINT}</p>
              <label className="block">KK 採用方式 <select aria-label="KK 採用方式" value={config.bsplineKkMode??(config.bsplineKk===undefined?'auto':config.bsplineKk?'on':'off')} onChange={e=>onUpdateConfig({...config,bsplineKkMode:e.target.value as 'auto'|'on'|'off',bsplineKk:undefined})}><option value="auto">自動：OFF → ON；MSE ≤ 1.25 倍採用 ON</option><option value="on">強制 KK ON</option><option value="off">強制 KK OFF</option></select></label>
              <label className="block"><input type="checkbox" checked={config.bsplineForcePositive??true} onChange={e=>onUpdateConfig({...config,bsplineForcePositive:e.target.checked})}/>Force E2 Positive（預設開）</label>
              <label className="block"><input type="checkbox" checked={config.bsplineGlobalNk??false} onChange={e=>onUpdateConfig({...config,bsplineGlobalNk:e.target.checked})}/>Global n/k 起點（20×3，預設關閉）</label>
              <p>能量等距 ε1／ε2 控制點，不使用額外平滑懲罰或 BIC 選節點。每窗停止原因會保存在結果。</p>
              {(!Number.isFinite(config.bsplineResolutionEv??.3)||(config.bsplineResolutionEv??.3)<=0)&&<p role="alert">B-spline 解析度須為正數 (eV)。</p>}
            </Sub>

            <Sub title="Gen-Osc／物理模型">
              <label className="text-xs font-semibold text-slate-200 flex items-center justify-between">
                <span>目標物理模型 (Physical Model Selection)</span>
                <span className="text-[10px] text-slate-400 font-mono">
                  前處理永遠固定為 Cauchy → B-spline
                </span>
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                {[
                  { id: 'auto', name: 'Automatic (自動比對)', desc: '比對 Gaussian / Lorentz / TL / Drude' },
                  { id: 'gaussian', name: 'Gaussian (1~3)', desc: '無序半導體/介電質吸收態' },
                  { id: 'lorentz', name: 'Lorentz (1~3)', desc: '束縛電子/晶體共振態' },
                  { id: 'tauc_lorentz', name: 'Tauc-Lorentz (1~3)', desc: '非晶帶邊 (Eg)' },
                  { id: 'drude', name: 'Drude', desc: '金屬/自由載子傳導' },
                ].map((mItem) => (
                  <button
                    key={mItem.id}
                    onClick={() => onUpdateConfig({ ...config, finalPhysicalModelSelection: mItem.id })}
                    className={`p-2 rounded-lg border text-left flex flex-col justify-between transition-all ${
                      finalModel === mItem.id
                        ? 'bg-cyan-950/60 border-cyan-500 text-cyan-200 ring-1 ring-cyan-500/30'
                        : 'bg-slate-800/60 border-slate-700 text-slate-400 hover:border-slate-600'
                    }`}
                  >
                    <span className="font-semibold text-[11px] text-slate-200">{mItem.name}</span>
                    <span className="text-[10px] text-slate-400 mt-1">{mItem.desc}</span>
                  </button>
                ))}
              </div>
            </Sub>
          </Zone>

          {/* ④ 進階 */}
          <Zone id="advanced" title="④ 進階" subtitle="擬合目標、工程目標；舊流程另收於下方" open={false}>
            <label className="block">擬合目標 <select aria-label="擬合目標" className="bg-slate-800" value={config.fitObjective??'ncs'} onChange={e=>onUpdateConfig({...config,fitObjective:e.target.value as 'ncs'|'psiDelta'})}>
              <option value="ncs">NCS（手冊定義，預設）</option><option value="psiDelta">Ψ/Δ（舊行為，供對照）</option>
            </select><p>NCS 不使用 σ、點權重或 Ψ/Δ 權重。</p></label>
            <label className="block">工程目標 MSE（手冊 MSE，選填）<input aria-label="工程目標 MSE" type="number" min="0" step="any" className="block bg-slate-800" value={config.engineeringTargetMse??''} onChange={e=>onUpdateConfig({...config,engineeringTargetMse:e.target.value===''?undefined:Number(e.target.value)})}/></label>
            <p>只顯示 MSE 與目標的比較，不判定成功／失敗，也不作最佳化停止條件。</p>

            <details data-testid="settings-legacy" className="rounded border border-slate-700">
              <summary className="cursor-pointer select-none px-3 py-2 font-semibold text-slate-300">舊流程（對照用）</summary>
              <div className="space-y-3 border-t border-slate-800 p-3">
                <label className="block">B-spline 方法 <select aria-label="B-spline 方法" className="bg-slate-800" value={config.bsplineMethod??'manual'} onChange={e=>onUpdateConfig({...config,bsplineMethod:e.target.value as 'manual'|'legacy'})}><option value="manual">manual（ε／KK，預設）</option><option value="legacy">legacy（舊流程對照）</option></select></label>
                {config.bsplineMethod==='legacy'&&<div>
                  <label className="block text-slate-300 font-semibold mb-1 flex items-center justify-between">
                    <span>Adaptive B-spline 節點上限</span>
                    <span className="text-cyan-400 font-mono text-[11px]">{knotCount} Knots</span>
                  </label>
                  <select
                    value={knotCount}
                    onChange={(e) =>
                      onUpdateConfig({ ...config, knotCount: parseInt(e.target.value, 10), maxBsplineKnots: parseInt(e.target.value, 10) })
                    }
                    className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-1.5 font-mono text-slate-100 focus:outline-none focus:border-cyan-500"
                  >
                    <option value={8}>8 Knots (Standard 標準)</option>
                    <option value={12}>12 Knots (Standard / Aggressive)</option>
                    <option value={16}>16 Knots (Aggressive 高解析度)</option>
                    <option value={20}>20 Knots</option>
                    <option value={24}>24 Knots</option><option value={32}>32 Knots</option><option value={40}>40 Knots (上限)</option>
                  </select>
                  <span className="text-[10px] text-slate-500 mt-1 block">
                    逐階暖啟動，依資料 BIC 決定停止與採用階段
                  </span>
                </div>}

                {!stepwise && <div>
                  <label className="block text-slate-300 font-semibold mb-1">
                    擬合運行策略 (Fitting Strategy)
                  </label>
                  <div className="grid grid-cols-2 gap-2 mt-1">
                    <button
                      onClick={() => onUpdateConfig({ ...config, fittingStrategy: 'standard' })}
                      className={`p-2 rounded border text-left ${
                        mode === 'standard'
                          ? 'bg-cyan-950/60 border-cyan-500 text-cyan-200'
                          : 'bg-slate-800 border-slate-700 text-slate-400'
                      }`}
                    >
                      <div className="font-semibold text-xs">Standard Fit</div>
                      <div className="text-[10px] text-slate-400 mt-0.5">8 步標準收斂</div>
                    </button>
                    <button
                      onClick={() => onUpdateConfig({ ...config, fittingStrategy: 'aggressive' })}
                      className={`p-2 rounded border text-left ${
                        mode === 'aggressive'
                          ? 'bg-rose-950/60 border-rose-500 text-rose-200'
                          : 'bg-slate-800 border-slate-700 text-slate-400'
                      }`}
                    >
                      <div className="font-semibold text-xs flex items-center space-x-1">
                        <Flame className="w-3 h-3 text-rose-400" />
                        <span>Aggressive Fit</span>
                      </div>
                      <div className="text-[10px] text-slate-400 mt-0.5">強制深度尋優 (Top 5 Multi-Start)</div>
                    </button>
                  </div>
                </div>}

                <label className="block text-xs text-slate-300">擬合權重（僅 Ψ/Δ 對照使用）
                  <select disabled={(config.fitObjective??'ncs')==='ncs'} aria-label="擬合權重" value={config.fitWeighting} onChange={e=>onUpdateConfig({...config,fitWeighting:e.target.value as FittingConfig['fitWeighting']})}
                    className="block w-full mt-1 bg-slate-800 border border-slate-700 rounded px-3 py-1.5">
                    <option value="standard_deviation">依量測不確定度 σ（Woollam 標準，建議）</option>
                    <option value="uniform">均勻權重</option><option value="psi_dominant">Ψ 優先</option>
                  </select>
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="flex items-center space-x-2.5 p-2.5 bg-slate-800/50 border border-slate-700/80 rounded-lg cursor-pointer">
                    <input
                      type="checkbox"
                      checked={enableMultiStart}
                      onChange={(e) => onUpdateConfig({ ...config, enableMultiStart: e.target.checked })}
                      className="rounded text-cyan-500 focus:ring-0"
                    />
                    <div>
                      <div className="font-medium text-slate-200 text-xs">Top 5 Multi-Start 聯立尋優</div>
                      <div className="text-[10px] text-slate-400">厚度候選點結合振盪子參數微擾，杜絕局部極小值</div>
                    </div>
                  </label>

                  <label className="flex items-center space-x-2.5 p-2.5 bg-slate-800/50 border border-slate-700/80 rounded-lg cursor-pointer">
                    <input
                      type="checkbox"
                      checked={enablePhysicalConstraints}
                      onChange={(e) =>
                        onUpdateConfig({ ...config, enablePhysicalConstraints: e.target.checked })
                      }
                      className="rounded text-cyan-500 focus:ring-0"
                    />
                    <div>
                      <div className="font-medium text-slate-200 text-xs">物理邊界嚴格約束</div>
                      <div className="text-[10px] text-slate-400">保證 n ≥ 1.0, k ≥ 0.0, d &gt; 0, E₀ &gt; Eg</div>
                    </div>
                  </label>
                </div>
              </div>
            </details>
          </Zone>
        </div>

        {/* Footer Actions */}
        <div className="px-5 py-3.5 bg-slate-800/80 border-t border-slate-700 flex items-center justify-between">
          <button
            onClick={handleResetDefaults}
            className="text-xs text-slate-400 hover:text-slate-200 flex items-center space-x-1"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>恢復 AutoEllipso 預設值</span>
          </button>

          <div className="flex items-center space-x-3">
            <button
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-md text-xs font-medium text-slate-300 hover:bg-slate-700 transition-colors"
            >
              關閉
            </button>
            {!stepwise && <button
              onClick={() => {
                onClose();
                onStartFit();
              }}
              disabled={isFitting||invalidRange}
              className={`px-5 py-1.5 rounded-md text-xs font-bold text-white shadow-lg flex items-center space-x-1.5 transition-all ${
                mode === 'aggressive'
                  ? 'bg-gradient-to-r from-rose-600 to-orange-500 hover:from-rose-500 hover:to-orange-400'
                  : 'bg-cyan-600 hover:bg-cyan-500'
              }`}
            >
              <Zap className="w-3.5 h-3.5 fill-current" />
              <span>{mode === 'aggressive' ? '立即執行強制擬合' : '立即執行標準擬合'}</span>
            </button>}
          </div>
        </div>
      </div>
    </div>
  );
};
