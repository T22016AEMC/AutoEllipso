import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {build} from 'esbuild';
import {automaticStability} from '../src/fitting/statistics';
import {automaticParameterStability} from '../src/fitting/fitPresentation';
import {createValidationReport} from '../src/data/validationReport';
import {importProjectJson} from '../src/data/export';

const dir='.qa/controlled_probes/new-test';fs.mkdirSync(dir,{recursive:true});
const inputPath='.qa/manual_method/phase3c/sio2-final-v2-input.json';
const outputPath=process.argv[2]??'.qa/controlled_probes/before/sio2-output.json';
assert.ok(fs.existsSync(outputPath),'Supply an existing fixed SiO2 Automatic output as the first argument; this test never runs a fit.');
const project=JSON.parse(fs.readFileSync(inputPath,'utf8')),output=JSON.parse(fs.readFileSync(outputPath,'utf8'));
project.layers=output.updatedLayers;project.substrate=output.updatedSubstrate;project.experimentData.points=output.updatedPoints;
project.fittingResult=output.fittingResult;project.automaticFit={execution:output.fittingResult.execution,result:output.fittingResult};
const stats=project.fittingResult.statistics;
assert.ok(stats.correlation&&stats.covariance&&stats.parameters.length);
for(const missing of ['correlation','covariance','parameters']){
 const partial=structuredClone(stats);delete partial[missing];
 assert.equal(automaticParameterStability({statistics:partial} as any),undefined);
}
assert.equal(automaticParameterStability({statistics:{reducedChiSquare:0}} as any),undefined);
console.log('PASS Missing correlation/covariance/parameters returns unavailable stability without invented values');

// Only this function's module differs in this change; hold every other report dependency fixed.
const baselineFile=path.resolve(dir,'baseline.mjs');
await build({stdin:{contents:"export {automaticStability} from './src/fitting/statistics';export {createValidationReport} from './src/data/validationReport';",resolveDir:process.cwd(),loader:'ts'},outfile:baselineFile,bundle:true,platform:'node',format:'esm',packages:'external',logLevel:'silent',plugins:[{name:'original-report-callsite',setup(b){b.onLoad({filter:/src[\\/]fitting[\\/]fitPresentation\.ts$/},a=>({contents:execFileSync('git',['show','b77869dc52202a83fbd1a582f1d6482716647522:src/fitting/fitPresentation.ts'],{encoding:'utf8'}),loader:'ts',resolveDir:path.dirname(a.path)}));}}]});
const baseline=await import(pathToFileURL(baselineFile).href);
const normalize=(x:any):any=>Array.isArray(x)?x.map(normalize):x&&typeof x==='object'?Object.fromEntries(Object.entries(x).filter(([k])=>!['elapsedMs','startedAt','completedAt','timestamp','generatedAt','buildTime'].includes(k)).map(([k,v])=>[k,normalize(v)])):x;
assert.deepEqual(automaticStability(stats),baseline.automaticStability(stats));
for(const derive of [false,true]){
 const p=structuredClone(project);if(derive)delete p.fittingResult.parameterStability;
 const before=baseline.createValidationReport(p),after=createValidationReport(p);
 assert.deepEqual(normalize(after),normalize(before));
 fs.writeFileSync(dir+'/complete-'+(derive?'derived':'stored')+'-before.json',JSON.stringify(before));
 fs.writeFileSync(dir+'/complete-'+(derive?'derived':'stored')+'-after.json',JSON.stringify(after));
}
console.log('PASS Complete fixed SiO2 stability and full validation reports remain bitwise equal excluding time fields');

for(const partial of [undefined,{reducedChiSquare:0},...['correlation','covariance'].map(missing=>{const s=structuredClone(stats);delete s[missing];return s;})]){
 const legacy=structuredClone(project);delete legacy.fittingResult.parameterStability;legacy.fittingResult.statistics=partial;
 const restored=importProjectJson(JSON.stringify(legacy)),report=createValidationReport(restored);
 assert.equal(report.parameterStability,null);
}
console.log('PASS Old project JSON with missing statistics fields imports and exports a validation report safely');
fs.writeFileSync(dir+'/results.json',JSON.stringify({passed:3,failed:0,caseInput:inputPath,caseOutput:outputPath},null,2));
