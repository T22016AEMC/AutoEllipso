/** Adaptive quadrature with a nonsingular principal-value integrand on [0,infinity).
 * xi = scale*tan(t); subtraction has zero PV integral on this complete domain.
 */
function integrate(f:(x:number)=>number, a:number,b:number,tol:number,depth=18):number {
  const m=(a+b)/2, fa=f(a),fm=f(m),fb=f(b), whole=(b-a)*(fa+4*fm+fb)/6;
  function refine(a:number,b:number,fa:number,fm:number,fb:number,s:number,tol:number,d:number):number {
    const m=(a+b)/2,l=(a+m)/2,r=(m+b)/2,fl=f(l),fr=f(r);
    const sl=(m-a)*(fa+4*fl+fm)/6,sr=(b-m)*(fm+4*fr+fb)/6,err=sl+sr-s;
    if(d===0 || Math.abs(err)<=15*tol) return sl+sr+err/15;
    return refine(a,m,fa,fl,fm,sl,tol/2,d-1)+refine(m,b,fm,fr,fb,sr,tol/2,d-1);
  }
  return refine(a,b,fa,fm,fb,whole,tol,depth);
}
export function kkReal(E:number, eps2:(E:number)=>number, features:number[], tolerance=1e-7):number {
  if (!(E>0)) throw new Error('KK requires positive photon energy');
  const scale=Math.max(1,E,...features.filter(Number.isFinite));
  const y=eps2(E), h=Math.max(1e-6, E*1e-5),dy=(eps2(E+h)-eps2(E-h))/(2*h);
  const f=(t:number)=>{
    if(t===Math.PI/2) return -E*y/scale;
    const x=scale*Math.tan(t),jac=scale/(Math.cos(t)**2);
    return (Math.abs(x-E)<h*0.01 ? (y+E*dy)/(2*E) : (x*eps2(x)-E*y)/(x*x-E*E))*jac;
  };
  const breaks=[0,...features.filter(v=>v>0).map(v=>Math.atan(v/scale)),Math.atan(E/scale),Math.PI/2].sort((a,b)=>a-b).filter((v,i,a)=>i===0||v-a[i-1]>1e-12);
  let value=0;
  for(let i=1;i<breaks.length;i++) value+=integrate(f,breaks[i-1],breaks[i],tolerance/(breaks.length-1));
  return 2/Math.PI*value;
}
/** Sampling step and term count of the Rybicki sum below (H=0.25, 13 odd-index terms per side: truncation below 1e-15). */
const DAWSON_H=0.25,DAWSON_TERMS=13;
const DAWSON_C=Array.from({length:DAWSON_TERMS},(_,i)=>Math.exp(-(((2*i+1)*DAWSON_H)**2)));
/** Dawson function F(x)=exp(-x²)∫₀ˣexp(t²)dt.
 * |x|>8: asymptotic expansion (unchanged).
 * |x|<0.5: Maclaurin series F(x)=Σ(-2x²)^k·x/(2k+1)!!.
 * otherwise: Rybicki's sampling-theorem sum F(x)≈(1/√π)Σ_{n odd}exp(-(x-nh)²)/n, evaluated with the three-exponential
 * recurrence of Numerical Recipes ("dawson" routine; Rybicki 1989, Computers in Physics 3(2), 85–87),
 * with h=0.25 and 13 terms per side instead of NR's h=0.4/6 terms (NR is only good to ~2e-7).
 * Accuracy against a 45-digit decimal reference (40058 points in [-50,50]): max relative error 9e-16 for |x|<=8; just above 8 the
 * unchanged asymptotic series limits it to 7e-13 (x=8.00125).
 * It replaces the former adaptive-Simpson quadrature of exp(-x²(1-t²)) (relative error up to 8e-9 near |x|≈6.4, and ~50× slower).
 */
export function dawson(x:number):number {
  const ax=Math.abs(x);
  if(ax>8) {
    let term=1/(2*x),sum=term;
    for(let j=1;j<10;j++) { term*=(2*j-1)/(2*x*x); sum+=term; }
    return sum;
  }
  if(ax<0.5) {
    const x2=x*x;let term=x,sum=x;
    for(let k=1;k<40;k++) { term*=-2*x2/(2*k+1); sum+=term; if(Math.abs(term)<1e-17*Math.abs(sum))break; }
    return sum;
  }
  const n0=2*Math.floor(0.5*ax/DAWSON_H+0.5),xp=ax-n0*DAWSON_H;
  let e1=Math.exp(2*xp*DAWSON_H),d1=n0+1,d2=d1-2,sum=0;
  const e2=e1*e1;
  for(let i=0;i<DAWSON_TERMS;i++) { sum+=DAWSON_C[i]*(e1/d1+1/(d2*e1)); d1+=2; d2-=2; e1*=e2; }
  const r=0.5641895835477563*Math.exp(-xp*xp)*sum;
  return x<0?-r:r;
}
