import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {genOscFixture} from './stage4_13b-fixture';
import {genOscEpsilon,uvPoleEpsilon,genOscConstants} from '../src/models/genOsc';
import {LorentzModel} from '../src/models/lorentz';
import {kkReal} from '../src/models/kk';
import {HC_EV_NM} from '../src/models/base';
import {runGenOscReference,genOscParameterCount,coarseGenOscPoints,discloseGenOscComparison,GEN_OSC_CAPACITY_WARNING} from '../src/fitting/genOscWorkflow';
import type {GenOscResult} from '../src/fitting/genOscWorkflow';
import {modelRegistry} from '../src/modelRegistry/registry';
import {opticalConstantsCsv,importProjectJson} from '../src/data/export';
import {createValidationReport} from '../src/data/validationReport';
import {GenOscReferencePanel} from '../src/components/GenOscReferencePanel';
import {defaultOpticalExport} from '../src/fitting/fitPresentation';
import {centralDifferenceJacobian} from '../src/fitting/optimizer';
fs.mkdirSync('.qa/stage4_13b',{recursive:true});
const results:{name:string;passed:boolean;detail?:string}[]=[],recoveries:unknown[]=[];
async function test(name:string,fn:()=>unknown){try{await fn();results.push({name,passed:true});console.log('PASS '+name);}catch(e){results.push({name,passed:false,detail:String(e)});console.log('FAIL '+name+': '+e);}}
await test('Analytic UV pole: independent broadened limit and numerical KK',()=>{
  const Ep=11,E=3,s=.6,pole=uvPoleEpsilon(E,Ep,s);
  let error=Infinity;
  for(const gamma of [.2,.02,.002]){const epsilon=LorentzModel.calculateEpsilon(HC_EV_NM/E,{eps_inf:0,A:s*Ep,E0:Ep,gamma,A2:0,A3:0});const next=Math.abs(epsilon.eps1-pole);assert.ok(next<error);error=next;}
  assert.ok(error<1e-6);
  const eps2=(x:number)=>LorentzModel.calculateEpsilon(HC_EV_NM/x,{eps_inf:0,A:s*Ep,E0:Ep,gamma:.02,A2:0,A3:0}).eps2;
  assert.ok(Math.abs(kkReal(E,eps2,[Ep-.02,Ep,Ep+.02],1e-8)-pole)<1e-5);
  assert.throws(()=>uvPoleEpsilon(E,E,s));
});
await test('All reused kernels satisfy KK, finite values, and passivity',()=>{
  for(const kind of ['gaussian','lorentz','tauc_lorentz','drude'] as const){const state={b0:2,poleEnergyEv:18,poleStrength:0,oscillators:[{kind,amplitude:.8,energyEv:4,widthEv:.5,gapEv:1}]};
    for(const E of [1.8,3.2,5.6]){const actual=genOscEpsilon(HC_EV_NM/E,state);assert.ok(Number.isFinite(actual.eps1)&&actual.eps2>=0);
      const eps2=(x:number)=>genOscEpsilon(HC_EV_NM/x,{...state,poleEnergyEv:Math.max(18,2*x)}).eps2;
      assert.ok(Math.abs(actual.eps1-2-kkReal(E,eps2,[1,3.5,4,4.5],1e-6))<2e-4,kind);}
  }
});
await test('Forward Jacobian is opt-in; central default stays exact',()=>{
  const v=[{id:'x',name:'x',min:0,max:2,value:1}],fn=(p:number[])=>[p[0]**2];
  assert.deepEqual(centralDifferenceJacobian(v,[1],fn),centralDifferenceJacobian(v,[1],fn,()=>false,'central'));
  assert.ok(Math.abs(centralDifferenceJacobian(v,[1],fn,()=>false,'forward')[0][0]-4)<1e-3);
});
let example:GenOscResult;
for(const [name,kind,single,sigma,position,width] of [
 ['transparent','transparent',false,true,.72,.08],['single','single',false,true,.72,.08],
 ['narrow-edge','single',false,false,.94,.03],['broad-single-aoi','single',true,true,.48,.15],
 ['mixed','mixed',false,true,.72,.08],['drude','drude',true,false,.72,.08],['vuv','vuv',false,false,.72,.08]
] as const)await test('Recovery '+name,async()=>{
  const f=genOscFixture(kind,single,sigma,position,width),p=f.project,input={ambient:p.ambient,layers:p.layers,substrate:p.substrate,points:p.experimentData!.points,config:p.fittingConfig,primaryLayerIndex:0,spectrum:f.spectrum,thicknessNm:p.layers[0].thickness};
  const before=structuredClone(input),out=await runGenOscReference(input);assert.deepEqual(input,before);
  fs.writeFileSync(`.qa/stage4_13b/recovery-${name}.json`,JSON.stringify(out,null,2));
  assert.ok(out.selected&&out.curve.length&&out.status!=='failed');
  const peak=(a:{wavelength:number;k:number}[])=>a.reduce((x,y)=>y.k>x.k?y:x),truthPeak=peak(f.truth),fitPeak=peak(out.curve),ratio=fitPeak.k/Math.max(1e-12,truthPeak.k),errorEv=Math.abs(HC_EV_NM/fitPeak.wavelength-HC_EV_NM/truthPeak.wavelength);
  recoveries.push({name,status:out.status,order:out.selected.order,ratio,errorEv,widthEv:f.widthEv,rawMse:out.selected.rawMse,elapsedMs:out.elapsedMs});
  if(kind==='transparent')assert.ok(out.selected.order<=1);
  else {assert.ok(ratio>=.7&&ratio<=1.3,`peak ratio ${ratio}`);assert.ok(errorEv<f.widthEv,`peak error ${errorEv}`);}
  if(kind==='single')assert.ok(out.selected.order<=1,'single-oscillator sample simplifies to one oscillator');
  assert.ok(out.curve.every(q=>[q.n,q.k,q.eps1,q.eps2].every(Number.isFinite)&&q.k>=0&&q.eps2>=0));
  assert.equal(out.selected.parameters,genOscParameterCount(out.selected.variables));
  assert.ok(out.selected.state.oscillators.every(o=>o.amplitude>0),'zero amplitude slots must be removed');
  assert.ok(out.runs.filter(r=>r.phase==='coarse').every(r=>r.initialCentersEv.every(e=>e>=out.energyRangeEv[0]&&e<=out.energyRangeEv[1]||e>out.energyRangeEv[1])));
  if(name==='single')example=out;
});
await test('Seed sequence deterministic, cancellation explicit, source is not user selectable',async()=>{
  const f=genOscFixture('transparent',true,false),p=f.project,input={ambient:p.ambient,layers:p.layers,substrate:p.substrate,points:p.experimentData!.points,config:p.fittingConfig,primaryLayerIndex:0,spectrum:f.spectrum,thicknessNm:p.layers[0].thickness};
  const a=await runGenOscReference(input),b=await runGenOscReference(input);
  assert.deepEqual(a.runs.map(({elapsedMs,...r})=>r),b.runs.map(({elapsedMs,...r})=>r));assert.deepEqual(a.curve,b.curve);
  const cancelled=await runGenOscReference({...input,shouldStop:()=>true});assert.equal(cancelled.status,'cancelled');
  assert.ok(!modelRegistry.getAll().some(m=>m.id==='genosc_reference'));
  const sample=coarseGenOscPoints(p.experimentData!.points);assert.equal(new Set(sample.map(q=>q.wavelength)).size,20);
});
await test('DTO / JSON / validation / CSV suffix / explicit export / comparison UI',()=>{
  assert.ok(example);const p=genOscFixture().project,base={...p.fittingResult,parameters:[]} as import('../src/types/ellipsometry').FittingResult;
  const result={...base,genOsc:example,finalOpticalConstants:example.curve};p.fittingResult=result;
  assert.deepEqual(structuredClone(example),example);assert.deepEqual(importProjectJson(JSON.stringify(p)).fittingResult!.genOsc,example);
  assert.deepEqual(createValidationReport(p).genOsc,example);
  const old=opticalConstantsCsv(example.curve,'physical',undefined,{}),csv=opticalConstantsCsv(example.curve,'genosc',undefined,result,example);
  assert.equal(csv.split('\n')[0],old.split('\n')[0]+',genosc_mode,genosc_source,genosc_status,genosc_order,genosc_bic,genosc_thickness_nm,genosc_warning_code');
  assert.ok(!csv.includes(GEN_OSC_CAPACITY_WARNING));assert.ok(csv.includes('genosc_kk_v1'));
  assert.equal(defaultOpticalExport(result).source,defaultOpticalExport(base).source);
  const html=renderToStaticMarkup(createElement(GenOscReferencePanel,{result}));assert.ok(html.includes('Gen-Osc')&&html.includes('B-spline')&&html.includes('物理模型')&&html.includes('下載'));
  const copy=structuredClone(example);discloseGenOscComparison(copy,{modelId:'drude',parameters:3,rawMse:10,chiSquare:10000,observations:486});assert.ok(copy.warnings.includes(GEN_OSC_CAPACITY_WARNING));
  assert.equal(p.layers[0].modelId,'genosc_reference');
});
fs.writeFileSync('.qa/stage4_13b/tests.json',JSON.stringify({results,recoveries},null,2));
console.log(`${results.filter(r=>r.passed).length}/${results.length}`);if(results.some(r=>!r.passed))process.exitCode=1;
