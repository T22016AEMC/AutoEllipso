import type {ParameterValue} from '../types/ellipsometry';
import type {PeakInitialization} from '../models/peakInitialization';
import {modelRegistry} from '../modelRegistry/registry';
import {dielectricToRefractiveIndex,HC_EV_NM} from '../models/base';
import {optimizeBoundedLM} from './optimizer';
import {splineBic} from './splineRefinement';
import {validateTaucLorentzParameters} from '../models/taucLorentz';

export interface GenOscPoint {wavelength:number;n:number;k:number;nSigma?:number|null;kSigma?:number|null}
export interface GenOscCurvePoint extends GenOscPoint {eps1:number;eps2:number}
export interface GenOscCandidate {
  order:number;requestedOrder:number;start:number;parameters:Record<string,ParameterValue>;bic:number;parameterCount:number;
  nRms:number;kRms:number;nkRms:number;converged:boolean;status:string;iterations:number;elapsedMs:number;
  initialParameters:Record<string,number>;initialCentersEv:number[];
}
export interface GenOscResult {
  mode:'parameterization';source:'registry_nk_v1';modelId:string;status:'converged'|'fallback'|'cancelled';
  bsplineThicknessNm:number;wavelengthRangeNm:[number,number];energyRangeEv:[number,number];
  weightingMode:'paired_sigma'|'uniform';bicMode:'unknown_sigma_rss';maximumOrder:number;
  candidates:GenOscCandidate[];selectedOrder:number;parameters:Record<string,ParameterValue>;
  initialization:PeakInitialization;curve:GenOscCurvePoint[];bsplineCurve:GenOscPoint[];
  fallbackToPeaks:boolean;warnings:string[];elapsedMs:number;
  budget:{startsPerOrder:number;maxIterations:number};
}
export const GEN_OSC_BUDGET={startsPerOrder:5,maxIterations:80};
export function isGenOscParameterization(value:unknown):value is GenOscResult {
  const v=value as Partial<GenOscResult>|null;return v?.mode==='parameterization'&&v.source==='registry_nk_v1';
}
/** Current parameter values as the plain record the model templates read. */
const genOscValues=(parameters:Record<string,ParameterValue>)=>Object.fromEntries(Object.entries(parameters).map(([id,p])=>[id,p.current]));
/** One epsilon evaluation, using the selected registry template and the shared square root.
 * `values` may be passed when the same parameter set is evaluated at many wavelengths (identical numbers, built once). */
