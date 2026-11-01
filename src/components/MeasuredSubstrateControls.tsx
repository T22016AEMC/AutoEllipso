import {useState} from 'react';
import type {Ambient,Substrate,EllipsometryDataPoint} from '../types/ellipsometry';
import {parseSubstrateTable} from '../solver/measuredSubstrate';
import {materialRangeWarnings} from '../solver/materialRanges';
export function MeasuredSubstrateControls({substrate,ambient,points,onChange}:{substrate:Substrate;ambient:Ambient;points:EllipsometryDataPoint[];onChange:(s:Substrate)=>void}) {
 const [kind,setKind]=useState<'nk'|'pseudo'>(substrate.measured?.kind??'nk'),[error,setError]=useState('');
 const missing=substrate.measured?.kind==='pseudo'?[...new Set(points.map(p=>p.aoi))].filter(a=>!substrate.measured!.tables.some(t=>t.aoi===a)):[];
 return <fieldset className="border border-slate-700 rounded p-2 space-y-2" data-testid="measured-substrate-settings">
  <legend>使用者實測裸晶圓</legend>
  <label>匯入類型 <select aria-label="實測基板匯入類型" className="bg-slate-800" value={kind} onChange={e=>setKind(e.target.value as typeof kind)}>
   <option value="nk">晶圓 n/k 表</option><option value="pseudo">裸晶圓 Ψ/Δ（逐角度反算）</option>
  </select></label>
  <p>{kind==='nk'?'CSV/TSV：wavelength_nm,n,k':'CSV/TSV：wavelength_nm,aoi_deg,psi_deg,delta_deg（standard Δ）'}。XLSX 請先將工作表匯出為上述欄位的 CSV。</p>
  <input aria-label="匯入實測基板 CSV" type="file" accept=".csv,.tsv,.txt" onChange={async e=>{
   const file=e.target.files?.[0];if(!file)return;
   try {const measured=parseSubstrateTable(await file.text(),kind,ambient,file.name);onChange({...substrate,measured,oxide:substrate.oxide?{...substrate.oxide,enabled:false,fit:false,userSet:true}:undefined});setError('');}catch(e){setError(String(e));}
   e.target.value='';
  }}/>
  {substrate.measured&&<><p>使用中：{substrate.measured.source}；{substrate.measured.kind==='pseudo'?'逐角度有效半空間（非 bulk Si）':'固定 n/k 表'}；不另加氧化層。</p>
   <button onClick={()=>onChange({...substrate,measured:undefined})}>停用實測基板，回到原光學模型</button></>}
  <p>薄膜角度偏移：關閉（0°）。逐角度反算需與薄膜 AOI 一一對應；不跨角度插值。</p>
  {missing.length>0&&<p role="alert">缺少薄膜 AOI：{missing.join(' / ')}°，無法擬合。</p>}
  {materialRangeWarnings(substrate,points).map(w=><p role="alert" key={w}>{w}</p>)}
  {error&&<p role="alert">{error}</p>}
 </fieldset>;
}
