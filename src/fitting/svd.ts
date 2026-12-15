import {FIT_NUMERICS} from './numerics';

export interface SvdResult { u:number[][]; singularValues:number[]; v:number[][]; truncated:number }

/**
 * One-sided cyclic Jacobi core on column-major storage. Every arithmetic operation, its operands and its order
 * are those of the row-major formulation (each column is one contiguous array, sums run over i = 0..m-1), so the
 * result is bit-identical; only the memory layout and the per-call allocations differ.
 */
function jacobiColumns(a:number[][],rcond:number) {
  const m=a.length,n=a[0]?.length??0;
  if(m<n||a.some(row=>row.length!==n||row.some(x=>!Number.isFinite(x)))||!Number.isFinite(rcond)||rcond<0)
    throw new Error('SVD requires a finite rectangular matrix with m >= n and rcond >= 0');
  const b=Array.from({length:n},(_,j)=>{const col=new Float64Array(m);for(let i=0;i<m;i++)col[i]=a[i][j];return col;});
  const v=Array.from({length:n},(_,j)=>{const col=new Float64Array(n);col[j]=1;return col;});
  let done=n<2;
  for(let sweep=0;sweep<100&&!done;sweep++) {
    done=true;
    for(let p=0;p<n-1;p++)for(let q=p+1;q<n;q++) {
      const bp=b[p],bq=b[q];
      let alpha=0,beta=0,gamma=0;
      for(let i=0;i<m;i++){const x=bp[i],y=bq[i];alpha+=x**2;beta+=y**2;gamma+=x*y;}
      if(alpha===0||beta===0||Math.abs(gamma)<=2e-15*Math.sqrt(alpha)*Math.sqrt(beta))continue;
      done=false;
      const zeta=(beta-alpha)/(2*gamma);
      const t=(zeta>=0?1:-1)/(Math.abs(zeta)+Math.hypot(1,zeta)),c=1/Math.hypot(1,t),s=c*t;
      for(let i=0;i<m;i++){const x=bp[i],y=bq[i];bp[i]=c*x-s*y;bq[i]=s*x+c*y;}
      const vp=v[p],vq=v[q];
      for(let i=0;i<n;i++){const x=vp[i],y=vq[i];vp[i]=c*x-s*y;vq[i]=s*x+c*y;}
    }
  }
  if(!done)throw new Error('Jacobi SVD did not converge in 100 sweeps');
  const sigma=Array.from({length:n},(_,j)=>Math.hypot(...b[j]));
  const order=Array.from({length:n},(_,i)=>i).sort((i,j)=>sigma[j]-sigma[i]);
  const singularValues=order.map(j=>sigma[j]),cutoff=(singularValues[0]??0)*rcond;
  return {m,n,b,v,sigma,order,singularValues,cutoff,truncated:singularValues.filter(s=>s===0||s<cutoff).length};
}

/** Thin, one-sided cyclic Jacobi SVD. Columns of v are right singular vectors. */
export function svd(a:number[][],rcond:number=FIT_NUMERICS.rcond):SvdResult {
  const {m,n,b,v,sigma,order,singularValues,truncated}=jacobiColumns(a,rcond);
  return {singularValues,truncated,
    u:Array.from({length:m},(_,i)=>order.map(j=>sigma[j]>0?b[j][i]/sigma[j]:0)),v:Array.from({length:n},(_,i)=>order.map(j=>v[j][i]))};
}

export function solveLeastSquaresSvd(a:number[][],b:number[],rcond:number=FIT_NUMERICS.rcond) {
  if(b.length!==a.length||b.some(x=>!Number.isFinite(x)))throw new Error('Invalid SVD right hand side');
  const {m,n,b:cols,v,order,singularValues,cutoff,truncated}=jacobiColumns(a,rcond);
  const projections=singularValues.map((s,jj)=>{
    if(!(s>0&&s>=cutoff))return 0;
    const col=cols[order[jj]];let sum=0;
    for(let i=0;i<m;i++)sum+=col[i]/s*b[i];
    return sum/s;
  });
  const solution=Array.from({length:n},(_,i)=>{let sum=0;for(let jj=0;jj<n;jj++)sum+=v[order[jj]][i]*projections[jj];return sum;});
  return {solution,truncated};
}
