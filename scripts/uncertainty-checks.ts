/**
 * Checks of the ± (90 % confidence interval, src/autofit/uncertainty.ts), on synthetic data only. The data are made with the shared
 * transfer-matrix solver (independent of the fit engine) and noise as the task card defines it: 2Ψ + σ·z (rad), Δ + σ·z / sin 2Ψ (rad).
 *
 *   npx tsx scripts/uncertainty-checks.ts [S T U V W X]       (default: all; S–W are the ± checks, X the uniqueness check)
 *
 * S  single Cauchy (100 nm, A 1.65, B 0.0045), 300–1600 nm every 20 nm, 65/70/75°, σ = 0.001, 400 repeats: coverage of the true values
 * T  two layers (Cauchy 10 nm / known metal n/k 5 nm), same noise, 400 repeats: coverage of both thicknesses and the total
 * U  the ± of the total thickness against the standard deviation of the 400 total thicknesses (ratio ± ÷ (1.645 · SD))
 * V  two parameters that compensate each other exactly: 「無法判定」, never a small ±
 * W  a parameter on its bound, a fixed parameter, a poor fit, a thickness marked 僅供參考: the four displays
 * X  uniqueness check (src/autofit/uniqueness.ts)
 * Y  ± of the B-spline thickness of the auto page (uncertaintySpline.ts): Y1 transparent 100 nm, Y2 UV-absorbing 60 nm, Y3 UV-absorbing 300 nm
 *    (250–1600 nm every 5 nm, 65/70/75°, σ = 0.001; REPEATS_Y repeats, default 30 here; 100 for the acceptance run)
 */
import { contextOf, newManualFit, plain, type MLayer, type MModel, epsParams, makeOsc } from '../src/autofit/manualFit';
import { defaultScanRange, describeRange, rangesWithin, scanProblem, scanValues, thicknessDecimals, uniqTargets, uniquenessCsv, uniquenessScan, type UniqPoint } from '../src/autofit/uniqueness';
import { evaluateStack, fitStack, layersUncertainty, newCauchyLayer, newNkLayer, oscLayerOf, runManualStep, stateWithLayers, layersOf, thicknessOf } from '../src/autofit/manualStack';
import { entryText, formatPm, tCritical, tCdf, type Uncertainty } from '../src/autofit/uncertainty';
import type { PsiDeltaPoint } from '../src/autofit/types';
import { genOscModel } from '../src/autofit/dispersion';
import { Layered } from '../src/autofit/layered';
import { Problem } from '../src/autofit/problem';
import { runAutofit } from '../src/autofit/target';
import { bsplineEpsModel } from '../src/autofit/uncertaintySpline';
import { computeUncertainty } from '../src/autofit/uncertainty';
import { DEFAULT_OPTIONS } from '../src/autofit/types';
import { Complex } from '../src/optics/complex';
import { getSiliconOpticalConstants } from '../src/optics/materials';
import { solveEllipsometryTMM } from '../src/solver/transferMatrix';

