import {solveLeastSquaresQr} from '../fitting/robustLeastSquares';
import {cubicKnotVector} from './cubicSpline';
import type {ModelDefinition} from '../types/ellipsometry';
import {HC_EV_NM,dielectricToRefractiveIndex} from './base';
import {cubicBasis} from './cubicSpline';
import {kkBasisAtEnergy} from './kkBspline';

export const MANUAL_BSPLINE_ID='automatic_epsilon_bspline';
export function manualEnergyGrid(min:number,max:number,resolution=.3) {
 if(![min,max,resolution].every(Number.isFinite)||!(min>0&&max>min&&resolution>0))throw new Error('B-spline 需要有效能量範圍與正解析度 (eV)');
 const count=Math.max(4,Math.ceil((max-min)/resolution)+1);
 if(count+10>512)throw new Error('B-spline 控制點超過512個，請提高解析度 (eV)；不會自動降低解析度');
 const step=(max-min)/(count-1),low=Math.min(step,min/6);
 return {core:Array.from({length:count},(_,i)=>i===count-1?max:min+i*step),grid:[...Array.from({length:5},(_,i)=>min-(5-i)*low),...Array.from({length:count},(_,i)=>i===count-1?max:min+i*step),...Array.from({length:5},(_,i)=>max+(i+1)*step)],step};
}
export function manualGrid(p:Record<string,number>) {
 const count=p._count;
 if(!Number.isInteger(count)||count<14||count>512)throw new Error('Automatic ε B-spline 控制點數無效');
 const grid=Array.from({length:count},(_,i)=>p['_E'+i]);
 if(grid.some((v,i)=>!Number.isFinite(v)||v<=0||i>0&&v<=grid[i-1]))throw new Error('Automatic ε B-spline 能量節點須正且嚴格遞增');
 return grid;
}
const cache=new Map<string,Map<number,{real:number[];imaginary:number[]}>>();
export function manualBasis(w:number,p:Record<string,number>) {
 if(!Number.isFinite(w)||w<=0)throw new Error('B-spline 波長無效');
 const grid=manualGrid(p),key=(p._kk?'kk':'independent')+JSON.stringify(grid);let rows=cache.get(key);
 if(!rows){if(cache.size>=8)cache.delete(cache.keys().next().value!);rows=new Map();cache.set(key,rows);}
 let row=rows.get(w);if(!row){const E=HC_EV_NM/w;row=p._kk?kkBasisAtEnergy(E,grid):{real:cubicBasis(E,grid),imaginary:cubicBasis(E,grid)};rows.set(w,row);}
 return row;
}
const transparentMasks=new WeakMap<object,boolean[]>();
export function transparentMask(p:Record<string,number>) {
 let mask=transparentMasks.get(p);if(mask)return mask;
 mask=Array(p._count).fill(false);
 if(p._transparentMin>0&&p._transparentMax>=p._transparentMin){const t=cubicKnotVector(manualGrid(p)),lo=HC_EV_NM/p._transparentMax,hi=HC_EV_NM/p._transparentMin;mask=mask.map((_,i)=>t[i]<hi&&t[i+4]>lo);}
 transparentMasks.set(p,mask);return mask;
}
export function manualEpsilon(w:number,p:Record<string,number>,basis=manualBasis(w,p)) {
 const E=HC_EV_NM/w,n=p._count,transparent=transparentMask(p);let eps1=p._kk?p.eps_inf:0,eps2=0;
 for(let i=0;i<n;i++) {
  const v=p['e2_'+i]??0;
  if(!Number.isFinite(v)||(p._forcePositive!==0&&v<0)||((i<2||i>=n-2)&&v!==0))throw new Error('ε2 係數須非負，兩端各兩個tie-off固定0');
  if(transparent[i]&&v!==0)throw new Error('透明區重疊的 ε2 係數須固定0');
  eps2+=v*basis.imaginary[i];eps1+=(p._kk?v:p['e1_'+i]??0)*basis.real[i];
 }
 if(p._kk) {
  if(!(p.eps_inf>=.01&&p.ir_A>=0&&(p._revision>=3||p.uv_A>=0&&p._uvEnergy>p['_E'+(n-1)])))throw new Error('ε／KK 的背景/帶外極點無效');
  eps1+=(p._revision>=3?0:p.uv_A/(p._uvEnergy**2-E**2))-p.ir_A/E**2;
 }
 if(![eps1,eps2].every(Number.isFinite))throw new Error('B-spline 介電函數非有限值');
 return {eps1,eps2};
}
const supportRanges=new WeakMap<object,{r0:number;r1:number;i0:number;i1:number}>();
/** Half-open index ranges [r0,r1) / [i0,i1) outside which the real / imaginary basis entries are exactly zero (cached rows are never mutated). */
function basisSupport(basis:{real:number[];imaginary:number[]}) {
 let s=supportRanges.get(basis);if(s)return s;
 const first=(a:number[])=>{let i=0;while(i<a.length&&a[i]===0)i++;return i;},last=(a:number[])=>{let i=a.length;while(i>0&&a[i-1]===0)i--;return i;};
 s={r0:first(basis.real),r1:last(basis.real),i0:first(basis.imaginary),i1:last(basis.imaginary)};supportRanges.set(basis,s);return s;
}
/**
 * manualEpsilon for one fixed coefficient set evaluated at many wavelengths: the coefficient checks and the string-keyed
 * lookups happen once (on first use, same errors in the same order), and only basis entries that can be nonzero are summed
 * (the skipped terms are products with an exact zero, which leave the running sums unchanged). Same result as manualEpsilon.
 */
