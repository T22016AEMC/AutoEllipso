import React,{useState} from 'react';
import type {EllipsometryDataPoint,FittingResult} from '../types/ellipsometry';
import {isGenOscParameterization} from '../fitting/genOscWorkflow';
import {FitAssessmentSummary} from './FitAssessmentSummary';
import {FitStatisticsPanel,ParameterEstimate} from './FitStatisticsPanel';
import {GenOscReferencePanel} from './GenOscReferencePanel';
import {KkPassSummary,ResidualCharts,StabilityDetails} from './AutomaticResultDiagnostics';
import {BSPLINE_RESOLUTION_HINT} from './uiText';
import {ExistingOpticalComparison,FreeFormOnDemand,ManualWindowsTable,type FreeFormOnDemandControls} from './OpticalModelComparisonPanel';

/**
 * Result page arranged by the manual's stage order. Only existing result fields are rearranged;
 * a field that was not stored is shown as "—". No number here is computed beyond min/max of stored arrays.
 */
const f=(x:number|null|undefined,digits=6)=>x==null||!Number.isFinite(x)?'—':x.toPrecision(digits);
export const NOT_PRODUCED='此階段結果未產生';
type Curve={name:string;color:string;points:{wavelength:number;n:number;k:number}[]};

/** Static n/k chart (one panel for n, one for k). */
export function NkCurves({curves,title}:{curves:Curve[];title:string}) {
  const usable=curves.filter(c=>c.points.length>0);
  if(!usable.length)return <p data-testid="stage-nk-empty">{title}：—</p>;
  const all=usable.flatMap(c=>c.points),lo=Math.min(...all.map(p=>p.wavelength)),hi=Math.max(...all.map(p=>p.wavelength));
  return <figure data-testid="stage-nk" className="my-2">
    <figcaption className="text-xs">{title}　{usable.map(c=><span key={c.name} style={{color:c.color}} className="mr-3">━ {c.name}</span>)}</figcaption>
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">{(['n','k'] as const).map(key=>{
      const values=usable.flatMap(c=>c.points.map(p=>p[key])).filter(Number.isFinite),min=key==='k'?0:Math.min(...values),max=Math.max(min+1e-8,...values);
      const xy=(w:number,v:number)=>`${40+(w-lo)/Math.max(1e-12,hi-lo)*420},${150-(v-min)/(max-min)*125}`;
      return <svg key={key} viewBox="0 0 480 180" role="img" aria-label={`${title}：${key}`} className="w-full">
        <path d="M40 15 V150 H465" stroke="#64748b" fill="none"/>
        <text x="4" y="14" fill="currentColor" fontSize="11">{key}</text>
        <text x="40" y="172" fill="currentColor" fontSize="11">{lo.toFixed(0)} nm</text><text x="400" y="172" fill="currentColor" fontSize="11">{hi.toFixed(0)} nm</text>
        <text x="42" y="12" fill="currentColor" fontSize="10">{max.toPrecision(4)}</text><text x="2" y="150" fill="currentColor" fontSize="10">{min.toPrecision(3)}</text>
        {usable.map(c=><polyline key={c.name} fill="none" stroke={c.color} strokeWidth="1.5" points={c.points.map(p=>xy(p.wavelength,p[key])).join(' ')}/>)}
      </svg>;
    })}</div>
  </figure>;
}

