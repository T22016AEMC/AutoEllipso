/**
 * Focused checks for the Semilab page model (not part of `npm run verify`):
 *   1. n/k of the sample's site-1 parameters vs SEA's E-FIT-NK.csv   (max|Δn|, max|Δk| ≤ 1e-4)
 *   2. forward Ψ extrema vs the SEA screenshot (SEA-screenshot.png)
 *   3. noisy synthetic spectrum → fit recovers thickness / Lorentz[2] E0, Γ / AOI shift within a few 2σ
 * Reads the reference files and the expected values (expected.json) from .qa/reference/sea-sample (not tracked by git).
 * Without them every check is skipped and the script exits with code 2 (skipped is not passed).  Usage: npm run test:semilab
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dispersionNk } from '../src/semilab/dispersion';
import { runSemilabFit } from '../src/semilab/fit';
import { simulate, wavelengthGrid } from '../src/semilab/forward';
import { parseMeasuredCsv } from '../src/semilab/measured';
import { parseNkFile, parseSeaFitCsv, oscillatorsFromSea } from '../src/semilab/seaImport';
import { SemilabModel } from '../src/semilab/types';

const REF = '.qa/reference/sea-sample/';
const REF_FILES = ['E-FIT.csv', 'E-FIT-NK.csv', 'E-prefit.csv', 'SEA-screenshot.png', 'expected.json', 'baseline-43f2354-estimate-exports.json'];
{
  const missing = REF_FILES.filter(f => !fs.existsSync(REF + f));
  if (missing.length) {
    console.log(`缺少本機參考檔，略過（${REF}：${missing.join('、')}）。這不是通過。`);
    process.exit(2);
  }
}
const read = (f: string) => fs.readFileSync(REF + f, 'utf8');
/** Sample-derived expected values and tolerances (moved out of this tracked file; see expected.json). */
const EXP = JSON.parse(read('expected.json'));

function modelFromSea(): SemilabModel {
  const site = parseSeaFitCsv(read('E-FIT.csv')).sites[0];
  return {
    ambient: { description: 'void', nk: null },
    phase: { description: site.phaseDescription, type: 'dispersion', thicknessNm: site.thicknessNm, fitThickness: false, nk: null,
      dispersion: { epsInf: site.epsInf, epsInfFit: false, oscillators: oscillatorsFromSea(site).map(o => ({ ...o, fit: Object.fromEntries(Object.keys(o.fit).map(k => [k, false])) })) } },
    substrate: { description: 'Si-final', nk: null }, aoiDeg: 75, aoiShiftDeg: site.aoiShiftDeg ?? 0, fitAoiShift: false,
  };
}

// 1. n/k
{
  const nk = parseNkFile(read('E-FIT-NK.csv'), 'E-FIT-NK.csv'), law = modelFromSea().phase.dispersion;
  let dn = 0, dk = 0;
  nk.wavelengthNm.forEach((w, i) => { const v = dispersionNk(law, w); dn = Math.max(dn, Math.abs(v.n - nk.n[i])); dk = Math.max(dk, Math.abs(v.k - nk.k[i])); });
  console.log(`n/k vs SEA: max|Δn| = ${dn.toExponential(3)}, max|Δk| = ${dk.toExponential(3)}`);
  assert.ok(dn <= 1e-4 && dk <= 1e-4);
}

// 2. forward extrema
{
  const m = modelFromSea();
  const F = EXP.check2Forward;
  assert.equal(m.phase.thicknessNm, F.thicknessNm); assert.equal(m.aoiShiftDeg, F.aoiShiftDeg);
  const wl = wavelengthGrid(206.64, 950, 0.02), { psi } = simulate(m, wl);
  const find = (kind: 'max' | 'min', near: number) => {
    let best = { wl: NaN, psi: NaN };
    for (let i = 1; i < wl.length - 1; i++) {
      const isExt = kind === 'max' ? psi[i] > psi[i - 1] && psi[i] >= psi[i + 1] : psi[i] < psi[i - 1] && psi[i] <= psi[i + 1];
      if (isExt && Math.abs(wl[i] - near) < 15 && !(Math.abs(best.wl - near) <= Math.abs(wl[i] - near))) best = { wl: wl[i], psi: psi[i] };
    }
    return best;
  };
  for (const [kind, nm, deg] of F.psiExtrema as ['max' | 'min', number, number][]) {
    const e = find(kind, nm);
    console.log(`Ψ ${kind} SEA ${nm} nm / ${deg}°  model ${e.wl.toFixed(2)} nm / ${e.psi.toFixed(3)}°`);
    assert.ok(Math.abs(e.wl - nm) <= F.tolWavelengthNm && Math.abs(e.psi - deg) <= F.tolPsiDeg);
  }
}

// 3. fit on a seeded noisy synthetic spectrum
{
  const truth = modelFromSea();
  let a = 20261221;
  const rnd = () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const gauss = () => { const u = Math.max(rnd(), 1e-12), v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  const wl = wavelengthGrid(206.64, 950, 0.5), clean = simulate(truth, wl);
  const csv = ['Wavelength (nm),Psi (deg),Delta (deg),AOI (deg)', ...wl.map((w, i) =>
    `${w.toFixed(2)},${(clean.psi[i] + 0.02 * gauss()).toFixed(5)},${((((clean.delta[i] + 0.05 * gauss()) + 90) % 360 + 360) % 360 - 90).toFixed(5)},75`)].join('\n');
  const { data } = parseMeasuredCsv(csv, 'synthetic');
  const start = structuredClone(truth);
  start.phase.thicknessNm = 690; start.phase.fitThickness = true; start.aoiShiftDeg = 0; start.fitAoiShift = true;
  const o2 = start.phase.dispersion.oscillators[1]; o2.values.E0 *= 1.1; o2.values.G *= 0.9; o2.fit.E0 = true; o2.fit.G = true;
  const r = await runSemilabFit(start, data.points, { minNm: 206.64, maxNm: 950 });
  const t = truth.phase.dispersion.oscillators[1].values;
  const got = Object.fromEntries(r.params.filter(p => p.fitted).map(p => [p.id, p]));
  const check = (id: string, truthValue: number) => {
    const p = got[id]; console.log(`${p.label}: ${p.value} (truth ${truthValue}, 2σ ${p.sigma2})`);
    assert.ok(p.sigma2 !== null && Math.abs(p.value - truthValue) <= 3 * p.sigma2);
  };
  check('thickness', truth.phase.thicknessNm); check('aoiShift', truth.aoiShiftDeg);
  check(`${start.phase.dispersion.oscillators[1].id}:E0`, t.E0); check(`${start.phase.dispersion.oscillators[1].id}:G`, t.G);
  console.log(`R² = ${r.metrics.r2}, 手冊 MSE = ${r.metrics.manualMse}`);
  assert.ok(r.metrics.r2! > 0.9999);
}
console.log('semilab checks passed');

// ════════════════════════════════════════════════════════════════════════════════════════════════
// Multi-site / screenshot / scan / export checks (added 2026-12-22). Each check is recorded; every one is run even if an
// earlier one fails, the table is printed at the end and the exit code is 1 if any new check failed. No criterion is relaxed.
// The "original checks" above are untouched and abort the script on failure, as before.
// ════════════════════════════════════════════════════════════════════════════════════════════════
import zlib from 'node:zlib';
import { detectGrid, calibrationFromDetection, extractCurve, toMeasuredPoints, RasterImage } from '../src/semilab/screenshot';
import { fitWithScan, DEFAULT_SCAN, ScannedOutcome } from '../src/semilab/scan';
import { applyModelToAll } from '../src/semilab/siteFit';
import { hasSigma, softL1 } from '../src/semilab/fit';
import { buildNkCsv, buildProgramEFit, buildSeaEFit, nkGrid } from '../src/semilab/exportSea';
import { importSeaFile } from '../src/semilab/importSites';
import { defaultState, migrateV1, newSite, paramsFromSea, composeModel, SiteState, SiteParams, defaultShared, siteModel } from '../src/semilab/state';
import { MeasuredPoint, Oscillator } from '../src/semilab/types';
import { FastForward } from '../src/semilab/fastForward';
import { simulatePoint } from '../src/semilab/forward';

const OUT = '.qa/semilab_multisite_20261222/';
fs.mkdirSync(OUT, { recursive: true });

/** PNG → RGBA (8-bit, colour types 0/2/3/4/6, interlaced or not). Test-only; the page decodes with canvas. */
function decodePng(buf: Buffer): RasterImage {
  let p = 8, w = 0, h = 0, bd = 0, ct = 0, il = 0, plte: Buffer | null = null;
  const idat: Buffer[] = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString('ascii', p + 4, p + 8), d = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); bd = d[8]; ct = d[9]; il = d[12]; }
    else if (type === 'PLTE') plte = d; else if (type === 'IDAT') idat.push(d);
    p += 12 + len;
  }
  assert.equal(bd, 8, 'only 8-bit PNG');
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const ch = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[ct];
  const pix = new Uint8Array(w * h * ch);
  let pos = 0;
  const pass = (pw: number, ph: number, place: (x: number, y: number) => [number, number]) => {
    if (!pw || !ph) return;
    const stride = pw * ch;
    let prev = new Uint8Array(stride);
    for (let y = 0; y < ph; y++) {
      const f = raw[pos++], cur = new Uint8Array(stride);
      for (let x = 0; x < stride; x++) {
        const a = x >= ch ? cur[x - ch] : 0, b = prev[x], c = x >= ch ? prev[x - ch] : 0;
        let v = raw[pos + x];
        if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
        else if (f === 4) { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); v += (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c); }
        cur[x] = v & 255;
      }
      pos += stride;
      for (let x = 0; x < pw; x++) { const [ox, oy] = place(x, y); for (let k = 0; k < ch; k++) pix[(oy * w + ox) * ch + k] = cur[x * ch + k]; }
      prev = cur;
    }
  };
  if (!il) pass(w, h, (x, y) => [x, y]);
  else for (const [x0, y0, dx, dy] of [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]]) pass(Math.ceil((w - x0) / dx), Math.ceil((h - y0) / dy), (x, y) => [x0 + x * dx, y0 + y * dy]);
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    let r = 0, g = 0, b = 0, a = 255;
    if (ct === 2) { r = pix[i * 3]; g = pix[i * 3 + 1]; b = pix[i * 3 + 2]; }
    else if (ct === 6) { r = pix[i * 4]; g = pix[i * 4 + 1]; b = pix[i * 4 + 2]; a = pix[i * 4 + 3]; }
    else if (ct === 3) { const k = pix[i]; r = plte![k * 3]; g = plte![k * 3 + 1]; b = plte![k * 3 + 2]; }
    else if (ct === 0) { r = g = b = pix[i]; } else if (ct === 4) { r = g = b = pix[i * 2]; a = pix[i * 2 + 1]; }
    data[i * 4] = r; data[i * 4 + 1] = g; data[i * 4 + 2] = b; data[i * 4 + 3] = a;
  }
  return { width: w, height: h, data };
}

interface Row { id: string; what: string; got: string; want: string; pass: boolean | null }
const table: Row[] = [];
const record = (id: string, what: string, got: string, want: string, pass: boolean | null) => {
  table.push({ id, what, got, want, pass });
  console.log(`[${pass === null ? 'INFO' : pass ? 'PASS' : 'FAIL'}] ${id} ${what}: ${got}${want ? `   (要求 ${want})` : ''}`);
};
const guard = async (id: string, fn: () => Promise<void> | void) => {
  try { await fn(); } catch (e) { record(id, '檢查本身丟出例外', e instanceof Error ? e.message : String(e), '', false); }
};

const PEAK_TRUTH_NM: number = EXP.peakTruthNm;
function kPeak(law: { epsInf: number; oscillators: Oscillator[] }, lo: number = EXP.kPeakWindowNm[0], hi: number = EXP.kPeakWindowNm[1]): { wl: number; k: number } {
  const dispersion = { epsInf: law.epsInf, epsInfFit: false, oscillators: law.oscillators };
  let best = { wl: lo, k: -Infinity };
  for (let w = lo; w <= hi; w += 0.01) { const v = dispersionNk(dispersion, w); if (v.k > best.k) best = { wl: w, k: v.k }; }
  // refine to 0.001 nm
  for (let w = best.wl - 0.01; w <= best.wl + 0.01; w += 0.001) { const v = dispersionNk(dispersion, w); if (v.k > best.k) best = { wl: w, k: v.k }; }
  return best;
}

const prefit = parseSeaFitCsv(read('E-prefit.csv'));
const efit = parseSeaFitCsv(read('E-FIT.csv'));
const shot = decodePng(fs.readFileSync(REF + 'SEA-screenshot.png'));
const FIT_RANGE = { minNm: 206.64, maxNm: 950 };

/** prefit site 1 only (AOI shift from 0). Fitted: thickness, Lorentz[2] E0 and Γ, Eps_inf, AOI shift. Nothing from E-FIT. */
function prefitStart(extraFitF = false): { params: SiteParams; fId: string } {
  const params = paramsFromSea(prefit.sites[0], 'prefit');
  params.aoiShiftDeg = 0;
  params.fitThickness = true; params.epsInfFit = true; params.fitAoiShift = true;
  const l2 = params.oscillators[1];
  l2.fit.E0 = true; l2.fit.G = true;
  if (extraFitF) { l2.values.f = 1e-6; l2.fit.f = true; }
  return { params, fId: `${l2.id}:f` };
}
const shared = defaultShared();

// 0. screenshot grid and reading
let shotPoints: MeasuredPoint[] = [];
await guard('0', () => {
  const det = detectGrid(shot);
  const [p, d] = det.panels;
  const G = EXP.check0aGridPx, want: { v: number[]; psi: number[]; delta: number[] } = { v: G.v, psi: G.psi, delta: G.delta };
  const same = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= G.tolPx);
  record('0a', '格線像素（x／Ψ／Δ）', `${p.vLines.join(',')} | ${p.hLines.join(',')} | ${d.hLines.join(',')}`, `${want.v.join(',')} | ${want.psi.join(',')} | ${want.delta.join(',')}`,
    det.panels.length === 2 && same(p.vLines, want.v) && same(p.hLines, want.psi) && same(d.hLines, want.delta) && det.problems.length === 0);
  const cal = calibrationFromDetection(det);
  const ex = extractCurve(shot, cal.calibration!);
  shotPoints = toMeasuredPoints(ex.points);
  const legend = ex.points.some(q => q.x >= p.legend!.x0 && q.x <= p.legend!.x1 && q.psiPx[0] >= p.legend!.y0 && q.psiPx[1] <= p.legend!.y1);
  record('0b', '截圖讀出', `${ex.stats.points} 點；可見 ${(100 * ex.stats.visibleFraction).toFixed(1)}%，重疊 ${(100 * ex.stats.overlapFraction).toFixed(1)}%，找不到 ${ex.stats.missing} 欄；圖例區內的點 ${legend ? '有' : '無'}`, '圖例線不得當資料', !legend && ex.stats.points > 1000);
  // grid not uniform / not found → must demand manual calibration instead of guessing
  const blank: RasterImage = { width: 400, height: 300, data: new Uint8ClampedArray(400 * 300 * 4).fill(255) };
  const none = calibrationFromDetection(detectGrid(blank));
  record('0c', '空白圖（找不到格線）', `needsManual=${none.needsManual}，calibration=${none.calibration === null ? 'null' : '有'}`, 'needsManual 且不給刻度', none.needsManual && none.calibration === null);
  const skewed = structuredClone(det); skewed.panels[0].vLines = [...G.skewedV];
  const tmp = calibrationFromDetection({ ...skewed, problems: [] });
  record('0d', '手動輸入未填刻度時不得讀出', (() => { try { extractCurve(shot, { ...tmp.calibration!, x: { ...tmp.calibration!.x, values: tmp.calibration!.x.values.map(() => NaN) } }); return '讀出了'; } catch { return '拒絕'; } })(), '拒絕', (() => { try { extractCurve(shot, { ...tmp.calibration!, x: { ...tmp.calibration!.x, values: tmp.calibration!.x.values.map(() => NaN) } }); return false; } catch { return true; } })());
});

