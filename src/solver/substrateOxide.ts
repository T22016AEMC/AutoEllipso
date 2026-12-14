import type {Substrate,SubstrateOxideInfo} from '../types/ellipsometry';
import type {LayerOpticalState} from './transferMatrix';
import {Complex} from '../optics/complex';
import {DEFAULT_OXIDE_MATERIAL,getOxideMaterial} from '../optics/oxideMaterials';
import type {FitStatistics} from '../fitting/statistics';
import {FIT_NUMERICS} from '../fitting/numerics';

/** Opt-in engine entry point; does not change a project's UI defaults. Suggested thickness: 0–5 nm. */
export function withSubstrateOxide(substrate:Substrate,thicknessNm=2,enabled=true,material=DEFAULT_OXIDE_MATERIAL):Substrate {
  const configured={...substrate,oxide:{enabled,thicknessNm,material}};
  describeSubstrateOxide(configured);
  return configured;
}
/** The checks shared by describeSubstrateOxide and the per-point expansion (same errors, same order). */
function validatedOxide(substrate:Substrate,oxide:NonNullable<Substrate['oxide']>) {
  if(!Number.isFinite(oxide.thicknessNm)||oxide.thicknessNm<0)throw new Error(`Invalid substrate oxide thickness: ${oxide.thicknessNm} nm`);
  const data=getOxideMaterial(oxide.material);
  if(oxide.enabled&&oxide.thicknessNm>0&&substrate.modelId!=='tabulated_si')throw new Error('Substrate oxide requires tabulated_si substrate');
  return data;
}
export function describeSubstrateOxide(substrate:Substrate,statistics?:FitStatistics):SubstrateOxideInfo {
  const oxide=substrate.oxide;
  if(!oxide)return {enabled:false,thicknessNm:0,material:'',name:'',reference:'',source:'',license:''};
  const data=validatedOxide(substrate,oxide);
  const min=oxide.minNm??1,max=oxide.maxNm??3,parameter=statistics?.parameters.find(p=>p.id==='substrate.oxideThickness');
  const boundaryHit=parameter?.boundaryHit??(!!oxide.fit&&(oxide.thicknessNm<=min+FIT_NUMERICS.boundaryEpsilon*(max-min)||oxide.thicknessNm>=max-FIT_NUMERICS.boundaryEpsilon*(max-min)));
  const oxideIndex=statistics?.correlation.ids.indexOf('substrate.oxideThickness')??-1;
  const correlation=oxideIndex<0?undefined:statistics!.correlation.ids.map((id,i)=>({ids:['substrate.oxideThickness',id],correlation:statistics!.correlation.matrix[oxideIndex][i]}))
    .filter(p=>p.ids[1]!=='substrate.oxideThickness'&&p.correlation!==null&&Math.abs(p.correlation)>.99)
    .sort((a,b)=>Math.abs(b.correlation!)-Math.abs(a.correlation!))[0];
  const warning=[boundaryHit?'氧化層厚度碰到擬合上下限，標準誤不宜直接判讀':'',correlation?`氧化層厚度與 ${correlation.ids[1]} 高度相關（r=${correlation.correlation!.toPrecision(6)}）`:''].filter(Boolean).join('；');
  return {...(oxide.enabled&&oxide.fit?{fit:true,minNm:min,maxNm:max,stdError:parameter?.stdError??null,ci95:parameter?.ci95??null,boundaryHit,
    warning:warning||undefined}:{}),enabled:oxide.enabled&&oxide.thicknessNm>0,thicknessNm:oxide.thicknessNm,material:oxide.material,
    name:data.name,reference:data.reference,source:data.source,license:data.license,rangeNm:[data.range.minWavelengthNm,data.range.maxWavelengthNm]};
}
/** The only oxide expansion: append a fixed optical state adjacent to Si, leaving user layers alone. */
export function expandSubstrateOxide(states:LayerOpticalState[],substrate:Substrate,wavelengthNm:number):LayerOpticalState[] {
  const oxide=substrate.oxide;
  if(!oxide?.enabled||oxide.thicknessNm===0)return states;
  const material=validatedOxide(substrate,oxide);
  // The oxide's optical constants are fixed per (material, wavelength); the thickness is read from the
  // substrate on every call because it may be a fitted parameter.
  let byWavelength=oxideIndexCache.get(oxide.material);
  if(!byWavelength){byWavelength=new Map();oxideIndexCache.set(oxide.material,byWavelength);}
  let index=byWavelength.get(wavelengthNm);
  if(!index){
    const optical=material.calculate(wavelengthNm);index=new Complex(optical.n,optical.k);
    if(byWavelength.size>=100000)byWavelength.clear();byWavelength.set(wavelengthNm,index);
  }
  return [...states,{thicknessNm:oxide.thicknessNm,N:index}];
}
const oxideIndexCache=new Map<string,Map<number,Complex>>();
