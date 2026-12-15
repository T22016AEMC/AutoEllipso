import type {Ambient,Layer,Substrate,EllipsometryDataPoint,FittingConfig,ParameterValue,AutomaticStartingRange} from '../types/ellipsometry';
import {MANUAL_BSPLINE_ID,ManualBsplineModel,manualEnergyGrid,manualBasis,manualEpsilon,manualEpsilonPlan,projectManualSeed,transparentMask} from '../models/manualBspline';
import {HC_EV_NM,dielectricToRefractiveIndex} from '../models/base';
import {Complex} from '../optics/complex';
import {evaluateLayerOpticalConstants,evaluateSubstrateOpticalConstants} from '../solver/calculator';
import {expandSubstrateOxide} from '../solver/substrateOxide';
import {solveEllipsometryTMM} from '../solver/transferMatrix';
import {measurementResidual,objectiveMetrics,objectiveWeights,resolvedObjective,manualMse,bandMse,countFittedParameters} from './measurementObjective';
import {circularDifferenceDeg} from './residual';
import {optimizeBoundedLM,OptimizationVariable} from './optimizer';
import {safeAutomaticStatistics as computeFitStatistics} from './statistics';

export interface ManualSplineWindow {
 wavelengthRangeNm:[number,number];resolutionEv:number;actualResolutionEv:number;knots:number;activeParameters:number;
 energyNodesEv:number[];epsilon1:number[];epsilon2:number[];curve:{wavelength:number;n:number;k:number}[];
 coefficients:Record<string,number>;thicknessNm:number;manualMse:ReturnType<typeof manualMse>;bands:ReturnType<typeof bandMse>;maxK230280:number;
 initialManualMse?:ReturnType<typeof manualMse>;numericalDiagnostics?:import('./optimizer').OptimizerResult['numericalDiagnostics'];
 converged:boolean;status:string;iterations:number;maxIterations:number;elapsedMs:number;
}
const parameter=(id:string,current:number,min=current,max=current,fit=false):ParameterValue=>({id,name:id,current,initial:current,min,max,fit,unit:id==='thickness'?'nm':''});
export type ManualBsplineOptions={ambient:Ambient;layers:Layer[];substrate:Substrate;points:EllipsometryDataPoint[];config:FittingConfig;primaryLayerIndex?:number;
 baseline:(w:number)=>{n:number;k:number};thicknessNm:number;thicknessBounds:{min:number;max:number};startingRange:AutomaticStartingRange;automaticRange:[number,number];
 fitSubstrate?:boolean;kkOverride?:boolean;reuseE2?:Record<string,number>;fullRange?:boolean;
 initialSpectrum?:{wavelength:number;n:number;k:number}[];shouldStop?:()=>boolean;onWindow?:(record:ManualSplineWindow)=>void;onIteration?:(window:number,iteration:number,cost:number)=>void};

