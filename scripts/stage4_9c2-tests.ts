import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {HC_EV_NM} from '../src/models/base';
import {getSiliconOpticalConstants, SI_FINAL_RANGE} from '../src/optics/materials';
import {SI_FINAL_DATA} from '../src/optics/siFinalData';
import {TabulatedSiModel} from '../src/models/tabulated';
import {evaluateSubstrateOpticalConstants} from '../src/solver/calculator';

const raw = readFileSync(new URL('../../si-final.mat', import.meta.url), 'ascii');
const source = raw.trim().split(/\r?\n/).slice(3).map(line => line.trim().split(/\s+/).map(Number)).reverse();
assert.deepEqual(SI_FINAL_DATA, source);
assert.equal(source.length, 636);
const near = (a: number, b: number, tol = 1e-10) => assert.ok(Math.abs(a-b) < tol, `${a} != ${b}`);
for (const [energy, eps1, eps2] of SI_FINAL_DATA) {
  const opt = getSiliconOpticalConstants(HC_EV_NM / energy);
  near(opt.eps1!, eps1); near(opt.eps2!, eps2);
  near(opt.n * opt.n - opt.k * opt.k, eps1);
  near(2 * opt.n * opt.k, eps2, 2e-8);
}
// Interior off-grid values checked against an independently expanded Hermite polynomial.
for (const i of [1, 40, 160, 320, 500, 633]) {
  const rows = SI_FINAL_DATA.slice(i-1, i+3);
  const h = rows.slice(1).map((r,j) => r[0]-rows[j][0]);
  for (const column of [1,2] as const) {
    const y = rows.map(r => r[column]), d = h.map((v,j) => (y[j+1]-y[j])/v);
    const derivative = (a: number, b: number, ha: number, hb: number) =>
      a*b <= 0 ? 0 : 3*(ha+hb)/((2*hb+ha)/a+(hb+2*ha)/b);
    const m0 = derivative(d[0],d[1],h[0],h[1]), m1 = derivative(d[1],d[2],h[1],h[2]);
    const dx = .37*h[1];
    const expected = y[1]+dx*(m0+dx*((3*d[1]-2*m0-m1)/h[1]+dx*(m0+m1-2*d[1])/h[1]**2));
    const opt = getSiliconOpticalConstants(HC_EV_NM/(rows[1][0]+dx));
    near(column === 1 ? opt.eps1! : opt.eps2!, expected);
  }
}
for (let i = 0; i < SI_FINAL_DATA.length-1; i++) {
  const a = SI_FINAL_DATA[i], b = SI_FINAL_DATA[i+1];
  for (let j = 1; j < 10; j++) {
    const opt = getSiliconOpticalConstants(HC_EV_NM/(a[0]+j/10*(b[0]-a[0])));
    for (const c of [1,2] as const) {
      const eps = c === 1 ? opt.eps1! : opt.eps2!;
      assert.ok(eps >= Math.min(a[c],b[c])-1e-12 && eps <= Math.max(a[c],b[c])+1e-12);
    }
    assert.ok(Number.isFinite(opt.n) && Number.isFinite(opt.k) && opt.k >= 0);
  }
}
for (const wavelength of [190, 900, 1000, 1200, SI_FINAL_RANGE.minWavelengthNm, SI_FINAL_RANGE.maxWavelengthNm]) {
  assert.ok(Number.isFinite(TabulatedSiModel.calculate(wavelength, {}).n));
}
for (const wavelength of [0, -1, NaN, Infinity, SI_FINAL_RANGE.minWavelengthNm-1e-8, SI_FINAL_RANGE.maxWavelengthNm+1e-8]) {
  for (const calculate of [getSiliconOpticalConstants,
    (w: number) => TabulatedSiModel.calculate(w, {}),
    (w: number) => TabulatedSiModel.calculateN(w, {}),
    (w: number) => TabulatedSiModel.calculateK(w, {}),
    (w: number) => TabulatedSiModel.calculateEpsilon(w, {}),
    (w: number) => evaluateSubstrateOpticalConstants({name:'Si', materialType:'tabulated',modelId:'tabulated_si',parameters:{}},w)]) {
    assert.throws(() => calculate(wavelength), /Si-final wavelength .* outside supported range/);
  }
}
console.log('Si-final: source fidelity (636 rows), knot recovery, off-grid PCHIP, shape preservation (5715 samples), range and calculator error propagation PASS');
