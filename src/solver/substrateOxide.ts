import type {Substrate,SubstrateOxideInfo} from '../types/ellipsometry';
import type {LayerOpticalState} from './transferMatrix';
import {Complex} from '../optics/complex';
import {DEFAULT_OXIDE_MATERIAL,getOxideMaterial} from '../optics/oxideMaterials';

/** Opt-in engine entry point; does not change a project's UI defaults. Suggested thickness: 0–5 nm. */
export function withSubstrateOxide(substrate:Substrate,thicknessNm=2,enabled=true,material=DEFAULT_OXIDE_MATERIAL):Substrate {
  const configured={...substrate,oxide:{enabled,thicknessNm,material}};
  describeSubstrateOxide(configured);
  return configured;
}
export function describeSubstrateOxide(substrate:Substrate):SubstrateOxideInfo {
  const oxide=substrate.oxide;
  if(!oxide)return {enabled:false,thicknessNm:0,material:'',name:'',reference:'',source:'',license:''};
  if(!Number.isFinite(oxide.thicknessNm)||oxide.thicknessNm<0)throw new Error(`Invalid substrate oxide thickness: ${oxide.thicknessNm} nm`);
  const data=getOxideMaterial(oxide.material);
  if(oxide.enabled&&oxide.thicknessNm>0&&substrate.modelId!=='tabulated_si')throw new Error('Substrate oxide requires tabulated_si substrate');
  return {enabled:oxide.enabled&&oxide.thicknessNm>0,thicknessNm:oxide.thicknessNm,material:oxide.material,
    name:data.name,reference:data.reference,source:data.source,license:data.license,rangeNm:[data.range.minWavelengthNm,data.range.maxWavelengthNm]};
}
/** The only oxide expansion: append a fixed optical state adjacent to Si, leaving user layers alone. */
export function expandSubstrateOxide(states:LayerOpticalState[],substrate:Substrate,wavelengthNm:number):LayerOpticalState[] {
  if(!substrate.oxide?.enabled||substrate.oxide.thicknessNm===0)return states;
  const info=describeSubstrateOxide(substrate),optical=getOxideMaterial(info.material).calculate(wavelengthNm);
  return [...states,{thicknessNm:info.thicknessNm,N:new Complex(optical.n,optical.k)}];
}
