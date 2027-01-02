/**
 * Checks of the ultra-thin film mode (src/autofit/thinFilm.ts).
 *
 *   npm run test:thinfilm            all checks
 *   npm run test:thinfilm -- D1 D2   only these
 *
 * D1  synthetic data (public, fixed seeds): Si / interface / SiO2, films of 3.5 and 7.0 nm, n = 1.5, 1.6, 1.7, UV absorption
 *     that obeys Kramers–Kronig, 65/70/75°, a systematic residual shared with the bare wafer and NCS noise σ = 0.0004
 * D2  Kramers–Kronig: the closed-form ε1 of the bases against an independent fine-grid integral
 * D3  every case the mode cannot run has a clear message
 * D4  with the mode off the results are bit for bit those of the commit before the mode (time of calculation aside)
 * D6  angle offset of a thin film, plain B-Spline
 * D7  空白片校正 of the normal fit: n of 5 and 8 nm films agree, also when the film's angle differs from the bare wafer's
 * D8  Cauchy with the angle offset on
 * D13 thickness of two and three known layers over a wide range
 * D12 angle offset and thickness range with known n, k
 * D11 oxide thickness from a bare wafer
 * D10 notes: oxide not set, angle offset switched on but not fitted
 * D9  the same for B-Spline, Gen-Osc and KK on films of 20 nm and more
 * D5  local measured data: files, settings and expected values come from a git-ignored file; without it the check is skipped
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { nkCsv, psiDeltaCsv, summaryText } from '../src/autofit/exports';
import { psiDeltaFromNcs, ncsFromPsiDelta } from '../src/autofit/kernel';
import { HC } from '../src/autofit/problem';
import { readSeFile } from '../src/autofit/seFile';
import { runAutofit } from '../src/autofit/target';
import { layersFromAuto } from '../src/autofit/manualStack';
import { blankBaseProblem } from '../src/autofit/blankBase';
import { blankOxideText, oxideFromBlank } from '../src/autofit/blankOxide';
import { angleState, oxideNote } from '../src/autofit/resultNotes';
import { thinBasisEps1, thinBasisEps2, thinBasisStarts, THIN_SPACING_EV } from '../src/autofit/thinFilm';
import type { AutofitOptions, AutofitResult, LayerSpec, PsiDeltaPoint, ThinFilmOptions } from '../src/autofit/types';
import { computeTaucLorentzEps1, computeTaucLorentzEps2 } from '../src/models/taucLorentz';
import { Complex } from '../src/optics/complex';
import { getSiliconOpticalConstants } from '../src/optics/materials';
import { DEFAULT_OXIDE_MATERIAL, getOxideMaterial } from '../src/optics/oxideMaterials';
import { emaEps } from '../src/autofit/ema';
import { solveEllipsometryTMM } from '../src/solver/transferMatrix';

const BASE_COMMIT = 'faf70b8';
const LOCAL = '.qa/thinfilm_20261230/cases.json';
const only = process.argv.slice(2);
const want = (g: string) => !only.length || only.includes(g);
let failures = 0;
const check = (id: string, ok: boolean, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${id.padEnd(34)} ${detail}`); };

// ── synthetic data ──
const AOIS = [65, 70, 75];
const WL = Array.from({ length: 270 }, (_, i) => 193 + 3 * i);
const rngOf = (seed: number) => { let s = seed >>> 0; const u = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) + 1) / (2 ** 32 + 2); return () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u()); };
const nkC = (re: number, im: number) => { const m = Math.hypot(re, im); return new Complex(Math.sqrt((m + re) / 2), Math.sqrt(Math.max(0, (m - re) / 2))); };
const OX_NM = 1.4, INT_NM = 0.8, SHIFT = -0.2, REF = 632.8;
const TL = [30, 4.6, 1.2, 3.6] as const;
const filmN = (n: number) => {
  const inf = n * n - computeTaucLorentzEps1(HC / REF, ...TL);
  return (wl: number) => nkC(inf + computeTaucLorentzEps1(HC / wl, ...TL), computeTaucLorentzEps2(HC / wl, ...TL));
};
/** more: angle error (deg) of this measurement on top of SHIFT. */
function synth(seed: number, film: { d: number; n: number } | null, more = 0): PsiDeltaPoint[] {
  const g = rngOf(seed), out: PsiDeltaPoint[] = [], ox = getOxideMaterial(DEFAULT_OXIDE_MATERIAL), N = film ? filmN(film.n) : null, v = new Float64Array(3);
  for (const aoi of AOIS) for (const wl of WL) {
    const si = getSiliconOpticalConstants(wl), o = ox.calculate(wl);
    const eSi = { re: si.n * si.n - si.k * si.k, im: 2 * si.n * si.k }, eOx = { re: o.n * o.n - o.k * o.k, im: 2 * o.n * o.k };
    const mix = emaEps(eOx, eSi);
    const layers = [...(film ? [{ thicknessNm: film.d, N: N!(wl), name: 'film' }] : []), { thicknessNm: OX_NM, N: nkC(eOx.re, eOx.im), name: 'ox' }, { thicknessNm: INT_NM, N: nkC(mix.re, mix.im), name: 'int' }];
    const r = solveEllipsometryTMM(new Complex(1, 0), layers, new Complex(si.n, si.k), wl, aoi + SHIFT + more);
    ncsFromPsiDelta(r.psiDeg, r.deltaDeg, v, 0);
    // a residual of the instrument that the bare wafer and the film share, then noise
    for (let q = 0; q < 3; q++) v[q] += 0.0015 * Math.sin(wl / (70 + 25 * q) + aoi / 7 + q) + 0.0004 * g();
    const m = psiDeltaFromNcs(v[0], v[1], v[2]);
    out.push({ wavelengthNm: wl, aoiDeg: aoi, psiDeg: m.psi, deltaDeg: m.delta });
  }
  return out;
}
const spec = (o: Partial<LayerSpec> = {}): LayerSpec => ({ kind: 'film', model: 'auto', start: 'auto', expectedNm: null, tolPct: null, name: 'film', ...o });
const BLANK = synth(11, null);
const thin = (o: Partial<ThinFilmOptions> = {}): ThinFilmOptions => ({ refNm: REF, n: 1.6, nSource: 'user', kZeroAboveNm: 410, blank: { name: 'synthetic bare wafer', points: BLANK }, subtractBlank: true, ...o });
const fit = (pts: PsiDeltaPoint[], o: Partial<ThinFilmOptions> = {}, extra: Partial<AutofitOptions> = {}) => runAutofit(pts, { layers: [spec()], thinFilm: thin(o), ...extra });
const nAtRef = (r: AutofitResult) => { const w = r.wavelengthNm; let i = 0; while (i < w.length - 2 && w[i + 1] < REF) i++; const f = (REF - w[i]) / (w[i + 1] - w[i]); return r.n[i] + f * (r.n[i + 1] - r.n[i]); };