/** Local TMM derivatives + exact linear dielectric basis chain rule; LM and physical search stay unchanged. */
export function manualMeasuredProblem(o:ManualBsplineOptions,p:Record<string,number>,variables:OptimizationVariable[],points:EllipsometryDataPoint[]) {
 const index=o.primaryLayerIndex??0,objective=resolvedObjective(o.config),ambientN=new Complex(o.ambient.n,o.ambient.k),wavelengths=[...new Set(points.map(q=>q.wavelength))];
 const groups=wavelengths.map(w=>({w,b:manualBasis(w,p),states:expandSubstrateOxide(o.layers.map((l,i)=>({thicknessNm:i===index?o.thicknessNm:l.thickness,N:i===index?new Complex(1,0):evaluateLayerOpticalConstants(l,w)})),o.substrate,w),points:points.filter(q=>q.wavelength===w).map(q=>({q,N:evaluateSubstrateOpticalConstants(o.substrate,w,q.aoi)}))}));
 const ordered=groups.flatMap(g=>g.points.map(q=>q.q)),apply=(v:number[])=>{variables.forEach((x,i)=>{if(x.id!=='thickness')p[x.id]=v[i];});return v[0];};
 const predict=(g:typeof groups[number],row:typeof groups[number]['points'][number],d:number,a:number,b:number)=>{
  const optical=dielectricToRefractiveIndex(a,b);if(b<0)optical.k=-optical.k;const states=g.states.map((s,i)=>i===index?{thicknessNm:d,N:new Complex(optical.n,optical.k)}:s),c=solveEllipsometryTMM(ambientN,o.fitSubstrate?[]:states,o.fitSubstrate?new Complex(optical.n,optical.k):row.N,g.w,row.q.aoi);
  return {...row.q,psiCalc:c.psiDeg,deltaCalc:c.deltaDeg};
 };
 const baselinePredictions=(d:number)=>groups.flatMap(g=>{const v=o.baseline(g.w);return g.points.map(row=>predict(g,row,d,v.n*v.n-v.k*v.k,2*v.n*v.k));});
 const predictions=(v:number[])=>{const d=apply(v),plan=manualEpsilonPlan(p);return groups.flatMap(g=>{const e=plan.at(g.w,g.b);return g.points.map(row=>predict(g,row,d,e.eps1,e.eps2));});};
 const residual=(v:number[])=>predictions(v).flatMap(q=>measurementResidual(q.psiCalc,q.deltaCalc,q,objective));
 // Per-variable derivative recipe (chain rule through the linear dielectric basis); fixed for the life of the problem.
 const nv=variables.length,kind=new Int8Array(nv),slot=new Int32Array(nv),scale=new Float64Array(nv),d0=new Float64Array(nv),d1=new Float64Array(nv);
 variables.forEach((x,j)=>{scale[j]=x.max-x.min;slot[j]=+x.id.slice(3);kind[j]=x.id.startsWith('e2_')?1:x.id.startsWith('e1_')?2:x.id==='eps_inf'?3:x.id==='uv_A'?4:x.id==='ir_A'?5:0;});
 const jacobian=(v:number[])=>{const d=apply(v),result:number[][]=[],plan=manualEpsilonPlan(p);
  const difference=(a:number[],b:number[],denom:number)=>a.map((x,i)=>(objective==='psiDelta'&&i===1?circularDifferenceDeg(x,b[i]):x-b[i])/denom);
  for(const g of groups){const E=HC_EV_NM/g.w,e=plan.at(g.w,g.b),h1=1e-5*Math.max(1,Math.abs(e.eps1)),h2=1e-5*Math.max(1,e.eps2),hD=Math.max(1e-5,1e-5*Math.abs(d));
   const dPlus=Math.min(variables[0].max,d+hD),dMinus=Math.max(variables[0].min,d-hD);
   for(let j=0;j<nv;j++){const k=kind[j];
    if(k===1){d0[j]=p._kk?g.b.real[slot[j]]:0;d1[j]=g.b.imaginary[slot[j]];}
    else if(k===2){d0[j]=g.b.real[slot[j]];d1[j]=0;}
    else if(k===3){d0[j]=1;d1[j]=0;}
    else if(k===4){d0[j]=1/(p._uvEnergy**2-E**2);d1[j]=0;}
    else if(k===5){d0[j]=-1/E**2;d1[j]=0;}
    else{d0[j]=0;d1[j]=0;}}
   for(const row of g.points){const r=(d:number,a:number,b:number)=>{const q=predict(g,row,d,a,b);return measurementResidual(q.psiCalc,q.deltaCalc,q,objective);};
    const da=difference(r(d,e.eps1+h1,e.eps2),r(d,e.eps1-h1,e.eps2),2*h1),db=e.eps2>=h2?difference(r(d,e.eps1,e.eps2+h2),r(d,e.eps1,e.eps2-h2),2*h2):difference(r(d,e.eps1,e.eps2+h2),r(d,e.eps1,e.eps2),h2);
    const dd=dPlus>dMinus?difference(r(dPlus,e.eps1,e.eps2),r(dMinus,e.eps1,e.eps2),dPlus-dMinus):da.map(()=>0);
    for(let k=0;k<da.length;k++){const out=new Array<number>(nv);for(let j=0;j<nv;j++)out[j]=(j===0?dd[k]:da[k]*d0[j]+db[k]*d1[j])*scale[j];result.push(out);}
   }
  }
  return result;
 };
 return {residual,jacobian,predictions,baselinePredictions,ordered,weights:objectiveWeights(ordered,o.config,objective).weights};
}

/** pp74,77: compare the final expanded fits, not the restricted first windows.
 * Inference: the second (KK ON) pass continues the OFF winner; the manual does
 * not prescribe a second global sweep after toggling KK. No grid is truncated.
 */
