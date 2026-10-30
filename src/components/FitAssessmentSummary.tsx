import type {FittingResult} from '../types/ellipsometry';
import {fitAssessment} from '../fitting/fitPresentation';

export function UnderdeterminedWarning({value}:{value?:boolean}) {
  return value?<span role="alert" className="text-amber-300">欠定：總觀測數 − 參數數 ≤ 0；數值保留，不應直接判讀充分性</span>:null;
}
export function FitAssessmentSummary({result}:{result:FittingResult}) {
  const assessment=fitAssessment(result);
  return <div className="text-xs text-slate-300">
    {result.manualMse&&<div data-testid="manual-mse">MSE(手冊定義,可與 CompleteEASE 比較)：{result.manualMse.mse?.toPrecision(6)??'欠定'} · n={result.manualMse.n} · m={result.manualMse.m}
      <p>fitObjective：{result.fitObjective}{result.objectiveDefaulted?'（未設定，採預設 ncs）':''}</p>
      <p>分波段，未扣自由度：{result.bandMse?.map(b=>`${b.range} nm: ${b.mse?.toPrecision(5)??'—'}`).join(' · ')}</p></div>}
    <span>{!result.manualMse&&<>MSE_W：{result.mseWoollam?.toPrecision(6)??'—'} · </>}Raw MSE：{(result.rawMse??result.finalMse).toPrecision(6)} deg² · fitAdequacy：{assessment.fitAdequacy}</span>
    <p>{assessment.description}</p>
    {result.transparent_shortcut_reason&&<p data-testid="transparent-residual-diagnostic" role={result.transparentResidualDiagnostic?.status==='rejected'?'alert':undefined}>{result.transparent_shortcut_reason}</p>}
    <p data-testid="fit-substrate-oxide" title={result.substrateOxide?.name}>{result.substrateOxide?.enabled?`擬合包含 ${result.substrateOxide.thicknessNm} nm 基板氧化層（SiO2，Franta 熔融石英）`:'擬合不含基板氧化層'}</p>
    {result.substrateOxide?.enabled&&<p data-testid="oxide-fit-summary">氧化層厚度：{result.substrateOxide.fit?`擬合值 ${result.substrateOxide.thicknessNm.toPrecision(6)} ± ${result.substrateOxide.stdError?.toPrecision(4)??'無法估計'} nm；範圍 ${result.substrateOxide.minNm}–${result.substrateOxide.maxNm} nm；${result.substrateOxide.boundaryHit?'碰界':'未碰界'}`:`固定值 ${result.substrateOxide.thicknessNm} nm`}</p>}
    {result.substrateOxide?.warning&&<p role="alert">{result.substrateOxide.warning}</p>}
    <UnderdeterminedWarning value={result.underdetermined}/>
  </div>;
}
