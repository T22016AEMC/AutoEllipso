/**
 * Checks of the manual model with several layers (src/autofit/manualStack.ts), on synthetic films only. The data are made here with the
 * shared transfer-matrix solver (independent of the manual engine) and, where the checks say so, with noise.
 *
 *   npx tsx scripts/manual-multilayer-checks.ts [A B C D E F G H]       (default: all)
 *
 * A  single oscillator layer: evaluate / fit / result are manualFit.ts's, bit for bit (the single-layer numbers do not change)
 * B  top Cauchy over a known-n/k metal table on Si, 250–1600 nm, 65/70/75°, noise: thicknesses 10/5, 9/6, 30/8 nm from a start 30 % off
 * C  three layers Cauchy / oscillator / Cauchy, only the three thicknesses released: error ≤ 0.2 nm
 * D  an oscillator layer that mixes Gaussian and Lorentz in a two-layer model: fits; 還原 puts back the layers before the fit bit for bit
 * E  model file version 2 and project file: save → open gives the same layers (bit for bit) and MSE; a version 1 file opens as one layer
 * F  list editing: add above / up / down / duplicate / delete / change type leave the old list untouched and give the expected lists
 * G  two absorbing layers with the fit released: the hint condition; known n/k outside the data's wavelengths is reported
 * H  from the auto page: Cauchy + Gaussian, Cauchy + known n/k, Cauchy + 自動 (Drude + 3 Lorentz): MSE and Ψ/Δ equal after import; refusals name the layer
 */
import { readFileSync } from 'node:fs';
import { runAutofit } from '../src/autofit/target';
import { contextOf, evaluate, fitFinal, modelToFileText, newManualFit, plain, resultOf, type MLayer, type MModel, type MNkLayer } from '../src/autofit/manualFit';
import {
  addLayerAbove, deleteLayer, duplicateLayer, ensureLayers, evaluateStack, evaluateStackState, fitStack, freeCount, layerAbsorbs, layersBlocked, layersFromAuto, layersOf, layersToFileText, moveLayer,
  multiAbsorbing, newCauchyLayer, newNkLayer, newOscLayer, nkRanges, oscLayerOf, parseLayersFile, restoreOf, resultOfStack, retypeLayer, runManualStep, stateWithLayers, summarizeStack, thicknessOf, withLayers,
} from '../src/autofit/manualStack';
import { makeOsc, epsParams, modelOf, pack } from '../src/autofit/manualFit';
import { exportProjectJson, importProjectJson } from '../src/data/export';
import { createBlankProject } from '../src/data/defaultProjects';
import { nkCsv, psiDeltaCsv, summaryText } from '../src/autofit/exports';
import type { LayerSpec, ModelKey, PsiDeltaPoint } from '../src/autofit/types';
import { Complex } from '../src/optics/complex';
import { getSiliconOpticalConstants } from '../src/optics/materials';
import { solveEllipsometryTMM } from '../src/solver/transferMatrix';
void readFileSync;

