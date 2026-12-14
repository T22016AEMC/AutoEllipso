/**
 * Free-form comparison on demand.
 *
 * Automatic no longer runs the free-form refinement (the M2/ladder fits, "physical_seeded" and "ladder_v2").
 * The physical model is the only main result and default export. The refinement below is the unchanged
 * former Automatic step, executed only when the user asks for it on the result page (in a Worker), from the
 * very same fitted result: the final layers, substrate and fit points of that run.
 */
import type {Ambient,EllipsometryDataPoint,FittingConfig,FittingResult,Layer,Substrate} from '../types/ellipsometry';
import {runFreeFormLadder,freeFormSteps} from './freeFormLadder';
import {chooseFreeFormOrigin,type FreeFormRefinement} from './freeFormRefine';
import {compareOpticalModels,assessFitAdequacy,type OpticalConstantPoint} from './freeFormOptics';
import {objectiveMetrics,objectiveWeights,resolvedObjective,type FitObjective} from './measurementObjective';
import type {ResidualMetrics} from './residual';
import type {FitStatistics} from './statistics';
import type {WorkflowProgress} from './autoWorkflow';
import {createWorkflowRuntime,executeDataStage} from './autoWorkflow';
import {calculateSpectrum} from '../solver/calculator';

/** Serializable snapshot stored with an Automatic result so the comparison can be computed later. */
export interface FreeFormComparisonContext {
  /** Wavelengths of the free-form / physical comparison curves. */
  freeWavelengths:number[];
  thicknessBounds:{min:number;max:number};
  /** Knot count of the B-spline free-form model that precedes the refinement. */
  activeKnots:number;
  /** Metrics of that B-spline model on the fit points (the "ladder" score source). */
  baselineMetrics:ResidualMetrics;
  weightingMode:ResidualMetrics['weightingMode'];
  finalThickness:number;
  /** The B-spline stage skipped free-form (too little data); the refinement then only records ladder selection. */
  skipped:boolean;
}

export interface FreeFormState {
  freeFormRefinement:FreeFormRefinement;
  selectedFreeMetrics:ResidualMetrics;
  freeFormOpticalConstants?:OpticalConstantPoint[];
  freeFormStatistics?:FitStatistics;
  freeFormModel?:FittingResult['freeFormModel'];
  freeFormCoefficientBounds:NonNullable<FittingResult['freeFormCoefficientBounds']>;
}

export interface FreeFormRefinementInput {
  ambient:Ambient;
  finalLayers:Layer[];
  substrate:Substrate;
  primaryLayerIndex:number;
  fittingPoints:EllipsometryDataPoint[];
  config:FittingConfig;
  objective:FitObjective;
  useNcs:boolean;
  context:FreeFormComparisonContext;
  freeFormWarning?:string;
  state:FreeFormState;
  shouldStop?:()=>boolean;
  reportProgress:(progress:Partial<WorkflowProgress>)=>void;
  log:(message:string)=>void;
}

