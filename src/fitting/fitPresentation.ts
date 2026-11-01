import type {FittingResult} from '../types/ellipsometry';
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
