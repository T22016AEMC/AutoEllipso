/**
 * Checks of the thickness scan for a single film that absorbs over the whole range (src/autofit/absorbScan.ts), on a film generated here:
 *
 * G  the scan grid and the "good interval" rule (no film needed)
 * T  a range is filled: the scan returns the best thickness inside it, labelled as decided by the range
 * U  no range: the curve is still fitted, the thickness is declared undetermined and the true thickness lies inside a listed interval
 * C  the Cauchy model says that the film absorbs instead of reporting a failed transparent fit
 *
 *   npx tsx scripts/absorb-checks.ts
 */
import { goodIntervals, scanGrid } from '../src/autofit/absorbScan';
import { CAUCHY_ABSORBS_MESSAGE, runAutofit } from '../src/autofit/target';
import type { LayerSpec, ModelKey, PsiDeltaPoint } from '../src/autofit/types';
import { Complex } from '../src/optics/complex';
import { getSiliconOpticalConstants } from '../src/optics/materials';
import { solveEllipsometryTMM } from '../src/solver/transferMatrix';

const rows: { id: string; ok: boolean }[] = [];
const check = (id: string, ok: boolean, detail: string) => { rows.push({ id, ok }); console.log(`${ok ? 'pass  ' : 'FAIL  '} ${id.padEnd(30)} ${detail}`); };
const f = (v: number, d = 2) => v.toFixed(d);

// G
{
  const g = scanGrid(5, 250);
  const ratios = g.slice(1).map((v, i) => v / g[i]);
  check('G-grid-geometric', g[0] === 5 && Math.abs(g[g.length - 1] - 250) < 1e-9 && Math.max(...ratios) <= 1.2 + 1e-9, `${g.length} 個點，最大比值 ${f(Math.max(...ratios), 3)}`);
  const narrow = scanGrid(10, 11);
  check('G-grid-min-points', narrow.length >= 6 && narrow[0] === 10 && Math.abs(narrow[narrow.length - 1] - 11) < 1e-9, `${narrow.length} 個點`);
  const curve = [10, 12, 14, 16, 18, 20, 22, 24].map((d, i) => ({ thicknessNm: d, mse: [3, 1.2, 1, 1.5, 2.5, 1.1, 1.25, 4][i] }));
  const iv = goodIntervals(curve, 1.3);
  check('G-two-intervals-no-merge-across-gap', iv.length === 2 && iv[0].loNm < 12 && iv[0].hiNm > 14 && iv[0].hiNm < 16 && iv[1].loNm > 18 && iv[1].hiNm > 22, iv.map(v => `${f(v.loNm)}–${f(v.hiNm)}`).join('、'));
}

// a film that absorbs over the whole range: two broad Lorentz bands (made up here), on Si
const lor = (e: number, A: number, E0: number, G: number): [number, number] => { const u = E0 * E0 - e * e, D = u * u + G * G * e * e; return [A * u / D, A * G * e / D]; };
const filmN = (wl: number): Complex => {
  const e = 1239.841984 / wl; let re = 2.2, im = 0;
  for (const [A, E0, G] of [[30, 2.4, 2.4], [55, 4.6, 3]]) { const q = lor(e, A, E0, G); re += q[0]; im += q[1]; }
  const m = Math.hypot(re, im); return new Complex(Math.sqrt((m + re) / 2), Math.sqrt(Math.max(0, (m - re) / 2)));
};
let seed = 11;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5) * 2;
const TRUE_D = 30;
const pts: PsiDeltaPoint[] = [];
for (const aoi of [65, 70, 75]) for (let wl = 300; wl <= 1500; wl += 8) {
  const si = getSiliconOpticalConstants(wl);
  const r = solveEllipsometryTMM(new Complex(1, 0), [{ thicknessNm: TRUE_D, N: filmN(wl), name: 'film' }], new Complex(si.n, si.k), wl, aoi);
  pts.push({ wavelengthNm: wl, aoiDeg: aoi, psiDeg: r.psiDeg + 0.02 * rnd(), deltaDeg: ((r.deltaDeg % 360) + 360) % 360 + 0.04 * rnd() });
}
const L = (model: ModelKey, extra: Partial<LayerSpec> = {}): LayerSpec => ({ kind: 'film', model, start: 'auto', expectedNm: null, tolPct: null, ...extra });

// T
{
  const t0 = Date.now(), r = runAutofit(pts, { layers: [L('auto', { rangeNm: [10, 80] })] });
  check('T-range-scan-used', !!r.scan && r.scan.rangeSource === 'user' && !r.thicknessUndetermined, `d ${f(r.thicknessNm)} nm（真值 ${TRUE_D}）MSE ${f(r.mse, 3)}，${f((Date.now() - t0) / 1000, 1)} s`);
  check('T-range-thickness', Math.abs(r.thicknessNm / TRUE_D - 1) <= 0.12 && r.mse < 3, `d ${f(r.thicknessNm)} nm`);
  check('T-range-labelled', r.notes.some(n => n.includes('膜厚依你填的範圍決定')), '說明文字');
}

// U
{
  const t0 = Date.now(), r = runAutofit(pts, { layers: [L('auto')] });
  const sc = r.scan;
  check('U-no-range-fits', !!sc && r.thicknessUndetermined === true && r.mse < 3, `d ${f(r.thicknessNm)} nm，MSE ${f(r.mse, 3)}，${f((Date.now() - t0) / 1000, 1)} s`);
  check('U-true-thickness-listed', !!sc && sc.intervals.some(v => TRUE_D >= v.loNm - 1e-9 && TRUE_D <= v.hiNm + 1e-9), (sc?.intervals ?? []).map(v => `${f(v.loNm, 1)}–${f(v.hiNm, 1)}`).join('、'));
  check('U-intervals-listed-no-uniqueness', r.notes.some(n => n.includes('膜厚區間')) && !r.notes.some(n => n.includes('唯一')), r.notes.find(n => n.includes('膜厚區間')) ?? ''.padEnd(0));
}

// C
{
  const r = runAutofit(pts, { layers: [L('cauchy')] });
  check('C-cauchy-says-absorbs', r.warnings.some(w => w.message === CAUCHY_ABSORBS_MESSAGE), r.warnings.map(w => w.message).join(' | ').slice(0, 80));
}

const bad = rows.filter(r => !r.ok);
console.log(`\n${rows.length} checks: ${rows.length - bad.length} pass${bad.length ? ', FAIL: ' + bad.map(r => r.id).join(', ') : ''}`);
if (bad.length) process.exitCode = 1;
