import type {FittingResult} from '../types/ellipsometry';
import {exportOpticalConstantsCsv} from '../data/export';
import {isGenOscParameterization} from '../fitting/genOscWorkflow';
export function GenOscReferencePanel({result}:{result:FittingResult}) {
  const gen=result.genOsc;if(!isGenOscParameterization(gen))return null;
  const selected=gen.fallbackToPeaks?undefined:gen.candidates.filter(c=>c.converged&&c.order===gen.selectedOrder).sort((a,b)=>a.bic-b.bic)[0];
  const curves=[{name:'B-spline 草稿',color:'#94a3b8',points:gen.bsplineCurve},
    {name:'Gen-Osc 參數化',color:'#38bdf8',points:gen.curve},
    {name:'物理模型',color:'#fb923c',points:result.finalOpticalConstants??[]}];
  const [lo,hi]=gen.wavelengthRangeNm;
  return <section className="my-3 rounded border border-slate-700 p-3 text-xs text-slate-200" aria-label="Gen-Osc 參數化比較">
    <h3 className="font-semibold">B-spline / Gen-Osc / 物理模型</h3>
    {result.winningStartGroup&&<p>物理模型勝出起點：{result.winningStartGroup==='A'?'A（Gen-Osc；退回時使用峰偵測）':'B（原峰偵測）'}；B-spline：M1 逐步擴展／V3 能量節點</p>}
    <p>Gen-Osc 參數化：{gen.modelId}；{gen.status==='converged'?'已收斂，作為物理最佳化起點':gen.status==='cancelled'?'已取消':'已退回峰偵測'}；耗時 {(gen.elapsedMs/1000).toFixed(2)} 秒</p>
    <p>振子／結構 {gen.selectedOrder}；B-spline 膜厚 {gen.bsplineThicknessNm.toPrecision(6)} nm（此階段不擬合膜厚）；權重：{gen.weightingMode==='uniform'?'均勻 n/k':'逐點 σ_n／σ_k'}</p>
    {selected&&<p>BIC {selected.bic.toFixed(2)}；n RMS {selected.nRms.toPrecision(6)}；k RMS {selected.kRms.toPrecision(6)}</p>}
    {gen.warnings.map((w,i)=><p key={i} role="alert" className="text-amber-300">⚠ {w}</p>)}
    <div className="flex flex-wrap gap-3 my-2">{curves.map(c=><span key={c.name} style={{color:c.color}}>━ {c.name}</span>)}</div>
    <div className="grid grid-cols-2 gap-3">{(['n','k'] as const).map(key=>{
      const values=curves.flatMap(c=>c.points.map(p=>p[key])).filter(Number.isFinite),min=key==='k'?0:Math.min(...values),max=Math.max(min+1e-8,...values);
      const xy=(w:number,v:number)=>`${35+(w-lo)/Math.max(1e-12,hi-lo)*410},${160-(v-min)/(max-min)*130}`;
      return <svg key={key} viewBox="0 0 470 190" role="img" aria-label={`${key}：B-spline、Gen-Osc、物理模型比較`}>
        <path d="M35 20 V160 H450" stroke="#64748b" fill="none"/>
        <text x="5" y="18" fill="currentColor">{key}</text><text x="35" y="183" fill="currentColor">{lo.toFixed(0)} nm</text><text x="385" y="183" fill="currentColor">{hi.toFixed(0)} nm</text>
        <text x="35" y="17" fill="currentColor">{max.toPrecision(4)}</text><text x="2" y="160" fill="currentColor">{min.toPrecision(3)}</text>
        {curves.map(c=><polyline key={c.name} points={c.points.filter(p=>p.wavelength>=lo&&p.wavelength<=hi).map(p=>xy(p.wavelength,p[key])).join(' ')} fill="none" stroke={c.color} strokeWidth="1.5"/>)}
      </svg>;
    })}</div>
    {gen.curve.length>0&&<button className="mt-2 rounded bg-slate-700 px-3 py-2" onClick={()=>exportOpticalConstantsCsv(gen.curve,'AutoEllipso_genosc_parameterization.csv','genosc',result.substrateOxide,result,gen)}>下載 Gen-Osc 參數化 n/k CSV</button>}
  </section>;
}
