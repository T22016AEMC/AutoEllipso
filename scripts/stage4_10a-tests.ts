import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {Worker as NodeWorker} from 'node:worker_threads';
import {build} from 'esbuild';
import {createSiO2OnSiProject} from '../src/data/defaultProjects';
import {calculatePoint,calculateSpectrum,evaluateLayerOpticalConstants,evaluateSubstrateOpticalConstants} from '../src/solver/calculator';
import {expandSubstrateOxide,withSubstrateOxide,describeSubstrateOxide} from '../src/solver/substrateOxide';
import {getOxideMaterial,DEFAULT_OXIDE_MATERIAL} from '../src/optics/oxideMaterials';
import {SIO2_FRANTA_DATA} from '../src/optics/sio2FrantaData';
import {getSiliconOpticalConstants} from '../src/optics/materials';
import {HC_EV_NM} from '../src/models/base';
import {Complex} from '../src/optics/complex';
import {solveEllipsometryTMM} from '../src/solver/transferMatrix';
import {refineFreeForm} from '../src/fitting/freeFormRefine';
import {opticalConstantsCsv,exportProjectJson,importProjectJson,exportFittedParametersJson} from '../src/data/export';
import {createValidationReport} from '../src/data/validationReport';
import {ComputationClient} from '../src/workers/client';

mkdirSync('.qa/stage4_10a',{recursive:true});
const results:{name:string;passed:boolean;detail?:string}[]=[];
async function test(name:string,fn:()=>unknown){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,detail:String(e)});}}
const near=(a:number,b:number,tol=1e-9)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<=tol,`${a} != ${b}`);
const p=createSiO2OnSiProject(),oxide=getOxideMaterial(DEFAULT_OXIDE_MATERIAL);
const points=[190,200,210,450,600,900].flatMap(wavelength=>[65,70,75].map(aoi=>({id:`${wavelength}-${aoi}`,wavelength,aoi,psiExp:0,deltaExp:0,psiSigma:.03,deltaSigma:.03})));
const states=(w:number)=>p.layers.map(l=>({thicknessNm:l.thickness,N:evaluateLayerOpticalConstants(l,w)}));