/** The former Automatic free-form step (both branches), moved verbatim; only its inputs are now explicit. */
export async function runFreeFormRefinement(input:FreeFormRefinementInput):Promise<FreeFormState> {
  const {ambient,finalLayers,substrate,primaryLayerIndex,fittingPoints,config,objective,useNcs,context,freeFormWarning,shouldStop,reportProgress,log}=input;
  const {freeWavelengths}=context,tMin=context.thicknessBounds.min,tMax=context.thicknessBounds.max,finalThickness=context.finalThickness;
  const finalMetrics={weightingMode:context.weightingMode};
  const activeKnots={length:context.activeKnots};
  const freeFormRefinement=structuredClone(input.state.freeFormRefinement);
  let {selectedFreeMetrics,freeFormOpticalConstants,freeFormStatistics,freeFormModel,freeFormCoefficientBounds}=input.state;
  if(freeFormWarning) {
    const skipped=await runFreeFormLadder({ambient,layers:finalLayers,substrate,primaryLayerIndex,points:fittingPoints,config,objective,thicknessBounds:{min:tMin,max:tMax},shouldStop},
      finalMetrics.weightingMode==='sigma'?'sigma':'sigmaHat',()=>{});
    freeFormRefinement.ladderV2=skipped.selection;
  }
  if(!freeFormWarning) {
    reportProgress({stage:'stage_free_form_refine',stageName:'自由形式精修',stepNumber:8,progressPercent:96,
      currentThickness:finalThickness,message:'物理模型僅作起點：全資料自由形式精修'});
    try {
      // The existing M2 is the identical (40,1) source; reuse it instead of fitting it twice.
      const fullLadder=freeFormSteps(2*fittingPoints.length)[0].count===40;
      const sigma=finalMetrics.weightingMode==='sigma',N=(useNcs?3:2)*fittingPoints.length;
      const ladder=await runFreeFormLadder({ambient,layers:finalLayers,substrate,primaryLayerIndex,points:fittingPoints,config,objective,
        outputWavelengths:freeWavelengths,thicknessBounds:{min:tMin,max:tMax},shouldStop},sigma?'sigma':'sigmaHat',(step,index,total)=>{
          reportProgress({stage:'stage_free_form_refine',stageName:'自由形式階梯',stepNumber:8,
            progressPercent:96+2*(index+1)/total,currentThickness:finalThickness,
            message:`自由形式階梯 ${index+1}/${total}：M=${step.count}，s=${step.scale}，${step.status}`});
        });
      const refined=fullLadder?ladder.baseline:undefined;
      if(refined)freeFormRefinement.physicalSeeded={mseWoollam:refined.metrics.mseWoollam,rawMse:refined.metrics.rawMse,
        thickness:refined.model.layers[primaryLayerIndex].thickness,converged:refined.result.converged,
        status:refined.result.status,iterations:refined.result.iterations,elapsedMs:refined.elapsedMs};
      freeFormRefinement.ladderV2=ladder.selection;
      const score=(metrics:typeof selectedFreeMetrics)=>sigma?metrics.mseWoollam:
        ladder.selection.sigmaHat2===null||metrics.dof<=0?null:Math.sqrt((useNcs?metrics.chiSquare:metrics.rawMse*N)/ladder.selection.sigmaHat2/metrics.dof);
      const oldScore=score(selectedFreeMetrics),seedScore=refined?score(refined.metrics):null,newScore=ladder.output?score(ladder.output.metrics):null;
      freeFormRefinement.comparisonScores={ladder:oldScore,physical_seeded:seedScore,ladder_v2:newScore};
      freeFormRefinement.origin=refined?chooseFreeFormOrigin(oldScore??Infinity,seedScore??Infinity):'ladder';
      let chosen=freeFormRefinement.origin==='physical_seeded'?refined:undefined;
      freeFormRefinement.selectedSetting=chosen?{count:40,scale:1}:{count:activeKnots.length,scale:1};
      // Ties with the existing sources retain their established source rule.
      if(ladder.output&&(ladder.selection.fallback||(newScore!==null&&newScore<Math.min(oldScore??Infinity,seedScore??Infinity)))) {
        chosen=ladder.output;freeFormRefinement.origin=chosen===refined?'physical_seeded':'ladder_v2';freeFormRefinement.selectedSetting=ladder.selection.selected!;
      }
      if(ladder.selection.noAvailableCandidate){
        freeFormRefinement.warning='無可用候選（小節點階梯基準不合法）；未執行 fallback';
        freeFormRefinement.skipped=true;freeFormRefinement.origin=undefined;freeFormRefinement.selectedSetting=undefined;
        freeFormOpticalConstants=undefined;freeFormStatistics=undefined;freeFormModel=undefined;freeFormCoefficientBounds=[];
      }
      else if(ladder.selection.sigmaUnavailable)freeFormRefinement.warning='σ̂不可用，退回階梯基準';
      if(chosen) {
        freeFormOpticalConstants=chosen.curve;freeFormStatistics=chosen.statistics;
        freeFormModel=chosen.model;freeFormCoefficientBounds=chosen.coefficientBounds;selectedFreeMetrics=chosen.metrics;
      }
    } catch(error) {
      if(shouldStop?.())throw error;
      freeFormRefinement.warning=`自由形式精修失敗，保留階梯結果：${error instanceof Error?error.message:String(error)}`;
      log('⚠ '+freeFormRefinement.warning);
    }
    freeFormOpticalConstants=freeFormOpticalConstants?.map(p=>({...p,freeFormOrigin:freeFormRefinement.origin,underdetermined:selectedFreeMetrics.underdetermined}));
    log(`自由形式來源：${freeFormRefinement.origin}；階梯 MSE_W=${freeFormRefinement.ladder!.mseWoollam}；精修 MSE_W=${freeFormRefinement.physicalSeeded?.mseWoollam??'未取得'}`);
  }
  return {freeFormRefinement,selectedFreeMetrics,freeFormOpticalConstants,freeFormStatistics,freeFormModel,freeFormCoefficientBounds};
}

export interface FreeFormOnDemandInput {
  ambient:Ambient;
  /** The fitted layers of the Automatic run (`updatedLayers`). */
  layers:Layer[];
  /** The fitted substrate of the Automatic run (`updatedSubstrate`). */
  substrate:Substrate;
  points:EllipsometryDataPoint[];
  config:FittingConfig;
  fittingResult:FittingResult;
  shouldStop?:()=>boolean;
  onProgress?:(progress:WorkflowProgress)=>void;
}

