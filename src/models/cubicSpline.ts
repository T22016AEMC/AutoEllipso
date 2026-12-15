/** Open clamped cubic B-splines. Locations define the nonuniform control grid. */
export function cubicKnotVector(locations: number[]): number[] {
  if (locations.length < 4 || locations.some((x,i) => !Number.isFinite(x) || (i > 0 && x <= locations[i-1])))
    throw new Error('Cubic spline needs at least four strictly increasing control locations');
  const m = locations.length;
  const knots = Array(4).fill(locations[0]);
  for (let j=1; j<=m-4; j++) knots.push((locations[j]+locations[j+1]+locations[j+2])/3);
  return [...knots, ...Array(4).fill(locations[m-1])];
}
export function cubicBasis(x: number, locations: number[]): number[] {
  const t = cubicKnotVector(locations), m = locations.length;
  if (x <= t[0]) return Array.from({length:m},(_,i)=> i===0 ? 1 : 0);
  if (x >= t[t.length-1]) return Array.from({length:m},(_,i)=> i===m-1 ? 1 : 0);
  let b: number[] = t.slice(0,-1).map((v,i)=>v<=x && x<t[i+1] ? 1 : 0);
  for (let p=1;p<=3;p++) b=b.slice(0,-1).map((_,i)=>
    (t[i+p]===t[i] ? 0 : (x-t[i])/(t[i+p]-t[i])*b[i])+
    (t[i+p+1]===t[i+1] ? 0 : (t[i+p+1]-x)/(t[i+p+1]-t[i+1])*b[i+1]));
  return b;
}
export function cubicEvaluate(x: number, locations: number[], coefficients: number[]): number {
  if (coefficients.length !== locations.length) throw new Error('Spline coefficient count mismatch');
  return cubicBasis(x,locations).reduce((sum,b,i)=>sum+b*coefficients[i],0);
}
/**
 * cubicBasis for a precomputed knot vector t = cubicKnotVector(locations), m = locations.length.
 * Only the four entries that can be nonzero are evaluated (same formulas, same operand order as the
 * full Cox–de Boor recursion above); the rest are exactly zero there, so they are filled with 0.
 */
export function cubicBasisWithKnots(x: number, t: number[], m: number): number[] {
  const out: number[] = new Array(m).fill(0);
  if (x <= t[0]) { out[0] = 1; return out; }
  if (x >= t[t.length-1]) { out[m-1] = 1; return out; }
  // The unique interval t[k] <= x < t[k+1]: the largest index with t[k] <= x (knots are nondecreasing).
  let lo = 0, hi = t.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (t[mid] <= x) lo = mid; else hi = mid; }
  const k = lo;
  // b[j] holds the order-p value of entry k-3+j (zero outside the support k-p..k).
  let b0 = 0, b1 = 0, b2 = 0, b3 = 1;
  for (let p = 1; p <= 3; p++) {
    const f = (i: number, left: number, right: number): number =>
      (t[i+p] === t[i] ? 0 : (x-t[i])/(t[i+p]-t[i])*left) +
      (t[i+p+1] === t[i+1] ? 0 : (t[i+p+1]-x)/(t[i+p+1]-t[i+1])*right);
    // entries k-p..k at order p; entry i needs order p-1 values of i and i+1.
    const n0 = p >= 3 ? f(k-3, b0, b1) : 0;
    const n1 = p >= 2 ? f(k-2, b1, b2) : 0;
    const n2 = f(k-1, b2, b3);
    const n3 = f(k, b3, 0);
    b0 = n0; b1 = n1; b2 = n2; b3 = n3;
  }
  out[k-3] = b0; out[k-2] = b1; out[k-1] = b2; out[k] = b3;
  return out;
}