if (want('D1')) {
  let seed = 100;
  for (const d of [3.5, 7.0]) for (const n of [1.5, 1.6, 1.7]) {
    const r = fit(synth(++seed, { d, n }), { n });
    // n at the reference wavelength is evaluated from the model itself, not interpolated on the data grid
    const pts = synth(seed, { d, n });
    const extra = [...pts, ...AOIS.map(aoi => { const a = pts.find(p => p.aoiDeg === aoi && p.wavelengthNm === 631)!; return { ...a, wavelengthNm: REF }; })];
    const atRef = fit(extra, { n });
    const nRef = atRef.n[atRef.wavelengthNm.indexOf(REF)];
    const kAbove = Math.max(...r.k.filter((_, i) => r.wavelengthNm[i] >= 410).map(Math.abs));
    check(`D1 ${d} nm n=${n}`, Math.abs(r.thicknessNm - d) <= 0.05 && Math.abs(nRef - n) <= 1e-6 && kAbove === 0,
      `d ${r.thicknessNm.toFixed(3)} nm, n ${nRef.toFixed(8)}, max k(≥410) ${kAbove}, MSE ${r.mse.toFixed(3)}, range ${r.thinFilm!.range.map(q => q.thicknessNm?.toFixed(3)).join('/')}, ${r.seconds.toFixed(1)} s`);
  }
}

if (want('D2')) {
  // (2/π) ∫ (x B(x) − E B(E)) / (x² − E²) dx + (2/π) E B(E) P∫ dx / (x² − E²), midpoint rule on a fine grid
  const numeric = (E: number, t: number) => {
    const a = t, b = t + 4 * THIN_SPACING_EV, N = 40000, h = (b - a) / N, eb = thinBasisEps2(E, t);
    let s = 0;
    for (let i = 0; i < N; i++) { const x = a + (i + 0.5) * h; s += (x * thinBasisEps2(x, t) - E * eb) / (x * x - E * E) * h; }
    const pv = eb === 0 ? 0 : Math.log(Math.abs((b - E) * (a + E) / ((b + E) * (a - E)))) / (2 * E);
    return 2 / Math.PI * (s + E * eb * pv);
  };
  const starts = thinBasisStarts(HC / 1000, HC / 193, null);
  let worst = 0;
  for (const t of starts) for (const E of [1.25, 1.9593, 2.35, 3.05, 3.4, 3.7501, 4.11, 5.02, 6.4]) worst = Math.max(worst, Math.abs(thinBasisEps1(E, t) - numeric(E, t)));
  check('D2 KK closed form vs numeric', worst <= 1e-3, `max |Δε1| ${worst.toExponential(2)} (${starts.length} bases)`);
  // and the whole ε1 of a fit: ε∞ + pole + Σ c·KK is what thinBasisEps1 gives, so the sum of bases obeys it too
  const kept = thinBasisStarts(HC / 1000, HC / 193, 410);
  check('D2 k = 0 bases', kept.every(t => t >= HC / 410 - 1e-9) && kept.every(t => thinBasisEps2(HC / 410, t) === 0), `${kept.length} bases from ${kept[0].toFixed(2)} eV`);
}

