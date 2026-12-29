import {useState} from 'react';
import type {Ambient,Substrate,EllipsometryDataPoint} from '../types/ellipsometry';
import {parseSubstrateTable} from '../solver/measuredSubstrate';
import {readNkFile} from '../autofit/nkFile';
import {materialRangeWarnings} from '../solver/materialRanges';
export function MeasuredSubstrateControls({substrate,ambient,points,onChange}:{substrate:Substrate;ambient:Ambient;points:EllipsometryDataPoint[];onChange:(s:Substrate)=>void}) {
 const kind='nk' as const;const [error,setError]=useState('');
 return <fieldset className="border border-slate-700 rounded p-2 space-y-2" data-testid="measured-substrate-settings">
  <legend>使用者實測裸晶圓</legend>
  <p>實測裸晶圓 n/k 表（手冊 p48）：CompleteEASE B-Spline .mat，或 CSV/TSV：wavelength_nm,n,k。XLSX 請先匯出為上述欄位的 CSV。</p>
  <input aria-label="匯入實測基板 CSV" type="file" accept=".mat,.csv,.tsv,.txt" onChange={async e=>{
   const file=e.target.files?.[0];if(!file)return;
   try {const text=await file.text();let measured;if(/\.mat$/i.test(file.name)){const t=readNkFile(text,file.name);measured={kind,source:file.name,ambient:{...ambient},tables:[{points:t.wavelengthNm.map((w,i)=>({wavelength:w,n:t.n[i],k:t.k[i]}))}]};}else measured=parseSubstrateTable(text,kind,ambient,file.name);onChange({...substrate,measured,oxide:substrate.oxide?{...substrate.oxide,enabled:false,fit:false,userSet:true}:undefined});setError('');}catch(e){setError(String(e));}
   e.target.value='';
  }}/>
  {substrate.measured&&<><p>使用中：{substrate.measured.source}；固定 n/k 表；不另加氧化層。</p>
   <button onClick={()=>onChange({...substrate,measured:undefined})}>停用實測基板，回到原光學模型</button></>}
  <p>薄膜入射角偏移（Angle Offset）：關閉（0°）。pseudo 僅適用無覆蓋層，已移除該基板選項（手冊 p18）。</p>
  {materialRangeWarnings(substrate,points).map(w=><p role="alert" key={w}>{w}</p>)}
  {error&&<p role="alert">{error}</p>}
 </fieldset>;
}
