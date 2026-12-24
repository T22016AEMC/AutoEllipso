/**
 * Checks of the unified auto-fit engine (src/autofit).
 *
 * All reference data, case lists and expected values are read from a local, git-ignored file
 * (.qa/unified_autofit_20261222/autofit-cases.json and the files it names); nothing sample-specific is in this script.
 * Without that file the script exits with code 2.
 *
 *   npx tsx scripts/autofit-checks.ts            all checks (A, B, C, kernel)
 *   npx tsx scripts/autofit-checks.ts --only A   only the measured-data cases (used for check E)
 *   npx tsx scripts/autofit-checks.ts --only FG  only the .SE reader and the .SE auto-fit
 *
 * A  measured data vs the reference B-spline n/k: thickness ≤ 1 %, peak ≤ 2 nm / ≤ 5 %, max |Δn|,|Δk| ≤ 0.02, MSE ≤ 5, no warning
 * B  synthetic data (shared TMM solver, Ψ/Δ noise): thickness ≤ 1 %, peak ≤ 2 nm / ≤ 5 %, |Δn|,|Δk| ≤ 0.03 above 215 nm,
 *    transparent film max k ≤ 0.005. A case that misses may pass only if the engine warned.
 * C  AOI offset with AOI shift enabled: thickness ≤ 0.5 %, peak height ≤ 5 %.
 * F  binary .SE reader: counts and values vs the expected CSV (≤ 1e-4); truncated, renamed-text and tampered files rejected.
 * G  auto-fit of the .SE data: the no-transparent-region warning must appear and the thickness must be flagged undetermined.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { autofit } from '../src/autofit/engine';
import { ncsFromPsiDelta, ncsPoint } from '../src/autofit/kernel';
import { Problem } from '../src/autofit/problem';
import { looksLikeSe, readSeFile, SE_UNSUPPORTED } from '../src/autofit/seFile';
import { NO_TRANSPARENT_MESSAGE } from '../src/autofit/engine';
import { kkDeviation } from '../src/autofit/reliability';
import { nkCsv, peaksByHeight, psiDeltaCsv, summaryText, UNDETERMINED_CSV_NOTE } from '../src/autofit/exports';
import type { AutofitResult, PsiDeltaPoint } from '../src/autofit/types';
import { getSiliconOpticalConstants } from '../src/optics/materials';
import { Complex } from '../src/optics/complex';
import { solveEllipsometryTMM } from '../src/solver/transferMatrix';

const CONFIG = '.qa/unified_autofit_20261222/autofit-cases.json';
if (!existsSync(CONFIG)) { console.error(`缺少 ${CONFIG}（本機參考資料），無法執行。`); process.exit(2); }
const cfg = JSON.parse(readFileSync(CONFIG, 'utf8'));
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
const outDir: string = cfg.outDir;
mkdirSync(`${outDir}/cases`, { recursive: true });

interface NkTab { w: number[]; n: number[]; k: number[] }
const csvRows = (file: string, skip: number) => readFileSync(file, 'utf8').trim().split(/\r?\n/).slice(skip).map(l => l.split(',').map(Number));
function lin(x: number, xs: number[], ys: number[]): number {
  if (x <= xs[0]) return ys[0]; if (x >= xs[xs.length - 1]) return ys[ys.length - 1];
  let lo = 0, hi = xs.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (xs[m] <= x) lo = m; else hi = m; }
  const t = (x - xs[lo]) / (xs[hi] - xs[lo]); return ys[lo] + t * (ys[hi] - ys[lo]);
}
const measured: PsiDeltaPoint[] = csvRows(cfg.measured, 1).map(r => ({ wavelengthNm: r[0], aoiDeg: r[1], psiDeg: r[2], deltaDeg: r[3] }));
const refNk: NkTab | null = existsSync(cfg.referenceNk) ? (() => { const r = csvRows(cfg.referenceNk, 1).sort((a, b) => a[0] - b[0]); return { w: r.map(x => x[0]), n: r.map(x => x[1]), k: r.map(x => x[2]) }; })() : null;
const weakNk: NkTab = (() => { const r = csvRows(cfg.weakNk, 2).filter(x => x.slice(0, 4).every(Number.isFinite)).sort((a, b) => a[0] - b[0]); return { w: r.map(x => x[0]), n: r.map(x => x[1]), k: r.map(x => x[3]) }; })();

/** A transparent film: Cauchy (3 terms) fitted to the weak film's n at λ ≥ 430 nm, k = 0, over the whole range. */
function transparentFrom(t: NkTab): NkTab {
  const sel = t.w.map((_, i) => i).filter(i => t.w[i] >= 430);
  const X = sel.map(i => [1, (1000 / t.w[i]) ** 2, (1000 / t.w[i]) ** 4]), y = sel.map(i => t.n[i]);
  const M = [0, 1, 2].map(a => [0, 1, 2].map(b => X.reduce((s, r) => s + r[a] * r[b], 0))), v = [0, 1, 2].map(a => X.reduce((s, r, j) => s + r[a] * y[j], 0));
  for (let c = 0; c < 3; c++) for (let r = c + 1; r < 3; r++) { const f = M[r][c] / M[c][c]; for (let j = c; j < 3; j++) M[r][j] -= f * M[c][j]; v[r] -= f * v[c]; }
  const p = [0, 0, 0]; for (let r = 2; r >= 0; r--) { let s = v[r]; for (let j = r + 1; j < 3; j++) s -= M[r][j] * p[j]; p[r] = s / M[r][r]; }
  return { w: t.w, n: t.w.map(w => p[0] + p[1] * (1000 / w) ** 2 + p[2] * (1000 / w) ** 4), k: t.w.map(() => 0) };
}
function rng(seed: number) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function gauss(r: () => number): number { const u = Math.max(1e-12, r()), v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
/** Ψ/Δ of air / film / Si with the shared transfer-matrix solver, plus Gaussian noise. */
function synth(t: NkTab, d: number, grid: { w: number; aoi: number }[], seed: number, aoiOffset = 0): PsiDeltaPoint[] {
  const r = rng(seed);
  return grid.map(g => {
    const si = getSiliconOpticalConstants(g.w);
    const res = solveEllipsometryTMM(new Complex(1, 0), [{ thicknessNm: d, N: new Complex(lin(g.w, t.w, t.n), lin(g.w, t.w, t.k)), name: 'film' }], new Complex(si.n, si.k), g.w, g.aoi + aoiOffset);
    const delta = ((res.deltaDeg % 360) + 360) % 360;
    return { wavelengthNm: g.w, aoiDeg: g.aoi, psiDeg: res.psiDeg + cfg.noise.psiDeg * gauss(r), deltaDeg: delta + cfg.noise.deltaDeg * gauss(r) };
  });
}
/** Local maxima of a tabulated k (parabolic vertex), largest first. */
function tablePeaks(t: NkTab, lo: number, hi: number): { w: number; k: number }[] {
  const out: { w: number; k: number }[] = [];
  for (let i = 1; i < t.w.length - 1; i++) {
    if (t.w[i] < lo || t.w[i] > hi || !(t.k[i] > t.k[i - 1] && t.k[i] >= t.k[i + 1])) continue;
    const [x0, x1, x2] = [t.w[i - 1], t.w[i], t.w[i + 1]], [y0, y1, y2] = [t.k[i - 1], t.k[i], t.k[i + 1]];
    const den = (x0 - x1) * (x0 - x2) * (x1 - x2);
    const A = (x2 * (y1 - y0) + x1 * (y0 - y2) + x0 * (y2 - y1)) / den, B = (x2 * x2 * (y0 - y1) + x1 * x1 * (y2 - y0) + x0 * x0 * (y1 - y2)) / den, C = (x1 * x2 * (x1 - x2) * y0 + x2 * x0 * (x2 - x0) * y1 + x0 * x1 * (x0 - x1) * y2) / den;
    const xv = -B / (2 * A); out.push({ w: xv, k: A * xv * xv + B * xv + C });
  }
  return out.sort((a, b) => b.k - a.k);
}

interface Row {
  id: string; group: string; trueD: number; d: number; dErrPct: number; mse: number;
  peakTrue: string; peakFit: string; dPeakNm: number | null; dHeightPct: number | null;
  maxDn: number; maxDk: number; kMax: number; seconds: number; warnings: string[]; notes: string[];
  criteria: Record<string, boolean>; verdict: 'pass' | 'warned' | 'FAIL';
}
const rows: Row[] = [];
function evaluate(id: string, group: string, pts: PsiDeltaPoint[], truth: NkTab | null, trueD: number, opts: {
  dTolPct: number; nkTol: number; nkFrom: number; transparent?: boolean; maxMse?: number; noWarning?: boolean; aoiShift?: boolean; heightOnly?: boolean;
}): AutofitResult {
  writeFileSync(`${outDir}/cases/${id}.json`, JSON.stringify({ id, points: pts, options: { fitAoiShift: !!opts.aoiShift } }));
  const r = autofit(pts, { fitAoiShift: !!opts.aoiShift });
  const crit: Record<string, boolean> = {};
  const dErrPct = (r.thicknessNm / trueD - 1) * 100;
  crit.thickness = Math.abs(dErrPct) <= opts.dTolPct;
  let maxDn = 0, maxDk = 0, kMax = 0;
  r.wavelengthNm.forEach((w, i) => {
    if (w < opts.nkFrom) return;
    kMax = Math.max(kMax, r.k[i]);
    if (truth) { maxDn = Math.max(maxDn, Math.abs(r.n[i] - lin(w, truth.w, truth.n))); maxDk = Math.max(maxDk, Math.abs(r.k[i] - lin(w, truth.w, truth.k))); }
  });
  let peakTrue = '—', peakFit = r.peaks.map(p => `${p.wavelengthNm.toFixed(1)}/${p.k.toFixed(4)}`).join(' ') || '—', dPeakNm: number | null = null, dHeightPct: number | null = null;
  if (opts.transparent) crit.kMax = kMax <= 0.005;
  else if (truth) {
    const lo = Math.max(opts.nkFrom, r.wavelengthNm[0]), hi = r.wavelengthNm[r.wavelengthNm.length - 1];
    const tp = tablePeaks(truth, lo, hi)[0];
    if (tp) {
      peakTrue = `${tp.w.toFixed(1)}/${tp.k.toFixed(4)}`;
      const near = r.peaks.filter(p => Math.abs(p.wavelengthNm - tp.w) <= 20).sort((a, b) => b.k - a.k)[0];
      if (near) { dPeakNm = near.wavelengthNm - tp.w; dHeightPct = (near.k / tp.k - 1) * 100; }
      if (!opts.heightOnly) crit.peakPos = dPeakNm !== null && Math.abs(dPeakNm) <= 2;
      crit.peakHeight = dHeightPct !== null && Math.abs(dHeightPct) <= 5;
    }
  }
  if (truth && opts.nkTol > 0) crit.nk = maxDn <= opts.nkTol && maxDk <= opts.nkTol;
  if (opts.maxMse !== undefined) crit.mse = r.mse <= opts.maxMse;
  if (opts.noWarning) crit.noWarning = r.warnings.length === 0;
  const allOk = Object.values(crit).every(Boolean);
  const verdict = allOk ? 'pass' : (!opts.noWarning && r.warnings.length ? 'warned' : 'FAIL');
  rows.push({ id, group, trueD, d: r.thicknessNm, dErrPct, mse: r.mse, peakTrue, peakFit, dPeakNm, dHeightPct, maxDn, maxDk, kMax, seconds: r.seconds,
    warnings: r.warnings.map(w => w.message), notes: r.notes, criteria: crit, verdict });
  const f = (x: number | null, p = 2) => (x === null ? '—' : x.toFixed(p));
  console.log(`${verdict.padEnd(6)} ${id.padEnd(22)} d ${r.thicknessNm.toFixed(3)} (${f(dErrPct, 3)}%) MSE ${r.mse.toFixed(3)} peak ${peakFit} vs ${peakTrue} Δλ ${f(dPeakNm)} Δh ${f(dHeightPct)}% |Δn| ${maxDn.toFixed(4)} |Δk| ${maxDk.toFixed(4)} kmax ${kMax.toFixed(4)} ${r.seconds.toFixed(1)} s ${r.warnings.map(w => '⚠' + w.message).join(' ')}${r.notes.length ? ' ℹ' + r.notes.join(' ') : ''}`);
  return r;
}

// ── kernel vs shared TMM ──
if (!only) {
  const P = new Problem(measured, { fitMinNm: null, fitMaxNm: null, aois: null, oxideNm: 0, substrate: { kind: 'si' } });
  const a = new Float64Array(3), b = new Float64Array(3);
  let mx = 0;
  for (let o = 0; o < P.nObs; o++) for (const [n, k, d] of [[1.6, 0, 100], [1.9, 0.4, 61], [2.3, 1.2, 15], [1.45, 0.01, 1500]]) {
    const w = P.wl[P.obsW[o]], si = getSiliconOpticalConstants(w);
    P.point(o, n, k, d, a, 0);
    const r = solveEllipsometryTMM(new Complex(1, 0), [{ thicknessNm: d, N: new Complex(n, k), name: 'f' }], new Complex(si.n, si.k), w, P.obsS2Base[o]);
    ncsFromPsiDelta(r.psiDeg, r.deltaDeg, b, 0);
    for (let q = 0; q < 3; q++) mx = Math.max(mx, Math.abs(a[q] - b[q]));
  }
  // oxide path vs TMM with two layers
  let mo = 0;
  {
    const Po = new Problem(measured, { fitMinNm: null, fitMaxNm: null, aois: null, oxideNm: 2, substrate: { kind: 'si' } });
    for (let o = 0; o < Po.nObs; o += 3) {
      const w = Po.wl[Po.obsW[o]], si = getSiliconOpticalConstants(w);
      const ox = { re: Po.oxR[Po.obsW[o]], im: Po.oxI[Po.obsW[o]] };
      const on = Math.sqrt((Math.hypot(ox.re, ox.im) + ox.re) / 2), ok = ox.im / (2 * on);
      ncsPoint(1.7 * 1.7 - 0.04, 2 * 1.7 * 0.2, 80, w, Math.sin(Po.obsS2Base[o] * Math.PI / 180) ** 2, Po.subR[Po.obsW[o]], Po.subI[Po.obsW[o]], ox.re, ox.im, 2, a, 0);
      const r = solveEllipsometryTMM(new Complex(1, 0), [{ thicknessNm: 80, N: new Complex(1.7, 0.2), name: 'f' }, { thicknessNm: 2, N: new Complex(on, ok), name: 'ox' }], new Complex(si.n, si.k), w, Po.obsS2Base[o]);
      ncsFromPsiDelta(r.psiDeg, r.deltaDeg, b, 0);
      for (let q = 0; q < 3; q++) mo = Math.max(mo, Math.abs(a[q] - b[q]));
    }
  }
  console.log(`kernel vs TMM: max |ΔNCS| ${mx.toExponential(2)}（單膜）、${mo.toExponential(2)}（含氧化層）`);
  if (!(mx < 1e-6 && mo < 1e-6)) { console.error('FAIL kernel'); process.exitCode = 1; }
}

// ── F, G: binary .SE ──
const fg: { id: string; ok: boolean; detail: string }[] = [];
if (!only || only === 'FG') {
  const raw = readFileSync(cfg.seFile);
  const ab = (u: Uint8Array) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
  const se = readSeFile(ab(raw));
  const exp = csvRows(cfg.seExpected, 1);
  let md = 0;
  exp.forEach((e, i) => { const p = se.points[i]; if (!p) { md = Infinity; return; } [p.wavelengthNm, p.aoiDeg, p.psiDeg, p.deltaDeg].forEach((v, j) => { md = Math.max(md, Math.abs(v - e[j])); }); });
  const e = cfg.seExpect;
  fg.push({ id: 'F-read', ok: se.aoisDeg.length === e.angles && se.wavelengthNm.length === e.wavelengths && se.points.length === e.points && exp.length === e.points && md <= e.tol,
    detail: `角度 ${se.aoisDeg.join('/')}、波長 ${se.wavelengthNm.length}、筆數 ${se.points.length}、與 expected 最大差 ${md.toExponential(2)}、量測時間 ${se.measuredAt}` });
  const rejects = (name: string, buf: ArrayBuffer) => {
    try { readSeFile(buf); fg.push({ id: name, ok: false, detail: '沒有拒絕' }); }
    catch (err) { const m = (err as Error).message; fg.push({ id: name, ok: m.startsWith(SE_UNSUPPORTED), detail: m }); }
  };
  rejects('F-truncated', ab(raw.subarray(0, Math.floor(raw.length * 0.6))));
  rejects('F-truncated-tail', ab(raw.subarray(0, raw.length - 3)));
  rejects('F-extra-bytes', ab(new Uint8Array([...raw, 0, 0, 0, 0])));
  const csv = readFileSync(cfg.seExpected);
  fg.push({ id: 'F-csv-renamed-detect', ok: !looksLikeSe(ab(csv)), detail: 'looksLikeSe(CSV) = ' + looksLikeSe(ab(csv)) });
  rejects('F-csv-renamed', ab(csv));
  // tamper: XOR-decode, change one value, XOR-encode
  const KEY = [0x3e, 0x4b, 0x34, 0x4e];
  const tamper = (edit: (d: DataView, o: number) => void) => {
    const d = Uint8Array.from(raw, (c, i) => c ^ KEY[i & 3]);
    const v = new DataView(d.buffer), L = v.getInt32(0, false), o = 4 + L;
    edit(v, o);
    return ab(Uint8Array.from(d, (c, i) => c ^ KEY[i & 3]));
  };
  const nw = se.wavelengthNm.length, na = se.aoisDeg.length, rec0 = (o: number) => o + 16 + 4 * (nw + na);
  rejects('F-tamper-psi', tamper((v, o) => v.setFloat32(rec0(o) + 32 * 100, 150, false)));
  rejects('F-tamper-wavelength-order', tamper((v, o) => v.setFloat32(o + 16 + 4 * 10, 1, false)));
  rejects('F-tamper-angle', tamper((v, o) => v.setFloat32(o + 16 + 4 * nw, 95, false)));
  rejects('F-tamper-count', tamper((v, o) => v.setInt32(o + 8, nw + 1, false)));
  rejects('F-tamper-marker', tamper((v, o) => v.setFloat32(rec0(o) + 32 * 5 + 20, 2, false)));
  // G
  const g = autofit(se.points);
  const hasMsg = g.warnings.some(w => w.message === NO_TRANSPARENT_MESSAGE);
  fg.push({ id: 'G-autofit', ok: hasMsg && g.thicknessUndetermined,
    detail: `警示：${g.warnings.map(w => w.message).join(' / ')}；thicknessUndetermined=${g.thicknessUndetermined}；（不得當成結果的數值：${g.thicknessNm.toFixed(2)} nm、MSE ${g.mse.toFixed(1)}）；${g.seconds.toFixed(1)} s` });
  // G downloads: marked, never an SEA file; fixed thickness (the value the fit printed) gives a normal result again
  {
    const nk = nkCsv(g), pd = psiDeltaCsv(g), sm = summaryText(g, { fileName: 'x' });
    fg.push({ id: 'G-downloads-marked', ok: nk.split('\r\n')[0] === UNDETERMINED_CSV_NOTE && pd.split('\r\n')[0] === UNDETERMINED_CSV_NOTE && nk.split('\r\n')[1] === 'Wavelength (nm),n,k' && sm.includes('膜厚：無法唯一決定，僅供參考'),
      detail: `n/k 第一行「${nk.split('\r\n')[0]}」、Ψ/Δ 第一行「${pd.split('\r\n')[0]}」` });
    const gf = autofit(se.points, { fixedThicknessNm: Math.round(g.thicknessNm) });
    const nkF = nkCsv(gf), pdF = psiDeltaCsv(gf);
    fg.push({ id: 'G-fixed-thickness-normal', ok: !gf.thicknessUndetermined && gf.thicknessFixed && nkF.startsWith('Wavelength (nm),n,k\r\n') && pdF.startsWith('Wavelength (nm),AOI (deg)') && !gf.warnings.some(w => w.message === NO_TRANSPARENT_MESSAGE),
      detail: `thicknessUndetermined=${gf.thicknessUndetermined}、thicknessFixed=${gf.thicknessFixed}、警示 ${gf.warnings.map(w => w.code).join(',') || '無'}` });
  }
  writeFileSync(`${outDir}/cases/G-se.json`, JSON.stringify({ id: 'G-se', points: se.points, options: {} }));
  for (const x of fg) console.log(`${x.ok ? 'pass  ' : 'FAIL  '} ${x.id.padEnd(26)} ${x.detail}`);
  writeFileSync(`${outDir}/phase1-FG${only ? '-' + only : ''}.json`, JSON.stringify(fg, null, 1));
  if (fg.some(x => !x.ok)) process.exitCode = 1;
}

// ── A: measured data ──
const single = measured.filter(p => p.aoiDeg === cfg.single.aoi && p.wavelengthNm >= cfg.single.minNm && p.wavelengthNm <= cfg.single.maxNm);
const aResults: Record<string, { d: number; n: number[]; k: number[]; mse: number }> = {};
if (only !== 'FG') for (const [id, pts] of [['A-3aoi', measured], ['A-single', single]] as const) {
  const r = evaluate(id, 'A', pts, refNk, cfg.referenceThicknessNm, { dTolPct: 1, nkTol: 0.02, nkFrom: 0, maxMse: 5, noWarning: true });
  aResults[id] = { d: r.thicknessNm, n: r.n, k: r.k, mse: r.mse };
  // main peak = highest k, listed first in the summary; a normal result's CSVs carry no note
  const byH = peaksByHeight(r.peaks), sm = summaryText(r, { fileName: 'x' }).split('\r\n').find(l => l.startsWith('k 峰：')) ?? '';
  const okP = byH.length > 0 && byH.every((p, i) => i === 0 || p.k <= byH[i - 1].k) && byH[0].k === Math.max(...r.peaks.map(p => p.k))
    && sm.startsWith(`k 峰：${byH[0].wavelengthNm.toFixed(1)} nm（k = ${byH[0].k.toFixed(4)}，主要吸收峰）`) && (sm.match(/主要吸收峰/g) ?? []).length === 1
    && nkCsv(r).startsWith('Wavelength (nm),n,k\r\n') && psiDeltaCsv(r).startsWith('Wavelength (nm),AOI (deg)');
  console.log(`${okP ? 'pass  ' : 'FAIL  '} ${(id + '-main-peak').padEnd(24)}${sm}`);
  if (!okP) process.exitCode = 1;
}
if (only !== 'FG') writeFileSync(`${outDir}/A-results${refNk ? '' : '-without-reference'}.json`, JSON.stringify(aResults));

if (!only) {
  // ── B: synthetic ──
  const grid3 = measured.map(p => ({ w: p.wavelengthNm, aoi: p.aoiDeg }));
  const grid1 = single.map(p => ({ w: p.wavelengthNm, aoi: p.aoiDeg }));
  if (!refNk) throw new Error('reference n/k missing');
  const tr = transparentFrom(weakNk);
  const inWeak = grid1.filter(g => g.w >= weakNk.w[0] && g.w <= weakNk.w[weakNk.w.length - 1]);
  const seed = (d: number, g: number) => cfg.seed + 1000 * g + Math.round(d);
  for (const d of cfg.strong3) evaluate(`B-strong3-${d}`, 'B', synth(refNk, d, grid3, seed(d, 1)), refNk, d, { dTolPct: 1, nkTol: 0.03, nkFrom: 215 });
  for (const d of cfg.strong75) evaluate(`B-strong1-${d}`, 'B', synth(refNk, d, grid1, seed(d, 2)), refNk, d, { dTolPct: 1, nkTol: 0.03, nkFrom: 215 });
  for (const d of cfg.weak75) evaluate(`B-weak1-${d}`, 'B', synth(weakNk, d, inWeak, seed(d, 3)), weakNk, d, { dTolPct: 1, nkTol: 0.03, nkFrom: 215 });
  for (const d of cfg.transparent75) evaluate(`B-transparent1-${d}`, 'B', synth(tr, d, grid1, seed(d, 4)), tr, d, { dTolPct: 1, nkTol: 0.03, nkFrom: 215, transparent: true });
  // ── fixed thickness: only n/k fitted ──
  {
    const d = cfg.strong75[1], pts = synth(refNk, d, grid1, seed(d, 6));
    const r = autofit(pts, { fixedThicknessNm: d });
    let mdn = 0, mdk = 0;
    r.wavelengthNm.forEach((w, i) => { if (w >= 215) { mdn = Math.max(mdn, Math.abs(r.n[i] - lin(w, refNk.w, refNk.n))); mdk = Math.max(mdk, Math.abs(r.k[i] - lin(w, refNk.w, refNk.k))); } });
    const ok = r.thicknessNm === d && r.thicknessFixed && mdn <= 0.03 && mdk <= 0.03;
    console.log(`${ok ? 'pass  ' : 'FAIL  '} fixed-thickness         d ${r.thicknessNm} (fixed) MSE ${r.mse.toFixed(3)} |Δn| ${mdn.toFixed(4)} |Δk| ${mdk.toFixed(4)} warnings ${r.warnings.length}`);
    if (!ok) process.exitCode = 1;
  }
  // ── C: AOI offset ──
  const c = cfg.aoiCase;
  evaluate(`C-weak1-aoi`, 'C', synth(weakNk, c.thicknessNm, inWeak, seed(c.thicknessNm, 5), c.offsetDeg), weakNk, c.thicknessNm, { dTolPct: 0.5, nkTol: 0, nkFrom: 215, aoiShift: true, heightOnly: true });
  // ── warnings on purpose-made narrow fits (synthetic transparent film) ──
  {
    const dT = Math.max(...cfg.transparent75), pts = synth(tr, dT, grid1, seed(dT, 4));
    // 40 nm of a thick film: thickness orders cannot be told apart → the thickness warning must name an answer within 1 % of the truth
    const a = autofit(pts, { fitMinNm: 600, fitMaxNm: 640, transparentMinNm: 600 });
    const tw = a.warnings.find(w => w.code === 'thickness');
    const near = (d: number) => Math.abs(d - dT) <= 0.01 * dT;
    const named = !!tw && (tw.message.match(/\d+(\.\d+)? nm/g) ?? []).some(s => near(parseFloat(s)));
    const okA = !!tw && (near(a.thicknessNm) || named);
    console.log(`${okA ? 'pass  ' : 'FAIL  '} warn-thickness          d ${a.thicknessNm.toFixed(2)} (true ${dT}) MSE ${a.mse.toFixed(3)} 警示：${a.warnings.map(w => w.message).join(' / ') || '無'}`);
    if (!okA) process.exitCode = 1;
    // a range too narrow for the KK check: no KK verdict either way, a note instead
    const b = autofit(pts, { fitMinNm: 700, fitMaxNm: 760, transparentMinNm: 700 });
    const okB = !b.kk.checked && !b.warnings.some(w => w.code === 'kk') && b.notes.some(n => n.includes('Kramers–Kronig'));
    console.log(`${okB ? 'pass  ' : 'FAIL  '} kk-not-checked          d ${b.thicknessNm.toFixed(2)} MSE ${b.mse.toFixed(3)} 警示 ${b.warnings.map(w => w.code).join(',') || '無'}；${b.notes.join(' / ')}`);
    if (!okB) process.exitCode = 1;
  }
  // truth KK deviation (to show the check passes on the true n/k)
  const H = 1239.841984;
  for (const [name, t] of [['reference', refNk], ['weak', weakNk], ['transparent', tr]] as const) {
    const kk = kkDeviation(t.w.map(w => H / w), t.n, t.k);
    console.log(`truth KK ${name}: max ${kk.maxDevN.toFixed(4)} rms ${kk.rmsDevN.toFixed(4)}`);
  }
}

writeFileSync(`${outDir}/phase1-results${only ? '-' + only : ''}.json`, JSON.stringify(rows, null, 1));
const bad = rows.filter(r => r.verdict === 'FAIL');
console.log(`\n${rows.length} cases: ${rows.filter(r => r.verdict === 'pass').length} pass, ${rows.filter(r => r.verdict === 'warned').length} missed-with-warning, ${bad.length} FAIL${bad.length ? ': ' + bad.map(r => r.id).join(', ') : ''}`);
if (bad.length) process.exitCode = 1;
