import assert from 'node:assert/strict';import fs from 'node:fs';
import {modelRegistry} from '../src/modelRegistry/registry';
import {parameterizeGenOsc,genOscOptics,isGenOscParameterization} from '../src/fitting/genOscWorkflow';
import {HC_EV_NM} from '../src/models/base';
import {opticalConstantsCsv,importProjectJson} from '../src/data/export';
import {createSiO2OnSiProject} from '../src/data/defaultProjects';
import {createElement} from 'react';import {renderToStaticMarkup} from 'react-dom/server';
import {GenOscReferencePanel} from '../src/components/GenOscReferencePanel';
const d='.qa/stage4_14';fs.mkdirSync(d,{recursive:true});
const results:{name:string;passed:boolean;detail?:string}[]=[],recoveries:unknown[]=[];
async function test(name:string,fn:()=>unknown){try{await fn();results.push({name,passed:true});console.log('PASS '+name);}catch(e){results.push({name,passed:false,detail:String(e)});console.log('FAIL '+name+' '+e);}}
export function nkFixture(modelId:string,order:number,noise=false) {
 const p=modelRegistry.createParameterSet(modelId),lo=1.4,hi=6.7;
 p.eps_inf.current=2.2;if(p.Eg)p.Eg.current=.7;
 for(let slot=1;slot<=3;slot++){const suffix=slot===1?'':String(slot),active=slot<=order;
  p['A'+suffix].current=active?modelId==='tauc_lorentz'?20/slot:.8/slot:0;
  p['E0'+suffix].current=lo+(hi-lo)*(slot-.5)/order;
  const w=modelId==='gaussian'?'sigma':modelId==='lorentz'?'gamma':'C';p[w+suffix].current=(hi-lo)*.055;
 }
 let seed=414;const u=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return ((seed>>>0)+.5)/4294967296;};
 const spectrum=Array.from({length:101},(_,i)=>{const wavelength=HC_EV_NM/(lo+(hi-lo)*i/100),q=genOscOptics(modelId,p,wavelength);return {wavelength,n:q.n+(noise?(u()-.5)*4e-5:0),k:q.k+(noise?(u()-.5)*Math.min(4e-5,q.k):0)};});
 return {parameters:p,spectrum};
}
let example:Awaited<ReturnType<typeof parameterizeGenOsc>>;
for(const modelId of ['gaussian','lorentz','tauc_lorentz'])for(const order of [1,2,3])for(const noise of [false,true])await test(modelId+' '+order+' noise='+noise,async()=>{
 const f=nkFixture(modelId,order,noise),before=structuredClone(f),out=await parameterizeGenOsc({modelId,spectrum:f.spectrum,bsplineThicknessNm:80,maximum:3});assert.deepEqual(f,before);
 fs.writeFileSync(d+'/unit-'+modelId+'-'+order+'-'+noise+'.json',JSON.stringify(out,null,2));
 const selected=out.candidates.filter(c=>c.converged&&c.order===out.selectedOrder).sort((a,b)=>a.bic-b.bic)[0];
 recoveries.push({modelId,order,noise,selected:out.selectedOrder,fallback:out.fallbackToPeaks,rms:selected?.nkRms,elapsedMs:out.elapsedMs});
 assert.equal(out.status,'converged');assert.equal(out.selectedOrder,order);assert.equal(out.fallbackToPeaks,false);
 assert.ok(selected.nkRms<(noise?8e-5:1e-5),'n/k RMS '+selected.nkRms);
 const centers=(p:typeof f.parameters)=>Array.from({length:order},(_,i)=>p['E0'+(i?i+1:'')].current).sort((a,b)=>a-b);
 const a=centers(out.parameters),b=centers(f.parameters);a.forEach((x,i)=>assert.ok(Math.abs(x-b[i])<.03,'center error '+(x-b[i])));
  const native=(p:typeof f.parameters)=>Array.from({length:order},(_,i)=>{const suffix=i?String(i+1):'',w=modelId==='gaussian'?'sigma':modelId==='lorentz'?'gamma':'C';return {e:p['E0'+suffix].current,a:p['A'+suffix].current,w:p[w+suffix].current};}).sort((a,b)=>a.e-b.e);
  const actual=native(out.parameters),truth=native(f.parameters);actual.forEach((q,i)=>{assert.ok(Math.abs(q.a/truth[i].a-1)<.05,'amplitude recovery');assert.ok(Math.abs(q.w/truth[i].w-1)<.05,'width recovery');});
  if(modelId==='tauc_lorentz')assert.ok(Math.abs(out.parameters.Eg.current-f.parameters.Eg.current)<.03,'bandgap recovery');
 assert.ok(Math.abs(out.parameters.eps_inf.current-f.parameters.eps_inf.current)<.03,'epsilon background recovery');
 assert.ok(out.candidates.every(c=>c.parameterCount===Object.values(c.parameters).filter(p=>p.fit&&p.max>p.min).length));
 assert.ok(out.candidates.every(c=>Object.values(c.parameters).every(p=>p.min===f.parameters[p.id].min&&p.max===f.parameters[p.id].max)));
 if(modelId==='gaussian'&&order===1&&!noise)example=out;
});
await test('Determinism, paired sigma, cancellation and fallback',async()=>{
 const f=nkFixture('gaussian',1),input={modelId:'gaussian',spectrum:f.spectrum,bsplineThicknessNm:80,maximum:1};
 const a=await parameterizeGenOsc(input),b=await parameterizeGenOsc(input);
 const clean=(r:typeof a)=>({...r,elapsedMs:0,candidates:r.candidates.map(c=>({...c,elapsedMs:0}))});assert.deepEqual(clean(a),clean(b));
 const differentThickness=await parameterizeGenOsc({...input,bsplineThicknessNm:120});assert.deepEqual(differentThickness.parameters,a.parameters);assert.deepEqual(differentThickness.curve,a.curve);
 const paired=await parameterizeGenOsc({...input,spectrum:f.spectrum.map(p=>({...p,nSigma:.001,kSigma:.001}))});assert.equal(paired.weightingMode,'paired_sigma');
 const partial=await parameterizeGenOsc({...input,spectrum:f.spectrum.map(p=>({...p,kSigma:.001}))});assert.equal(partial.weightingMode,'uniform');
 const cancelled=await parameterizeGenOsc({...input,shouldStop:()=>true});assert.equal(cancelled.status,'cancelled');assert.ok(cancelled.fallbackToPeaks);
 const bad=await parameterizeGenOsc({...input,spectrum:[]});assert.equal(bad.status,'fallback');assert.ok(bad.fallbackToPeaks&&bad.warnings.length>0);
});
await test('Legacy JSON ignored; new DTO roundtrip; CSV appends n/k; template selection unchanged',()=>{
 assert.ok(example);const p=createSiO2OnSiProject(),result={...p.fittingResult,parameters:[],genOsc:example} as unknown as NonNullable<typeof p.fittingResult>;
 p.fittingResult=result;assert.deepEqual(importProjectJson(JSON.stringify(p)).fittingResult!.genOsc,example);
 assert.ok(renderToStaticMarkup(createElement(GenOscReferencePanel,{result})).includes('Gen-Osc 參數化'));
 const legacy={mode:'reference',source:'genosc_kk_v1',curve:[]} as unknown as typeof example;
 assert.equal(isGenOscParameterization(legacy),false);assert.equal(renderToStaticMarkup(createElement(GenOscReferencePanel,{result:{...result,genOsc:legacy}})),'');
 p.fittingResult={...result,genOsc:legacy};const restored=importProjectJson(JSON.stringify(p));assert.deepEqual(restored.layers,p.layers);assert.deepEqual(restored.substrate,p.substrate);
 const old=opticalConstantsCsv(example.curve),next=opticalConstantsCsv(example.curve,'physical',undefined,undefined,example);
 assert.equal(next.split('\n')[0],old.split('\n')[0]+',genosc_model,genosc_status,genosc_order,genosc_fallback,genosc_n,genosc_k,genosc_warning_code');
 const cells=next.split('\n')[1].split(',');assert.ok(Math.abs(Number(cells.at(-3)!.replaceAll('"',''))-example.curve[0].n)<1e-12);
 assert.equal(opticalConstantsCsv(example.curve,'physical',undefined,undefined,legacy),old);
});
fs.writeFileSync(d+'/unit-tests.json',JSON.stringify({results,recoveries},null,2));console.log(results.filter(r=>r.passed).length+'/'+results.length);if(results.some(r=>!r.passed))process.exitCode=1;
