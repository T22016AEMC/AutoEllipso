import type {Ambient,Layer,Substrate,EllipsometryDataPoint,FittingConfig,ParameterValue,AutomaticStartingRange} from '../types/ellipsometry';
import {MANUAL_BSPLINE_ID,ManualBsplineModel,manualEnergyGrid,manualBasis,manualEpsilon,projectManualSeed} from '../models/manualBspline';
import {HC_EV_NM,dielectricToRefractiveIndex} from '../models/base';
import {Complex} from '../optics/complex';
import {evaluateLayerOpticalConstants,evaluateSubstrateOpticalConstants} from '../solver/calculator';
import {expandSubstrateOxide} from '../solver/substrateOxide';
import {solveEllipsometryTMM} from '../solver/transferMatrix';
import {measurementResidual,objectiveMetrics,objectiveWeights,resolvedObjective,manualMse,bandMse} from './measurementObjective';
import {circularDifferenceDeg} from './residual';
import {optimizeBoundedLM,OptimizationVariable} from './optimizer';
import {computeFitStatistics} from './statistics';

export interface ManualSplineWindow {
 wavelengthRangeNm:[number,number];resolutionEv:number;actualResolutionEv:number;knots:number;activeParameters:number;
 energyNodesEv:number[];epsilon1:number[];epsilon2:number[];curve:{wavelength:number;n:number;k:number}[];
 coefficients:Record<string,number>;thicknessNm:number;manualMse:ReturnType<typeof manualMse>;bands:ReturnType<typeof bandMse>;maxK230280:number;
 converged:boolean;status:string;iterations:number;maxIterations:number;elapsedMs:number;
}
const parameter=(id:string,current:number,min=current,max=current,fit=false):ParameterValue=>({id,name:id,current,initial:current,min,max,fit,unit:id==='thickness'?'nm':''});
type Options={ambient:Ambient;layers:Layer[];substrate:Substrate;points:EllipsometryDataPoint[];config:FittingConfig;primaryLayerIndex?:number;
 baseline:(w:number)=>{n:number;k:number};thicknessNm:number;thicknessBounds:{min:number;max:number};startingRange:AutomaticStartingRange;automaticRange:[number,number];
 initialSpectrum?:{wavelength:number;n:number;k:number}[];shouldStop?:()=>boolean;onWindow?:(record:ManualSplineWindow)=>void;onIteration?:(window:number,iteration:number,cost:number)=>void};