if (want('D3')) {
  const film = synth(1, { d: 3.5, n: 1.6 });
  const says = (id: string, run: () => unknown, re: RegExp) => {
    try { run(); check(id, false, 'no error'); }
    catch (e) { const m = e instanceof Error ? e.message : String(e); check(id, re.test(m), m); }
  };
  says('D3 n blank', () => fit(film, { n: null }), /請先填參考波長的 n/);
  says('D3 reference outside range', () => fit(film, { refNm: 1500 }), /參考波長 1500 nm 不在擬合波長範圍/);
  says('D3 blank misses an angle', () => fit(film, { blank: { name: 'b', points: BLANK.filter(p => p.aoiDeg !== 70) } }), /缺少 70° 的數據/);
  says('D3 blank too short', () => fit(film, { blank: { name: 'b', points: BLANK.filter(p => p.wavelengthNm <= 700) } }), /沒有涵蓋擬合波長/);
  says('D3 two layers', () => fit(film, {}, { layers: [spec(), spec()] }), /只支援單層膜/);
  says('D3 not B-Spline', () => fit(film, {}, { layers: [spec({ model: 'cauchy' })] }), /只支援模型「B-Spline」/);
  says('D3 user start', () => fit(film, {}, { layers: [spec({ start: 'user' })] }), /只支援起始值「自動」/);
  says('D3 roughness on', () => fit(film, {}, { surfaceRoughness: true }), /不支援表面粗糙層/);
  says('D3 measured substrate + blank', () => fit(film, {}, { substrate: { kind: 'nk', name: 'x', wavelengthNm: [190, 1100], n: [3, 3], k: [0, 0] } }), /不可與空白片並用/);
  says('D3 subtract without blank', () => fit(film, { blank: null, subtractBlank: true }), /沒有空白片/);
}

/** JSON without the calculation times (the only thing that may differ between two runs). */
const noTime = (x: unknown) => JSON.stringify(x, (k, v) => (k === 'seconds' ? undefined : v));
const exportsOf = (lib: { nkCsv: typeof nkCsv; psiDeltaCsv: typeof psiDeltaCsv; summaryText: typeof summaryText }, r: AutofitResult) =>
  [lib.nkCsv(r), lib.psiDeltaCsv(r), lib.summaryText(r, { fileName: 'x' }).replace(/計算時間：[^\r\n]*/, '')].join('\n');

if (want('D6')) {
  // the same film at two thicknesses, a small angle error, plain B-Spline with the angle offset on: the angle is found and n does not move with thickness
  const simple = (d: number, shift: number, seed: number): PsiDeltaPoint[] => {
    const g = rngOf(seed), N = filmN(1.6), ox = getOxideMaterial(DEFAULT_OXIDE_MATERIAL), out: PsiDeltaPoint[] = [];
    for (const aoi of AOIS) for (const wl of WL) {
      const si = getSiliconOpticalConstants(wl), o = ox.calculate(wl);
      const r = solveEllipsometryTMM(new Complex(1, 0), [{ thicknessNm: d, N: N(wl), name: 'film' }, { thicknessNm: 2, N: new Complex(o.n, o.k), name: 'ox' }], new Complex(si.n, si.k), wl, aoi + shift);
      out.push({ wavelengthNm: wl, aoiDeg: aoi, psiDeg: r.psiDeg + 0.02 * g(), deltaDeg: r.deltaDeg + 0.06 * g() });
    }
    return out;
  };
  const run = (d: number, shift: number) => runAutofit(simple(d, shift, 40 + d), { layers: [spec({ rangeNm: [1, 20] })], oxideNm: 2, fitAoiShift: true });
  for (const shift of [-0.2, -0.05, 0, 0.05, 0.1]) {
    const a = run(5, shift), b = run(8, shift), dn = nAtRef(b) - nAtRef(a);
    check(`D6 angle error ${shift}`, [a, b].every(r => Math.abs(r.aoiShiftDeg - shift) <= 0.005 && Math.abs(nAtRef(r) - 1.6) <= 0.02) && Math.abs(dn) <= 0.02,
      `angle ${a.aoiShiftDeg.toFixed(3)} / ${b.aoiShiftDeg.toFixed(3)}, d ${a.thicknessNm.toFixed(2)} / ${b.thicknessNm.toFixed(2)} nm, n ${nAtRef(a).toFixed(3)} / ${nAtRef(b).toFixed(3)}`);
  }
}

