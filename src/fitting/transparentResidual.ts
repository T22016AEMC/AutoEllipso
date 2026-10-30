import {measurementResidual,FitObjective} from './measurementObjective';
import type {Ambient,Layer,Substrate,EllipsometryDataPoint} from '../types/ellipsometry';
import {modelRegistry} from '../modelRegistry/registry';
import {calculatePoint} from '../solver/calculator';
import {optimizeBoundedLM} from './optimizer';
import {circularDifferenceDeg} from './residual';

export interface TransparentResidualDiagnostic {
 status:'consistent'|'rejected'|'insufficient'|'unavailable';
 noiseMethod:string;shortEnergyRangeEv?:[number,number];
 channels?:{aoi:number;component:'psi'|'delta';noiseMethod:string;noiseDeg:number;rmsSigma:number;longestRun:number;runZ:number;thresholdZ:number;systematic:boolean}[];
 reason:string;
}
export interface TransparentDisclosure {
 transparent_shortcut_used?:boolean;
 transparent_shortcut_reason?:string;
 transparentResidualDiagnostic?:TransparentResidualDiagnostic;
}
const median=(v:number[])=>{const s=[...v].sort((a,b)=>a-b);return s.length?(s[Math.floor(s.length/2)]+s[Math.floor((s.length-1)/2)])/2:0;};

