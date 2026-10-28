import type {FittingResult} from '../types/ellipsometry';
import {exportOpticalConstantsCsv} from '../data/export';
export function GenOscReferencePanel({result}:{result:FittingResult}) {
  const gen=result.genOsc;if(!gen)return null;
  const curves=[{name:'B-spline 草稿',color:'#94a3b8',points:gen.bsplineCurve},
    {name:'Gen-Osc 參考',color:'#38bdf8',points:gen.curve},
    {name:'物理模型',color:'#fb923c',points:result.finalOpticalConstants??[]}];
  const [lo,hi]=gen.wavelengthRangeNm;
  return <section className="my-3 rounded border border-slate-700 p-3 text-xs text-slate-200" aria-label="Gen-Osc 參考比較">
    <h3 className="font-semibold">B-spline / Gen-Osc / 物理模型</h3>
    <p>Gen-Osc 僅供參考，不改寫後續擬合。狀態：{gen.status==='converged'?'已收斂':gen.status==='provisional'?'未收斂參考':gen.status==='cancelled'?'已取消':'失敗'}；耗時 {(gen.elapsedMs/1000).toFixed(2)} 秒</p>
    {gen.selected&&<p>振子 {gen.selected.order} 個；膜厚 {gen.selected.thicknessNm.toPrecision(6)} nm；BIC {gen.selected.bic.toFixed(2)}；Raw MSE {gen.selected.rawMse.toPrecision(6)}</p>}
    {gen.warnings.map((w,i)=><p key={i} role="alert" className="text-amber-300">⚠ {w}</p>)}
    <div className="flex flex-wrap gap-3 my-2">{curves.map(c=><span key={c.name} style={{color:c.color}}>━ {c.name}</span>)}</div>
    <div className="grid grid-cols-2 gap-3">{(['n','k'] as const).map(key=>{
      const values=curves.flatMap(c=>c.points.map(p=>p[key])).filter(Number.isFinite),min=key==='k'?0:Math.min(...values),max=Math.max(min+1e-8,...values);
      const xy=(w:number,v:number)=>`${35+(w-lo)/Math.max(1e-12,hi-lo)*410},${160-(v-min)/(max-min)*130}`;
      return <svg key={key} viewBox="0 0 470 190" role="img" aria-label={`${key}：B-spline、Gen-Osc、物理模型比較`}>
        <path d="M35 20 V160 H450" stroke="#64748b" fill="none"/>
        <text x="5" y="18" fill="#cbd5e1">{key}</text><text x="35" y="183" fill="#cbd5e1">{lo.toFixed(0)} nm</text><text x="385" y="183" fill="#cbd5e1">{hi.toFixed(0)} nm</text>
        <text x="35" y="17" fill="#cbd5e1">{max.toPrecision(4)}</text><text x="2" y="160" fill="#cbd5e1">{min.toPrecision(3)}</text>
        {curves.map(c=><polyline key={c.name} points={c.points.filter(p=>p.wavelength>=lo&&p.wavelength<=hi).map(p=>xy(p.wavelength,p[key])).join(' ')} fill="none" stroke={c.color} strokeWidth="1.5"/>)}
      </svg>;
    })}</div>
    {gen.curve.length>0&&<button className="mt-2 rounded bg-slate-700 px-3 py-2" onClick={()=>exportOpticalConstantsCsv(gen.curve,'AutoEllipso_genosc_reference.csv','genosc',result.substrateOxide,result,gen)}>下載 Gen-Osc 參考 n/k CSV</button>}
  </section>;
}