const want = (s: string) => process.argv.length <= 2 || process.argv.slice(2).includes(s);
let failures = 0;
const check = (name: string, ok: boolean, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`); };
const f = (v: number, d = 3) => v.toFixed(d);

// ── random numbers (fixed seed) ──
let seed = 20261228;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
const HC = 1239.841984;
type Nfn = (wl: number) => Complex;
const cauchyN = (A: number, B: number): Nfn => wl => new Complex(A + B * (1000 / wl) ** 2, 0);
const fromEps = (re: number, im: number) => { const m = Math.hypot(re, im); return new Complex(Math.sqrt((m + re) / 2), Math.sqrt(Math.max(0, (m - re) / 2))); };
const grid = (a: number, b: number, step: number) => Array.from({ length: Math.floor((b - a) / step + 1e-9) + 1 }, (_, i) => a + i * step);
/** A smooth metal-like table (n rises and k rises with wavelength), known to the fit. */
const metal: Nfn = wl => new Complex(0.25 + 0.55 * (wl / 1000), 2.2 + 4.2 * (wl / 1000));
const WL = grid(300, 1600, 20), AOIS = [65, 70, 75];
const SIGMA = 0.001;

/** Noise-free Ψ/Δ (degrees) of a stack on Si. */
function clean(layers: { d: number; N: Nfn }[], wls = WL, aois = AOIS): PsiDeltaPoint[] {
  const pts: PsiDeltaPoint[] = [];
  for (const aoi of aois) for (const wl of wls) {
    const si = getSiliconOpticalConstants(wl);
    const r = solveEllipsometryTMM(new Complex(1, 0), layers.map((l, i) => ({ thicknessNm: l.d, N: l.N(wl), name: `l${i}` })), new Complex(si.n, si.k), wl, aoi);
    pts.push({ wavelengthNm: wl, aoiDeg: aoi, psiDeg: r.psiDeg, deltaDeg: ((r.deltaDeg % 360) + 360) % 360 });
  }
  return pts;
}
/** Task card noise: 2Ψ + σ z1, Δ + σ z2 / sin 2Ψ (radians). */
function noisy(pts: PsiDeltaPoint[], sigma: number): PsiDeltaPoint[] {
  const rad = Math.PI / 180;
  return pts.map(p => {
    const two = 2 * p.psiDeg * rad + sigma * gauss(), dl = p.deltaDeg * rad + sigma * gauss() / Math.sin(2 * p.psiDeg * rad);
    return { ...p, psiDeg: two / 2 / rad, deltaDeg: dl / rad };
  });
}
const table = (N: Nfn, name: string) => { const w = grid(200, 1700, 2); return { name, wavelengthNm: w, n: w.map(x => N(x).re), k: w.map(x => N(x).im) }; };
const sd = (a: number[]) => { const m = a.reduce((s, v) => s + v, 0) / a.length; return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1)); };
const REPEATS = Number(process.env.REPEATS ?? 400);
const COVER = [0.86, 0.94];

interface Cov { n: number; hit: number; pms: number[]; vals: number[] }
const newCov = (): Cov => ({ n: 0, hit: 0, pms: [], vals: [] });
const feed = (c: Cov, value: number, pm: number | undefined, truth: number) => { if (pm === undefined) return; c.n++; c.pms.push(pm); c.vals.push(value); if (Math.abs(value - truth) <= pm) c.hit++; };
const rate = (c: Cov) => c.hit / Math.max(1, c.n);
const inRange = (c: Cov) => rate(c) >= COVER[0] && rate(c) <= COVER[1] && c.n >= 0.97 * REPEATS;
const show = (name: string, c: Cov) => `${name} ${f(100 * rate(c), 1)}%（${c.hit}/${c.n}）平均 ± ${f(c.pms.reduce((s, v) => s + v, 0) / Math.max(1, c.n), 5)}`;
const pmOf = (u: Uncertainty | null, label: string) => { const e = u?.entries.find(q => q.label === label); return e?.status === 'ok' ? e.pm : undefined; };

// ── S ──
const cov1 = { d: newCov(), A: newCov(), B: newCov() };
if (want('S') || want('U')) {
  console.log(`── S: single Cauchy, σ = ${SIGMA}, ${REPEATS} repeats ──`);
  const truth = clean([{ d: 100, N: cauchyN(1.65, 0.0045) }]);
  const t0 = Date.now(); let unc = 0, uncN = 0, bad = 0;
  for (let k = 0; k < REPEATS; k++) {
    const ctx = contextOf(noisy(truth, SIGMA), {});
    const start = newCauchyLayer({ name: '膜', thickness: { value: 90, min: 1, max: 2000, fit: true }, A: 1.6, B: 0.005 });
    const fit = fitStack(ctx, [start]);
    const t1 = Date.now(), u = layersUncertainty(ctx, fit.layers, fit.mse); unc += Date.now() - t1; uncN++;
    if (!u) { bad++; continue; }
    const d = thicknessOf(fit.layers[0]).value, p = fit.layers[0].type === 'cauchy' ? fit.layers[0].params : [];
    feed(cov1.d, d, pmOf(u, '膜厚'), 100); feed(cov1.A, p[0].value, pmOf(u, 'A'), 1.65); feed(cov1.B, p[1].value, pmOf(u, 'B'), 0.0045);
  }
  console.log(`   ${show('膜厚', cov1.d)}\n   ${show('A', cov1.A)}\n   ${show('B', cov1.B)}\n   ± 計算平均 ${f(unc / Math.max(1, uncN), 1)} ms／次，總時間 ${((Date.now() - t0) / 1000).toFixed(0)} s，± 失敗 ${bad} 次`);
  if (want('S')) {
    check('S1 膜厚 ± 涵蓋真值的比例在 86–94%', inRange(cov1.d), `${f(100 * rate(cov1.d), 1)}%`);
    check('S2 A ± 涵蓋真值的比例在 86–94%', inRange(cov1.A), `${f(100 * rate(cov1.A), 1)}%`);
    check('S3 B ± 涵蓋真值的比例在 86–94%', inRange(cov1.B), `${f(100 * rate(cov1.B), 1)}%`);
  }
}

// ── T / U ──
const cov2 = { d1: newCov(), d2: newCov(), tot: newCov(), A: newCov(), B: newCov() };
if (want('T') || want('U')) {
  console.log(`── T: two layers (Cauchy 10 nm / known metal 5 nm), σ = ${SIGMA}, ${REPEATS} repeats ──`);
  const truth = clean([{ d: 10, N: cauchyN(1.65, 0.0045) }, { d: 5, N: metal }]);
  const nk = table(metal, '金屬表');
  const t0 = Date.now(); let bad = 0;
  for (let k = 0; k < REPEATS; k++) {
    const ctx = contextOf(noisy(truth, SIGMA), {});
    const top = newCauchyLayer({ name: '上', thickness: { value: 12, min: 0.5, max: 200, fit: true }, A: 1.6, B: 0.005 });
    const bot = newNkLayer({ name: '金屬', thickness: { value: 6, min: 0.5, max: 200, fit: true }, nk });
    const fit = fitStack(ctx, [top, bot]);
    const u = layersUncertainty(ctx, fit.layers, fit.mse);
    if (!u) { bad++; continue; }
    const d1 = thicknessOf(fit.layers[0]).value, d2 = thicknessOf(fit.layers[1]).value, p = fit.layers[0].type === 'cauchy' ? fit.layers[0].params : [];
    feed(cov2.d1, d1, pmOf(u, '第 1 層膜厚'), 10); feed(cov2.d2, d2, pmOf(u, '第 2 層膜厚'), 5);
    feed(cov2.tot, d1 + d2, u.total?.status === 'ok' ? u.total.pm : undefined, 15);
    feed(cov2.A, p[0].value, pmOf(u, '第 1 層 A'), 1.65); feed(cov2.B, p[1].value, pmOf(u, '第 1 層 B'), 0.0045);
  }
  console.log(`   ${show('第 1 層膜厚', cov2.d1)}\n   ${show('第 2 層膜厚', cov2.d2)}\n   ${show('總膜厚', cov2.tot)}\n   ${show('A', cov2.A)}\n   ${show('B', cov2.B)}\n   總時間 ${((Date.now() - t0) / 1000).toFixed(0)} s，± 失敗 ${bad} 次`);
  if (want('T')) {
    check('T1 第 1 層膜厚涵蓋率 86–94%', inRange(cov2.d1), `${f(100 * rate(cov2.d1), 1)}%`);
    check('T2 第 2 層膜厚涵蓋率 86–94%', inRange(cov2.d2), `${f(100 * rate(cov2.d2), 1)}%`);
    check('T3 總膜厚涵蓋率 86–94%', inRange(cov2.tot), `${f(100 * rate(cov2.tot), 1)}%`);
  }
}
if (want('U')) {
  console.log('── U: ± of the total thickness against the spread of the repeats ──');
  const r2 = (cov2.tot.pms.reduce((s, v) => s + v, 0) / Math.max(1, cov2.tot.n)) / (1.645 * sd(cov2.tot.vals));
  const r1 = (cov1.d.pms.reduce((s, v) => s + v, 0) / Math.max(1, cov1.d.n)) / (1.645 * sd(cov1.d.vals));
  check('U1 兩層：總膜厚 ± ÷ (1.65 × 標準差) 在 0.85–1.15', r2 >= 0.85 && r2 <= 1.15, `比值 ${f(r2, 3)}，SD ${f(sd(cov2.tot.vals), 5)} nm，平均 ± ${f(cov2.tot.pms.reduce((s, v) => s + v, 0) / cov2.tot.n, 5)} nm`);
  check('U2 單層：膜厚 ± ÷ (1.65 × 標準差) 在 0.85–1.15', r1 >= 0.85 && r1 <= 1.15, `比值 ${f(r1, 3)}，SD ${f(sd(cov1.d.vals), 5)} nm`);
}

// ── V ──
if (want('V')) {
  console.log('── V: two parameters that compensate each other exactly ──');
  seed = 4242;
  // two Gaussian terms with the same centre and width: only the sum of their amplitudes matters
  const mk = (a1: number, a2: number): MModel => {
    const eps = epsParams([2.2, 0, 11, 0], 6.2, 'single').map(p => ({ ...p, fit: false }));
    const o1 = makeOsc('gaussian', 6.2, 'single', [a1, 4.0, 0.7]), o2 = makeOsc('gaussian', 6.2, 'single', [a2, 4.0, 0.7]);
    for (const o of [o1, o2]) o.params.forEach(p => { if (p.id !== 'A') p.fit = false; });
    return { eps, oscs: [o1, o2], thickness: { value: 80, min: 5, max: 400, fit: true }, variant: 'single' };
  };
  const layer = (a1: number, a2: number, d: number): MLayer => ({ ...oscLayerOf(mk(a1, a2)), model: { ...mk(a1, a2), thickness: { value: d, min: 5, max: 400, fit: true } } });
  const truthLayer = layer(0.45, 0.45, 80);
  const ctx0 = contextOf(clean([{ d: 80, N: wl => { const E = HC / wl; const g = 0.7 / (2 * Math.sqrt(Math.log(2))); void g; return fromEps(2.2, 0); } }]), {});
  void ctx0;
  // data from the model itself (forward model of the fit engine), noise added
  const evalPts = evaluateStack(contextOf(clean([{ d: 80, N: cauchyN(1.7, 0.004) }]), {}), [truthLayer]).points;
  const pts: PsiDeltaPoint[] = evalPts.map(p => ({ wavelengthNm: p.wavelengthNm, aoiDeg: p.aoiDeg, psiDeg: p.psiCalc, deltaDeg: p.deltaCalc }));
  const ctx = contextOf(noisy(pts, SIGMA), {});
  const fit = fitStack(ctx, [layer(0.3, 0.6, 78)]);
  const u = layersUncertainty(ctx, fit.layers, fit.mse);
  const eA = u?.entries.filter(e => e.role === 'param' && /^振子 \d 振幅$/.test(e.label)) ?? [];
  check('V1 兩個互相補償的振幅都是「無法判定」，沒有 ±', eA.length === 2 && eA.every(e => e.status === 'undetermined' && e.pm === undefined), eA.map(e => `${e.label}:${e.status}`).join('、'));
  const dE = u?.entries.find(e => e.role === 'thickness');
  check('V2 膜厚仍有 ±（不受影響）', dE?.status === 'ok' && (dE.pm ?? 0) > 0, dE ? entryText(dE, v => f(v, 3)) : 'null');
  console.log(`   擬合 MSE ${f(fit.mse, 3)}，膜厚 ${f(thicknessOf(fit.layers[0]).value, 3)} nm`);
}

// ── W ──
if (want('W')) {
  console.log('── W: bound, fixed, poor fit, 僅供參考 ──');
  seed = 99;
  const truth = clean([{ d: 100, N: cauchyN(1.65, 0.0045) }]);
  const ctx = contextOf(noisy(truth, SIGMA), {});
  const mkL = (A: [number, number, number, boolean], d: number, dFit = true): MLayer => {
    const l = newCauchyLayer({ name: '膜', thickness: { value: d, min: 1, max: 2000, fit: dFit }, A: 1.6, B: 0.005 });
    if (l.type !== 'cauchy') throw new Error('x');
    l.params = l.params.map(p => (p.id === 'A' ? { ...p, value: A[0], min: A[1], max: A[2], fit: A[3] } : p));
    return l;
  };
  // 1. A held at an upper limit below the true value → 「停在邊界」, and it is left out of the calculation
  const fb = fitStack(ctx, [mkL([1.58, 1.4, 1.6, true], 95)]), ub = layersUncertainty(ctx, fb.layers, fb.mse);
  const eA = ub?.entries.find(e => e.label === 'A');
  check('W1 停在上限的 A：狀態「bound」、沒有 ±', eA?.status === 'bound' && eA.pm === undefined && entryText(eA, v => f(v, 3)).includes('停在邊界'), eA ? entryText(eA, v => f(v, 4)) : 'null');
  check('W1b 其他參數仍有 ±，且自由度扣掉的是納入計算的 2 個', ub?.nFree === 2 && ub.entries.filter(e => e.status === 'ok').length === 2, `nFree ${ub?.nFree}`);
  // 2. a fixed parameter has no ±
  const ff = fitStack(ctx, [mkL([1.65, 1.0, 3.0, false], 95)]), uf = layersUncertainty(ctx, ff.layers, ff.mse);
  const eF = uf?.entries.find(e => e.label === 'A');
  check('W2 固定的 A：狀態「fixed」、沒有 ±、顯示原值', eF?.status === 'fixed' && eF.pm === undefined && entryText(eF, v => f(v, 3)) === '1.650', eF ? entryText(eF, v => f(v, 3)) : 'null');
  // 3. poor fit: the data do not fit the model
  const wrong = noisy(clean([{ d: 100, N: wl => new Complex(1.65 + 0.0045 * (1000 / wl) ** 2, 0.08 + 0.1 * (500 / wl)) }]), SIGMA);
  const ctxW = contextOf(wrong, {}), fw = fitStack(ctxW, [mkL([1.6, 1.0, 3.0, true], 95)]), uw = layersUncertainty(ctxW, fw.layers, fw.mse);
  check('W3 擬合不佳（MSE > 10）：poorFit 為真', !!uw && fw.mse > 10 && uw.poorFit, `MSE ${f(fw.mse, 1)}`);
  const good = layersUncertainty(ctx, fitStack(ctx, [mkL([1.6, 1.0, 3.0, true], 95)]).layers);
  check('W3b 擬合良好：poorFit 為假', !!good && !good.poorFit);
  // 4. two absorbing layers released: the thickness is only a reference
  const osc = (d: number): MLayer => oscLayerOf({ eps: epsParams([2.2, 0, 11, 0], 6.2, 'single'), oscs: [makeOsc('gaussian', 6.2, 'single', [0.5, 4, 0.7])], thickness: { value: d, min: 5, max: 400, fit: true }, variant: 'single' }, '振子', `o${d}`);
  const two = [osc(30), osc(40)];
  const ctx2 = contextOf(clean([{ d: 30, N: cauchyN(1.7, 0.004) }, { d: 40, N: cauchyN(1.9, 0.004) }]), {});
  const u2 = layersUncertainty(ctx2, two);
  const th = u2?.entries.filter(e => e.role === 'thickness') ?? [];
  check('W4 兩層都有吸收且都擬合：膜厚與總膜厚標「僅供參考」，不給 ±', th.length === 2 && th.every(e => e.status === 'reference' && e.pm === undefined) && u2?.total?.status === 'reference' && u2.total.pm === undefined);
  // 5. the text of the numbers
  check('W5 文字：60.94 ± 0.03 的格式、≤3 位小數、< 0.001', formatPm(60.9412, 0.0312, true) === '60.941 ± 0.031' && formatPm(60.94, 0.0004, true) === '60.940 ± <0.001' && formatPm(60.9, 1.23, true) === '60.9 ± 1.2' && formatPm(61.4, 12.3, true) === '61 ± 12', [formatPm(60.9412, 0.0312, true), formatPm(60.94, 0.0004, true), formatPm(60.9, 1.23, true), formatPm(61.4, 12.3, true)].join('｜'));
  check('W6 t 分布：自由度 10 的 90% 雙尾 = 1.812、很大時 → 1.645', Math.abs(tCritical(10) - 1.8125) < 5e-4 && Math.abs(tCritical(1e6) - 1.6449) < 1e-3 && Math.abs(tCdf(0, 5) - 0.5) < 1e-12, `${f(tCritical(10), 4)} / ${f(tCritical(1e6), 4)}`);
  // 6. a manual fit through runManualStep carries the ± in the state; an edit clears it
  const st = stateWithLayers(undefined, [mkL([1.6, 1.0, 3.0, true], 95)], 'edited', newManualFit());
  const out = runManualStep({ op: 'final', points: noisy(truth, SIGMA), options: {}, state: plain(st) });
  check('W7 手動「擬合」的結果帶 ±（存在 state.uncertainty）', !!out.uncertainty && out.uncertainty.entries.some(e => e.status === 'ok'));
  const back = JSON.parse(JSON.stringify(out));
  check('W8 存檔再開（JSON）：± 與當時完全相同', JSON.stringify(back.uncertainty) === JSON.stringify(out.uncertainty));
  void layersOf;
}

// ── X: uniqueness check ──
if (want('X')) {
  console.log('── X: uniqueness check ──');
  seed = 777;
  const scan = (ctx: ReturnType<typeof contextOf>, layers: MLayer[], idx = 0, n = 21) => {
    const t = uniqTargets(layers)[idx], [lo, hi] = defaultScanRange(t);
    return { t, r: uniquenessScan(ctx, layers, t, lo, hi, n) };
  };
  const cauchyStart = (d: number) => newCauchyLayer({ name: '膜', thickness: { value: d, min: 1, max: 2000, fit: true }, A: 1.6, B: 0.005 });

  // X1 single Cauchy: one low point at the true thickness
  {
    const ctx = contextOf(noisy(clean([{ d: 100, N: cauchyN(1.65, 0.0045) }]), SIGMA), {});
    const fit = fitStack(ctx, [cauchyStart(90)]);
    const { t, r } = scan(ctx, fit.layers);
    const inBand = r.points.filter(p => p.ok && !p.refined && p.mse <= r.minMse * 1.3);
    check('X1 單層 Cauchy：最低點在真值 ±0.05 nm 內', Math.abs(r.minValue - 100) <= 0.05, `最低點 ${f(r.minValue, 4)} nm，MSE ${f(r.minMse, 3)}`);
    check('X1b 只有一個低點（1.3 倍內的點都在最低點 ±0.05 nm 內）', inBand.every(p => Math.abs(p.value - r.minValue) <= 0.05) && r.ranges.length === 1, `範圍 ${r.ranges.map(x => describeRange(x, 'nm')).join('；')}；${r.points.length} 點；目標「${t.label}」`);
    check('X1c 掃描包含目前的值，且點依數值排序', r.points.some(p => Math.abs(p.value - r.current) < 1e-9) && r.points.every((p, i) => i === 0 || p.value > r.points[i - 1].value));
    check('X1d 沒有找到更低的解（目前已是最低）', r.lower === null);
    const csv = uniquenessCsv(r), rows = csv.replace(/^\ufeff/, '').trim().split('\r\n');
    check('X1e CSV：表頭 ＋ 每點一列，欄位是 參數值、MSE、其他擬合參數', rows.length === r.points.length + 1 && rows[0].split(',').length === 2 + r.points[0].others.length && r.points[0].others.length === 2, rows[0]);
    console.log(`   X1 時間 ${f(r.seconds, 2)} s`);
  }
  // X2 absorbing thin film over the whole band, thickness and the oscillator fitted together, a noisier measurement
  {
    const mk = (d: number, amp: number, e0: number, w: number, fitEps: boolean): MModel => ({ eps: epsParams([2.0, 0, 11, 0], 6.2, 'absorbing').map(p => ({ ...p, fit: fitEps && p.id === 'eps_inf' })), oscs: [makeOsc('gaussian', 6.2, 'absorbing', [amp, e0, w])], thickness: { value: d, min: 1, max: 200, fit: true }, variant: 'absorbing' });
    const c0 = contextOf(clean([{ d: 10, N: cauchyN(1.5, 0) }]), {});
    const ev = evaluateStack(c0, [oscLayerOf(mk(3, 3, 2.5, 1.5, false))]);
    const nkMap = new Map(ev.wavelengthNm.map((w, i) => [Math.round(w), new Complex(ev.n[i], ev.k[i])]));
    const ctx = contextOf(noisy(clean([{ d: 3, N: wl => nkMap.get(Math.round(wl))! }]), 0.005), {});
    const fit = fitStack(ctx, [oscLayerOf(mk(2.6, 2.7, 2.4, 1.4, true))]);
    const { r } = scan(ctx, fit.layers);
    const inBand = r.points.filter(p => p.ok && p.mse <= r.minMse * 1.3), rg = r.ranges[0];
    check('X2 全波段吸收的薄膜（膜厚與振子一起擬合）：曲線顯示 MSE 幾乎相同的範圍（≥ 3 個掃描點在最低值 1.3 倍內，且含真值 3 nm）', inBand.length >= 3 && !!rg && rg.lo <= 3 && rg.hi >= 3, r.ranges.map(x => describeRange(x, 'nm')).join('；') + `；擬合膜厚 ${f(thicknessOf(fit.layers[0]).value, 3)} nm，最低 MSE ${f(r.minMse, 3)}`);
  }
  // X3 the model sits in another local minimum: the scan finds the lower solution
  {
    const ctx = contextOf(noisy(clean([{ d: 400, N: cauchyN(1.65, 0.0045) }]), SIGMA), {});
    const stuck = fitStack(ctx, [cauchyStart(310)]), good = fitStack(ctx, [cauchyStart(380)]);
    check('X3 前提：從 310 nm 開始擬合會停在另一個局部極小（MSE 遠高於全域最低）', stuck.mse > 20 * good.mse, `局部 ${f(stuck.mse, 2)}（${f(thicknessOf(stuck.layers[0]).value, 1)} nm）、全域 ${f(good.mse, 2)}（${f(thicknessOf(good.layers[0]).value, 1)} nm）`);
    const { t, r } = scan(ctx, stuck.layers);
    check('X3b 找到比目前低 ≥1% 的解，並提出（lower）', !!r.lower && r.lower.mse <= r.currentMse * 0.99, r.lower ? `目前 MSE ${f(r.currentMse, 2)} → ${f(r.lower.mse, 2)}（膜厚 ${f(r.lower.value, 1)} nm）` : '沒有');
    const again = r.lower ? fitStack(ctx, r.lower.layers) : null;
    check('X3c 「改用這個解」的模型把被掃描的參數放回 fit，再擬合會到真值附近', !!again && !!r.lower && uniqTargets(r.lower.layers).some(q => q.key === t.key) && Math.abs(thicknessOf(again.layers[0]).value - 400) < 0.1, again ? `再擬合 ${f(thicknessOf(again.layers[0]).value, 3)} nm，MSE ${f(again.mse, 3)}` : '');
  }
  // X4 the model is untouched: after a full run and after a stop
  {
    const ctx = contextOf(noisy(clean([{ d: 100, N: cauchyN(1.65, 0.0045) }]), SIGMA), {});
    const fit = fitStack(ctx, [cauchyStart(90)]), before = JSON.stringify(fit.layers);
    const { t } = scan(ctx, fit.layers);
    check('X4 完整跑完後，模型與掃描前逐位相同', JSON.stringify(fit.layers) === before);
    let seen = 0, stopped = '';
    try { uniquenessScan(ctx, fit.layers, t, ...defaultScanRange(t), 21, { onProgress: () => { seen++; }, shouldStop: () => seen >= 3 }); } catch (e) { stopped = (e as Error).name; }
    check('X4b 跑到一半停止（丟出 AbortError）後，模型與掃描前逐位相同', stopped === 'AbortError' && JSON.stringify(fit.layers) === before, `停止在第 ${seen} 點後：${stopped}`);
  }
  // X5 nothing else to fit: the scan is the model evaluated at each value
  {
    const ctx = contextOf(noisy(clean([{ d: 100, N: cauchyN(1.65, 0.0045) }]), SIGMA), {});
    const l = newCauchyLayer({ name: '膜', thickness: { value: 101, min: 1, max: 2000, fit: true }, A: 1.65, B: 0.0045 });
    if (l.type !== 'cauchy') throw new Error('x');
    l.params = l.params.map(p => ({ ...p, fit: false }));
    const { r } = scan(ctx, [l]);
    check('X5 沒有其他擬合參數也能掃描；最低點在真值附近', r.points.length >= 21 && r.points.every(p => p.ok && p.others.length === 0) && Math.abs(r.minValue - 100) <= 5.1, `最低點 ${f(r.minValue, 2)} nm，範圍 ${r.ranges.map(x => describeRange(x, 'nm')).join('；')}`);
  }
  // X6 small functions
  {
    const v = scanValues(50, 150, 21, 101.3), t = uniqTargets([cauchyStart(101.3)])[0];
    check('X6 掃描值：21 點加目前的值、已排序；現值剛好在格點上時不重複', v.length === 22 && v.includes(101.3) && scanValues(50, 150, 21, 100).length === 21);
    const mk = (m: number[]): UniqPoint[] => m.map((mse, i) => ({ value: i, mse, ok: true, others: [] }));
    const g = rangesWithin(mk([9, 5, 1.2, 1, 1.25, 4, 1.1, 8]));
    check('X6b 1.3 倍內的範圍：分段列出、貼到掃描邊緣的標示開放', g.ranges.length === 2 && g.ranges[0].lo === 2 && g.ranges[0].hi === 4 && g.ranges[1].lo === 6 && !g.ranges[0].openLow && !g.ranges[1].openHigh, JSON.stringify(g.ranges));
    check('X6c 掃描範圍檢查：超出上下限、反向、點數不合都有說明', !!scanProblem(t, 0.1, 150, 21) && !!scanProblem(t, 150, 50, 21) && !!scanProblem(t, 50, 150, 3) && scanProblem(t, 50, 150, 21) === null);
    const near = scanValues(50, 150, 21, 100.04), mid = scanValues(50, 150, 21, 102.4);
    check('X6d 掃描值與目前值相差小於間隔的 1%：只留目前值那一點', near.length === 21 && near.includes(100.04) && !near.includes(100) && mid.length === 22, `${near.length} 點、${mid.length} 點`);
    const th = (lo: number, hi: number) => ({ lo, hi, openLow: false, openHigh: false });
    check('X6e 膜厚的位數：2 位小數，範圍小於 0.02 nm 時 3 位', describeRange(th(9.7, 10.2), 'nm') === '9.70～10.20 nm' && describeRange(th(9.99293, 9.99294), 'nm') === '9.993～9.993 nm' && thicknessDecimals([th(9.99, 9.99)]) === 3 && thicknessDecimals([th(9.7, 10.2)]) === 2, describeRange(th(9.99293, 9.99294), 'nm'));
  }
  // X7 two layers (Cauchy 10 nm / known metal 5 nm), σ as in T: where the 1.3 × limit falls between two points the crossing is found by bisection
  {
    const nk = table(metal, '金屬表'), truth = clean([{ d: 10, N: cauchyN(1.65, 0.0045) }, { d: 5, N: metal }]);
    const ctx = contextOf(noisy(truth, SIGMA), {});
    const top = newCauchyLayer({ name: '上', thickness: { value: 11, min: 0.5, max: 200, fit: true }, A: 1.6, B: 0.005 });
    const bot = newNkLayer({ name: '金屬', thickness: { value: 6, min: 0.5, max: 200, fit: true }, nk });
    const fit = fitStack(ctx, [top, bot]), before = JSON.stringify(fit.layers);
    const { t, r } = scan(ctx, fit.layers);
    const lim = r.minMse * 1.3, extra = r.points.filter(p => p.refined);
    const edges = r.ranges.flatMap(g => [g.openLow ? null : g.lo, g.openHigh ? null : g.hi].filter((v): v is number => v !== null));
    const rel = edges.map(v => { const p = r.points.find(q => q.value === v)!; return p.mse / lim - 1; });
    console.log(`   X7 範圍 ${r.ranges.map(g => describeRange(g, 'nm')).join('；')}；補算 ${extra.length} 點；兩端 MSE 與門檻的差 ${rel.map(v => f(100 * v, 2) + '%').join('、')}`);
    check('X7 「膜厚」掃描有補算交界的點，且最多每個邊界 6 次', t.role === 'thickness' && extra.length > 0 && extra.length <= 6 * edges.length, `${extra.length} 點，${edges.length} 個邊界`);
    check('X7b 範圍兩端的 MSE 在門檻的 ±1% 內', edges.length > 0 && rel.every(v => Math.abs(v) <= 0.01), rel.map(v => f(100 * v, 2) + '%').join('、'));
    check('X7c 補算的點在圖與 CSV 裡（CSV 列數 ＝ 全部點數 ＋ 表頭）', uniquenessCsv(r).replace(/^\ufeff/, '').trim().split('\r\n').length === r.points.length + 1 && r.points.every((p, i) => i === 0 || p.value > r.points[i - 1].value));
    check('X7d 檢查前後模型逐位相同', JSON.stringify(fit.layers) === before);
    let seen = 0, stopped = '';
    try { uniquenessScan(ctx, fit.layers, t, ...defaultScanRange(t), 21, { onProgress: () => { seen++; }, shouldStop: () => seen >= 24 }); } catch (e) { stopped = (e as Error).name; }
    check('X7e 補算交界的階段也能停止，模型不變', stopped === 'AbortError' && JSON.stringify(fit.layers) === before, `停在第 ${seen} 步：${stopped}`);
  }
}

// ── Y: B-spline ± ──
const wantY = ['Y', 'Y1', 'Y2', 'Y3'].some(want);
if (wantY) {
  const REP_Y = Number(process.env.REPEATS_Y ?? 30), WLY = grid(250, 1600, 5);
  // UV-absorbing film: one Tauc-Lorentz oscillator, gap 3.5 eV (k = 0 above 354 nm)
  const tl = genOscModel('tauc-lorentz', 1), TLX = Float64Array.from([1.3, 0, 8, 0, 70, 4.6, 1.6, 3.5]);
  const tlN: Nfn = wl => { const E = Float64Array.from([HC / wl]), re = new Float64Array(1), im = new Float64Array(1); tl.eval(E, TLX, re, im); return fromEps(re[0], im[0]); };
  const films: [string, string, number, Nfn, number][] = [['Y1', '透明膜 100 nm', 100, cauchyN(1.65, 0.0045), 20261301], ['Y2', '紫外吸收膜 60 nm', 60, tlN, 20261302], ['Y3', '紫外吸收膜 300 nm', 300, tlN, 20261303]];
  for (const [id, name, dTrue, N, sd0] of films) {
    if (!want('Y') && !want(id)) continue;
    seed = sd0;
    const truth = clean([{ d: dTrue, N }], WLY);
    const opts = { layers: [{ kind: 'film' as const, expectedNm: null, tolPct: null, model: 'auto' as const, start: 'auto' as const }] };
    const ds: number[] = [], pms: number[] = [], fixedPms: number[] = [], secs: number[] = [], hit = { n: 0 };
    let none = 0; const t0 = Date.now();
    for (let k = 0; k < REP_Y; k++) {
      const pts = noisy(truth, SIGMA);
      const res = runAutofit(pts, opts, {});
      const e = res.uncertainty?.entries.find(q => q.role === 'thickness');
      if (!e || e.status !== 'ok' || e.pm === undefined || !res.spline) { none++; continue; }
      ds.push(res.thicknessNm); pms.push(e.pm); secs.push(res.uncertainty!.seconds); if (Math.abs(res.thicknessNm - dTrue) <= e.pm) hit.n++;
      // the same data with n and k taken as known: only the thickness moves
      const P = new Problem(pts, { ...DEFAULT_OPTIONS, ...res.options }); P.setShift(res.aoiShiftDeg);
      const sp = res.spline, K = sp.nCoef.length, L = new Layered(P, [{ model: bsplineEpsModel(sp.e0, sp.h, K), dIdx: 0, pOff: 1 }]);
      const x = [res.thicknessNm, ...sp.nCoef, ...sp.kCoef], fixedAll = x.map((v, i) => (i === 0 ? v : v));
      const uf = computeUncertainty({ L, x: fixedAll, lb: x.map((v, i) => (i === 0 ? 0 : v)), ub: x.map((v, i) => (i === 0 ? 1e9 : v)), params: x.map((_, i) => ({ label: i ? 'c' : '膜厚', layer: 0, role: i ? 'param' as const : 'thickness' as const })), mse: res.mse });
      const ef = uf?.entries.find(q => q.role === 'thickness'); if (ef?.pm !== undefined) fixedPms.push(ef.pm);
    }
    const mean = (a: number[]) => a.reduce((q, v) => q + v, 0) / Math.max(1, a.length);
    const sdD = sd(ds), mPm = mean(pms), mFix = mean(fixedPms), ratio = mPm / (1.65 * sdD), bias = mean(ds) - dTrue;
    console.log(`── ${id} ${name}：${ds.length}/${REP_Y} 次有 ±（沒有 ${none}），總時間 ${((Date.now() - t0) / 1000).toFixed(0)} s ──\n   平均 ± ${f(mPm, 4)} nm；膜厚標準差 ${f(sdD, 4)} nm；平均 ± ÷ (1.65 × SD) = ${f(ratio, 3)}\n   涵蓋真值 ${f(100 * hit.n / Math.max(1, ds.length), 1)}%（${hit.n}/${ds.length}）；平均偏差 ${f(bias, 4)} nm（SE ${f(sdD / Math.sqrt(ds.length), 4)}）\n   n/k 當固定值的平均 ± ${f(mFix, 4)} nm（為完整 ± 的 ${f(mFix / mPm, 3)} 倍）；± 計算平均 ${f(1000 * mean(secs), 0)} ms`);
    check(`${id} 每次擬合都有膜厚 ±`, none === 0, `${none} 次沒有`);
    check(`${id} 平均 ± ÷ (1.65 × SD) 在 0.75–1.25`, ratio >= 0.75 && ratio <= 1.25, f(ratio, 3));
    check(`${id} n/k 當固定值算出的 ± 明顯較小（< 完整 ± 的 0.8 倍）`, mFix < 0.8 * mPm, `${f(mFix / mPm, 3)} 倍`);
  }
}

console.log(failures ? `\n${failures} 項失敗` : '\n全部通過');
process.exit(failures ? 1 : 0);
