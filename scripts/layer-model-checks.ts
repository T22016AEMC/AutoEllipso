/**
 * Checks of the main page's layer models (src/autofit/target.ts, layers with a `model`), on synthetic films only:
 *
 * A  a layer of model 自動 / Gaussian with start 自動 gives the numbers of the old-style call, bit for bit
 * K  B-spline with Kramers–Kronig on: thickness, MSE, and the KK relation holds by construction
 * U  start 使用我的設定: the written-back table fitted again does not get worse; a parameter whose switch is off does not move;
 *    a bound below the optimum is reached and reported with the parameter's name; nothing leaves its bounds
 * M  Cauchy, Sellmeier, Drude with the user's table recover the thickness of synthetic films
 * S  a transparent layer over an oscillator layer: the oscillator layer gets its oscillators from several starts
 *
 *   npx tsx scripts/layer-model-checks.ts
 */
import { registryTable } from '../src/autofit/layerModels';
import { runAutofit } from '../src/autofit/target';
import type { AutofitResult, LayerSpec, ModelKey, ParamSpec, PsiDeltaPoint } from '../src/autofit/types';
import { modelRegistry } from '../src/modelRegistry/registry';
import { Complex } from '../src/optics/complex';
import { getSiliconOpticalConstants } from '../src/optics/materials';
import { solveEllipsometryTMM } from '../src/solver/transferMatrix';

const rows: { id: string; ok: boolean }[] = [];
const check = (id: string, ok: boolean, detail: string) => { rows.push({ id, ok }); console.log(`${ok ? 'pass  ' : 'FAIL  '} ${id.padEnd(28)} ${detail}`); };
const f = (v: number, d = 3) => v.toFixed(d);
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5) * 2;
const L = (model: ModelKey, extra: Partial<LayerSpec> = {}): LayerSpec => ({ kind: 'film', model, start: 'auto', expectedNm: null, tolPct: null, ...extra });

/** Drude + 3 Lorentz absorber written out here (not taken from src): ε = x0 − x1/(E² + iE·x2) + Σ a·w0²/(w0² − E² − iE·g). */
const X = [1.0, 30, 2.5, 8, 1.5, 1.5, 4, 4, 2.5, 1, 7, 3];
const absorber = (wl: number): Complex => {
  const E = 1239.841984 / wl; let re = X[0], im = 0;
  const dd = E ** 4 + E * E * X[2] * X[2]; re -= X[1] * E * E / dd; im += X[1] * E * X[2] / dd;
  for (let i = 0; i < 3; i++) { const a = X[3 + 3 * i], w0 = X[4 + 3 * i], g = X[5 + 3 * i], dr = w0 * w0 - E * E, di = E * g, d2 = dr * dr + di * di; re += a * w0 * w0 * dr / d2; im += a * w0 * w0 * di / d2; }
  const m = Math.hypot(re, im); return new Complex(Math.sqrt((m + re) / 2), Math.sqrt(Math.max(0, (m - re) / 2)));
};
const cauchy = (A: number, B: number) => (wl: number) => new Complex(A + B * (1000 / wl) ** 2, 0);
const regN = (id: string, params: Record<string, number>) => (wl: number) => { const o = modelRegistry.get(id)!.calculate(wl, params); return new Complex(o.n, o.k); };
function synth(layers: { d: number; N: (wl: number) => Complex }[], wls: number[] = Array.from({ length: 190 }, (_, i) => 250 + 4 * i), noise = 0.02): PsiDeltaPoint[] {
  const pts: PsiDeltaPoint[] = [];
  for (const aoi of [65, 70, 75]) for (const wl of wls) {
    const si = getSiliconOpticalConstants(wl);
    const r = solveEllipsometryTMM(new Complex(1, 0), layers.map((l, i) => ({ thicknessNm: l.d, N: l.N(wl), name: `l${i}` })), new Complex(si.n, si.k), wl, aoi);
    pts.push({ wavelengthNm: wl, aoiDeg: aoi, psiDeg: r.psiDeg + noise * rnd(), deltaDeg: ((r.deltaDeg % 360) + 360) % 360 + 2 * noise * rnd() });
  }
  return pts;
}
const tbl = (key: 'cauchy' | 'sellmeier' | 'drude', over: Record<string, Partial<ParamSpec>>): ParamSpec[] => registryTable(key).map(p => ({ ...p, ...(over[p.id] ?? {}) }));
const userLayer = (model: ModelKey, d: number, lo: number, hi: number, params: ParamSpec[], fit = true): LayerSpec => L(model, { start: 'user', thickness: { value: d, min: lo, max: hi, fit }, params });
const num = (r: AutofitResult) => JSON.stringify({ d: r.thicknessNm, mse: r.mse, n: r.n, k: r.k, peaks: r.peaks, points: r.points, spline: r.spline, cauchy: r.cauchy });

