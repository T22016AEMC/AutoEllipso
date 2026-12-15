import type {EllipsometryDataPoint,FittingConfig} from '../types/ellipsometry';
import {circularDifferenceDeg,computeResidualMetrics,residualWeights,countFittedParameters} from './residual';
export {countFittedParameters};

export type FitObjective='ncs'|'psiDelta';
export const resolvedObjective=(config:Pick<FittingConfig,'fitObjective'>):FitObjective=>config.fitObjective??'ncs';
export const targetMseUnit=(objective:FitObjective)=>objective==='ncs'?'手冊 MSE（×1000）':'Raw MSE（deg²）';
export function meetsTarget(points:EllipsometryDataPoint[],m:number,objective:FitObjective,target=10,inclusive=false) {
 const value=objective==='ncs'?manualMse(points,m).mse:computeResidualMetrics(points).rawMse;
 return value!==null&&(inclusive?value<=target:value<target);
}
// 暫時換算，階段 3/5 依手冊重新檢討。 Global chord bound, NOT an equivalence:
// ||vE-vG||² <= 4(π/180)²(δΨ²+δΔ²), hence RSS/(3n) <= c * Raw MSE.
// A converted threshold is looser. Apply c also to degree² regularization penalties.
export const DEG2_TO_NCS=8/3*(Math.PI/180)**2;
export function ncs(psi:number,delta:number):number[] {
 const p=2*psi*Math.PI/180,d=delta*Math.PI/180;
 return [Math.cos(p),Math.sin(p)*Math.cos(d),Math.sin(p)*Math.sin(d)];
}
export function measurementResidual(psi:number,delta:number,p:EllipsometryDataPoint,objective:FitObjective):number[] {
 if(objective==='psiDelta')return [psi-p.psiExp,circularDifferenceDeg(delta,p.deltaExp)];
 const e=ncs(p.psiExp,p.deltaExp),g=ncs(psi,delta);return e.map((v,i)=>v-g[i]);
}
export interface ManualMse {n:number;m:number;rss:number;dof:number;mse:number|null}
export function manualMse(points:EllipsometryDataPoint[],m=0):ManualMse {
 const valid=points.filter(p=>p.psiCalc!==undefined&&p.deltaCalc!==undefined);
 const rss=valid.reduce((s,p)=>s+measurementResidual(p.psiCalc!,p.deltaCalc!,p,'ncs').reduce((a,r)=>a+r*r,0),0);
 const n=valid.length,dof=3*n-m;return {n,m,rss,dof,mse:dof>0?1000*Math.sqrt(rss/dof):null};
}
export function bandMse(points:EllipsometryDataPoint[]) {
 return [[190,300],[300,450],[450,900],[900,Infinity]].map(([lo,hi])=>{
  const p=points.filter(p=>lo===900?p.wavelength>900:p.wavelength>=lo&&(hi===900?p.wavelength<=hi:p.wavelength<hi));
  return {range:hi===Infinity?'>900':`${lo}–${hi}`,label:'分波段，未扣自由度',...manualMse(p)};
 });
}
export function objectiveWeights(points:EllipsometryDataPoint[],config:FittingConfig,objective:FitObjective) {
 return objective==='ncs'?{weights:Array(3*points.length).fill(1) as number[],mode:'uniform' as const}:residualWeights(points,config);
}
/** Preserve Raw degree² diagnostics. Only optimization/comparison/statistical fields change units. */
export function objectiveMetrics(points:EllipsometryDataPoint[],weighting:FittingConfig['fitWeighting']='uniform',psi=1,delta=1,m=0,objective:FitObjective='psiDelta') {
 const legacy=computeResidualMetrics(points,objective==='ncs'?'uniform':weighting,objective==='ncs'?1:psi,objective==='ncs'?1:delta,m);
 if(objective==='psiDelta')return legacy;
 const q=manualMse(points,m),obs=3*q.n,cost=q.rss/Math.max(1,obs),dof=Math.max(1,q.dof);
 return {...legacy,weightedMse:cost,weightedRmse:Math.sqrt(cost),chiSquare:q.rss,dof,underdetermined:q.dof<=0,
  mseWoollam:Math.sqrt(q.rss/dof),reducedChiSquare:q.rss/dof,weightingMode:'uniform' as const,
  weightingWarning:'NCS 目標不使用 σ、點權重或 Ψ/Δ 權重',
  aic:obs?obs*Math.log(Math.max(1e-12,q.rss)/obs)+2*m:undefined,
  bic:obs?obs*Math.log(Math.max(1e-12,q.rss)/obs)+m*Math.log(obs):undefined};
}
