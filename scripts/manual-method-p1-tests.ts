import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {build} from 'esbuild';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createMultiAoiSiO2OnSiProject} from '../src/data/defaultProjects';
import {createUserProject,projectWithImportedCsv} from '../src/data/userProjects';
import {importProjectJson,exportProjectJson} from '../src/data/export';
import {createValidationReport} from '../src/data/validationReport';
import {captureAutomaticExecution,changedFitInputs,invalidateFit} from '../src/data/fitExecution';
import {automaticStartingRange} from '../src/fitting/automaticRange';
import {defaultOpticalExport} from '../src/fitting/fitPresentation';
import {runAutomatedEllipsometryFit} from '../src/fitting/autoWorkflow';
import {FittingStrategyModal} from '../src/components/FittingStrategyModal';
import {modelRegistry} from '../src/modelRegistry/registry';
import {getOxideMaterial} from '../src/optics/oxideMaterials';

const dir='.qa/manual_method/phase1';fs.mkdirSync(dir,{recursive:true});
const checks:{name:string;passed:boolean;error?:string}[]=[];
async function test(name:string,fn:()=>unknown){try{await fn();checks.push({name,passed:true});console.log('PASS',name);}catch(e){checks.push({name,passed:false,error:String(e)});console.log('FAIL',name,String(e));}}
const project=createMultiAoiSiO2OnSiProject(),data=structuredClone(project.experimentData!);
let baseline:any,current:any;
if(process.argv.includes('--use-case-output')) {
 baseline=JSON.parse(fs.readFileSync(dir+'/sio2-parent.json','utf8'));current=JSON.parse(fs.readFileSync(dir+'/sio2-output.json','utf8'));
} else {
 const root=process.cwd(),file=path.resolve(dir,'unit-parent.mjs');
 await build({entryPoints:['src/fitting/autoWorkflow.ts'],outfile:file,bundle:true,format:'esm',platform:'node',logLevel:'silent',plugins:[{name:'original-146ff37',setup(b){b.onLoad({filter:/[\\/]src[\\/].*\.tsx?$/},a=>({contents:execFileSync('git',['show','146ff378d23824d9adae0fdcb462e2566972b369:'+path.relative(root,a.path).replaceAll('\\','/')],{encoding:'utf8'}),loader:a.path.endsWith('tsx')?'tsx':'ts',resolveDir:path.dirname(a.path)}));}}]});
 const parent=await import(pathToFileURL(file).href),input={ambient:project.ambient,layers:project.layers,substrate:project.substrate,points:data.points,config:project.fittingConfig,targetModelId:'gaussian',selectedAois:data.angles};
 baseline=await parent.runAutomatedEllipsometryFit(input);current=await runAutomatedEllipsometryFit(input);
 fs.writeFileSync(dir+'/unit-parent-output.json',JSON.stringify(baseline));fs.writeFileSync(dir+'/unit-current-output.json',JSON.stringify(current));
}
await test('CSV import uses full data bounds and every measured AOI',()=>{
 assert.equal(createUserProject().fittingConfig.fitWavelengthMin,undefined);assert.equal(createUserProject().fittingConfig.fitWavelengthMax,undefined);
 const p=structuredClone(project);p.fittingConfig.fitWavelengthMin=510;p.fittingConfig.fitWavelengthMax=620;p.fittingConfig.activeFitAois=[data.angles[0]];
 const result=projectWithImportedCsv(p,data);
 assert.equal(result.fittingConfig.fitWavelengthMin,data.wavelengthMin);assert.equal(result.fittingConfig.fitWavelengthMax,data.wavelengthMax);assert.deepEqual(result.fittingConfig.activeFitAois,data.angles);
 assert.equal(p.fittingConfig.fitWavelengthMin,510);
});
await test('Old project JSON keeps all saved fitting settings without adding starting bounds',()=>{
 const p=structuredClone(project);p.fittingConfig.fitWavelengthMin=510;p.fittingConfig.fitWavelengthMax=620;p.fittingConfig.activeFitAois=[data.angles[0]];
 const before=JSON.stringify(p.fittingConfig),restored=importProjectJson(JSON.stringify(p));assert.equal(JSON.stringify(restored.fittingConfig),before);assert.equal(restored.fittingConfig.startingWavelengthMin,undefined);
 const saved=importProjectJson(JSON.stringify({...p,fittingResult:current.fittingResult}));assert.equal(invalidateFit(project,saved),saved);assert.ok(saved.fittingResult);
});
await test('Starting bounds survive project JSON round-trip; blank uses automatic',()=>{
 const p=structuredClone(project);p.fittingConfig.startingWavelengthMin=470;p.fittingConfig.startingWavelengthMax=730;
 const saved=importProjectJson(JSON.stringify(p));assert.equal(saved.fittingConfig.startingWavelengthMin,470);assert.equal(saved.fittingConfig.startingWavelengthMax,730);
 assert.equal(automaticStartingRange(project.fittingConfig,data.points,data.wavelengthMin,data.wavelengthMax).source,'automatic');
 assert.deepEqual(automaticStartingRange(saved.fittingConfig,data.points,data.wavelengthMin,data.wavelengthMax).effective,[470,730]);
});
await test('Invalid, partial, outside and sparse starting ranges reveal automatic fallback',()=>{
 for(const [lo,hi] of [[730,470],[undefined,730],[470,undefined],[-1,730],[470,10000],[500,500.001],[NaN,730]] as const){
  const r=automaticStartingRange({...project.fittingConfig,startingWavelengthMin:lo,startingWavelengthMax:hi},data.points,data.wavelengthMin,data.wavelengthMax);assert.equal(r.source,'fallback');assert.ok(r.warning?.includes('退回自動規則'));
 }
 const tooFewForM1=data.points.filter(p=>p.wavelength>=470&&p.wavelength<=730).slice(0,12);
 assert.equal(automaticStartingRange({...project.fittingConfig,startingWavelengthMin:470,startingWavelengthMax:730},tooFewForM1,data.wavelengthMin,data.wavelengthMax).source,'fallback');
});
await test('Settings UI exposes editable fit/AOI/starting bounds and fallback reason',()=>{
 const html=renderToStaticMarkup(createElement(FittingStrategyModal,{isOpen:true,onClose(){},onUpdateConfig(){},onStartFit(){},isFitting:false,points:data.points,aois:data.angles,config:{...project.fittingConfig,startingWavelengthMin:730,startingWavelengthMax:470}}));
 for(const text of ['擬合最小波長','擬合最大波長','起始最小波長','起始最大波長','擬合 AOI','請選擇膜層透明的波段','已退回自動規則'])assert.ok(html.includes(text),text);
});
await test('Cauchy ignores observations outside a configured starting window; first M1 window uses both endpoints',async()=>{
 async function firstWindow(alterOutside:boolean){const p=structuredClone(project);p.fittingConfig.startingWavelengthMin=470;p.fittingConfig.startingWavelengthMax=730;
  if(alterOutside)p.experimentData!.points.forEach(q=>{if(q.wavelength<470||q.wavelength>730){q.psiExp+=1;q.deltaExp+=2;}});
  let stop=false,first:any;await assert.rejects(()=>runAutomatedEllipsometryFit({ambient:p.ambient,layers:p.layers,substrate:p.substrate,points:p.experimentData!.points,config:p.fittingConfig,targetModelId:'gaussian',selectedAois:data.angles,shouldStop:()=>stop,onProgress:q=>{if(q.stage==='stage2_bspline'){first=q;stop=true;}}}),/中止/);
  assert.match(first.message,/470\.0–730\.0/);return first.currentThickness;
 }
 assert.equal(await firstWindow(false),await firstWindow(true));
});
await test('Automatic spline fallback uses its actual domain while legacy Expert fallback stays unchanged',()=>{
 const p={_knotCount:4,_fitWavelengthMin:410,_fitWavelengthMax:1570,N0:1.4,N1:1.5,N2:1.6,N3:1.7,K0:0,K1:0,K2:0,K3:0};
 assert.equal(modelRegistry.get('bspline')!.calculate(1570,p).n,1.7);
 const {_fitWavelengthMin,_fitWavelengthMax,...legacy}=p;assert.equal(modelRegistry.get('bspline')!.calculate(900,legacy).n,1.7);
});
await test('Tabulated substrate and oxide still reject out-of-table wavelengths',()=>{
 const si=modelRegistry.get('tabulated_si')!;assert.throws(()=>si.calculate(si.validRange!.maxWavelengthNm*2,{}));
 const oxide=getOxideMaterial('sio2_franta_fused');assert.throws(()=>oxide.calculate(oxide.range.maxWavelengthNm*2));
});
await test('Primary optical export is physical even when free-form Raw MSE is lower',()=>{
 const result:any={finalMse:2,finalOpticalConstants:[{wavelength:510,n:1.4,k:0}],freeFormOpticalConstants:[{wavelength:510,n:1.9,k:0}],opticalModelComparison:{physical:{rawMse:2},freeForm:{rawMse:1}}};
 assert.equal(defaultOpticalExport(result).source,'physical');assert.equal(defaultOpticalExport(result).points![0].n,1.4);assert.match(defaultOpticalExport(result).label,/預設：物理模型/);
});
await test('Execution snapshot deep-copies settings, layer bounds, substrate, hash and model selection',async()=>{
 const p=structuredClone(project),execution=await captureAutomaticExecution({ambient:p.ambient,layers:p.layers,substrate:p.substrate,points:data.points,config:p.fittingConfig,targetModelId:'gaussian',selectedAois:data.angles,fitRangeNm:[data.wavelengthMin,data.wavelengthMax],startingRange:{source:'automatic'}});
 assert.deepEqual(execution.initialLayers,p.layers);assert.deepEqual(execution.substrate,p.substrate);assert.deepEqual(execution.fittingConfig,p.fittingConfig);assert.equal(execution.targetModelId,'gaussian');assert.ok(execution.buildCommit);assert.match(execution.inputDataHash.value,/^[0-9a-f]{64}$/);
 p.layers[0].thickness++;p.fittingConfig.activeFitAois=[];assert.notEqual(execution.initialLayers[0].thickness,p.layers[0].thickness);assert.notDeepEqual(execution.fittingConfig.activeFitAois,[]);
});
await test('Input changes retain an invalidated audit record, disclose field paths, and never restore stale results',()=>{
 const p=structuredClone(project);p.fittingResult={rawMse:1} as any;
 const next=structuredClone(p);next.fittingResult=p.fittingResult;next.layers[0].thickness++;next.fittingConfig.activeFitAois=[data.angles[0]];
 const reasons=changedFitInputs(p,next);assert.ok(reasons.includes('layers.0.thickness'));assert.ok(reasons.includes('fittingConfig.activeFitAois'));
 const invalid=invalidateFit(p,next,reasons);assert.equal(invalid.fittingResult,null);assert.equal(invalid.automaticFit!.result,p.fittingResult);
 const report=createValidationReport(invalid);assert.equal(report.resultStatus,'invalidated');assert.deepEqual(report.invalidation!.reasons,reasons);assert.equal(report.mainResultSummary,null);assert.ok(report.historicalAutomaticResult);
 const restored=invalidateFit(invalid,{...invalid,layers:p.layers,fittingConfig:p.fittingConfig});assert.equal(restored.fittingResult,null);assert.ok(restored.automaticFit!.invalidation);
 assert.deepEqual(importProjectJson(JSON.stringify(invalid)).automaticFit!.invalidation,invalid.automaticFit!.invalidation);
});
await test('JSON export identifies the physical primary result without changing saved settings',async()=>{
 const original=globalThis.document,create=URL.createObjectURL,revoke=URL.revokeObjectURL;let content:Blob|undefined;
 (globalThis as any).document={createElement:()=>({click(){}}),body:{appendChild(){},removeChild(){}}};URL.createObjectURL=blob=>{assert.ok(blob instanceof Blob);content=blob;return 'blob:unit';};URL.revokeObjectURL=()=>{};
 try{exportProjectJson(project);const saved=JSON.parse(await content!.text());assert.equal(saved.mainResultSource,'physical');assert.deepEqual(saved.fittingConfig,project.fittingConfig);}finally{globalThis.document=original;URL.createObjectURL=create;URL.revokeObjectURL=revoke;}
});
await test('psiDelta SiO2 stays bitwise equal to e821a2a (fresh full workflow)',async()=>{
 const explicit=await runAutomatedEllipsometryFit({ambient:project.ambient,layers:project.layers,substrate:project.substrate,points:data.points,config:{...project.fittingConfig,fitObjective:'psiDelta',bsplineMethod:'legacy' as const},targetModelId:'gaussian',selectedAois:data.angles});
 const root=process.cwd(),file=path.resolve(dir,'unit-e821a2a.mjs');
 await build({entryPoints:['src/fitting/autoWorkflow.ts'],outfile:file,bundle:true,format:'esm',platform:'node',logLevel:'silent',plugins:[{name:'baseline-e821a2a',setup(b){b.onLoad({filter:/[\\/]src[\\/].*\.tsx?$/},a=>({contents:execFileSync('git',['show','e821a2aa9124eeb4edfaf91df3c0137f2afa2830:'+path.relative(root,a.path).replaceAll('\\','/')],{encoding:'utf8'}),loader:a.path.endsWith('tsx')?'tsx':'ts',resolveDir:path.dirname(a.path)}));}}]});
 const parent=await import(pathToFileURL(file).href),baseline=await parent.runAutomatedEllipsometryFit({ambient:project.ambient,layers:project.layers,substrate:project.substrate,points:data.points,config:{...project.fittingConfig,fitObjective:'psiDelta',bsplineMethod:'legacy' as const},targetModelId:'gaussian',selectedAois:data.angles});
 const current=explicit;
 assert.equal(current.finalThickness,baseline.finalThickness);assert.equal(current.fittingResult.rawMse,baseline.fittingResult.rawMse);assert.deepEqual(current.fittingResult.finalOpticalConstants,baseline.fittingResult.finalOpticalConstants);assert.deepEqual(current.updatedLayers,baseline.updatedLayers);assert.deepEqual(current.pipelineData.bspline.nodeCoefficients,baseline.pipelineData.bspline.nodeCoefficients);assert.deepEqual(current.pipelineData.cauchy0Point,baseline.pipelineData.cauchy0Point);
});
await test('Full Automatic report contains the execution settings, before-fit parameters, result and primary source',()=>{
 const input=project,p=structuredClone(project);p.layers=current.updatedLayers;p.substrate=current.updatedSubstrate;p.experimentData!.points=current.updatedPoints;p.fittingResult=current.fittingResult;p.automaticFit={execution:current.fittingResult.execution,result:current.fittingResult};const report=createValidationReport(p);
 assert.ok(report.automaticExecution);assert.ok(report.mainResultSummary);assert.ok(report.fittingResult);assert.ok(input.experimentData);
 assert.equal(report.mainResultSource,'physical');assert.equal(report.resultStatus,'valid');assert.deepEqual(report.automaticExecution.fittingConfig,input.fittingConfig);assert.deepEqual(report.automaticExecution.initialLayers,input.layers);assert.deepEqual(report.automaticExecution.substrate,input.substrate);assert.deepEqual(report.automaticExecution.selectedAois,input.experimentData.angles);assert.equal(report.mainResultSummary.mainResultSource,'physical');assert.equal(report.mainResultSummary.rawMse,report.fittingResult.rawMse);assert.equal(report.automaticExecution.inputDataHash.value.length,64);
});
fs.writeFileSync(dir+'/unit-tests.json',JSON.stringify(checks,null,2));console.log(checks.filter(c=>c.passed).length+'/'+checks.length);if(checks.some(c=>!c.passed))process.exitCode=1;
