import {readManualFit} from '../autofit/manualFit';
import {withEngineeringTarget,automaticParameterStability} from '../fitting/fitPresentation';
import {createUserProject} from './userProjects';
import {MANUAL_BSPLINE_ID,manualGrid} from '../models/manualBspline';
import {validateMeasuredSubstrate} from '../solver/measuredSubstrate';
import type {TransparentDisclosure} from '../fitting/transparentResidual';
import {isGenOscParameterization,genOscOptics} from '../fitting/genOscWorkflow';
import {unreliableUncertainty} from '../fitting/freeFormOptics';
import {fitAssessment} from '../fitting/fitPresentation';
import {describeSubstrateOxide} from '../solver/substrateOxide';
/**
 * AutoEllipso Export and Persistence Utilities
 *
 * Implements the required export files:
 * 1. AutoEllipso_optical_constants.csv (Wavelength, n, k)
 * 2. AutoEllipso_fitted_curve.csv (Wavelength, AOI, Psi Experimental, Psi Calculated, Psi Residual, Delta Experimental, Delta Calculated, Delta Residual)
 * 3. AutoEllipso_fitted_parameters.json (Thickness, Cauchy parameters, B-spline knots, B-spline coefficients, Selected Physical Model, Oscillator parameters, Substrate, AOI, Raw MSE, RMSE, Psi RMSE, Delta RMSE)
 */

import { EllipsometryProject, Layer, SubstrateOxideInfo, AutomaticPipelineDisclosure } from '../types/ellipsometry';
import {cubicBasis} from '../models/cubicSpline';
import { APP_VERSION } from '../version';
import {validateTaucLorentzParameters} from '../models/taucLorentz';
import { modelRegistry } from '../modelRegistry/registry';
import { computeMultiAoiResidualMetrics } from '../fitting/residual';
import { manualMse, resolvedObjective } from '../fitting/measurementObjective';
import { splineGrid, values, parameter } from '../fitting/expertWorkflow';

function automaticCsvColumns(result?:AutomaticPipelineDisclosure|null) {
  return result?.bsplineMethod?{header:',bspline_method,physical_start_group',cells:`,${result.bsplineMethod},${result.winningStartGroup??''}`}:{header:'',cells:''};
}

function genOscCsvColumns(gen?:import('../fitting/genOscWorkflow').GenOscResult,wavelength?:number) {
  const inRange=isGenOscParameterization(gen)&&wavelength!==undefined&&wavelength>=gen.wavelengthRangeNm[0]&&wavelength<=gen.wavelengthRangeNm[1];
  const q=inRange?genOscOptics(gen!.modelId,gen!.parameters,wavelength!):undefined;
  return isGenOscParameterization(gen)?{header:',genosc_model,genosc_status,genosc_order,genosc_fallback,genosc_n,genosc_k,genosc_warning_code',
    cells:','+[gen.modelId,gen.status,gen.selectedOrder,gen.fallbackToPeaks,q?.n,q?.k,gen.warnings.length?'see_json':'none']
      .map(v=>'"'+String(v??'').replaceAll('"','""')+'"').join(',')}:{header:'',cells:''};
}

/**
 * Trigger download of text file in the browser
 */
