import {automaticStability} from './statistics';
import type {EllipsometryProject,FittingResult} from '../types/ellipsometry';
import {assessFitAdequacy} from './freeFormOptics';

/** Display assessment never interprets legacy target statuses as fit quality. */
export function fitAssessment(result:Pick<FittingResult,'statistics'|'weightingMode'>) {
  const assessment=assessFitAdequacy(result.statistics,result.weightingMode);
  const descriptions={good:'依量測 σ 與 reduced χ² 評估為充分',marginal:'擬合充分性介於臨界範圍',poor:'擬合不足',unknown:'無法評估擬合是否充分'};
  return {fitAdequacy:assessment.fitAdequacy,description:assessment.warning??descriptions[assessment.fitAdequacy]};
}

/** Automatic's primary result is the fitted physical model; free-form is an explicit comparison export. */
export function defaultOpticalExport(result:FittingResult) {
  const comparison=result.opticalModelComparison;
  const source:'physical'|'free_form'='physical';
  const rawMse=comparison?.physical.rawMse;
  const underdetermined=result.underdetermined;
  const adequacy=fitAssessment(result).fitAdequacy;
  const points=result.finalOpticalConstants?.map(p=>({...p,fitAdequacy:adequacy,underdetermined:p.underdetermined??underdetermined}));
  return {source,rawMse:rawMse??result.rawMse,points,label:result.bsplineMethod==='manual'?'主結果與預設：物理模型；對照：B-spline（手冊方法，ε／KK）':'主結果與預設：物理模型；自由形式僅供對照（非因果自由形式）'} as const;
}

/** The free-form comparison can still be computed for this (legacy-path) Automatic result. */
export const freeFormComparisonAvailable=(result:FittingResult|null|undefined)=>
  !!result?.freeFormComparisonContext&&!result.freeFormRefinement?.ladderV2;

/** Legacy fit arrays stay bitwise intact; Automatic presentation uses p25 confidence. */
export function automaticParameterStability(result:FittingResult|null|undefined){
 const s=result?.statistics;
 // Legacy reports may contain partial statistics; absence is not zero correlation.
 const complete=!!s?.covariance&&Array.isArray(s?.parameters)&&Array.isArray(s?.correlation?.ids)&&Array.isArray(s?.correlation?.matrix);
 return result?.parameterStability??(complete?automaticStability(s!):undefined);
}

/** An engineering goal changes presentation, never the fitted inputs or execution snapshot. */
export function withEngineeringTarget(project:EllipsometryProject):EllipsometryProject {
 if(project.expert||!project.fittingResult)return project;
 const target=project.fittingConfig.engineeringTargetMse,actual=project.fittingResult.manualMse?.mse??null;
 const comparison=target!==undefined&&Number.isFinite(target)&&target>=0?{target,actual,difference:actual===null?null:actual-target}:undefined;
 if(JSON.stringify(comparison)===JSON.stringify(project.fittingResult.engineeringTargetComparison))return project;
 return {...project,fittingResult:{...project.fittingResult,engineeringTargetComparison:comparison}};
}