export function genOscOptics(modelId:string,parameters:Record<string,ParameterValue>,wavelength:number,values:Record<string,number>=genOscValues(parameters)) {
  const model=modelRegistry.get(modelId);if(!model)throw new Error('Unknown Gen-Osc template: '+modelId);
  const e=model.calculateEpsilon(wavelength,values),opt=dielectricToRefractiveIndex(e.eps1,e.eps2);
  if(![e.eps1,e.eps2,opt.n,opt.k].every(Number.isFinite))throw new Error('Nonfinite Gen-Osc optical constants');
  return {n:opt.n,k:opt.k,...e};
}
const record=(p:Record<string,ParameterValue>)=>Object.fromEntries(Object.entries(p).map(([id,v])=>[id,v.current]));
const clamp=(v:number,p:ParameterValue)=>Math.max(p.min,Math.min(p.max,v));
function slotKeys(p:Record<string,ParameterValue>,order:number,modelId:string) {
  const suffix=order===1&&!p.A1?'':String(order);
  const width=modelId==='gaussian'?'sigma':modelId==='lorentz'?'gamma':modelId==='tauc_lorentz'?'C':'w';
  return {amplitude:'A'+suffix,energy:'E0'+suffix,width:width+suffix};
}
/** Fit only the B-spline n/k draft. No TMM, measured Psi/Delta, thickness, or oxide variable. */
export async function parameterizeGenOsc(input:{modelId:string;spectrum:GenOscPoint[];bsplineThicknessNm:number;
  numericalSafety?:boolean;maximum?:number;shouldStop?:()=>boolean;onProgress?:(message:string)=>void}):Promise<GenOscResult> {
  const begin=performance.now(),spectrum=structuredClone(input.spectrum).sort((a,b)=>a.wavelength-b.wavelength);
  const template=modelRegistry.get(input.modelId);if(!template)throw new Error('Unknown Gen-Osc model '+input.modelId);
  let initialization:PeakInitialization={peaksDetected:0,peaks:[],oscillatorsUsed:1,edgePeak:false,method:'fallback'};
  let fallback=modelRegistry.createParameterSet(input.modelId);
  const amplitudes=Object.keys(fallback).filter(k=>/^A[123]?$/.test(k)),capacity=amplitudes.length||1;
  const maximum=Math.max(1,Math.min(capacity,input.maximum??capacity));
  const energies=spectrum.map(p=>HC_EV_NM/p.wavelength),lo=Math.min(...energies),hi=Math.max(...energies);
  const result:GenOscResult={mode:'parameterization',source:'registry_nk_v1',modelId:input.modelId,status:'fallback',
    bsplineThicknessNm:input.bsplineThicknessNm,wavelengthRangeNm:spectrum.length?[spectrum[0].wavelength,spectrum.at(-1)!.wavelength]:[0,0],
    energyRangeEv:spectrum.length?[lo,hi]:[0,0],weightingMode:'uniform',bicMode:'unknown_sigma_rss',maximumOrder:maximum,
    candidates:[],selectedOrder:1,parameters:fallback,initialization,curve:[],bsplineCurve:spectrum,
    fallbackToPeaks:true,warnings:[],elapsedMs:0,budget:{...GEN_OSC_BUDGET}};
  try {
    fallback=modelRegistry.initializePhysicalModelFromBSpline(input.modelId,spectrum,undefined,{maximum,onInitialization:p=>initialization=p});
    result.parameters=structuredClone(fallback);result.initialization=initialization;result.selectedOrder=initialization.oscillatorsUsed;
    if(input.shouldStop?.())throw new Error('Gen-Osc parameterization cancelled');
    if(spectrum.length<2||hi<=lo||spectrum.some(p=>![p.wavelength,p.n,p.k].every(Number.isFinite)||p.wavelength<=0||p.k<0))
      throw new Error('Gen-Osc requires finite n/k at two or more wavelengths spanning a nonzero energy range');
    const paired=spectrum.every(p=>p.nSigma!=null&&p.nSigma>0&&Number.isFinite(p.nSigma)&&p.kSigma!=null&&p.kSigma>0&&Number.isFinite(p.kSigma));
    result.weightingMode=paired?'paired_sigma':'uniform';
    const weights=spectrum.flatMap(p=>paired?[1/p.nSigma!,1/p.kSigma!]:[1,1]);
    for(let order=1;order<=maximum;order++) {
      input.onProgress?.('Gen-Osc 參數化：'+template.name+'，'+order+' 振子／結構');
      const peak=modelRegistry.initializePhysicalModelFromBSpline(input.modelId,spectrum,undefined,{maximum:order});
      for(let start=0;start<GEN_OSC_BUDGET.startsPerOrder;start++) {
        if(input.shouldStop?.())throw new Error('Gen-Osc parameterization cancelled');
        const params=structuredClone(peak);
        if(amplitudes.length)for(let slot=1;slot<=capacity;slot++) {
          const keys=slotKeys(params,slot,input.modelId),active=slot<=order;
          for(const key of Object.values(keys))if(params[key])params[key].fit=active&&!!template.parameters.find(d=>d.id===key)?.fitSupported;
          if(!active&&params[keys.amplitude])params[keys.amplitude].current=0;
          if(active&&start>0) {
            const fraction=((slot-.5)/order+(start-1)/3)%1;
            const target=start===4?hi*(1.3+.25*(slot-1)):lo+fraction*(hi-lo);
            const set=(key:string,value:number)=>{if(params[key])params[key].current=clamp(value,params[key]);};
            set(keys.energy,target);set(keys.width,[.08,.03,.15,.12][start-1]*(hi-lo));
            if(input.modelId==='tauc_lorentz'&&params.Eg)set('Eg',Math.min(params.Eg.current,.7*Math.min(...Array.from({length:order},(_,i)=>params[slotKeys(params,i+1,input.modelId).energy].current))));
            const unit:Record<string,number>={...record(params),eps_inf:0};amplitudes.forEach(k=>unit[k]=0);unit[keys.amplitude]=1;
            const e=template.calculateEpsilon(HC_EV_NM/params[keys.energy].current,unit);
            const targetEps2=Math.max(.01,...spectrum.map(p=>2*p.n*p.k));
            set(keys.amplitude,targetEps2/Math.max(1e-10,e.eps2)/order);
          }
        }
        // Drude / no-slot templates retain their native structure, with deterministic native-bound starts.
        if(!amplitudes.length&&start>0)for(const p of Object.values(params))if(p.fit)p.current=clamp(p.initial+[.05,-.05,.15,-.15][start-1]*(p.max-p.min),p);
        const initialParameters=record(params),variables=Object.values(params).filter(p=>p.fit&&p.max>p.min).map(p=>({id:p.id,name:p.name,value:clamp(p.current,p),min:p.min,max:p.max}));
        const initialCentersEv=amplitudes.length?Array.from({length:order},(_,i)=>params[slotKeys(params,i+1,input.modelId).energy].current):[];
        const residual=(vector:number[])=>{variables.forEach((v,i)=>params[v.id].current=vector[i]);
          const values=genOscValues(params);
          return spectrum.flatMap(p=>{const q=genOscOptics(input.modelId,params,p.wavelength,values);return [q.n-p.n,q.k-p.k];});};
        const t=performance.now();
        try {
          const fit=await optimizeBoundedLM(variables,residual,{numericalSafety:input.numericalSafety,maxIterations:GEN_OSC_BUDGET.maxIterations,residualWeights:weights,shouldStop:input.shouldStop,isAngularResidual:()=>false});
          if(fit.status==='numerical_failure')throw new Error('Gen-Osc numerical candidate skipped: '+JSON.stringify(fit.numericalDiagnostics));
          residual(fit.finalParams);
          let actualOrder=order;
          // An exact zero-amplitude slot contributes no oscillator. Compact only identical line-shape slots;
          // no amplitude threshold or RSS/noise floor is introduced, and native bounds remain unchanged.
          if(['gaussian','lorentz','tauc_lorentz'].includes(input.modelId)) {
            const active=Array.from({length:order},(_,i)=>slotKeys(params,i+1,input.modelId)).filter(k=>params[k.amplitude].current!==0)
              .map(k=>[params[k.amplitude].current,params[k.energy].current,params[k.width].current]);
            actualOrder=active.length;
            for(let i=0;i<capacity;i++){const keys=slotKeys(params,i+1,input.modelId),vals=active[i];
              [keys.amplitude,keys.energy,keys.width].forEach((key,j)=>{params[key].fit=!!vals;if(vals)params[key].current=vals[j];else if(j===0)params[key].current=0;});}
          }
          const finalValues=genOscValues(params);
          const r=spectrum.flatMap(p=>{const q=genOscOptics(input.modelId,params,p.wavelength,finalValues);return [q.n-p.n,q.k-p.k];});
          const nRms=Math.sqrt(r.reduce((s,x,i)=>s+(i%2===0?x*x:0),0)/spectrum.length),kRms=Math.sqrt(r.reduce((s,x,i)=>s+(i%2?x*x:0),0)/spectrum.length);
          const parameterCount=Object.values(params).filter(p=>p.fit&&p.max>p.min).length;
          const rss=r.reduce((s,x)=>s+x*x,0),bic=splineBic(r.length,parameterCount,0,rss,false);
          let domainValid=true;
          try {validateTaucLorentzParameters(input.modelId,record(params));}catch{domainValid=false;}
          Object.values(params).forEach(p=>p.initial=p.current);
          if([nRms,kRms,bic].every(Number.isFinite)&&actualOrder>0)result.candidates.push({order:actualOrder,requestedOrder:order,start,parameters:structuredClone(params),bic,parameterCount,
            nRms,kRms,nkRms:Math.sqrt(rss/r.length),converged:fit.converged&&domainValid,status:domainValid?fit.status:'invalid_domain',iterations:fit.iterations,elapsedMs:performance.now()-t,initialParameters,initialCentersEv});
        } catch(error){if(input.shouldStop?.())throw error;result.warnings.push('order_'+order+'_start_'+start+': '+String(error));}
      }
    }
    const valid=result.candidates.filter(c=>c.converged),best=Math.min(...valid.map(c=>c.bic));
    const selected=valid.filter(c=>c.bic<=best+10).sort((a,b)=>a.order-b.order||a.bic-b.bic)[0];
    if(selected){result.status='converged';result.parameters=structuredClone(selected.parameters);result.selectedOrder=selected.order;
      result.fallbackToPeaks=false;result.initialization={...initialization,oscillatorsUsed:selected.order,method:'genosc-nk-parameterization'};}
    else result.warnings.push('Gen-Osc 未取得收斂候選，已退回原峰偵測起點。');
  } catch(error){result.status=input.shouldStop?.()?'cancelled':'fallback';result.warnings.push(String(error));}
  if(result.fallbackToPeaks&&result.status!=='cancelled')result.warnings.push('使用原峰偵測參數；未把未收斂候選標為已收斂。');
  try {const values=genOscValues(result.parameters);result.curve=spectrum.map(p=>({wavelength:p.wavelength,...genOscOptics(input.modelId,result.parameters,p.wavelength,values)}));}
  catch(error){result.warnings.push(String(error));result.curve=[];}
  result.elapsedMs=performance.now()-begin;return result;
}