/** Psi/Delta experiment (grey) against simulation (colour) for each AOI. */
export function PsiDeltaCurves({points}:{points:EllipsometryDataPoint[]}) {
  const usable=points.filter(p=>p.psiCalc!=null&&p.deltaCalc!=null);
  if(!usable.length)return <p>Ψ／Δ 實驗對模擬：—</p>;
  const angles=[...new Set(usable.map(p=>p.aoi))].sort((a,b)=>a-b),colors=['#0284c7','#ea580c','#16a34a','#9333ea'];
  const lo=Math.min(...usable.map(p=>p.wavelength)),hi=Math.max(...usable.map(p=>p.wavelength));
  return <figure data-testid="stage-psi-delta" className="my-2">
    <figcaption className="text-xs">Ψ／Δ 實驗（灰）對模擬（彩色）　{angles.map((a,i)=><span key={a} style={{color:colors[i%4]}} className="mr-3">━ {a}°</span>)}</figcaption>
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">{(['psi','delta'] as const).map(kind=>{
      const exp=(p:EllipsometryDataPoint)=>kind==='psi'?p.psiExp:p.deltaExp,calc=(p:EllipsometryDataPoint)=>(kind==='psi'?p.psiCalc:p.deltaCalc)!;
      const values=usable.flatMap(p=>[exp(p),calc(p)]).filter(Number.isFinite),min=Math.min(...values),max=Math.max(min+1e-8,...values);
      const xy=(w:number,v:number)=>`${50+(w-lo)/Math.max(1e-12,hi-lo)*410},${150-(v-min)/(max-min)*125}`;
      return <svg key={kind} viewBox="0 0 480 180" role="img" aria-label={`${kind==='psi'?'Ψ':'Δ'} 實驗對模擬`} className="w-full">
        <path d="M50 15 V150 H465" stroke="#64748b" fill="none"/>
        <text x="4" y="14" fill="currentColor" fontSize="11">{kind==='psi'?'Ψ (°)':'Δ (°)'}</text>
        <text x="50" y="172" fill="currentColor" fontSize="11">{lo.toFixed(0)} nm</text><text x="400" y="172" fill="currentColor" fontSize="11">{hi.toFixed(0)} nm</text>
        <text x="52" y="12" fill="currentColor" fontSize="10">{max.toFixed(2)}</text><text x="4" y="150" fill="currentColor" fontSize="10">{min.toFixed(2)}</text>
        {angles.map((a,i)=>{const q=usable.filter(p=>p.aoi===a).sort((x,y)=>x.wavelength-y.wavelength);return <g key={a}>
          <polyline fill="none" stroke="#94a3b8" strokeWidth="1" points={q.map(p=>xy(p.wavelength,exp(p))).join(' ')}/>
          <polyline fill="none" stroke={colors[i%4]} strokeWidth="1.3" points={q.map(p=>xy(p.wavelength,calc(p))).join(' ')}/></g>;})}
      </svg>;
    })}</div>
  </figure>;
}

const Row=({label,children}:{label:string;children:React.ReactNode})=><p><span className="tone-muted">{label}：</span>{children}</p>;
const Details=({children,label='詳細'}:{children:React.ReactNode;label?:string})=><details className="my-2 rounded border border-token p-2" data-testid="stage-details"><summary className="cursor-pointer">{label}</summary><div className="mt-2 space-y-1">{children}</div></details>;

export function thicknessOf(result:FittingResult,fallback:number):number {
  const p=result.parameters.find(q=>q.paramId==='thickness'||q.paramName.toLowerCase().includes('thickness'));
  return p?p.finalValue:fallback;
}

/** Fixed page header: manual MSE (primary), thickness, band MSE, optional engineering target. */
export function ResultHeader({result,thickness}:{result:FittingResult;thickness:number}) {
  const mse=result.manualMse?.mse,target=result.engineeringTargetComparison;
  return <div className="result-header-metrics grid grid-cols-2 lg:grid-cols-4 gap-3" data-testid="result-header">
    <div className="p-3 surface-card rounded-lg border border-token">
      <span className="text-[10px] tone-muted block">手冊 MSE（可與 CompleteEASE 比較）</span>
      <span className="text-lg font-bold font-mono tone-primary" data-testid="header-manual-mse">{mse==null?'—':mse.toFixed(4)}</span>
      <span className="text-[10px] tone-muted block">n={result.manualMse?.n??'—'} · m={result.manualMse?.m??'—'}</span>
    </div>
    <div className="p-3 surface-card rounded-lg border border-token">
      <span className="text-[10px] tone-muted block">膜厚</span>
      <span className="text-lg font-bold font-mono tone-primary" data-testid="header-thickness">{thickness.toFixed(2)} <small>nm</small></span>
    </div>
    <div className="p-3 surface-card rounded-lg border border-token lg:col-span-2">
      <span className="text-[10px] tone-muted block">分波段 MSE（未扣自由度）</span>
      <span className="text-xs font-mono" data-testid="header-band-mse">{result.bandMse?result.bandMse.map(b=>`${b.range} nm：${f(b.mse,5)}`).join('　'):'—'}</span>
    </div>
    {target&&<div className="p-3 surface-card rounded-lg border border-token lg:col-span-4" data-testid="engineering-target">
      <span className="text-[10px] tone-muted block">使用者工程目標（僅供對照）</span>
      <span className="text-xs font-mono">目前值 {f(target.actual,5)} ／ 目標 {target.target}（手冊 MSE）</span>
    </div>}
  </div>;
}

