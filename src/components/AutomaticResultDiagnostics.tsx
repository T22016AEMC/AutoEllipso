import type {FittingResult,EllipsometryDataPoint} from '../types/ellipsometry';
import {circularDifferenceDeg} from '../fitting/residual';
const f=(x:number|null|undefined)=>x==null?'—':x.toPrecision(6);
/** KK OFF / ON selection sentence and the two-pass table (manual §B-spline). */
export function KkPassSummary({result}:{result:FittingResult}) {
 const passes=result.bsplinePasses,selection=result.bsplineSelection;
 return <>
  {passes&&<><p>採用 KK {selection?.selected.toUpperCase()}：{selection?.reason}；ON/OFF MSE 比={f(selection?.ratio)}（1.25 規則為推論）。</p><div className="overflow-x-auto"><table className="min-w-[900px] text-right [&_th]:px-2 [&_td]:px-2 [&_td]:py-2"><thead><tr><th>B-spline</th><th>d nm</th><th>手冊 MSE</th><th>分波段 MSE（未扣自由度）</th><th>max k230–280</th><th>max k≥450</th><th>停止</th></tr></thead><tbody>{(['off','on'] as const).map(key=>{const p=passes[key],w=p.records.at(-1)!;return <tr key={key}><td>KK {key.toUpperCase()}</td><td>{f(p.layer.thickness)}</td><td>{f(w.manualMse.mse)}</td><td>{w.bands.map(b=>f(b.mse)).join(' / ')}</td><td>{f(w.maxK230280)}</td><td>{f(Math.max(0,...p.curve.filter(q=>q.wavelength>=450).map(q=>q.k)))}</td><td>{w.converged?'收斂':'未收斂'} {w.status}</td></tr>;})}</tbody></table></div></>}
 </>;
}
/** 90% confidence intervals and correlations (manual p25). `open` shows it expanded (stage tab). */
export function StabilityDetails({result,open}:{result:FittingResult;open?:boolean}) {
 const stability=result.parameterStability;
 return <>
  {stability&&<details open={open}><summary>參數穩定性：90% 信賴區間（手冊 p25）</summary><p>局部線性化與 Student-t 的統計推論；未收斂、碰界或不可識別時須另行判讀。</p><table className="w-full text-left [&_th]:px-2 [&_td]:px-2 [&_td]:py-1"><thead><tr><th>參數</th><th>擬合值</th><th>90% 信賴區間</th></tr></thead><tbody>{stability.parameters.map(p=><tr key={p.id}><td>{p.id}</td><td>{f(p.value)}</td><td>{p.ci90?p.ci90.map(f).join(' – '):'無法估計'}</td></tr>)}</tbody></table><p>參數相關性 |r| &gt; 0.95</p>{stability.correlatedPairs.length?stability.correlatedPairs.map(p=><p key={p.ids.join('|')}>{p.ids.join(' ↔ ')}：{f(p.correlation)}</p>):<p>沒有可估計的超標成對。</p>}</details>}
 </>;
}
/** Psi/Delta residual (Calc − Exp) per AOI against wavelength. */
export function ResidualCharts({result}:{result:FittingResult}) {
 const points=result.residualSpectrum??[],angles=[...new Set(points.map(q=>q.aoi))];
 return <>
  {!!points.length&&<details open><summary>各角度 Ψ／Δ 殘差對波長（Calc − Exp，°）</summary>{(['psi','delta'] as const).map(kind=>{const rows=(q:EllipsometryDataPoint)=>kind==='psi'?q.psiCalc!-q.psiExp:circularDifferenceDeg(q.deltaCalc!,q.deltaExp),lo=Math.min(...points.map(q=>q.wavelength)),hi=Math.max(...points.map(q=>q.wavelength)),extent=Math.max(1e-6,...points.map(q=>Math.abs(rows(q)))),colors=['#0284c7','#ea580c','#16a34a','#9333ea'];return <div key={kind}><p>{kind}；Y ±{f(extent)}°；{angles.map((a,i)=><span key={a} style={{color:colors[i%4]}}> {a}° </span>)}</p><svg role="img" aria-label={kind+' residual by AOI'} viewBox="0 0 820 240"><line x1="50" y1="110" x2="800" y2="110" stroke="gray"/>{angles.map((a,i)=>{const q=points.filter(q=>q.aoi===a).sort((a,b)=>a.wavelength-b.wavelength);return <polyline key={a} fill="none" stroke={colors[i%4]} strokeWidth="1.4" points={q.map(p=>[50+750*(p.wavelength-lo)/(hi-lo||1),110-95*rows(p)/extent].join(',')).join(' ')}/>;})}<text x="50" y="230">{lo.toFixed(1)} nm</text><text x="680" y="230">{hi.toFixed(1)} nm</text></svg></div>;})}</details>}
 </>;
}
export function AutomaticResultDiagnostics({result}:{result:FittingResult}) {
 return <section className="space-y-3" aria-label="Automatic 手冊診斷">
  <KkPassSummary result={result}/>
  <StabilityDetails result={result}/>
  <ResidualCharts result={result}/>
  {!!result.numericalFailures?.length&&<details><summary>數值失敗候選（已略過）</summary>{result.numericalFailures.map((p,i)=><p key={i}>{p.stage}：{p.message}</p>)}</details>}
 </section>;
}
