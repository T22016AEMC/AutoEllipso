import {UnderdeterminedWarning} from './FitAssessmentSummary';
import {GenOscReferencePanel} from './GenOscReferencePanel';
import {defaultOpticalExport,freeFormComparisonAvailable} from '../fitting/fitPresentation';
import {unreliableUncertainty} from '../fitting/freeFormOptics';
import type {FittingResult} from '../types/ellipsometry';
import {exportOpticalConstantsCsv} from '../data/export';
import {OpticalComparisonCurves} from './OpticalConstantsPanel';
import type {ManualSplineWindow} from '../fitting/manualBspline';
/** Controls for the on-demand free-form comparison (computed in a Worker; cancellable). */
export interface FreeFormOnDemandControls {onCompute?:()=>void;onCancel?:()=>void;busy?:boolean;message?:string;error?:string}
export function OpticalModelComparisonPanel({result,freeForm}:{result:FittingResult;freeForm?:FreeFormOnDemandControls}) {
  return <><GenOscReferencePanel result={result}/><FreeFormOnDemand result={result} controls={freeForm}/><ExistingOpticalComparison result={result}/></>;
}
export function FreeFormOnDemand({result,controls}:{result:FittingResult;controls?:FreeFormOnDemandControls}) {
  if(!freeFormComparisonAvailable(result))return null;
  return <div className="my-3 rounded border border-slate-700 p-3 text-xs text-slate-200" data-testid="free-form-on-demand">
    <p>free-form 對照不會在 Automatic 中自動計算；物理模型為主結果與預設匯出。需要時可以本次擬合結果在背景 Worker 計算（可取消）。</p>
    {controls?.busy
      ?<><p role="status" className="mt-2">計算中…{controls.message?` ${controls.message}`:''}</p><button className="mt-2 rounded bg-slate-700 px-3 py-2" onClick={controls.onCancel}>取消計算</button></>
      :<button className="mt-2 rounded bg-slate-700 px-3 py-2" disabled={!controls?.onCompute} onClick={controls?.onCompute}>計算 free-form 對照</button>}
    {controls?.error&&<p role="alert" className="mt-2 text-amber-300">⚠ {controls.error}</p>}
  </div>;
}
export function ExistingOpticalComparison({result}:{result:FittingResult}) {
  const comparison=result.opticalModelComparison;
  if(!comparison)return result.freeFormWarning?<p role="alert" className="my-3 text-amber-300">⚠ {result.freeFormWarning}</p>:null;
  return <details className="my-3 rounded border border-slate-700 p-3 text-xs text-slate-200">
    <summary>{result.bsplineComparisonLabel??'僅供對照（非因果自由形式）'}／物理主結果</summary>
    <OpticalComparisonCurves result={result}/>
    {result.bsplineMethod!=='manual'&&result.freeFormRefinement&&<p>自由形式來源：{result.freeFormOrigin??'—'}；階梯 MSE (Woollam)：{result.freeFormRefinement.ladder?.mseWoollam.toPrecision(6)??'—'}；物理起點精修 MSE (Woollam)：{result.freeFormRefinement.physicalSeeded?.mseWoollam.toPrecision(6)??'—'}</p>}
    {result.freeFormRefinement?.warning&&<p role="alert" className="text-amber-300">⚠ {result.freeFormRefinement.warning}</p>}
    {result.freeFormRefinement?.selectedSetting&&<p>自由形式所選節點：{result.freeFormRefinement.selectedSetting.count}；平滑強度 s={result.freeFormRefinement.selectedSetting.scale}</p>}
    {result.freeFormFitAdequacyWarning&&<p role="alert" className="text-amber-300">{result.bsplineComparisonLabel??'自由形式'}：⚠ {result.freeFormFitAdequacyWarning}</p>}
    {result.fitAdequacyWarning&&<p role="alert" className="text-amber-300">物理模型：⚠ {result.fitAdequacyWarning}</p>}
    {comparison.warning&&<p role="alert" className="my-2 text-amber-300">{comparison.warning}</p>}
    <div className="overflow-x-auto"><table className="w-full my-2 text-right">
      <thead><tr><th>來源</th><th>{result.bsplineMethod==='manual'?'MSE（手冊定義，×1000）':'MSE (Woollam)'}</th><th>有效參數</th><th>AIC</th><th>BIC</th></tr></thead>
      <tbody>{([[result.bsplineComparisonLabel??'自由形式',comparison.freeForm],['物理模型',comparison.physical]] as const).map(([label,m])=>
        <tr key={label}><td>{label}</td><td>{result.bsplineMethod==='manual'?(m===comparison.freeForm?result.manualBspline?.windows.at(-1)?.manualMse.mse:result.manualMse?.mse)?.toPrecision(6)??'欠定':m.mseWoollam.toPrecision(6)}</td><td>{m.effectiveParameters}</td><td>{m.aic.toFixed(2)}</td><td>{m.bic.toFixed(2)}</td></tr>)}</tbody>
    </table></div>
    {result.bsplineMethod==='manual'?<p>B-spline（手冊方法，ε／KK）：ε2 ≥ 0；無平滑懲罰；KK {result.manualBspline?.kk?'開':'關'}；解析度 {result.manualBspline?.resolutionEv} eV。MSE 依手冊定義扣除自由變數數量；表中有效參數另排除邊界。逐窗紀錄如下。未提供曲線 σ_k，不以空值代表零誤差。</p>:<p>自由形式為非因果 n/k B-spline；有效參數排除鎖定與邊界。σ_k 使用含平滑正則化列的最終點共變異，條件於邊界係數固定。低於偵測限仍保留 k；無法識別時不提供 σ。兩者不會互相覆蓋。</p>}
    {result.manualBspline&&<details><summary>逐窗擴展紀錄</summary><ManualWindowsTable windows={result.manualBspline.windows}/></details>}
    {result.freeFormOpticalConstants&&<details><summary>{result.bsplineMethod==='manual'?'B-spline（手冊方法，ε／KK）n/k 預覽':'自由形式 k 與 σ_k 預覽（每 50 nm）'}</summary><div className="overflow-auto max-h-64"><table><thead><tr><th>nm</th><th>k</th><th>σ_k</th><th>95% CI</th></tr></thead><tbody>{result.freeFormOpticalConstants.filter((q,i)=>result.bsplineMethod==='manual'?i%Math.max(1,Math.floor(result.freeFormOpticalConstants!.length/30))===0:q.wavelength%50===0).map(q=><tr key={q.wavelength}><td>{q.wavelength}</td><td>{q.k.toPrecision(8)}</td><td>{q.kSigma?.toPrecision(6)??'—'}{unreliableUncertainty(q.fitAdequacy)&&<span title={result.freeFormFitAdequacyWarning}> ⚠ 不可信</span>}</td><td>{q.kCi95?.map(v=>v.toPrecision(6)).join(' — ')??'—'}</td></tr>)}</tbody></table></div></details>}
    <p>{defaultOpticalExport(result).label}</p>
    <UnderdeterminedWarning value={result.freeFormUnderdetermined}/>
    {result.finalOpticalConstants&&<button className="mt-2 rounded bg-slate-700 px-3 py-2" onClick={()=>exportOpticalConstantsCsv(result.finalOpticalConstants!.map(q=>({...q,underdetermined:result.underdetermined})),'AutoEllipso_physical_optical_constants.csv','physical',result.substrateOxide,result,result.genOsc)}>下載物理模型 n/k CSV</button>}
    {result.freeFormOpticalConstants&&<button className="mt-2 rounded bg-slate-700 px-3 py-2" onClick={()=>exportOpticalConstantsCsv(result.freeFormOpticalConstants!.map(q=>({...q,underdetermined:result.freeFormUnderdetermined})),'AutoEllipso_free_form_optical_constants.csv','free_form',result.substrateOxide,result,result.genOsc)}>{result.bsplineMethod==='manual'?'下載 B-spline（手冊方法，ε／KK）n/k CSV':'下載自由形式 n/k + σ_k CSV（明確選擇，僅供對照）'}</button>}
  </details>;
}
/** Window-by-window expansion record of the manual B-spline (same table in the comparison and in the B-Spline tab). */
export function ManualWindowsTable({windows}:{windows:ManualSplineWindow[]}) {
  return <table className="text-right [&_th]:px-2 [&_td]:px-2"><thead><tr><th>nm</th><th>節點</th><th>手冊MSE</th><th>d nm</th><th>max k230–280</th><th>停止</th></tr></thead><tbody>{windows.map((w,i)=><tr key={i}><td>{w.wavelengthRangeNm.map(v=>v.toFixed(2)).join("–")}</td><td>{w.knots}</td><td>{w.manualMse.mse?.toPrecision(6)??"欠定"}</td><td>{w.thicknessNm.toPrecision(6)}</td><td>{w.maxK230280.toPrecision(6)}</td><td>{w.converged?"收斂":"未收斂"} {w.status} / {w.iterations}</td></tr>)}</tbody></table>;
}
