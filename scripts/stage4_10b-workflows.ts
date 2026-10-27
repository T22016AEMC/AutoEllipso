import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {createUserProject,projectWithImportedCsv} from '../src/data/userProjects';
import {createSiO2OnSiProject} from '../src/data/defaultProjects';
import {runAutomatedEllipsometryFit} from '../src/fitting/autoWorkflow';
import {runExpertStage} from '../src/fitting/expertWorkflow';
mkdirSync('.qa/stage4_10b',{recursive:true});
const sample=createSiO2OnSiProject(),p=projectWithImportedCsv(createUserProject(),sample.experimentData!);
const mode=process.argv[2];
const start=performance.now();
if(mode==='automatic') {
 const out=await runAutomatedEllipsometryFit({ambient:p.ambient,layers:p.layers,substrate:p.substrate,points:p.experimentData!.points,config:p.fittingConfig,targetModelId:'gaussian',selectedAois:[70]});
 assert.equal(out.fittingResult.substrateOxide!.enabled,true);assert.equal(out.fittingResult.substrateOxide!.thicknessNm,2);
 assert.ok(out.updatedPoints.every(q=>Number.isFinite(q.psiCalc)&&Number.isFinite(q.deltaCalc)));
 assert.ok(Number.isFinite(out.fittingResult.rawMse));
 const summary={mode,elapsedMs:performance.now()-start,rawMse:out.fittingResult.rawMse,thicknessNm:out.updatedLayers[0].thickness,converged:out.fittingResult.converged,substrateOxide:out.fittingResult.substrateOxide};
 writeFileSync('.qa/stage4_10b/automatic-output.json',JSON.stringify(out));writeFileSync('.qa/stage4_10b/automatic.json',JSON.stringify(summary,null,2));console.log(JSON.stringify(summary,null,2));
}else if(mode==='expert') {
 let out=p;for(const stage of [0,1,2,3,4,5]){out=await runExpertStage(out,stage,0);console.log('Expert stage '+stage+' finished');}
 assert.equal(out.fittingResult!.substrateOxide!.enabled,true);assert.equal(out.fittingResult!.substrateOxide!.thicknessNm,2);
 assert.ok(out.experimentData!.points.every(q=>Number.isFinite(q.psiCalc)&&Number.isFinite(q.deltaCalc)));
 assert.ok(Number.isFinite(out.fittingResult!.rawMse));
 const summary={mode,elapsedMs:performance.now()-start,rawMse:out.fittingResult!.rawMse,thicknessNm:out.layers[0].thickness,converged:out.fittingResult!.converged,substrateOxide:out.fittingResult!.substrateOxide};
 writeFileSync('.qa/stage4_10b/expert-output.json',JSON.stringify(out));writeFileSync('.qa/stage4_10b/expert.json',JSON.stringify(summary,null,2));console.log(JSON.stringify(summary,null,2));
}else throw new Error('Specify automatic or expert');