export async function fitManualPass(o:ManualBsplineOptions):Promise<Awaited<ReturnType<typeof fitManualSinglePass>>> {
 if(!o.config.bsplineGlobalNk||o.kkOverride)return fitManualSinglePass(o);
 const globalStarts:Awaited<ReturnType<typeof fitManualSinglePass>>['globalStarts']=[];
 let best:Awaited<ReturnType<typeof fitManualSinglePass>>|undefined,bestCost=Infinity;
 for(let i=0;i<20;i++)for(const k of [0,.25,.5]){
  const n=1.3+(5-1.3)*i/19;
  const candidate=await fitManualSinglePass({...o,initialSpectrum:o.points.map(q=>({wavelength:q.wavelength,n,k}))});
  const last=candidate.records.at(-1)!,cost=candidate.metrics.weightedMse;
  globalStarts.push({n,k,cost,converged:last.converged,status:last.status,iterations:candidate.records.reduce((sum,w)=>sum+w.iterations,0)});
  if(Number.isFinite(cost)&&last.status!=='numerical_failure'&&cost<bestCost){best=candidate;bestCost=cost;}
 }
 if(!best)throw new Error('Global n×k 完整擴展沒有有效候選');
 return {...best,globalStarts};
}

async function fitManualSinglePass(o:ManualBsplineOptions) {
 const lo=o.config.fitWavelengthMin??Math.min(...o.points.map(q=>q.wavelength)),hi=o.config.fitWavelengthMax??Math.max(...o.points.map(q=>q.wavelength)),emin=HC_EV_NM/hi,emax=HC_EV_NM/lo,resolution=o.config.bsplineResolutionEv??.3,kk=o.kkOverride??false;
 const {core,grid,step}=manualEnergyGrid(emin,emax,resolution),base:Record<string,number>={_revision:3,_forcePositive:Number(o.config.bsplineForcePositive??true),_transparentMin:o.config.bsplineTransparentMin??0,_transparentMax:o.config.bsplineTransparentMax??0,_kk:Number(kk),_count:grid.length,_dataEmin:emin,_dataEmax:emax,_resolution:resolution,_uvEnergy:1.5*grid.at(-1)!,eps_inf:2,uv_A:0,ir_A:0};
 grid.forEach((E,i)=>{base['_E'+i]=E;base['e2_'+i]=0;if(!kk)base['e1_'+i]=0;});
 const bounds=o.fullRange?[lo,hi]:o.startingRange.effective??o.automaticRange,lower=HC_EV_NM/bounds[1],upper=HC_EV_NM/bounds[0];
 // Expose at most one resolution interval per side; a fractional full-band jump can skip narrow bands.
 const steps=Math.max(1,Math.ceil(Math.max(lower-emin,emax-upper)/step));
 const windows=Array.from({length:steps+1},(_,i)=>i/steps).map(f=>({lo:lower+f*(emin-lower),hi:upper+f*(emax-upper)})).filter((w,i,a)=>i===0||w.lo!==a[i-1].lo||w.hi!==a[i-1].hi);
 let p=projectManualSeed(o.initialSpectrum??o.points.map(q=>({wavelength:q.wavelength,...o.baseline(q.wavelength)})),base,true,o.reuseE2),thickness=o.thicknessNm,previous:number[]=[];
 let finalVariables:OptimizationVariable[]=[],finalProblem:ReturnType<typeof manualMeasuredProblem>|undefined,finalVector:number[]=[];
 delete p.uv_A;delete p._uvEnergy;
 const initial={coefficients:{...p},thicknessNm:thickness,curve:[...new Set(o.points.map(q=>q.wavelength))].sort((a,b)=>a-b).map(w=>({wavelength:w,...ManualBsplineModel.calculate(w,p)}))};
 let conversion:any;
 const records:ManualSplineWindow[]=[],globalStarts:{n:number;k:number;cost:number;converged:boolean;status:string;iterations:number}[]=[];
 for(const [wi,window]of windows.entries()){
  if(o.shouldStop?.())throw new Error('使用者中止擬合');const started=performance.now(),wl:[number,number]=[HC_EV_NM/window.hi,HC_EV_NM/window.lo],points=o.points.filter(q=>q.wavelength>=wl[0]-1e-9&&q.wavelength<=wl[1]+1e-9);
  if(points.length<6)throw new Error('B-spline 擴展窗少於6個量測點');
  const active=grid.map((E,i)=>({E,i})).filter(({E,i})=>i>=5&&i<grid.length-5&&E>=window.lo-step&&E<=window.hi+step).map(q=>q.i);
  // Existing active coefficients are retained; newly exposed coefficients extrapolate in energy.
  if(previous.length)for(const i of active.filter(j=>!previous.includes(j)))for(const prefix of kk?['e2_']:['e1_','e2_']) {
   const edge=i<previous[0]?previous.slice(0,2):previous.slice(-2),a=edge[0],b=edge.at(-1)!,s=a===b?0:(p[prefix+b]-p[prefix+a])/(grid[b]-grid[a]);
   p[prefix+i]=Math.max(prefix==='e2_'&&p._forcePositive!==0?0:-100,Math.min(100,p[prefix+a]+s*(grid[i]-grid[a])));
  }
  const variable=(id:string,value:number,min:number,max:number)=>({id,name:id,value:Math.max(min,Math.min(max,value)),min,max});
  const variables:OptimizationVariable[]=[variable('thickness',thickness,o.thicknessBounds.min,o.thicknessBounds.max)];
  if(kk)variables.push(variable('eps_inf',p.eps_inf,.01,30),variable('ir_A',p.ir_A,0,30*emin**2));
  const indices=[2,3,4,...active,grid.length-5,grid.length-4,grid.length-3];
  for(const i of indices){if(!kk)variables.push(variable('e1_'+i,p['e1_'+i],-100,100));if(transparentMask(p)[i])p['e2_'+i]=0;else variables.push(variable('e2_'+i,p['e2_'+i],p._forcePositive===0?-100:0,100));}
  const problem=manualMeasuredProblem(o,p,variables,points),initialManualMse=manualMse(problem.predictions(variables.map(v=>v.value)),countFittedParameters(variables)),run=async(v:OptimizationVariable[])=>optimizeBoundedLM(v,problem.residual,{numericalSafety:true,maxIterations:600,tolerance:1e-8,residualWeights:problem.weights,isAngularResidual:i=>resolvedObjective(o.config)==='psiDelta'&&i%2===1,jacobianFn:problem.jacobian,shouldStop:o.shouldStop,onIteration:(i,c)=>o.onIteration?.(wi,i,c)});
  if(wi===0){const b=problem.baselinePredictions(thickness),q=problem.predictions(variables.map(v=>v.value)),delta=points.map(q=>{const a=o.baseline(q.wavelength),b=ManualBsplineModel.calculate(q.wavelength,p);return {dn:Math.abs(a.n-b.n),dk:Math.abs(a.k-b.k)};});conversion={maxAbsDn:Math.max(...delta.map(v=>v.dn)),maxAbsDk:Math.max(...delta.map(v=>v.dk)),commonParameterCount:4,cauchy:manualMse(b,4),spline:manualMse(q,4),firstWindowNativeMse:initialManualMse,range:wl};}
  const result=await run(variables);
  if(result!.stopped||o.shouldStop?.())throw new Error('使用者中止擬合');
  finalVector=result!.finalParams;problem.residual(finalVector);thickness=finalVector[0];previous=active;
  const predictions=problem.predictions(finalVector),energyNodes=grid.map(E=>HC_EV_NM/E),epsilon=energyNodes.map(w=>manualEpsilon(w,p)),curve=energyNodes.map(w=>({wavelength:w,...ManualBsplineModel.calculate(w,p)}));
  const dense=[...new Set([...o.points.map(q=>q.wavelength),...Array.from({length:Math.ceil((emax-emin)/(step/4))+1},(_,i)=>HC_EV_NM/Math.min(emax,emin+i*step/4))])].sort((a,b)=>a-b),fullCurve=dense.map(w=>({wavelength:w,...ManualBsplineModel.calculate(w,p)}));
  const record:ManualSplineWindow={wavelengthRangeNm:wl,resolutionEv:resolution,actualResolutionEv:step,knots:core.length,activeParameters:countFittedParameters(variables),energyNodesEv:[...grid],epsilon1:epsilon.map(e=>e.eps1),epsilon2:epsilon.map(e=>e.eps2),curve:fullCurve,coefficients:{...p},thicknessNm:thickness,manualMse:manualMse(predictions,countFittedParameters(variables)),bands:bandMse(predictions),initialManualMse,numericalDiagnostics:result!.numericalDiagnostics,maxK230280:Math.max(0,...fullCurve.filter(q=>q.wavelength>=230&&q.wavelength<=280).map(q=>q.k)),converged:result!.converged,status:result!.status,iterations:result!.iterations,maxIterations:600,elapsedMs:performance.now()-started};
  records.push(record);o.onWindow?.(record);finalVariables=variables.map((v,i)=>({...v,value:finalVector[i]}));finalProblem=problem;
 }
 const statistics=computeFitStatistics(finalVariables.map(v=>({...v,splineCoefficient:false})),finalVector,finalProblem!.residual,{weights:finalProblem!.weights,isAngularResidual:i=>resolvedObjective(o.config)==='psiDelta'&&i%2===1});
 finalProblem!.residual(finalVector);
 const layer=structuredClone(o.layers[o.primaryLayerIndex??0]);layer.modelId=MANUAL_BSPLINE_ID;layer.thickness=thickness;layer.parameters=Object.fromEntries(Object.entries(p).map(([id,v])=>{const variable=finalVariables.find(q=>q.id===id);return [id,parameter(id,v,variable?.min??v,variable?.max??v,!!variable)];}));
 const last=records.at(-1)!,curve=last.curve.map(q=>({...q,kSigma:null,kCi95:null,freeFormOrigin:'manual' as const})),metrics=objectiveMetrics(finalProblem!.predictions(finalVector),o.config.fitWeighting,o.config.psiWeight,o.config.deltaWeight,countFittedParameters(finalVariables),resolvedObjective(o.config));
 return {layer,curve,statistics,metrics,records,variables:finalVariables,params:finalVector,residual:finalProblem!.residual,coreEnergy:core,globalStarts,initial,conversion};
}