/** Local TMM derivatives + exact linear dielectric basis chain rule; LM and physical search stay unchanged. */
export function manualMeasuredProblem(o:Options,p:Record<string,number>,variables:OptimizationVariable[],points:EllipsometryDataPoint[]) {
 const index=o.primaryLayerIndex??0,objective=resolvedObjective(o.config),ambientN=new Complex(o.ambient.n,o.ambient.k),wavelengths=[...new Set(points.map(q=>q.wavelength))];
 const groups=wavelengths.map(w=>({w,b:manualBasis(w,p),states:expandSubstrateOxide(o.layers.map((l,i)=>({thicknessNm:i===index?o.thicknessNm:l.thickness,N:i===index?new Complex(1,0):evaluateLayerOpticalConstants(l,w)})),o.substrate,w),points:points.filter(q=>q.wavelength===w).map(q=>({q,N:evaluateSubstrateOpticalConstants(o.substrate,w,q.aoi)}))}));
 const ordered=groups.flatMap(g=>g.points.map(q=>q.q)),apply=(v:number[])=>{variables.forEach((x,i)=>{if(x.id!=='thickness')p[x.id]=v[i];});return v[0];};
 const predict=(g:typeof groups[number],row:typeof groups[number]['points'][number],d:number,a:number,b:number)=>{
  const optical=dielectricToRefractiveIndex(a,b),states=g.states.map((s,i)=>i===index?{thicknessNm:d,N:new Complex(optical.n,optical.k)}:s),c=solveEllipsometryTMM(ambientN,states,row.N,g.w,row.q.aoi);
  return {...row.q,psiCalc:c.psiDeg,deltaCalc:c.deltaDeg};
 };
 const predictions=(v:number[])=>{const d=apply(v);return groups.flatMap(g=>{const e=manualEpsilon(g.w,p,g.b);return g.points.map(row=>predict(g,row,d,e.eps1,e.eps2));});};
 const residual=(v:number[])=>predictions(v).flatMap(q=>measurementResidual(q.psiCalc,q.deltaCalc,q,objective));
 const jacobian=(v:number[])=>{const d=apply(v),result:number[][]=[];
  const difference=(a:number[],b:number[],denom:number)=>a.map((x,i)=>(objective==='psiDelta'&&i===1?circularDifferenceDeg(x,b[i]):x-b[i])/denom);
  for(const g of groups){const E=HC_EV_NM/g.w,e=manualEpsilon(g.w,p,g.b),h1=1e-5*Math.max(1,Math.abs(e.eps1)),h2=1e-5*Math.max(1,e.eps2),hD=Math.max(1e-5,1e-5*Math.abs(d));
   const dPlus=Math.min(variables[0].max,d+hD),dMinus=Math.max(variables[0].min,d-hD);
   const derivatives=variables.map(x=>x.id.startsWith('e2_')?[p._kk?g.b.real[+x.id.slice(3)]:0,g.b.imaginary[+x.id.slice(3)]]:x.id.startsWith('e1_')?[g.b.real[+x.id.slice(3)],0]:x.id==='eps_inf'?[1,0]:x.id==='uv_A'?[1/(p._uvEnergy**2-E**2),0]:x.id==='ir_A'?[-1/E**2,0]:[0,0]);
   for(const row of g.points){const r=(d:number,a:number,b:number)=>{const q=predict(g,row,d,a,b);return measurementResidual(q.psiCalc,q.deltaCalc,q,objective);};
    const da=difference(r(d,e.eps1+h1,e.eps2),r(d,e.eps1-h1,e.eps2),2*h1),db=e.eps2>=h2?difference(r(d,e.eps1,e.eps2+h2),r(d,e.eps1,e.eps2-h2),2*h2):difference(r(d,e.eps1,e.eps2+h2),r(d,e.eps1,e.eps2),h2);
    const dd=dPlus>dMinus?difference(r(dPlus,e.eps1,e.eps2),r(dMinus,e.eps1,e.eps2),dPlus-dMinus):da.map(()=>0);
    for(let k=0;k<da.length;k++)result.push(variables.map((x,j)=>(j===0?dd[k]:da[k]*derivatives[j][0]+db[k]*derivatives[j][1])*(x.max-x.min)));
   }
  }
  return result;
 };
 return {residual,jacobian,predictions,ordered,weights:objectiveWeights(ordered,o.config,objective).weights};
}

