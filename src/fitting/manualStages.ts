import {createWorkflowRuntime, type WorkflowRuntime, type DataStageOutput,
  type CoarseStageOutput, type CauchyStageOutput, type BsplineStageOutput, type WorkflowProgress} from './autoWorkflow';
import {workflowStages, workflowStageList, type WorkflowStageId} from './workflowStages';
import type {EllipsometryProject, Layer} from '../types/ellipsometry';
import {calculateSpectrum} from '../solver/calculator';
import {bandMse,manualMse} from './measurementObjective';
import {computeResidualMetrics} from './residual';

export type OpenStageId='data'|'coarse'|'cauchy'|'bspline';
type RuntimeSnapshot=Pick<WorkflowRuntime,'thresholdDecisions'|'numericalFailures'|'logs'|'substrate'|'workingLayers'>&{
  counters:Omit<WorkflowRuntime['counters'],'bestProgressMse'>&{bestProgressMse:number|null};
};
type BsplineSnapshot=Omit<BsplineStageOutput,'manualFit'>&{manualFit?:Omit<NonNullable<BsplineStageOutput['manualFit']>,'residual'>};
export interface ManualStageState {
  inputSignatures?:string[];
  checkpoints:{data?:DataStageOutput;coarse?:CoarseStageOutput;cauchy?:CauchyStageOutput;bspline?:BsplineSnapshot};
  runtimeAfter:Partial<Record<OpenStageId,RuntimeSnapshot>>;
  records:Partial<Record<WorkflowStageId,{valid:boolean;reason?:string}>>;
}
export const emptyManualStages=():ManualStageState=>({checkpoints:{},runtimeAfter:{},records:{}});
export function manualSession(p:EllipsometryProject):NonNullable<EllipsometryProject['manualWorkflow']>{
  return p.manualWorkflow??{...emptyManualStages(),stage:0,candidates:(p.expert?.candidates??[]).map(c=>({...c,stage:[0,2,3,4,5,5][c.stage]??0}))};
}
const jsonClone=<T,>(value:T):T=>JSON.parse(JSON.stringify(value));
const openIds=workflowStageList.filter(s=>s.available).map(s=>s.id as OpenStageId);

/** Presentation/forward-result fields never invalidate measured-input checkpoints. */
export function manualInputSignatures(p:EllipsometryProject):string[] {
  const c=p.fittingConfig;
  const data=JSON.stringify([p.id,p.ambient,p.layers,p.substrate,p.experimentData?.filename,p.experimentData?.importedAt,p.experimentData?.points.map(q=>[q.wavelength,q.aoi,q.psiExp,q.deltaExp,q.psiSigma,q.deltaSigma,q.weight]),c.fitWavelengthMin,c.fitWavelengthMax,c.activeFitAois,c.sampleStructure,c.startingWavelengthMin,c.startingWavelengthMax,c.minThickness,c.maxThickness]);
  const coarse=JSON.stringify([data,c.startingWavelengthMin,c.startingWavelengthMax,c.minThickness,c.maxThickness,c.fitObjective,c.fitWeighting,c.psiWeight,c.deltaWeight]);
  const bspline=JSON.stringify([coarse,Object.fromEntries(Object.entries(c).filter(([key])=>key!=='engineeringTargetMse'))]);
  return [data,coarse,coarse,bspline];
}
export function invalidateManualFrom(state:ManualStageState,id:WorkflowStageId,reason:string):ManualStageState {
  const next=jsonClone(state),start=workflowStageList.findIndex(q=>q.id===id);
  for(const stage of workflowStageList.slice(start))next.records[stage.id as WorkflowStageId]={valid:false,reason};
  return next;
}
export function reconcileManualStages(previous:EllipsometryProject,next:EllipsometryProject):EllipsometryProject {
  if(!next.manualWorkflow)return next;
  const a=next.manualWorkflow.inputSignatures??manualInputSignatures(previous),b=manualInputSignatures(next),i=a.findIndex((s,j)=>s!==b[j]);
  if(i<0)return next;
  const reason=['資料、範圍、AOI、層結構或起始／膜厚範圍已改動','擬合目標或權重已改動','Cauchy 設定已改動','B-Spline 設定已改動'][i];
  return {...next,manualWorkflow:{...next.manualWorkflow,...invalidateManualFrom(next.manualWorkflow,openIds[i],reason)}};
}
function restoreRuntime(runtime:WorkflowRuntime,saved?:RuntimeSnapshot) {
  if(!saved)return;
  Object.assign(runtime.counters,saved.counters,{bestProgressMse:saved.counters.bestProgressMse??Infinity});
  runtime.thresholdDecisions.splice(0,runtime.thresholdDecisions.length,...saved.thresholdDecisions);
  runtime.numericalFailures.splice(0,runtime.numericalFailures.length,...saved.numericalFailures);
  runtime.logs.splice(0,runtime.logs.length,...saved.logs);
  Object.assign(runtime.substrate,jsonClone(saved.substrate));
  saved.workingLayers.forEach((layer,i)=>Object.assign(runtime.workingLayers[i],jsonClone(layer)));
}
function runtimeSnapshot(r:WorkflowRuntime):RuntimeSnapshot {
  return jsonClone({counters:{...r.counters,bestProgressMse:Number.isFinite(r.counters.bestProgressMse)?r.counters.bestProgressMse:null},thresholdDecisions:r.thresholdDecisions,numericalFailures:r.numericalFailures,logs:r.logs,substrate:r.substrate,workingLayers:r.workingLayers});
}

