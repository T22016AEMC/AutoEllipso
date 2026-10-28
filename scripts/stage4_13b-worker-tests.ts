import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Worker} from 'node:worker_threads';
import {build} from 'esbuild';
import {createMultiAoiSiO2OnSiProject} from '../src/data/defaultProjects';
import {importProjectJson} from '../src/data/export';
import type {WorkerResponse,StartMessage} from '../src/workers/protocol';
const dir='.qa/stage4_13b';fs.mkdirSync(dir,{recursive:true});
await build({entryPoints:['src/workers/compute.worker.ts'],outfile:dir+'/worker-compute.mjs',bundle:true,format:'esm',platform:'browser',logLevel:'silent'});
// Same browser-global adapter established by Stage 4.10a (typed array constructors included).
fs.writeFileSync(dir+'/node-worker.mjs',`import {parentPort} from 'node:worker_threads';globalThis.self=globalThis;self.postMessage=v=>parentPort.postMessage(v);self.close=()=>process.exit(0);await import('./worker-compute.mjs');parentPort.on('message',data=>self.onmessage({data}));`);
const worker=new Worker(new URL('../.qa/stage4_13b/node-worker.mjs',import.meta.url)),project=createMultiAoiSiO2OnSiProject();
project.fittingConfig.finalPhysicalModelSelection='gaussian';
const progress:string[]=[];
try {
 const response=await new Promise<Extract<WorkerResponse,{type:'result'}>>((resolve,reject)=>{
  const timer=setTimeout(()=>reject(new Error('Worker test timed out')),360000);
  worker.on('error',e=>{clearTimeout(timer);reject(e);});
  worker.on('message',(message:WorkerResponse)=>{
    if(message.type==='progress'&&'stage' in message.progress)progress.push(message.progress.stage);
    if(message.type==='error'){clearTimeout(timer);reject(new Error(message.error.message));}
    if(message.type==='result'){clearTimeout(timer);resolve(message);}
  });
  worker.postMessage({type:'start',protocol:1,jobId:'genosc-reference',revision:1,operation:'automatic',project} satisfies StartMessage);
 });
 const fitted=response.result.project!,gen=fitted.fittingResult!.genOsc!;
 assert.ok(gen&&gen.mode==='reference'&&gen.curve.length>0);assert.ok(progress.includes('stage_gen_osc'));
 assert.equal(response.result.workflow!.finalThickness,99.9983798485583);
 assert.equal(fitted.fittingResult!.rawMse,0.008640190253529662);
 assert.deepEqual(importProjectJson(JSON.stringify(fitted)).fittingResult!.genOsc,gen);
 assert.deepEqual(fitted.substrate,project.substrate);
 fs.writeFileSync(dir+'/worker.json',JSON.stringify({passed:true,source:gen.source,status:gen.status,progress,thickness:response.result.workflow!.finalThickness,rawMse:fitted.fittingResult!.rawMse},null,2));
 console.log('1/1 real Automatic worker reference DTO / progress / JSON / exact SiO2 baseline');
} finally {await worker.terminate();}