/**
 * Computes the free-form comparison for a finished Automatic result and returns the FittingResult fields it
 * changes. Throws if the result carries no comparison context (e.g. a manual-method result, whose B-spline
 * comparison already exists without any refinement).
 */
export async function computeFreeFormComparison(input:FreeFormOnDemandInput):Promise<Partial<FittingResult>> {
  const result=input.fittingResult,context=result.freeFormComparisonContext;
  if(!context||!result.freeFormRefinement)throw new Error('此結果沒有可按需計算的 free-form 對照（僅舊版 B-spline 路徑的自動結果提供）');
  if(input.shouldStop?.())throw new Error('使用者中止擬合');
  const objective=resolvedObjective(input.config);
  const logs:string[]=[];
  // Same data stage as the Automatic run: identical validation, AOI selection and fit-point filtering.
  const runtime=createWorkflowRuntime({ambient:input.ambient,layers:input.layers,substrate:input.substrate,points:input.points,config:input.config,
    targetModelId:input.layers[0]?.modelId,selectedAois:result.selectedAois,shouldStop:input.shouldStop});
  const data=await executeDataStage(runtime);
  const {fittingPoints,datasetPoints,activeAois}=data;
  const finalLayers:Layer[]=JSON.parse(JSON.stringify(input.layers));
  const substrate=runtime.substrate,primaryLayerIndex=0;
  const state=await runFreeFormRefinement({ambient:input.ambient,finalLayers,substrate,primaryLayerIndex,fittingPoints,config:input.config,objective,useNcs:objective==='ncs',
    context,freeFormWarning:context.skipped?(result.freeFormWarning??result.freeFormRefinement.warning??'free-form skipped'):undefined,state:{
      freeFormRefinement:result.freeFormRefinement,selectedFreeMetrics:context.baselineMetrics,freeFormOpticalConstants:result.freeFormOpticalConstants,
      freeFormStatistics:result.freeFormStatistics,freeFormModel:result.freeFormModel,freeFormCoefficientBounds:result.freeFormCoefficientBounds??[]},
    shouldStop:input.shouldStop,reportProgress:p=>input.onProgress?.({stage:'stage_free_form_refine',stageName:'自由形式精修',stepNumber:8,totalSteps:8,progressPercent:96,
      iteration:0,currentMse:0,currentRmse:0,bestMse:0,currentThickness:context.finalThickness,message:'',...p}),log:m=>logs.push(m)});
  const {freeFormRefinement,selectedFreeMetrics,freeFormOpticalConstants,freeFormStatistics,freeFormModel,freeFormCoefficientBounds}=state;
  // Everything below is the unchanged comparison step of the former Automatic flow.
  const psiWeight=input.config.psiWeight??1,deltaWeight=input.config.deltaWeight??1;
  const finalFittingPoints=calculateSpectrum(input.ambient,finalLayers,substrate,datasetPoints)
    .filter(p=>activeAois.includes(p.aoi)&&p.wavelength>=data.fitWlMin&&p.wavelength<=data.fitWlMax);
  const freeAdequacy=freeFormStatistics?assessFitAdequacy(freeFormStatistics,objectiveWeights(fittingPoints,input.config,objective).mode):undefined;
  const freeCount=freeFormStatistics?.covariance.ids.length??0,physicalCount=result.statistics!.covariance.ids.length;
  const physicalCurve=(result.finalOpticalConstants??[]).map(({wavelength,n,k})=>({wavelength,n,k}));
  const opticalModelComparison=freeFormOpticalConstants?compareOpticalModels(freeFormOpticalConstants,physicalCurve,selectedFreeMetrics,
    objectiveMetrics(finalFittingPoints,input.config.fitWeighting,psiWeight,deltaWeight,physicalCount,objective),freeCount,physicalCount,objective):undefined;
  return {
    freeFormWarning:context.skipped?result.freeFormWarning:(freeFormRefinement.skipped?freeFormRefinement.warning:undefined),
    freeFormOrigin:freeFormRefinement.origin,freeFormRefinement,
    freeFormFitAdequacy:freeAdequacy?.fitAdequacy,freeFormFitAdequacyWarning:freeAdequacy?.warning,
    freeFormStatistics,freeFormOpticalConstants,freeFormCoefficientBounds,opticalModelComparison,freeFormModel,
    freeFormUnderdetermined:selectedFreeMetrics.underdetermined,
    possibleCauses:result.fitAdequacy==='good'||result.fitAdequacy==='unknown'?[]:opticalModelComparison?.warning?[opticalModelComparison.warning]:['實驗資料偏離或膜厚全域盆地邊界受限'],
  };
}
