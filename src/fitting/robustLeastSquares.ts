/** Pivoted Householder QR fallback for finite LM systems; no tolerance relaxation. */
export function solveLeastSquaresQr(matrix:number[][],rhs:number[],rcond=1e-12) {
 const m=matrix.length,n=matrix[0]?.length??0;
 if(m<n||rhs.length!==m||matrix.some(r=>r.length!==n||r.some(v=>!Number.isFinite(v)))||rhs.some(v=>!Number.isFinite(v)))throw new Error('QR requires finite rectangular inputs');
 const a=matrix.map(r=>[...r]),b=[...rhs],order=Array.from({length:n},(_,i)=>i);let rank=0,first=0;
 for(let k=0;k<n;k++){
  let pivot=k,norm=0;for(let j=k;j<n;j++){const v=Math.hypot(...a.slice(k).map(r=>r[j]));if(v>norm){pivot=j;norm=v;}}
  if(k===0)first=norm;if(norm===0||norm<first*rcond)break;
  if(pivot!==k){a.forEach(r=>{[r[k],r[pivot]]=[r[pivot],r[k]];});[order[k],order[pivot]]=[order[pivot],order[k]];}
  const sign=a[k][k]>=0?1:-1,v=a.slice(k).map(r=>r[k]/norm);v[0]+=sign;const vn=Math.hypot(...v);v.forEach((x,i)=>v[i]=x/vn);
  for(let j=k;j<n;j++){let dot=0;v.forEach((x,i)=>dot+=x*a[k+i][j]);v.forEach((x,i)=>a[k+i][j]-=2*x*dot);}
  let dot=0;v.forEach((x,i)=>dot+=x*b[k+i]);v.forEach((x,i)=>b[k+i]-=2*x*dot);rank++;
 }
 const x=Array(n).fill(0),solution=Array(n).fill(0);for(let i=rank-1;i>=0;i--){let value=b[i];for(let j=i+1;j<rank;j++)value-=a[i][j]*x[j];x[i]=value/a[i][i];}order.forEach((j,i)=>solution[j]=x[i]);
 if(solution.some(v=>!Number.isFinite(v)))throw new Error('Nonfinite QR solution');return {solution,truncated:n-rank};
}
