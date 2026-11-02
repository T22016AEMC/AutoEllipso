import type {Substrate} from '../types/ellipsometry';
import {DEFAULT_OXIDE_MATERIAL,getOxideMaterial,OXIDE_MATERIALS} from '../optics/oxideMaterials';

export function SubstrateOxideControls({substrate,onChange,prefix='',testId='substrate-oxide-settings'}:
 {substrate:Substrate;onChange:(value:Substrate)=>void;prefix?:string;testId?:string}) {
 const oxide=substrate.oxide??{enabled:false,thicknessNm:2,material:DEFAULT_OXIDE_MATERIAL};
 const silicon=substrate.modelId==='tabulated_si'&&!substrate.measured,source=getOxideMaterial(oxide.material);
 const update=(change:Partial<NonNullable<Substrate['oxide']>>)=>onChange({...substrate,oxide:{...oxide,...change,userSet:true}});
 return <div className="rounded border border-slate-700 p-3 space-y-2" data-testid={testId} onClick={e=>e.stopPropagation()}>
  <label className="flex items-center gap-2 font-medium text-slate-200">
   <input type="checkbox" aria-label={prefix+'基板氧化層'} aria-expanded={silicon&&oxide.enabled} aria-controls={testId+'-details'} checked={silicon&&oxide.enabled} disabled={!silicon} onChange={e=>update({enabled:e.target.checked})}/>基板氧化層
  </label>
  <div id={testId+'-details'} className="oxide-details space-y-2" hidden={!(silicon&&oxide.enabled)}>
  <label className="block text-slate-400">固定厚度（nm）
   <input type="number" aria-label={prefix+'氧化層固定厚度（nm）'} min="0" step="0.1" value={oxide.thicknessNm} disabled={!silicon}
    onChange={e=>{const value=Number(e.target.value);if(Number.isFinite(value))update({thicknessNm:Math.max(0,value)});}}
    className="mt-1 w-full bg-slate-800 border border-slate-700 rounded px-2.5 py-1.5 text-slate-100 font-mono text-xs focus:outline-none focus:border-cyan-500"/>
  </label>
  <label>氧化層材料<select aria-label={prefix+'氧化層材料'} disabled={!silicon} value={oxide.material} onChange={e=>update({material:e.target.value})} className="block w-full bg-slate-800">{Object.entries(OXIDE_MATERIALS).map(([id,m])=><option key={id} value={id}>{m.name}</option>)}</select></label>
  <p className="text-[11px] text-slate-400">{source.name}；公開有效範圍 {source.range.minWavelengthNm.toFixed(2)}–{source.range.maxWavelengthNm.toFixed(2)} nm</p>
  <label className="flex items-center gap-2 text-slate-400">
   <input type="checkbox" aria-label={prefix+'擬合氧化層厚度'} checked={!!oxide.fit} disabled={!silicon||!oxide.enabled}
    onChange={e=>update({fit:e.target.checked,minNm:oxide.minNm??0,maxNm:oxide.maxNm??10})}/>擬合氧化層厚度
  </label>
  <div className="grid grid-cols-2 gap-2">
   {(['minNm','maxNm'] as const).map((key,i)=><label key={key} className="block text-slate-400">{i?'上限':'下限'}（nm）
    <input type="number" aria-label={prefix+(i?'氧化層厚度上限（nm）':'氧化層厚度下限（nm）')} min="0" step="0.1" value={oxide[key]??(i?10:0)} disabled={!silicon||!oxide.enabled||!oxide.fit}
     onChange={e=>{const value=Number(e.target.value);if(Number.isFinite(value))update({[key]:Math.max(0,value)});}}
     className="mt-1 w-full bg-slate-800 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs"/>
   </label>)}
  </div>
  {!silicon&&<p className="text-[11px] text-slate-400">此設定適用於 Si 基板。</p>}
  </div>
 </div>;
}
