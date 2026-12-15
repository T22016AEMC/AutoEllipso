import {FIT_NUMERICS} from './numerics';

export interface SvdResult { u:number[][]; singularValues:number[]; v:number[][]; truncated:number }

/**
 * One-sided cyclic Jacobi core on column-major storage. Every arithmetic operation, its operands and its order
 * are those of the row-major formulation (each column is one contiguous array, sums run over i = 0..m-1), so the
 * result is bit-identical; only the memory layout and the per-call allocations differ.
 */
function jacobiColumns(a:number[][],rcond:number) {
  const m=a.length,n=a[0]?.length??0;
  const invalid=()=>new Error('SVD requires a finite rectangular matrix with m >= n and rcond >= 0');
  if(m<n||!Number.isFinite(rcond)||rcond<0)throw invalid();
  // One pass over the rows: shape and finiteness checks (same error) while filling the column arrays.
  const b=Array.from({length:n},()=>new Float64Array(m));
  for(let i=0;i<m;i++){const row=a[i];if(row.length!==n)throw invalid();for(let j=0;j<n;j++){const x=row[j];if(!Number.isFinite(x))throw invalid();b[j][i]=x;}}
  const v=Array.from({length:n},(_,j)=>{const col=new Float64Array(n);col[j]=1;return col;});
  let done=n<2,skipRun=0;
  // Pair statistics (alpha, beta, gamma) are the same left-to-right sums over i as always; they are only obtained
  // earlier or several at once: fused into the previous rotation pass of the same column p (rotated values are the
  // values the next pair reads), or for four consecutive q after a skipped pair (column p unchanged until a rotation).
  const A=new Float64Array(4),B=new Float64Array(4),G=new Float64Array(4);
  for(let sweep=0;sweep<100&&!done;sweep++) {
    done=true;
    for(let p=0;p<n-1;p++) {
      const bp=b[p];let have=0,at=0;
      for(let q=p+1;q<n;q++) {
        if(have===0) {
          if(skipRun>0&&q+3<n) {
            const c0=b[q],c1=b[q+1],c2=b[q+2],c3=b[q+3];
            let al=0,b0=0,b1=0,b2=0,b3=0,g0=0,g1=0,g2=0,g3=0;
            for(let i=0;i<m;i++){const x=bp[i],y0=c0[i],y1=c1[i],y2=c2[i],y3=c3[i];al+=x*x;b0+=y0*y0;b1+=y1*y1;b2+=y2*y2;b3+=y3*y3;g0+=x*y0;g1+=x*y1;g2+=x*y2;g3+=x*y3;}
            A[0]=A[1]=A[2]=A[3]=al;B[0]=b0;B[1]=b1;B[2]=b2;B[3]=b3;G[0]=g0;G[1]=g1;G[2]=g2;G[3]=g3;have=4;
          } else {
            const bq=b[q];let al=0,be=0,ga=0;
            for(let i=0;i<m;i++){const x=bp[i],y=bq[i];al+=x*x;be+=y*y;ga+=x*y;}
            A[0]=al;B[0]=be;G[0]=ga;have=1;
          }
          at=0;
        }
        const alpha=A[at],beta=B[at],gamma=G[at];at++;have--;
        if(alpha===0||beta===0||Math.abs(gamma)<=2e-15*Math.sqrt(alpha)*Math.sqrt(beta)){skipRun++;continue;}
        skipRun=0;done=false;
        const bq=b[q],zeta=(beta-alpha)/(2*gamma);
        const t=(zeta>=0?1:-1)/(Math.abs(zeta)+Math.hypot(1,zeta)),c=1/Math.hypot(1,t),s=c*t;
        if(q+1<n) {
          const next=b[q+1];let al=0,be=0,ga=0;
          for(let i=0;i<m;i++){const x=bp[i],y=bq[i],px=c*x-s*y,qy=s*x+c*y;bp[i]=px;bq[i]=qy;const z=next[i];al+=px*px;be+=z*z;ga+=px*z;}
          A[0]=al;B[0]=be;G[0]=ga;have=1;at=0;
        } else {
          for(let i=0;i<m;i++){const x=bp[i],y=bq[i];bp[i]=c*x-s*y;bq[i]=s*x+c*y;}
          have=0;
        }
        const vp=v[p],vq=v[q];
        for(let i=0;i<n;i++){const x=vp[i],y=vq[i];vp[i]=c*x-s*y;vq[i]=s*x+c*y;}
      }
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
