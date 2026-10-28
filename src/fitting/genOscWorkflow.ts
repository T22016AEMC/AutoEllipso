import type {Ambient,Layer,Substrate,EllipsometryDataPoint,FittingConfig} from '../types/ellipsometry';
import {GEN_OSC_SOURCE,encodeGenOsc,decodeGenOsc,genOscConstants,genOscEpsilon} from '../models/genOsc';
import type {GenOscState,GenOscKind} from '../models/genOsc';
import {HC_EV_NM} from '../models/base';
import {detectEpsilonPeaks} from '../models/peakInitialization';
import {evaluateLayerOpticalConstants,evaluateSubstrateOpticalConstants} from '../solver/calculator';
import {solveEllipsometryTMM} from '../solver/transferMatrix';
import {expandSubstrateOxide} from '../solver/substrateOxide';
import {Complex} from '../optics/complex';
import {optimizeBoundedLM} from './optimizer';
import type {OptimizationVariable} from './optimizer';
import {computeFitStatistics} from './statistics';
import type {FitStatistics} from './statistics';
import {residualWeights,circularDifferenceDeg} from './residual';
import {splineBic} from './splineRefinement';
import {oxideThicknessVariable,OXIDE_THICKNESS_ID} from './oxideFit';

export interface GenOscCurvePoint {wavelength:number;n:number;k:number;eps1:number;eps2:number}
export interface GenOscRun {order:number;start:number;phase:'coarse'|'full'|'polish'|'prune';parameters:number;iterations:number;elapsedMs:number;
  converged:boolean;status:string;rawMse:number;weightedMse:number;boundaryIds:string[];initialCentersEv:number[];kinds:GenOscKind[]}
export interface GenOscCandidate {order:number;state:GenOscState;thicknessNm:number;oxideThicknessNm?:number;variables:OptimizationVariable[];
  parameters:number;rawMse:number;weightedMse:number;chiSquare:number;bic:number;converged:boolean;status:string}