await test('Si-final baseline is bitwise unchanged at 711 wavelengths',()=>{
 assert.deepEqual(Array.from({length:711},(_,i)=>getSiliconOpticalConstants(190+i)),JSON.parse(readFileSync('.qa/stage4_10a/si-before.json','utf8')));
});
await test('3704 source knots and all interval midpoints produce finite epsilon/n/k',()=>{
 assert.equal(SIO2_FRANTA_DATA.length,3704);
 for(let i=0;i<SIO2_FRANTA_DATA.length;i++) {
  const row=SIO2_FRANTA_DATA[i],v=oxide.calculate(HC_EV_NM/row[0]);
  assert.ok(Object.values(v).every(Number.isFinite));near(v.eps1!,row[1],1e-10*Math.max(1,Math.abs(row[1])));near(v.eps2!,row[2],1e-10*Math.max(1,Math.abs(row[2])));
  if(i){const prev=SIO2_FRANTA_DATA[i-1],mid=oxide.calculate(HC_EV_NM/((prev[0]+row[0])/2));assert.ok(Object.values(mid).every(Number.isFinite));
   for(const c of [1,2] as const){const e=c===1?mid.eps1!:mid.eps2!;assert.ok(e>=Math.min(prev[c],row[c])-1e-10&&e<=Math.max(prev[c],row[c])+1e-10);}}
 }
});
await test('Absent, disabled and zero oxide preserve exact point results and state identity',()=>{
 for(const point of points){const base=calculatePoint(p.ambient,p.layers,p.substrate,point.wavelength,point.aoi);
  for(const substrate of [p.substrate,withSubstrateOxide(p.substrate,0),withSubstrateOxide(p.substrate,2,false)]){
   const before=states(point.wavelength);assert.equal(expandSubstrateOxide(before,substrate,point.wavelength),before);
   assert.deepEqual(calculatePoint(p.ambient,p.layers,substrate,point.wavelength,point.aoi),base);
  }}
});
await test('1/2/3 nm match independently appended TMM; original user layers stay unchanged',()=>{
 const before=JSON.stringify(p.layers);
 for(const thickness of [1,2,3])for(const point of points){const {wavelength:w,aoi}=point,s=withSubstrateOxide(p.substrate,thickness),o=oxide.calculate(w);
  const independent=solveEllipsometryTMM(new Complex(p.ambient.n,p.ambient.k),[...states(w),{thicknessNm:thickness,N:new Complex(o.n,o.k)}],evaluateSubstrateOpticalConstants(p.substrate,w),w,aoi);
  assert.deepEqual(calculatePoint(p.ambient,p.layers,s,w,aoi),independent);
 }
 assert.equal(JSON.stringify(p.layers),before);
});
const refinement=async(substrate:typeof p.substrate)=>{
 const data=calculateSpectrum(p.ambient,p.layers,substrate,points).map(q=>({...q,psiExp:q.psiCalc!,deltaExp:q.deltaCalc!}));
 return refineFreeForm({ambient:p.ambient,layers:p.layers,substrate,primaryLayerIndex:0,points:data,config:p.fittingConfig,ladderSetting:{count:4,scale:1}});
};
await test('Free-form absent/disabled/zero preserves exact numerical outputs',async()=>{
 const base=await refinement(p.substrate);
 for(const s of [withSubstrateOxide(p.substrate,0),withSubstrateOxide(p.substrate,2,false)]){
  const out=await refinement(s);
  for(const key of ['curve','metrics','initialMetrics','coefficientBounds','model'] as const)assert.deepEqual(out[key],base[key]);
  const {elapsedMs:_outTime,...outStatistics}=out.statistics;
  const {elapsedMs:_baseTime,...baseStatistics}=base.statistics;
  assert.deepEqual(outStatistics,baseStatistics);
  assert.deepEqual(out.result,base.result);
 }
});
await test('Free-form 1/2/3 nm residual objective agrees with point/TMM forward calculations',async()=>{
 for(const thickness of [1,2,3]) {
  const substrate=withSubstrateOxide(p.substrate,thickness),out=await refinement(substrate);
  const data=calculateSpectrum(p.ambient,p.layers,substrate,points).map(q=>({...q,psiExp:q.psiCalc!,deltaExp:q.deltaCalc!}));
  let sum=0;for(const pt of data){const c=calculatePoint(p.ambient,out.model.layers,substrate,pt.wavelength,pt.aoi);
   const d=((c.deltaDeg-pt.deltaExp+540)%360)-180;sum+=(c.psiDeg-pt.psiExp)**2+d*d;}
  near(out.metrics.rawMse,sum/(2*data.length),1e-12);near(out.result.finalRawMse,out.metrics.rawMse,1e-10);
  assert.equal(out.model.layers.length,p.layers.length);assert.equal(out.model.primaryLayerIndex,0);assert.equal(out.substrateOxide.thicknessNm,thickness);
 }
});
await test('Material/expansion/calculator/refinement reject invalid ranges without fallback',async()=>{
 for(const w of [NaN,Infinity,24.797-1e-8,125141+1e-8]) {
  assert.throws(()=>oxide.calculate(w),/wavelength .* outside supported range/);
  assert.throws(()=>expandSubstrateOxide([],withSubstrateOxide(p.substrate),w),/wavelength .* outside supported range/);
 }
 for(const w of [190,210,900,24.797,125141])assert.ok(Object.values(oxide.calculate(w)).every(Number.isFinite));
 for(const w of [180,7000]) {
  assert.throws(()=>calculatePoint(p.ambient,p.layers,withSubstrateOxide(p.substrate),w,70),/Si-final wavelength .* outside supported range/);
  await assert.rejects(()=>refineFreeForm({ambient:p.ambient,layers:p.layers,substrate:withSubstrateOxide(p.substrate),primaryLayerIndex:0,points:[{...points[0],wavelength:w},{...points[0],wavelength:w+1}],config:p.fittingConfig,ladderSetting:{count:4,scale:1}}),/Si-final wavelength .* outside supported range/);
 }
 assert.throws(()=>withSubstrateOxide(p.substrate,-1),/Invalid substrate oxide thickness/);
 assert.throws(()=>withSubstrateOxide(p.substrate,2,true,'missing'),/Unknown substrate oxide material/);
});
await test('Legacy CSV stays exact; metadata appends after existing columns with quoted provenance',()=>{
 const q=[{wavelength:200,n:1.5,k:0,freeFormOrigin:'ladder' as const}],info=describeSubstrateOxide(withSubstrateOxide(p.substrate));
 const old=opticalConstantsCsv(q,'free_form'),next=opticalConstantsCsv(q,'free_form',info);
 assert.equal(old.split('\n')[0],'Wavelength,n,k,k_sigma,flag,source,free_form_origin');
 assert.ok(next.split('\n')[0].startsWith(old.split('\n')[0]+',substrate_oxide_enabled,'));
 assert.ok(next.split('\n')[1].startsWith(old.split('\n')[1]+','));assert.ok(next.includes('Franta et al.'));assert.ok(next.includes('CC0 1.0 Universal'));
 assert.ok(opticalConstantsCsv(q,'physical',describeSubstrateOxide(p.substrate)).includes('"false","0"'));
});
await test('Project JSON and fitted-parameter export preserve oxide and source',async()=>{
 const configured={...p,substrate:withSubstrateOxide(p.substrate)};
 const blobs:Blob[]=[];
 const oldDocument=globalThis.document,oldCreate=URL.createObjectURL,oldRevoke=URL.revokeObjectURL;
 (globalThis as any).document={createElement:()=>({click(){}}),body:{appendChild(){},removeChild(){}}};
 URL.createObjectURL=(blob:Blob)=>{blobs.push(blob);return 'blob:test';};URL.revokeObjectURL=()=>{};
 try{exportProjectJson(configured);const restored=importProjectJson(await blobs.at(-1)!.text());assert.deepEqual(restored.substrate.oxide,configured.substrate.oxide);
  exportFittedParametersJson(configured);const fit=JSON.parse(await blobs.at(-1)!.text());assert.deepEqual(fit.substrate.oxide,configured.substrate.oxide);assert.equal(fit.substrateOxide.reference,oxide.reference);
 }finally{globalThis.document=oldDocument;URL.createObjectURL=oldCreate;URL.revokeObjectURL=oldRevoke;}
 const report=createValidationReport(configured);assert.equal(report.substrateOxide.enabled,true);assert.equal(report.substrateOxide.thicknessNm,2);assert.equal(report.substrateOxide.reference,oxide.reference);
});
await test('Real worker protocol structured clone, forward, local result and errors retain oxide',async()=>{
 await build({entryPoints:['src/workers/compute.worker.ts'],outfile:'.qa/stage4_10a/compute.mjs',bundle:true,format:'esm',platform:'browser',logLevel:'silent'});
 // A browser worker's self is the global object, including typed-array constructors.
 writeFileSync('.qa/stage4_10a/node-worker.mjs',`import {parentPort} from 'node:worker_threads';globalThis.self=globalThis;self.postMessage=v=>parentPort.postMessage(v);self.close=()=>process.exit(0);await import('./compute.mjs');parentPort.on('message',data=>self.onmessage({data}));`);
 class Bridge {
  thread=new NodeWorker(new URL('../.qa/stage4_10a/node-worker.mjs',import.meta.url));
  onmessage:any;onerror:any;onmessageerror:any;
  constructor(){this.thread.on('message',data=>this.onmessage?.({data}));this.thread.on('error',e=>this.onerror?.({message:e.message,preventDefault(){}}));}
  postMessage(v:unknown){this.thread.postMessage(v);}terminate(){void this.thread.terminate();}
 }
 const client=new ComputationClient(()=>new Bridge() as unknown as Worker),configured=structuredClone(p);configured.substrate=withSubstrateOxide(p.substrate);
 configured.experimentData!.points=points;configured.layers.forEach(l=>{l.thicknessFit=false;Object.values(l.parameters).forEach(v=>v.fit=false);});
 const expected=calculateSpectrum(configured.ambient,configured.layers,configured.substrate,points);
 for(const op of ['forward','local'] as const){const out=await client.start(op,configured,1);assert.deepEqual(out.project!.substrate.oxide,configured.substrate.oxide);assert.deepEqual(out.project!.experimentData!.points,expected);
  if(op==='local')assert.equal(out.project!.fittingResult!.substrateOxide!.thicknessNm,2);
 }
 configured.experimentData!.points=[{...points[0],wavelength:180}];await assert.rejects(client.start('forward',configured,2),/Si-final wavelength 180 nm outside supported range/);client.dispose();
});
writeFileSync('.qa/stage4_10a/tests.json',JSON.stringify(results,null,2));
console.log(JSON.stringify({total:results.length,passed:results.filter(q=>q.passed).length,failures:results.filter(q=>!q.passed)},null,2));
if(results.some(q=>!q.passed))process.exitCode=1;