if (want('D7')) {
  const base = { blankBase: { blank: { name: 'synthetic bare wafer', points: BLANK } } };
  const range = { rangeNm: [1, 30] as [number, number] };
  for (const model of ['auto', 'cauchy', 'tauc-lorentz'] as const) for (const more of model === 'auto' ? [0, 0.02, -0.02] : [0.02]) {
    const got = [5, 8].map((d, i) => { const pts = synth(60 + i, { d, n: 1.6 }, more); return { d, pts, r: runAutofit(pts, { layers: [spec({ model, ...range })], ...base }) }; });
    const [a, b] = got.map(q => nAtRef(q.r));
    const measured = got.every(q => { const m = new Map(q.pts.map(p => [`${p.wavelengthNm}|${p.aoiDeg}`, p])); return q.r.points.every(p => { const s = m.get(`${p.wavelengthNm}|${p.aoiDeg}`)!; return p.psiExp === s.psiDeg && p.deltaExp === s.deltaDeg; }); });
    check(`D7 ${model}, film angle ${more}`, measured && Math.abs(a - b) <= 0.02 && got.every(q => Math.abs(nAtRef(q.r) - 1.6) <= 0.02 && Math.abs(q.r.thicknessNm - q.d) <= 0.1 && Math.abs(q.r.aoiShiftDeg - SHIFT - more) <= 0.005 && q.r.options.substrate.kind === 'si'),
      `n ${a.toFixed(3)} / ${b.toFixed(3)}, d ${got.map(q => q.r.thicknessNm.toFixed(2)).join(' / ')} nm, angle ${got.map(q => q.r.aoiShiftDeg.toFixed(3)).join(' / ')}, MSE ${got.map(q => q.r.mse.toFixed(2)).join(' / ')}, measured data unchanged ${measured}`);
  }
  const film = synth(1, { d: 8, n: 1.6 });
  const why = (id: string, o: Partial<AutofitOptions>, re: RegExp) => { const m = blankBaseProblem(film, { layers: [spec()], ...base, ...o }) ?? 'no error'; check(`D7 ${id}`, re.test(m), m); };
  why('no file', { blankBase: { blank: null } }, /還沒有匯入空白片/);
  why('two layers', { layers: [spec(), spec()] }, /只支援單層膜/);
  why('roughness on', { surfaceRoughness: true }, /不支援表面粗糙層/);
  why('measured substrate', { substrate: { kind: 'nk', name: 'x', wavelengthNm: [190, 1100], n: [3, 3], k: [0, 0] } }, /不可與實測基板/);
  why('blank misses an angle', { blankBase: { blank: { name: 'b', points: BLANK.filter(p => p.aoiDeg !== 70) } } }, /缺少 70° 的數據/);
  why('blank too short', { blankBase: { blank: { name: 'b', points: BLANK.filter(p => p.wavelengthNm <= 700) } } }, /沒有涵蓋擬合波長/);
}

if (want('D8')) {
  const cauchyFilm = (d: number, shift: number): PsiDeltaPoint[] => {
    const g = rngOf(80 + d), ox = getOxideMaterial(DEFAULT_OXIDE_MATERIAL), out: PsiDeltaPoint[] = [];
    for (const aoi of AOIS) for (const wl of WL.filter(w => w >= 400)) {
      const si = getSiliconOpticalConstants(wl), o = ox.calculate(wl);
      const r = solveEllipsometryTMM(new Complex(1, 0), [{ thicknessNm: d, N: new Complex(1.58 + 0.008 * (1000 / wl) ** 2, 0), name: 'film' }, { thicknessNm: 2, N: new Complex(o.n, o.k), name: 'ox' }], new Complex(si.n, si.k), wl, aoi + shift);
      out.push({ wavelengthNm: wl, aoiDeg: aoi, psiDeg: r.psiDeg + 0.02 * g(), deltaDeg: r.deltaDeg + 0.06 * g() });
    }
    return out;
  };
  const truth = 1.58 + 0.008 * (1000 / REF) ** 2;
  for (const d of [5, 8, 60]) for (const shift of [-0.2, 0.05]) {
    const r = runAutofit(cauchyFilm(d, shift), { layers: [spec({ model: 'cauchy', rangeNm: [1, 100] })], oxideNm: 2, fitAoiShift: true });
    // a thick film may keep 0 when the angle hardly changes the fit (the improvement rule); its n must still be right
    // at this noise the n of a 5 nm film is known to about 0.03, thicker films better
    check(`D8 Cauchy ${d} nm, angle ${shift}`, (Math.abs(r.aoiShiftDeg - shift) <= 0.005 || (d >= 20 && r.aoiShiftDeg === 0)) && Math.abs(nAtRef(r) - truth) <= (d < 6 ? 0.04 : 0.02) && Math.abs(r.thicknessNm - d) <= 0.15,
      `angle ${r.aoiShiftDeg.toFixed(3)}, d ${r.thicknessNm.toFixed(2)} nm, n ${nAtRef(r).toFixed(3)} (${truth.toFixed(3)}), MSE ${r.mse.toFixed(2)}`);
  }
}

