import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createUserProject,projectWithImportedCsv} from '../src/data/userProjects';
import {createBlankProject,createSiO2OnSiProject,createMultiAoiSiO2OnSiProject,createTiO2OnSiProject} from '../src/data/defaultProjects';
import {importProjectJson,opticalConstantsCsv,exportProjectJson} from '../src/data/export';
import {describeSubstrateOxide,withSubstrateOxide} from '../src/solver/substrateOxide';
import {createValidationReport} from '../src/data/validationReport';
import {LayerParamPanel} from '../src/components/LayerParamPanel';
import {FitAssessmentSummary} from '../src/components/FitAssessmentSummary';
import type {FittingResult} from '../src/types/ellipsometry';
mkdirSync('.qa/stage4_10b',{recursive:true});
const results:{name:string;passed:boolean;detail?:string}[]=[];
async function test(name:string,fn:()=>unknown){try{await fn();results.push({name,passed:true});}catch(e){results.push({name,passed:false,detail:String(e)});}}
const sample=createSiO2OnSiProject(),dataset=sample.experimentData!;
await test('UI project and CSV-created project default to fixed 1 nm Native–Jellison with 0–10 nm fit bounds',()=>{
 for(const p of [createUserProject(),projectWithImportedCsv(sample,dataset)])assert.deepEqual(p.substrate.oxide,{enabled:true,thicknessNm:1,material:'native_jellison',fit:false,minNm:0,maxNm:10});
});
await test('All standard factories including blank retain absent oxide',()=>{
 for(const factory of [createBlankProject,createSiO2OnSiProject,createMultiAoiSiO2OnSiProject,createTiO2OnSiProject])assert.equal(factory().substrate.oxide,undefined);
});
await test('Old JSON import and subsequent CSV replacement retain no oxide',()=>{
 const old=importProjectJson(JSON.stringify(sample));assert.equal(old.substrate.oxide,undefined);
 assert.equal(projectWithImportedCsv(old,dataset,false).substrate.oxide,undefined);
});
await test('Explicit disabled/custom thickness survives CSV and JSON round trip',()=>{
 const p=createUserProject();p.substrate=withSubstrateOxide(p.substrate,1.3,false);
 const updated=projectWithImportedCsv(p,dataset);assert.deepEqual(updated.substrate.oxide,p.substrate.oxide);
 assert.deepEqual(importProjectJson(JSON.stringify(updated)).substrate.oxide,p.substrate.oxide);
});
await test('New metadata appends to legacy CSV and validation report preserves source',()=>{
 const p=projectWithImportedCsv(createUserProject(),dataset),info=describeSubstrateOxide(p.substrate),q=[{wavelength:200,n:1.5,k:0}];
 const old=opticalConstantsCsv(q),next=opticalConstantsCsv(q,'physical',info);
 assert.equal(old.split('\n')[0],'Wavelength,n,k,k_sigma,flag,source');
 assert.ok(next.split('\n')[0].startsWith(old.split('\n')[0]+',substrate_oxide_enabled,'));assert.ok(next.includes('"true","1","native_jellison"'));
 const r=createValidationReport(p);assert.equal(r.substrateOxide.enabled,true);assert.equal(r.substrateOxide.thicknessNm,1);assert.ok(r.substrateOxide.reference.includes('Herzinger'));
});
await test('Substrate controls expose fixed 1 nm Native proxy, editable 0–10 nm fit bounds and source',async()=>{
 const p=createUserProject(),html=renderToStaticMarkup(createElement(LayerParamPanel,{selectedTarget:'substrate',ambient:p.ambient,layers:p.layers,substrate:p.substrate,onUpdateAmbient(){},onUpdateLayer(){},onUpdateSubstrate(){},onManualCalculate(){}}));
 assert.ok(html.includes('aria-label="基板氧化層"'));assert.ok(html.includes('aria-label="氧化層固定厚度（nm）"'));assert.ok(html.includes('aria-label="氧化層厚度下限（nm）"'));assert.ok(html.includes('aria-label="氧化層厚度上限（nm）"'));assert.ok(!html.includes('max="5"'));assert.ok(html.includes('Native–Jellison'));assert.ok(html.includes('NTVE_JAW 的公開代理，非逐值相同'));
 const result={finalMse:0,substrateOxide:describeSubstrateOxide(p.substrate)} as FittingResult;
 const summary=renderToStaticMarkup(createElement(FitAssessmentSummary,{result}));assert.ok(summary.includes('包含 1 nm'));assert.ok(summary.includes('Native–Jellison'));
 const {SubstrateOxideControls}=await import('../src/components/SubstrateOxideControls');
 let changed=p.substrate;
 const tree=SubstrateOxideControls({substrate:{...p.substrate,oxide:{...p.substrate.oxide!,fit:true}},onChange:value=>{changed=value;}}),inputs:any[]=[];
 const visit=(node:any)=>{if(Array.isArray(node))node.forEach(visit);else if(node?.props){if(node.type==='input')inputs.push(node);visit(node.props.children);}};visit(tree);
 const min=inputs.find(n=>n.props['aria-label']==='氧化層厚度下限（nm）'),max=inputs.find(n=>n.props['aria-label']==='氧化層厚度上限（nm）');
 assert.equal(min.props.value,0);assert.equal(max.props.value,10);assert.equal(min.props.disabled,false);assert.equal(max.props.disabled,false);
 max.props.onChange({target:{value:'12'}});assert.equal(changed.oxide!.maxNm,12);
 min.props.onChange({target:{value:'2'}});assert.equal(changed.oxide!.minNm,2);

});
await test('Saved new project describes oxide source before any fit',async()=>{
 const p=createUserProject(),blobs:Blob[]=[],oldDocument=globalThis.document,oldCreate=URL.createObjectURL,oldRevoke=URL.revokeObjectURL;
 (globalThis as any).document={createElement:()=>({click(){}}),body:{appendChild(){},removeChild(){}}};
 URL.createObjectURL=(blob:Blob)=>{blobs.push(blob);return 'blob:test';};URL.revokeObjectURL=()=>{};
 try{exportProjectJson(p);const saved=JSON.parse(await blobs[0].text());assert.equal(saved.substrateOxide.enabled,true);assert.equal(saved.substrateOxide.thicknessNm,1);assert.ok(saved.substrateOxide.reference.includes('Herzinger'));assert.deepEqual(importProjectJson(JSON.stringify(saved)).substrate.oxide,p.substrate.oxide);}
 finally{globalThis.document=oldDocument;URL.createObjectURL=oldCreate;URL.revokeObjectURL=oldRevoke;}
});
writeFileSync('.qa/stage4_10b/tests.json',JSON.stringify(results,null,2));
writeFileSync('.qa/stage4_10b/legacy-project.json',JSON.stringify(sample));
console.log(JSON.stringify({total:results.length,passed:results.filter(r=>r.passed).length,failures:results.filter(r=>!r.passed)},null,2));
if(results.some(r=>!r.passed))process.exitCode=1;
