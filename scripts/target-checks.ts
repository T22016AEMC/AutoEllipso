/**
 * Checks of the target model (Cauchy, Gen-Osc), expected thickness and multi-layer fits (src/autofit/target.ts).
 *
 * Case list, data files and every criterion are read from a local, git-ignored file
 * (.qa/target_model_stack_20261223/target-cases.json); nothing sample-specific is in this script. Without it: exit 2.
 * The prototype's results (prototypeExpected) are only printed next to ours; the engine never reads them.
 *
 *   npx tsx scripts/target-checks.ts           all checks
 *   npx tsx scripts/target-checks.ts --only BF only B and F (their results are written for the rename check H)
 *
 * K  multi-layer kernel vs the shared TMM solver (one and two layers)
 * T  the prepared Tauc-Lorentz evaluation (one parameter set, many energies) vs the shared scalar functions, bit for bit
 * A  default settings through runAutofit: identical to engine.autofit and to the saved baseline results
 * B  Gen-Osc Gaussian, given count and automatic count: thickness, MSE, main peak position and height within criteria
 * C  Gen-Osc Lorentz and Tauc-Lorentz: complete; MSE > 10 or main-peak height off by > 5 % must carry a warning
 * D  expected thickness: same result inside a wide range; a wrong range is flagged; tolerance 0 fixes the thickness
 * E  two-layer synthetic data (transparent over absorbing), start thicknesses deliberately wrong: both within the limit
 * F  two-layer fit of the .SE data: best MSE, both known solutions found, not-unique warning; restricted bottom layer warned
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { autofit } from '../src/autofit/engine';
import { ncsFromPsiDelta } from '../src/autofit/kernel';
import { ncsStack } from '../src/autofit/layered';
import { Problem } from '../src/autofit/problem';
import { readSeFile } from '../src/autofit/seFile';
import { notUsable, runAutofit } from '../src/autofit/target';
import type { AutofitResult, LayerSpec, Peak, PsiDeltaPoint } from '../src/autofit/types';
import { prepareTaucLorentz } from '../src/autofit/taucLorentzPrepared';
import { computeTaucLorentzEps1, computeTaucLorentzEps2 } from '../src/models/taucLorentz';
import { Complex } from '../src/optics/complex';
import { getSiliconOpticalConstants } from '../src/optics/materials';
import { solveEllipsometryTMM } from '../src/solver/transferMatrix';

const CONFIG = '.qa/target_model_stack_20261223/target-cases.json';
if (!existsSync(CONFIG)) { console.error(`缺少 ${CONFIG}（本機參考資料），無法執行。`); process.exit(2); }
const cfg = JSON.parse(readFileSync(CONFIG, 'utf8'));
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : null;
const want = (g: string) => !only || only.includes(g);
const proto = existsSync(cfg.prototypeExpected) ? JSON.parse(readFileSync(cfg.prototypeExpected, 'utf8')) : null;
const rows: { id: string; ok: boolean; detail: string }[] = [];
const check = (id: string, ok: boolean, detail: string) => { rows.push({ id, ok, detail }); console.log(`${ok ? 'pass  ' : 'FAIL  '} ${id.padEnd(30)} ${detail}`); };
const mainPeak = (p: Peak[]) => (p.length ? p.reduce((a, b) => (b.k > a.k ? b : a)) : null);
const f2 = (v: number, d = 3) => (Number.isFinite(v) ? v.toFixed(d) : '—');

const measured: PsiDeltaPoint[] = readFileSync(cfg.measured, 'utf8').trim().split(/\r?\n/).slice(1).map(l => l.split(',').map(Number)).map(r => ({ wavelengthNm: r[0], aoiDeg: r[1], psiDeg: r[2], deltaDeg: r[3] }));
const single = measured.filter(p => p.aoiDeg === cfg.single.aoi && p.wavelengthNm >= cfg.single.minNm && p.wavelengthNm <= cfg.single.maxNm);
const raw = readFileSync(cfg.seFile);
const se = readSeFile(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer);
const nums = (r: AutofitResult) => JSON.stringify({ d: r.thicknessNm, mse: r.mse, n: r.n, k: r.k, peaks: r.peaks, points: r.points, spline: r.spline, cauchy: r.cauchy, u: r.thicknessUndetermined });
const brief: Record<string, unknown> = {};

// ── K: kernel ──
if (want('K')) {
  const P = new Problem(measured, { fitMinNm: null, fitMaxNm: null, aois: null, oxideNm: 0, substrate: { kind: 'si' } });
  const a = new Float64Array(3), b = new Float64Array(3), q1 = new Float64Array(3), q2 = new Float64Array(3);
  let m1 = 0, m2 = 0;
  for (let o = 0; o < P.nObs; o += 2) {
    const w = P.wl[P.obsW[o]], si = getSiliconOpticalConstants(w);
    for (const [n1, k1, d1, n2, k2, d2] of [[1.9, 0.4, 61, 0, 0, 0], [1.6, 0, 30, 2.2, 0.6, 8], [1.45, 0.001, 300, 1.9, 0.05, 40]]) {
      const two = d2 > 0, L = two ? 2 : 1;
      const eR = Float64Array.from(two ? [n1 * n1 - k1 * k1, n2 * n2 - k2 * k2] : [n1 * n1 - k1 * k1]);
      const eI = Float64Array.from(two ? [2 * n1 * k1, 2 * n2 * k2] : [2 * n1 * k1]);
      ncsStack(L, eR, eI, Float64Array.from(two ? [d1, d2] : [d1]), w, P.sin2(o), P.subR[P.obsW[o]], P.subI[P.obsW[o]], q1, q2, a, 0);
      const layers = [{ thicknessNm: d1, N: new Complex(n1, k1), name: 'a' }, ...(two ? [{ thicknessNm: d2, N: new Complex(n2, k2), name: 'b' }] : [])];
      const r = solveEllipsometryTMM(new Complex(1, 0), layers, new Complex(si.n, si.k), w, P.obsS2Base[o]);
      ncsFromPsiDelta(r.psiDeg, r.deltaDeg, b, 0);
      for (let q = 0; q < 3; q++) { const e = Math.abs(a[q] - b[q]); if (two) m2 = Math.max(m2, e); else m1 = Math.max(m1, e); }
    }
  }
  check('K-kernel-vs-TMM', m1 < 1e-6 && m2 < 1e-6, `max |ΔNCS| 單層 ${m1.toExponential(2)}、兩層 ${m2.toExponential(2)}`);
}

// ── T: prepared Tauc-Lorentz is bit-identical to the shared scalar functions ──
if (want('T')) {
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const sets: number[][] = [[0, 3, 1, 1], [10, 3, 1, 0], [10, 3, 6.5, 1], [10, 3, 1, 3.5], [-1, 3, 1, 1], [10, 0, 1, 1], [10, 3, NaN, 1], [1e-300, 3, 1e-12, 2.9999999]];
  for (let s = 0; s < 400; s++) sets.push([rnd() * 300, 0.3 + rnd() * 8, rnd() * 6, rnd() * 7]);
  const scalar = (E: number, p: number[]) => { try { return [computeTaucLorentzEps1(E, p[0], p[1], p[2], p[3]), computeTaucLorentzEps2(E, p[0], p[1], p[2], p[3])]; } catch { return [NaN, NaN]; } };
  const out = new Float64Array(2);
  let n = 0, diff = 0;
  for (const p of sets) {
    const at = prepareTaucLorentz(p[0], p[1], p[2], p[3]);
    const Es = [1e-6, 1e-3, 0.5, 1, 1.5, 2, 2.5, p[3], p[3] + 5e-10, p[3] - 5e-10, p[3] * 0.5e-4, 3, 4, 5, 6, 6.5];
    for (let i = 0; i < 300; i++) Es.push(0.4 + rnd() * 6.5);
    for (const E of Es) { at(E, out); const r = scalar(E, p); n++; if (!Object.is(out[0], r[0]) || !Object.is(out[1], r[1])) diff++; }
  }
  check('T-tauc-lorentz-prepared', diff === 0, `${n} 組（參數 × 能量）逐位比對，不同 ${diff} 組`);
}

// ── A: default settings unchanged ──
if (want('A')) {
  const base = existsSync(cfg.defaultBaseline) ? JSON.parse(readFileSync(cfg.defaultBaseline, 'utf8')) : null;
  for (const [id, pts] of [['A-3aoi', measured], ['A-single', single], ['G-se', se.points]] as const) {
    const e = autofit(pts), r1 = runAutofit(pts), r2 = runAutofit(pts, { targetModel: 'auto', layers: [{ kind: 'film', expectedNm: null, tolPct: 20 }], genosc: { kind: 'gaussian', count: null } });
    let vsBase = '（無基準檔）', okBase = true;
    if (base?.[id]) {
      const b = base[id], same = (r: AutofitResult) => JSON.stringify({ thicknessNm: r.thicknessNm, mse: r.mse, n: r.n, k: r.k, peaks: r.peaks, points: r.points, spline: r.spline, cauchy: r.cauchy, thicknessUndetermined: r.thicknessUndetermined })
        === JSON.stringify({ thicknessNm: b.thicknessNm, mse: b.mse, n: b.n, k: b.k, peaks: b.peaks, points: b.points, spline: b.spline, cauchy: b.cauchy, thicknessUndetermined: b.thicknessUndetermined });
      okBase = same(r2); vsBase = `與 c2d118e 基準逐位相同 ${okBase}`;
    }
    check(`${id}-default`, nums(e) === nums(r1) && nums(e) === nums(r2) && okBase, `d ${r2.thicknessNm} MSE ${r2.mse}；runAutofit 與 autofit 逐位相同 ${nums(e) === nums(r2)}；${vsBase}`);
  }
}

// ── B: Gen-Osc Gaussian ──
if (want('B')) {
  const c = cfg.B;
  for (const [id, count] of [['B-gaussian-given', c.count], ['B-gaussian-auto', null]] as const) {
    const r = runAutofit(measured, { targetModel: 'genosc', genosc: { kind: 'gaussian', count } });
    const g = r.genosc!, p = mainPeak(r.peaks);
    const ok = r.thicknessNm >= c.dMin && r.thicknessNm <= c.dMax && r.mse <= c.maxMse && !!p && Math.abs(p.wavelengthNm - c.peakNm) <= c.peakTolNm && p.k >= c.kMin && p.k <= c.kMax;
    brief[id] = { d: r.thicknessNm, mse: r.mse, peak: p, steps: g.steps, n: r.n, k: r.k };
    check(id, ok, `${g.count} 個振子 d ${f2(r.thicknessNm)} MSE ${f2(r.mse)} 主峰 ${p ? `${f2(p.wavelengthNm, 1)} nm／${f2(p.k, 4)}` : '無'}；B-spline ${f2(g.bspline.thicknessNm)} / ${f2(g.bspline.mse)}；${r.seconds.toFixed(1)} s；警示 ${r.warnings.map(w => w.code).join(',') || '無'}${r.notes.length ? '；' + r.notes.join(' ') : ''}`);
    console.log(`        每步：${g.steps.map(s => `${s.count}:${f2(s.thicknessNm)}/${f2(s.mse)}${s.peak ? `/${f2(s.peak.wavelengthNm, 1)}/${f2(s.peak.k, 4)}` : ''}`).join('  ')}`);
    if (proto?.genosc_gaussian_ce_sample) console.log(`        原型：${proto.genosc_gaussian_ce_sample.map((s: { n: number; d: number; mse: number; peak_nm: number; peak_k: number }) => `${s.n}:${s.d}/${s.mse}/${s.peak_nm}/${s.peak_k}`).join('  ')}`);
  }
}

// ── C: Lorentz, Tauc-Lorentz ──
if (want('C')) {
  for (const [id, kind, count] of [['C-lorentz-8', 'lorentz', 8], ['C-lorentz-auto', 'lorentz', null], ['C-tauc-lorentz-auto', 'tauc-lorentz', null]] as const) {
    const r = runAutofit(measured, { targetModel: 'genosc', genosc: { kind, count } });
    const g = r.genosc!, p = mainPeak(r.peaks), bp = g.bspline.mainPeak;
    const dev = p && bp ? Math.abs(p.k / bp.k - 1) : Infinity;
    const needMse = r.mse > 10, needPeak = dev > 0.05;
    const ok = (!needMse || r.warnings.some(w => w.code === 'mse')) && (!needPeak || r.warnings.some(w => w.code === 'peak')) && r.genosc!.oscillators.length === g.count;
    check(id, ok, `${g.count} 個振子 d ${f2(r.thicknessNm)} MSE ${f2(r.mse)} 主峰 ${p ? `${f2(p.wavelengthNm, 1)}／${f2(p.k, 4)}` : '無'}（與 B-spline 差 ${f2(dev * 100, 1)}%）；${r.seconds.toFixed(1)} s；警示 ${r.warnings.map(w => w.code).join(',') || '無'}`);
    console.log(`        每步：${g.steps.map(s => `${s.count}:${f2(s.thicknessNm)}/${f2(s.mse)}`).join('  ')}`);
    console.log(`        振子表：${g.oscillators.map(o => `[${f2(o.amp)}, ${f2(o.energyEv)}, ${f2(o.widthEv)}${o.egEv !== undefined ? ', ' + f2(o.egEv) : ''}]`).join(' ')}；ε∞ ${f2(g.poles.epsInf)} UV ${f2(g.poles.uvAmp)}@${f2(g.poles.uvEnergyEv)} IR ${f2(g.poles.irAmp, 4)}`);
    if (kind === 'lorentz' && count === 8 && proto?.genosc_lorentz_ce_sample) { const s = proto.genosc_lorentz_ce_sample.at(-1); console.log(`        原型 8 個：${s.d} / ${s.mse}`); }
  }
}

// ── D: expected thickness ──
if (want('D')) {
  const c = cfg.D, free = autofit(measured);
  const film = (nm: number, tol: number): LayerSpec[] => [{ kind: 'film', expectedNm: nm, tolPct: tol }];
  const a = runAutofit(measured, { layers: film(c.expected60.nm, c.expected60.tol) });
  const da = Math.abs(a.thicknessNm / free.thicknessNm - 1) * 100;
  check('D-expected-wide', da <= c.expected60.maxDiffPct && !notUsable(a), `${c.expected60.nm} ±${c.expected60.tol}%：d ${f2(a.thicknessNm, 4)} vs 未填 ${f2(free.thicknessNm, 4)}（差 ${f2(da, 4)}%）MSE ${f2(a.mse)}；警示 ${a.warnings.map(w => w.code).join(',') || '無'}`);
  const b = runAutofit(measured, { layers: film(c.expected100.nm, c.expected100.tol) });
  check('D-expected-wrong', notUsable(b) && b.warnings.some(w => w.code === 'bound'), `${c.expected100.nm} ±${c.expected100.tol}%：d ${f2(b.thicknessNm)} MSE ${f2(b.mse)}；不可當結果 ${notUsable(b)}；警示 ${b.warnings.map(w => w.message).join(' / ')}`);
  const f = runAutofit(measured, { layers: film(c.fixed.nm, 0) });
  const dm = Math.abs(f.mse / free.mse - 1) * 100;
  check('D-expected-fixed', f.thicknessFixed && f.thicknessNm === c.fixed.nm && dm <= c.fixed.maxMseDiffPct, `${c.fixed.nm} ±0：d ${f.thicknessNm}（固定 ${f.thicknessFixed}）MSE ${f2(f.mse)} vs 未固定 ${f2(free.mse)}（差 ${f2(dm, 2)}%）`);
  let both = '';
  try { runAutofit(measured, { layers: film(c.fixed.nm, 0), fixedThicknessNm: c.fixed.nm }); both = '沒有拒絕'; } catch (e) { both = (e as Error).message; }
  check('D-fixed-not-both', both.includes('不得同時'), both);
}

// ── E: two-layer synthetic ──
if (want('E')) {
  const c = cfg.E;
  const wls = [...new Set(se.points.map(p => p.wavelengthNm))].sort((x, y) => x - y).filter((_, i) => i % c.wavelengthStep === 0);
  const aois = [...new Set(se.points.map(p => p.aoiDeg))].sort((x, y) => x - y);
  let s = c.seed >>> 0;
  const rnd = () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const gauss = () => Math.sqrt(-2 * Math.log(Math.max(1e-12, rnd()))) * Math.cos(2 * Math.PI * rnd());
  // absorber written out here (not from src): ε = x0 − x1/(E² + iE·x2) + Σ a·w0²/(w0² − E² − iE·g)
  const absorber = (wl: number) => {
    const x = c.absorberX, E = 1239.841984 / wl;
    let re = x[0], im = 0;
    const dd = E ** 4 + E * E * x[2] * x[2]; re -= x[1] * E * E / dd; im += x[1] * E * x[2] / dd;
    for (let i = 0; i < 3; i++) { const a = x[3 + 3 * i], w0 = x[4 + 3 * i], g = x[5 + 3 * i], dr = w0 * w0 - E * E, di = E * g, d2 = dr * dr + di * di; re += a * w0 * w0 * dr / d2; im += a * w0 * w0 * di / d2; }
    const m = Math.hypot(re, im); return new Complex(Math.sqrt((m + re) / 2), Math.sqrt(Math.max(0, (m - re) / 2)));
  };
  for (const [top, bot] of c.trueTopBottomNm as [number, number][]) {
    const pts: PsiDeltaPoint[] = [];
    for (const aoi of aois) for (const wl of wls) {
      const si = getSiliconOpticalConstants(wl), nTop = c.cauchy.A + c.cauchy.B * (1000 / wl) ** 2;
      const r = solveEllipsometryTMM(new Complex(1, 0), [{ thicknessNm: top, N: new Complex(nTop, 0), name: 't' }, { thicknessNm: bot, N: absorber(wl), name: 'b' }], new Complex(si.n, si.k), wl, aoi);
      pts.push({ wavelengthNm: wl, aoiDeg: aoi, psiDeg: r.psiDeg + c.noise.psiDeg * gauss(), deltaDeg: ((r.deltaDeg % 360) + 360) % 360 + c.noise.deltaDeg * gauss() });
    }
    const r = runAutofit(pts, { layers: [
      { kind: 'cauchy', name: 'Al2O3', expectedNm: top * c.startFactors.top, tolPct: null, cauchy: { A: c.cauchy.A, B: c.cauchy.B, fitIndex: true } },
      { kind: 'absorbing', expectedNm: bot * c.startFactors.bottom, tolPct: null },
    ] });
    const L = r.stack!.solutions[0].layers, e1 = (L[0].thicknessNm / top - 1) * 100, e2 = (L[1].thicknessNm / bot - 1) * 100;
    check(`E-${top}-${bot}`, Math.abs(e1) <= c.maxErrPct && Math.abs(e2) <= c.maxErrPct, `上 ${f2(L[0].thicknessNm)}（${f2(e1, 2)}%）下 ${f2(L[1].thicknessNm)}（${f2(e2, 2)}%）MSE ${f2(r.mse)}；${r.seconds.toFixed(1)} s；不唯一 ${r.stack!.nonUnique}；警示 ${r.warnings.map(w => w.code).join(',') || '無'}`);
  }
}

// ── F: two layers on the .SE data ──
if (want('F')) {
  const c = cfg.F;
  const layers = (bottomTol: number | null): LayerSpec[] => [
    { kind: 'cauchy', name: c.top.name, expectedNm: c.top.expectedNm, tolPct: null, cauchy: { A: c.top.A, B: c.top.B, fitIndex: true } },
    { kind: 'absorbing', expectedNm: c.bottom.expectedNm, tolPct: bottomTol },
  ];
  const r = runAutofit(se.points, { layers: layers(null) });
  const sols = r.stack!.solutions.map(s => s.layers.map(l => l.thicknessNm));
  const found = (c.solutions as number[][]).map(t => sols.some(s => s.every((v, i) => Math.abs(v / t[i] - 1) * 100 <= c.solTolPct)));
  const ok = r.mse <= c.maxBestMse && found.every(Boolean) && r.stack!.nonUnique && r.warnings.some(w => w.code === 'nonunique') && notUsable(r);
  brief.F = { mse: r.mse, solutions: r.stack!.solutions.map(s => ({ mse: s.mse, d: s.layers.map(l => l.thicknessNm), A: s.layers[0].cauchy?.A })), endPoints: r.stack!.endPoints };
  check('F-free', ok, `最佳 MSE ${f2(r.mse)}；解 ${r.stack!.solutions.map(s => `${s.layers.map(l => f2(l.thicknessNm, 2)).join('/')}（MSE ${f2(s.mse)}，A ${f2(s.layers[0].cauchy?.A ?? NaN)}）`).join('、')}；找到 ${found.join('/')}；${r.seconds.toFixed(1)} s`);
  console.log(`        警示：${r.warnings.map(w => w.message).join(' / ')}`);
  console.log(`        全部終點：${r.stack!.endPoints.map(e => `${f2(e.mse, 2)}:${e.thicknessNm.map(d => f2(d, 2)).join('/')}`).join('  ')}`);
  if (proto?.stack_se_sample_free) console.log(`        原型終點：${proto.stack_se_sample_free.map((e: { mse: number; d: number[] }) => `${e.mse}:${e.d.join('/')}`).join('  ')}`);
  const q = runAutofit(se.points, { layers: layers(c.limited.bottomTolPct) });
  brief.Flimited = { mse: q.mse, d: q.stack!.solutions[0].layers.map(l => l.thicknessNm) };
  check('F-bottom-limited', q.warnings.some(w => w.code === 'mse'), `下層 ${c.bottom.expectedNm} nm ±${c.limited.bottomTolPct}%：MSE ${f2(q.mse)}，${q.stack!.solutions[0].layers.map(l => f2(l.thicknessNm, 2)).join('/')} nm；警示 ${q.warnings.map(w => w.code).join(',')}`);
}

// ── layer rules ──
if (want('R')) {
  const tryRun = (layers: LayerSpec[]) => { try { runAutofit(measured, { layers }); return '沒有拒絕'; } catch (e) { return (e as Error).message; } };
  const two = tryRun([{ kind: 'absorbing', expectedNm: 10, tolPct: null }, { kind: 'absorbing', expectedNm: 10, tolPct: null }]);
  check('R-two-absorbing-refused', two.startsWith('最多只能有一層「有吸收」'), two);
  const four = tryRun(Array.from({ length: 4 }, () => ({ kind: 'cauchy' as const, expectedNm: 10, tolPct: null })));
  check('R-four-layers-refused', four.startsWith('最多 3 層'), four);
}

writeFileSync(`${cfg.outDir}/target-results${only ? '-' + only : ''}.json`, JSON.stringify(rows, null, 1));
if (only === 'BF') writeFileSync(`${cfg.outDir}/H-results${existsSync(cfg.prototypeExpected) ? '' : '-renamed'}.json`, JSON.stringify(brief));
const bad = rows.filter(r => !r.ok);
console.log(`\n${rows.length} checks: ${rows.length - bad.length} pass${bad.length ? ', FAIL: ' + bad.map(r => r.id).join(', ') : ''}`);
if (bad.length) process.exitCode = 1;