/** Independent k=0 fit on clones; diagnostic only, never selects or restricts the production fit. */
export async function diagnoseTransparentResidual(options:{objective?:FitObjective;ambient:Ambient;layers:Layer[];substrate:Substrate;points:EllipsometryDataPoint[];primaryLayerIndex?:number;shouldStop?:()=>boolean}):Promise<TransparentDisclosure> {
 let diagnostic:TransparentResidualDiagnostic;
 try {
  const {ambient,points}=options,index=options.primaryLayerIndex??0;
  if(!points.length||!options.layers[index])throw new Error('No film or measured points');
  const layers=structuredClone(options.layers),substrate=structuredClone(options.substrate),film=layers[index];
  const source=modelRegistry.get(film.modelId)!;
  const record=Object.fromEntries(Object.entries(film.parameters).map(([k,v])=>[k,v.current]));
  const long=[...new Set(points.map(p=>p.wavelength))].sort((a,b)=>b-a);
  const initialN=median(long.slice(0,Math.max(1,Math.ceil(long.length/3))).map(w=>source.calculate(w,record).n));
  film.modelId='cauchy';film.parameters=modelRegistry.createParameterSet('cauchy');
  film.parameters.k0.current=0;
  const vars=[{id:'d',name:'d',value:film.thickness,min:film.thicknessFit?film.thicknessMin:film.thickness,max:film.thicknessFit?film.thicknessMax:film.thickness},
   {id:'A',name:'A',value:initialN,min:1,max:5.5},{id:'B',name:'B',value:.004,min:0,max:.15},{id:'C',name:'C',value:0,min:-.005,max:.05}];
  const residual=(v:number[])=>{film.thickness=v[0];['A','B','C'].forEach((k,i)=>film.parameters[k].current=v[i+1]);
   return points.flatMap(p=>{const c=calculatePoint(ambient,layers,substrate,p.wavelength,p.aoi);return [c.psiDeg-p.psiExp,circularDifferenceDeg(c.deltaDeg,p.deltaExp)];});};
  const supplied=points.every(p=>(p.psiSigma??0)>0&&(p.deltaSigma??0)>0&&Number.isFinite(p.psiSigma)&&Number.isFinite(p.deltaSigma));
  const fitResidual=options.objective==='ncs'?(v:number[])=>{residual(v);return points.flatMap(p=>{const c=calculatePoint(ambient,layers,substrate,p.wavelength,p.aoi);return measurementResidual(c.psiDeg,c.deltaDeg,p,'ncs');});}:residual;
  const fit=await optimizeBoundedLM(vars,fitResidual,{...(options.objective==='ncs'?{isAngularResidual:()=>false}:{}),maxIterations:80,shouldStop:options.shouldStop,
   residualWeights:options.objective!=='ncs'&&supplied?points.flatMap(p=>[1/p.psiSigma!,1/p.deltaSigma!]):undefined});
  if(options.shouldStop?.())throw new Error('使用者中止擬合');
  if(!fit.converged)throw new Error('Independent k=0 Cauchy fit did not converge');
  const r=residual(fit.finalParams),energies=points.map(p=>1239.841984/p.wavelength),lo=Math.min(...energies),hi=Math.max(...energies),cut=hi-(hi-lo)/3;
  const groups=[...new Set(points.map(p=>p.aoi))],channels:NonNullable<TransparentResidualDiagnostic['channels']>=[];
  for(const aoi of groups)for(const component of ['psi','delta'] as const){
   const rows=points.map((p,i)=>({p,e:energies[i],r:r[2*i+(component==='psi'?0:1)]})).filter(q=>q.p.aoi===aoi).sort((a,b)=>a.e-b.e);
   const hasSigma=rows.every(q=>Number.isFinite(component==='psi'?q.p.psiSigma:q.p.deltaSigma)&&(component==='psi'?q.p.psiSigma!:q.p.deltaSigma!)>0);
   // Local linear contrasts suppress smooth model mismatch without treating it as measurement noise.
   const contrasts=rows.slice(1,-1).flatMap((q,j)=>{const a=rows[j],b=rows[j+2],span=b.e-a.e;if(span<=0)return [];
    const t=(q.e-a.e)/span;return [(q.r-(1-t)*a.r-t*b.r)/Math.sqrt(1+(1-t)**2+t*t)];});
   const center=median(contrasts),mad=1.4826*median(contrasts.map(v=>Math.abs(v-center)));
   const floor=Number.EPSILON*Math.max(1,...rows.map(q=>Math.abs(component==='psi'?q.p.psiExp:q.p.deltaExp)));
   const noise=Math.max(floor,mad),short=rows.filter(q=>q.e>=cut);
   if(short.length<6||(!hasSigma&&contrasts.length<6))continue;
   const z=short.map(q=>q.r/(hasSigma?(component==='psi'?q.p.psiSigma!:q.p.deltaSigma!):noise));
   const rmsSigma=Math.sqrt(z.reduce((s,v)=>s+v*v,0)/z.length),thresholdZ=Math.sqrt(2*Math.log(2*groups.length*2*points.length/.01));
   let run=0,sum=0,sign=0,longestRun=0,runZ=0;
   for(const value of z){const next=Math.sign(value);if(next!==sign){run=0;sum=0;sign=next;}run++;sum+=value;longestRun=Math.max(longestRun,run);
    if(run>=4)runZ=Math.max(runZ,Math.abs(sum)/Math.sqrt(run));}
   channels.push({aoi,component,noiseMethod:hasSigma?'provided-sigma':'local-linear-contrast-MAD',noiseDeg:hasSigma?median(rows.map(q=>component==='psi'?q.p.psiSigma!:q.p.deltaSigma!)):noise,
    rmsSigma,longestRun,runZ,thresholdZ,systematic:rmsSigma>2&&runZ>thresholdZ});
  }
  const rejected=channels.some(c=>c.systematic),status=!channels.length?'insufficient':rejected?'rejected':'consistent';
  diagnostic={status,noiseMethod:[...new Set(channels.map(c=>c.noiseMethod))].join('+')||'insufficient',shortEnergyRangeEv:[cut,hi],channels,
   reason:status==='insufficient'?'短波端資料不足，無法檢驗透明假設':rejected?'k=0 Cauchy 擬合在短波端有超出雜訊的同號連續殘差，透明假設不成立':'k=0 Cauchy 擬合的短波端殘差未達系統性警示門檻；不代表證明無吸收'};
 }catch(error){if(options.shouldStop?.())throw error;diagnostic={status:'unavailable',noiseMethod:'unavailable',reason:String(error)};}
 return {transparent_shortcut_used:false,transparent_shortcut_reason:'未使用透明捷徑；保留完整模型搜尋。'+diagnostic.reason,transparentResidualDiagnostic:diagnostic};
}