if (want('D9')) {
  const film = (d: number, shift: number): PsiDeltaPoint[] => {
    const g = rngOf(90 + d), N = filmN(1.6), ox = getOxideMaterial(DEFAULT_OXIDE_MATERIAL), out: PsiDeltaPoint[] = [];
    for (const aoi of AOIS) for (const wl of WL) {
      const si = getSiliconOpticalConstants(wl), o = ox.calculate(wl);
      const r = solveEllipsometryTMM(new Complex(1, 0), [{ thicknessNm: d, N: N(wl), name: 'film' }, { thicknessNm: 2, N: new Complex(o.n, o.k), name: 'ox' }], new Complex(si.n, si.k), wl, aoi + shift);
      out.push({ wavelengthNm: wl, aoiDeg: aoi, psiDeg: r.psiDeg + 0.02 * g(), deltaDeg: r.deltaDeg + 0.06 * g() });
    }
    return out;
  };
  const one = (name: string, d: number, shift: number, model: 'auto' | 'tauc-lorentz', more: Partial<AutofitOptions> = {}) => {
    const r = runAutofit(film(d, shift), { layers: [spec({ model })], oxideNm: 2, fitAoiShift: true, ...more });
    check(`D9 ${name} ${d} nm, angle ${shift}`, Math.abs(r.aoiShiftDeg - shift) <= 0.01 && Math.abs(nAtRef(r) - 1.6) <= 0.005 && Math.abs(r.thicknessNm - d) <= 0.1,
      `angle ${r.aoiShiftDeg.toFixed(3)}, d ${r.thicknessNm.toFixed(2)} nm, n ${nAtRef(r).toFixed(4)}, MSE ${r.mse.toFixed(2)}`);
  };
  for (const d of [25, 40, 60, 120, 300]) for (const shift of [-0.2, -0.05, 0, 0.1]) one('B-Spline', d, shift, 'auto');
  one('Tauc-Lorentz', 60, -0.2, 'tauc-lorentz');
  one('KK', 60, -0.2, 'auto', { kkSpline: true });
}

if (want('D10')) {
  const g = rngOf(70), N = filmN(1.6), ox = getOxideMaterial(DEFAULT_OXIDE_MATERIAL);
  const film = (d: number): PsiDeltaPoint[] => AOIS.flatMap(aoi => WL.map(wl => {
    const si = getSiliconOpticalConstants(wl), o = ox.calculate(wl);
    const r = solveEllipsometryTMM(new Complex(1, 0), [{ thicknessNm: d, N: N(wl), name: 'film' }, { thicknessNm: 2, N: new Complex(o.n, o.k), name: 'ox' }], new Complex(si.n, si.k), wl, aoi);
    return { wavelengthNm: wl, aoiDeg: aoi, psiDeg: r.psiDeg + 0.02 * g(), deltaDeg: r.deltaDeg + 0.06 * g() };
  }));
  const thick = film(150), mid = film(60), nk = { wavelengthNm: WL, n: WL.map(w => N(w).re), k: WL.map(w => N(w).im) };
  const known = spec({ model: 'nk', rangeNm: [30, 90], nk });
  const none = runAutofit(mid, { layers: [spec()], oxideNm: 0 }), set = runAutofit(mid, { layers: [spec()], oxideNm: 2 }), big = runAutofit(thick, { layers: [spec()], oxideNm: 0 });
  const si = WL.map(w => getSiliconOpticalConstants(w));
  const own = runAutofit(mid, { layers: [spec()], oxideNm: 0, substrate: { kind: 'nk', name: 'x', wavelengthNm: WL, n: si.map(v => v.n), k: si.map(v => v.k) } });
  const bare = runAutofit(synth(61, { d: 8, n: 1.6 }), { layers: [spec()], oxideNm: 0, blankBase: { blank: { name: 'b', points: BLANK } } });
  check('D10 oxide note shown', !!oxideNote(none), `oxide 0, d ${none.thicknessNm.toFixed(2)} nm: ${oxideNote(none)}`);
  check('D10 oxide note, known n, k', !!oxideNote(runAutofit(mid, { layers: [known], oxideNm: 0 })), 'single known layer, oxide 0');
  check('D10 oxide note not shown', [set, big, own, bare].every(r => oxideNote(r) === null), 'oxide set / 150 nm film / measured substrate / bare wafer');
  const on = (o: Partial<AutofitOptions>) => runAutofit(mid, { oxideNm: 2, fitAoiShift: true, ...o });
  const kept = on({ layers: [spec()] }), noAngle = on({ layers: [known, spec({ model: 'cauchy', rangeNm: [1, 5] })] });
  check('D10 angle off', angleState(set) === null, String(angleState(set)));
  check('D10 angle kept at 0', angleState(kept) === 'kept' && summaryText(kept, { fileName: 'x' }).includes('維持 0'), `${angleState(kept)}, ${kept.aoiShiftDeg}`);
  check('D10 angle not fitted (stack with a fitted n, k)', angleState(noAngle) === 'none' && summaryText(noAngle, { fileName: 'x' }).includes('入射角偏移（Angle Offset）：沒有擬合'), String(angleState(noAngle)));
  check('D10 angle from the bare wafer', angleState(bare) === 'fitted', `${bare.aoiShiftDeg.toFixed(3)}`);
}