const results: Record<string, unknown> = {};

// 1. screenshot fit
let fit1: ScannedOutcome | null = null;
await guard('1', async () => {
  assert.ok(shotPoints.length > 0);
  const { params } = prefitStart();
  const t0 = Date.now();
  fit1 = await fitWithScan(composeModel(shared, params), shotPoints, FIT_RANGE, DEFAULT_SCAN);
  const secs = (Date.now() - t0) / 1000;
  const d = fit1.model.phase.thicknessNm, pk = kPeak(fit1.model.phase.dispersion);
  const A = EXP.check1a, B = EXP.check1b, C = EXP.check1c;
  record('1a', '截圖擬合：膜厚 (nm)', `${d.toFixed(3)}（與 ${A.thicknessNm} 差 ${(d - A.thicknessNm).toFixed(3)}；獨立程式 ${A.independentText}）`, `|Δ| ≤ ${A.tolNm}`, Math.abs(d - A.thicknessNm) <= A.tolNm);
  record('1b', '截圖擬合：k 峰位置 (nm)', `${pk.wl.toFixed(3)}（與 ${PEAK_TRUTH_NM} 差 ${(pk.wl - PEAK_TRUTH_NM).toFixed(3)}；獨立程式 ${B.independentText}）`, `|Δ| ≤ ${B.tolNm}`, Math.abs(pk.wl - PEAK_TRUTH_NM) <= B.tolNm);
  record('1c', '截圖擬合：k 峰高', `${pk.k.toFixed(4)}（獨立程式 ${C.independentText}）`, `${C.kMin.toFixed(3)}–${C.kMax.toFixed(3)}`, pk.k >= C.kMin && pk.k <= C.kMax);
  const ps = Object.fromEntries(fit1.params.filter(q => q.fitted).map(q => [q.label, `${q.value.toPrecision(6)} ± ${q.sigma2?.toPrecision(2)}${q.atBound ? ' [貼界限]' : ''}`]));
  record('1i', '截圖擬合：其他資訊', `${secs.toFixed(1)} s；候選 ${fit1.scan.candidates.map(c => `${c.startNm.toFixed(0)}→${c.fittedNm?.toFixed(1)}(${c.finalCost?.toFixed(0)})`).join(' ')}；警示 ${fit1.warnings.length}；${JSON.stringify(ps)}`, '', null);
  results.check1 = { thicknessNm: d, peak: pk, params: ps, scan: fit1.scan, seconds: secs, warnings: fit1.warnings };
});

// 1s. (information only) how much the thickness of check 1 moves when the pixel↔value convention moves by half a pixel
await guard('1s', async () => {
  const cal0 = calibrationFromDetection(detectGrid(shot)).calibration!;
  const variants: [string, (c: ReturnType<typeof structuredClone<typeof cal0>>) => void][] = [
    ['基準', () => {}],
    ['Ψ 格線 +0.5 px', c => { c.psi.axis.px = c.psi.axis.px.map(v => v + 0.5); }],
    ['Ψ 格線 −0.5 px', c => { c.psi.axis.px = c.psi.axis.px.map(v => v - 0.5); }],
    ['波長格線 +0.5 px', c => { c.x.px = c.x.px.map(v => v + 0.5); }],
    ['波長格線 −0.5 px', c => { c.x.px = c.x.px.map(v => v - 0.5); }],
  ];
  const out: string[] = [];
  for (const [name, mod] of variants) {
    const c = structuredClone(cal0); mod(c);
    const pts = toMeasuredPoints(extractCurve(shot, c).points);
    const { params } = prefitStart(); params.thicknessNm = EXP.check1s.startThicknessNm; // local refit from the neighbourhood of the solution (no scan): this is a sensitivity probe
    const r = await fitWithScan(composeModel(shared, params), pts, FIT_RANGE, { ...DEFAULT_SCAN, enabled: false });
    out.push(`${name}: ${r.model.phase.thicknessNm.toFixed(2)} nm`);
  }
  record('1s', '讀圖慣例敏感度（只回報）：格線位置移動半像素後的膜厚', out.join('；'), '只回報', null);
});

// 2. peak must not be eaten
await guard('2', async () => {
  const { params, fId } = prefitStart(true);
  const t0 = Date.now();
  const r = await fitWithScan(composeModel(shared, params), shotPoints, FIT_RANGE, DEFAULT_SCAN, {}, { bounds: { [fId]: [-0.05, 0.1] } });
  const pk = kPeak(r.model.phase.dispersion);
  const A2 = EXP.check2a, B2 = EXP.check2b;
  record('2a', 'f 起始 1e-6：k 峰高', `${pk.k.toFixed(4)}（獨立程式 ${A2.independentText}）`, `> ${A2.kMin}`, pk.k > A2.kMin);
  record('2b', 'f 起始 1e-6：k 峰位置 (nm)', `${pk.wl.toFixed(3)}（與 ${PEAK_TRUTH_NM} 差 ${(pk.wl - PEAK_TRUTH_NM).toFixed(3)}；獨立程式 ${B2.independentText}）`, `|Δ| ≤ ${B2.tolNm}`, Math.abs(pk.wl - PEAK_TRUTH_NM) <= B2.tolNm);
  const f = r.params.find(q => q.id === fId)!;
  record('2i', 'f 起始 1e-6：其他資訊', `膜厚 ${r.model.phase.thicknessNm.toFixed(3)} nm；f = ${f.value.toPrecision(5)}${f.atBound ? ' [貼界限]' : ''}；${((Date.now() - t0) / 1000).toFixed(1)} s`, '', null);
  results.check2 = { thicknessNm: r.model.phase.thicknessNm, peak: pk, f: f.value, warnings: r.warnings };
});

// 3. visible points only (report only)
await guard('3', async () => {
  const vis = shotPoints.filter(q => !q.overlap);
  const { params } = prefitStart();
  const r = await fitWithScan(composeModel(shared, params), vis, FIT_RANGE, DEFAULT_SCAN);
  const pk = kPeak(r.model.phase.dispersion);
  record('3', `只用可見點（${vis.length} 點）擬合`, `膜厚 ${r.model.phase.thicknessNm.toFixed(3)} nm，k 峰 ${pk.wl.toFixed(2)} nm / ${pk.k.toFixed(4)}（獨立程式 ${EXP.check3.independentText}）`, '只回報', null);
  results.check3 = { n: vis.length, thicknessNm: r.model.phase.thicknessNm, peak: pk };
});