/** Executes exactly one open registry entry; no upstream optimization is replayed. */
export async function runManualWorkflowStage(project:EllipsometryProject,id:WorkflowStageId,onProgress?:(p:WorkflowProgress)=>void,shouldStop?:()=>boolean):Promise<EllipsometryProject> {
  const stage=workflowStages[id];if(!stage.available)throw new Error('此步驟等流程統一後開放');
  const p=jsonClone(project),saved=manualSession(p);
  const index=openIds.indexOf(id as OpenStageId);
  for(const required of openIds.slice(0,index))if(!saved.records[required]?.valid)throw new Error(`請先執行「${workflowStages[required].name}」：${saved.records[required]?.reason??'尚未完成'}`);
  const runtime=createWorkflowRuntime({ambient:p.ambient,layers:p.layers,substrate:p.substrate,points:p.experimentData?.points??[],config:p.fittingConfig,
    targetModelId:p.fittingConfig.finalPhysicalModelSelection==='auto'?'auto':p.fittingConfig.finalPhysicalModelSelection||p.layers[0]?.modelId||'gaussian',
    selectedAois:p.fittingConfig.activeFitAois,onProgress,shouldStop});
  restoreRuntime(runtime,index>0?saved.runtimeAfter[openIds[index-1]]:undefined);
  // A stage receives private copies, so rerunning it always starts at the saved upstream checkpoint.
  const data=jsonClone(saved.checkpoints.data??null),coarse=jsonClone(saved.checkpoints.coarse??null),cauchy=jsonClone(saved.checkpoints.cauchy??null);
  let output:unknown;
  if(id==='data')output=await workflowStages.data.execute({runtime});
  else if(id==='coarse')output=await workflowStages.coarse.execute({runtime,data:data!});
  else if(id==='cauchy')output=await workflowStages.cauchy.execute({runtime,data:data!,coarse:coarse!});
  else {
    coarse!.cauchyLayers=jsonClone(cauchy!.cauchyLayers);
    output=await workflowStages.bspline.execute({runtime,data:data!,coarse:coarse!,cauchy:cauchy!});
  }
  const next=invalidateManualFrom(saved,id,'上游步驟已重新執行，請重新執行此步驟');
  if(data)next.checkpoints.data=data;
  Object.assign(next.checkpoints,{[id]:jsonClone(output)});
  next.runtimeAfter[id as OpenStageId]=runtimeSnapshot(runtime);
  next.records[id]={valid:true};
  next.inputSignatures=manualInputSignatures(p);
  return {...p,manualWorkflow:{...saved,...next,stage:index}};
}

export function manualStagePreview(project:EllipsometryProject,id:WorkflowStageId) {
  const state=project.manualWorkflow;
  if(!state?.records[id]?.valid)return null;
  const data=state.checkpoints.data!;
  let layers:Layer[]=project.layers,m=0;
  if(id==='coarse') {
    const coarse=state.checkpoints.coarse!;layers=jsonClone(coarse.cauchyLayers);const l=layers[0];
    l.thickness=coarse.bestCauchyT;l.parameters.A.current=coarse.bestCauchyA;l.parameters.B.current=coarse.bestCauchyB;l.parameters.C.current=.0001;m=2;
  } else if(id==='cauchy'){layers=state.checkpoints.cauchy!.cauchyLayers;m=4;}
  else if(id==='bspline'){layers=state.checkpoints.bspline!.bsplineLayers;const b=state.checkpoints.bspline!;m=b.manualFit?.variables.filter(q=>q.max>q.min).length??1+2*b.activeKnots.length;}
  const substrate=state.runtimeAfter[id as OpenStageId]?.substrate??project.substrate;
  const points=id==='data'?data.fittingPoints:calculateSpectrum(project.ambient,layers,substrate,data.fittingPoints);
  return {layers,substrate,points,manualMse:manualMse(points,m),bands:bandMse(points),raw:computeResidualMetrics(points,project.fittingConfig.fitWeighting,project.fittingConfig.psiWeight,project.fittingConfig.deltaWeight,m)};
}
