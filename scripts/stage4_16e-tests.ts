import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createMultiAoiSiO2OnSiProject} from '../src/data/defaultProjects';
import {runAutomatedEllipsometryFit} from '../src/fitting/autoWorkflow';
import {opticalConstantsCsv,importProjectJson} from '../src/data/export';
import {createValidationReport} from '../src/data/validationReport';
import {GenOscReferencePanel} from '../src/components/GenOscReferencePanel';
import type {ComputeResult} from '../src/workers/protocol';

const dir='.qa/stage4_16e';mkdirSync(dir,{recursive:true});
const checks:{name:string;passed:boolean;detail?:string}[]=[];
async function test(name:string,fn:()=>unknown){try{await fn();checks.push({name,passed:true});console.log('PASS '+name);}catch(error){checks.push({name,passed:false,detail:String(error)});console.log('FAIL '+name+' '+error);}}
const project=createMultiAoiSiO2OnSiProject(),p=project,names:string[]=[];
const output=await runAutomatedEllipsometryFit({ambient:p.ambient,layers:p.layers,substrate:p.substrate,points:p.experimentData!.points,config:p.fittingConfig,targetModelId:'gaussian',selectedAois:[65,70,75],onProgress:r=>{if(r.stage==='stage2_bspline')names.push(r.stageName);}});
const result=output.fittingResult;
p.layers=output.updatedLayers;p.substrate=output.updatedSubstrate;p.experimentData!.points=output.updatedPoints;p.fittingResult=result;
await test('Automatic uses five expansion windows and energy-uniform control points',()=>{
 const fractions=names.filter(s=>s.includes('範圍擴展')).map(s=>Number(s.match(/(\d+)%/)![1]));assert.deepEqual([...new Set(fractions)],[0,25,50,75,100]);
 assert.equal(result.bsplineMethod,'m1_v3');assert.equal(output.pipelineData.bspline.method,'m1_v3');assert.equal(output.pipelineData.bspline.rangeExpansionHistory.length,4);
 const wavelengths=output.pipelineData.bspline.nodeWavelengths,energy=wavelengths.map(w=>1/w),step=(energy.at(-1)!-energy[0])/(energy.length-1);
 assert.ok(wavelengths.every((w,i)=>i===0||w>wavelengths[i-1]));assert.ok(energy.slice(1).every((e,i)=>Math.abs((e-energy[i])-step)<Number.EPSILON));
});
await test('Each physical candidate and winner retain independent A/B provenance',()=>{
 assert.deepEqual(new Set(result.physicalCandidates!.map(c=>c.startGroup)),new Set(['A','B']));assert.equal(result.physicalCandidates!.length,2);
 const sorted=result.physicalCandidates!;assert.ok(sorted[0].weightedMse<=sorted[1].weightedMse);assert.equal(result.winningStartGroup,sorted[0].startGroup);assert.equal(output.pipelineData.winningStartGroup,result.winningStartGroup);
 assert.ok(output.modelComparisons!.every(c=>c.startGroup==='A'||c.startGroup==='B'));
});
await test('CSV preserves existing columns and appends short Automatic codes',()=>{
 const curve=result.finalOpticalConstants!,legacy={transparent_shortcut_used:result.transparent_shortcut_used,transparent_shortcut_reason:result.transparent_shortcut_reason};
 const before=opticalConstantsCsv(curve,'physical',result.substrateOxide,legacy,result.genOsc).split('\n'),after=opticalConstantsCsv(curve,'physical',result.substrateOxide,result,result.genOsc).split('\n');
 assert.equal(after[0],before[0]+',bspline_method,physical_start_group');assert.equal(after[1],before[1]+',m1_v3,'+result.winningStartGroup);
});
await test('Project JSON, validation report and structured worker DTO preserve provenance',()=>{
 const restored=importProjectJson(JSON.stringify(p));assert.deepEqual(restored.fittingResult!.physicalCandidates,result.physicalCandidates);assert.equal(restored.fittingResult!.bsplineMethod,'m1_v3');assert.equal(restored.fittingResult!.winningStartGroup,result.winningStartGroup);
 const report=createValidationReport(restored);assert.equal(report.bsplineMethod,'m1_v3');assert.equal(report.winningStartGroup,result.winningStartGroup);assert.deepEqual(report.physicalCandidates,result.physicalCandidates);
 const dto:ComputeResult=structuredClone({project:p,workflow:output});assert.deepEqual(dto.workflow!.fittingResult,result);
});
await test('Automatic result panel reveals winning group and spline method',()=>{
 const html=renderToStaticMarkup(createElement(GenOscReferencePanel,{result}));assert.ok(html.includes('物理模型勝出起點'));assert.ok(html.includes('M1 逐步擴展／V3 能量節點'));assert.ok(html.includes(result.winningStartGroup!));
});
await test('Range expansion remains cancellable',async()=>{
 const fresh=createMultiAoiSiO2OnSiProject();let stop=false;
 await assert.rejects(()=>runAutomatedEllipsometryFit({ambient:fresh.ambient,layers:fresh.layers,substrate:fresh.substrate,points:fresh.experimentData!.points,config:fresh.fittingConfig,targetModelId:'gaussian',shouldStop:()=>stop,onProgress:r=>{if(r.stage==='stage2_bspline')stop=true;}}),/中止/);
});
writeFileSync(dir+'/unit-output.json',JSON.stringify(output));writeFileSync(dir+'/unit-tests.json',JSON.stringify(checks,null,2));console.log(checks.filter(t=>t.passed).length+'/'+checks.length);if(checks.some(t=>!t.passed))process.exitCode=1;
