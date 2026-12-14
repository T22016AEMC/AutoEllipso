import type {Ambient,Substrate,EllipsometryDataPoint} from '../types/ellipsometry';
import {Complex} from '../optics/complex';
type Measured=NonNullable<Substrate['measured']>;
const cache=new WeakMap<Measured,Map<number|undefined,(w:number)=>Complex>>();

/** Effective isotropic half-space at the SAME AOI, not an extracted bulk-Si material. */
export function invertBareWafer(points:EllipsometryDataPoint[],ambient:Ambient,source:string):Measured {
 if(!points.length||ambient.k!==0||!Number.isFinite(ambient.n)||ambient.n<=0)throw new Error('裸晶圓反算需要資料及無吸收環境');
 const tables=[...new Set(points.map(p=>p.aoi))].sort((a,b)=>a-b).map(aoi=>({aoi,points:points.filter(p=>p.aoi===aoi).map(p=>{
  if(![p.wavelength,p.aoi,p.psiExp,p.deltaExp].every(Number.isFinite)||p.wavelength<=0||aoi<=0||aoi>=90||p.psiExp<=0||p.psiExp>=90)throw new Error('裸晶圓 Ψ/Δ 或 AOI 無效');
  const t=aoi*Math.PI/180,d=-p.deltaExp*Math.PI/180;
  const rho=new Complex(Math.cos(d),Math.sin(d)).mul(Math.tan(p.psiExp*Math.PI/180));
  if(Complex.ONE.add(rho).abs()<1e-12)throw new Error('裸晶圓反算奇異：rho 接近 -1');
  const q=Complex.ONE.sub(rho).div(Complex.ONE.add(rho));
  const eps=Complex.ONE.add(q.mul(q).mul(Math.tan(t)**2)).mul(ambient.n**2*Math.sin(t)**2),N=eps.sqrt();
  return {wavelength:p.wavelength,n:N.re,k:N.im};
 })}));
 const data:Measured={kind:'pseudo',source,ambient:{...ambient},tables};validateMeasuredSubstrate(data);return data;
}

export function validateMeasuredSubstrate(data:Measured) {
 if(!data||!['nk','pseudo'].includes(data.kind)||!Array.isArray(data.tables)||!data.tables.length||typeof data.source!=='string'||!data.source.trim()||!data.ambient||![data.ambient.n,data.ambient.k].every(Number.isFinite)||data.ambient.n<=0||data.kind==='pseudo'&&data.ambient.k!==0)throw new Error('實測基板資料格式無效');
 if(data.kind==='nk'&&(data.tables.length!==1||data.tables[0].aoi!==undefined))throw new Error('n/k 基板須為單一無角度表');
 const angles=new Set<number>();
 for(const table of data.tables) {
  if(!table||!Array.isArray(table.points))throw new Error('實測基板資料列無效');
  if(data.kind==='pseudo') {if(!Number.isFinite(table.aoi)||table.aoi!<=0||table.aoi!>=90||angles.has(table.aoi!))throw new Error('逐角度基板 AOI 無效或重複');angles.add(table.aoi!);}
  const sorted=[...table.points].sort((a,b)=>a.wavelength-b.wavelength);
  if(sorted.length<2||sorted.some((p,i)=>!p||![p.wavelength,p.n,p.k,p.n**2-p.k**2,2*p.n*p.k].every(Number.isFinite)||p.wavelength<=0||p.n<=0||data.kind==='nk'&&p.k<0||i>0&&p.wavelength===sorted[i-1].wavelength))throw new Error('基板表至少需兩筆有效且波長不重複的 n/k；n>0，n/k表 k≥0');
 }
}