if (want('D11')) {
  const wafer = (oxideNm: number, shift: number, film = 0, wl = WL): PsiDeltaPoint[] => {
    const g = rngOf(110), N = filmN(1.6), ox = getOxideMaterial(DEFAULT_OXIDE_MATERIAL);
    return AOIS.flatMap(aoi => wl.map(w => {
      const si = getSiliconOpticalConstants(w), o = ox.calculate(w);
      const layers = [...(film > 0 ? [{ thicknessNm: film, N: N(w), name: 'film' }] : []), ...(oxideNm > 0 ? [{ thicknessNm: oxideNm, N: new Complex(o.n, o.k), name: 'ox' }] : [])];
      const r = solveEllipsometryTMM(new Complex(1, 0), layers, new Complex(si.n, si.k), w, aoi + shift);
      return { wavelengthNm: w, aoiDeg: aoi, psiDeg: r.psiDeg + 0.02 * g(), deltaDeg: r.deltaDeg + 0.06 * g() };
    }));
  };
  for (const [d, shift] of [[0, 0], [0.8, 0.1], [2, -0.2], [3.5, 0], [12, -0.05]]) {
    const r = oxideFromBlank(wafer(d, shift)), t = blankOxideText('b', r);
    check(`D11 oxide ${d} nm, angle ${shift}`, Math.abs(r.oxideNm - d) <= 0.02 && Math.abs(r.aoiShiftDeg - shift) <= 0.01 && /比一般自然氧化層/.test(t.note ?? '') === d > 4, `${r.oxideNm.toFixed(3)} nm, ${r.aoiShiftDeg.toFixed(3)} deg, MSE ${r.mse.toFixed(2)}`);
  }
  const wide = oxideFromBlank([...wafer(2, 0), ...wafer(2, 0).map(p => ({ ...p, wavelengthNm: p.wavelengthNm + 900, psiDeg: 30 }))].filter(p => p.wavelengthNm <= 1000 || p.psiDeg === 30).filter(p => p.wavelengthNm > 1000 || p.psiDeg !== 30));
  check('D11 only up to 1000 nm', Math.abs(wide.oxideNm - 2) <= 0.02 && wide.rangeNm[1] <= 1000, `${wide.oxideNm.toFixed(3)} nm, ${wide.rangeNm.map(v => v.toFixed(0)).join('–')} nm`);
  const fails = (id: string, pts: PsiDeltaPoint[], re: RegExp) => { let m = 'no error'; try { oxideFromBlank(pts); } catch (e) { m = (e as Error).message; } check(`D11 ${id}`, re.test(m), m); };
  fails('60 nm film instead of a bare wafer', wafer(2, 0, 60), /不像只有氧化層的空白片/);
  fails('no data below 1000 nm', wafer(2, 0).map(p => ({ ...p, wavelengthNm: p.wavelengthNm + 900 })), /數據太少/);
}

if (want('D12')) {
  const ox = getOxideMaterial(DEFAULT_OXIDE_MATERIAL), N = filmN(1.6), under = (wl: number) => new Complex(1.44 + 0.004 * (1000 / wl) ** 2, 0);
  const data = (ds: number[], shift: number): PsiDeltaPoint[] => {
    const g = rngOf(120);
    return AOIS.flatMap(aoi => WL.map(wl => {
      const si = getSiliconOpticalConstants(wl), o = ox.calculate(wl);
      const r = solveEllipsometryTMM(new Complex(1, 0), [...ds.map((d, i) => ({ thicknessNm: d, N: i ? under(wl) : N(wl), name: `f${i}` })), { thicknessNm: 2, N: new Complex(o.n, o.k), name: 'ox' }], new Complex(si.n, si.k), wl, aoi + shift);
      return { wavelengthNm: wl, aoiDeg: aoi, psiDeg: r.psiDeg + 0.02 * g(), deltaDeg: r.deltaDeg + 0.06 * g() };
    }));
  };
  const nk = (f: (wl: number) => Complex, rangeNm: [number, number], dn = 0) => spec({ model: 'nk', rangeNm, nk: { wavelengthNm: WL, n: WL.map(w => f(w).re + dn), k: WL.map(w => f(w).im) } });
  const ds = (r: ReturnType<typeof runAutofit>) => r.stack!.solutions[0].layers.map(l => l.thicknessNm);
  for (const d of [5, 8, 60, 300]) for (const shift of [-0.2, 0, 0.1]) {
    const r = runAutofit(data([d], shift), { layers: [nk(N, [1, 500])], oxideNm: 2, fitAoiShift: true });
    check(`D12 known n, k ${d} nm, angle ${shift}`, Math.abs(r.thicknessNm - d) <= 0.02 && Math.abs(r.aoiShiftDeg - shift) <= 0.01 && r.mse < 1 && angleState(r) === (r.aoiShiftDeg ? 'fitted' : 'kept'),
      `d ${r.thicknessNm.toFixed(3)} nm, angle ${r.aoiShiftDeg.toFixed(3)}, MSE ${r.mse.toFixed(2)}`);
  }
  const two = runAutofit(data([40, 60], -0.2), { layers: [nk(N, [10, 100]), nk(under, [10, 100])], oxideNm: 2, fitAoiShift: true });
  check('D12 two known layers, angle -0.2', Math.abs(ds(two)[0] - 40) <= 0.1 && Math.abs(ds(two)[1] - 60) <= 0.1 && Math.abs(two.aoiShiftDeg + 0.2) <= 0.01, `${ds(two).map(v => v.toFixed(2)).join(' / ')} nm, angle ${two.aoiShiftDeg.toFixed(3)}`);
  check('D12 angle in the ± and in the summary', JSON.stringify(two.uncertainty ?? null).includes('入射角偏移') && summaryText(two, { fileName: 'x' }).includes(`${two.aoiShiftDeg.toFixed(3)}°`), 'two known layers');
  check('D12 note for the manual page', /手動擬合沒有這個設定/.test(layersFromAuto(two).note ?? ''), layersFromAuto(two).note ?? 'none');
  const wrong = runAutofit(data([60], 0), { layers: [nk(N, [1, 500], 0.02)], oxideNm: 2, fitAoiShift: true });
  check('D12 a wrong n is not hidden by an angle', wrong.aoiShiftDeg === 0 && wrong.mse > 5, `angle ${wrong.aoiShiftDeg}, MSE ${wrong.mse.toFixed(2)}`);
  for (const d of [100, 150, 200, 450]) {
    const r = runAutofit(data([d], 0), { layers: [nk(N, [1, 500])], oxideNm: 2 });
    check(`D12 known n, k ${d} nm, range 1-500, angle off`, Math.abs(r.thicknessNm - d) <= 0.05 && r.aoiShiftDeg === 0, `d ${r.thicknessNm.toFixed(3)} nm, MSE ${r.mse.toFixed(2)}`);
  }
}

