import type {ModelDefinition} from '../types/ellipsometry';
import {GaussianModel} from './gaussian';
import {LorentzModel} from './lorentz';
import {TaucLorentzModel} from './taucLorentz';
import {DrudeModel} from './drude';
import {dielectricToRefractiveIndex,wavelengthNmToEnergyEv} from './base';

export const GEN_OSC_SOURCE='genosc_kk_v1';
export const GEN_OSC_KINDS=['gaussian','lorentz','tauc_lorentz','drude'] as const;
export type GenOscKind=typeof GEN_OSC_KINDS[number];
export interface GenOscillator {kind:GenOscKind;amplitude:number;energyEv:number;widthEv:number;gapEv?:number}
export interface GenOscState {b0:number;poleEnergyEv:number;poleStrength:number;oscillators:GenOscillator[]}
const kernels={gaussian:GaussianModel,lorentz:LorentzModel,tauc_lorentz:TaucLorentzModel,drude:DrudeModel};

/** Zero-damping causal pole; its positive-frequency delta absorption lies outside the measured band.
 * F=s*Ep² (eV²). Never pass gamma=0 to a broadened-oscillator helper. */
export function uvPoleEpsilon(energyEv:number,poleEnergyEv:number,strength:number) {
  if(![energyEv,poleEnergyEv,strength].every(Number.isFinite)||energyEv<0||poleEnergyEv<=energyEv||strength<0)
    throw new Error('Gen-Osc UV pole requires finite 0 <= E < Ep and strength >= 0');
  return strength*poleEnergyEv*poleEnergyEv/(poleEnergyEv*poleEnergyEv-energyEv*energyEv);
}
/** All oscillator physics delegates to the existing analytic KK kernels. */
export function genOscEpsilon(wavelength:number,state:GenOscState) {
  const energy=wavelengthNmToEnergyEv(wavelength);
  if(!Number.isFinite(state.b0)||state.b0<1)throw new Error('Invalid Gen-Osc background');
  let eps1=state.b0+uvPoleEpsilon(energy,state.poleEnergyEv,state.poleStrength),eps2=0;
  for(const o of state.oscillators) {
    if(![o.amplitude,o.energyEv,o.widthEv].every(Number.isFinite)||o.amplitude<0||o.energyEv<=0||o.widthEv<=0)
      throw new Error('Invalid Gen-Osc oscillator');
    const p={eps_inf:0,A:o.amplitude,E0:o.energyEv,sigma:o.widthEv,gamma:o.widthEv,C:o.widthEv,
      Eg:o.gapEv??0,wp:o.amplitude,A2:0,A3:0};
    const e=kernels[o.kind].calculateEpsilon(wavelength,p);eps1+=e.eps1;eps2+=e.eps2;
  }
  if(![eps1,eps2].every(Number.isFinite)||eps2<0)throw new Error('Nonfinite/nonpassive Gen-Osc epsilon');
  return {eps1,eps2};
}
export function genOscConstants(wavelength:number,state:GenOscState) {
  const e=genOscEpsilon(wavelength,state);return {...dielectricToRefractiveIndex(e.eps1,e.eps2),...e};
}
export function encodeGenOsc(state:GenOscState):Record<string,number> {
  const p:Record<string,number>={b0:state.b0,pole_e:state.poleEnergyEv,pole_s:state.poleStrength,_count:state.oscillators.length};
  state.oscillators.forEach((o,i)=>Object.assign(p,{[`o${i}_kind`]:GEN_OSC_KINDS.indexOf(o.kind),[`o${i}_a`]:o.amplitude,[`o${i}_e`]:o.energyEv,[`o${i}_w`]:o.widthEv,[`o${i}_g`]:o.gapEv??0}));return p;
}
export function decodeGenOsc(p:Record<string,number>):GenOscState {
  if(!Number.isInteger(p._count)||p._count<0||p._count>4)throw new Error('Invalid Gen-Osc count');
  return {b0:p.b0,poleEnergyEv:p.pole_e,poleStrength:p.pole_s,oscillators:Array.from({length:p._count},(_,i)=>{
    const kind=GEN_OSC_KINDS[p[`o${i}_kind`]];if(!kind)throw new Error('Invalid Gen-Osc kind');
    return {kind,amplitude:p[`o${i}_a`],energyEv:p[`o${i}_e`],widthEv:p[`o${i}_w`],gapEv:p[`o${i}_g`]};})};
}
/** Internal calculator adapter: not registered in user-selectable model lists. */
export const GenOscModel:ModelDefinition={id:'genosc_reference',name:'Gen-Osc KK reference',type:'oscillator',
  description:'Automatic reference only',reference:'Existing analytic G/L/TL/Drude kernels; causal UV pole',
  equation:'epsilon=b0+sum(chi)+Fuv/(Euv^2-E^2)',parameters:[],version:'1.0.0',fitSupported:false,isVerified:true,
  validRange:{minWavelengthNm:0,maxWavelengthNm:Number.MAX_VALUE},
  calculateEpsilon:(w,p)=>genOscEpsilon(w,decodeGenOsc(p)),calculate:(w,p)=>genOscConstants(w,decodeGenOsc(p)),
  calculateN:(w,p)=>genOscConstants(w,decodeGenOsc(p)).n,calculateK:(w,p)=>genOscConstants(w,decodeGenOsc(p)).k};