export function manualEpsilonPlan(p:Record<string,number>) {
 let e2:Float64Array|undefined,e1:Float64Array|undefined,fallback=false;
 const prepare=()=>{
  const n=p._count,transparent=transparentMask(p);e2=new Float64Array(n);e1=new Float64Array(n);
  for(let i=0;i<n;i++) {
   const v=p['e2_'+i]??0;
   if(!Number.isFinite(v)||(p._forcePositive!==0&&v<0)||((i<2||i>=n-2)&&v!==0))throw new Error('ε2 係數須非負，兩端各兩個tie-off固定0');
   if(transparent[i]&&v!==0)throw new Error('透明區重疊的 ε2 係數須固定0');
   e2[i]=v;
   if(!p._kk){const u=p['e1_'+i]??0;if(!Number.isFinite(u))fallback=true;e1[i]=u;}
  }
  if(p._kk&&!(p.eps_inf>=.01&&p.ir_A>=0&&(p._revision>=3||p.uv_A>=0&&p._uvEnergy>p['_E'+(n-1)])))throw new Error('ε／KK 的背景/帶外極點無效');
 };
 return {at(w:number,basis:{real:number[];imaginary:number[]}) {
  if(!e2)prepare();
  if(fallback)return manualEpsilon(w,p,basis);
  const E=HC_EV_NM/w,a=e2!,b=e1!,sp=basisSupport(basis),re=basis.real,im=basis.imaginary;let eps1=p._kk?p.eps_inf:0,eps2=0;
  for(let i=sp.i0;i<sp.i1;i++)eps2+=a[i]*im[i];
  if(p._kk){for(let i=sp.r0;i<sp.r1;i++)eps1+=a[i]*re[i];}else{for(let i=sp.r0;i<sp.r1;i++)eps1+=b[i]*re[i];}
  if(p._kk)eps1+=(p._revision>=3?0:p.uv_A/(p._uvEnergy**2-E**2))-p.ir_A/E**2;
  if(![eps1,eps2].every(Number.isFinite))throw new Error('B-spline 介電函數非有限值');
  return {eps1,eps2};
 }};
}
export const ManualBsplineModel:ModelDefinition={id:MANUAL_BSPLINE_ID,name:'B-spline（手冊方法，ε／KK）',type:'custom',description:'Automatic internal cubic dielectric spline; resolution controls energy-uniform nodes; no smoothing penalty.',reference:'CompleteEASE v3.65 §7.5 pp161–165',equation:'ε2=Σ c B; ε1=ε∞+KK(ε2)−IR/E², or independent ε1 spline',parameters:[],version:'manual-3c',fitSupported:false,isVerified:false,validRange:{minWavelengthNm:1,maxWavelengthNm:1e7},calculateEpsilon:manualEpsilon,calculate:(w,p)=>{const e=manualEpsilon(w,p);const nk=dielectricToRefractiveIndex(e.eps1,e.eps2);return {...nk,k:e.eps2<0?-nk.k:nk.k};},calculateN:(w,p)=>ManualBsplineModel.calculate(w,p).n,calculateK:(w,p)=>ManualBsplineModel.calculate(w,p).k};

