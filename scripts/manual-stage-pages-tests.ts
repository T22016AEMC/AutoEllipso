import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createMultiAoiSiO2OnSiProject} from '../src/data/defaultProjects';
import {importProjectJson} from '../src/data/export';
import {ExpertFittingPanel} from '../src/components/ExpertFittingPanel';
import {workflowStageList,workflowStages,type WorkflowStageId} from '../src/fitting/workflowStages';
import {createWorkflowRuntime,type WorkflowProgress} from '../src/fitting/autoWorkflow';
import {runManualWorkflowStage,reconcileManualStages,manualStagePreview,manualSession} from '../src/fitting/manualStages';
import {session,snapshot} from '../src/fitting/expertWorkflow';

const results:{name:string;passed:boolean;error?:string}[]=[];
async function test(name:string,run:()=>unknown){try{await run();results.push({name,passed:true});console.log('PASS',name);}catch(e){results.push({name,passed:false,error:String(e)});console.error('FAIL',name,e);}}
function stable(v:unknown):unknown {
  if(Array.isArray(v))return v.map(stable);
  if(v&&typeof v==='object')return Object.fromEntries(Object.entries(v).filter(([k])=>!['elapsedMs','startedAt','completedAt'].includes(k)).map(([k,q])=>[k,stable(q)]));
  return v;
}
const project=createMultiAoiSiO2OnSiProject();
project.fittingConfig={...project.fittingConfig,bsplineMethod:'manual',bsplineKkMode:'auto',bsplineResolutionEv:.3};
let manual=structuredClone(project);
await test('One typed registry contains the actual six public stages and closed oscillator pages',()=>{
  assert.deepEqual(workflowStageList.map(s=>s.id),['data','coarse','cauchy','bspline','genosc','physical']);
  assert.deepEqual(workflowStageList.map(s=>s.available),[true,true,true,true,false,false]);
  for(const s of workflowStageList){assert.equal(typeof s.execute,'function');assert.ok(s.name);assert.ok(s.invalidatedBy.length);}
});
await test('Isolated manual execution rejects a missing prerequisite and closed stages',async()=>{
  await assert.rejects(()=>runManualWorkflowStage(project,'bspline'),/資料檢查/);
  await assert.rejects(()=>runManualWorkflowStage(project,'genosc'),/等流程統一後開放/);
  await assert.rejects(()=>runManualWorkflowStage(project,'physical'),/等流程統一後開放/);
});
await test('Registry and separately serialized manual stages produce bitwise identical Cauchy and B-spline results',async()=>{
  const automaticProgress:WorkflowProgress[]=[],manualProgress:WorkflowProgress[]=[];
  const r=createWorkflowRuntime({ambient:project.ambient,layers:project.layers,substrate:project.substrate,points:project.experimentData!.points,config:project.fittingConfig,targetModelId:'gaussian',selectedAois:project.fittingConfig.activeFitAois,onProgress:p=>automaticProgress.push(p)});
  const data=await workflowStages.data.execute({runtime:r});
  const coarse=await workflowStages.coarse.execute({runtime:r,data});
  const cauchy=await workflowStages.cauchy.execute({runtime:r,data,coarse});
  const bspline=await workflowStages.bspline.execute({runtime:r,data,coarse,cauchy});
  for(const id of ['data','coarse','cauchy','bspline'] as const)manual=JSON.parse(JSON.stringify(await runManualWorkflowStage(manual,id,p=>manualProgress.push(p))));
  assert.deepEqual(manualProgress,automaticProgress);
  assert.deepEqual(manual.manualWorkflow!.checkpoints.cauchy!.cauchyLayers,cauchy.cauchyLayers);
  assert.deepEqual(stable(manual.manualWorkflow!.checkpoints.bspline),stable(JSON.parse(JSON.stringify(bspline))));
  assert.deepEqual(manual.layers,project.layers);assert.deepEqual(manual.fittingResult,project.fittingResult);
  assert.ok(manualStagePreview(manual,'bspline')!.manualMse.n>0);
});
await test('Rerunning an upstream stage invalidates all downstream stages and preserves its original seed',async()=>{
  const old=manual.manualWorkflow!.checkpoints.coarse;
  const rerun=await runManualWorkflowStage(manual,'coarse');
  assert.deepEqual(rerun.manualWorkflow!.checkpoints.coarse,old);
  for(const id of ['cauchy','bspline','genosc','physical'] as const){assert.equal(rerun.manualWorkflow!.records[id]!.valid,false);assert.match(rerun.manualWorkflow!.records[id]!.reason!,/上游/);}
  await assert.rejects(()=>runManualWorkflowStage(rerun,'bspline'),/Cauchy/);
});
await test('Configuration edits invalidate the affected stage; restored checkpoints remain valid',()=>{
  const edited={...manual,fittingConfig:{...manual.fittingConfig,bsplineResolutionEv:.2}};
  const invalid=reconcileManualStages(manual,edited);
  assert.equal(invalid.manualWorkflow!.records.cauchy!.valid,true);
  assert.equal(invalid.manualWorkflow!.records.bspline!.valid,false);
  assert.equal(manualStagePreview(invalid,'bspline'),null);
  const restored=reconcileManualStages(invalid,manual);assert.equal(restored.manualWorkflow!.records.bspline!.valid,true);
  const comparisonOnly=reconcileManualStages(manual,{...manual,fittingConfig:{...manual.fittingConfig,engineeringTargetMse:2}});assert.equal(comparisonOnly.manualWorkflow!.records.bspline!.valid,true);
  const range=reconcileManualStages(manual,{...manual,fittingConfig:{...manual.fittingConfig,startingWavelengthMin:400}});
  for(const id of ['data','coarse','cauchy','bspline'] as const)assert.equal(range.manualWorkflow!.records[id]!.valid,false);
});
await test('Exactly one stage page renders, closed pages have no executable fitting controls, and details start collapsed',()=>{
  for(let stage=0;stage<6;stage++){
    const p={...manual,manualWorkflow:{...manual.manualWorkflow!,stage}};
    const html=renderToStaticMarkup(createElement(ExpertFittingPanel,{project:p,onChange(){},disabled:false,onCancel(){},async onRunStage(){}}));
    assert.equal((html.match(/data-stage-page=/g)??[]).length,1);assert.ok(html.includes(`data-stage-page="${workflowStageList[stage].id}"`));
    if(stage>=4){assert.match(html,/此步驟等流程統一後開放/);assert.ok(!html.includes('步驟結果指標'));assert.match(html,/disabled=""[^>]*>執行/);}
    else{assert.match(html,/手冊 MSE/);assert.match(html,/<details><summary>詳細/);}
    if(stage===3){assert.equal((html.match(/data-readonly="true"/g)??[]).length,2);assert.match(html,/KK OFF 結果/);assert.match(html,/KK ON 結果/);}
  }
});
await test('Old expert JSON loads with its fields and other project meanings unchanged',()=>{
  const p=createMultiAoiSiO2OnSiProject();p.expert={...session(p),stage:2,records:[{stage:0,rawMse:1,message:'保留舊紀錄',at:'2020-01-01'}]};
  p.expert.candidates=[{id:'existing',name:'既有候選',stage:2,snapshot:snapshot(p)}];
  const old=JSON.parse(JSON.stringify(p)),loaded=importProjectJson(JSON.stringify(p));
  assert.deepEqual(loaded.expert,old.expert);assert.deepEqual(loaded.layers,old.layers);assert.deepEqual(loaded.substrate,old.substrate);assert.deepEqual(loaded.fittingConfig,old.fittingConfig);
  assert.equal(manualSession(loaded).candidates[0].stage,3);assert.deepEqual(manualSession(loaded).candidates[0].snapshot,old.expert.candidates[0].snapshot);
});
await test('Manual root has document scrolling and no drag handlers or old Expert execution entry',()=>{
  const css=fs.readFileSync('src/index.css','utf8'),panel=fs.readFileSync('src/components/ExpertFittingPanel.tsx','utf8'),app=fs.readFileSync('src/App.tsx','utf8');
  assert.match(css,/\.expert-panel\.manual-stage-panel\{height:auto;overflow:visible;overscroll-behavior:auto;/);
  assert.ok(!panel.includes('overflow-auto'));assert.ok(!panel.includes('onPointer'));assert.ok(!panel.includes('runExpertStage'));
  assert.match(app,/compute\.run\('manual-stage'/);assert.ok(!app.includes("compute.run('expert'"));
});
const d='.qa/manual_method/stage_pages';fs.mkdirSync(d,{recursive:true});fs.writeFileSync(d+'/new-tests.json',JSON.stringify(results,null,2));fs.writeFileSync(d+'/manual-sio2-project.json',JSON.stringify(manual));
if(results.some(r=>!r.passed))process.exitCode=1;
