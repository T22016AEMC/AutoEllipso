import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {createMultiAoiSiO2OnSiProject} from '../src/data/defaultProjects';

// Structural unit test: a no-op optimizer checks orchestration, not fit quality.
const dir='.qa/bspline_diagnosis/unit';fs.mkdirSync(dir,{recursive:true});
const file=path.resolve(dir,'global.mjs');
await build({entryPoints:['src/fitting/manualBspline.ts'],outfile:file,bundle:true,platform:'node',format:'esm',logLevel:'silent',plugins:[{name:'no-op-optimizer',setup(b){
 b.onLoad({filter:/fitting[\\/]optimizer\.ts$/},()=>({contents:`export async function optimizeBoundedLM(v,r,o){globalThis.__calls++;const p=v.map(q=>q.value);r(p);return {finalParams:p,status:'cost',converged:true,iterations:0,numericalDiagnostics:[]};}`,loader:'ts'}));
 b.onLoad({filter:/fitting[\\/]statistics\.ts$/},()=>({contents:'export function safeAutomaticStatistics(){return {available:false};}',loader:'ts'}));
}}]});
const {fitManualPass}=await import(pathToFileURL(file).href),p=createMultiAoiSiO2OnSiProject();
const options={ambient:p.ambient,layers:p.layers,substrate:p.substrate,points:p.experimentData!.points,config:{...p.fittingConfig,fitObjective:'ncs',bsplineResolutionEv:.3,fitWavelengthMin:450,fitWavelengthMax:900},baseline:()=>({n:1.5,k:0}),thicknessNm:100,thicknessBounds:{min:40,max:200},startingRange:{effective:[600,900]},automaticRange:[600,900]};
const run=async(global:boolean,kk=false)=>{(globalThis as any).__calls=0;const result=await fitManualPass({...options,kkOverride:kk,config:{...options.config,bsplineGlobalNk:global}});return{result,calls:(globalThis as any).__calls};};
const local=await run(false),global=await run(true),kk=await run(true,true);
assert.ok(local.result.records.length>1);
assert.equal(global.calls,60*local.calls);
assert.equal(global.result.globalStarts.length,60);
assert.deepEqual(global.result.globalStarts.map((q:any)=>[q.n,q.k]),Array.from({length:20},(_,i)=>[0,.25,.5].map(k=>[1.3+(5-1.3)*i/19,k])).flat());
assert.equal(global.result.metrics.weightedMse,Math.min(...global.result.globalStarts.map((q:any)=>q.cost)));
assert.equal(kk.calls,local.calls);assert.equal(kk.result.globalStarts.length,0);
assert.deepEqual(global.result.records.map((q:any)=>q.wavelengthRangeNm),local.result.records.map((q:any)=>q.wavelengthRangeNm));
console.log('PASS Global OFF retains one expansion; Global ON runs all 60 complete expansions and compares final costs; KK ON does not repeat the global grid.');