if (want('D13')) {
  const ox = getOxideMaterial(DEFAULT_OXIDE_MATERIAL), up = filmN(1.6);
  const low = (wl: number) => new Complex(1.44 + 0.004 * (1000 / wl) ** 2, 0), high = (wl: number) => new Complex(1.98 + 0.012 * (1000 / wl) ** 2, 0);
  const data = (ds: number[], fs: ((wl: number) => Complex)[], shift = 0): PsiDeltaPoint[] => {
    const g = rngOf(130);
    return AOIS.flatMap(aoi => WL.map(wl => {
      const si = getSiliconOpticalConstants(wl), o = ox.calculate(wl);
      const r = solveEllipsometryTMM(new Complex(1, 0), [...ds.map((d, i) => ({ thicknessNm: d, N: fs[i](wl), name: `f${i}` })), { thicknessNm: 2, N: new Complex(o.n, o.k), name: 'ox' }], new Complex(si.n, si.k), wl, aoi + shift);
      return { wavelengthNm: wl, aoiDeg: aoi, psiDeg: r.psiDeg + 0.02 * g(), deltaDeg: r.deltaDeg + 0.06 * g() };
    }));
  };
  const nk = (f: (wl: number) => Complex, rangeNm: [number, number] | null) => spec({ model: 'nk', rangeNm, nk: { wavelengthNm: WL, n: WL.map(w => f(w).re), k: WL.map(w => f(w).im) } });
  const one = (name: string, ds: number[], fs: ((wl: number) => Complex)[], range: [number, number] | null, shift = 0) => {
    const r = runAutofit(data(ds, fs, shift), { layers: fs.map(f => nk(f, range)), oxideNm: 2, ...(shift ? { fitAoiShift: true } : {}) }), got = r.stack!.solutions[0].layers.map(l => l.thicknessNm);
    check(`D13 ${name}, ${ds.join(' / ')} nm`, got.every((v, i) => Math.abs(v - ds[i]) <= Math.max(0.3, 0.005 * ds[i])) && Math.abs(r.aoiShiftDeg - shift) <= 0.01 && r.mse < 1.5,
      `${got.map(v => v.toFixed(2)).join(' / ')} nm, angle ${r.aoiShiftDeg.toFixed(3)}, MSE ${r.mse.toFixed(2)}, ${r.seconds.toFixed(1)} s`);
  };
  for (const ds of [[10, 20], [40, 60], [100, 150], [300, 80], [20, 400], [250, 350]]) { one('two known layers, 1-500', ds, [up, low], [1, 500]); one('the same, high n on top', ds, [high, low], [1, 500]); }
  one('two known layers, no range', [700, 1200], [up, low], null);
  one('two known layers, 1-500, angle -0.2', [100, 150], [up, low], [1, 500], -0.2);
  one('three known layers, 1-500', [60, 120, 200], [up, low, high], [1, 500]);
}