function CauchyPage({result}:{result:FittingResult}) {
  const off=result.bsplinePasses?.off,conversion=result.bsplineConversion as {maxAbsDn?:number;maxAbsDk?:number;commonParameterCount?:number;cauchy?:{mse:number|null;n:number;m:number};spline?:{mse:number|null};firstWindowNativeMse?:{mse:number|null};range?:[number,number]}|undefined;
  const range=result.execution?.startingRange,start=off?.initial;
  if(!off&&!range&&!conversion)return <p role="status">{NOT_PRODUCED}</p>;
  const source={automatic:'自動',configured:'使用者指定',fallback:'自動（退回）'}[range?.source??'automatic'];
  const curve=start?.curve??[];
  const ns=curve.map(p=>p.n).filter(Number.isFinite);
  return <div className="space-y-1" data-testid="stage-cauchy">
    <Row label="起點膜厚">{f(start?.thicknessNm)} nm</Row>
    <Row label="透明波段範圍（初始擬合波段）">{range?.effective?`${f(range.effective[0],5)}–${f(range.effective[1],5)} nm（${source}）`:'—'}</Row>
    <Row label="起點 n（Cauchy，範圍）">{ns.length?`${Math.min(...ns).toPrecision(5)} – ${Math.max(...ns).toPrecision(5)}`:'—'}</Row>
    <Row label="Cauchy 手冊 MSE">{f(conversion?.cauchy?.mse)}</Row>
    <Row label="Cauchy 係數 A／B／C">—</Row>
    {range?.warning&&<p role="alert" className="tone-warn">{range.warning}</p>}
    <NkCurves title="Cauchy 起點 n/k（以 B-spline 起點表示）" curves={[{name:'Cauchy 起點',color:'#38bdf8',points:curve}]}/>
    <Details>
      <Row label="轉成 B-spline 起點的最大偏差">Δn {f(conversion?.maxAbsDn)}；Δk {f(conversion?.maxAbsDk)}</Row>
      <Row label="第一窗起點手冊 MSE">{f(conversion?.firstWindowNativeMse?.mse)}</Row>
      <Row label="轉換後 B-spline 手冊 MSE">{f(conversion?.spline?.mse)}（共同參數數 {conversion?.commonParameterCount??'—'}）</Row>
    </Details>
  </div>;
}

function BsplinePage({result}:{result:FittingResult}) {
  const passes=result.bsplinePasses,mb=result.manualBspline,diag=result.bsplineDiagnostic,selected=result.bsplineSelection?.selected;
  if(!passes&&!mb&&!diag&&!result.freeFormOpticalConstants)return <p role="status">{NOT_PRODUCED}</p>;
  const curves:Curve[]=passes?[
    {name:'KK OFF'+(selected==='off'?'（採用）':''),color:'#94a3b8',points:passes.off.curve},
    {name:'KK ON'+(selected==='on'?'（採用）':''),color:'#38bdf8',points:passes.on.curve}]
    :[{name:'B-spline',color:'#38bdf8',points:result.freeFormOpticalConstants??[]}];
  return <div className="space-y-2" data-testid="stage-bspline">
    <KkPassSummary result={result}/>
    <Row label="解析度">{mb?`${mb.resolutionEv} eV`:'—'}</Row>
    <p className="text-[11px] tone-muted" data-testid="bspline-resolution-hint">{BSPLINE_RESOLUTION_HINT}</p>
    <NkCurves title="B-Spline n/k" curves={curves}/>
    {mb&&<details open><summary>逐窗擴展紀錄</summary><ManualWindowsTable windows={mb.windows}/></details>}
    <Details>
      {diag&&<>
        <Row label={diag.skipped?'Cauchy 診斷 Raw MSE':'Raw MSE'}>{diag.rawMse.toFixed(4)} deg²</Row>
        <Row label="Reg. Penalty">{(diag.regularizationPenalty??0).toFixed(4)}</Row>
        <Row label="Raw + Reg. 診斷">{(diag.totalObjective??diag.rawMse).toFixed(4)}</Row>
        <Row label="Ψ／Δ RMSE">{diag.psiRmse.toFixed(3)}° ／ {diag.deltaRmse.toFixed(3)}°</Row>
        {diag.knotRefinementHistory?.length?<div className="knot-history flex flex-wrap gap-1.5 text-[10px] font-mono">{diag.knotRefinementHistory.map((st,i)=><span key={i} className={`knot-row px-2 py-0.5 rounded surface-card border border-token ${st.selected?'result-knot-selected':''}`}>
          {st.knots} knots: {st.skipped?'跳過：'+st.skipReason:'BIC='+st.bic?.toFixed(3)+' · ΔBIC='+(st.deltaBic?.toFixed(3)??'—')+' · M_eff='+st.effectiveParameters+' · '+st.status+(st.selected?' · 最終採用':'')} · Raw MSE={st.rawMse?.toFixed(4)??'—'}, Reg={st.regularizationPenalty?.toFixed(4)??'—'}, d={st.thicknessNm?.toFixed(2)??'—'}nm</span>)}</div>:null}
      </>}
      {!diag&&<p>—</p>}
    </Details>
  </div>;
}