export function downloadFile(filename: string, content: string, mimeType: string = 'text/plain') {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Safari may consume the download after this click handler returns.
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

/** UTF-8 BOM so Excel opens the Chinese text correctly. Applied where CSV files are written, not to the CSV builders. */
export const UTF8_BOM = '\uFEFF';
export function withUtf8Bom(text: string): string {
  return text.startsWith(UTF8_BOM) ? text : UTF8_BOM + text;
}

/**
 * Export 1: AutoEllipso_optical_constants.csv
 * Columns: Wavelength, n, k
 */
export function exportOpticalConstantsCsv(
  opticalConstants: import('../fitting/freeFormOptics').OpticalConstantPoint[],
  filename: string = 'AutoEllipso_optical_constants.csv',
  source: 'physical'|'free_form'|'genosc' = 'physical',
  substrateOxide?:SubstrateOxideInfo,
  transparent?:TransparentDisclosure & AutomaticPipelineDisclosure,
  genOsc?:import('../fitting/genOscWorkflow').GenOscResult
): void {
  const target=filename.endsWith('.csv')?filename:filename+'.csv';
  downloadFile(target,withUtf8Bom(opticalConstantsCsv(opticalConstants,source,substrateOxide,transparent,genOsc)),'text/csv');
}

export function opticalConstantsCsv(opticalConstants:import('../fitting/freeFormOptics').OpticalConstantPoint[],source:'physical'|'free_form'|'genosc'='physical',substrateOxide?:SubstrateOxideInfo,transparent?:TransparentDisclosure & AutomaticPipelineDisclosure,genOsc?:import('../fitting/genOscWorkflow').GenOscResult):string {
  if (!opticalConstants || opticalConstants.length === 0) {
    throw new Error('無可匯出的光學常數數據 (No optical constants available)。');
  }

  const rows: string[] = [];
  const oxideHeader=substrateOxide?',substrate_oxide_enabled,substrate_oxide_thickness_nm,substrate_oxide_material,substrate_oxide_name,substrate_oxide_reference,substrate_oxide_source,substrate_oxide_license,substrate_oxide_min_nm,substrate_oxide_max_nm,substrate_oxide_thickness_mode,substrate_oxide_std_error_nm,substrate_oxide_ci95_low_nm,substrate_oxide_ci95_high_nm,substrate_oxide_fit_min_nm,substrate_oxide_fit_max_nm,substrate_oxide_boundary_hit':'';
  const csvCell=(value:unknown)=>'"'+String(value??'').replaceAll('"','""')+'"';
  // Long free-text cells (reference / source / license / shortcut reason) are filled on the first row only.
  const oxideCellsFor=(first:boolean)=>substrateOxide?','+[substrateOxide.enabled,substrateOxide.thicknessNm,substrateOxide.material,substrateOxide.name,first?substrateOxide.reference:'',first?substrateOxide.source:'',first?substrateOxide.license:'',...(substrateOxide.rangeNm??['','']),substrateOxide.fit?'fitted':'fixed',substrateOxide.stdError??'',...(substrateOxide.ci95??['','']),substrateOxide.minNm??'',substrateOxide.maxNm??'',substrateOxide.boundaryHit??false].map(csvCell).join(','):'';
  const transparentHeader=transparent?',transparent_shortcut_used,transparent_shortcut_reason':'';
  const transparentCellsFor=(first:boolean)=>transparent?','+[transparent.transparent_shortcut_used??'',first?transparent.transparent_shortcut_reason??'未記錄透明捷徑診斷':''].map(csvCell).join(','):'';
  const hasOrigin=source==='free_form'&&opticalConstants.some(p=>p.freeFormOrigin!==undefined);
  const {header:genHeader}=genOscCsvColumns(genOsc);
  const automatic=automaticCsvColumns(transparent);
  rows.push('Wavelength,n,k,k_sigma,flag,source'+(hasOrigin?',free_form_origin':'')+oxideHeader+transparentHeader+genHeader+automatic.header);
  for (const [rowIndex,pt] of opticalConstants.entries()) {
    const oxideCells=oxideCellsFor(rowIndex===0),transparentCells=transparentCellsFor(rowIndex===0);
    if(![pt.wavelength,pt.n,pt.k].every(Number.isFinite)||pt.kSigma!=null&&(!Number.isFinite(pt.kSigma)||pt.kSigma<0))throw new Error('Optical constants export requires finite values');
    // 17 significant digits preserve IEEE-754 doubles on CSV round-trip, including very small k.
    rows.push(`${pt.wavelength},${pt.n.toPrecision(17)},${pt.k.toExponential(16)},${pt.kSigma==null?'':pt.kSigma.toExponential(16)},${[pt.belowDetection?'below_detection':'',unreliableUncertainty(pt.fitAdequacy)?'unreliable':'',pt.underdetermined?'underdetermined':''].filter(Boolean).join(';')},${source}${hasOrigin?','+(pt.freeFormOrigin??''):''}${oxideCells}${transparentCells}${genOscCsvColumns(genOsc,pt.wavelength).cells}${automatic.cells}`);
  }
  return rows.join('\n');
}

/**
 * Export 2: AutoEllipso_fitted_curve.csv
 * Columns: Wavelength, AOI, Psi Experimental, Psi Calculated, Psi Residual, Delta Experimental, Delta Calculated, Delta Residual
 */
export function exportFittedCurveCsv(project: EllipsometryProject): void {
  const {csv,underdetermined}=fittedCurveCsv(project);
  if(underdetermined)window.alert('欠定：總觀測數 − 參數數 ≤ 0；匯出數值仍保留');
  downloadFile('AutoEllipso_fitted_curve.csv', withUtf8Bom(csv), 'text/csv');
}

/**
 * Statistic columns follow the project's fit objective, as the UI does:
 * - psiDelta: Raw-degree metrics (MSE Woollam, reduced χ², χ², DOF) — unchanged.
 * - ncs: the manual MSE (1000·sqrt(RSS/(3n−m)), no σ/weights), its RSS and 3n−m, over the fitted points.
 * The fitted-parameter count m is the fit result's own (numParameters), as before.
 */
export function fittedCurveCsv(project: EllipsometryProject): {csv:string;underdetermined:boolean} {
  if (!project.experimentData || project.experimentData.points.length === 0) {
    throw new Error('無可匯出的擬合光譜數據 (No fitted curves to export)。');
  }

  const rows: string[] = [];
  const config=project.fittingConfig,m=project.fittingResult?.numParameters??project.fittingResult?.parameters.filter(p=>p.fitted).length??0;
  const points=project.experimentData.points;
  const metrics=computeMultiAoiResidualMetrics(points,config.activeFitAois,config.fitWeighting,config.psiWeight,config.deltaWeight,m);
  const ncsMode=resolvedObjective(config)==='ncs';
  // NCS statistics: same point selection as the fit (AOI selection and fit wavelength range).
  const ncsPoints=points.filter(p=>metrics.selectedAois.includes(p.aoi)&&(config.fitWavelengthMin===undefined||p.wavelength>=config.fitWavelengthMin)&&(config.fitWavelengthMax===undefined||p.wavelength<=config.fitWavelengthMax));
  const ncs=ncsMode?manualMse(ncsPoints,m):undefined;
  const ncsPerAoi=(aoi:number)=>{const q=manualMse(ncsPoints.filter(p=>p.aoi===aoi),0);return q.mse??'';};
  const gen=genOscCsvColumns(project.fittingResult?.genOsc);
  const automatic=automaticCsvColumns(project.fittingResult);
  const statHeader=ncsMode
    ?'MSE Manual (x1000; NCS),Reduced Chi Square (NCS),Chi Square (NCS RSS),DOF (3n-m),Weighting Mode,AOI MSE Manual (x1000; m=0)'
    :'MSE Woollam,Reduced Chi Square,Chi Square,DOF,Weighting Mode,AOI MSE Woollam';
  rows.push('Wavelength,AOI,Psi Experimental,Psi Calculated,Psi Residual,Delta Experimental,Delta Calculated,Delta Residual,'+statHeader+',transparent_shortcut_used,transparent_shortcut_reason'+gen.header+automatic.header);

  const csvText=(value:string)=>'"'+value.replaceAll('"','""')+'"';
  project.experimentData.points.forEach((pt,rowIndex)=>{
    const psiCalc = pt.psiCalc ?? '';
    const psiRes = pt.psiResidual ?? '';
    const deltaCalc = pt.deltaCalc ?? '';
    const deltaRes = pt.deltaResidual ?? '';
    const stats=ncs
      ?`${ncs.mse??''},${ncs.dof>0?ncs.rss/ncs.dof:''},${ncs.rss},${ncs.dof},uniform,${metrics.selectedAois.includes(pt.aoi)?ncsPerAoi(pt.aoi):''}`
      :`${metrics.mseWoollam},${metrics.reducedChiSquare},${metrics.chiSquare},${metrics.dof},${metrics.weightingMode},${metrics.perAoi[pt.aoi]?.mseWoollam??''}`;
    // The long shortcut-reason text is written on the first row only.
    const reason=rowIndex===0?(project.fittingResult?.transparent_shortcut_reason??'未記錄透明捷徑診斷'):'';

    rows.push(
      `${pt.wavelength},${pt.aoi},${pt.psiExp},${psiCalc},${psiRes},${pt.deltaExp},${deltaCalc},${deltaRes},${stats},${project.fittingResult?.transparent_shortcut_used??''},${csvText(reason)}${genOscCsvColumns(project.fittingResult?.genOsc,pt.wavelength).cells}${automatic.cells}`
    );
  });

  return {csv:rows.join('\n'),underdetermined:ncs?ncs.dof<=0:metrics.underdetermined};
}

/**
 * Export 3: AutoEllipso_fitted_parameters.json
 * Contains: Thickness, Cauchy parameters, B-spline knots, B-spline coefficients,
 * Selected Physical Model, Oscillator parameters, Substrate, AOI, Raw MSE, RMSE, Psi RMSE, Delta RMSE
 */
export function exportFittedParametersJson(
  project: EllipsometryProject,
  pipelineData?: any
): void {
  const primaryLayer = project.layers[0];
  const modelDef = primaryLayer ? modelRegistry.get(primaryLayer.modelId) : null;
  const paramRecord: Record<string, number> = {};
  if (primaryLayer) {
    for (const [k, p] of Object.entries(primaryLayer.parameters)) {
      paramRecord[k] = p.current;
    }
  }

  const liveMetrics = computeMultiAoiResidualMetrics(project.experimentData?.points??[],project.fittingConfig.activeFitAois,project.fittingConfig.fitWeighting,project.fittingConfig.psiWeight,project.fittingConfig.deltaWeight,project.fittingResult?.numParameters??project.fittingResult?.parameters.filter(p=>p.fitted).length??0);
  const rawMse = liveMetrics.rawMse;
  const rawRmse = liveMetrics.rawRmse;
  const assessment=fitAssessment({...project.fittingResult,weightingMode:liveMetrics.weightingMode});

  // Extract residual RMSEs
  let sumPsiSq = 0;
  let sumDeltaSq = 0;
  const pts = project.experimentData?.points || [];
  for (const pt of pts) {
    if (pt.psiResidual !== undefined) sumPsiSq += pt.psiResidual * pt.psiResidual;
    if (pt.deltaResidual !== undefined) sumDeltaSq += pt.deltaResidual * pt.deltaResidual;
  }
  const psiRmse = pts.length > 0 ? Math.sqrt(sumPsiSq / pts.length) : 0;
  const deltaRmse = pts.length > 0 ? Math.sqrt(sumDeltaSq / pts.length) : 0;

  const exportData = {
    mainResultSource:project.expert?undefined:'physical',automaticExecution:project.fittingResult?.execution??project.automaticFit?.execution,
    invalidation:project.automaticFit?.invalidation,
    bsplinePasses:project.fittingResult?.bsplinePasses,bsplineSelection:project.fittingResult?.bsplineSelection,bsplineConversion:project.fittingResult?.bsplineConversion,parameterStability:project.expert?undefined:automaticParameterStability(project.fittingResult),engineeringTargetComparison:project.fittingResult?.engineeringTargetComparison,
    bsplineComparisonLabel:project.fittingResult?.bsplineComparisonLabel,manualBspline:project.fittingResult?.manualBspline,
    bsplineMethod:project.fittingResult?.bsplineMethod,
    winningStartGroup:project.fittingResult?.winningStartGroup,
    physicalCandidates:project.fittingResult?.physicalCandidates,
    genOsc:isGenOscParameterization(project.fittingResult?.genOsc)?project.fittingResult.genOsc:undefined,genOscByModel:project.fittingResult?.genOscByModel,
    underdetermined:liveMetrics.underdetermined,underdeterminedWarning:liveMetrics.underdetermined?'欠定：總觀測數 − 參數數 ≤ 0；數值保留，不應直接判讀充分性':undefined,
    fitAdequacy:assessment.fitAdequacy,fitAdequacyWarning:assessment.description,
    freeFormUnderdetermined:project.fittingResult?.freeFormUnderdetermined,
    freeFormFitAdequacy:project.fittingResult?.freeFormFitAdequacy,freeFormFitAdequacyWarning:project.fittingResult?.freeFormFitAdequacyWarning,
    initialization:project.fittingResult?.initialization,
    transparent_shortcut_used:project.fittingResult?.transparent_shortcut_used,transparent_shortcut_reason:project.fittingResult?.transparent_shortcut_reason,
    transparentResidualDiagnostic:project.fittingResult?.transparentResidualDiagnostic,
    statistics:project.fittingResult?.statistics,convergenceStatus:project.fittingResult?.convergenceStatus,
    freeFormOpticalConstants:project.fittingResult?.freeFormOpticalConstants,
    finalOpticalConstants:project.fittingResult?.finalOpticalConstants,
    freeFormWarning:project.fittingResult?.freeFormWarning,
    freeFormOrigin:project.fittingResult?.freeFormOrigin,freeFormRefinement:project.fittingResult?.freeFormRefinement,
    freeFormStatistics:project.fittingResult?.freeFormStatistics,
    freeFormModel:project.fittingResult?.freeFormModel,
    freeFormCoefficientBounds:project.fittingResult?.freeFormCoefficientBounds,
    opticalModelComparison:project.fittingResult?.opticalModelComparison,
    expert: project.expert,
    layers: project.layers,
    parameterBoundsAndLocks: primaryLayer?.parameters,
    selectedAois: liveMetrics.selectedAois,
    mseWoollam:liveMetrics.mseWoollam,reducedChiSquare:liveMetrics.reducedChiSquare,chiSquare:liveMetrics.chiSquare,dof:liveMetrics.dof,
    weightingMode:liveMetrics.weightingMode,weightingWarning:liveMetrics.weightingWarning,converged:project.fittingResult?.converged??false,
    perAoiMseWoollam:Object.fromEntries(Object.entries(liveMetrics.perAoi).map(([a,m])=>[a,m.mseWoollam])),
    perAoiMse: Object.fromEntries(Object.entries(liveMetrics.perAoi).map(([a,m])=>[a,m.mse])),
    application: 'AutoEllipso',
    version: APP_VERSION,
    exportTimestamp: new Date().toISOString(),
    projectName: project.name,
    thickness: primaryLayer ? primaryLayer.thickness : 0,
    cauchyParameters: pipelineData?.cauchy0Point?.parameters || {
      A: 1.48,
      B: 0.004,
      C: 0.0,
    },
    bsplineKnots: primaryLayer?.parameters._knotCount ? splineGrid(primaryLayer) : pipelineData?.bspline?.nodeWavelengths || [],
    bsplineCoefficients: primaryLayer?.modelId==='bspline'?values(primaryLayer):pipelineData?.bspline?.nodeCoefficients || {},
    bsplineDiagnostic: {
      skipped:project.fittingResult?.bsplineDiagnostic?.skipped,
      warning:project.fittingResult?.freeFormWarning,
      sourceModel:project.fittingResult?.bsplineDiagnostic?.sourceModel,
      weightedRegularizationPenalty:pipelineData?.bspline?.weightedRegularizationPenalty??project.fittingResult?.bsplineDiagnostic?.weightedRegularizationPenalty,
      weightedTotalObjective:pipelineData?.bspline?.weightedTotalObjective??project.fittingResult?.bsplineDiagnostic?.weightedTotalObjective,
      rawMse: pipelineData?.bspline?.rawMse ?? project.fittingResult?.bsplineDiagnostic?.rawMse ?? 0,
      regularizationPenalty:
        pipelineData?.bspline?.regularizationPenalty ??
        project.fittingResult?.bsplineDiagnostic?.regularizationPenalty ??
        0,
      smoothN: pipelineData?.bspline?.smoothN ?? project.fittingResult?.bsplineDiagnostic?.smoothN ?? 0,
      smoothK: pipelineData?.bspline?.smoothK ?? project.fittingResult?.bsplineDiagnostic?.smoothK ?? 0,
      totalObjective:
        pipelineData?.bspline?.totalObjective ??
        project.fittingResult?.bsplineDiagnostic?.totalObjective ??
        0,
      knotRefinementHistory:
        pipelineData?.bspline?.knotRefinementHistory ??
        project.fittingResult?.bsplineDiagnostic?.knotRefinementHistory ??
        [],
    },
    selectedPhysicalModel: modelDef?.name || primaryLayer?.modelId || 'Gaussian',
    oscillatorParameters: paramRecord,
    multiStartSummary: pipelineData?.multiStartSummary ?? project.fittingResult?.multiStartSummary ?? null,
    substrateOxideAtFit:project.fittingResult?.substrateOxide,
    substrateOxide:describeSubstrateOxide(project.substrate,project.fittingResult?.statistics),
    substrate: {
      measured:project.substrate.measured,oxide:project.substrate.oxide,
      name: project.substrate.name,
      modelId: project.substrate.modelId,
      parameters: project.substrate.parameters,
    },
    aoi: project.experimentData?.angles || [70.0],
    rawMse,
    rmse: rawRmse,
    psiRmse,
    deltaRmse,
  };

  const jsonStr = JSON.stringify(exportData, null, 2);
  downloadFile('AutoEllipso_fitted_parameters.json', jsonStr, 'application/json');
}

/**
 * Export complete comprehensive fit result
 */
export function exportFullFitResultCsv(
  project: EllipsometryProject,
  _primaryLayer?: Layer,
  _optConstantsMap?: Map<number, { n: number; k: number }>
): void {
  exportFittedCurveCsv(project);
}

/**
 * Export complete Project as JSON
 */
export function exportProjectJson(project: EllipsometryProject): void {
  project=withEngineeringTarget(project);
  const jsonStr = JSON.stringify({
    ...project,
    ...(!project.expert?{mainResultSource:'physical'}:{}),
    substrateOxide:describeSubstrateOxide(project.substrate,project.fittingResult?.statistics),
    deltaConventionVersion: 2,
    experimentData: project.experimentData ? {
      ...project.experimentData,
      deltaConvention: project.experimentData.deltaConvention ?? 'standard',
    } : null,
  }, null, 2);
  const safeName = project.name.replace(/[^a-zA-Z0-9_-]/g, '_').toLowerCase();
  downloadFile(`${safeName}_AutoEllipso_project.json`, jsonStr, 'application/json');
}

/**
 * Export numerical results (Full report)
 */
export function exportResultsCsv(project: EllipsometryProject): void {
  exportFittedCurveCsv(project);
}

/**
 * Parse and validate uploaded project JSON
 */
export function importProjectJson(jsonContent: string, onLegacyProject?: () => void): EllipsometryProject {
  const parsed = JSON.parse(jsonContent);
  if (!parsed.layers || !Array.isArray(parsed.layers)) {
    throw new Error('Invalid AutoEllipso project: missing layers definition.');
  }
  if (!parsed.substrate || !parsed.ambient) {
    throw new Error('Invalid AutoEllipso project: missing substrate or ambient configuration.');
  }
  if(parsed.substrate.measured?.kind==='pseudo'){
    const reason='逐角度 pseudo 基板已不支援（手冊p18：僅無覆蓋層成立），已改用預設 Si-final＋1 nm Native–Jellison；請重新擬合。';
    parsed.importWarnings=[...(parsed.importWarnings??[]),reason];const old=parsed.fittingResult;parsed.substrate=createUserProject().substrate;parsed.fittingResult=null;
    parsed.automaticFit={...(parsed.automaticFit??{execution:old?.execution,result:old}),invalidation:{changedAt:new Date().toISOString(),reasons:[reason]}};
    for(const q of parsed.experimentData?.points??[])for(const k of ['psiCalc','deltaCalc','psiResidual','deltaResidual'])delete q[k];
  }
  if (parsed.experimentData) parsed.experimentData.deltaConvention ??= 'standard';
  const validateDomains=(saved:EllipsometryProject)=>{
    if(saved.substrate.measured)validateMeasuredSubstrate(saved.substrate.measured);
    for(const layer of [...saved.layers,...(saved.fittingResult?.freeFormModel?.layers??[]),saved.substrate]) {
      if(layer.modelId===MANUAL_BSPLINE_ID)manualGrid(Object.fromEntries(Object.entries(layer.parameters??{}).map(([k,v])=>[k,v.current])));
      validateTaucLorentzParameters(layer.modelId,Object.fromEntries(Object.entries(layer.parameters??{}).map(([k,v])=>[k,v.current])));
      if('thickness' in layer&&(layer.modelId==='bspline'||layer.modelId==='expert_mixed')) {
        const count=layer.parameters._knotCount?.current??8;
        const limit=saved.fittingResult?.freeFormModel?.layers.includes(layer)&&layer.parameters._freeFormLadderV2?.current===1?80:40;
        if(!Number.isInteger(count)||count<4||count>limit)throw new Error(`Spline control count must be an integer from 4 to ${limit}`);
        const grid=splineGrid(layer);cubicBasis(grid[0],grid);
        if(layer.parameters._knotCount)layer.parameters._knotCount.max=limit;
      }
    }
  };
  validateDomains(parsed);
  { const m=readManualFit(parsed.manualFit);if(m.state)parsed.manualFit=m.state;else delete parsed.manualFit;if(m.warning)parsed.importWarnings=[...(parsed.importWarnings??[]),m.warning]; }
  for(const candidate of parsed.expert?.candidates??[])validateDomains(candidate.snapshot);
  if(parsed.expert?.manualSource)validateDomains(parsed.expert.manualSource);
  if (parsed.deltaConventionVersion === undefined) {
    const invalidate = (saved: Omit<EllipsometryProject, 'expert'>) => {
      saved.deltaConventionVersion = 2;
      saved.fittingResult = null;
      if (saved.experimentData) {
        saved.experimentData.deltaConvention ??= 'standard';
        for (const point of saved.experimentData.points) {
          delete point.psiCalc;
          delete point.deltaCalc;
          delete point.psiResidual;
          delete point.deltaResidual;
        }
      }
    };
    invalidate(parsed);
    for (const candidate of parsed.expert?.candidates ?? []) invalidate(candidate.snapshot);
    if (parsed.expert?.manualSource) invalidate(parsed.expert.manualSource);
    if (parsed.expert) parsed.expert.records = [];
    onLegacyProject?.();
  }
  // Old JSON files did not serialize their global B-spline grid. Persist the
  // compatible active grid on import so each V2 layer now evaluates independently.
  for(const layer of parsed.layers)if(layer.modelId==='bspline'&&layer.parameters?._knot0===undefined) {
    const grid=splineGrid(layer);layer.parameters._knotCount=parameter('_knotCount',grid.length,4,40,false);
    grid.forEach((w,i)=>layer.parameters[`_knot${i}`]=parameter(`_knot${i}`,w,150,2500,false));
  }
  return parsed as EllipsometryProject;
}
