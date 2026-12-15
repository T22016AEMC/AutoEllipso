import type {FittingResult} from '../types/ellipsometry';
import {fitAssessment} from '../fitting/fitPresentation';

export function UnderdeterminedWarning({value}:{value?:boolean}) {
  return value?<span role="alert" className="text-amber-300">欠定：總觀測數 − 參數數 ≤ 0；數值保留，不應直接判讀充分性</span>:null;
}
/** `compact` omits the manual-MSE block and the engineering-target line (the result page header shows both).
 * `hideLegacyTarget` drops the old targetMse line that non-automatic results print. */
export function FitAssessmentSummary({result,automatic=true,compact=false,hideLegacyTarget=false}:{result:FittingResult;automatic?:boolean;compact?:boolean;hideLegacyTarget?:boolean}) {
  const assessment=fitAssessment(result);
  return <div className="text-xs text-slate-300">
    {!compact&&result.manualMse&&<div data-testid="manual-mse">MSE(手冊定義,可與 CompleteEASE 比較)：{result.manualMse.mse?.toPrecision(6)??'欠定'} · n={result.manualMse.n} · m={result.manualMse.m}
      <p>fitObjective：{result.fitObjective}{result.objectiveDefaulted?'（未設定，採預設 ncs）':''}</p>
      <p>分波段，未扣自由度：{result.bandMse?.map(b=>`${b.range} nm: ${b.mse?.toPrecision(5)??'—'}`).join(' · ')}</p></div>}
    <span>fitAdequacy：{assessment.fitAdequacy}</span>
    <details data-testid="assessment-details"><summary>詳細</summary><p>{!result.manualMse&&<>MSE_W：{result.mseWoollam?.toPrecision(6)??'—'} · </>}Raw MSE：{(result.rawMse??result.finalMse).toPrecision(6)} deg²</p></details>
    <p>{assessment.description}</p>
    {result.transparent_shortcut_reason&&<p data-testid="transparent-residual-diagnostic" role={result.transparentResidualDiagnostic?.status==='rejected'?'alert':undefined}>{result.transparent_shortcut_reason}</p>}
    <p data-testid="fit-substrate-oxide" title={result.substrateOxide?.name}>{result.substrateOxide?.enabled?`擬合包含 ${result.substrateOxide.thicknessNm} nm 基板氧化層（${result.substrateOxide.name}）`:'擬合不含基板氧化層'}</p>
    {result.substrateOxide?.enabled&&<p data-testid="oxide-fit-summary">氧化層厚度：{result.substrateOxide.fit?`擬合值 ${result.substrateOxide.thicknessNm.toPrecision(6)} ± ${result.substrateOxide.stdError?.toPrecision(4)??'無法估計'} nm；範圍 ${result.substrateOxide.minNm}–${result.substrateOxide.maxNm} nm；${result.substrateOxide.boundaryHit?'碰界':'未碰界'}`:`固定值 ${result.substrateOxide.thicknessNm} nm`}</p>}
    {result.substrateOxide?.warning&&<p role="alert">{result.substrateOxide.warning}</p>}
    {!automatic&&!hideLegacyTarget&&<p>targetMse：{result.targetMse??10} {result.targetMseUnit??'Raw MSE（deg²）'}</p>}
    {automatic&&!compact&&result.engineeringTargetComparison&&<p>MSE 與目標的比較：{result.engineeringTargetComparison.actual?.toPrecision(6)??'欠定'} ／目標 {result.engineeringTargetComparison.target}（手冊 MSE ×1000）；差 {result.engineeringTargetComparison.difference?.toPrecision(6)??'—'}</p>}
    {result.physicalConvergenceWarning&&<p role="alert">{result.physicalConvergenceWarning}</p>}
    {result.materialRangeWarnings?.map(w=><p role="alert" key={w}>{w}</p>)}
    {result.physicalCandidates&&<details><summary>物理候選收斂紀錄</summary>{result.physicalCandidates.map(c=><div key={c.modelId+c.startGroup}>
      {c.modelId}/{c.startGroup}：{c.converged?'已收斂':'未收斂'}；停止原因 {c.status}；選定路徑 {c.iterations??'未保存'} 次，全部執行 {c.actualIterations??'未保存'} 次
      <ul>{c.runs?.map((r,i)=><li key={i}>{r.stage} #{r.startIndex}：{r.iterations}/{r.maxIterations} 次；{r.converged?'已收斂':'未收斂'} {r.status}；n={r.n}</li>)}</ul>
    </div>)}</details>}
    <UnderdeterminedWarning value={result.underdetermined}/>
  </div>;
}