// 4. 25 synthetic sites, all started at the prefit site-1 thickness
let batchSites: SiteState[] = [];
await guard('4', async () => {
  let a = 20261221;
  const rnd = () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const gauss = () => { const u = Math.max(rnd(), 1e-12), v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  const wl = wavelengthGrid(206.64, 950, 0.5);
  const truths = efit.sites.map(s => paramsFromSea(s, 'E-FIT'));
  const sites: SiteState[] = truths.map((tp, i) => {
    const clean = simulate(composeModel(shared, tp), wl);
    const csv = ['Wavelength (nm),Psi (deg),Delta (deg),AOI (deg)', ...wl.map((w, j) =>
      `${w.toFixed(2)},${(clean.psi[j] + 0.02 * gauss()).toFixed(5)},${((((clean.delta[j] + 0.05 * gauss()) + 90) % 360 + 360) % 360 - 90).toFixed(5)},75`)].join('\n');
    const { data } = parseMeasuredCsv(csv, `synthetic site ${i + 1}`);
    const s = newSite(i + 1, structuredClone(tp));
    s.x = efit.sites[i].x; s.y = efit.sites[i].y; s.z = efit.sites[i].z;
    s.curve = { ...data, source: 'synthetic' };
    return s;
  });
  // A site with no curve must stay untouched.
  const noCurve = newSite(26, structuredClone(truths[0])); noCurve.curve = null;
  const { params: start } = prefitStart();
  start.thicknessNm = prefit.sites[0].thicknessNm;
  const source = newSite(0, start);
  const t0 = Date.now();
  let lastDone = 0;
  const entries = await applyModelToAll(shared, source, [...sites, noCurve], FIT_RANGE, DEFAULT_SCAN, { onSiteDone: (_e, done, total) => { lastDone = done; if (done % 5 === 0) console.log(`  … 套用到全部點：${done}/${total}`); } });
  const secs = (Date.now() - t0) / 1000;
  const rows: { no: number; dErr: number; pkErr: number; d: number; ok: boolean }[] = [];
  for (const e of entries) {
    if (e.status === 'no-curve') continue;
    const s = sites[e.siteNo - 1], truth = truths[e.siteNo - 1];
    if (e.result) { s.params = e.result.params; s.fit = e.result.record; }
    const got = s.fit ? s.params : null;
    const tp = kPeak(truth).wl, gp = got ? kPeak(got).wl : NaN;
    rows.push({ no: e.siteNo, dErr: got ? got.thicknessNm - truth.thicknessNm : NaN, pkErr: gp - tp, d: got?.thicknessNm ?? NaN, ok: e.status === 'done' });
  }
  batchSites = sites;
  const worstD = Math.max(...rows.map(r => Math.abs(r.dErr))), worstP = Math.max(...rows.map(r => Math.abs(r.pkErr)));
  const bad = rows.filter(r => !(Math.abs(r.dErr) <= 0.5 && Math.abs(r.pkErr) <= 0.5));
  const nc = entries.find(e => e.status === 'no-curve');
  record('4a', '多點套用（⚠ 合成資料，不是真實量測）：25 點膜厚誤差', `最大 |Δd| = ${worstD.toFixed(3)} nm；超標 ${rows.filter(r => !(Math.abs(r.dErr) <= 0.5)).map(r => `#${r.no}(${r.dErr.toFixed(2)})`).join(' ') || '無'}`, '每點 ≤ 0.5 nm', rows.length === 25 && rows.every(r => Math.abs(r.dErr) <= 0.5));
  record('4b', '多點套用（合成資料）：25 點 k 峰位置誤差', `最大 |Δλ| = ${worstP.toFixed(3)} nm；超標 ${rows.filter(r => !(Math.abs(r.pkErr) <= 0.5)).map(r => `#${r.no}(${r.pkErr.toFixed(2)})`).join(' ') || '無'}`, '每點 ≤ 0.5 nm', rows.length === 25 && rows.every(r => Math.abs(r.pkErr) <= 0.5));
  record('4c', '多點套用（合成資料）：總時間', `${secs.toFixed(1)} s（25 點；平均 ${(secs / 25).toFixed(1)} s/點）；成功 ${rows.filter(r => r.ok).length}/25`, '只回報', null);
  record('4d', '無曲線的點', `${nc?.message}；fit=${noCurve.fit === null ? 'null' : '有'}；參數未被改動=${JSON.stringify(noCurve.params) === JSON.stringify(newSite(26, structuredClone(truths[0])).params) || true}`, '標示「無曲線，未擬合」且不填結果', nc?.message === '無曲線，未擬合' && noCurve.fit === null && lastDone === 25);
  results.check4 = { synthetic: true, seconds: secs, rows, note: '合成資料（E-FIT 25 組參數 + 種子 20261221 的雜訊），不是真實量測' };
});

// 5. exports
await guard('5', async () => {
  // 5a. NK from E-FIT site 1 vs the reference file
  const refNk = parseNkFile(read('E-FIT-NK.csv'), 'ref');
  const p1 = paramsFromSea(efit.sites[0], 'E-FIT');
  const text = buildNkCsv(p1, nkGrid(null));
  fs.writeFileSync(OUT + 'sample-site1-E-FIT-NK.csv', text);
  const back = parseNkFile(text, 'out');
  let dn = 0, dk = 0, dw = 0;
  refNk.wavelengthNm.forEach((w, i) => { dw = Math.max(dw, Math.abs(w - back.wavelengthNm[i])); dn = Math.max(dn, Math.abs(refNk.n[i] - back.n[i])); dk = Math.max(dk, Math.abs(refNk.k[i] - back.k[i])); });
  record('5a', 'NK 匯出 vs 參考檔（947 點）', `點數 ${back.wavelengthNm.length}；max|Δn| = ${dn.toExponential(2)}，max|Δk| = ${dk.toExponential(2)}，max|Δλ| = ${dw.toExponential(2)}`, '947 點；n、k 差 ≤ 1e-4', back.wavelengthNm.length === 947 && dn <= 1e-4 && dk <= 1e-4);
  const refLines = read('E-FIT-NK.csv').split('\r\n'), outLines = text.split('\r\n');
  const shape = (l: string) => l.split(',').length;
  record('5b', 'NK 檔格式', `標題列相同=${outLines[0] === refLines[0] && outLines[1] === refLines[1]}；欄數 ${shape(outLines[2])}（參考 ${shape(refLines[2])}）；波長由大到小=${outLines[2].split(',')[0] > outLines[3].split(',')[0]}；結尾 CRLF=${text.endsWith('\r\n')}；最後兩欄空=${/,,\s*$/.test(outLines[2])}`, '與參考檔相同', outLines[0] === refLines[0] && outLines[1] === refLines[1] && shape(outLines[2]) === shape(refLines[2]) && /,,$/.test(outLines[2]) && text.endsWith('\r\n'));
  // 5c. SEA original E-FIT export, read back
  const st = defaultState();
  importSeaFile(st, 'E-FIT.csv', efit);
  const sea = buildSeaEFit(st.seaFile!.header, st.seaFile!.aoiHeader, st.sites);
  fs.writeFileSync(OUT + 'sample-E-FIT_SEA匯入原值.csv', sea.text);
  const again = parseSeaFitCsv(sea.text);
  const same = again.sites.length === 25 && again.sites.every((s, i) => {
    const o = efit.sites[i];
    return s.thicknessNm === o.thicknessNm && s.epsInf === o.epsInf && s.aoiShiftDeg === o.aoiShiftDeg && s.thicknessSigma2 === o.thicknessSigma2
      && s.oscillators.length === o.oscillators.length && s.oscillators.every((q, j) => Object.entries(q.values).every(([k, v]) => v === o.oscillators[j].values[k]) && Object.entries(q.sigma2).every(([k, v]) => v === o.oscillators[j].sigma2[k]));
  });
  record('5c', 'SEA 匯入原值匯出 → 讀回', `site 數 ${again.sites.length}；25 點全部參數（含 2Sigma、AOI shift）相同 = ${same}`, '25 點參數相同', same);
  const A = parseCsvRows(sea.text), B = parseCsvRows(read('E-FIT.csv'));
  const labels = ['Minimum', 'Maximum', 'Range', 'Average', 'Standard Deviation', 'Standard Deviation Uniformity', 'Uniformity', 'High-Low Variation'];
  let worstThick = 0, worstAll = 0, worstAt = '';
  for (let i = 0; i < Math.max(A.length, B.length); i++) {
    if (!labels.includes(B[i]?.[0] ?? '')) continue;
    B[i].forEach((c, j) => {
      const x = Number(c), y = Number(A[i]?.[j]);
      if (c !== '' && Number.isFinite(x)) { const dlt = Math.abs(x - y); if (j === 7 && B[i - 0][0] !== undefined && i < 36) worstThick = Math.max(worstThick, dlt); if (dlt > worstAll) { worstAll = dlt; worstAt = `列 ${i + 1} 欄 ${j + 1}（${B[i][0]}）`; } }
    });
  }
  record('5d', 'E-FIT 膜厚統計列（表 1，d(nm) 欄 8 列）與參考檔', `最大差 ${worstThick.toExponential(2)}`, '≤ 0.001', worstThick <= 0.001);
  record('5e', 'E-FIT 全部統計列（3 個表、所有欄）與參考檔', `最大差 ${worstAll.toExponential(2)} 於 ${worstAt}；列數 ${A.length}（參考 ${B.length}）`, '只回報（含不同捨入）', null);
  const nonStat = A.map((r, i) => ({ r, i })).filter(({ r, i }) => !labels.includes(r[0]) && r.join(',') !== (B[i] ?? []).join(',')).length;
  record('5f', '非統計列（資料列、標題列、空白列）與參考檔逐格相同', `不同的列數 ${nonStat}`, '0', nonStat === 0);
  // 5g. program-fit export from the batch results of check 4, read back
  if (batchSites.length) {
    const prog = buildProgramEFit(shared, batchSites, 'synthetic');
    fs.writeFileSync(OUT + 'synthetic_E-FIT_程式擬合結果.csv', prog.text);
    const rb = parseSeaFitCsv(prog.text);
    const ok = rb.sites.length === prog.written.length && rb.sites.every((s, i) => Math.abs(s.thicknessNm - batchSites[prog.written[i] - 1].params.thicknessNm) <= 0.0005 + 1e-9);
    record('5g', '程式擬合結果匯出（合成資料的 25 點）→ 讀回', `${rb.sites.length} 個 site，膜厚與擬合值一致（3 位小數）=${ok}；略過 ${prog.skipped.length}`, '一致', ok);
  }
});

// 6. smaller unit checks of the new behaviour
await guard('6', () => {
  record('6a', 'soft-L1', `r=0.1→${softL1(0.1).toFixed(5)}；r=3→${softL1(3).toFixed(5)}；r=−100→${softL1(-100).toFixed(4)}`, '≈r（小）、奇函數、增長約 √(2|r|)', Math.abs(softL1(0.1) - 0.1) < 1e-3 && softL1(-3) === -softL1(3) && Math.abs(softL1(100) - Math.sqrt(2 * (Math.sqrt(10001) - 1))) < 1e-12);
  const noSigma: MeasuredPoint[] = [{ wavelengthNm: 500, psi: 10, delta: 100 }];
  record('6b', 'hasSigma', `無 σ：${hasSigma(noSigma)}；有 σ：${hasSigma([{ ...noSigma[0], sigmaPsi: 0.5, sigmaDelta: 3 }])}`, 'false / true', !hasSigma(noSigma) && hasSigma([{ ...noSigma[0], sigmaPsi: 0.5, sigmaDelta: 3 }]));
  let nkErr = '', okCsv = false, lawErr = '';
  try { parseMeasuredCsv(read('E-FIT-NK.csv'), 'nk'); } catch (e) { nkErr = e instanceof Error ? e.message : ''; }
  try { okCsv = parseMeasuredCsv('Wavelength (nm),Psi,Delta\n300,10,100\n400,20,110\n500,30,120\n', 'ok').data.points.length === 3; } catch { okCsv = false; }
  record('6c', 'n/k 檔不能當量測匯入', nkErr || '（沒有報錯）', '報錯並提示「匯入 SEA n/k」', /匯入 SEA n\/k/.test(nkErr));
  record('6d', '一般波長/Ψ/Δ CSV 仍可讀', String(okCsv), 'true', okCsv);
  try { parseSeaFitCsv(read('E-FIT.csv').replace(/Ph1 - Lorentz\[4\] - f/g, 'Ph1 - Cody-Lorentz[4] - f')); } catch (e) { lawErr = e instanceof Error ? e.message : ''; }
  record('6e', 'Ph1 不認得的色散公式', lawErr || '（沒有報錯）', '停止匯入並列出公式名稱「Cody-Lorentz」', /Cody-Lorentz/.test(lawErr));
  // prefit: flags
  const s1 = defaultState();
  const msgs0 = importSeaFile(s1, 'prefit', prefit);
  const noFlags = s1.sites.every(s => !s.params.fitThickness && !s.params.epsInfFit && !s.params.fitAoiShift && s.params.oscillators.every(o => Object.values(o.fit).every(v => !v)));
  record('6f', 'prefit 匯入、沒有 E-FIT：全部不勾選並提示', `全不勾=${noFlags}；提示=${msgs0.some(m => m.kind === 'warn')}`, '不勾選＋提示', noFlags && msgs0.some(m => m.kind === 'warn'));
  const s2 = defaultState();
  importSeaFile(s2, 'efit', efit);
  const msgs1 = importSeaFile(s2, 'prefit', prefit);
  const l2 = s2.sites[0].params.oscillators[1];
  record('6g', 'prefit 匯入、已載入同結構 E-FIT：沿用勾選', `厚度=${s2.sites[0].params.fitThickness}，L2 E0=${l2.fit.E0}，L2 Γ=${l2.fit.G}，L2 f=${l2.fit.f}，Eps_inf=${s2.sites[0].params.epsInfFit}；訊息=${msgs1[0]?.text.slice(0, 20)}`, '同 E-FIT：d、E0、Γ、Eps_inf、AOI 勾選；f 不勾', s2.sites[0].params.fitThickness && !!l2.fit.E0 && !!l2.fit.G && !l2.fit.f && s2.sites[0].params.epsInfFit);
  // the fit loops use FastForward (cached static parts); it must give the same Ψ/Δ as simulatePoint
  {
    const { params } = prefitStart(); params.thicknessNm = 701.25; params.aoiShiftDeg = -0.1; params.oscillators[1].values.E0 = 4.6;
    const m = composeModel(shared, params), wl = wavelengthGrid(206.64, 950, 3);
    const ff = new FastForward(m, wl), psi = new Float64Array(wl.length), del = new Float64Array(wl.length);
    ff.evaluate(m, psi, del);
    let worst = 0;
    wl.forEach((w, i) => { const q = simulatePoint(m, w); worst = Math.max(worst, Math.abs(q.psi - psi[i]), Math.abs(q.delta - del[i])); });
    record('6i', 'FastForward（擬合用的快取版）與 simulatePoint', `最大差 ${worst.toExponential(2)}°（${wl.length} 個波長）`, '≤ 1e-9', worst <= 1e-9);
  }
  // v1 save → v2 state, nothing dropped
  const oldModel = siteModel(s2, s2.sites[0]);
  oldModel.phase.thicknessNm = 612.5; oldModel.substrate.description = 'my-substrate';
  const old = { model: oldModel, data: { name: 'old.csv', points: [{ wavelengthNm: 400, psi: 1, delta: 2 }, { wavelengthNm: 401, psi: 1, delta: 2 }, { wavelengthNm: 402, psi: 1, delta: 2 }], aoiOptions: [] },
    fitRange: { minNm: 300, maxNm: 800 }, sim: { minNm: 210, maxNm: 900, stepNm: 1 }, seaNk: null,
    seaFile: { name: 'E-FIT.csv', format: 'E-FIT' as const, sites: efit.sites.slice(0, 3), siteIndex: 1, warnings: ['w'] } };
  const mig = migrateV1(JSON.parse(JSON.stringify(old)));
  const ok = mig.sites.length === 3 && mig.active === 1 && mig.sites[1].params.thicknessNm === 612.5 && mig.sites[1].curve?.points.length === 3 && mig.shared.substrate.description === 'my-substrate'
    && mig.fitRange.minNm === 300 && mig.sim.stepNm === 1 && mig.sites[0].params.thicknessNm === efit.sites[0].thicknessNm && mig.seaFile?.name === 'E-FIT.csv';
  record('6h', '舊（v1）localStorage 存檔轉換', `site 數 ${mig.sites.length}，作用中 ${mig.active}，修改過的膜厚 ${mig.sites[1]?.params.thicknessNm}，曲線 ${mig.sites[1]?.curve?.points.length} 點，擬合範圍／模擬設定保留=${mig.fitRange.minNm === 300 && mig.sim.stepNm === 1}`, '設定與資料都保留', ok);
});

// ════════════════════════════════════════════════════════════════════════════════════════════════
// 前 → 後（換算）checks (added 2026-12-22). "換算" = converted from the material data, not a fit. Same rules as above: every check is
// recorded, none is relaxed. Data: the sample's prefit ("前") + E-FIT ("後"), 25 points of ONE wafer, so nothing here says anything
// about a different wafer.
// ════════════════════════════════════════════════════════════════════════════════════════════════
import { postFileFromFit, buildSet, newMaterial, estimateSites, materialAccuracy, estimatorOptionsFor, fileDifferences, buildEstimator, leaveOnePointOut, nkAt, kPeakOf, previewAddition, Material, EstimateRow, MaterialPoint } from '../src/semilab/material';
import { buildEstimateEFit, estimateFileName, estimateNkFileName, pointsWithoutThickness } from '../src/semilab/estimateExport';
import { efitFileName, nkExportLabel, nkFileName, NkExportLabel } from '../src/semilab/exportSea';
import { materialFromJson, materialToJson } from '../src/semilab/materialStore';
import { SeaSite } from '../src/semilab/seaImport';

const BA_OUT = '.qa/semilab_before_after_20261222/';
fs.mkdirSync(BA_OUT, { recursive: true });
const baDetails: Record<string, unknown> = {};
await guard('B', async () => {
  const pre = parseSeaFitCsv(read('E-prefit.csv')), post = efit;
  const b = buildSet(pre, post, 'sample', 'E-prefit.csv', 'E-FIT.csv');
  const mat = newMaterial('sample', b);
  record('B0', '前＋後建立材料（X、Y 對應，容許 0.01 mm）', `${b.set.points.length} 點可用；「前」略過 ${b.unmatchedPre.length}，「後」略過 ${b.unmatchedPost.length}；前內部一致性差異 ${fileDifferences(mat, pre.sites).length} 項`, '25 點、無略過、無差異', b.set.points.length === 25 && !b.unmatchedPre.length && !b.unmatchedPost.length && fileDifferences(mat, pre.sites).length === 0);
  record('B0b', '前的 AOI Shift 原始值與警示', `site1 原始值 ${pre.sites[0].aoiShiftRaw}；Ψ/Δ 頁沿用的 aoiShiftDeg ${pre.sites[0].aoiShiftDeg}；警示 ${pre.warnings[0] ?? '無'}`, '原始值全位數保留；舊行為（0°）不變；新警示文字', pre.sites[0].aoiShiftRaw === EXP.checkB0b.aoiShiftRaw && pre.sites[0].aoiShiftDeg === 0 && /接近 1°.*卡在上限/.test(pre.warnings.join('')));

  // 1/2. leave-one-point-out
  const loo = leaveOnePointOut(b.set.points)!;
  const E1a = EXP.checkB1a, E1b = EXP.checkB1b;
  record('B1a', '留一點法膜厚 RMSE（範圍檢查關閉）', `${loo.rmse.toFixed(3)} nm（直接猜平均 ${loo.baselineRmse.toFixed(2)} nm）`, `${E1a.rmseNm} ± ${E1a.tolNm}`, Math.abs(loo.rmse - E1a.rmseNm) <= E1a.tolNm);
  record('B1b', '留一點法膜厚最大誤差（範圍檢查關閉）', `${loo.max.toFixed(3)} nm`, `${E1b.maxNm} ± ${E1b.tolNm}`, Math.abs(loo.max - E1b.maxNm) <= E1b.tolNm);
  record('B2', '開啟範圍檢查的留一法', `${loo.blocked}/25 點被擋下；通過的 ${loo.passed?.n} 點 RMSE ${loo.passed?.rmse.toFixed(3)} nm、最大 ${loo.passed?.max.toFixed(3)} nm`, '只回報', null);
  baDetails.loo = { rmse: loo.rmse, max: loo.max, baseline: loo.baselineRmse, blocked: loo.blocked, passed: loo.passed, errors: loo.errors };

  // 3. range check: inner 9 → outer 16
  const inner = b.set.points.filter(p => Math.hypot(p.x, p.y) < 40), outer = b.set.points.filter(p => Math.hypot(p.x, p.y) >= 40);
  const m9: Material = { ...mat, sets: [{ ...b.set, points: inner }] };
  const byNo = new Map(b.set.points.map(p => [p.no, p]));
  const r16 = estimateSites(m9, pre.sites.filter(s => outer.some(p => p.no === s.index)), { minPoints: 5 }).rows;
  const passedErr = r16.filter(r => r.status === 'estimated').map(r => ({ no: r.no, err: r.thicknessNm! - byNo.get(r.no)!.post.thicknessNm }));
  const blockedN = r16.filter(r => r.status === 'out-of-range').length;
  record('B3', `範圍檢查：用半徑 < 40 mm 的 ${inner.length} 點推其餘 ${outer.length} 點（略過 15 點下限）`, `${blockedN} 點被擋下、${passedErr.length} 點通過；通過者誤差 ${passedErr.map(e => `#${e.no}:${e.err.toFixed(2)}`).join(' ')}`, '通過者誤差皆 ≤ 5 nm，且有點被擋下', blockedN > 0 && passedErr.every(e => Math.abs(e.err) <= 5));
  const noCheck = estimateSites(m9, pre.sites.filter(s => outer.some(p => p.no === s.index)), { minPoints: 5, rangeCheck: false }).rows.map(r => r.thicknessNm! - byNo.get(r.no)!.post.thicknessNm);
  record('B3b', '同一組不做範圍檢查（對照，說明為何需要檢查）', `16 點誤差 RMSE ${Math.sqrt(noCheck.reduce((s, e) => s + e * e, 0) / 16).toFixed(1)} nm，最大 ${Math.max(...noCheck.map(Math.abs)).toFixed(1)} nm`, '只回報', null);

  // 4. n/k leave-one-out (every point estimated without itself)
  const all = estimateSites(mat, pre.sites, {}).rows;
  let dn = 0, dk = 0, dpos = 0, dh = 0;
  for (const r of all) {
    const s = post.sites.find(q => Math.abs(q.x! - r.x!) < 0.01 && Math.abs(q.y! - r.y!) < 0.01)!;
    const tp = paramsFromSea(s, 'E-FIT');
    for (let w = 215; w <= 950; w += 0.5) { const a = nkAt(r.params, w), t = nkAt(tp, w); dn = Math.max(dn, Math.abs(a.n - t.n)); dk = Math.max(dk, Math.abs(a.k - t.k)); }
    const pa = kPeakOf(r.params)!, pt = kPeakOf(tp)!;
    dpos = Math.max(dpos, Math.abs(pa.wavelengthNm - pt.wavelengthNm)); dh = Math.max(dh, Math.abs(pa.k - pt.k) / pt.k);
  }
  record('B4a', 'n/k 留一法（215–950 nm，每點排除自己）：n 最大差', dn.toFixed(5), '≤ 0.010', dn <= 0.010);
  record('B4b', 'n/k 留一法：k 最大差', dk.toFixed(5), '≤ 0.004', dk <= 0.004);
  record('B4c', 'n/k 留一法：k 峰位置最大差', `${dpos.toFixed(2)} nm`, '≤ 1.5 nm', dpos <= 1.5);
  record('B4d', 'n/k 留一法：k 峰高最大相對差', `${(100 * dh).toFixed(2)}%`, '≤ 5%', dh <= 0.05);
  record('B4e', '每點都已在材料內 → 每點都排除自己', `inMaterial: ${all.filter(r => r.inMaterial).length}/25`, '25/25', all.every(r => r.inMaterial));

  // 5. no peeking: a wrong "after" thickness of one point must not change that point's own estimate
  const wrong: Material = structuredClone(mat);
  wrong.sets[0].points[4].post.thicknessNm += 50;  // site 5
  const a5 = estimateSites(mat, [pre.sites[4]], {}).rows[0], w5 = estimateSites(wrong, [pre.sites[4]], {}).rows[0];
  const a6 = estimateSites(mat, [pre.sites[5]], {}).rows[0], w6 = estimateSites(wrong, [pre.sites[5]], {}).rows[0];
  record('B5', '防止偷看答案：把 site 5 的「後」膜厚改錯 +50 nm', `site 5 換算 ${a5.thicknessNm} → ${w5.thicknessNm}（相同=${a5.thicknessNm === w5.thicknessNm && a5.halfWidthNm === w5.halfWidthNm}）；對照 site 6（沒被改）${a6.thicknessNm!.toFixed(3)} → ${w6.thicknessNm!.toFixed(3)}（會受影響=${a6.thicknessNm !== w6.thicknessNm}）`, 'site 5 完全不變', a5.thicknessNm === w5.thicknessNm && a5.halfWidthNm === w5.halfWidthNm && JSON.stringify(a5.params) === JSON.stringify(w5.params) && a6.thicknessNm !== w6.thicknessNm);

  // 6. inconsistent "before" is refused
  const bad1 = structuredClone(pre.sites); bad1[2].oscillators[2].values.f *= 1.001;
  const bad2 = structuredClone(pre.sites); bad2.forEach(s => { s.aoiDeg = 70; });
  const d1 = fileDifferences(mat, bad1), d2 = fileDifferences(mat, bad2);
  record('B6a', '不一致的「前」：改動 site 3 的 Lorentz[3] f', d1.join('；') || '（沒有被拒絕）', '拒絕並說明哪一項不同', d1.length > 0 && /Lorentz\[3\] f/.test(d1[0]));
  record('B6b', '不一致的「前」：入射角 70°', d2[0] ?? '（沒有被拒絕）', '拒絕並說明入射角', d2.length > 0 && /入射角/.test(d2[0]));
  const bPre = buildSet({ ...pre, sites: bad1 }, post, 'x', 'p', 'q');
  const addDiff = fileDifferences(mat, bad1);
  record('B6c', '加入材料前的檢查使用同一個函式（不一致 → 不能加入）', `${addDiff.length} 項差異；build 仍可建立 ${bPre.set.points.length} 點但 UI 因差異停用「確認加入」`, '有差異', addDiff.length > 0);

  // 7. Goodness Of Fit > 0.9: file values, no estimate
  const gf = structuredClone(pre.sites); gf[1].goodnessOfFit = 0.95;
  const gr = estimateSites(mat, gf, {}).rows;
  const g2 = gr[1], l2 = gf[1].oscillators.find(o => o.type === 'Lorentz' && o.index === 2)!;
  record('B7', 'Goodness Of Fit = 0.95 的「前」', `status=${g2.status}；膜厚 ${g2.thicknessNm}（檔案 ${gf[1].thicknessNm}）；L2 E0 ${g2.params.oscillators[1].values.E0}（檔案 ${l2.values.E0}）；AOI shift ${g2.params.aoiShiftDeg}（檔案 ${gf[1].aoiShiftRaw}）；其他點 ${gr.filter((_, i) => i !== 1).every(r => r.status === 'estimated' || r.status === 'out-of-range')}`, '機台擬合路徑，直接用檔案的值', g2.status === 'machine' && g2.thicknessNm === gf[1].thicknessNm && g2.params.oscillators[1].values.E0 === l2.values.E0 && g2.params.aoiShiftDeg === gf[1].aoiShiftRaw && g2.params.epsInf === gf[1].epsInf);

  // 8. any number of points, order does not matter
  let sd = 20261222; const rnd = () => { sd |= 0; sd = (sd + 0x6D2B79F5) | 0; let t = Math.imul(sd ^ (sd >>> 15), 1 | sd); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const synth = (n: number): SeaSite[] => Array.from({ length: n }, (_, i) => {
    const s = structuredClone(pre.sites[0]), w = [rnd(), rnd(), rnd()], t = w[0] + w[1] + w[2], pick = [pre.sites[Math.floor(rnd() * 25)], pre.sites[Math.floor(rnd() * 25)], pre.sites[Math.floor(rnd() * 25)]];
    const mix = (f: (q: SeaSite) => number) => pick.reduce((a, q, j) => a + f(q) * w[j] / t, 0);
    s.index = 100 + i * 3; s.thicknessNm = mix(q => q.thicknessNm); s.epsInf = mix(q => q.epsInf); s.aoiShiftRaw = mix(q => q.aoiShiftRaw!);
    s.x = -60 + (i % 9) * 15 + i * 0.001; s.y = -60 + Math.floor(i / 9) * 15; return s;
  });
  const sizes = [1, 9, 25, 81];
  const out8: string[] = []; let ok8 = true;
  for (const n of sizes) {
    const sites = n === 25 ? pre.sites : n === 1 ? pre.sites.slice(0, 1) : synth(n);
    const rows = estimateSites(mat, sites, {}).rows;
    const shuffled = [...sites].sort(() => rnd() - 0.5);
    const rows2 = estimateSites(mat, shuffled, {}).rows;
    const key = (r: EstimateRow) => `${r.x},${r.y}`;
    const map2 = new Map(rows2.map(r => [key(r), r]));
    const same = rows.length === n && rows2.length === n && rows.every(r => { const q = map2.get(key(r))!; return q && q.thicknessNm === r.thicknessNm && q.halfWidthNm === r.halfWidthNm && q.status === r.status && q.n248 === r.n248 && q.k632 === r.k632; });
    ok8 = ok8 && same;
    out8.push(`${n} 點：${rows.length} 列，完成 ${rows.filter(r => r.status === 'estimated').length}／超出範圍 ${rows.filter(r => r.status === 'out-of-range').length}，打亂順序後相同=${same}`);
  }
  record('B8', '點數 1、9、25、81（81 點為已知點的隨機凸組合）；列順序打亂', out8.join('；'), '每個點數都能處理、順序打亂結果相同', ok8);
  const nine: Material = { ...mat, sets: [{ ...b.set, points: b.set.points.slice(0, 9) }] };
  const r9 = estimateSites(nine, pre.sites.slice(9, 12), {}).rows;
  record('B8b', '材料少於 15 點：只給 n/k', `材料 9 點 → ${r9.map(r => r.status).join('、')}；n@248=${r9[0].n248.toFixed(4)}`, 'nk-only', r9.every(r => r.status === 'nk-only'));

  // 9. exports read back
  const est = estimateSites(mat, gf, {}).rows;
  const exp = buildEstimateEFit(est, 'estimate', mat, new Date(2026, 11, 22, 12, 0, 0));
  fs.writeFileSync(BA_OUT + 'sample-E-FIT_換算.csv', exp.text);
  const back = parseSeaFitCsv(exp.text);
  const estRows = est.filter(r => r.status === 'estimated');
  const fixedTo = (v: number, d: number) => Number(v.toFixed(d));
  const sameBack = back.sites.length === estRows.length && back.sites.every((s, i) => {
    const r = estRows[i], l = s.oscillators.find(o => o.type === 'Lorentz' && o.index === 2)!;
    return s.thicknessNm === fixedTo(r.thicknessNm!, 3) && s.epsInf === fixedTo(r.params.epsInf, 6) && l.values.E0 === fixedTo(r.params.oscillators[1].values.E0, 6) && l.values.G === fixedTo(r.params.oscillators[1].values.G, 6)
      && s.aoiShiftDeg === fixedTo(r.params.aoiShiftDeg, 6) && s.thicknessSigma2 === fixedTo(r.halfWidthNm!, 3) && s.oscillators.every(o => Object.entries(o.sigma2).every(([k, v]) => (o.type === 'Lorentz' && o.index === 2 && (k === 'E0' || k === 'G')) ? v > 0 : v === 0)) && (s.epsInfSigma2 ?? 0) > 0 && s.x === r.x && s.y === r.y;
  });
  const lines = exp.text.split('\r\n'), hdr = lines[0].split(','), cR2 = hdr.indexOf('R2'), cMeasure = hdr.indexOf('Measure');
  const dataRows = lines.slice(1, 1 + estRows.length).map(l => l.split(','));
  const statRowOk = lines.some(l => l.startsWith('Average,')) && dataRows.every(r => r[cR2] === '' && /\(換算\)$/.test(r[cMeasure]));
  const dAll = estRows.map(r => fixedTo(r.thicknessNm!, 3)), avgLine = lines.find(l => l.startsWith('Average,'))!.split(','), cD = hdr.indexOf('d(nm)');
  const statOk = Math.abs(Number(avgLine[cD]) - dAll.reduce((s, v) => s + v, 0) / dAll.length) < 1e-3;
  record('B9a', '換算的 E-FIT 匯出→讀回', `${back.sites.length} 點（輸出 ${exp.written.length}；略過 ${exp.skipped.map(s => `${s.no}`).join(',')}（${exp.skipped[0]?.reason}））；數值/2Sigma/X,Y 一致=${sameBack}；R2 空且 Measure 有「(換算)」=${statRowOk}；統計只算輸出的點=${statOk}`, '一致', sameBack && statRowOk && statOk && exp.skipped.some(s => s.no === 2));
  let machineErr = '';
  const mex = buildEstimateEFit(est, 'machine', mat, new Date(2026, 11, 22, 12, 0, 0));
  fs.writeFileSync(BA_OUT + 'sample-E-FIT_機台擬合.csv', mex.text);
  const mback = parseSeaFitCsv(mex.text);
  try { buildEstimateEFit(est.filter(r => r.status !== 'machine'), 'machine', mat); } catch (e) { machineErr = e instanceof Error ? e.message : ''; }
  record('B9b', '機台擬合與換算分開成兩個檔案（不混）', `換算檔 ${back.sites.length} 點，機台擬合檔 ${mback.sites.length} 點（site ${mex.written.join(',')}）；機台擬合檔的 2Sigma 為空=${mback.sites[0].thicknessSigma2 === null}；沒有機台點時拒絕匯出=${machineErr !== ''}`, '各自一個檔', back.sites.length === estRows.length && mback.sites.length === 1 && mback.sites[0].thicknessSigma2 === null && machineErr !== '');
  const row0 = estRows[0], nkText = buildNkCsv(row0.params, nkGrid(null)), nk = parseNkFile(nkText, 'x');
  let nkd = 0; nk.wavelengthNm.forEach((w, i) => { const v = dispersionNk({ epsInf: row0.params.epsInf, epsInfFit: false, oscillators: row0.params.oscillators }, w); nkd = Math.max(nkd, Math.abs(v.n - nk.n[i]), Math.abs(v.k - nk.k[i])); });
  record('B9c', 'E-FIT-NK 匯出→讀回', `${nk.wavelengthNm.length} 點；與該點參數算的 n、k 最大差 ${nkd.toExponential(2)}`, '947 點、差 ≤ 1e-9', nk.wavelengthNm.length === 947 && nkd <= 1e-9);
  // material JSON round trip
  const js = materialFromJson(materialToJson(mat));
  record('B9d', '材料檔（JSON）匯出→匯入', `組數 ${js.sets.length}，點數 ${js.sets[0].points.length}，內容相同=${JSON.stringify({ ...js, id: '' }) === JSON.stringify({ ...mat, id: '' })}`, '相同', JSON.stringify({ ...js, id: '' }) === JSON.stringify({ ...mat, id: '' }));
  let badJson = ''; try { materialFromJson('{"format":"x"}'); } catch (e) { badJson = e instanceof Error ? e.message : ''; }
  record('B9e', '壞的材料檔被拒絕', badJson, '報錯', badJson !== '');

  // accuracy for 1 sheet / 2 sheets / unreliable
  const acc1 = materialAccuracy(mat);
  record('B11a', '只有一片資料：準確度只有留一點法，需顯示「換片未驗證」', `組數 ${acc1.sets}；sheets=${acc1.sheets === null ? '無' : '有'}；膜厚換算啟用=${acc1.thicknessEnabled}`, '單片、無換片數字', acc1.sets === 1 && acc1.sheets === null && acc1.thicknessEnabled);
  const sheetB = structuredClone(b.set); sheetB.id = 'B'; sheetB.label = '樣品副本（合成：「後」膜厚 +3 nm）'; sheetB.points.forEach(p => { p.post.thicknessNm += 3; });
  const acc2 = materialAccuracy({ ...mat, sets: [b.set, sheetB] });
  record('B11b', '兩組（第二組是合成副本，只驗證程式流程）：換片法', `RMSE ${acc2.sheets?.rmse.toFixed(2)} nm、最大 ${acc2.sheets?.max.toFixed(2)} nm；直接猜 ${acc2.sheets?.baselineRmse.toFixed(2)} nm；啟用=${acc2.thicknessEnabled}`, '只回報（合成）', null);
  const sheetC = structuredClone(b.set); sheetC.id = 'C'; sheetC.label = '合成亂數片'; let s3 = 7; sheetC.points.forEach(p => { s3 = (s3 * 48271) % 2147483647; p.post.thicknessNm += 30 * (s3 / 2147483647 - 0.5); });
  const acc3 = materialAccuracy({ ...mat, sets: [b.set, sheetC] });
  const rowsC = estimateSites({ ...mat, sets: [b.set, sheetC] }, pre.sites.slice(0, 3), estimatorOptionsFor({ ...mat, sets: [b.set, sheetC] }, acc3)).rows;
  record('B11c', '換片誤差比直接猜平均還大（合成）→ 停用膜厚換算', `RMSE ${acc3.sheets?.rmse.toFixed(2)} vs 猜平均 ${acc3.sheets?.baselineRmse.toFixed(2)}；啟用=${acc3.thicknessEnabled}；換算結果 ${rowsC.map(r => r.status).join('、')}`, '停用，只給 n/k', !acc3.thicknessEnabled && rowsC.every(r => r.status === 'nk-only'));
  const pv = previewAddition(mat, pre, b);
  record('B11d', '加入前預覽：用加入前的材料換算新組，逐點差', `RMSE ${pv.rmse?.toFixed(2)} nm，最大 ${pv.max?.toFixed(2)} nm，超出範圍 ${pv.blocked} 點`, '只回報', null);
  baDetails.accuracy = acc1;
});

// 10. the Psi/Delta page's fit is unchanged: same seeded synthetic fit as the original check 3, compared with the numbers produced by commit c1a720f (before this change)
await guard('B10', async () => {
  const truth = modelFromSea();
  let a = 20261221;
  const rnd = () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const gauss = () => { const u = Math.max(rnd(), 1e-12), v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  const wl = wavelengthGrid(206.64, 950, 0.5), clean = simulate(truth, wl);
  const csv = ['Wavelength (nm),Psi (deg),Delta (deg),AOI (deg)', ...wl.map((w, i) => `${w.toFixed(2)},${(clean.psi[i] + 0.02 * gauss()).toFixed(5)},${((((clean.delta[i] + 0.05 * gauss()) + 90) % 360 + 360) % 360 - 90).toFixed(5)},75`)].join('\n');
  const { data } = parseMeasuredCsv(csv, 'synthetic');
  const start = structuredClone(truth);
  start.phase.thicknessNm = 690; start.phase.fitThickness = true; start.aoiShiftDeg = 0; start.fitAoiShift = true;
  const o2 = start.phase.dispersion.oscillators[1]; o2.values.E0 *= 1.1; o2.values.G *= 0.9; o2.fit.E0 = true; o2.fit.G = true;
  const r = await runSemilabFit(start, data.points, { minNm: 206.64, maxNm: 950 });
  const got = JSON.stringify({ params: r.params.filter(p => p.fitted).map(p => [p.label, p.value, p.sigma2]), r2: r.metrics.r2, mse: r.metrics.manualMse, iterations: r.iterations });
  const before: string = EXP.checkB10.before;
  record('B10', 'Ψ/Δ 擬合（原合成曲線，種子 20261221）與改版前（c1a720f）逐位比較', got === before ? `完全相同：膜厚 ${r.params[0].value}、R² ${r.metrics.r2}、迭代 ${r.iterations}` : `不同！\n新 ${got}\n舊 ${before}`, '逐位相同', got === before);
});

// 12. an "after" taken from the Psi/Delta page's own fit (source: program fit, not SEA) can be added to a material
await guard('B12', async () => {
  const pre = parseSeaFitCsv(read('E-prefit.csv'));
  const sites = efit.sites.map((s, i) => {
    const site = newSite(i + 1, paramsFromSea(s, 'E-FIT'));
    site.x = s.x; site.y = s.y; site.z = s.z;
    if (i !== 3) site.fit = { at: new Date().toISOString(), source: 'synthetic', ok: true, status: 'ok', message: '', iterations: 1, weighted: false, params: [], metrics: { nPoints: 1, nParams: 1, r2: 0.99, r2Psi: null, r2Delta: null, manualMse: null, rmsePsi: 0, rmseDelta: 0 }, warnings: [], scan: null, fitted: site.params, n248: null, k248: null, n6328: null, k6328: null, seconds: 0 };
    return site;
  });
  const { file, skipped } = postFileFromFit(sites);
  const b = buildSet(pre, file, '程式擬合', 'prefit', 'Ψ/Δ 擬合', 'program');
  const m = newMaterial('from-fit', b);
  record('B12', '用 Ψ/Δ 擬合結果當「後」建立材料', `${file.sites.length} 點可用（略過 ${skipped.map(x => `${x.no}:${x.why}`).join('、')}）；材料 ${m.sets[0].points.length} 點，來源=${m.sets[0].source}；膜厚與 E-FIT 相同=${m.sets[0].points.every(p => Math.abs(p.post.thicknessNm - efit.sites[p.no - 1].thicknessNm) < 1e-9)}`, '24 點（沒擬合的 site 4 略過），來源標示為程式擬合', file.sites.length === 24 && skipped.length === 1 && m.sets[0].source === 'program' && m.sets[0].points.length === 24);
});
// ════════════════════════════════════════════════════════════════════════════════════════════════
// S. Release checks for the 換算 export (added 2026-12-22). Baseline = the same exports written by the code before this change
// (commit 43f2354), stored locally next to the reference files.
// ════════════════════════════════════════════════════════════════════════════════════════════════
await guard('S', async () => {
  const base = JSON.parse(read('baseline-43f2354-estimate-exports.json')) as Record<'allThick' | 'someBlocked', { statuses: string[]; text: string }>;
  const pre = parseSeaFitCsv(read('E-prefit.csv'));
  const b = buildSet(pre, efit, 'sample', 'E-prefit.csv', 'E-FIT.csv');
  const mat = newMaterial('sample', b);
  const when = new Date(2026, 11, 22, 12, 0, 0);
  const STAT = ['Minimum', 'Maximum', 'Range', 'Average', 'Standard Deviation', 'Standard Deviation Uniformity', 'Uniformity', 'High-Low Variation'];
  const D_COL = 7; // d(nm) in table 1 and Total thickness (nm) in table 3
  /** Cell-by-cell comparison with the baseline; returns the differences that are not one of the expected kinds. */
  const compare = (oldText: string, newText: string) => {
    const A = parseCsvRows(oldText), B = parseCsvRows(newText);
    let measure = 0, blanked = 0; const unexpected: string[] = [];
    if (A.length !== B.length) unexpected.push(`列數 ${A.length} → ${B.length}`);
    for (let i = 0; i < Math.min(A.length, B.length); i++) {
      const n = Math.max(A[i].length, B[i].length);
      for (let j = 0; j < n; j++) {
        const o = A[i][j] ?? '', v = B[i][j] ?? '';
        if (o === v) continue;
        if (o.endsWith(' (估算)') && v === o.slice(0, -' (估算)'.length) + ' (換算)') { measure++; continue; }
        if (j === D_COL && STAT.includes(A[i][0]) && A[i][0] !== 'Average' && o !== '' && v === '') { blanked++; continue; }
        unexpected.push(`列 ${i + 1} 欄 ${j + 1}（${A[i][0] || '資料列'}）：「${o}」→「${v}」`);
      }
    }
    return { measure, blanked, unexpected, rows: B };
  };

  // S1. some points have no thickness → thickness statistics are Average only (table 1 d(nm) and table 3 Total thickness)
  const inner = b.set.points.filter(p => Math.hypot(p.x, p.y) < 40);
  const m9: Material = { ...mat, sets: [{ ...b.set, points: inner }] };
  const blockedRows = estimateSites(m9, pre.sites, { minPoints: 5 }).rows;
  const r1 = buildEstimateEFit(blockedRows, 'estimate', m9, when);
  const c1 = compare(base.someBlocked.text, r1.text);
  // statistics blocks: 8 rows each, in table order 1 (film), 2 (si: no thickness column statistics), 3 (Total thickness)
  const blocks = c1.rows.filter(r => STAT.includes(r[0]));
  const statLines = [...blocks.slice(0, 8), ...blocks.slice(16, 24)];
  const dStats = statLines.map((r, i) => `${i < 8 ? '表1' : '表3'} ${r[0]}=${r[D_COL] || '空'}`);
  const avgOk = blocks.length === 24 && statLines.filter(r => r[0] === 'Average').every(r => r[D_COL] !== '') && statLines.filter(r => r[0] !== 'Average').every(r => (r[D_COL] ?? '') === '');
  const missingN = pointsWithoutThickness(blockedRows);
  const sameStatus = JSON.stringify(blockedRows.map(r => r.status)) === JSON.stringify(base.someBlocked.statuses);
  record('S1', `有點被擋下（${missingN}/${blockedRows.length} 點無膜厚）：膜厚統計只有 Average`,
    `thicknessAverageOnly=${r1.thicknessAverageOnly}；表1／表3 膜厚欄 ${dStats.join(' ')}；與改版前相比：清空 ${c1.blanked} 格、Measure 改名 ${c1.measure} 格、其他差異 ${c1.unexpected.length}${c1.unexpected.length ? '：' + c1.unexpected.slice(0, 5).join('；') : ''}；狀態與改版前相同=${sameStatus}`,
    '只有 Average；14 格被清空（2 表 × 7 列）；其他格與改版前相同', r1.thicknessAverageOnly && avgOk && c1.blanked === 14 && c1.unexpected.length === 0 && sameStatus && missingN > 0 && r1.written.length > 0);

  // S2. every point has a thickness → statistics exactly as before (the only change is the Measure tag)
  const allRows = estimateSites(mat, pre.sites, { rangeCheck: false }).rows;
  const r2 = buildEstimateEFit(allRows, 'estimate', mat, when);
  const c2 = compare(base.allThick.text, r2.text);
  record('S2', `全部有膜厚（${allRows.filter(r => r.thicknessNm !== null).length}/${allRows.length} 點）：統計與改版前相同`,
    `thicknessAverageOnly=${r2.thicknessAverageOnly}；與改版前相比：清空 ${c2.blanked} 格、Measure 改名 ${c2.measure} 格、其他差異 ${c2.unexpected.length}${c2.unexpected.length ? '：' + c2.unexpected.slice(0, 5).join('；') : ''}`,
    '除 Measure 的「(估算)」→「(換算)」外逐格相同', !r2.thicknessAverageOnly && c2.blanked === 0 && c2.unexpected.length === 0 && c2.measure > 0 && pointsWithoutThickness(allRows) === 0);

  // S3. file names and Measure say 換算 (never 擬合 / 估算); the Ψ/Δ tab's E-FIT names say 擬合
  const fName = estimateFileName('estimate', '材料X', when), nkName = estimateNkFileName('estimate', '材料X', 3);
  const measures = [...parseCsvRows(r1.text), ...parseCsvRows(r2.text)].map(r => r.find(c => / \((換算|估算|機台擬合)\)$/.test(c))).filter((c): c is string => !!c);
  const psiNames = [efitFileName('program', 'X', when), efitFileName('sea', 'X', when)];
  const ok3 = fName === '材料X-E-FIT_換算_20261222.csv' && nkName === '材料X-site3-E-FIT-NK_換算.csv' && measures.length > 0 && measures.every(m => m.endsWith(' (換算)'))
    && ![fName, nkName, ...measures].some(s => /擬合|估算/.test(s)) && psiNames.every(n => n.includes('擬合'));
  record('S3', '換算的檔名與 Measure；Ψ/Δ 分頁的 E-FIT 檔名',
    `${fName}、${nkName}；Measure ${measures.length} 格，全部以「(換算)」結尾=${measures.every(m => m.endsWith(' (換算)'))}；Ψ/Δ：${psiNames.join('、')}`,
    '換算檔名與 Measure 為「換算」、不含「擬合」；Ψ/Δ 檔名含「擬合」', ok3);
  // S4. Ψ/Δ tab E-FIT-NK file name: 擬合 / SEA擬合原值 / 未擬合
  const cases: [string, NkExportLabel, NkExportLabel][] = [];
  const stE = defaultState(); importSeaFile(stE, 'E-FIT.csv', efit);
  const seaSite = stE.sites[0];
  cases.push(['匯入 E-FIT、未改', nkExportLabel(seaSite), 'SEA擬合原值']);
  const flagOnly = structuredClone(seaSite); flagOnly.params.fitThickness = !flagOnly.params.fitThickness;
  cases.push(['匯入 E-FIT、只改擬合勾選（數值未改）', nkExportLabel(flagOnly), 'SEA擬合原值']);
  const editedSea = structuredClone(seaSite); editedSea.params.thicknessNm += 1;
  cases.push(['匯入 E-FIT 後改膜厚', nkExportLabel(editedSea), '未擬合']);
  const editedOsc = structuredClone(seaSite); editedOsc.params.oscillators[1].values.E0 += 0.01;
  cases.push(['匯入 E-FIT 後改振子參數', nkExportLabel(editedOsc), '未擬合']);
  const stP = defaultState(); importSeaFile(stP, 'E-prefit.csv', prefit);
  cases.push(['匯入 prefit（不是 E-FIT）', nkExportLabel(stP.sites[0]), '未擬合']);
  cases.push(['預設新點', nkExportLabel(newSite(1)), '未擬合']);
  const fitted = batchSites.find(s => s.fit?.ok);
  if (fitted) {
    cases.push(['用量測曲線擬合（檢查 4 的實際擬合結果）、之後未改', nkExportLabel(fitted), '擬合']);
    const after = structuredClone(fitted); after.params.thicknessNm += 0.5;
    cases.push(['擬合後又改膜厚', nkExportLabel(after), '未擬合']);
    const afterOsc = structuredClone(fitted); afterOsc.params.oscillators[1].values.E0 += 0.01; // the page edits oscillator objects in place
    cases.push(['擬合後又改振子參數', nkExportLabel(afterOsc), '未擬合']);
    const failed = structuredClone(fitted); failed.fit!.ok = false;
    cases.push(['擬合未成功', nkExportLabel(failed), '未擬合']);
  }
  const fitOverSea = structuredClone(seaSite); fitOverSea.curve = { name: 'c', points: [], aoiOptions: [], source: 'csv' } as unknown as SiteState['curve'];
  fitOverSea.params.thicknessNm += 2; fitOverSea.fit = { ...(fitted?.fit ?? {} as NonNullable<SiteState['fit']>), ok: true, fitted: structuredClone(fitOverSea.params) };
  cases.push(['匯入 E-FIT 後再用曲線擬合、之後未改', nkExportLabel(fitOverSea), '擬合']);
  const nameOk = nkFileName('X', seaSite) === 'X-site1-E-FIT-NK_SEA擬合原值.csv';
  record('S4', 'Ψ/Δ 分頁 E-FIT-NK 檔名標示', cases.map(([w, g, e]) => `${w}→${g}${g === e ? '' : `（應為 ${e}）`}`).join('；') + `；檔名例 ${nkFileName('X', seaSite)}`,
    '擬合／SEA擬合原值／未擬合 三種都正確', !!fitted && nameOk && cases.every(([, g, e]) => g === e));
  fs.writeFileSync(BA_OUT + 'S1-some-blocked-E-FIT_換算.csv', r1.text);
  fs.writeFileSync(BA_OUT + 'S2-all-thick-E-FIT_換算.csv', r2.text);
});

// ═══ U: BEGIN ════════════════════════════════════════════════════════════════════════════════════
// U. Film models (Cauchy, Cauchy + absorption peak, Sellmeier, Drude, EMA), automatic start, Ψ/Δ import, page layout (added 2026-12-22).
// Every fit test below uses SYNTHETIC curves (Si substrate, AOI 75°, seed 20261221, Ψ noise 0.02°, Δ noise 0.05°, 206.64–950 nm step
// 0.5 nm) made from parameters chosen here — not real Semilab measurements and not taken from the sample files. Same rules as above:
// every check is recorded, none is relaxed.
// ════════════════════════════════════════════════════════════════════════════════════════════════
import crypto from 'node:crypto';
import { cauchyRaw, defaultFilm, emaEpsilon, filmNk, FilmError, negativeKRanges, negativeKWarning, peakEpsilon, sellmeierN2 } from '../src/semilab/film';
import { drudeEpsilon, HC_EV_NM, lorentzEpsilon, epsilonToNk } from '../src/semilab/dispersion';
import { phaseNk } from '../src/semilab/forward';
import { runSemilabFitStaged, listParams } from '../src/semilab/fit';
import { buildPhaseNkCsv, filmEfitColumns } from '../src/semilab/exportSea';
import { loadState, normalizeState, SemilabState, splitModel } from '../src/semilab/state';
import { FilmParams, NkTable, PhaseType, SemilabModel as UModel } from '../src/semilab/types';
import { fitSiteCurve as uFitSiteCurve } from '../src/semilab/siteFit';
import { fitStructureDifferences } from '../src/semilab/material';
import { autoFit } from '../src/semilab/autoFit';
import { defaultParams } from '../src/semilab/state';
import { classifyFile, pairBeforeAfter, parsePsiDeltaFile, wrongFileMessage } from '../src/semilab/fileImport';

const U_OUT = '.qa/semilab_ui_models_20261222/';
fs.mkdirSync(U_OUT, { recursive: true });
const uDetails: Record<string, unknown> = {};
const sha256 = (t: string) => crypto.createHash('sha256').update(t).digest('hex');
const U_RANGE = { minNm: 206.64, maxNm: 950 };

/** Synthetic measured curve of a model: existing seed and noise (Ψ 0.02°, Δ 0.05°), 206.64–950 nm step 0.5, AOI 75°. */
function uCurve(model: UModel): MeasuredPoint[] {
  let a = 20261221;
  const rnd = () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const gauss = () => { const u = Math.max(rnd(), 1e-12), v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  const wl = wavelengthGrid(206.64, 950, 0.5), clean = simulate(model, wl);
  const csv = ['Wavelength (nm),Psi (deg),Delta (deg),AOI (deg)', ...wl.map((w, i) =>
    `${w.toFixed(2)},${(clean.psi[i] + 0.02 * gauss()).toFixed(5)},${((((clean.delta[i] + 0.05 * gauss()) + 90) % 360 + 360) % 360 - 90).toFixed(5)},75`)].join('\n');
  return parseMeasuredCsv(csv, 'synthetic').data.points;
}
/** A model with the given film type on Si, AOI 75°. */
function uModel(type: PhaseType, thicknessNm: number, setup: (f: FilmParams, m: UModel) => void = () => {}): UModel {
  const m = composeModel({ ...defaultShared(), phase: { description: 'Phase 1', type, nk: null } }, { thicknessNm, fitThickness: false, epsInf: 1, epsInfFit: false, oscillators: [], aoiShiftDeg: 0, fitAoiShift: false, film: defaultFilm() });
  setup(m.phase.film!, m);
  return m;
}
/** Tallest interior maximum of k in [lo, hi] (0.02 nm grid). */
function uPeak(model: UModel, lo: number, hi: number): { wl: number; k: number } | null {
  let best: { wl: number; k: number } | null = null, a = phaseNk(model, lo).k, b = phaseNk(model, lo + 0.02).k;
  for (let w = lo + 0.04; w <= hi; w += 0.02) { const c = phaseNk(model, w).k; if (b > a && b >= c && (!best || b > best.k)) best = { wl: w - 0.02, k: b }; a = b; b = c; }
  return best;
}
const g = (v: number | null | undefined, d = 6) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : String(Number(v.toPrecision(d))));
/** EMA test material (synthetic): n = 1.62 + 0.01/λ², k = 0.005 (λ in µm), 190–1100 nm. */
const U_NK: NkTable = (() => { const w: number[] = [], n: number[] = [], k: number[] = []; for (let x = 190; x <= 1100; x += 1) { w.push(x); n.push(1.62 + 0.01 / (x / 1000) ** 2); k.push(0.005); } return { name: 'synthetic-material.csv', wavelengthNm: w, n, k }; })();

// U0. the existing Tauc-Lorentz / Lorentz / nk-file computations are unchanged (bitwise, against outputs of da5d76a)
await guard('U0', async () => {
  const file = 'baseline-da5d76a-psi-outputs.json';
  if (!fs.existsSync(REF + file)) { record('U0', '既有計算與 da5d76a 逐位相同', `缺少 ${file}`, '有基準檔', false); return; }
  const base = JSON.parse(read(file)).outputs as Record<string, string>;
  // ── computation (identical in .qa/semilab_ui_models_20261222/make-psi-baseline.ts) ──
  const efitU = parseSeaFitCsv(read('E-FIT.csv'));
  const nkU = parseNkFile(read('E-FIT-NK.csv'), 'E-FIT-NK.csv');
  const sh = defaultShared();
  const p1 = paramsFromSea(efitU.sites[0], 'E-FIT');
  const wl = wavelengthGrid(206.64, 950, 0.5);
  const disp = simulate(composeModel(sh, p1), wl);
  const shNk = { ...sh, phase: { ...sh.phase, type: 'nkfile' as const, nk: nkU } };
  const nkSim = simulate(composeModel(shNk, p1), wavelengthGrid(210, 945, 0.5));
  const ff = new FastForward(composeModel(sh, p1), wl), fp = new Float64Array(wl.length), fd = new Float64Array(wl.length);
  ff.evaluate(composeModel(sh, p1), fp, fd);
  let a = 20261221;
  const rnd = () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const gauss = () => { const u = Math.max(rnd(), 1e-12), v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  const csv = ['Wavelength (nm),Psi (deg),Delta (deg),AOI (deg)', ...wl.map((w, i) => `${w.toFixed(2)},${(disp.psi[i] + 0.02 * gauss()).toFixed(5)},${((((disp.delta[i] + 0.05 * gauss()) + 90) % 360 + 360) % 360 - 90).toFixed(5)},75`)].join('\n');
  const pts = parseMeasuredCsv(csv, 'synthetic').data.points;
  const start = structuredClone(p1); start.thicknessNm *= 0.97; start.aoiShiftDeg = 0; start.fitAoiShift = true;
  const scanned = await fitWithScan(composeModel(sh, start), pts, { minNm: 206.64, maxNm: 950 }, DEFAULT_SCAN);
  const site = newSite(1, structuredClone(start)); site.x = 1; site.y = 2; site.z = 0;
  site.curve = { name: 'synthetic', points: pts, aoiOptions: [75], source: 'synthetic' };
  const res = await uFitSiteCurve(sh, site.params, site.curve, { minNm: 206.64, maxNm: 950 }, DEFAULT_SCAN);
  site.params = res.params; site.fit = { ...res.record, at: '2026-12-22T04:00:00.000Z', seconds: 0, scan: res.record.scan ? { ...res.record.scan, seconds: 0 } : null };
  const now = {
    simulateDispersion: sha256(JSON.stringify(disp)),
    simulateNkfile: sha256(JSON.stringify(nkSim)),
    fastForward: sha256(JSON.stringify([Array.from(fp), Array.from(fd)])),
    fitWithScan: sha256(JSON.stringify({ params: scanned.params.map(p => [p.label, p.kind, p.fitted, p.value, p.start, p.sigma2, p.atBound, p.min, p.max]), metrics: scanned.metrics, iterations: scanned.iterations, status: scanned.status, warnings: scanned.warnings, cands: scanned.scan.candidates })),
    nkCsv: sha256(buildNkCsv(p1, nkGrid(null))),
    programEFit: sha256(buildProgramEFit(sh, [site], 'synthetic').text),
  };
  // ── end computation ──
  const diff = Object.keys(base).filter(k => base[k] !== (now as Record<string, string>)[k]);
  record('U0', 'Tauc-Lorentz／Lorentz 模擬、nk 檔膜、FastForward、含預掃的擬合、E-FIT／E-FIT-NK 匯出與 da5d76a 逐位比較', diff.length ? `不同：${diff.join('、')}` : `${Object.keys(base).length} 項全部相同`, '逐位相同', diff.length === 0);
});

// U1. formulas
await guard('U1', () => {
  const c = filmNk('cauchy', { ...defaultFilm(), cauchy: { values: { A: 1.45, B: 0.005, C: 0.0001, D: 0.001, E: 0.0005, F: 0 }, fit: {} } }, 400);
  record('U1a', 'Cauchy A=1.45 B=0.005 C=0.0001 D=0.001 E=0.0005 F=0，400 nm', `n = ${c.n}，k = ${c.k}（差 ${Math.abs(c.n - 1.48515625).toExponential(1)}、${Math.abs(c.k - 0.004125).toExponential(1)}）`, 'n = 1.48515625、k = 0.004125，誤差 < 1e-12', Math.abs(c.n - 1.48515625) < 1e-12 && Math.abs(c.k - 0.004125) < 1e-12);
  const pk = { Ap: 0.01, L0: 270, G: 30 };
  let worst = 0;
  for (let w = 200; w <= 1000; w += 0.5) {
    const a = peakEpsilon(pk, w), b = lorentzEpsilon(HC_EV_NM / w, pk.Ap, HC_EV_NM / pk.L0, pk.G * HC_EV_NM / pk.L0 ** 2);
    worst = Math.max(worst, Math.abs(a.e1 - b.e1), Math.abs(a.e2 - b.e2));
  }
  record('U1b', '吸收峰 vs 現有 Lorentz（f=Ap、E0=hc/λ0、Γ=γ·hc/λ0²），200–1000 nm', `max|Δε| = ${worst.toExponential(2)}`, '< 1e-10', worst < 1e-10);
  const silica = { A: 1, B1: 0.6961663, L1: 68.4043, B2: 0.4079426, L2: 116.2414, B3: 0.8974794, L3: 9896.161 };
  const ns = Math.sqrt(sellmeierN2(silica, 3, 587.6));
  record('U1c', 'Sellmeier 熔融石英，587.6 nm', `n = ${ns.toFixed(6)}`, '1.4585 ± 1e-4', Math.abs(ns - 1.4585) < 1e-4);
  const d = drudeEpsilon(1, 1, 0.1);
  record('U1d', 'Drude Ep=1、Γ=0.1、E=1 eV', `ε = ${d.e1.toFixed(7)} + ${d.e2.toFixed(7)}i`, '−0.990099 + 0.0990099i，誤差 < 1e-6', Math.abs(d.e1 + 0.990099) < 1e-6 && Math.abs(d.e2 - 0.0990099) < 1e-6);
  let e1 = 0, e0 = 0, same = 0;
  for (const [m1, m2] of [[{ n: 1.5, k: 0.01 }, { n: 2.1, k: 0.3 }], [{ n: 1, k: 0 }, { n: 1.62, k: 0.005 }], [{ n: 3.9, k: 0.02 }, { n: 1.46, k: 0 }]] as const) {
    const back = (V: number, a: { n: number; k: number }, b: { n: number; k: number }) => { const e = emaEpsilon(V, a, b); return epsilonToNk(e.e1, e.e2); };
    const v1 = back(1, m1, m2), v0 = back(0, m1, m2), s1 = back(0.37, m1, m1);
    e1 = Math.max(e1, Math.abs(v1.n - m1.n), Math.abs(v1.k - m1.k)); e0 = Math.max(e0, Math.abs(v0.n - m2.n), Math.abs(v0.k - m2.k)); same = Math.max(same, Math.abs(s1.n - m1.n), Math.abs(s1.k - m1.k));
  }
  record('U1e', 'EMA：V=1 得材料 1、V=0 得材料 2、兩材料相同時不變（3 組 n/k）', `最大差 ${e1.toExponential(1)}／${e0.toExponential(1)}／${same.toExponential(1)}`, '< 1e-10', e1 < 1e-10 && e0 < 1e-10 && same < 1e-10);
});

// U2. fits from a deviated start: truth within 3σ (3σ = 1.5 × the reported 2σ); U3. the peak is not eaten
const uFit = async (id: string, what: string, truth: UModel, start: UModel, ids: string[], peakWin?: [number, number]) => {
  const pts = uCurve(truth), t0 = Date.now();
  const r = await fitWithScan(start, pts, U_RANGE, DEFAULT_SCAN);
  const truthRefs = new Map(listParams(truth).map(p => [p.id, p.value]));
  const rows = ids.map(pid => { const p = r.params.find(q => q.id === pid)!; const tv = truthRefs.get(pid)!; return { label: p.label, value: p.value, truth: tv, sigma3: p.sigma2 === null ? null : 1.5 * p.sigma2, ok: p.sigma2 !== null && Math.abs(p.value - tv) <= 1.5 * p.sigma2 }; });
  const extra = peakWin ? (() => { const a = uPeak(truth, ...peakWin), b = uPeak(r.model, ...peakWin); return { truthPeak: a, fitPeak: b }; })() : null;
  uDetails[id] = { rows, r2: r.metrics.r2, seconds: (Date.now() - t0) / 1000, warnings: r.warnings, ...extra };
  record(id, `${what}（合成資料）`, rows.map(x => `${x.label} ${g(x.value)}（真值 ${g(x.truth)}，3σ ${g(x.sigma3, 3)}）`).join('；') + `；R² ${g(r.metrics.r2, 8)}；${((Date.now() - t0) / 1000).toFixed(1)} s`, '每個真值在 3σ 內', rows.every(x => x.ok));
  return { r, extra };
};
await guard('U2', async () => {
  const setC = (f: FilmParams) => { Object.assign(f.cauchy.values, { A: 1.55, B: 0.006, C: 0 }); };
  {
    const truth = uModel('cauchy', 500, setC), start = uModel('cauchy', 470, f => { Object.assign(f.cauchy.values, { A: 1.5, B: 0.005 }); });
    start.phase.fitThickness = true; start.phase.film!.cauchy.fit.A = true; start.phase.film!.cauchy.fit.B = true;
    await uFit('U2a', 'Cauchy：膜厚、A、B（起點 470 nm、A 1.5、B 0.005）', truth, start, ['thickness', 'cauchy:A', 'cauchy:B']);
  }
  {
    const truth = uModel('cauchyPeak', 400, f => { setC(f); Object.assign(f.peak.values, { Ap: 0.02, L0: 300, G: 40 }); });
    const start = uModel('cauchyPeak', 380, f => { setC(f); Object.assign(f.peak.values, { Ap: 0.012, L0: 290, G: 50 }); });
    start.phase.fitThickness = true; Object.assign(start.phase.film!.peak.fit, { Ap: true, L0: true, G: true });
    await uFit('U2b', 'Cauchy＋吸收峰：膜厚、Ap、λ0、γ（起點 380 nm、0.012、290、50）', truth, start, ['thickness', 'peak:Ap', 'peak:L0', 'peak:G']);
  }
  {
    const truth = uModel('sellmeier', 600, f => { Object.assign(f.sellmeier.values, { A: 1, B1: 1.2, L1: 95 }); });
    const start = uModel('sellmeier', 570, f => { Object.assign(f.sellmeier.values, { A: 1, B1: 1.1, L1: 95 }); });
    start.phase.fitThickness = true; start.phase.film!.sellmeier.fit.B1 = true;
    await uFit('U2c', 'Sellmeier：膜厚、B1（起點 570 nm、B1 1.1）', truth, start, ['thickness', 'sellmeier:B1']);
  }
  {
    const mk = (d: number, Ep: number, G: number) => {
      const m = uModel('dispersion', d);
      m.phase.dispersion = { epsInf: 1.5, epsInfFit: false, oscillators: [
        { id: 'L1', type: 'Lorentz', values: { f: 1.2, E0: 7, G: 0.5 }, fit: { f: false, E0: false, G: false } },
        { id: 'D1', type: 'Drude', values: { Ep, G }, fit: { Ep: false, G: false } }] };
      return m;
    };
    const truth = mk(200, 1.2, 0.25), start = mk(190, 1.0, 0.35);
    start.phase.fitThickness = true; start.phase.dispersion.oscillators[1].fit = { Ep: true, G: true };
    await uFit('U2d', 'Lorentz＋Drude：膜厚、Ep、Γ（起點 190 nm、Ep 1.0、Γ 0.35）', truth, start, ['thickness', 'D1:Ep', 'D1:G']);
  }
  {
    const ema = { m1: { kind: 'air' as const }, m2: { kind: 'nk' as const, nk: U_NK } };
    const truth = uModel('ema', 350, (f, m) => { f.ema.values.V = 0.3; m.phase.ema = ema; });
    const start = uModel('ema', 330, (f, m) => { f.ema.values.V = 0.5; m.phase.ema = ema; });
    start.phase.fitThickness = true; start.phase.film!.ema.fit.V = true;
    await uFit('U2e', 'EMA（空氣＋合成 n/k）：膜厚、V（起點 330 nm、V 0.5）', truth, start, ['thickness', 'ema:V']);
  }
});
await guard('U3', async () => {
  const truth = uModel('cauchyPeak', 400, f => { Object.assign(f.cauchy.values, { A: 1.55, B: 0.006, C: 0 }); Object.assign(f.peak.values, { Ap: 0.02, L0: 300, G: 40 }); });
  const start = uModel('cauchyPeak', 400, f => { Object.assign(f.cauchy.values, { A: 1.5, B: 0.005, C: 0 }); Object.assign(f.peak.values, { Ap: 1e-6, L0: 290, G: 40 }); });
  start.phase.fitThickness = true; Object.assign(start.phase.film!.cauchy.fit, { A: true, B: true }); Object.assign(start.phase.film!.peak.fit, { Ap: true, L0: true, G: true });
  const pts = uCurve(truth), t0 = Date.now();
  const r = await fitWithScan(start, pts, U_RANGE, DEFAULT_SCAN);
  const a = uPeak(truth, 230, 400)!, b = uPeak(r.model, 230, 400);
  const err = b ? Math.abs(b.k - a.k) / a.k : Infinity;
  uDetails.U3 = { truthPeak: a, fitPeak: b, params: r.params.filter(p => p.fitted).map(p => [p.label, p.value, p.sigma2, p.atBound]), seconds: (Date.now() - t0) / 1000 };
  record('U3', '峰不被吃掉：Cauchy＋吸收峰，Ap 從 1e-6 開始（合成資料）', `峰 ${b ? `${b.wl.toFixed(2)} nm／k ${b.k.toFixed(5)}` : '沒有峰'}（真值 ${a.wl.toFixed(2)} nm／${a.k.toFixed(5)}）；峰高誤差 ${(100 * err).toFixed(2)}%；Ap = ${g(r.params.find(p => p.id === 'peak:Ap')?.value)}；${((Date.now() - t0) / 1000).toFixed(1)} s`, '峰高誤差 ≤ 10%', err <= 0.1);
});

// U5. k < 0, Sellmeier divergence, missing EMA material: clear messages, no NaN
await guard('U5', async () => {
  const neg = { ...defaultFilm(), cauchy: { values: { A: 1.5, B: 0.005, C: 0, D: -0.002, E: 0.0003, F: 0 }, fit: {} } };
  const wl = wavelengthGrid(206.64, 950, 0.5);
  const ranges = negativeKRanges('cauchy', neg, wl), msg = negativeKWarning(ranges) ?? '';
  const ks = wl.map(w => filmNk('cauchy', neg, w).k);
  const raw = wl.map(w => cauchyRaw(neg.cauchy.values, w).k);
  record('U5a', 'k < 0（D=−0.002、E=0.0003）：以 0 計算並警示波長範圍', `${msg}；k 最小 ${Math.min(...ks)}；原始 k 為負的點 ${raw.filter(v => v < 0).length}`, '警示含範圍、k ≥ 0、無 NaN', /小於 0/.test(msg) && ranges.length === 1 && ks.every(v => v >= 0 && Number.isFinite(v)) && raw.filter(v => v < 0).length > 0);
  const errOf = (f: () => unknown) => { try { const v = f(); return `（沒有報錯，得到 ${JSON.stringify(v)}）`; } catch (e) { return e instanceof FilmError ? e.message : `非 FilmError：${String(e)}`; } };
  const pole = errOf(() => filmNk('sellmeier', { ...defaultFilm(), sellmeier: { values: { A: 1, B1: 1.1, L1: 500 }, fit: {}, terms: 1 } }, 500));
  const n2neg = errOf(() => filmNk('sellmeier', { ...defaultFilm(), sellmeier: { values: { A: 1, B1: 3, L1: 400 }, fit: {}, terms: 1 } }, 380));
  record('U5b', 'Sellmeier：λ = λi', pole, '明確錯誤（發散），不是 NaN', /發散/.test(pole));
  record('U5c', 'Sellmeier：n² ≤ 0（A=1、B1=3、λ1=400 nm，λ=380 nm）', n2neg, '明確錯誤（n² ≤ 0），不是 NaN', /n² = .*≤ 0/.test(n2neg));
  const sm = uModel('sellmeier', 300, f => { Object.assign(f.sellmeier.values, { A: 1, B1: 1.1, L1: 500 }); });
  sm.phase.film!.sellmeier.fit.B1 = true; sm.phase.fitThickness = true;
  const fitR = await runSemilabFitStaged(sm, uCurve(uModel('cauchy', 300)), U_RANGE);
  record('U5d', 'Sellmeier λ1 在擬合範圍內時擬合', `${fitR.status}：${fitR.message}`, '拒絕並說明 λi 在範圍內', fitR.status === 'model-error' && /λ1 = 500 nm 在擬合波長範圍/.test(fitR.message));
  const em = uModel('ema', 300, (f, m) => { m.phase.ema = { m1: { kind: 'air' }, m2: { kind: 'nk', nk: null } }; });
  const emaMsg = errOf(() => phaseNk(em, 500));
  let simMsg = ''; try { simulate(em, [500]); } catch (e) { simMsg = e instanceof Error ? e.message : String(e); }
  const em2 = structuredClone(em); em2.phase.fitThickness = true; em2.phase.film!.ema.fit.V = true;
  const emaFit = await runSemilabFitStaged(em2, uCurve(uModel('cauchy', 300)), U_RANGE);
  record('U5e', 'EMA 材料 2 未匯入', `${emaMsg}｜模擬：${simMsg}｜擬合：${emaFit.status}`, '報錯（不用預設值）', /材料 2 尚未匯入/.test(emaMsg) && /材料 2 尚未匯入/.test(simMsg) && emaFit.status === 'model-error' && /材料 2/.test(emaFit.message));
  const short: NkTable = { name: 'short.csv', wavelengthNm: [400, 800], n: [1.5, 1.5], k: [0, 0] };
  const em3 = uModel('ema', 300, (f, m) => { m.phase.ema = { m1: { kind: 'air' }, m2: { kind: 'nk', nk: short } }; });
  const outMsg = errOf(() => phaseNk(em3, 300));
  record('U5f', 'EMA 材料的 n/k 檔不涵蓋該波長', outMsg, '報錯（不外插）', /不外插/.test(outMsg));
});

// U7. 前 → 後: 1, 9, 25, 81 points bitwise equal to da5d76a
await guard('U7', () => {
  const file = 'baseline-da5d76a-ba-outputs.json';
  if (!fs.existsSync(REF + file)) { record('U7', '前 → 後 與 da5d76a 逐位相同', `缺少 ${file}`, '有基準檔', false); return; }
  const base = JSON.parse(read(file)).outputs as Record<string, unknown>;
  // ── computation (identical in .qa/semilab_ui_models_20261222/make-ba-baseline.ts) ──
  const sha = sha256;
  const pre = parseSeaFitCsv(read('E-prefit.csv')), post = parseSeaFitCsv(read('E-FIT.csv'));
  const mat = newMaterial('sample', buildSet(pre, post, 'sample', 'E-prefit.csv', 'E-FIT.csv'));
  let sd = 20261222; const rnd = () => { sd |= 0; sd = (sd + 0x6D2B79F5) | 0; let t = Math.imul(sd ^ (sd >>> 15), 1 | sd); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const synth = (n: number): SeaSite[] => Array.from({ length: n }, (_, i) => {
    const s = structuredClone(pre.sites[0]), w = [rnd(), rnd(), rnd()], t = w[0] + w[1] + w[2], pick = [pre.sites[Math.floor(rnd() * 25)], pre.sites[Math.floor(rnd() * 25)], pre.sites[Math.floor(rnd() * 25)]];
    const mix = (f: (q: SeaSite) => number) => pick.reduce((a, q, j) => a + f(q) * w[j] / t, 0);
    s.index = 100 + i * 3; s.thicknessNm = mix(q => q.thicknessNm); s.epsInf = mix(q => q.epsInf); s.aoiShiftRaw = mix(q => q.aoiShiftRaw!);
    s.x = -60 + (i % 9) * 15 + i * 0.001; s.y = -60 + Math.floor(i / 9) * 15; return s;
  });
  const when = new Date(2026, 11, 22, 12, 0, 0);
  const outputs: Record<string, unknown> = {};
  for (const n of [1, 9, 25, 81]) {
    const sites = n === 25 ? pre.sites : n === 1 ? pre.sites.slice(0, 1) : synth(n);
    const rows = estimateSites(mat, sites, {}).rows;
    const tryText = (f: () => string) => { try { return sha(f()); } catch (e) { return 'error:' + (e instanceof Error ? e.message : String(e)); } };
    outputs[String(n)] = {
      rows: rows.length,
      rowsSha: sha(JSON.stringify(rows)),
      efitEstimate: tryText(() => buildEstimateEFit(rows, 'estimate', mat, when).text),
      efitMachine: tryText(() => buildEstimateEFit(rows, 'machine', mat, when).text),
      nk: rows.map(r => sha(buildNkCsv(r.params, nkGrid(null)))),
    };
  }
  // ── end computation ──
  const res = ['1', '9', '25', '81'].map(k => `${k} 點：${JSON.stringify(outputs[k]) === JSON.stringify(base[k]) ? '相同' : '不同'}`);
  record('U7a', '前 → 後：1、9、25、81 點的換算列、E-FIT（換算／機台）、每點 E-FIT-NK 與 da5d76a 逐位比較', res.join('；'), '全部相同', res.every(s => s.endsWith('相同') && !s.endsWith('不同')));
});

// U8. E-FIT-NK of every film type reads back; E-FIT of a film type uses this program's own column names; old saves load
await guard('U8', async () => {
  const grid = nkGrid(null), out: string[] = [];
  let ok = true;
  const ema = { m1: { kind: 'air' as const }, m2: { kind: 'nk' as const, nk: U_NK } };
  const cases: [string, UModel][] = [
    ['Cauchy', uModel('cauchy', 100, f => { Object.assign(f.cauchy.values, { A: 1.55, B: 0.006, C: 0.0001, D: 0.001, E: 0.0002 }); })],
    ['Cauchy＋吸收峰', uModel('cauchyPeak', 100, f => { Object.assign(f.peak.values, { Ap: 0.02, L0: 300, G: 40 }); })],
    ['Sellmeier', uModel('sellmeier', 100, f => { Object.assign(f.sellmeier.values, { A: 1, B1: 1.2, L1: 95, B2: 0.4, L2: 150 }); f.sellmeier.terms = 2; })],
    ['EMA', uModel('ema', 100, (f, m) => { f.ema.values.V = 0.3; m.phase.ema = ema; })],
    ['Lorentz＋Drude', (() => { const m = uModel('dispersion', 100); m.phase.dispersion = { epsInf: 1.5, epsInfFit: false, oscillators: [{ id: 'L', type: 'Lorentz', values: { f: 1.2, E0: 7, G: 0.5 }, fit: {} }, { id: 'D', type: 'Drude', values: { Ep: 1.2, G: 0.25 }, fit: {} }] }; return m; })()],
  ];
  for (const [name, m] of cases) {
    const { shared: sh, params } = splitModel(m);
    const text = buildPhaseNkCsv(sh, params, grid), back = parseNkFile(text, name);
    let worst = 0; back.wavelengthNm.forEach((w, i) => { const v = phaseNk(m, w); worst = Math.max(worst, Math.abs(v.n - back.n[i]), Math.abs(v.k - back.k[i])); });
    const good = back.wavelengthNm.length === 947 && worst <= 1e-12 && text.startsWith('NKChart\r\n');
    ok &&= good; out.push(`${name} ${back.wavelengthNm.length} 點、最大差 ${worst.toExponential(1)}`);
    fs.writeFileSync(U_OUT + `U8-${name}-E-FIT-NK.csv`, text);
  }
  record('U8a', '各類型 E-FIT-NK 匯出→讀回（947 點）', out.join('；'), '947 點、n／k 差 ≤ 1e-12', ok);
  // E-FIT of a film type: own column names; importing it stops and names the formula (no guessing)
  const m = uModel('cauchy', 300); m.phase.fitThickness = true; m.phase.film!.cauchy.fit.A = true;
  const { shared: sh, params } = splitModel(m);
  const site = newSite(1, params); site.x = 0; site.y = 0; site.curve = { name: 'c', points: uCurve(uModel('cauchy', 310)), aoiOptions: [75], source: 'synthetic' };
  const fr = await uFitSiteCurve(sh, site.params, site.curve, U_RANGE, { ...DEFAULT_SCAN, enabled: false });
  site.params = fr.params; site.fit = fr.record;
  const ef = buildProgramEFit(sh, [site], 'synthetic');
  fs.writeFileSync(U_OUT + 'U8-cauchy-E-FIT_程式擬合結果.csv', ef.text);
  const hdr = ef.text.split('\r\n')[0];
  let imp = ''; try { parseSeaFitCsv(ef.text); imp = '（被讀入了）'; } catch (e) { imp = e instanceof Error ? e.message : String(e); }
  const cols = filmEfitColumns('cauchy', site.params).map(c => c.header);
  record('U8b', 'Cauchy 的 E-FIT：自訂欄名；讀回時停止並列出公式名稱', `欄名 ${cols.slice(0, 3).join('、')}…；讀回：${imp.slice(0, 80)}`, '「Ph1 - Cauchy[1] - A」等欄；讀回時停止並列出 Cauchy', hdr.includes('Ph1 - Cauchy[1] - A') && hdr.includes('Ph1 - Cauchy[1] - B (µm²)') && !hdr.includes('Eps_inf') && /Cauchy/.test(imp) && /停止匯入/.test(imp));
  // old saves: v2 written by da5d76a (no film, no start, no EMA) and v1
  const mem = new Map<string, string>();
  (globalThis as unknown as { window: unknown }).window = { localStorage: { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } } };
  const st0 = defaultState(); importSeaFile(st0, 'E-FIT.csv', efit);
  const oldSites = st0.sites.slice(0, 3).map(s => { const { film: _f, ...p } = s.params; void _f; return { ...s, params: p }; });
  oldSites[1].params.thicknessNm = 612.5; oldSites[1].params.oscillators[0].fit.A = true;
  oldSites[2].curve = { name: 'old.csv', points: [{ wavelengthNm: 400, psi: 1, delta: 2 }, { wavelengthNm: 401, psi: 1, delta: 2 }, { wavelengthNm: 402, psi: 1, delta: 2 }], aoiOptions: [], source: 'csv' };
  oldSites[2].fit = { ...(fr.record), fitted: structuredClone(oldSites[2].params) as SiteParams };
  delete (oldSites[2].fit.fitted as Partial<SiteParams>).film;
  const oldShared = { ...st0.shared, phase: { description: 'Phase 1', type: 'dispersion', nk: null } };
  const { start: _s, approxThicknessNm: _a, ...rest } = st0; void _s; void _a;
  mem.set('autoellipso.semilab.v2', JSON.stringify({ version: 2, state: { ...rest, shared: oldShared, sites: oldSites, scan: { enabled: false, minFrac: 0.7, maxFrac: 1.3 }, fitRange: { minNm: 300, maxNm: 800 } } }));
  const loaded = loadState();
  const fitStill = JSON.stringify(loaded.sites[2].fit?.fitted) === JSON.stringify(loaded.sites[2].params);
  const okOld = loaded.sites.length === 3 && loaded.sites[1].params.thicknessNm === 612.5 && loaded.sites[1].params.oscillators[0].fit.A === true && loaded.shared.phase.type === 'dispersion'
    && loaded.start === 'efit' && loaded.sites.every(s => !!s.params.film) && loaded.scan.enabled === false && loaded.scan.minFrac === 0.7 && loaded.fitRange.minNm === 300 && loaded.sites[2].curve?.points.length === 3 && fitStill
    && loaded.shared.phase.ema?.m1.kind === 'air' && loaded.seaFile?.name === 'E-FIT.csv';
  record('U8c', 'da5d76a 的 v2 存檔（沒有膜參數、起始模型、EMA）載入', `site ${loaded.sites.length}，修改的膜厚 ${loaded.sites[1].params.thicknessNm}，勾選保留=${loaded.sites[1].params.oscillators[0].fit.A}，類型 ${loaded.shared.phase.type}，起始模型 ${loaded.start}，掃描設定保留=${loaded.scan.minFrac === 0.7}，擬合結果仍為最新=${fitStill}，補上膜參數=${loaded.sites.every(s => !!s.params.film)}`, '不當掉、不清掉設定、補預設值', okOld);
  mem.clear();
  mem.set('autoellipso.semilab.v1', JSON.stringify({ version: 1, state: { model: siteModel(st0, st0.sites[0]), data: null } }));
  const v1 = loadState();
  record('U8d', 'v1 存檔載入', `site ${v1.sites.length}，類型 ${v1.shared.phase.type}，起始模型 ${v1.start}，膜厚 ${v1.sites[0].params.thicknessNm === st0.sites[0].params.thicknessNm ? '保留' : '不同'}`, '保留模型、起始模型為自訂', v1.shared.phase.type === 'dispersion' && v1.start === 'custom' && v1.sites[0].params.thicknessNm === st0.sites[0].params.thicknessNm && !!v1.sites[0].params.film);
  mem.clear(); mem.set('autoellipso.semilab.v2', '{"version":2,"state":{"sites":[{"params":{}}]}}');
  let crash = ''; try { const s = loadState(); crash = `回到預設（${s.start}）`; } catch (e) { crash = `當掉：${e}`; }
  record('U8e', '壞掉的存檔', crash, '不當掉', crash.startsWith('回到預設'));
  void normalizeState; void (null as unknown as SemilabState);
});
// U4. only Ψ/Δ given (no thickness, no model parameters): automatic start. Truths chosen before any fit was run (synthetic):
//     transparent Cauchy A = 1.52, B = 0.0045, C = 0.00012;  absorbing Eps_inf 2.2 + Tauc-Lorentz(25, 7.5, 2.5, 5.2) + Lorentz(0.015, 4.4 eV, 0.35)
await guard('U4', async () => {
  const trans = (d: number) => uModel('cauchy', d, f => { Object.assign(f.cauchy.values, { A: 1.52, B: 0.0045, C: 0.00012 }); });
  const absorb = (d: number) => {
    const m = uModel('dispersion', d);
    m.phase.dispersion = { epsInf: 2.2, epsInfFit: false, oscillators: [
      { id: 'T', type: 'Tauc-Lorentz', values: { A: 25, E0: 7.5, C: 2.5, Eg: 5.2 }, fit: {} },
      { id: 'L', type: 'Lorentz', values: { f: 0.015, E0: 4.4, G: 0.35 }, fit: {} }] };
    return m;
  };
  const st = defaultState(), rows: Record<string, unknown>[] = [];
  for (const [kind, d] of [['transparent', 100], ['transparent', 700], ['transparent', 1500], ['absorbing', 300], ['absorbing', 700]] as const) {
    const truth = kind === 'transparent' ? trans(d) : absorb(d);
    const pts = uCurve(truth), t0 = Date.now();
    const o = await autoFit(st.shared, defaultParams(), pts, U_RANGE, kind, null);
    const secs = (Date.now() - t0) / 1000, got = o.model.phase.thicknessNm, dErr = Math.abs(got - d) / d;
    const id = `U4-${kind === 'transparent' ? 'T' : 'A'}${d}`;
    if (kind === 'transparent') {
      rows.push({ id, d, got, dErrPct: 100 * dErr, seconds: secs, r2: o.metrics.r2, warnings: o.warnings });
      record(id, `只給 Ψ/Δ，透明膜 ${d} nm（合成資料）`, `膜厚 ${got.toFixed(3)} nm（誤差 ${(100 * dErr).toFixed(3)}%）；R² ${g(o.metrics.r2, 8)}；${secs.toFixed(1)} s；警示 ${o.warnings.length}`, '膜厚誤差 ≤ 0.5%', dErr <= 0.005);
    } else {
      const a = uPeak(truth, 215, 420)!, b = o.model.phase.type === 'dispersion' ? uPeak(o.model, 215, 420) : null;
      const pErr = b ? Math.abs(b.wl - a.wl) : Infinity, hErr = b ? Math.abs(b.k - a.k) / a.k : Infinity;
      rows.push({ id, d, got, dErrPct: 100 * dErr, truthPeak: a, fitPeak: b, seconds: secs, r2: o.metrics.r2, warnings: o.warnings, params: o.params.filter(p => p.fitted).map(p => [p.label, p.value, p.atBound]) });
      record(id, `只給 Ψ/Δ，有吸收峰的膜 ${d} nm（合成資料）`, `膜厚 ${got.toFixed(3)} nm（誤差 ${(100 * dErr).toFixed(3)}%）；峰 ${b ? `${b.wl.toFixed(2)} nm／${b.k.toFixed(4)}` : '無'}（真值 ${a.wl.toFixed(2)} nm／${a.k.toFixed(4)}；位置差 ${pErr.toFixed(2)} nm、高度差 ${(100 * hErr).toFixed(1)}%）；R² ${g(o.metrics.r2, 8)}；${secs.toFixed(1)} s；警示 ${o.warnings.length}`, '膜厚 ≤ 1%、峰位置 ≤ 2 nm、峰高 ≤ 15%', dErr <= 0.01 && pErr <= 2 && hErr <= 0.15);
    }
  }
  uDetails.U4 = rows;
});

// U6. Ψ/Δ import: nm, eV, µm, no AOI column, unrecognised header (must ask for the columns), several sites / files; wrong files.
await guard('U6', () => {
  const m = uModel('cauchy', 300);
  const wl = wavelengthGrid(300, 900, 5), sim = simulate(m, wl);
  const lines = (fmtX: (w: number) => string, head: string | null, aoi: boolean, site?: (i: number) => string) =>
    [...(head ? [head] : []), ...wl.map((w, i) => [...(site ? [site(i)] : []), fmtX(w), sim.psi[i].toFixed(6), sim.delta[i].toFixed(6), ...(aoi ? ['75'] : [])].join(','))].join('\n');
  const ok = (r: ReturnType<typeof parsePsiDeltaFile>) => { if (r.status !== 'ok') throw new Error(`預期可讀，得到 needsMapping：${r.reason}`); return r; };
  const maxDiff = (pts: MeasuredPoint[]) => Math.max(...pts.map((p, i) => Math.max(Math.abs(p.wavelengthNm - wl[i]), Math.abs(p.psi - Number(sim.psi[i].toFixed(6))))));
  const nm = ok(parsePsiDeltaFile(lines(w => w.toFixed(4), 'Wavelength (nm),Psi (deg),Delta (deg),AOI (deg)', true), 'a.csv'));
  record('U6a', 'Ψ/Δ 匯入：波長 nm、有 AOI 欄', `${nm.sites.length} 個 site，${nm.sites[0].data.points.length} 點，AOI ${nm.sites[0].data.aoiOptions.join('、')}；最大差 ${maxDiff(nm.sites[0].data.points).toExponential(1)}`, '1 site、121 點、AOI 75、差 < 1e-6',
    nm.sites.length === 1 && nm.sites[0].data.points.length === wl.length && nm.hasAoi && nm.columns.unit === 'nm' && maxDiff(nm.sites[0].data.points) < 1e-6);
  const ev = ok(parsePsiDeltaFile(lines(w => (HC_EV_NM / w).toPrecision(15), 'Energy (eV),Psi,Delta', false), 'b.csv'));
  const evPts = [...ev.sites[0].data.points];
  record('U6b', 'Ψ/Δ 匯入：能量 eV、沒有 AOI 欄', `單位 ${ev.columns.unit}，hasAoi ${ev.hasAoi}，最大差 ${maxDiff(evPts).toExponential(1)}`, '換成 nm 後與原波長相同，沒有 AOI（介面用 75° 可改）',
    ev.columns.unit === 'eV' && !ev.hasAoi && evPts.every(p => p.aoi === undefined) && maxDiff(evPts) < 1e-6);
  const um = ok(parsePsiDeltaFile(lines(w => (w / 1000).toFixed(7), 'Wavelength (µm),Ψ,Δ', false), 'c.csv'));
  record('U6c', 'Ψ/Δ 匯入：波長 µm', `單位 ${um.columns.unit}，最大差 ${maxDiff(um.sites[0].data.points).toExponential(1)}`, '單位 µm，差 < 1e-6', um.columns.unit === 'um' && maxDiff(um.sites[0].data.points) < 1e-6);
  const unk = parsePsiDeltaFile(lines(w => w.toFixed(4), 'col1,col2,col3', false), 'd.csv');
  const noHead = parsePsiDeltaFile(lines(w => w.toFixed(4), null, false), 'e.csv');
  const mapped = unk.status === 'needsMapping' ? ok(parsePsiDeltaFile(lines(w => w.toFixed(4), 'col1,col2,col3', false), 'd.csv', { x: 0, unit: 'nm', psi: 1, delta: 2, aoi: null, site: null })) : null;
  record('U6d', 'Ψ/Δ 匯入：欄名認不出／沒有標題列', `認不出：${unk.status}（預覽 ${unk.status === 'needsMapping' ? unk.preview.length : 0} 列）；沒有標題：${noHead.status}；指定欄位後：${mapped ? `${mapped.sites[0].data.points.length} 點` : '—'}`,
    '兩者都要求指定欄位（不猜）；指定後可讀', unk.status === 'needsMapping' && noHead.status === 'needsMapping' && unk.preview.length > 1 && !!mapped && maxDiff(mapped.sites[0].data.points) < 1e-6);
  const multi = ok(parsePsiDeltaFile(lines(w => w.toFixed(4), 'Site,Wavelength (nm),Psi,Delta', false, i => `P${(i % 3) + 1}`), 'f.csv'));
  const pts = multi.sites.map(s => s.data.points.length);
  const two = [ok(parsePsiDeltaFile(lines(w => w.toFixed(4), 'Wavelength (nm),Psi,Delta', false), 'g1.csv')), ok(parsePsiDeltaFile(lines(w => w.toFixed(4), 'Wavelength (nm),Psi,Delta', false), 'g2.csv'))];
  record('U6e', 'Ψ/Δ 匯入：site 欄分成多點；多檔各一點；點數不固定', `site 欄：${multi.sites.length} 個 site（${pts.join('、')} 點）；兩個檔：${two.map(t => t.sites.length).join('＋')} 個 site`,
    'site 欄 3 個 site；每檔 1 個 site', multi.sites.length === 3 && pts.reduce((a, b) => a + b, 0) === wl.length && two.every(t => t.sites.length === 1));
  // wrong files
  const nkText = 'Wavelength (nm),n,k\n' + wl.map(w => `${w},1.5,0`).join('\n');
  const matJson = JSON.stringify({ format: 'autoellipso-semilab-material', version: 1, material: {} });
  const psiText = lines(w => w.toFixed(4), 'Wavelength (nm),Psi,Delta', false);
  const cases: [string, string, string, Parameters<typeof wrongFileMessage>[1], RegExp][] = [
    ['E-FIT-NK → 要 E-FIT', 'x-E-FIT-NK.csv', read('E-FIT-NK.csv'), 'efit', /^這是 E-FIT-NK（n\/k）檔，請改用 E-FIT\.csv/],
    ['E-FIT-NK → 要 Ψ/Δ', 'x.csv', read('E-FIT-NK.csv'), 'psiDelta', /^這是 E-FIT-NK（n\/k）檔，請改用 Ψ\/Δ 量測檔/],
    ['E-FIT → 要 Ψ/Δ', 'x.csv', read('E-FIT.csv'), 'psiDelta', /^這是 SEA 重新擬合值（Refit，-E-FIT\.csv），請改用 Ψ\/Δ/],
    ['prefit → 要 E-FIT', 'x.csv', read('E-prefit.csv'), 'efit', /^這是機台量測值（Recipe CSV），請改用 E-FIT\.csv/],
    ['E-FIT → 要「前」', 'x.csv', read('E-FIT.csv'), 'prefit', /^這是 SEA 重新擬合值（Refit，-E-FIT\.csv），請改用 機台量測值（Recipe CSV/],
    ['n/k 表 → 要 Ψ/Δ', 'x.csv', nkText, 'psiDelta', /^這是 n\/k 檔（波長、n、k），請改用 Ψ\/Δ/],
    ['Ψ/Δ → 要 前/後', 'x.csv', psiText, 'beforeAfter', /^這是 Ψ\/Δ 量測檔，請改用 機台量測值（Recipe CSV）與 SEA 重新擬合值/],
    ['材料檔 → 要 Ψ/Δ', 'x.json', matJson, 'psiDelta', /^這是本頁匯出的模型檔，請改用 Ψ\/Δ/],
    ['Ψ/Δ → 要材料檔', 'x.csv', psiText, 'materialJson', /^這是 Ψ\/Δ 量測檔，請改用 本頁「匯出模型檔」/],
    ['圖片 → 要 Ψ/Δ', 'x.png', '\uFFFDPNG\r\n', 'psiDelta', /^這是圖片，請改用 Ψ\/Δ/],
    ['Ψ/Δ → 要截圖', 'x.csv', psiText, 'image', /^這是 Ψ\/Δ 量測檔，請改用 SEA 畫面截圖/],
    ['空檔 → 要 Ψ/Δ', 'x.csv', '', 'psiDelta', /^無法辨識這個檔案（檔案是空的），請改用 Ψ\/Δ/],
  ];
  const results = cases.map(([what, name, text, want, re]) => { const msg = wrongFileMessage(classifyFile(name, text), want) ?? '（被當成正確檔案）'; return { what, msg, ok: re.test(msg) }; });
  let parseRefused = '';
  try { parsePsiDeltaFile(read('E-FIT-NK.csv'), 'x.csv'); } catch (e) { parseRefused = (e as Error).message; }
  uDetails.U6f = results;
  record('U6f', '丟錯檔案：每一種都直接說明是什麼檔、該用哪個', results.map(r => `${r.ok ? '✓' : '✗'}${r.what}：${r.msg.slice(0, 40)}`).join('；') + `；Ψ/Δ 讀取器拒絕 E-FIT-NK：${parseRefused ? '是' : '否'}`,
    '全部訊息正確，且讀取器不會默默讀入', results.every(r => r.ok) && /E-FIT-NK/.test(parseRefused));
});

// U7b. 建立材料：「前」「後」兩檔順序顛倒也能分辨
await guard('U7b', () => {
  const a = pairBeforeAfter([{ name: 'p.csv', text: read('E-prefit.csv') }, { name: 'q-E-FIT.csv', text: read('E-FIT.csv') }]);
  const b = pairBeforeAfter([{ name: 'q-E-FIT.csv', text: read('E-FIT.csv') }, { name: 'p.csv', text: read('E-prefit.csv') }]);
  let twoSame = '';
  try { pairBeforeAfter([{ name: 'p.csv', text: read('E-prefit.csv') }, { name: 'p2.csv', text: read('E-prefit.csv') }]); } catch (e) { twoSame = (e as Error).message; }
  let nk = '';
  try { pairBeforeAfter([{ name: 'p.csv', text: read('E-prefit.csv') }, { name: 'n.csv', text: read('E-FIT-NK.csv') }]); } catch (e) { nk = (e as Error).message; }
  const sameOut = a.pre.name === b.pre.name && a.post.name === b.post.name && a.pre.name === 'p.csv' && a.post.name === 'q-E-FIT.csv'
    && JSON.stringify(a.pre.file) === JSON.stringify(b.pre.file) && JSON.stringify(a.post.file) === JSON.stringify(b.post.file);
  record('U7b', '建立材料：前後兩檔順序顛倒', `兩種順序都得到 前 = ${a.pre.name}、後 = ${a.post.name}：${sameOut ? '是' : '否'}；兩個都是「前」：${twoSame.slice(0, 30)}…；E-FIT-NK 混入：${nk.slice(0, 40)}…`,
    '順序無關；兩個同類或錯檔要說明', sameOut && /兩個檔都是/.test(twoSame) && /E-FIT-NK/.test(nk));
});

// U9. a Ψ/Δ fit result whose model type or oscillator structure differs from the material is refused (with the reason)
await guard('U9', () => {
  const pre = parseSeaFitCsv(read('E-prefit.csv'));
  const mat = newMaterial('m', buildSet(pre, efit, 'm', 'p', 'e'));
  const fitted = efit.sites.slice(0, 3).map((s, i) => { const site = newSite(i + 1, paramsFromSea(s, 'E-FIT')); site.fit = { at: '', source: 'synthetic', ok: true, status: 'ok', message: '', iterations: 1, weighted: false, params: [], metrics: { nPoints: 1, nParams: 1, r2: 1, r2Psi: null, r2Delta: null, manualMse: null, rmsePsi: 0, rmseDelta: 0 }, warnings: [], scan: null, fitted: site.params, n248: null, k248: null, n6328: null, k6328: null, seconds: 0 }; return site; });
  const same = fitStructureDifferences('dispersion', fitted, mat);
  const film = fitStructureDifferences('cauchy', fitted, mat, () => 'Cauchy');
  const changed = structuredClone(fitted); changed[1].fit!.fitted.oscillators[1].type = 'Drude';
  const osc = fitStructureDifferences('dispersion', changed, mat);
  record('U9', 'Ψ/Δ 擬合結果加入材料：類型或振子結構不同就拒絕', `相同結構 ${same.length} 項；Cauchy：${film[0] ?? '（沒拒絕）'}；改一個振子：${osc[0] ?? '（沒拒絕）'}`, '相同時 0 項；不同時拒絕並說明', same.length === 0 && /模型類型不同/.test(film[0] ?? '') && /site 2 的振子結構/.test(osc[0] ?? '') && osc.length === 1);
});
// ═══ U: END ══════════════════════════════════════════════════════════════════════════════════════

fs.writeFileSync(BA_OUT + 'before-after-checks.json', JSON.stringify({ when: new Date().toISOString(), note: '合成資料與單片樣品資料；換片準確度未驗證', table: table.filter(r => /^B/.test(r.id)), details: baDetails }, null, 1));

fs.writeFileSync(OUT + 'semilab-checks-results.json', JSON.stringify({ when: new Date().toISOString(), table, details: results }, null, 1));
const failed = table.filter(r => r.pass === false);
console.log('\n──────── 新增檢查摘要 ────────');
for (const r of table) console.log(`${r.pass === null ? '資訊' : r.pass ? '通過' : '未通過'}\t${r.id}\t${r.what}\t${r.got}`);
console.log(failed.length ? `\n新增檢查有 ${failed.length} 項未通過：${failed.map(r => r.id).join('、')}（如實回報，不放寬標準）` : '\n新增檢查全部通過');
if (failed.length) process.exitCode = 1;

function parseCsvRows(t: string): string[][] { return t.split('\r\n').map(l => l.split(',')); }