if (want('D4')) {
  const dir = resolve('.qa/thinfilm_baseline');
  let base: { run: typeof runAutofit; lib: Parameters<typeof exportsOf>[0] } | null = null;
  try {
    rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
    const list = execFileSync('git', ['ls-tree', '-r', '--name-only', BASE_COMMIT, 'src'], { encoding: 'utf8' }).split('\n').filter(f => /\.(ts|tsx|json)$/.test(f));
    const { writeFileSync } = await import('node:fs');
    for (const f of list) { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), execFileSync('git', ['show', `${BASE_COMMIT}:${f}`], { maxBuffer: 1 << 28 })); }
    const load = (f: string) => import(pathToFileURL(join(dir, f)).href);
    base = { run: (await load('src/autofit/target.ts')).runAutofit, lib: await load('src/autofit/exports.ts') };
  } catch (e) { console.log(`SKIP  D4：讀不到基準版本 ${BASE_COMMIT}（${e instanceof Error ? e.message.split('\n')[0] : String(e)}）`); }
  if (base) {
    const transparent = synth(7, { d: 90, n: 1.6 }), uv = synth(8, { d: 60, n: 1.7 }), ultra = synth(9, { d: 7, n: 1.6 });
    const cases: [string, PsiDeltaPoint[], Partial<AutofitOptions>][] = [
      ['B-Spline default', uv, { layers: [spec()] }],
      ['B-Spline ultra-thin', ultra, { layers: [spec()], oxideNm: 2 }],
      ['Cauchy', transparent, { layers: [spec({ model: 'cauchy' })], fitMinNm: 400 }],
      ['Tauc-Lorentz', uv, { layers: [spec({ model: 'tauc-lorentz', oscCount: 1 })] }],
    ];
    for (const [name, pts, o] of cases) {
      const now = runAutofit(pts, o), was = base.run(pts, o);
      const same = noTime(now) === noTime(was), files = exportsOf({ nkCsv, psiDeltaCsv, summaryText }, now) === exportsOf(base.lib, was);
      check(`D4 ${name}`, same && files, `result ${same ? 'identical' : 'DIFFERS'}, CSV + summary ${files ? 'identical' : 'DIFFER'}, d ${now.thicknessNm.toFixed(3)} nm`);
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

if (want('D5')) {
  if (!existsSync(LOCAL)) console.log(`SKIP  D5：沒有本機設定檔 ${LOCAL}`);
  else {
    const cfg = JSON.parse(readFileSync(LOCAL, 'utf8'));
    const se = (f: string) => { const b = readFileSync(join(cfg.dir, f)); return readSeFile(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer).points; };
    const blank = { name: cfg.blank, points: se(cfg.blank) };
    const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol + 1e-9;
    const table: string[] = [];
    for (const c of cfg.cases) {
      const r = runAutofit(se(c.file), { layers: [spec()], fitMinNm: cfg.fitMinNm, fitMaxNm: cfg.fitMaxNm,
        thinFilm: { refNm: cfg.refNm, n: cfg.n, nSource: 'assumed', kZeroAboveNm: c.kZero ? cfg.kZeroNm : null, blank, subtractBlank: c.subtract } });
      const t = r.thinFilm!, e = c.expect, parts: string[] = [];
      let ok = true;
      const say = (label: string, got: number, exp: number, tol: number) => { if (!near(got, exp, tol)) ok = false; parts.push(`${label} ${got.toFixed(3)} (期望 ${exp})`); };
      say('空白 SiO2', t.blank!.oxideNm, cfg.blankExpect.oxideNm, 0.03); say('界面', t.blank!.interfaceNm, cfg.blankExpect.interfaceNm, 0.03);
      say('偏移', t.blank!.aoiShiftDeg, cfg.blankExpect.aoiShiftDeg, 0.005); say('空白 MSE', t.blank!.mse, cfg.blankExpect.mse, 0.05);
      if (e.d !== undefined) say('膜厚', r.thicknessNm, e.d, 0.05);
      if (e.mse !== undefined) say('MSE', r.mse, e.mse, 0.05);
      if (e.range) { const got = t.range.map(q => q.thicknessNm ?? NaN).sort((a, b) => a - b); say('範圍下', got[0], e.range[0], 0.05); say('範圍上', got[1], e.range[1], 0.05); }
      const [bLo, bHi] = cfg.falseKBandNm, band = r.k.filter((_, i) => r.wavelengthNm[i] >= bLo && r.wavelengthNm[i] <= bHi), kMax = Math.max(...band);
      if (e.fakeK !== undefined) { if (!(kMax >= e.fakeK)) ok = false; parts.push(`${bLo}–${bHi} nm max k ${kMax.toFixed(4)} (期望 ≥ ${e.fakeK})`); }
      if (c.kZero) { if (kMax !== 0) ok = false; parts.push(`${bLo}–${bHi} nm max k ${kMax}`); }
      check(`D5 ${c.id}`, ok, parts.join('; '));
      table.push(`${c.id}\td ${r.thicknessNm.toFixed(3)}\tMSE ${r.mse.toFixed(3)}\trange ${t.range.map(q => q.thicknessNm?.toFixed(3)).join(' / ')}\tkref ${t.kRef.toFixed(4)}\toff ${t.aoiShiftDeg.toFixed(3)}\t${r.seconds.toFixed(1)} s\twarnings ${r.warnings.length}`);
    }
    console.log(table.join('\n'));
  }
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
process.exitCode = failures ? 1 : 0;
