import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {relative,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {createTiO2OnSiProject} from '../src/data/defaultProjects';
import {calculatePoint} from '../src/solver/calculator';
import {withSubstrateOxide,describeSubstrateOxide} from '../src/solver/substrateOxide';
import {runAutoFit} from '../src/fitting/engine';
import {refineFreeForm} from '../src/fitting/freeFormRefine';
import {fitExpert} from '../src/fitting/expertWorkflow';
import {computeFitStatistics} from '../src/fitting/statistics';
import {oxideThicknessVariable,OXIDE_THICKNESS_ID} from '../src/fitting/oxideFit';
import {opticalConstantsCsv,importProjectJson} from '../src/data/export';
const dir='.qa/stage4_10d';mkdirSync(dir,{recursive:true});
const p=createTiO2OnSiProject();p.layers[0].thickness=35;p.layers[0].thicknessInitial=42;
Object.values(p.layers[0].parameters).forEach(v=>v.fit=false);
p.substrate=withSubstrateOxide(p.substrate,2.5);
let seed=4100041;const uniform=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return ((seed>>>0)+.5)/4294967296;};
p.experimentData!.points=[65,70,75].flatMap(aoi=>Array.from({length:72},(_,i)=>{
 const wavelength=190+10*i,c=calculatePoint(p.ambient,p.layers,p.substrate,wavelength,aoi),radius=Math.sqrt(-2*Math.log(uniform())),angle=2*Math.PI*uniform();
 return {id:`${wavelength}-${aoi}`,wavelength,aoi,psiExp:c.psiDeg+.03*radius*Math.cos(angle),deltaExp:(c.deltaDeg+.03*radius*Math.sin(angle)+360)%360,psiSigma:.03,deltaSigma:.03};
}));
p.experimentData!.angles=[65,70,75];p.fittingConfig.activeFitAois=[65,70,75];p.fittingConfig.maxIterations=100;
p.layers[0].thickness=42;p.substrate.oxide={...p.substrate.oxide!,thicknessNm:1.5,fit:true,minNm:1,maxNm:3,userSet:true};
writeFileSync(dir+'/synthetic-input.json',JSON.stringify(p));
const options=(project:typeof p)=>({ambient:project.ambient,layers:project.layers,substrate:project.substrate,points:project.experimentData!.points,config:project.fittingConfig});
const results:{name:string;passed:boolean;detail?:string}[]=[];
async function test(name:string,fn:()=>unknown){try{await fn();results.push({name,passed:true});console.log('PASS '+name);}catch(e){results.push({name,passed:false,detail:String(e)});}}
let fitted:Awaited<ReturnType<typeof runAutoFit>>;
await test('Joint noisy recovery reports finite oxide uncertainty and film correlation without a tuned accuracy threshold',async()=>{
 fitted=await runAutoFit(options(p));
 const stat=fitted.fittingResult.statistics!,i=stat.correlation.ids.indexOf(OXIDE_THICKNESS_ID),j=stat.correlation.ids.indexOf(p.layers[0].id+'.thickness');
 const info=fitted.fittingResult.substrateOxide!;
 const summary={truth:{filmNm:35,oxideNm:2.5},initial:{filmNm:42,oxideNm:1.5},sigmaDeg:.03,seed:4100041,
  filmNm:fitted.updatedLayers[0].thickness,oxideNm:fitted.updatedSubstrate.oxide!.thicknessNm,oxideErrorNm:fitted.updatedSubstrate.oxide!.thicknessNm-2.5,
  correlation:i>=0&&j>=0?stat.correlation.matrix[i][j]:null,converged:fitted.fittingResult.converged,info,warnings:stat.warnings};
 writeFileSync(dir+'/recovery.json',JSON.stringify(summary,null,2));console.log(JSON.stringify(summary,null,2));
 assert.ok(Number.isFinite(summary.oxideNm)&&summary.oxideNm>=1&&summary.oxideNm<=3);assert.ok(stat.covariance.ids.includes(OXIDE_THICKNESS_ID));
 assert.ok(info.fit);assert.equal(info.stdError,stat.parameters.find(v=>v.id===OXIDE_THICKNESS_ID)!.stdError);assert.equal(p.substrate.oxide!.thicknessNm,1.5);
});
await test('Fixed oxide is bitwise identical to clean 4.10c engine; explicit fit=false equals absent fit',async()=>{
 const root=resolve('.');await build({entryPoints:['src/fitting/engine.ts'],outfile:dir+'/c-reference.mjs',bundle:true,format:'esm',platform:'node',logLevel:'silent',plugins:[{name:'clean-c-source',setup(b){b.onLoad({filter:/[\\/]src[\\/].*\.tsx?$/},args=>({contents:execFileSync('git',['show','0df4f9219080ea8bcc9c514fa6081364901d5a3d:'+relative(root,args.path).replaceAll('\\','/')],{encoding:'utf8'}),loader:args.path.endsWith('tsx')?'tsx':'ts'}));}}]});
 const reference=await import(pathToFileURL(resolve(dir+'/c-reference.mjs')).href),fixed=structuredClone(p);delete fixed.substrate.oxide!.fit;delete fixed.substrate.oxide!.minNm;delete fixed.substrate.oxide!.maxNm;
 const old=await reference.runAutoFit(options(fixed)),now=await runAutoFit(options(fixed));
 const numerical=(out:typeof now)=>{const {executionTimeMs,...r}=out.fittingResult;const {elapsedMs,...statistics}=r.statistics!;return {...out,fittingResult:{...r,statistics}};};
 assert.deepEqual(numerical(now),numerical(old));fixed.substrate.oxide!.fit=false;const disabled=await runAutoFit(options(fixed));
 assert.deepEqual(disabled.updatedPoints,now.updatedPoints);assert.deepEqual(disabled.fittingResult.statistics!.covariance,now.fittingResult.statistics!.covariance);
});
await test('Expert physical joint fit includes oxide; free-form refine holds preceding oxide fixed',async()=>{
 const expert=await fitExpert(p,false);assert.ok(expert.fittingResult!.statistics!.covariance.ids.includes(OXIDE_THICKNESS_ID));
 const substrate=fitted.updatedSubstrate,before=JSON.stringify(substrate);
 const out=await refineFreeForm({ambient:p.ambient,layers:fitted.updatedLayers,substrate,primaryLayerIndex:0,points:p.experimentData!.points,config:p.fittingConfig,ladderSetting:{count:4,scale:1}});
 assert.equal(JSON.stringify(substrate),before);assert.ok(!out.statistics.covariance.ids.includes(OXIDE_THICKNESS_ID));
});
await test('Bounds, boundary warning, fit configuration round trip and appended CSV uncertainty fields',()=>{
 assert.deepEqual(importProjectJson(JSON.stringify(p)).substrate.oxide,p.substrate.oxide);
 const s=structuredClone(p.substrate);s.oxide!.minNm=4;s.oxide!.maxNm=3;assert.throws(()=>oxideThicknessVariable(s),/Invalid oxide fit bounds/);
 s.oxide!.minNm=1;s.oxide!.maxNm=3;s.oxide!.thicknessNm=1;
 const stat=computeFitStatistics([oxideThicknessVariable(s)!],[1],v=>[v[0]-1,v[0]-1,v[0]-1]);
 const info=describeSubstrateOxide(s,stat);assert.equal(info.boundaryHit,true);assert.ok(info.warning?.includes('碰到'));assert.equal(info.stdError,null);
 const csv=opticalConstantsCsv([{wavelength:200,n:1.5,k:0}],'physical',fitted.fittingResult.substrateOxide);
 assert.ok(csv.includes('substrate_oxide_std_error_nm'));assert.ok(csv.includes('substrate_oxide_fit_min_nm'));assert.ok(csv.includes('"fitted"'));
});
writeFileSync(dir+'/tests.json',JSON.stringify(results,null,2));console.log(JSON.stringify({total:results.length,passed:results.filter(r=>r.passed).length,failures:results.filter(r=>!r.passed)},null,2));if(results.some(r=>!r.passed))process.exitCode=1;