function GenOscPage({result}:{result:FittingResult}) {
  const gen=result.genOsc;
  if(!isGenOscParameterization(gen))return <p role="status">{NOT_PRODUCED}</p>;
  const best=gen.fallbackToPeaks?undefined:gen.candidates.filter(c=>c.converged&&c.order===gen.selectedOrder).sort((a,b)=>a.bic-b.bic)[0];
  const parameters=Object.values(gen.parameters??{});
  return <div className="space-y-2" data-testid="stage-genosc">
    <Row label="模型">{gen.modelId}；{gen.status==='converged'?'已收斂':gen.status==='cancelled'?'已取消':'已退回峰偵測'}；振子／結構 {gen.selectedOrder}</Row>
    <Row label="對 B-Spline 匹配誤差">{best?`n RMS ${f(best.nRms)}；k RMS ${f(best.kRms)}`:'—'}</Row>
    <div className="overflow-x-auto"><table className="w-full text-left font-mono text-[11px]" aria-label="振子表">
      <thead><tr><th className="p-1">參數</th><th className="p-1">值</th><th className="p-1">邊界</th></tr></thead>
      <tbody>{parameters.length?parameters.map(p=><tr key={p.id}><td className="p-1">{p.name??p.id}</td><td className="p-1">{f(p.current)} {p.unit}</td><td className="p-1">[{p.min}, {p.max}]</td></tr>):<tr><td className="p-1" colSpan={3}>—</td></tr>}</tbody>
    </table></div>
    <GenOscReferencePanel result={result}/>
    <Details>
      <Row label="BIC">{best?best.bic.toFixed(2):'—'}</Row>
      <Row label="耗時">{(gen.elapsedMs/1000).toFixed(2)} 秒</Row>
      <table className="text-left font-mono text-[11px]"><thead><tr><th className="pr-3">階數</th><th className="pr-3">BIC</th><th className="pr-3">n RMS</th><th className="pr-3">k RMS</th><th>收斂</th></tr></thead>
        <tbody>{gen.candidates.map((c,i)=><tr key={i}><td className="pr-3">{c.order}</td><td className="pr-3">{c.bic.toFixed(2)}</td><td className="pr-3">{f(c.nRms,4)}</td><td className="pr-3">{f(c.kRms,4)}</td><td>{c.converged?'是':'否'}</td></tr>)}</tbody></table>
    </Details>
  </div>;
}