// a film with an absorption band and a transparent tail (registry Gaussian formula, evaluated here independently of the engine's Gen-Osc)
const band = regN('gaussian', { eps_inf: 2.8, A: 2.5, E0: 4.8, sigma: 0.5 });
const film = synth([{ d: 60, N: band }]);

// A
{
  const a = runAutofit(film, {}), b = runAutofit(film, { layers: [L('auto')] });
  check('A-auto-same-as-old', num(a) === num(b), `d ${f(a.thicknessNm)} MSE ${f(a.mse)}`);
  const c = runAutofit(film, { targetModel: 'genosc', genosc: { kind: 'gaussian', count: 2 } }), d = runAutofit(film, { layers: [L('gaussian', { oscCount: 2 })] });
  check('A-gaussian-same-as-old', num(c) === num(d), `2 個振子 d ${f(d.thicknessNm)} MSE ${f(d.mse)}`);
}
// K
{
  const r = runAutofit(film, { layers: [L('auto')], kkSpline: true });
  const tried = r.kkSpline?.tried ?? [];
  check('K-kk-spline', Math.abs(r.thicknessNm / 60 - 1) < 0.03 && tried.length === 4 && r.mse === Math.min(...tried.map(t => t.mse)) && r.warnings.every(w => w.code !== 'kk'),
    `d ${f(r.thicknessNm)} MSE ${f(r.mse)}；節點 ${tried.map(t => `${t.nodeSpacingEv}:${f(t.mse, 2)}`).join(' ')}`);
  const g = runAutofit(film, { layers: [L('auto')], kkSpline: true, nodeSpacingEv: 0.07 });
  check('K-given-spacing', g.kkSpline?.tried.length === 1 && g.kkSpline.chosenEv === 0.07 && g.settings?.nodeSpacingEv === 0.07, `只試 0.07 eV：MSE ${f(g.mse)}`);
}
// U
{
  const auto = runAutofit(film, { layers: [L('gaussian', { oscCount: 2 })] }), fit = auto.layerFits![0];
  const user = (params: ParamSpec[], t = { value: fit.thicknessNm, min: fit.thicknessRange[0], max: fit.thicknessRange[1], fit: true }): LayerSpec => L('gaussian', { start: 'user', thickness: t, params });
  const r1 = runAutofit(film, { layers: [user(fit.params)] });
  check('U-writeback-refit', r1.mse <= auto.mse && Math.abs(r1.thicknessNm - auto.thicknessNm) < 0.01, `MSE ${f(auto.mse, 6)} → ${f(r1.mse, 6)}；d ${f(auto.thicknessNm, 5)} → ${f(r1.thicknessNm, 5)}`);
  const p2 = fit.params.map(p => ({ ...p })); p2.find(p => p.id === 'E2')!.fit = false;
  const r2 = runAutofit(film, { layers: [user(p2)] });
  check('U-fit-off-not-moved', r2.layerFits![0].params.find(p => p.id === 'E2')!.value === p2.find(p => p.id === 'E2')!.value, `E2 ${p2.find(p => p.id === 'E2')!.value}`);
  const lim = auto.thicknessNm - 2, r3 = runAutofit(film, { layers: [user(fit.params, { value: lim - 1, min: 20, max: lim, fit: true })] });
  check('U-thickness-upper', Math.abs(r3.thicknessNm - lim) < 1e-6 && r3.warnings.some(w => w.code === 'bound') && r3.thicknessRange?.atBound === true, `上限 ${f(lim)} → ${f(r3.thicknessNm, 6)}`);
  const p3 = fit.params.map(p => ({ ...p })), a1 = p3.find(p => p.id === 'A1')!; a1.max = a1.value * 0.8; a1.value = a1.max * 0.9;
  const r4 = runAutofit(film, { layers: [user(p3)] }), q = r4.layerFits![0].params;
  check('U-param-upper', Math.abs(q.find(p => p.id === 'A1')!.value - a1.max) < 1e-9 && r4.warnings.some(w => w.code === 'bound' && w.message.includes('振子 1 振幅')) && q.every(p => p.value >= p.min && p.value <= p.max), `A1 上限 ${f(a1.max, 4)}`);
}
// M
{
  const cases: { id: string; key: 'cauchy' | 'sellmeier' | 'drude'; d: number; start: number; N: (wl: number) => Complex; over: Record<string, Partial<ParamSpec>>; range: [number, number]; lim: number }[] = [
    { id: 'M-cauchy-100', key: 'cauchy', d: 100, start: 108, N: regN('cauchy', { A: 1.46, B: 0.0035, C: 0.0001, k0: 0 }), over: { A: { value: 1.5 }, B: { value: 0.005 }, C: { fit: false }, k0: { fit: false } }, range: [50, 150], lim: 1 },
    { id: 'M-cauchy-500', key: 'cauchy', d: 500, start: 520, N: regN('cauchy', { A: 1.46, B: 0.0035, C: 0.0001, k0: 0 }), over: { A: { value: 1.5 }, B: { value: 0.005 }, C: { fit: false }, k0: { fit: false } }, range: [250, 750], lim: 1 },
    { id: 'M-sellmeier-100', key: 'sellmeier', d: 100, start: 108, N: regN('sellmeier', { B1: 0.696, C1: 0.0046, B2: 0.407, C2: 0.0135 }), over: { B1: { value: 0.6 }, C1: { fit: false }, B2: { fit: false }, C2: { fit: false } }, range: [50, 150], lim: 1 },
    { id: 'M-sellmeier-500', key: 'sellmeier', d: 500, start: 520, N: regN('sellmeier', { B1: 0.696, C1: 0.0046, B2: 0.407, C2: 0.0135 }), over: { B1: { value: 0.6 }, C1: { fit: false }, B2: { fit: false }, C2: { fit: false } }, range: [250, 750], lim: 1 },
    { id: 'M-drude-30', key: 'drude', d: 30, start: 34, N: regN('drude', { eps_inf: 3.5, wp: 6, gamma: 0.3 }), over: { eps_inf: { fit: false }, wp: { value: 5 }, gamma: { value: 0.4 } }, range: [10, 80], lim: 5 },
  ];
  for (const c of cases) {
    const r = runAutofit(synth([{ d: c.d, N: c.N }]), { layers: [userLayer(c.key, c.start, c.range[0], c.range[1], tbl(c.key, c.over))] });
    const err = (r.thicknessNm / c.d - 1) * 100;
    check(c.id, Math.abs(err) <= c.lim, `真值 ${c.d} nm → ${f(r.thicknessNm, 4)}（${f(err, 3)}%）MSE ${f(r.mse)}`);
  }
}
// S
{
  const pts = synth([{ d: 10, N: cauchy(1.65, 0.005) }, { d: 40, N: absorber }]);
  const top = L('cauchy', { name: 'top', expectedNm: 10, rangeNm: [10, 10], params: [{ id: 'A', value: 1.65, min: 1, max: 3.5, fit: false }, { id: 'B', value: 0.005, min: -0.05, max: 0.1, fit: false }, { id: 'C', value: 0, min: -0.01, max: 0.05, fit: false }, { id: 'k0', value: 0, min: 0, max: 0.5, fit: false }] });
  const r = runAutofit(pts, { layers: [top, L('gaussian')] }), s = r.stack!;
  const d2 = s.solutions[0].layers[1].thicknessNm;
  check('S-oscillator-layer', Math.abs(d2 / 40 - 1) <= 0.08 && !!s.oscLayer && s.oscLayer.starts >= 1 && s.solutions[0].layers[1].fit?.oscCount === s.oscLayer.count, `下層 ${f(d2)} nm（真值 40）${s.oscLayer?.count} 個振子 MSE ${f(r.mse)}；起點 ${s.oscLayer?.starts}`);
  const two = [L('gaussian'), L('lorentz')];
  let msg = ''; try { runAutofit(pts, { layers: two }); } catch (e) { msg = (e as Error).message; }
  check('S-two-free-absorbers-refused', msg.startsWith('最多只能有一層「有吸收」'), msg.slice(0, 40));
}
const bad = rows.filter(r => !r.ok);
console.log(`\n${rows.length} checks: ${rows.length - bad.length} pass${bad.length ? ', FAIL: ' + bad.map(r => r.id).join(', ') : ''}`);
if (bad.length) process.exitCode = 1;
