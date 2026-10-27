import {HC_EV_NM, dielectricToRefractiveIndex} from '../models/base';

/** PCHIP in energy: Fritsch–Butland harmonic slopes and limited one-sided endpoints. */
export function createEpsilonPchip(table: readonly (readonly [number, number, number])[], name: string,
  range = {minWavelengthNm: HC_EV_NM/table[table.length-1][0], maxWavelengthNm: HC_EV_NM/table[0][0]}) {
  if(table.length<3 || table.some((r,i)=>!r.every(Number.isFinite)||r[0]<=0||r[2]<0||i>0&&r[0]<=table[i-1][0]))throw new Error(`${name}: invalid dielectric table`);
  const energies = table.map(row => row[0]);
  const widths = energies.slice(1).map((e,i) => e-energies[i]);
  function slopes(column: 1 | 2): number[] {
    const secants=widths.map((h,i)=>(table[i+1][column]-table[i][column])/h);
    function endpoint(h0:number,h1:number,d0:number,d1:number):number {
      const slope=((2*h0+h1)*d0-h0*d1)/(h0+h1);
      if(Math.sign(slope)!==Math.sign(d0))return 0;
      if(Math.sign(d0)!==Math.sign(d1)&&Math.abs(slope)>3*Math.abs(d0))return 3*d0;
      return slope;
    }
    const last=secants.length-1, result=[endpoint(widths[0],widths[1],secants[0],secants[1])];
    for(let i=1;i<=last;i++) {
      const before=secants[i-1],after=secants[i];
      if(before===0||after===0||Math.sign(before)!==Math.sign(after))result.push(0);
      else {
        const w1=2*widths[i]+widths[i-1],w2=widths[i]+2*widths[i-1];
        const denominator=w1/before+w2/after;
        // Very small absorption can overflow reciprocal slopes. Scale only that case;
        // ordinary slopes retain the exact Si-final arithmetic from 4.9c-2.
        const scale=Math.min(Math.abs(before),Math.abs(after));
        result.push(Number.isFinite(denominator)?(w1+w2)/denominator:scale*((w1+w2)/(w1*(scale/before)+w2*(scale/after))));
      }
    }
    result.push(endpoint(widths[last],widths[last-1],secants[last],secants[last-1]));
    if(!result.every(Number.isFinite))throw new Error(`${name}: nonfinite PCHIP slopes`);
    return result;
  }
  const eps1Slopes=slopes(1),eps2Slopes=slopes(2);
  return (wavelengthNm:number) => {
    if(!Number.isFinite(wavelengthNm)||wavelengthNm<range.minWavelengthNm||wavelengthNm>range.maxWavelengthNm)
      throw new RangeError(`${name} wavelength ${wavelengthNm} nm outside supported range [${range.minWavelengthNm}, ${range.maxWavelengthNm}] nm; extrapolation and endpoint fallback are disabled.`);
    const energy=HC_EV_NM/wavelengthNm;
    let lo=0,hi=energies.length-1;
    while(hi-lo>1){const mid=(lo+hi)>>>1;if(energies[mid]<=energy)lo=mid;else hi=mid;}
    const h=widths[lo],t=(energy-energies[lo])/h,t2=t*t,t3=t2*t;
    function epsilon(column:1|2,m:number[]):number {
      return (2*t3-3*t2+1)*table[lo][column]+(t3-2*t2+t)*h*m[lo]
        +(-2*t3+3*t2)*table[hi][column]+(t3-t2)*h*m[hi];
    }
    const optical=dielectricToRefractiveIndex(epsilon(1,eps1Slopes),epsilon(2,eps2Slopes));
    if(!Object.values(optical).every(Number.isFinite))throw new Error(`${name}: nonfinite optical constants at ${wavelengthNm} nm`);
    return optical;
  };
}
