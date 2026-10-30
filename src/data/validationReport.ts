import {resolvedObjective,DEG2_TO_NCS} from '../fitting/measurementObjective';
import type {EllipsometryProject} from '../types/ellipsometry';
import {isGenOscParameterization} from '../fitting/genOscWorkflow';
import {APP_VERSION,BUILD_COMMIT,BUILD_TIME} from '../version';
import {calculateSpectrum} from '../solver/calculator';
import {computeMultiAoiResidualMetrics} from '../fitting/residual';
import {modelRegistry} from '../modelRegistry/registry';
import {values} from '../fitting/expertWorkflow';
import {downloadFile} from './export';
import {describeSubstrateOxide} from '../solver/substrateOxide';
import {fitAssessment} from '../fitting/fitPresentation';
export function createValidationReport(project:EllipsometryProject) {
  const input=project.experimentData?.points??[];
  if(!input.length)throw new Error('Import experimental data before exporting a validation report');
  // Independently recompute all input points from the final saved parameter set.
  const comparison=calculateSpectrum(project.ambient,project.layers,project.substrate,input);
  if(comparison.some(p=>![p.psiExp,p.deltaExp,p.psiCalc,p.deltaCalc].every(Number.isFinite)))throw new Error('Validation report requires finite measured and calculated spectra');
  const metrics=computeMultiAoiResidualMetrics(comparison,project.fittingConfig.activeFitAois,project.fittingConfig.fitWeighting,project.fittingConfig.psiWeight,project.fittingConfig.deltaWeight,project.fittingResult?.numParameters??project.fittingResult?.parameters.filter(p=>p.fitted).length??0);
  const ncsResult=project.fittingResult?.fitObjective==='ncs'?project.fittingResult:undefined;
  const assessment=fitAssessment({...project.fittingResult,weightingMode:ncsResult?'uniform':metrics.weightingMode});
  const wavelengths=Array.from(new Set(input.map(p=>p.wavelength))).sort((a,b)=>a-b);
  return {
    ...(!project.expert?{fitObjective:project.fittingResult?.fitObjective??resolvedObjective(project.fittingConfig),objectiveDefaulted:project.fittingResult?.objectiveDefaulted??project.fittingConfig.fitObjective===undefined,
    manualMse:project.fittingResult?.manualMse??null,bandMse:project.fittingResult?.bandMse??null,n:project.fittingResult?.manualMse?.n??null,m:project.fittingResult?.manualMse?.m??null,MSE:project.fittingResult?.manualMse?.mse??null,thresholdDecisions:project.fittingResult?.thresholdDecisions,mainResultSource:'physical' as const,
    resultStatus:project.fittingResult?'valid':project.automaticFit?.invalidation?'invalidated':'unfitted',
    automaticExecution:project.fittingResult?.execution??project.automaticFit?.execution??null,
    currentFittingConfig:structuredClone(project.fittingConfig),
    mainResultSummary:project.fittingResult?.execution?.summary??null,
    rawMse:project.fittingResult?.rawMse??null,
    targetMseConversion:{status:'暫時換算，階段 3/5 依手冊重新檢討',legacyDegreeSquared:project.fittingResult?.execution?.fittingConfig.targetMse??project.fittingConfig.targetMse??10,
      manualMseThreshold:project.fittingResult?.manualMse&&project.fittingResult.manualMse.dof>0?1000*Math.sqrt(DEG2_TO_NCS*(project.fittingResult.execution?.fittingConfig.targetMse??10)*3*project.fittingResult.manualMse.n/project.fittingResult.manualMse.dof):null},manualMseDefinition:'sqrt(NCS RSS/(3n-m))*1000; n counts wavelength × AOI; sigma and weights ignored; band MSE uses 3nb without m',
    invalidation:project.automaticFit?.invalidation??null,
    historicalAutomaticResult:project.automaticFit?.invalidation?project.automaticFit.result:undefined}:{}),
    bsplineMethod:project.fittingResult?.bsplineMethod,
    winningStartGroup:project.fittingResult?.winningStartGroup,
    physicalCandidates:project.fittingResult?.physicalCandidates,
    genOsc:isGenOscParameterization(project.fittingResult?.genOsc)?project.fittingResult.genOsc:undefined,genOscByModel:project.fittingResult?.genOscByModel,
    substrateOxide:describeSubstrateOxide(project.substrate,project.fittingResult?.statistics),substrateOxideAtFit:project.fittingResult?.substrateOxide,
    application:'AutoEllipso',version:APP_VERSION,buildCommit:BUILD_COMMIT,buildTime:BUILD_TIME,generatedAt:new Date().toISOString(),
    underdetermined:metrics.underdetermined,underdeterminedWarning:metrics.underdetermined?'欠定：總觀測數 − 參數數 ≤ 0；數值保留，不應直接判讀充分性':undefined,
    freeFormUnderdetermined:project.fittingResult?.freeFormUnderdetermined,
    fitAdequacy:assessment.fitAdequacy,fitAdequacyWarning:assessment.description,
    freeFormFitAdequacy:project.fittingResult?.freeFormFitAdequacy,freeFormFitAdequacyWarning:project.fittingResult?.freeFormFitAdequacyWarning,
    initialization:project.fittingResult?.initialization,
    transparent_shortcut_used:project.fittingResult?.transparent_shortcut_used,transparent_shortcut_reason:project.fittingResult?.transparent_shortcut_reason,
    transparentResidualDiagnostic:project.fittingResult?.transparentResidualDiagnostic,
    freeFormOpticalConstants:project.fittingResult?.freeFormOpticalConstants,
    freeFormWarning:project.fittingResult?.freeFormWarning,
    freeFormOrigin:project.fittingResult?.freeFormOrigin,freeFormRefinement:project.fittingResult?.freeFormRefinement,
    freeFormSelectedSetting:project.fittingResult?.freeFormRefinement?.selectedSetting,
    freeFormStatistics:project.fittingResult?.freeFormStatistics,
    splineStages:project.fittingResult?.bsplineDiagnostic?.knotRefinementHistory,
    freeFormModel:project.fittingResult?.freeFormModel,
    freeFormCoefficientBounds:project.fittingResult?.freeFormCoefficientBounds,
    opticalModelComparison:project.fittingResult?.opticalModelComparison,
    statistics:project.fittingResult?.statistics,convergenceStatus:project.fittingResult?.convergenceStatus,
    calculationLocation:'This browser; no uploaded measurement data',projectName:project.name,
    measurementAoi:Array.from(new Set(input.map(p=>p.aoi))).sort((a,b)=>a-b),selectedFitAoi:metrics.selectedAois,
    wavelengthRangeNm:[wavelengths[0],wavelengths[wavelengths.length-1]],substrate:project.substrate,ambient:project.ambient,
    filmStack:project.layers.map(layer=>({id:layer.id,name:layer.name,initialThicknessNm:project.fittingResult?.parameters.find(p=>p.layerId===layer.id&&p.paramId==='thickness')?.initialValue??layer.thicknessInitial,
      finalThicknessNm:layer.thickness,selectedPhysicalModel:{id:layer.modelId,name:modelRegistry.get(layer.modelId)?.name},oscillatorParameters:layer.parameters,
      containsNoncausalCorrection:layer.modelId==='bspline'||!!layer.parameters._baseEnabled?.current||Object.keys(layer.parameters).some(key=>/^p\d+_type$/.test(key)&&layer.parameters[key].current===4&&layer.parameters[key.replace('_type','_enabled')]?.current),
      finalNk:wavelengths.map(wavelength=>{const optical=modelRegistry.get(layer.modelId)!.calculate(wavelength,values(layer));return {wavelength,...optical};})})),
    mseWoollam:ncsResult?.mseWoollam??metrics.mseWoollam,reducedChiSquare:ncsResult?.reducedChiSquare??metrics.reducedChiSquare,chiSquare:ncsResult?.chiSquare??metrics.chiSquare,dof:ncsResult?.dof??metrics.dof,
    psiDeltaComparisonMetrics:ncsResult?metrics:undefined,
    weightingMode:ncsResult?'uniform':metrics.weightingMode,weightingWarning:ncsResult?.weightingWarning??metrics.weightingWarning,converged:project.fittingResult?.converged??false,
    perAoiMseWoollam:Object.fromEntries(Object.entries(metrics.perAoi).map(([a,m])=>[a,m.mseWoollam])),
    finalRawMse:metrics.rawMse,psiRmse:Math.sqrt(metrics.psiMse),deltaRmse:Math.sqrt(metrics.deltaMse),individualAoiMse:metrics.perAoi,
    finalComparison:comparison,fittingStatus:project.fittingResult?.convergenceStatus??(project.automaticFit?.invalidation?'invalidated':'manual'),legacyStatusDeprecated:true,fittingResult:project.fittingResult,
    finalFreshForwardVerified:true,rawMseDefinition:'sum(Psi residual^2 + shortest circular Delta residual^2) / (2 * point count), in degree^2',
  };
}
export function downloadValidationReport(report:unknown) {downloadFile('AutoEllipso_V2.1_validation_report.json',typeof report==='string'?report:JSON.stringify(report,null,2),'application/json');}