export async function fitManualBspline(o:Options) {
 const lo=o.config.fitWavelengthMin??Math.min(...o.points.map(q=>q.wavelength)),hi=o.config.fitWavelengthMax??Math.max(...o.points.map(q=>q.wavelength)),emin=HC_EV_NM/hi,emax=HC_EV_NM/lo,resolution=o.config.bsplineResolutionEv??.1,kk=o.config.bsplineKk??true;
 const {core,grid,step}=manualEnergyGrid(emin,emax,resolution),base:Record<string,number>={_kk:Number(kk),_count:grid.length,_dataEmin:emin,_dataEmax:emax,_resolution:resolution,_uvEnergy:1.5*grid.at(-1)!,eps_inf:2,uv_A:0,ir_A:0};
 grid.forEach((E,i)=>{base['_E'+i]=E;base['e2_'+i]=0;if(!kk)base['e1_'+i]=o.baseline(HC_EV_NM/E).n**2;});
 const bounds=o.startingRange.effective??o.automaticRange,lower=HC_EV_NM/bounds[1],upper=HC_EV_NM/bounds[0];
 // Expose at most one resolution interval per side; a fractional full-band jump can skip narrow bands.
 const steps=Math.max(1,Math.ceil(Math.max(lower-emin,emax-upper)/step));
 const windows=Array.from({length:steps+1},(_,i)=>i/steps).map(f=>({lo:lower+f*(emin-lower),hi:upper+f*(emax-upper)})).filter((w,i,a)=>i===0||w.lo!==a[i-1].lo||w.hi!==a[i-1].hi);
 let p=projectManualSeed(o.initialSpectrum??o.points.filter(q=>q.wavelength>=bounds[0]&&q.wavelength<=bounds[1]).map(q=>({wavelength:q.wavelength,...o.baseline(q.wavelength)})),base),thickness=o.thicknessNm,previous:number[]=[];
 let finalVariables:OptimizationVariable[]=[],finalProblem:ReturnType<typeof manualMeasuredProblem>|undefined,finalVector:number[]=[];
 const initial={coefficients:{...p},thicknessNm:thickness,curve:[...new Set(o.points.map(q=>q.wavelength))].sort((a,b)=>a-b).map(w=>({wavelength:w,...ManualBsplineModel.calculate(w,p)}))};
 const records:ManualSplineWindow[]=[],globalStarts:{n:number;k:number;cost:number;converged:boolean;status:string;iterations:number}[]=[];
 for(const [wi,window]of windows.entries()){
  if(o.shouldStop?.())throw new Error('使用者中止擬合');const started=performance.now(),wl:[number,number]=[HC_EV_NM/window.hi,HC_EV_NM/window.lo],points=o.points.filter(q=>q.wavelength>=wl[0]-1e-9&&q.wavelength<=wl[1]+1e-9);
  if(points.length<6)throw new Error('B-spline 擴展窗少於6個量測點');
  const active=grid.map((E,i)=>({E,i})).filter(({E,i})=>i>=5&&i<grid.length-5&&E>=window.lo-step&&E<=window.hi+step).map(q=>q.i);
  // Existing active coefficients are retained; newly exposed coefficients extrapolate in energy.
  if(previous.length)for(const i of active.filter(j=>!previous.includes(j)))for(const prefix of kk?['e2_']:['e1_','e2_']) {
   const edge=i<previous[0]?previous.slice(0,2):previous.slice(-2),a=edge[0],b=edge.at(-1)!,s=a===b?0:(p[prefix+b]-p[prefix+a])/(grid[b]-grid[a]);
   p[prefix+i]=Math.max(prefix==='e2_'?0:-100,Math.min(100,p[prefix+a]+s*(grid[i]-grid[a])));
  }
  const variable=(id:string,value:number,min:number,max:number)=>({id,name:id,value:Math.max(min,Math.min(max,value)),min,max});
  const variables:OptimizationVariable[]=[variable('thickness',thickness,o.thicknessBounds.min,o.thicknessBounds.max)];
  if(kk)variables.push(variable('eps_inf',p.eps_inf,.01,30),variable('uv_A',p.uv_A,0,30*p._uvEnergy**2),variable('ir_A',p.ir_A,0,30*emin**2));
  const indices=[2,3,4,...active,grid.length-5,grid.length-4,grid.length-3];
  for(const i of indices){if(!kk)variables.push(variable('e1_'+i,p['e1_'+i],-100,100));variables.push(variable('e2_'+i,p['e2_'+i],0,100));}
  const problem=manualMeasuredProblem(o,p,variables,points),run=async(v:OptimizationVariable[])=>optimizeBoundedLM(v,problem.residual,{maxIterations:600,tolerance:1e-8,residualWeights:problem.weights,isAngularResidual:i=>resolvedObjective(o.config)==='psiDelta'&&i%2===1,jacobianFn:problem.jacobian,shouldStop:o.shouldStop,onIteration:(i,c)=>o.onIteration?.(wi,i,c)});
  let result;
  if(wi===0&&o.config.bsplineGlobalNk){
   const seeds=Array.from({length:20},(_,i)=>1.3+(5-1.3)*i/19).flatMap(n=>[0,.25,.5].map(k=>{const seed=projectManualSeed(points.map(q=>({wavelength:q.wavelength,n,k})),base);return {n,k,state:seed,vector:variables.map(v=>v.id==='thickness'?thickness:seed[v.id])};}));
   let bestState={...p};
   for(const seed of seeds){Object.assign(p,seed.state);const candidate=await run(variables.map((v,i)=>({...v,value:seed.vector[i]})));globalStarts.push({n:seed.n,k:seed.k,cost:candidate.finalWeightedCost,converged:candidate.converged,status:candidate.status,iterations:candidate.iterations});if(!result||candidate.finalWeightedCost<result.finalWeightedCost){result=candidate;bestState={...p};}}
   Object.assign(p,bestState);
  }else result=await run(variables);
  if(result!.stopped||o.shouldStop?.())throw new Error('使用者中止擬合');
  finalVector=result!.finalParams;problem.residual(finalVector);thickness=finalVector[0];previous=active;
  const predictions=problem.predictions(finalVector),energyNodes=grid.map(E=>HC_EV_NM/E),epsilon=energyNodes.map(w=>manualEpsilon(w,p)),curve=energyNodes.map(w=>({wavelength:w,...ManualBsplineModel.calculate(w,p)}));
  const dense=[...new Set([...o.points.map(q=>q.wavelength),...Array.from({length:Math.ceil((emax-emin)/(step/4))+1},(_,i)=>HC_EV_NM/Math.min(emax,emin+i*step/4))])].sort((a,b)=>a-b),fullCurve=dense.map(w=>({wavelength:w,...ManualBsplineModel.calculate(w,p)}));
  const record:ManualSplineWindow={wavelengthRangeNm:wl,resolutionEv:resolution,actualResolutionEv:step,knots:core.length,activeParameters:variables.filter(v=>v.max>v.min).length,energyNodesEv:[...grid],epsilon1:epsilon.map(e=>e.eps1),epsilon2:epsilon.map(e=>e.eps2),curve:fullCurve,coefficients:{...p},thicknessNm:thickness,manualMse:manualMse(predictions,variables.filter(v=>v.max>v.min).length),bands:bandMse(predictions),maxK230280:Math.max(0,...fullCurve.filter(q=>q.wavelength>=230&&q.wavelength<=280).map(q=>q.k)),converged:result!.converged,status:result!.status,iterations:result!.iterations,maxIterations:600,elapsedMs:performance.now()-started};
  records.push(record);o.onWindow?.(record);finalVariables=variables.map((v,i)=>({...v,value:finalVector[i]}));finalProblem=problem;
 }
 const statistics=computeFitStatistics(finalVariables.map(v=>({...v,splineCoefficient:v.id.startsWith('e')})),finalVector,finalProblem!.residual,{weights:finalProblem!.weights,isAngularResidual:i=>resolvedObjective(o.config)==='psiDelta'&&i%2===1});
 finalProblem!.residual(finalVector);
 const layer=structuredClone(o.layers[o.primaryLayerIndex??0]);layer.modelId=MANUAL_BSPLINE_ID;layer.thickness=thickness;layer.parameters=Object.fromEntries(Object.entries(p).map(([id,v])=>{const variable=finalVariables.find(q=>q.id===id);return [id,parameter(id,v,variable?.min??v,variable?.max??v,!!variable)];}));
 const last=records.at(-1)!,curve=last.curve.map(q=>({...q,kSigma:null,kCi95:null,freeFormOrigin:'manual' as const})),metrics=objectiveMetrics(finalProblem!.predictions(finalVector),o.config.fitWeighting,o.config.psiWeight,o.config.deltaWeight,finalVariables.filter(v=>v.max>v.min).length,resolvedObjective(o.config));
 return {layer,curve,statistics,metrics,records,variables:finalVariables,params:finalVector,residual:finalProblem!.residual,coreEnergy:core,globalStarts,initial};
}
