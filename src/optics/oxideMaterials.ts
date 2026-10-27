import {createEpsilonPchip} from './epsilonPchip';
import {SIO2_FRANTA_DATA} from './sio2FrantaData';

export const DEFAULT_OXIDE_MATERIAL='sio2_franta_fused';
const range={minWavelengthNm:24.797,maxWavelengthNm:125141};
/** Separate from mat_sio2: materials here are fixed substrate oxide optical data. */
export const OXIDE_MATERIALS = {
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