/** CompleteEASE pp74,163–165; OFF→ON quality rule is the user's 1.25 inference. */
export async function fitManualBspline(o:ManualBsplineOptions){
 const a=o.config.bsplineTransparentMin,b=o.config.bsplineTransparentMax;if(a!==undefined||b!==undefined){const lo=o.config.fitWavelengthMin??Math.min(...o.points.map(q=>q.wavelength)),hi=o.config.fitWavelengthMax??Math.max(...o.points.map(q=>q.wavelength));if(a===undefined||b===undefined||![a,b].every(Number.isFinite)||a<lo||b>hi||a>b)throw new Error('透明區須同時指定有效最小／最大波長，且落在擬合範圍內');}
 if(o.config.engineeringTargetMse!==undefined&&(!Number.isFinite(o.config.engineeringTargetMse)||o.config.engineeringTargetMse<0))throw new Error('工程目標 MSE 須為有限非負數或留空');
 const first=await fitManualPass({...o,kkOverride:false});
 const second=await fitManualPass({...o,kkOverride:true,fullRange:true,thicknessNm:first.layer.thickness,initialSpectrum:first.curve,reuseE2:first.records.at(-1)!.coefficients});
 const mode=o.config.bsplineKkMode??(o.config.bsplineKk===undefined?'auto':o.config.bsplineKk?'on':'off'),off=first.records.at(-1)!.manualMse.mse,on=second.records.at(-1)!.manualMse.mse;
 const chooseOn=mode==='on'||mode==='auto'&&on!==null&&off!==null&&on<=1.25*off&&second.records.at(-1)!.status!=='numerical_failure';
 const selected=chooseOn?second:first;
 return {...selected,conversion:first.conversion,passes:{off:{...first,residual:undefined},on:{...second,residual:undefined}},selection:{mode,selected:chooseOn?'on' as const:'off' as const,ratio:off!==null&&off>0&&on!==null?on/off:null,reason:mode==='auto'?'KK ON MSE <= 1.25 × KK OFF MSE; otherwise OFF':'User forced '+mode}};
}

/** Sorted wavelengths may map to identical energies after roundoff; the peak initializer divides by their separation. */
export function uniqueEnergySpectrum<T extends {wavelength:number}>(curve:T[]):T[]{return curve.filter((q,i,a)=>i===0||Math.abs(HC_EV_NM/q.wavelength-HC_EV_NM/a[i-1].wavelength)>32*Number.EPSILON*Math.max(1,HC_EV_NM/q.wavelength));}
