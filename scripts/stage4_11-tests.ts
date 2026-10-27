import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {stage411Fixture} from './stage4_11-fixture';
import {diagnoseTransparentResidual} from '../src/fitting/transparentResidual';
import {runAutomatedEllipsometryFit} from '../src/fitting/autoWorkflow';
import {fitExpert} from '../src/fitting/expertWorkflow';
import {opticalConstantsCsv,importProjectJson} from '../src/data/export';
import {createValidationReport} from '../src/data/validationReport';
import {modelRegistry} from '../src/modelRegistry/registry';
import {renderToStaticMarkup} from 'react-dom/server';
import {createElement} from 'react';
import {FitAssessmentSummary} from '../src/components/FitAssessmentSummary';

const dir='.qa/stage4_11';mkdirSync(dir,{recursive:true});
const checks:{name:string;passed:boolean;detail?:string}[]=[],recovery:unknown[]=[];
async function test(name:string,fn:()=>unknown){try{await fn();checks.push({name,passed:true});console.log('PASS '+name);}catch(e){checks.push({name,passed:false,detail:String(e)});console.log('FAIL '+name,String(e));}}
for(const shifted of [false,true])for(const absorbing of [false,true])for(const sigma of [false,true])await test(`Independent residual evidence shifted=${shifted} absorbing=${absorbing} sigma=${sigma}`,async()=>{
 const {project:p,points}=stage411Fixture(shifted,absorbing,sigma),before=JSON.stringify(p);
 const out=await diagnoseTransparentResidual({ambient:p.ambient,layers:p.layers,substrate:p.substrate,points});
 assert.equal(out.transparent_shortcut_used,false);assert.equal(out.transparentResidualDiagnostic!.status,absorbing?'rejected':'consistent');
 assert.equal(JSON.stringify(p),before);assert.ok(out.transparentResidualDiagnostic!.channels!.every(c=>Number.isFinite(c.rmsSigma)&&Number.isFinite(c.runZ)));
 assert.equal(out.transparentResidualDiagnostic!.noiseMethod,sigma?'provided-sigma':'local-linear-contrast-MAD');
});
for(const shifted of [false,true])await test(`Full Automatic search recovers UV absorption shifted=${shifted}`,async()=>{
 const {project:p,points,truth,wavelengths}=stage411Fixture(shifted),out=await runAutomatedEllipsometryFit({ambient:p.ambient,layers:p.layers,substrate:p.substrate,points,config:p.fittingConfig,targetModelId:'auto',selectedAois:[65,70,75]});
 writeFileSync(`${dir}/${shifted?'shifted':'uv'}-after.json`,JSON.stringify(out));
 const maximum=(curve:{wavelength:number;k:number}[])=>curve.reduce((a,b)=>b.k>a.k?b:a);
 const truePeak=maximum(wavelengths.map(wavelength=>({wavelength,...modelRegistry.get('gaussian')!.calculate(wavelength,truth as Record<string,number>)})));
 const physical=maximum(out.fittingResult.finalOpticalConstants!),free=maximum(out.fittingResult.freeFormOpticalConstants!);
 recovery.push({shifted,truePeak,physical,free,model:out.updatedLayers[0].modelId,rawMse:out.fittingResult.rawMse,diagnostic:out.fittingResult.transparentResidualDiagnostic});
 assert.equal(out.fittingResult.transparent_shortcut_used,false);assert.equal(out.fittingResult.transparentResidualDiagnostic!.status,'rejected');
 // The requested synthetic amplitude interval and the generating resonance width, not a tuned wavelength tolerance.
 for(const peak of [physical,free]){assert.ok(peak.k>=.3&&peak.k<=.5);assert.ok(Math.abs(1239.841984/peak.wavelength-truth.E0!)<truth.sigma!);}
 const beforePath=`${dir}/${shifted?'shifted':'uv'}-before.json`;
 if(existsSync(beforePath)){const before=JSON.parse(readFileSync(beforePath,'utf8'));for(const key of ['finalOpticalConstants','freeFormOpticalConstants','rawMse','initialization'] as const)assert.deepEqual(out.fittingResult[key],before.fittingResult[key]);}
 p.layers=out.updatedLayers;p.substrate=out.updatedSubstrate;p.fittingResult=out.fittingResult;
 const csv=opticalConstantsCsv(out.fittingResult.finalOpticalConstants!,'physical',out.fittingResult.substrateOxide,out.fittingResult);
 assert.ok(csv.split('\n')[0].endsWith('transparent_shortcut_used,transparent_shortcut_reason'));assert.ok(csv.includes('"false","未使用透明捷徑'));
 assert.deepEqual(importProjectJson(JSON.stringify(p)).fittingResult!.transparentResidualDiagnostic,out.fittingResult.transparentResidualDiagnostic);
 assert.equal(createValidationReport(p).transparent_shortcut_used,false);
 assert.ok(renderToStaticMarkup(createElement(FitAssessmentSummary,{result:out.fittingResult})).includes('透明假設不成立'));
});
await test('Expert disclosure and sparse/cancelled diagnostics are explicit',async()=>{
 const {project:p,points}=stage411Fixture(false,false);Object.values(p.layers[0].parameters).forEach(v=>v.fit=false);
 const expert=await fitExpert(p,false);assert.equal(expert.fittingResult!.transparent_shortcut_used,false);assert.equal(expert.fittingResult!.transparentResidualDiagnostic!.status,'consistent');
 const sparse=await diagnoseTransparentResidual({ambient:p.ambient,layers:p.layers,substrate:p.substrate,points:points.slice(0,3)});
 assert.ok(['insufficient','unavailable'].includes(sparse.transparentResidualDiagnostic!.status));
 await assert.rejects(()=>diagnoseTransparentResidual({ambient:p.ambient,layers:p.layers,substrate:p.substrate,points,shouldStop:()=>true}),/中止/);
});
writeFileSync(dir+'/recovery.json',JSON.stringify(recovery,null,2));writeFileSync(dir+'/tests.json',JSON.stringify(checks,null,2));
console.log(JSON.stringify({total:checks.length,passed:checks.filter(t=>t.passed).length,failures:checks.filter(t=>!t.passed)},null,2));if(checks.some(t=>!t.passed))process.exitCode=1;
