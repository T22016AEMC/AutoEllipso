import type {Substrate,Layer} from '../types/ellipsometry';
import {optimizeBoundedLM,OptimizationVariable,OptimizerOptions} from './optimizer';
export const OXIDE_THICKNESS_ID='substrate.oxideThickness';
export function oxideThicknessVariable(substrate:Substrate):OptimizationVariable|undefined {
 const oxide=substrate.oxide;if(!oxide?.enabled||!oxide.fit)return undefined;
 const min=oxide.minNm??1,max=oxide.maxNm??3;
 if(![min,max,oxide.thicknessNm].every(Number.isFinite)||min<0||max>5||max<=min)throw new Error('Invalid oxide fit bounds: require 0 ≤ min < max ≤ 5 nm');
 return {id:OXIDE_THICKNESS_ID,name:'基板氧化層厚度',value:oxide.thicknessNm,min,max};
}
export function hasFreeFormOptics(layers:Layer[]):boolean {
 return layers.some(l=>l.modelId==='bspline'||l.modelId==='kk_bspline'||l.modelId==='expert_mixed'&&
  (!!l.parameters._baseEnabled?.current||Object.entries(l.parameters).some(([key,v])=>/^p\d+_type$/.test(key)&&v.current===4&&l.parameters[key.replace('_type','_enabled')]?.current)));
}
/** Append only at physical LM stages; callers keep their original parameter-vector positions. */
export async function optimizeWithSubstrateOxide(substrate:Substrate,variables:OptimizationVariable[],residual:(p:number[])=>number[],options:OptimizerOptions) {
 const oxide=oxideThicknessVariable(substrate);
 if(!oxide||!variables.some(v=>v.id==='thickness')||variables.some(v=>/^[NK]\d+$/.test(v.id)))return optimizeBoundedLM(variables,residual,options);
 const out=await optimizeBoundedLM([...variables,oxide],vector=>{
  substrate.oxide!.thicknessNm=vector[variables.length];return residual(vector.slice(0,variables.length));
 },options);
 substrate.oxide!.thicknessNm=out.finalParams[variables.length];
 return {...out,finalParams:out.finalParams.slice(0,variables.length)};
}
