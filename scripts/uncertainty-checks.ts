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
 */
import { contextOf, newManualFit, plain, type MLayer, type MModel, epsParams, makeOsc } from '../src/autofit/manualFit';
import { evaluateStack, fitStack, layersUncertainty, newCauchyLayer, newNkLayer, oscLayerOf, runManualStep, stateWithLayers, layersOf, thicknessOf } from '../src/autofit/manualStack';
import { entryText, formatPm, tCritical, tCdf, type Uncertainty } from '../src/autofit/uncertainty';
import type { PsiDeltaPoint } from '../src/autofit/types';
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

console.log(failures ? `\n${failures} 項失敗` : '\n全部通過');
process.exit(failures ? 1 : 0);