export function measuredSubstrateIndex(data:Measured,wavelength:number,aoi?:number):Complex {
 let maps=cache.get(data);
 if(!maps) {
  validateMeasuredSubstrate(data);maps=new Map();
  for(const table of data.tables) {
   const rows=[...table.points].sort((a,b)=>a.wavelength-b.wavelength),lo=rows[0].wavelength,hi=rows.at(-1)!.wavelength;
   const epsilon=rows.map(p=>new Complex(p.n,p.k).mul(new Complex(p.n,p.k)));
   // The table is fixed once imported, so each (table, AOI) result depends only on the wavelength: memoise it.
   const memo=new Map<number,Complex>();
   maps.set(table.aoi,w=>{
    const hit=memo.get(w);if(hit)return hit;
    if(!Number.isFinite(w)||w<lo||w>hi)throw new RangeError(`實測基板 ${table.aoi??'n/k'}：${w} nm 超出表格有效範圍 [${lo}, ${hi}] nm；禁止外插`);
    let a=0,b=rows.length-1;while(b-a>1){const m=(a+b)>>>1;if(rows[m].wavelength<=w)a=m;else b=m;}
    let value:Complex;
    if(w===rows[a].wavelength)value=new Complex(rows[a].n,rows[a].k);
    else if(w===rows[b].wavelength)value=new Complex(rows[b].n,rows[b].k);
    else{const t=(w-rows[a].wavelength)/(rows[b].wavelength-rows[a].wavelength);value=epsilon[a].mul(1-t).add(epsilon[b].mul(t)).sqrt();}
    if(memo.size>=100000)memo.clear();memo.set(w,value);return value;
   });
  }
  cache.set(data,maps);
 }
 const evaluate=maps.get(data.kind==='nk'?undefined:aoi);
 if(!evaluate)throw new Error(`逐角度實測基板缺少 AOI ${aoi}°；須與薄膜角度一一對應，不允許改標或跨角度插值`);
 return evaluate(wavelength);
}

/** True when the measured table that applies at this AOI covers the wavelength (same bounds measuredSubstrateIndex enforces; no extrapolation). */
export function measuredSubstrateCovers(data:Measured,wavelength:number,aoi?:number):boolean {
 if(!Number.isFinite(wavelength))return false;
 const table=data.kind==='nk'?data.tables[0]:data.tables.find(t=>t.aoi===aoi);
 if(!table||!table.points.length)return false;
 let lo=Infinity,hi=-Infinity;
 for(const p of table.points){if(p.wavelength<lo)lo=p.wavelength;if(p.wavelength>hi)hi=p.wavelength;}
 return wavelength>=lo&&wavelength<=hi;
}

/** Simple local CSV/TSV import; XLSX worksheets must first be exported as CSV. */
export function parseSubstrateTable(text:string,kind:'nk'|'pseudo',ambient:Ambient,source:string):Measured {
 const lines=text.replace(/^\uFEFF/,'').trim().split(/\r?\n/).filter(l=>l.trim()&&!l.trim().startsWith('#'));
 const rows=lines.map(l=>(/[,;\t]/.test(l)?l.split(/[,;\t]/):l.trim().split(/\s+/)).map(v=>v.trim().replace(/^"([^"]*)"$/,'$1')));
 if(rows.length&&/^(wavelength|lambda|λ|波長)/i.test(rows[0][0]))rows.shift();
 const size=kind==='nk'?3:4;
 if(rows.some(r=>r.length!==size||r.some(v=>v===''||!Number.isFinite(Number(v)))))throw new Error(kind==='nk'?'CSV 欄位須為 wavelength_nm,n,k':'CSV 欄位須為 wavelength_nm,aoi_deg,psi_deg,delta_deg');
 if(kind==='pseudo')return invertBareWafer(rows.map((r,i)=>({id:String(i),wavelength:+r[0],aoi:+r[1],psiExp:+r[2],deltaExp:+r[3]})),ambient,source);
 const data:Measured={kind,source,ambient:{...ambient},tables:[{points:rows.map(r=>({wavelength:+r[0],n:+r[1],k:+r[2]}))}]};validateMeasuredSubstrate(data);return data;
}
