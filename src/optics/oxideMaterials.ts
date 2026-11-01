import {createEpsilonPchip} from './epsilonPchip';
import {SIO2_FRANTA_DATA} from './sio2FrantaData';

export const DEFAULT_OXIDE_MATERIAL='sio2_franta_fused';
export const NATIVE_OXIDE_MATERIAL='native_jellison';
const range={minWavelengthNm:24.797,maxWavelengthNm:125141};
/** Separate from mat_sio2: materials here are fixed substrate oxide optical data. */
export const OXIDE_MATERIALS = {
  [NATIVE_OXIDE_MATERIAL]: {
    name:'Native–Jellison（NTVE_JAW 的公開代理，非逐值相同）',
    reference:'Herzinger et al., J. Appl. Phys. 83, 3323 (1998), §IV.C; doi:10.1063/1.367101',
    source:'n²=1+2λ²/(λ²−0.09227²), k=0, λ in μm; original data 1.48–5.3 eV; paper extension 0.75–6.5 eV',
    license:'Published analytic formula; no proprietary JAW table',
    range:{minWavelengthNm:1239.8419843320026/6.5,maxWavelengthNm:1239.8419843320026/.75},
    calculate:(w:number)=>{
      if(!Number.isFinite(w)||w<=92.27)throw new RangeError('Native–Jellison 波長須大於 92.27 nm；公式奇點/無效波長');
      const l=w/1000,eps1=1+2*l*l/(l*l-.09227**2);return {n:Math.sqrt(eps1),k:0,eps1,eps2:0};
    },
  },
  [DEFAULT_OXIDE_MATERIAL]: {
    name:'SiO2（熔融石英）光學常數，Franta et al.',
    reference:'Franta et al., Proc. SPIE 9890, 989014 (2016), doi:10.1117/12.2227580',
    source:'refractiveindex.info database/data/main/SiO2/nk/Franta.yml',
    license:'CC0 1.0 Universal',range,
    calculate:createEpsilonPchip(SIO2_FRANTA_DATA,'SiO2 Franta (fused silica)',range),
  },
};
export function getOxideMaterial(id:string) {
  if(!Object.hasOwn(OXIDE_MATERIALS,id))throw new Error(`Unknown substrate oxide material: ${id}`);
  return OXIDE_MATERIALS[id as keyof typeof OXIDE_MATERIALS];
}