/** exportProjectJson downloads in the browser: capture the file it would save. */
async function saveProject(project: Parameters<typeof exportProjectJson>[0]): Promise<string> {
  const blobs: Blob[] = [];
  (globalThis as any).document = { createElement: () => ({ click() {} }), body: { appendChild() {}, removeChild() {} } };
  URL.createObjectURL = (b: Blob | MediaSource) => { blobs.push(b as Blob); return 'blob:x'; };
  exportProjectJson(project);
  return blobs[0].text();
}
const want = (s: string) => process.argv.length <= 2 || process.argv.slice(2).includes(s);
let failures = 0;
const check = (name: string, ok: boolean, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`); };
const same = (a: ArrayLike<number>, b: ArrayLike<number>) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false; return true; };
const f = (v: number, d = 3) => v.toFixed(d);

// ── synthetic data ──
let seed = 20261228;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
const HC = 1239.841984;
type Nfn = (wl: number) => Complex;
const cauchyN = (A: number, B: number): Nfn => wl => new Complex(A + B * (1000 / wl) ** 2, 0);
const fromEps = (re: number, im: number) => { const m = Math.hypot(re, im); return new Complex(Math.sqrt((m + re) / 2), Math.sqrt(Math.max(0, (m - re) / 2))); };
/** A Drude metal written out here: ε = ε∞ − ωp² / (E² + iΓE). */
const metal: Nfn = wl => { const E = HC / wl, d = E ** 4 + E * E * 0.12 * 0.12; return fromEps(1.5 - 70 * E * E / d, 70 * E * 0.12 / d); };
function synth(layers: { d: number; N: Nfn }[], wls: number[], aois: number[], noisePsi: number, noiseDelta: number): PsiDeltaPoint[] {
  const pts: PsiDeltaPoint[] = [];
  for (const aoi of aois) for (const wl of wls) {
    const si = getSiliconOpticalConstants(wl);
    const r = solveEllipsometryTMM(new Complex(1, 0), layers.map((l, i) => ({ thicknessNm: l.d, N: l.N(wl), name: `l${i}` })), new Complex(si.n, si.k), wl, aoi);
    pts.push({ wavelengthNm: wl, aoiDeg: aoi, psiDeg: r.psiDeg + noisePsi * gauss(), deltaDeg: ((r.deltaDeg % 360) + 360) % 360 + noiseDelta * gauss() });
  }
  return pts;
}
const grid = (a: number, b: number, step: number) => Array.from({ length: Math.floor((b - a) / step) + 1 }, (_, i) => a + i * step);
const table = (N: Nfn, name: string): MNkLayer['nk'] => { const w = grid(200, 1700, 2); return { name, wavelengthNm: w, n: w.map(x => N(x).re), k: w.map(x => N(x).im) }; };
const WL = grid(250, 1600, 10), AOIS = [65, 70, 75];
const ctxOf = (pts: PsiDeltaPoint[]) => contextOf(pts, {});
const thicknessFixed = (layer: MLayer): MLayer => (layer.type === 'osc' ? { ...layer, model: { ...layer.model, thickness: { ...layer.model.thickness, fit: false } } } : { ...layer, thickness: { ...layer.thickness, fit: false } });

// ── A ──
if (want('A')) {
  console.log('── A: a single oscillator layer is the single-layer manual fit ──');
  const model: MModel = { eps: epsParams([2.1, 40, 11, 0.02], 6.2, 'single'), oscs: [makeOsc('gaussian', 6.2, 'single', [1.4, 4.6, 0.7]), makeOsc('lorentz', 6.2, 'single', [1.1, 3.1, 0.5])], thickness: { value: 60, min: 30, max: 120, fit: true }, variant: 'single' };
  const pts = synth([{ d: 66, N: wl => { const E = HC / wl; return fromEps(2.4 + 0.5 * Math.exp(-(((E - 4.6) / 0.7) ** 2)), 0.6 * Math.exp(-(((E - 4.6) / 0.7) ** 2))); } }], WL, AOIS, 0.02, 0.05);
  const ctx = ctxOf(pts), one = oscLayerOf(model);
  const e1 = evaluate(ctx, model), e2 = evaluateStack(ctx, [one]);
  check('A1 evaluate: MSE, n, k, Ψ/Δ points identical', Object.is(e1.mse, e2.mse) && same(e1.n, e2.n) && same(e1.k, e2.k) && same(e1.points.map(p => p.psiCalc), e2.points.map(p => p.psiCalc)) && same(e1.points.map(p => p.deltaCalc), e2.points.map(p => p.deltaCalc)), `MSE ${e1.mse}`);
  const g1 = fitFinal(ctx, model), g2 = fitStack(ctx, [one]), m2 = (g2.layers[0] as { model: MModel }).model;
  check('A2 fit: every parameter and the MSE identical', Object.is(g1.mse, g2.mse) && JSON.stringify(g1.model) === JSON.stringify(m2), `MSE ${g1.mse}`);
  const r1 = resultOf(ctx, null, g1.model), r2 = resultOfStack(ctx, null, g2.layers);
  check('A3 result: n/k CSV, Ψ/Δ CSV and summary identical', nkCsv(r1) === nkCsv(r2) && psiDeltaCsv(r1) === psiDeltaCsv(r2) && summaryText(r1, { fileName: 'x' }) === summaryText(r2, { fileName: 'x' }));
  const st = ensureLayers({ ...newManualFit(), model, done: {}, sig: {} });
  const stepped = runManualStep({ op: 'final', points: pts, options: {}, state: plain(st) });
  check('A4 runManualStep (layers) = fitFinal', JSON.stringify(layersOf(stepped)[0]) === JSON.stringify(g2.layers[0]) && stepped.fitted === true && !!restoreOf(stepped));
}

// ── B ──
if (want('B')) {
  console.log('── B: Cauchy over a known-n/k metal on Si, one press of 擬合 from a start 30 % off ──');
  const nkMetal = table(metal, '金屬表');
  for (const [dTop, dBot] of [[10, 5], [9, 6], [30, 8]]) {
    seed = 1000 + dTop * 7 + dBot;
    const pts = synth([{ d: dTop, N: cauchyN(1.65, 0.0045) }, { d: dBot, N: metal }], WL, AOIS, 0.02, 0.05);
    const top = newCauchyLayer({ name: '上層', thickness: { value: dTop * 1.3, min: 1, max: 200, fit: true }, A: 1.60, B: 0.005 });
    const bot = newNkLayer({ name: '金屬', thickness: { value: dBot * 1.3, min: 1, max: 200, fit: true }, nk: nkMetal });
    const ctx = ctxOf(pts), t0 = Date.now();
    const r = fitStack(ctx, [top, bot]);
    const d1 = thicknessOf(r.layers[0]).value, d2 = thicknessOf(r.layers[1]).value, e1 = Math.abs(d1 - dTop), e2 = Math.abs(d2 - dBot);
    const A = r.layers[0].type === 'cauchy' ? r.layers[0].params[0].value : NaN, B = r.layers[0].type === 'cauchy' ? r.layers[0].params[1].value : NaN;
    check(`B ${dTop}/${dBot} nm: errors ≤ 0.1 nm and MSE ≤ 1.0`, e1 <= 0.1 && e2 <= 0.1 && r.mse <= 1.0, `fit ${f(d1, 3)} / ${f(d2, 3)} nm (error ${f(e1, 3)} / ${f(e2, 3)}), A ${f(A, 4)} B ${f(B, 5)}, MSE ${f(r.mse, 3)}, ${Date.now() - t0} ms`);
  }
}

// ── C ──
if (want('C')) {
  console.log('── C: three layers Cauchy / oscillator / Cauchy, only the three thicknesses released ──');
  seed = 77;
  // the oscillator layer of the data: one Gaussian band (A, E, FWHM) on ε∞, its ε from the dispersion model (the stack itself is the independent solver's)
  const model: MModel = { eps: epsParams([2.6, 0, 11, 0], 6.2, 'single'), oscs: [makeOsc('gaussian', 6.2, 'single', [0.8, 4.2, 0.6 * 2 * Math.sqrt(Math.log(2))])], thickness: { value: 42, min: 1, max: 300, fit: false }, variant: 'single' };
  const oscEps = modelOf(model), pk = pack(model);
  const oscN: Nfn = wl => { const re = new Float64Array(1), im = new Float64Array(1); oscEps.eval([HC / wl], pk.x.slice(1), re, im); return fromEps(re[0], im[0]); };
  const truth = [{ d: 85, N: cauchyN(1.46, 0.0036) }, { d: 42, N: oscN }, { d: 120, N: cauchyN(1.9, 0.01) }];
  const pts = synth(truth, WL, AOIS, 0.02, 0.05);
  // all the other parameters are held at their true values; only the three thicknesses are released
  const fix = (m: MModel): MModel => ({ ...m, eps: m.eps.map(p => ({ ...p, fit: false })), oscs: m.oscs.map(o => ({ ...o, params: o.params.map(p => ({ ...p, fit: false })) })) });
  const c1 = newCauchyLayer({ name: '上', thickness: { value: 85 * 1.2, min: 1, max: 300, fit: true }, A: 1.46, B: 0.0036 }), c3 = newCauchyLayer({ name: '下', thickness: { value: 120 * 1.2, min: 1, max: 400, fit: true }, A: 1.9, B: 0.01 });
  const mid = oscLayerOf({ ...fix(model), thickness: { value: 42 * 1.2, min: 1, max: 300, fit: true } }, '中', 'mid');
  const fixP = (l: MLayer): MLayer => (l.type === 'cauchy' ? { ...l, params: l.params.map(p => ({ ...p, fit: false })) } : l);
  const ctx = ctxOf(pts), t0 = Date.now();
  const r = fitStack(ctx, [fixP(c1), mid, fixP(c3)]);
  const d = r.layers.map(l => thicknessOf(l).value), err = [85, 42, 120].map((t, i) => Math.abs(d[i] - t));
  check('C three thicknesses within 0.2 nm', freeCount([fixP(c1), mid, fixP(c3)]) === 3 && err.every(e => e <= 0.2), `fit ${d.map(v => f(v, 3)).join(' / ')} nm, error ${err.map(v => f(v, 3)).join(' / ')}, MSE ${f(r.mse, 3)}, free ${freeCount([fixP(c1), mid, fixP(c3)])}, ${Date.now() - t0} ms`);
}

// ── D ──
if (want('D')) {
  console.log('── D: mixed Gaussian + Lorentz oscillator layer under a Cauchy; 還原 ──');
  seed = 5;
  const band: Nfn = wl => { const E = HC / wl; return fromEps(2.9 + 0.7 * Math.exp(-(((E - 4.5) / 0.7) ** 2)), 0.8 * Math.exp(-(((E - 4.5) / 0.7) ** 2))); };
  const pts = synth([{ d: 40, N: cauchyN(1.5, 0.004) }, { d: 55, N: band }], WL, AOIS, 0.02, 0.05);
  const mixed: MModel = { eps: epsParams([2.6, 20, 11, 0.01], 6.2, 'single'), oscs: [makeOsc('gaussian', 6.2, 'single', [0.9, 4.4, 0.8]), makeOsc('lorentz', 6.2, 'single', [0.6, 3.6, 0.6])], thickness: { value: 60, min: 5, max: 200, fit: true }, variant: 'single' };
  const layers: MLayer[] = [newCauchyLayer({ name: '上', thickness: { value: 45, min: 1, max: 200, fit: true } }), oscLayerOf(mixed, '混合', 'mix')];
  const ctx = ctxOf(pts), before = evaluateStack(ctx, layers).mse;
  const st = stateWithLayers(undefined, layers, 'edited', newManualFit());
  const out = runManualStep({ op: 'final', points: pts, options: {}, state: plain(st) });
  const fitted = layersOf(out), after = evaluateStack(ctx, fitted).mse, back = restoreOf(out);
  check('D1 fit lowers the MSE', after < before, `MSE ${f(before, 2)} → ${f(after, 3)}, d ${fitted.map(l => f(thicknessOf(l).value, 2)).join(' / ')} nm`);
  check('D2 還原 gives the layers before the fit, bit for bit', !!back && JSON.stringify(back) === JSON.stringify(layers) && Object.is(evaluateStack(ctx, back!).mse, before));
  check('D3 the oscillator layer keeps both terms', fitted[1].type === 'osc' && fitted[1].model.oscs.map(o => o.type).join() === 'gaussian,lorentz');
}

// ── E ──
if (want('E')) {
  console.log('── E: model file version 2, project file, version 1 file ──');
  seed = 9;
  const pts = synth([{ d: 30, N: cauchyN(1.6, 0.005) }, { d: 8, N: metal }], WL, AOIS, 0.02, 0.05);
  const layers: MLayer[] = [newCauchyLayer({ name: '上', thickness: { value: 28, min: 1, max: 100, fit: true }, A: 1.58, B: 0.004 }), newNkLayer({ name: '金屬', thickness: { value: 9, min: 1, max: 50, fit: true }, nk: table(metal, '金屬表') })];
  const ctx = ctxOf(pts), mse0 = evaluateStack(ctx, layers).mse;
  const text = layersToFileText(layers), back = parseLayersFile(text);
  check('E1 model file v2: layers bit-identical (n/k table included) and MSE equal', !!back.layers && JSON.stringify(back.layers) === JSON.stringify(layers) && Object.is(evaluateStack(ctx, back.layers!).mse, mse0) && JSON.parse(text).version === 2, `MSE ${f(mse0, 4)}`);
  check('E2 a model file with 3 layers is accepted, 4 layers and a damaged file are refused with a reason', parseLayersFile(layersToFileText([...layers, newCauchyLayer()])).layers?.length === 3 && !!parseLayersFile(JSON.stringify({ format: 'autoellipso-model', version: 2, layers: [...layers, newCauchyLayer(), newCauchyLayer()] })).error && !!parseLayersFile('{').error && !!parseLayersFile(JSON.stringify({ format: 'autoellipso-model', version: 2, layers: [{ type: 'cauchy' }] })).error);
  const project = { ...createBlankProject(), manualFit: stateWithLayers(undefined, layers, 'edited', newManualFit()) };
  const re = importProjectJson(await saveProject(project));
  const got = layersOf(re.manualFit);
  check('E3 project file: layers bit-identical and MSE equal', JSON.stringify(got) === JSON.stringify(layers) && Object.is(evaluateStack(ctx, got).mse, mse0));
  // version 1 file (one oscillator table) and an old state that has `model` only
  const model: MModel = { eps: epsParams([2.1, 40, 11, 0.02], 6.2, 'single'), oscs: [makeOsc('gaussian', 6.2, 'single', [1.4, 4.6, 0.7])], thickness: { value: 38, min: 10, max: 80, fit: true }, variant: 'single' };
  const v1 = parseLayersFile(modelToFileText(model));
  check('E4 version 1 model file opens as one layer, MSE unchanged', !!v1.layers && v1.layers.length === 1 && Object.is(evaluateStack(ctx, v1.layers!).mse, evaluate(ctx, model).mse));
  const old = { ...newManualFit(), model, candidates: [{ id: 'c1', name: '舊候選', stage: 4, snapshot: { model, fitted: true } }] };
  const reOld = importProjectJson(await saveProject({ ...createBlankProject(), manualFit: old }));
  check('E5 an old project (model only, old candidate) opens as one layer, MSE unchanged', layersOf(reOld.manualFit).length === 1 && Object.is(evaluateStack(ctx, layersOf(reOld.manualFit)).mse, evaluate(ctx, model).mse) && reOld.manualFit!.candidates.length === 1);
  const stateWithCand = { ...stateWithLayers(undefined, layers, 'edited', newManualFit()), candidates: [{ id: 'c2', name: '兩層', stage: 4, snapshot: { model: null, layers, fitted: false } }] };
  const reC = importProjectJson(await saveProject({ ...createBlankProject(), manualFit: stateWithCand }));
  check('E6 a multi-layer candidate survives save → open', reC.manualFit?.candidates.length === 1 && JSON.stringify(reC.manualFit!.candidates[0].snapshot.layers) === JSON.stringify(layers));
  const s = summarizeStack(ctx, layers);
  check('E7 candidate summary lists each layer, the total and the MSE', s.thicknessesNm.length === 2 && Math.abs(s.totalNm - 37) < 1e-12 && Object.is(s.mse, mse0), `${s.thicknessesNm.join(' / ')} nm, total ${s.totalNm}, MSE ${f(s.mse, 3)}`);
  const ev = evaluateStackState(pts, {}, stateWithLayers(undefined, layers, 'edited', newManualFit()))!;
  const csv = nkCsv(ev.result);
  check('E8 downloads use the auto page\'s multi-layer formats', csv.split('\r\n')[0].startsWith('Wavelength (nm),n layer 1 上,k layer 1 上,n layer 2 金屬,k layer 2 金屬') && psiDeltaCsv(ev.result).startsWith('Wavelength (nm),AOI (deg)') && /第 1 層/.test(summaryText(ev.result, { fileName: 'x' })) && /第 2 層 金屬/.test(summaryText(ev.result, { fileName: 'x' })));
}

// ── F ──
if (want('F')) {
  console.log('── F: list editing ──');
  const a = newCauchyLayer({ name: 'a' }), b = newNkLayer({ name: 'b' }), c = newOscLayer(6.2, { name: 'c' });
  const base: MLayer[] = [a, b], snap = JSON.stringify(base);
  const added = addLayerAbove(base, 1);
  check('F1 add above the selected layer: new Cauchy 50 nm, A 1.5, B 0.005, old list untouched', added.length === 3 && added[1].type === 'cauchy' && thicknessOf(added[1]).value === 50 && added[1].type === 'cauchy' && added[1].params[0].value === 1.5 && added[1].params[1].value === 0.005 && added[0] === a && added[2] === b && JSON.stringify(base) === snap);
  let threw = false; try { addLayerAbove([a, b, c], 0); } catch { threw = true; }
  check('F2 a fourth layer is refused; the last layer cannot be deleted', threw && (() => { try { deleteLayer([a], 0); return false; } catch { return true; } })());
  check('F3 up / down / duplicate / delete', moveLayer([a, b, c], 2, -1).map(l => l.name).join() === 'a,c,b' && moveLayer([a, b, c], 0, -1)[0] === a && duplicateLayer([a, b], 0).map(l => l.name).join() === 'a,a 複本,b' && new Set(duplicateLayer([a, b], 0).map(l => l.id)).size === 3 && deleteLayer([a, b, c], 1).map(l => l.name).join() === 'a,c');
  const t = retypeLayer(a, 'osc', 6.2), u = retypeLayer(t, 'cauchy', 6.2), n = retypeLayer(a, 'nk', 6.2);
  check('F4 type change keeps id and thickness, drops the old parameters', t.type === 'osc' && t.id === a.id && thicknessOf(t).value === 50 && u.type === 'cauchy' && u.params[0].value === 1.5 && n.type === 'nk' && n.nk.wavelengthNm.length === 0 && JSON.stringify(a) === JSON.stringify(newCauchyLayerLike(a)));
  check('F5 an n/k layer without a file blocks the calculation with a reason', (layersBlocked([n]) ?? '').includes('n/k'));
}
function newCauchyLayerLike(l: MLayer) { return JSON.parse(JSON.stringify(l)); }

// ── G ──
if (want('G')) {
  console.log('── G: hint for two absorbing layers, known n/k coverage, nothing to fit ──');
  const o1 = newOscLayer(6.2, { name: 'o1' }), o2 = newOscLayer(6.2, { name: 'o2' }), cy = newCauchyLayer({ name: 'c' });
  check('G1 two oscillator layers with the fit released → hint', multiAbsorbing([o1, o2]) && layerAbsorbs(o1) && !layerAbsorbs(cy) && !multiAbsorbing([cy, o1]));
  const fixedO = thicknessFixed(o2);
  const lockAll = (l: MLayer): MLayer => (l.type === 'osc' ? { ...l, model: { ...l.model, eps: l.model.eps.map(p => ({ ...p, fit: false })), oscs: l.model.oscs.map(o => ({ ...o, params: o.params.map(p => ({ ...p, fit: false })) })) } } : l);
  check('G2 one of the two locked (thickness and parameters) → no hint', !multiAbsorbing([o1, lockAll(fixedO)]));
  check('G3 nothing set to fit → 0 free parameters', freeCount([lockAll(thicknessFixed(o1))]) === 0 && freeCount([cy]) === 3);
  const short = newNkLayer({ name: 'x', nk: { name: 'x', wavelengthNm: [400, 800], n: [2, 2], k: [0, 0] } });
  const rg = nkRanges([cy, short]);
  check('G4 known n/k range is listed with the layer index', rg.length === 1 && rg[0].i === 1 && rg[0].a === 400 && rg[0].b === 800);
  const ctx = ctxOf(synth([{ d: 50, N: cauchyN(1.5, 0.004) }], WL, [70], 0, 0));
  let msg = ''; try { evaluateStack(ctx, [cy, short]); } catch (e) { msg = (e as Error).message; }
  check('G5 a table that does not cover the data stops the calculation with the engine\'s message', msg.includes('不含'), msg.slice(0, 60));
}

// ── H ──
if (want('H')) {
  console.log('── H: from the auto page ──');
  seed = 31;
  const band: Nfn = wl => { const E = HC / wl; return fromEps(2.9 + 0.7 * Math.exp(-(((E - 4.5) / 0.7) ** 2)), 0.8 * Math.exp(-(((E - 4.5) / 0.7) ** 2))); };
  const L = (model: ModelKey, extra: Partial<LayerSpec> = {}): LayerSpec => ({ kind: 'film', model, start: 'auto', expectedNm: null, tolPct: null, ...extra });
  const wls = grid(250, 1000, 5);
  const cases: { name: string; pts: PsiDeltaPoint[]; layers: LayerSpec[] }[] = [];
  cases.push({ name: 'Cauchy + Gaussian', pts: synth([{ d: 40, N: cauchyN(1.5, 0.004) }, { d: 55, N: band }], wls, AOIS, 0.02, 0.05), layers: [L('cauchy', { expectedNm: 40, tolPct: 30 }), L('gaussian', { oscCount: 2, expectedNm: 55, tolPct: 30 })] });
  const known = table(band, '已知層');
  cases.push({ name: 'Cauchy + known n/k', pts: synth([{ d: 40, N: cauchyN(1.5, 0.004) }, { d: 55, N: band }], wls, AOIS, 0.02, 0.05), layers: [L('cauchy', { expectedNm: 40, tolPct: 30 }), L('nk', { expectedNm: 55, tolPct: 30, nk: known, name: '已知層' })] });
  cases.push({ name: 'Cauchy + 自動 (Drude + 3 Lorentz)', pts: synth([{ d: 40, N: cauchyN(1.5, 0.004) }, { d: 55, N: band }], wls, AOIS, 0.02, 0.05), layers: [L('cauchy', { expectedNm: 40, tolPct: 30 }), L('auto', { expectedNm: 55, tolPct: 30 })] });
  const film2 = synth([{ d: 40, N: cauchyN(1.5, 0.004) }, { d: 55, N: band }], wls, AOIS, 0.02, 0.05);
  cases.push({ name: 'single Cauchy', pts: synth([{ d: 80, N: cauchyN(1.55, 0.005) }], wls, AOIS, 0.02, 0.05), layers: [L('cauchy', { expectedNm: 80, tolPct: 30 })] });
  cases.push({ name: 'single known n/k', pts: synth([{ d: 55, N: band }], wls, AOIS, 0.02, 0.05), layers: [L('nk', { expectedNm: 55, tolPct: 30, nk: known, name: '已知層' })] });
  cases.push({ name: 'Cauchy + Lorentz', pts: film2, layers: [L('cauchy', { expectedNm: 40, tolPct: 30 }), L('lorentz', { oscCount: 1, expectedNm: 55, tolPct: 30 })] });
  cases.push({ name: 'Cauchy + Tauc-Lorentz', pts: film2, layers: [L('cauchy', { expectedNm: 40, tolPct: 30 }), L('tauc-lorentz', { oscCount: 1, expectedNm: 55, tolPct: 30 })] });
  cases.push({ name: 'Cauchy + Drude', pts: synth([{ d: 40, N: cauchyN(1.5, 0.004) }, { d: 25, N: metal }], wls, AOIS, 0.02, 0.05), layers: [L('cauchy', { expectedNm: 40, tolPct: 30 }), L('drude', { expectedNm: 25, tolPct: 50 })] });
  for (const c of cases) {
    const t0 = Date.now(), r = runAutofit(c.pts, { layers: c.layers });
    const sol = r.stack ? 0 : 0, imp = layersFromAuto(r, sol);
    if (!imp.layers) { check(`H ${c.name}: import`, false, imp.reason); continue; }
    if (!r.stack) {   // the Cauchy target: its MSE is the transparent band's, so only the parameters are compared
      const l0 = imp.layers[0], cf = r.cauchy!;
      check(`H ${c.name}: Cauchy target imports its thickness, A, B, C`, l0.type === 'cauchy' && l0.thickness.value === r.thicknessNm && l0.params.map(p => p.value).join() === [cf.A, cf.B, cf.C].join() && !!imp.note, imp.note?.slice(0, 40));
      continue;
    }
    const ctx = contextOf(c.pts, { layers: c.layers }), ev = evaluateStack(ctx, imp.layers);
    const dm = Math.abs(ev.mse - r.stack!.solutions[sol].mse);
    let dp = 0; const ap = r.stack!.solutions[sol].points; ev.points.forEach((p, i) => { dp = Math.max(dp, Math.abs(p.psiCalc - ap[i].psiCalc), Math.abs(p.deltaCalc - ap[i].deltaCalc)); });
    check(`H ${c.name}: MSE difference ≤ 1e-6 and Ψ/Δ difference ≤ 1e-6°`, dm <= 1e-6 && dp <= 1e-6, `auto MSE ${r.stack!.solutions[sol].mse.toFixed(6)} / manual ${ev.mse.toFixed(6)} (Δ ${dm.toExponential(1)}), Ψ/Δ max ${dp.toExponential(1)}°, layers ${imp.layers.map(l => l.type).join('+')}, ${Date.now() - t0} ms`);
  }
  // refusals name the layer
  const bs = runAutofit(grid(250, 900, 5).length ? synth([{ d: 60, N: band }], grid(250, 900, 5), [70], 0.02, 0.05) : [], {});
  check('H refusal: a B-spline result is refused with a reason', !layersFromAuto(bs).layers && /B-Spline/.test(layersFromAuto(bs).reason ?? ''));
  const sm = runAutofit(synth([{ d: 40, N: cauchyN(1.5, 0.004) }, { d: 55, N: band }], wls, AOIS, 0.02, 0.05), { layers: [L('cauchy', { expectedNm: 40, tolPct: 30 }), L('sellmeier', { expectedNm: 55, tolPct: 30 })] });
  const why = layersFromAuto(sm);
  check('H refusal: a Sellmeier layer is refused and named (第 2 層)', !why.layers && /第 2 層/.test(why.reason ?? '') && /Sellmeier/.test(why.reason ?? ''), (why.reason ?? '').slice(0, 70));
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
process.exit(failures ? 1 : 0);