/** Projection is initialization only. No reference n/k enters any measured-data residual. */
export function projectManualSeed(data:{wavelength:number;n:number;k:number}[],p:Record<string,number>,matchReal=true,reuseE2?:Record<string,number>) {
 const grid=manualGrid(p),A=data.map(q=>cubicBasis(HC_EV_NM/q.wavelength,grid)),target=data.map(q=>2*q.n*q.k),c=grid.map(()=>0),r=[...target];
 if(!reuseE2)for(let sweep=0;sweep<2000;sweep++){
  let change=0;
  for(let j=2;j<grid.length-2;j++){if(transparentMask(p)[j])continue;const norm=A.reduce((s,row)=>s+row[j]**2,0);if(norm===0)continue;const next=Math.min(100,Math.max(p._forcePositive===0?-100:0,c[j]+A.reduce((s,row,i)=>s+row[j]*r[i],0)/norm)),delta=next-c[j];c[j]=next;change=Math.max(change,Math.abs(delta));A.forEach((row,i)=>r[i]-=delta*row[j]);}
  if(change<1e-10)break;
 }
 const result={...p};c.forEach((v,i)=>result['e2_'+i]=transparentMask(p)[i]?0:reuseE2?.['e2_'+i]??v);
 if(!matchReal)return result;
 if(!p._kk) {
  const active=grid.map((_,i)=>i).filter(j=>A.some(row=>row[j]!==0)),target=data.map(q=>q.n*q.n-q.k*q.k),matrix=A.map(row=>active.map(j=>row[j]));
  while(matrix.length<active.length){matrix.push(active.map(()=>0));target.push(0);}
  const solved=solveLeastSquaresQr(matrix,target);grid.forEach((_,i)=>result['e1_'+i]=0);active.forEach((j,i)=>result['e1_'+j]=Math.max(-100,Math.min(100,solved.solution[i])));return result;
 }
 const base=data.map(q=>manualEpsilon(q.wavelength,{...result,eps_inf:.01,uv_A:0,ir_A:0}).eps1-.01),uv=p._uvEnergy;
 const B=data.map(q=>{const E=HC_EV_NM/q.wavelength;return p._revision>=3?[1,0,-1/(E*E)]:[1,1/(uv*uv-E*E),-1/(E*E)];});
 const values=[2,0,0],lower=[.01,0,0],upper=[30,30*uv*uv,30*p._dataEmin**2],res=data.map((q,i)=>q.n*q.n-q.k*q.k-base[i]-2);
 for(let sweep=0;sweep<2000;sweep++){let change=0;for(let j=0;j<3;j++){const norm=B.reduce((s,row)=>s+row[j]**2,0);if(!norm)continue;const next=Math.max(lower[j],Math.min(upper[j],values[j]+B.reduce((s,row,i)=>s+row[j]*res[i],0)/norm)),delta=next-values[j];values[j]=next;change=Math.max(change,Math.abs(delta));B.forEach((row,i)=>res[i]-=delta*row[j]);}if(change<1e-10)break;}
 [result.eps_inf,result.uv_A,result.ir_A]=values;return result;
}