function FinalPage({result,freeForm,automatic,thickness}:{result:FittingResult;freeForm?:FreeFormOnDemandControls;automatic:boolean;thickness:number}) {
  const rawMse=result.rawMse??result.finalMse,rawRmse=result.rawRmse??result.finalRmse;
  const points=result.residualSpectrum??[];
  return <div className="space-y-2" data-testid="stage-final">
    <PsiDeltaCurves points={points}/>
    <NkCurves title="最終 n/k（物理模型）" curves={[{name:'物理模型',color:'#fb923c',points:result.finalOpticalConstants??[]}]}/>
    <ResidualCharts result={result}/>
    <StabilityDetails result={result} open/>
    <div className="pt-2 space-y-2">
      <span className="font-semibold block">最終擬合參數清單（{result.parameters.length} 項參數）</span>
      <div className="max-h-48 overflow-y-auto border border-token rounded-lg">
        <FitStatisticsPanel result={result}/>
        <table className="w-full text-left font-mono text-[11px]">
          <thead className="surface-card tone-muted sticky top-0"><tr><th className="p-2">參數名稱</th><th className="p-2">初始值</th><th className="p-2">擬合最佳值</th><th className="p-2">物理邊界</th><th className="p-2 text-right">變化量 Δ</th></tr></thead>
          <tbody className="divide-y divide-token surface-card">{result.parameters.map((p,idx)=>{const diff=p.finalValue-p.initialValue;return <tr key={idx} className="result-hover">
            <td className="p-2 font-sans font-medium">{p.paramName}</td><td className="p-2 tone-muted">{p.initialValue.toFixed(4)} {p.unit}</td>
            <td className="p-2 tone-primary font-bold"><ParameterEstimate result={result} parameter={p}/></td><td className="p-2 tone-muted">[{p.min}, {p.max}]</td>
            <td className="p-2 text-right">{diff>=0?'+':''}{diff.toFixed(4)}</td></tr>;})}</tbody>
        </table>
      </div>
    </div>
    <FitAssessmentSummary result={result} automatic={automatic} compact/>
    <FreeFormOnDemand result={result} controls={freeForm}/>
    <ExistingOpticalComparison result={result}/>
    <Details>
      <Row label="Raw MSE">{rawMse.toFixed(4)} deg²　·　χ²ᵣ {f(result.reducedChiSquare,4)}</Row>
      <Row label="Ψ／Δ RMSE">{result.psiRmse!==undefined?result.psiRmse.toFixed(3):rawRmse.toFixed(3)}° ／ {result.deltaRmse!==undefined?result.deltaRmse.toFixed(3):rawRmse.toFixed(3)}°（總 RMSE {rawRmse.toFixed(4)}°）</Row>
      <Row label="膜厚（最終）">{thickness.toFixed(2)} nm</Row>
      <Row label="多起點">{result.multiStartSummary?`${result.multiStartSummary.totalStarts} Starts (#${result.multiStartSummary.bestStartIndex})`:`${result.iterations} 次`}；{result.freshCalculationVerified?'Fresh TMM 驗算一致':'數值收斂'}</Row>
    </Details>
  </div>;
}

export const RESULT_TABS=[{id:'cauchy',label:'Cauchy'},{id:'bspline',label:'B-Spline'},{id:'genosc',label:'Gen-Osc'},{id:'final',label:'Final Fit'}] as const;
export type ResultTabId=typeof RESULT_TABS[number]['id'];

export function ResultStageTabs({result,freeForm,automatic=true,thickness,initialTab='final'}:{result:FittingResult;freeForm?:FreeFormOnDemandControls;automatic?:boolean;thickness:number;initialTab?:ResultTabId}) {
  const [tab,setTab]=useState<ResultTabId>(initialTab);
  return <section aria-label="結果階段頁籤" className="space-y-2">
    <div role="tablist" aria-label="結果階段" className="flex gap-1 border-b border-token">
      {RESULT_TABS.map(t=><button key={t.id} type="button" role="tab" id={`result-tab-${t.id}`} aria-selected={tab===t.id} aria-controls={`result-panel-${t.id}`} tabIndex={tab===t.id?0:-1}
        data-testid={`result-tab-${t.id}`} onClick={()=>setTab(t.id)}
        onKeyDown={e=>{const i=RESULT_TABS.findIndex(x=>x.id===tab);if(e.key==='ArrowRight'||e.key==='ArrowLeft'){const next=RESULT_TABS[(i+(e.key==='ArrowRight'?1:RESULT_TABS.length-1))%RESULT_TABS.length].id;setTab(next);document.getElementById(`result-tab-${next}`)?.focus();}}}
        className={`px-3 py-1.5 text-xs font-semibold rounded-t border border-b-0 border-token ${tab===t.id?'surface-card tone-primary':'tone-muted'}`}>{t.label}</button>)}
    </div>
    <div role="tabpanel" id={`result-panel-${tab}`} aria-labelledby={`result-tab-${tab}`} className="pt-2">
      {tab==='cauchy'&&<CauchyPage result={result}/>}
      {tab==='bspline'&&<BsplinePage result={result}/>}
      {tab==='genosc'&&<GenOscPage result={result}/>}
      {tab==='final'&&<FinalPage result={result} freeForm={freeForm} automatic={automatic} thickness={thickness}/>}
    </div>
  </section>;
}
