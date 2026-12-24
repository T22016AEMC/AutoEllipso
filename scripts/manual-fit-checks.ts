/**
 * Checks of the step-by-step manual fit (src/autofit/manualFit.ts) against the auto-fit engine.
 *   npx tsx scripts/manual-fit-checks.ts [A B C D E]       (default: all)
 * A  mixedOscModel: all one type = genOscModel (bit for bit); mixed = sum of the terms one by one
 * B  defaults of every manual step = the auto page (ce-sample Gaussian 7; sample.SE single layer 5–25 nm Gaussian), bit for bit
 * C  synthetic mixed film (Gaussian + Lorentz + Drude, noise), start 15 % off: MSE and thickness error
 * D  ce-sample, one of the seven Gaussians changed to Lorentz: fits, the 257 nm absorption remains
 */
import { readFileSync } from 'node:fs';
import { genOscModel, mixedOscModel, MixedKind, OSC_PARAMS, OscKind } from '../src/autofit/dispersion';
import { importBytes } from '../src/autofit/importData';
import { nkCsv, psiDeltaCsv } from '../src/autofit/exports';
import { addOsc, buildGenOsc, changeType, contextOf, deleteOsc, duplicateOsc, evaluate, evaluateState, filmOptions, fitEps, fitFinal, makeOsc, ManualFitState, ManualOp, MModel, newManualFit, newOscFor, pack, plain, readManualFit, resultOf, retype, runBspline, runManualFitStage, setOscFit, setParam, simulate, unpack } from '../src/autofit/manualFit';
import { createBlankProject } from '../src/data/defaultProjects';
import { exportProjectJson, importProjectJson } from '../src/data/export';
import { runAutofit } from '../src/autofit/target';
import type { AutofitResult, LayerSpec, PsiDeltaPoint } from '../src/autofit/types';
import { DEFAULT_OPTIONS } from '../src/autofit/types';

