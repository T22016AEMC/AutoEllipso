import {FitAssessmentSummary} from '../src/components/FitAssessmentSummary';
import {withEngineeringTarget} from '../src/fitting/fitPresentation';
import {changedFitInputs} from '../src/data/fitExecution';
import {ComputationClient} from '../src/workers/client';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {solveLeastSquaresQr} from '../src/fitting/robustLeastSquares';
import {optimizeBoundedLM} from '../src/fitting/optimizer';
import {fitManualBspline,uniqueEnergySpectrum} from '../src/fitting/manualBspline';
import {manualEnergyGrid,ManualBsplineModel} from '../src/models/manualBspline';
import {studentT95,automaticStability} from '../src/fitting/statistics';
import {createBlankProject} from '../src/data/defaultProjects';
import {importProjectJson} from '../src/data/export';
import {createValidationReport} from '../src/data/validationReport';
import {calculateSpectrum} from '../src/solver/calculator';
import {modelRegistry} from '../src/modelRegistry/registry';
import {FittingStrategyModal} from '../src/components/FittingStrategyModal';
import {AutomaticResultDiagnostics} from '../src/components/AutomaticResultDiagnostics';
const dir='.qa/manual_method/phase3c',checks:{name:string;passed:boolean;error?:string}[]=[];
fs.mkdirSync(dir,{recursive:true});
async function test(name:string,fn:()=>unknown){try{await fn();checks.push({name,passed:true});console.log('PASS',name);}catch(e){checks.push({name,passed:false,error:String(e)});console.log('FAIL',name,e);}}
await test('Pivoted Householder QR solves a finite ill-conditioned augmented system',()=>{
 const a=[[1,1],[2,2],[3,3],[.001,0],[0,.001]],truth=[2,-1],b=a.map(r=>r.reduce((s,x,j)=>s+x*truth[j],0)),q=solveLeastSquaresQr(a,b);
 assert.ok(Math.hypot(...a.map((r,i)=>r.reduce((s,x,j)=>s+x*q.solution[j],0)-b[i]))<1e-11);
 assert.throws(()=>solveLeastSquaresQr([[NaN]],[1]),/finite/);
});
await test('Automatic numerical guard rejects nonfinite initial parameters before any residual call',async()=>{
 let calls=0;const r=await optimizeBoundedLM([{id:'p',name:'p',min:0,max:1,value:NaN}],()=>{calls++;return[1];},{numericalSafety:true});
 assert.equal(calls,0);assert.equal(r.status,'numerical_failure');assert.equal(r.numericalDiagnostics?.[0].stage,'input');
});
await test('Nonfinite finite-difference trial never reaches decomposition and preserves the finite iterate',async()=>{
 const r=await optimizeBoundedLM([{id:'p',name:'p',min:0,max:1,value:0}],v=>[v[0]===0?1:NaN],{numericalSafety:true});
 assert.equal(r.status,'numerical_failure');assert.equal(r.finalParams[0],0);assert.equal(r.finalCost,1);assert.equal(r.numericalDiagnostics?.[0].stage,'jacobian');
});
await test('90% Student-t confidence and all >0.95 pairs are disclosed',()=>{
 assert.ok(Math.abs(studentT95(10)-1.8124611228)<1e-8);const s:any={dof:10,parameters:[{id:'p',value:4,stdError:2}],correlation:{ids:['a','b','c','d'],matrix:Array.from({length:4},(_,i)=>Array.from({length:4},(_,j)=>i===j?1:.96))}};
 const x=automaticStability(s);assert.equal(x.correlatedPairs.length,6);assert.ok(Math.abs(x.parameters[0].ci90![1]-(4+2*studentT95(10)))<1e-12);
});
const p=createBlankProject();p.layers[0].parameters=modelRegistry.createParameterSet('cauchy');p.layers[0].parameters.A.current=1.62;p.layers[0].parameters.B.current=0;p.layers[0].parameters.C.current=0;p.layers[0].thickness=88;p.substrate.oxide={enabled:false,material:'native_jellison',thicknessNm:1};
const points=calculateSpectrum(p.ambient,p.layers,p.substrate,[65,72].flatMap(aoi=>Array.from({length:25},(_,i)=>({id:aoi+'-'+i,aoi,wavelength:450+450*i/24,psiExp:0,deltaExp:0})))).map(q=>({...q,psiExp:q.psiCalc!,deltaExp:q.deltaCalc!}));
p.experimentData={filename:'generic.csv',importedAt:'test',angles:[65,72],wavelengthMin:450,wavelengthMax:900,deltaConvention:'standard',points};p.fittingConfig={...p.fittingConfig,fitWavelengthMin:450,fitWavelengthMax:900,fitObjective:'ncs',bsplineKkMode:'off'};
let result:Awaited<ReturnType<typeof fitManualBspline>>;
await test('Cauchy conversion has near-zero optical and common-DOF forward differences; both passes retained',async()=>{
 result=await fitManualBspline({ambient:p.ambient,layers:p.layers,substrate:p.substrate,points,config:p.fittingConfig,baseline:()=>({n:1.62,k:0}),thicknessNm:88,thicknessBounds:{min:80,max:96},startingRange:{source:'configured',effective:[600,900]},automaticRange:[600,900]});
 assert.ok(result.initial.curve.every(p=>Math.abs(p.n-1.62)<1e-10));
 assert.ok(result.conversion.maxAbsDn<1e-10);assert.equal(result.conversion.maxAbsDk,0);assert.ok(Math.abs(result.conversion.cauchy.mse-result.conversion.spline.mse)<1e-8);assert.equal(result.selection.selected,'off');assert.equal(result.passes.off.records[0].resolutionEv,.3);assert.equal(result.passes.on.records.length,1);assert.equal('uv_A' in result.layer.parameters,false);
 const first=result.passes.off.records.at(-1)!.coefficients,second=result.passes.on.initial.coefficients;
 for(const k of Object.keys(first).filter(k=>k.startsWith('e2_')))assert.equal(first[k],second[k]);
});
await test('Force E2 Positive can be disabled without changing the signed dielectric identity',()=>{
 const g=manualEnergyGrid(1,3,.3),v:any={_count:g.grid.length,_kk:0,_forcePositive:0};g.grid.forEach((E,i)=>{v['_E'+i]=E;v['e1_'+i]=2.5;v['e2_'+i]=i<2||i>=g.grid.length-2?0:-.02;});const q=ManualBsplineModel.calculate(700,v);assert.ok(q.k<0);assert.ok(Math.abs(2*q.n*q.k-q.eps2!)<1e-10);
});
await test('Assume Transparent Region fixes epsilon2 throughout the selected region',async()=>{
 const q=await fitManualBspline({ambient:p.ambient,layers:p.layers,substrate:p.substrate,points,config:{...p.fittingConfig,bsplineTransparentMin:450,bsplineTransparentMax:900},baseline:()=>({n:1.62,k:0}),thicknessNm:88,thicknessBounds:{min:80,max:96},startingRange:{source:'configured',effective:[450,900]},automaticRange:[450,900]});
 assert.ok(q.passes.off.curve.every(p=>p.k===0));assert.ok(q.passes.on.curve.every(p=>p.k===0));
 await assert.rejects(()=>fitManualBspline({ambient:p.ambient,layers:p.layers,substrate:p.substrate,points,config:{...p.fittingConfig,bsplineTransparentMin:400},baseline:()=>({n:1.62,k:0}),thicknessNm:88,thicknessBounds:{min:80,max:96},startingRange:{source:'configured',effective:[450,900]},automaticRange:[450,900]}),/透明區/);
});
await test('Old pseudo project explicitly migrates to default substrate, invalidates results and retains a warning',()=>{
 const old=structuredClone(p);old.substrate.measured={kind:'pseudo',source:'old',ambient:p.ambient,tables:[]};old.fittingResult={status:'converged'} as any;
 const next=importProjectJson(JSON.stringify(old));assert.equal(next.substrate.measured,undefined);assert.equal(next.substrate.modelId,createBlankProject().substrate.modelId);assert.ok(next.importWarnings?.some(x=>x.includes('pseudo')));assert.equal(next.fittingResult,null);assert.ok(next.automaticFit?.invalidation);assert.equal(old.substrate.measured.kind,'pseudo');
});
await test('Settings expose .3 eV, automatic KK, transparency, positivity and an empty engineering target',()=>{
 const html=renderToStaticMarkup(createElement(FittingStrategyModal,{isOpen:true,onClose(){},config:{...p.fittingConfig,bsplineKkMode:undefined},onUpdateConfig(){},onStartFit(){},isFitting:false}));
 for(const s of ['0.3','1.25','Assume Transparent Region','Force E2 Positive','工程目標 MSE'])assert.ok(html.includes(s));assert.ok(!html.includes('aria-label="targetMse"'));
});
await test('JSON/report carry comparison-only engineering target and both passes; stability and residual UI never classify target success',()=>{
 p.fittingConfig.engineeringTargetMse=2;
 p.fittingResult={parameters:[],finalMse:0,finalRmse:0,status:'converged',iterations:0,executionTimeMs:0,initialMse:0,initialRmse:0,message:'',bsplinePasses:result.passes,bsplineSelection:result.selection,parameterStability:{confidence:.9,parameters:[],correlatedPairs:[]},residualSpectrum:points,engineeringTargetComparison:{target:2,actual:1,difference:-1}} as any;
 const report=createValidationReport(p);assert.ok(report.targetMse!.retired);assert.equal(report.engineeringTargetComparison?.target,2);assert.equal(report.bsplineSelection?.selected,'off');assert.ok(importProjectJson(JSON.stringify(p)).fittingResult?.bsplinePasses?.on);
 const html=renderToStaticMarkup(createElement(AutomaticResultDiagnostics,{result:p.fittingResult!}));assert.ok(html.includes('90%'));assert.ok(html.includes('KK OFF'));assert.ok(html.includes('KK ON'));assert.ok(html.includes('psi residual by AOI'));assert.ok(!html.includes('target_achieved'));
});
await test('Completed results survive worker errors without being presented as a final fit',async()=>{
 const fake:any={terminate(){},postMessage(m:any){if(m.type==='start')queueMicrotask(()=>fake.onmessage({data:{type:'error',jobId:m.jobId,revision:m.revision,error:{name:'Error',message:'Numerical failure',completedResults:{bspline:'retained'}}}}));}};
 const client=new ComputationClient(()=>fake);await assert.rejects(client.start('automatic',p,0),e=>{assert.deepEqual((e as any).completedResults,{bspline:'retained'});return true;});
});
await test('Changing only the engineering goal preserves the fit and updates comparison without altering execution settings',()=>{
 const original=structuredClone(p),next=withEngineeringTarget({...original,fittingConfig:{...original.fittingConfig,engineeringTargetMse:3}});
 assert.deepEqual(changedFitInputs(original,next),[]);assert.ok(next.fittingResult);assert.equal(next.fittingResult.engineeringTargetComparison?.target,3);assert.deepEqual(next.fittingResult.execution,original.fittingResult?.execution);
 const cleared=withEngineeringTarget({...next,fittingConfig:{...next.fittingConfig,engineeringTargetMse:undefined}});assert.equal(cleared.fittingResult?.engineeringTargetComparison,undefined);
});
await test('Roundoff-equivalent energy samples are removed before unchanged physical peak initialization',()=>{
 const curve=[400,600,900,900*(1+Number.EPSILON)].map(wavelength=>({wavelength,n:1.7,k:.002})),clean=uniqueEnergySpectrum(curve);
 assert.equal(clean.length,3);const params=modelRegistry.initializePhysicalModelFromBSpline('gaussian',clean);assert.ok(Object.values(params).every(p=>Number.isFinite(p.current)));
});
await test('Expert target presentation remains unchanged while Automatic suppresses target-based assessment',()=>{
 const r={...p.fittingResult!,targetMse:10,targetMseUnit:'Raw MSE（deg²）',engineeringTargetComparison:undefined};
 assert.ok(renderToStaticMarkup(createElement(FitAssessmentSummary,{result:r,automatic:false})).includes('targetMse：10'));
 assert.ok(!renderToStaticMarkup(createElement(FitAssessmentSummary,{result:r,automatic:true})).includes('targetMse：10'));
});
fs.writeFileSync(dir+'/unit-tests.json',JSON.stringify(checks,null,2));console.log(checks.filter(x=>x.passed).length+'/'+checks.length);if(checks.some(x=>!x.passed))process.exitCode=1;
