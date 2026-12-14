// Free-form comparison on demand: legacy-path Automatic result -> button -> compute.worker "free-form" op -> merged result; cancel; refusal.
import assert from 'node:assert/strict';
import {renderToStaticMarkup} from 'react-dom/server';
import {createElement} from 'react';
import {fixture} from './stage4_5c-support';
import {runAutomatedEllipsometryFit} from '../src/fitting/autoWorkflow';
import {OpticalModelComparisonPanel} from '../src/components/OpticalModelComparisonPanel';
import {freeFormComparisonAvailable} from '../src/fitting/fitPresentation';
import {createMultiAoiSiO2OnSiProject} from '../src/data/defaultProjects';
const sent:any[]=[];
(globalThis as any).self={postMessage:(m:any)=>sent.push(m),close(){}};
await import('../src/workers/compute.worker');
const scope=(globalThis as any).self as {onmessage:(e:{data:unknown})=>void};
const f=fixture('T0'),config={...f.project.fittingConfig,bsplineMethod:'legacy' as const};
const out:any=await runAutomatedEllipsometryFit({ambient:f.project.ambient,layers:f.project.layers,substrate:f.project.substrate,points:f.points,config,targetModelId:'gaussian',selectedAois:[65,70,75]});
const project:any={...createMultiAoiSiO2OnSiProject(),ambient:f.project.ambient,layers:out.updatedLayers,substrate:out.updatedSubstrate,fittingConfig:config,
  experimentData:{...f.project.experimentData,points:out.updatedPoints},fittingResult:out.fittingResult,mainResultSource:'physical',automaticFit:{execution:out.fittingResult.execution,result:out.fittingResult}};
const checks:string[]=[];
const waitFor=(pred:()=>boolean,ms=600000)=>new Promise<void>((res,rej)=>{const t0=Date.now();const i=setInterval(()=>{if(pred()){clearInterval(i);res();}else if(Date.now()-t0>ms){clearInterval(i);rej(new Error('timeout'));}},50);});
// 1. UI: before computing, the button is offered; the Automatic result has no ladder yet.
assert.equal(freeFormComparisonAvailable(out.fittingResult),true);assert.ok(out.fittingResult.freeFormComparisonContext);assert.equal(out.fittingResult.freeFormRefinement.ladderV2,undefined);assert.equal(out.fittingResult.freeFormRefinement.physicalSeeded,undefined);
let html=renderToStaticMarkup(createElement(OpticalModelComparisonPanel,{result:out.fittingResult,freeForm:{onCompute:()=>{}}}));
assert.ok(html.includes('計算 free-form 對照'));assert.ok(!html.includes('取消計算'));
html=renderToStaticMarkup(createElement(OpticalModelComparisonPanel,{result:out.fittingResult,freeForm:{busy:true,message:'x',onCancel:()=>{}}}));assert.ok(html.includes('取消計算'));checks.push('button shown before compute (legacy result), cancel shown while busy');
// manual-path result (and results that already carry a ladder) never show the button
const manual=JSON.parse(JSON.stringify(out.fittingResult));delete manual.freeFormComparisonContext;assert.ok(!renderToStaticMarkup(createElement(OpticalModelComparisonPanel,{result:manual})).includes('計算 free-form 對照'));checks.push('no button without context (manual-method results / old files)');
// 2. Worker operation
sent.length=0;scope.onmessage({data:{type:'start',protocol:1,jobId:'j1',revision:1,operation:'free-form',project}});
await waitFor(()=>sent.some(m=>m.jobId==='j1'&&['result','error','cancelled'].includes(m.type)));
const end=sent.find(m=>m.jobId==='j1'&&['result','error','cancelled'].includes(m.type));assert.equal(end.type,'result',JSON.stringify(end));
const done=end.result.project.fittingResult;assert.ok(done.freeFormRefinement.ladderV2);assert.ok(done.freeFormRefinement.physicalSeeded);assert.equal(freeFormComparisonAvailable(done),false);
assert.equal(end.result.project.automaticFit.result,done);assert.ok(sent.filter(m=>m.type==='progress').length>0);
html=renderToStaticMarkup(createElement(OpticalModelComparisonPanel,{result:done,freeForm:{onCompute:()=>{}}}));assert.ok(!html.includes('計算 free-form 對照'));assert.ok(html.includes(done.freeFormOrigin));
assert.equal(project.fittingResult.freeFormRefinement.ladderV2,undefined);checks.push('worker free-form op: result merged, ladder+physical_seeded present, button gone, panel shows origin, input project untouched');
// 3. Cancellation
sent.length=0;scope.onmessage({data:{type:'start',protocol:1,jobId:'j2',revision:2,operation:'free-form',project}});
setTimeout(()=>scope.onmessage({data:{type:'cancel',jobId:'j2'}}),300);
await waitFor(()=>sent.some(m=>m.jobId==='j2'&&['result','error','cancelled'].includes(m.type)),600000);
const end2=sent.find(m=>m.jobId==='j2'&&['result','error','cancelled'].includes(m.type));assert.equal(end2.type,'cancelled');checks.push('cancel → worker answers cancelled, no result published');
// 4. Manual-method result refuses
const m2=structuredClone(project);delete m2.fittingResult.freeFormComparisonContext;sent.length=0;scope.onmessage({data:{type:'start',protocol:1,jobId:'j3',revision:3,operation:'free-form',project:m2}});
await waitFor(()=>sent.some(m=>m.jobId==='j3'&&['result','error','cancelled'].includes(m.type)));assert.equal(sent.find(m=>m.jobId==='j3'&&m.type!=='started').type,'error');checks.push('result without context → error (no silent no-op)');
console.log(JSON.stringify({passed:checks.length,checks}));
process.exit(0);