const want = (s: string) => process.argv.length <= 2 || process.argv.slice(2).includes(s);
let failures = 0;
const check = (name: string, ok: boolean, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`); };
const same = (a: ArrayLike<number>, b: ArrayLike<number>) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false; return true; };
const maxDiff = (a: ArrayLike<number>, b: ArrayLike<number>) => { let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i])); return m; };

const ceText = readFileSync('.qa/reference/ce-sample/measured.csv', 'utf8');
const ce: PsiDeltaPoint[] = ceText.trim().split(/\r?\n/).slice(1).map(l => l.split(',').map(Number)).map(r => ({ wavelengthNm: r[0], aoiDeg: r[1], psiDeg: r[2], deltaDeg: r[3] }));
const seBuf = readFileSync('.qa/reference/se-sample/sample.SE');
const seRes = importBytes('sample.SE', seBuf.buffer.slice(seBuf.byteOffset, seBuf.byteOffset + seBuf.byteLength) as ArrayBuffer);
if (seRes.status !== 'ok') throw new Error('sample.SE');
const se: PsiDeltaPoint[] = seRes.sites[0].points;

/** What the auto page does for a single film with model `kind` × `count` (autoBridge.layerSpecOf + engineOptionsOf with the default settings). */
function auto(points: PsiDeltaPoint[], kind: OscKind, count: number, rangeNm: [number, number] | null): AutofitResult {
  const layer: LayerSpec = { kind: 'film', model: kind, start: 'auto', expectedNm: null, tolPct: null, oscCount: count, rangeNm };
  return runAutofit(points, { ...DEFAULT_OPTIONS, layers: [layer] });
}
/** The manual steps with their defaults. */
function manual(points: PsiDeltaPoint[], kind: OscKind, count: number, rangeNm: [number, number] | null) {
  const options = filmOptions({ ...DEFAULT_OPTIONS }, rangeNm, { kind, count });
  const ctx = contextOf(points, options);
  const base = runBspline(points, options, false);
  const g = buildGenOsc(ctx, base, { kind, count });
  const f = fitFinal(ctx, g.model);
  const res = resultOf(ctx, base, f.model);
  return { ctx, base, g, f, res, mse: f.mse };
}

if (want('A')) {
  console.log('── A: mixedOscModel ──');
  const wl = Array.from({ length: 180 }, (_, i) => 1.2 + i * 0.03);
  const rnd = (() => { let s = 12345; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; })();
  for (const kind of ['gaussian', 'lorentz', 'tauc-lorentz'] as OscKind[]) {
    const n = 3, np = OSC_PARAMS[kind];
    const x = [1.7, 55, 11.5, 0.02, ...Array.from({ length: n * np }, (_, i) => (i % np === 0 ? 1 + 3 * rnd() : i % np === 1 ? 2 + 4 * rnd() : i % np === 2 ? 0.2 + rnd() : 1 + rnd()))];
    const a = genOscModel(kind, n), b = mixedOscModel(Array(n).fill(kind));
    const ra = new Float64Array(wl.length), ia = new Float64Array(wl.length), rb = new Float64Array(wl.length), ib = new Float64Array(wl.length);
    a.eval(wl, x, ra, ia); b.eval(wl, x, rb, ib);
    let okD = true;
    for (let p = 0; p < x.length; p++) {
      const dra = new Float64Array(wl.length), dia = new Float64Array(wl.length), drb = new Float64Array(wl.length), dib = new Float64Array(wl.length);
      a.deriv(wl, x, p, dra, dia); b.deriv(wl, x, p, drb, dib);
      okD = okD && same(dra, drb) && same(dia, dib);
    }
    check(`${kind} ×${n}: eval bitwise = genOscModel`, same(ra, rb) && same(ia, ib));
    check(`${kind} ×${n}: derivatives bitwise = genOscModel`, okD);
  }
  // mixed: sum of the terms computed one by one (each term = the single-term model minus the empty model, same ε∞ / poles)
  const kinds: MixedKind[] = ['gaussian', 'lorentz', 'drude', 'tauc-lorentz'];
  const vals = [[2.1, 3.3, 0.5], [1.4, 4.4, 0.7], [20, 0.4], [60, 5.2, 0.5, 3.1]];
  const head = [1.7, 55, 11.5, 0.02];
  const x = [...head, ...vals.flat()];
  const m = mixedOscModel(kinds), r = new Float64Array(wl.length), im = new Float64Array(wl.length);
  m.eval(wl, x, r, im);
  const r0 = new Float64Array(wl.length), i0 = new Float64Array(wl.length);
  mixedOscModel([]).eval(wl, head, r0, i0);
  const sr = Float64Array.from(r0), si = Float64Array.from(i0);
  kinds.forEach((k, j) => {
    const a = new Float64Array(wl.length), b = new Float64Array(wl.length);
    mixedOscModel([k]).eval(wl, [...head, ...vals[j]], a, b);
    for (let i = 0; i < wl.length; i++) { sr[i] += a[i] - r0[i]; si[i] += b[i] - i0[i]; }
  });
  check('mixed (Gauss + Lorentz + Drude + TL) = sum of the terms one by one', maxDiff(r, sr) < 1e-11 * Math.max(1, ...Array.from(r, Math.abs)) && maxDiff(im, si) < 1e-11 * Math.max(1, ...Array.from(im, Math.abs)), `max diff ε1 ${maxDiff(r, sr).toExponential(2)}, ε2 ${maxDiff(im, si).toExponential(2)}`);
  // derivative of the mixed model against finite differences
  let worst = 0;
  const g1 = mixedOscModel(kinds, [[200, 300, 400, 500]]);
  const xg = [...x, 0.1, -0.2, 0.3, 0.05, 0.02, 0.03, 0.01, 0.04];
  for (let p = 0; p < xg.length; p++) {
    const dr = new Float64Array(wl.length), di = new Float64Array(wl.length), a1 = new Float64Array(wl.length), b1 = new Float64Array(wl.length), a2 = new Float64Array(wl.length), b2 = new Float64Array(wl.length);
    g1.deriv(wl, xg, p, dr, di);
    const h = 1e-5 * Math.max(1, Math.abs(xg[p])), xp = xg.slice(), xm = xg.slice(); xp[p] += h; xm[p] -= h;
    g1.eval(wl, xp, a1, b1); g1.eval(wl, xm, a2, b2);
    let e = 0, sc = 1e-12;
    for (let i = 0; i < wl.length; i++) { e = Math.max(e, Math.abs((a1[i] - a2[i]) / (2 * h) - dr[i]), Math.abs((b1[i] - b2[i]) / (2 * h) - di[i])); sc = Math.max(sc, Math.abs(dr[i]), Math.abs(di[i])); }
    worst = Math.max(worst, e / sc);
  }
  check('mixed model with a free correction: derivatives = finite differences', worst < 1e-5, `worst relative ${worst.toExponential(2)}`);
}

if (want('B')) {
  console.log('── B: manual steps with defaults = auto ──');
  for (const [label, pts, kind, count, range] of [['ce-sample Gaussian 7', ce, 'gaussian', 7, null], ['sample.SE 5–25 nm Gaussian', se, 'gaussian', 5, [5, 25]]] as [string, PsiDeltaPoint[], OscKind, number, [number, number] | null][]) {
    // count 5 for the SE case is not specified by the brief: use the auto count (null) too
    for (const cnt of label.startsWith('sample.SE') ? [null, count] : [count]) {
      const t0 = Date.now();
      const a = cnt === null ? runAutofit(se, { ...DEFAULT_OPTIONS, layers: [{ kind: 'film', model: kind, start: 'auto', expectedNm: null, tolPct: null, oscCount: null, rangeNm: range }] }) : auto(pts, kind, cnt, range);
      const ta = Date.now() - t0;
      const t1 = Date.now();
      const m = (() => {
        const options = filmOptions({ ...DEFAULT_OPTIONS }, range, { kind, count: cnt });
        const ctx = contextOf(pts, options), base = runBspline(pts, options, false), g = buildGenOsc(ctx, base, { kind, count: cnt });
        const f = fitFinal(ctx, g.model);
        return { res: resultOf(ctx, base, f.model), g, f };
      })();
      const tm = Date.now() - t1;
      const r = m.res;
      const nm = `${label}${cnt === null ? '（自動個數）' : ` ×${cnt}`}`;
      check(`${nm}: thickness`, Object.is(r.thicknessNm, a.thicknessNm), `auto ${a.thicknessNm} / manual ${r.thicknessNm}`);
      check(`${nm}: MSE`, Object.is(r.mse, a.mse), `auto ${a.mse} / manual ${r.mse}`);
      check(`${nm}: n, k`, same(r.n, a.n) && same(r.k, a.k), `max |Δn| ${maxDiff(r.n, a.n).toExponential(2)}, |Δk| ${maxDiff(r.k, a.k).toExponential(2)}`);
      check(`${nm}: Ψ/Δ points`, r.points.length === a.points.length && r.points.every((p, i) => Object.is(p.psiCalc, a.points[i].psiCalc) && Object.is(p.deltaCalc, a.points[i].deltaCalc)));
      check(`${nm}: n/k CSV and Ψ/Δ CSV identical`, nkCsv(r) === nkCsv(a) && psiDeltaCsv(r) === psiDeltaCsv(a));
      console.log(`      oscillators ${m.g.model.oscs.length}, auto ${ta} ms, manual ${tm} ms`);
    }
  }
}

const synthetic = (): { pts: PsiDeltaPoint[]; truth: MModel } => {
  const emax = 6.2;
  const eps = [2.0, 40, 10.5, 0.01];
  const truth: MModel = {
    eps: eps.map((v, i) => ({ id: `e${i}`, name: '', value: v, min: 0, max: 1e3, fit: true })), variant: 'single', thickness: { value: 40, min: 10, max: 120, fit: true },
    oscs: [makeOsc('gaussian', emax, 'single', [1.6, 4.2, 0.8]), makeOsc('lorentz', emax, 'single', [1.1, 5.4, 0.7]), makeOsc('drude', emax, 'single', [3, 0.9])],
  };
  const wl = Array.from({ length: 160 }, (_, i) => 250 + (1000 - 250) * i / 159);
  const clean = simulate(truth, wl, [65, 70, 75]);
  let s = 987654321; const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
  const gauss = () => Math.sqrt(-2 * Math.log(Math.max(1e-12, rnd()))) * Math.cos(2 * Math.PI * rnd());
  return { pts: clean.map(p => ({ ...p, psiDeg: p.psiDeg + 0.02 * gauss(), deltaDeg: p.deltaDeg + 0.05 * gauss() })), truth };
};

if (want('C')) {
  console.log('── C: synthetic mixed film ──');
  const { pts, truth } = synthetic();
  const options = filmOptions({ ...DEFAULT_OPTIONS }, null, undefined);
  const ctx = contextOf(pts, { ...options, targetModel: 'genosc' });
  const t0 = Date.now();
  // the user's table starts 15 % off in every optical parameter and in the thickness, types as in the sample
  const start = unpack(truth, pack(truth).x.map(v => v * 1.15));
  const ev0 = evaluate(ctx, start);
  const r = fitFinal(ctx, start);
  const err = Math.abs(r.model.thickness.value / 40 - 1);
  check('start (15 % off) is clearly wrong', ev0.mse > 5, `MSE at the start ${ev0.mse.toFixed(2)}`);
  check('MSE ≤ 1.3', r.mse <= 1.3, `MSE ${r.mse.toFixed(3)}`);
  check('thickness error ≤ 2 %', err <= 0.02, `thickness ${r.model.thickness.value.toFixed(3)} nm (true 40), error ${(err * 100).toFixed(2)} %, ${Date.now() - t0} ms`);
  const truthEv = evaluate(ctx, truth);
  console.log(`      MSE of the true table on the noisy data ${truthEv.mse.toFixed(3)}`);
}

if (want('D')) {
  console.log('── D: ce-sample, one Gaussian → Lorentz ──');
  const m = manual(ce, 'gaussian', 7, null);
  const peakNm = (k: number[], w: number[]) => { let j = 0; for (let i = 0; i < k.length; i++) if (w[i] > 200 && k[i] > k[j]) j = i; return { nm: w[j], k: k[j] }; };
  const near = (ev: { wavelengthNm: number[]; k: number[] }) => { let b = { nm: 0, k: -1 }; ev.wavelengthNm.forEach((w, i) => { if (w > 235 && w < 280 && ev.k[i] > b.k) b = { nm: w, k: ev.k[i] }; }); return b; };
  const ev0 = evaluate(m.ctx, m.f.model);
  console.log(`      Gaussian 7: MSE ${ev0.mse.toFixed(3)}, thickness ${m.f.model.thickness.value.toFixed(3)} nm, k peak 235–280 nm ${near(ev0).nm.toFixed(1)} nm / ${near(ev0).k.toFixed(3)}, global ${JSON.stringify(peakNm(ev0.k, ev0.wavelengthNm))}`);
  const gm = m.g.model;
  for (let i = 0; i < gm.oscs.length; i++) {
    const t0 = Date.now();
    const edited: MModel = { ...gm, oscs: gm.oscs.map((o, j) => (j === i ? retype(o, 'lorentz', m.ctx.emax, gm.variant) : o)) };
    const e = fitEps(m.ctx, edited, m.base, {});
    const f = fitFinal(m.ctx, e.model);
    const ev = evaluate(m.ctx, f.model), pk = near(ev);
    const E0 = gm.oscs[i].params.find(p => p.id === 'E')!.value;
    check(`osc ${i + 1} (E0 ${E0.toFixed(2)} eV = ${(1239.84 / E0).toFixed(0)} nm) → Lorentz`, Number.isFinite(f.mse) && f.mse < 3 * ev0.mse + 1 && pk.k > 0.7 * near(ev0).k && Math.abs(pk.nm - near(ev0).nm) < 15,
      `MSE ${f.mse.toFixed(3)}, thickness ${f.model.thickness.value.toFixed(2)} nm, peak ${pk.nm.toFixed(1)} nm / ${pk.k.toFixed(3)}, ${Date.now() - t0} ms`);
  }
}

if (want('E')) {
  console.log('── E: the page\'s steps (state through JSON, as worker and project file do) ──');
  const rangeNm: [number, number] | null = null;
  const options = filmOptions({ ...DEFAULT_OPTIONS }, rangeNm);
  let st: ManualFitState = newManualFit({ oscKind: 'gaussian', oscCount: 7 });
  const step = (op: ManualOp) => { st = { ...runManualFitStage({ op, points: ce, options, state: JSON.parse(JSON.stringify(plain(st))) }), candidates: st.candidates }; };
  const t0 = Date.now();
  for (const op of ['data', 'coarse', 'cauchy', 'bspline', 'genosc', 'final'] as ManualOp[]) step(op);
  console.log(`      six steps ${Date.now() - t0} ms; coarse best ${JSON.stringify(st.coarse!.best)}; Cauchy d ${st.cauchy!.thicknessNm.toFixed(2)} nm; B-spline d ${st.base!.thicknessNm.toFixed(2)} nm`);
  const a = auto(ce, 'gaussian', 7, null);
  const e0 = evaluateState(ce, options, st)!;
  check('page steps (state → JSON → worker → state) = auto: n, k, Ψ/Δ, CSV bit for bit', e0.result !== null && nkCsv(e0.result) === nkCsv(a) && psiDeltaCsv(e0.result) === psiDeltaCsv(a) && Object.is(e0.ev.mse, a.mse), `MSE ${e0.ev.mse} / auto ${a.mse}`);
  check('all six steps marked done', ['data', 'coarse', 'cauchy', 'bspline', 'genosc', 'final'].every(k => (st.done as Record<string, boolean>)[k]));
  // edits: add a Drude, lock, change a bound; the curves change at once (no fit); undo restores bit for bit
  const ctx = contextOf(ce, options); ctx.P.setShift(st.base!.aoiShiftDeg);
  const before = st, mse0 = evaluate(ctx, before.model!).mse;
  let m = addOsc(before.model!, newOscFor(ctx, before.model!, 'drude', st.base!));
  check('add: 8 terms, MSE changes without a fit', m.oscs.length === 8 && evaluate(ctx, m).mse !== mse0, `MSE ${mse0.toFixed(3)} → ${evaluate(ctx, m).mse.toFixed(3)}`);
  m = duplicateOsc(m, m.oscs[0].id);
  check('duplicate: 9 terms, copy has its own id and the same values', m.oscs.length === 9 && m.oscs[1].id !== m.oscs[0].id && JSON.stringify(m.oscs[1].params) === JSON.stringify(m.oscs[0].params));
  m = deleteOsc(m, m.oscs[1].id);
  m = setOscFit(m, m.oscs[0].id, false);
  m = setParam(m, { osc: m.oscs[0].id, param: 'E' }, { value: 99 });
  check('value is clamped into its limits; locked term stays locked', m.oscs[0].params.every(p => !p.fit) && m.oscs[0].params.find(p => p.id === 'E')!.value === m.oscs[0].params.find(p => p.id === 'E')!.max);
  m = changeType(m, m.oscs[2].id, 'lorentz', ctx.emax);
  check('type change: term 3 is Lorentz with 3 parameters', m.oscs[2].type === 'lorentz' && m.oscs[2].params.length === 3);
  const free = newOscFor(ctx, m, 'free', null);
  m = addOsc(m, free);
  const ev = evaluate(ctx, m);
  check('free correction: 2 × 6 coefficients, model evaluates', free.params.length === 12 && Number.isFinite(ev.mse));
  const mixed: ManualFitState = { ...st, model: m, fitted: false, candidates: [{ id: 'c1', name: '候選一', stage: 4, snapshot: { model: plain(before.model!), fitted: true } }] };
  // save and reopen
  const proj = { ...createBlankProject(), manualFit: mixed };
  // exportProjectJson downloads in the browser: capture the file it would save
  let saved = '';
  const blobs: Blob[] = [];
  (globalThis as any).document = { createElement: () => ({ click() {} }), body: { appendChild() {}, removeChild() {} } };
  URL.createObjectURL = (b: Blob | MediaSource) => { blobs.push(b as Blob); return 'blob:x'; };
  exportProjectJson(proj);
  saved = await blobs[0].text();
  const text = saved;
  const back = importProjectJson(text);
  const same2 = JSON.stringify(back.manualFit!.model) === JSON.stringify(plain(mixed.model)) && back.manualFit!.candidates.length === 1 && JSON.stringify(back.manualFit!.base?.n) === JSON.stringify(plain(st.base!.n));
  check('save → reopen: oscillators, candidates and B-spline result equal', same2);
  const evBack = evaluate(ctx, back.manualFit!.model!);
  check('save → reopen: curves and MSE bit for bit', Object.is(evBack.mse, ev.mse) && same(evBack.n, ev.n) && same(evBack.k, ev.k), `MSE ${evBack.mse} / ${ev.mse}`);
  // old project files (no manualFit; only the old manualWorkflow field) still open; a damaged record is dropped with a warning
  const old = JSON.parse(text); delete old.manualFit; old.manualWorkflow = { stage: 2, records: {}, checkpoints: {}, candidates: [] };
  const o1 = importProjectJson(JSON.stringify(old));
  check('old project file (no manualFit) opens', o1.manualFit === undefined && o1.layers.length === proj.layers.length);
  const bad = JSON.parse(text); bad.manualFit.model.oscs[0].type = 'nonsense';
  const o2 = importProjectJson(JSON.stringify(bad));
  check('damaged manualFit is dropped with a warning', o2.manualFit === undefined && (o2.importWarnings ?? []).some(w => w.includes('手動擬合')));
  check('readManualFit of nothing', readManualFit(undefined).state === null);
  // the last step on the edited table runs and gives a finite fit
  st = { ...mixed, candidates: [] };
  const t1 = Date.now(); step('final');
  const fe = evaluateState(ce, options, st)!;
  check('last step on the mixed table (8 types mixed + free correction) fits', st.fitted === true && Number.isFinite(fe.ev.mse) && fe.ev.mse < ev.mse, `MSE ${ev.mse.toFixed(3)} → ${fe.ev.mse.toFixed(3)} in ${Date.now() - t1} ms`);
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