export interface GenOscResult {
  mode:'reference';source:typeof GEN_OSC_SOURCE;status:'converged'|'provisional'|'failed'|'cancelled';elapsedMs:number;
  provenance:{units:string;kernelFiles:string[];references:string[];uvPole:string};
  energyRangeEv:[number,number];wavelengthRangeNm:[number,number];coarseWavelengths:number[];weightingMode:string;
  selected?:GenOscCandidate;candidates:GenOscCandidate[];runs:GenOscRun[];curve:GenOscCurvePoint[];
  bsplineCurve:{wavelength:number;n:number;k:number}[];statistics?:FitStatistics;warnings:string[];stopReason:string;
  budget:{startsPerOrder:number;coarseIterations:number;fullIterations:number;maximumOrder:number};physicalBic?:number;
}
export interface GenOscInput {
  ambient:Ambient;layers:Layer[];substrate:Substrate;points:EllipsometryDataPoint[];config:FittingConfig;primaryLayerIndex:number;
  spectrum:{wavelength:number;n:number;k:number}[];thicknessNm:number;shouldStop?:()=>boolean;onProgress?:(message:string)=>void;
}
const clamp=(x:number,min:number,max:number)=>Math.max(min,Math.min(max,x));
export const GEN_OSC_BUDGET={startsPerOrder:8,coarseIterations:10,fullIterations:32,maximumOrder:4};
/** Endpoint-preserving wavelength stratification, same selected wavelengths at every AOI. */
export function coarseGenOscPoints(points:EllipsometryDataPoint[],limit=20) {
  const grid=[...new Set(points.map(p=>p.wavelength))].sort((a,b)=>a-b);
  const n=Math.min(grid.length,limit),chosen=new Set(Array.from({length:n},(_,i)=>grid[Math.round(i*(grid.length-1)/Math.max(1,n-1))]));
  return points.filter(p=>chosen.has(p.wavelength));
}
export function genOscParameterCount(variables:OptimizationVariable[]) {return variables.filter(v=>v.max>v.min).length;}
export function simplestGenOsc(candidates:GenOscCandidate[]) {
  if(!candidates.length)return undefined;
  const converged=candidates.filter(c=>c.converged),pool=converged.length?converged:candidates;
  const min=Math.min(...pool.map(c=>c.bic));
  return pool.filter(c=>c.bic<=min+10).sort((a,b)=>a.parameters-b.parameters||a.order-b.order||a.bic-b.bic)[0];
}
/** Reference only. Every mutable object is cloned before fitting; nothing escapes except the DTO. */
export async function runGenOscReference(input:GenOscInput):Promise<GenOscResult> {
  const started=performance.now(),points=structuredClone(input.points),layers=structuredClone(input.layers),substrate=structuredClone(input.substrate);
  const wavelengths=[...new Set(points.map(p=>p.wavelength))].sort((a,b)=>a-b),energies=wavelengths.map(w=>HC_EV_NM/w).sort((a,b)=>a-b);
  const lo=energies[0],hi=energies.at(-1)!,range=hi-lo;
  const weighting=residualWeights(points,input.config),coarse=coarseGenOscPoints(points);
  const result:GenOscResult={mode:'reference',source:GEN_OSC_SOURCE,status:'failed',elapsedMs:0,
    provenance:{units:'vacuum nm; photon energy eV; dimensionless epsilon, n, k; thickness nm',kernelFiles:['gaussian.ts','lorentz.ts','taucLorentz.ts','drude.ts','genOsc.ts'],
      references:['https://www.jawoollam.com/download/pdfs/completeease-brochure.pdf','https://doi.org/10.1063/1.118064'],uvPole:'F=s*Ep^2; epsilon1=F/(Ep^2-E^2); positive delta absorption outside band'},
    energyRangeEv:[lo,hi],wavelengthRangeNm:[wavelengths[0],wavelengths.at(-1)!],coarseWavelengths:[...new Set(coarse.map(p=>p.wavelength))],
    weightingMode:weighting.mode,candidates:[],runs:[],curve:[],bsplineCurve:structuredClone(input.spectrum),warnings:[],stopReason:'',budget:{...GEN_OSC_BUDGET}};
  if(weighting.warning)result.warnings.push(weighting.warning);
  try {
    if(!Number.isFinite(range)||range<=0)throw new Error('Gen-Osc requires a nonzero energy range');
    const gap=Math.min(...energies.slice(1).map((e,i)=>e-energies[i]).filter(x=>x>0)),widthMin=gap/2;
    const peaks=detectEpsilonPeaks(input.spectrum.map(p=>({energy:HC_EV_NM/p.wavelength,eps2:2*p.n*p.k})),4).peaks;
    const film=layers[input.primaryLayerIndex];film.modelId='genosc_reference';
    // Fixed surroundings are evaluated once; variable optical constants once per wavelength/LM evaluation.
    // Uses the same TMM and oxide expansion as calculatePoint, with no changes to either engine.
    const ambientN=new Complex(input.ambient.n,input.ambient.k);
    const surroundings=new Map(wavelengths.map(w=>[w,{substrateN:evaluateSubstrateOpticalConstants(substrate,w),
      layers:layers.map((layer,i)=>({thicknessNm:layer.thickness,N:i===input.primaryLayerIndex?new Complex(1,0):evaluateLayerOpticalConstants(layer,w)}))}]));
    const background=clamp(input.spectrum.slice(-Math.max(1,Math.ceil(input.spectrum.length*.2))).reduce((s,p)=>s+p.n*p.n-p.k*p.k,0)/Math.max(1,Math.ceil(input.spectrum.length*.2)),1,30);
    const makeVariables=(state:GenOscState,d:number,oxide?:number):OptimizationVariable[]=>{
      const v:OptimizationVariable[]=[];
      const add=(id:string,value:number,min:number,max:number)=>v.push({id,name:id,value:clamp(value,min,max),min,max});
      add('thickness',d,film.thicknessFit?film.thicknessMin:d,film.thicknessFit?film.thicknessMax:d);
      add('b0',state.b0,1,30);
      add('pole_e',state.poleEnergyEv,state.poleStrength===0?state.poleEnergyEv:1.5*hi,state.poleStrength===0?state.poleEnergyEv:4*hi);
      add('pole_s',state.poleStrength,0,state.poleStrength===0?0:30);
      state.oscillators.forEach((o,i)=>{
        add(`o${i}_a`,o.amplitude,0,o.kind==='gaussian'?100:o.kind==='lorentz'?250:o.kind==='tauc_lorentz'?600:15);
        if(o.kind!=='drude')add(`o${i}_e`,o.energyEv,.1*lo,4*hi);
        add(`o${i}_w`,o.widthEv,o.kind==='drude'?.005:widthMin,o.kind==='drude'?2.5:2*range);
        // A fraction enforces Eg<E0 without changing the existing TL kernel's domain rules.
        if(o.kind==='tauc_lorentz')add(`o${i}_gapFraction`,(o.gapEv??0)/o.energyEv,0,1-1e-8);
      });
      const ox=oxideThicknessVariable(substrate);if(ox)v.push({...ox,value:oxide??ox.value});return v;
    };
    const stateAt=(template:GenOscState,variables:OptimizationVariable[],vector:number[])=>{
      const p={...encodeGenOsc(template),...Object.fromEntries(variables.map((v,i)=>[v.id,vector[i]]))};
      template.oscillators.forEach((o,i)=>{if(o.kind==='tauc_lorentz')p[`o${i}_g`]=p[`o${i}_e`]*p[`o${i}_gapFraction`];});return decodeGenOsc(p);
    };
    const residual=(template:GenOscState,variables:OptimizationVariable[],data:EllipsometryDataPoint[])=> (vector:number[])=>{
      if(input.shouldStop?.())throw new Error('Gen-Osc cancelled');
      const state=stateAt(template,variables,vector);
      const ox=variables.findIndex(v=>v.id===OXIDE_THICKNESS_ID);if(ox>=0)substrate.oxide!.thicknessNm=vector[ox];
      const optical=new Map<number,Complex>();
      return data.flatMap(p=>{
        let N=optical.get(p.wavelength);if(!N){const q=genOscConstants(p.wavelength,state);N=new Complex(q.n,q.k);optical.set(p.wavelength,N);}
        const fixed=surroundings.get(p.wavelength)!,stack=fixed.layers.map((s,i)=>i===input.primaryLayerIndex?{thicknessNm:vector[0],N:N!}:s);
        const out=solveEllipsometryTMM(ambientN,expandSubstrateOxide(stack,substrate,p.wavelength),fixed.substrateN,p.wavelength,p.aoi);
        return [out.psiDeg-p.psiExp,circularDifferenceDeg(out.deltaDeg,p.deltaExp)];
      });
    };
    const run=async(template:GenOscState,d:number,order:number,start:number,phase:GenOscRun['phase'],data:EllipsometryDataPoint[],oxide?:number)=>{
      const variables=makeVariables(template,d,oxide),count=genOscParameterCount(variables);
      if(count>data.length)throw new Error('Gen-Osc p > N/2');
      const fn=residual(template,variables,data),weights=residualWeights(data,input.config).weights,t=performance.now();
      const out=await optimizeBoundedLM(variables,fn,{differenceScheme:'forward',maxIterations:phase==='coarse'?GEN_OSC_BUDGET.coarseIterations:GEN_OSC_BUDGET.fullIterations,residualWeights:weights,shouldStop:input.shouldStop});
      const state=stateAt(template,variables,out.finalParams),vars=variables.map((v,i)=>({...v,value:out.finalParams[i]}));
      const rss=out.finalRawMse*2*data.length,bic=splineBic(2*data.length,count,out.finalChiSquare,rss,weighting.mode==='sigma');
      const ox=variables.findIndex(v=>v.id===OXIDE_THICKNESS_ID);
      const candidate:GenOscCandidate={order,state,thicknessNm:out.finalParams[0],...(ox>=0?{oxideThicknessNm:out.finalParams[ox]}:substrate.oxide?{oxideThicknessNm:substrate.oxide.thicknessNm}:{}),
        variables:vars,parameters:count,rawMse:out.finalRawMse,weightedMse:out.finalWeightedCost,chiSquare:out.finalChiSquare,bic,converged:out.converged,status:out.status};
      result.runs.push({order,start,phase,parameters:count,iterations:out.iterations,elapsedMs:performance.now()-t,converged:out.converged,status:out.status,
        rawMse:out.finalRawMse,weightedMse:out.finalWeightedCost,kinds:template.oscillators.map(o=>o.kind),initialCentersEv:template.oscillators.filter(o=>o.kind!=='drude').map(o=>o.energyEv),
        boundaryIds:vars.filter(v=>v.max>v.min&&Math.min((v.value-v.min)/(v.max-v.min),(v.max-v.value)/(v.max-v.min))<=1e-6).map(v=>v.id)});
      return candidate;
    };
    let noImprovement=0,previousBic=Infinity;
    for(let order=0;order<=GEN_OSC_BUDGET.maximumOrder;order++) {
      if(input.shouldStop?.())throw new Error('Gen-Osc cancelled');
      input.onProgress?.(`Gen-Osc：${order} 振子，抽樣粗擬合後取前 2 名全資料精修`);
      const starts=order===0?2:GEN_OSC_BUDGET.startsPerOrder,coarseResults:GenOscCandidate[]=[];
      for(let start=0;start<starts;start++) {
        const types:GenOscKind[]=start===3?['lorentz']:start===4?['tauc_lorentz']:start===6?(order===1?['drude']:['lorentz','gaussian','tauc_lorentz','drude']):start===7?['gaussian','lorentz','drude','tauc_lorentz']:['gaussian'];
        const state:GenOscState={b0:background,poleEnergyEv:2*hi,poleStrength:order===0&&start===1?.2:.01,oscillators:[]};
        for(let j=0;j<order;j++) {
          const kind=types[j%types.length],peak=start===0||start===6||start===7?peaks[j]:undefined;
          const fraction=[.5,.94,.70,.35,.85][start%5],energy=start===5&&j===0?1.6*hi:clamp(peak?.energy??lo+((fraction+j/order)%1)*range,lo,hi);
          const width=clamp(peak?peak.width/(2*Math.sqrt(Math.log(2))):[.08,.03,.15][start%3]*range,widthMin,2*range);
          const oscillator={kind,amplitude:kind==='drude'?1:1,energyEv:energy,widthEv:kind==='drude'?.15:Math.min(width,1.8*energy),gapEv:kind==='tauc_lorentz'?.4*energy:0};
          if(kind!=='drude') {
            const unit=genOscEpsilon(HC_EV_NM/energy,{b0:1,poleEnergyEv:5*hi,poleStrength:0,oscillators:[oscillator]}).eps2;
            oscillator.amplitude=clamp(Math.max(.3,peak?.height??0)/Math.max(1e-8,unit),.001,kind==='gaussian'?100:kind==='lorentz'?250:600);
            if(start===5&&j===0) {
              const unitState={b0:1,poleEnergyEv:5*hi,poleStrength:0,oscillators:[{...oscillator,amplitude:1}]};
              const slope=genOscEpsilon(HC_EV_NM/hi,unitState).eps1-genOscEpsilon(HC_EV_NM/lo,unitState).eps1;
              const sorted=[...input.spectrum].sort((a,b)=>a.wavelength-b.wavelength),first=sorted[0],last=sorted.at(-1)!;
              const target=first.n**2-first.k**2-last.n**2+last.k**2;
              if(slope>0)oscillator.amplitude=clamp(target/slope,.001,100);
            }
          }
          state.oscillators.push(oscillator);
        }
        // Warm low-order solution remains one candidate, not a replacement for distributed band seeds.
        const previous=simplestGenOsc(result.candidates.filter(c=>c.order===order-1));
        if(start===0&&previous&&order>1){state.b0=previous.state.b0;state.poleEnergyEv=previous.state.poleEnergyEv;state.poleStrength=previous.state.poleStrength;
          state.oscillators=[...structuredClone(previous.state.oscillators).map(o=>({...o,energyEv:Math.max(lo,o.energyEv)})),state.oscillators.at(-1)!];}
        const long=input.spectrum.slice(-Math.max(1,Math.ceil(input.spectrum.length*.2)));
        state.b0=clamp(long.reduce((s,p)=>s+p.n*p.n-p.k*p.k-(genOscEpsilon(p.wavelength,{...state,b0:1}).eps1-1),0)/Math.max(1,long.length),1,30);
        try {coarseResults.push(await run(state,input.thicknessNm,order,start,'coarse',coarse));}
        catch(error){if(input.shouldStop?.())throw error;result.warnings.push(`coarse_${order}_${start}: ${String(error)}`);}
      }
      const finalists=coarseResults.sort((a,b)=>a.weightedMse-b.weightedMse).slice(0,2),full:GenOscCandidate[]=[];
      for(let i=0;i<finalists.length;i++)try {full.push(await run(finalists[i].state,finalists[i].thicknessNm,order,i,'full',points,finalists[i].oxideThicknessNm));}
      catch(error){if(input.shouldStop?.())throw error;result.warnings.push(`full_${order}_${i}: ${String(error)}`);}
      const bestFull=[...full].sort((a,b)=>a.bic-b.bic)[0];
      // At most one continuation for the best finalist; do not disguise max_iter as convergence.
      if(bestFull&&!bestFull.converged&&bestFull.status==='max_iter')try {
        full.push(await run(bestFull.state,bestFull.thicknessNm,order,0,'polish',points,bestFull.oxideThicknessNm));
      } catch(error){if(input.shouldStop?.())throw error;result.warnings.push(`polish_${order}: ${String(error)}`);}
      result.candidates.push(...full);
      if(!full.length){result.stopReason='no_valid_full_candidate';break;}
      const best=Math.min(...full.map(c=>c.bic));noImprovement=previousBic-best>10?0:noImprovement+1;previousBic=Math.min(previousBic,best);
      if(noImprovement>=2){result.stopReason='two_orders_without_bic_improvement';break;}
    }
    // Exact zero-amplitude slots are removed, refitted, and recounted rather than treated as free centers.
    const before=simplestGenOsc(result.candidates);
    if(before&&before.state.oscillators.some(o=>o.amplitude===0)) {
      const state={...before.state,oscillators:before.state.oscillators.filter(o=>o.amplitude!==0)};
      result.candidates.push(await run(state,before.thicknessNm,state.oscillators.length,0,'prune',points,before.oxideThicknessNm));
    }
    const selected=simplestGenOsc(result.candidates);if(selected)result.selected=selected;
    if(selected) {
      result.status=selected.converged?'converged':'provisional';
      if(!selected.converged)result.warnings.push('Gen-Osc 未收斂；曲線僅為未收斂參考，不影響物理或自由形式結果。');
      result.statistics=computeFitStatistics(selected.variables,selected.variables.map(v=>v.value),residual(selected.state,selected.variables,points),{weights:weighting.weights});
      result.warnings.push(...result.statistics.warnings);
      const grid=[...new Set([...wavelengths,...input.spectrum.map(p=>p.wavelength)])].sort((a,b)=>a-b);
      result.curve=grid.map(wavelength=>({wavelength,...genOscConstants(wavelength,selected.state)})) as GenOscCurvePoint[];
    } else result.warnings.push('Gen-Osc 無有效結果；原流程保持不變。');
    result.stopReason ||= 'maximum_order';
  } catch(error) {
    result.status=input.shouldStop?.()?'cancelled':'failed';result.stopReason=result.status;result.warnings.push(String(error));
  }
  result.elapsedMs=performance.now()-started;return result;
}
export const GEN_OSC_CAPACITY_WARNING='所選物理模型可能無法表達 Gen-Osc 參考結構；未自動更換模型。';
export function discloseGenOscComparison(result:GenOscResult,physical:{modelId:string;parameters:number;rawMse:number;chiSquare:number;observations:number}) {
  if(!result.selected)return;
  result.physicalBic=splineBic(physical.observations,physical.parameters,physical.chiSquare,physical.rawMse*physical.observations,result.weightingMode==='sigma');
  const kinds=new Set(result.selected.state.oscillators.map(o=>o.kind));
  if(result.selected.order>3||[...kinds].some(kind=>kind!==physical.modelId)||result.physicalBic-result.selected.bic>10)
    result.warnings.push(GEN_OSC_CAPACITY_WARNING);
}
