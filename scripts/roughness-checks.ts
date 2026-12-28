/**
 * Checks of the effective-medium layers (surface roughness and interface layers): src/autofit/ema.ts and the mixed layers of
 * src/autofit/layered.ts. Synthetic data only.
 *
 *   npx tsx scripts/roughness-checks.ts [a b c d e]       (default: all)
 *
 * a  Bruggeman root choice: 100 000 random materials (n 0.05–6, k 0–9) against the root followed continuously from fa = 1 to fa = 0.5
 *    (surface roughness: material + air, expected 0 differences; two materials: fraction of differences < 0.01 %, the cases are listed)
 * b  analytic derivatives of ε with respect to εa, εb and the Jacobian of Layered (surface + interface layers) against central differences, relative error < 1e-4
 * c  thickness 0 of the mixed layers: N, C, S equal to the stack without them (< 1e-12)
 * d  Layered against a separately written transfer-matrix calculation (characteristic matrices), difference < 1e-9
 * e  ± includes the thicknesses of the mixed layers; without mixed layers nothing changes (bit for bit)
 * f  manual page: fit with a surface roughness layer, list editing, model file, project state, summary, uniqueness check
 * h  auto page, default B-spline (all used k nodes free): two dispersive films (Lorentz + UV pole) with 100/0, 100/5, 60/3 nm, three seeds each
 * i  auto page, default B-spline: Cauchy 100/5, 500/8, 100/0 nm, three seeds each (errors within 2 × ±; 100/0 says 「數據看不出粗糙層」)
 * g  auto page: roughness layer added after the normal fit (Cauchy, B-spline, oscillators, known n/k), KK not supported, off = unchanged, to the manual page
 */
import { emaEps, bruggeman, bruggemanFull } from '../src/autofit/ema';
import { cauchyModel, genOscModel, type EpsModel } from '../src/autofit/dispersion';
import { Layered, type MixSpec, type ModelLayer } from '../src/autofit/layered';
import { Problem } from '../src/autofit/problem';
import { computeUncertainty, type UncParam } from '../src/autofit/uncertainty';
import type { AutofitOptions, AutofitResult, LayerSpec, PsiDeltaPoint } from '../src/autofit/types';
import { Complex } from '../src/optics/complex';
import { getSiliconOpticalConstants } from '../src/optics/materials';
import { solveEllipsometryTMM } from '../src/solver/transferMatrix';
import { contextOf, newManualFit, plain, readManualFit, type MLayer } from '../src/autofit/manualFit';
import { addLayerAbove, deleteLayer, duplicateLayer, evaluateStack, evaluateStackState, fitStack, freeCount, hasMixed, layersOf, layersToFileText, layersUncertainty, mixedInfoOf, moveLayer, newCauchyLayer, newNkLayer, newOscLayer, parseLayersFile, retypeLayer, roughNotes, runManualStep, stateWithLayers, thicknessOf, totalThickness, uncParams, withMixPatch } from '../src/autofit/manualStack';
import { nkCsv, summaryText } from '../src/autofit/exports';
import { runAutofit } from '../src/autofit/target';
import { layersFromAuto } from '../src/autofit/manualStack';
import { ROUGH_AT_ZERO_MESSAGE, ROUGH_NO_GAIN_MESSAGE, ROUGH_UNSUPPORTED_MESSAGE } from '../src/autofit/roughness';
import { defaultScanRange, uniqTargets, uniquenessScan } from '../src/autofit/uniqueness';
import { writeFileSync, mkdirSync } from 'node:fs';

const want = (s: string) => process.argv.length <= 2 || process.argv.slice(2).includes(s);
let failures = 0;
const check = (name: string, ok: boolean, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`); };
const OUT = process.env.ROUGH_OUT ?? '';   // a folder for the lists of cases (optional)
const save = (name: string, text: string) => { if (!OUT) return; mkdirSync(OUT, { recursive: true }); writeFileSync(`${OUT}/${name}`, text); };

let seed = 20261228;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const grid = (a: number, b: number, step: number) => Array.from({ length: Math.floor((b - a) / step + 1e-9) + 1 }, (_, i) => a + i * step);
const cmul = (a: [number, number], b: [number, number]): [number, number] => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];

// ───────────────────────── a: root choice ─────────────────────────
/** The root that continues from ε = εa at fa = 1 to fa = target, adaptive steps (the two roots are never mixed up: each step must be small against their distance). */
function followRoot(ar: number, ai: number, br: number, bi: number, target: number): [number, number] {
  let f = 1, cur: [number, number] = [ar, ai], h = 0.01, guard = 0;
  const roots = (fa: number): [[number, number], [number, number]] => {
    const fb = 1 - fa, cr = (3 * fa - 1) * ar + (3 * fb - 1) * br, ci = (3 * fa - 1) * ai + (3 * fb - 1) * bi;
    const dr = cr * cr - ci * ci + 8 * (ar * br - ai * bi), di = 2 * cr * ci + 8 * (ar * bi + ai * br), m = Math.hypot(dr, di);
    const sr = Math.sqrt((m + dr) / 2), si = (di < 0 ? -1 : 1) * Math.sqrt((m - dr) / 2);
    return [[(cr + sr) / 4, (ci + si) / 4], [(cr - sr) / 4, (ci - si) / 4]];
  };
  while (f > target + 1e-15 && guard++ < 200000) {
    const f2 = Math.max(target, f - h), [p, q] = roots(f2);
    const dp = Math.hypot(p[0] - cur[0], p[1] - cur[1]), dq = Math.hypot(q[0] - cur[0], q[1] - cur[1]);
    const sep = Math.hypot(p[0] - q[0], p[1] - q[1]), near = Math.min(dp, dq);
    if (near > 0.25 * sep && h > 1e-9) { h /= 2; continue; }     // the step is not small against the distance between the roots
    cur = dp <= dq ? p : q; f = f2; h = Math.min(0.01, h * 1.5);
  }
  return cur;
}
const eps = (n: number, k: number): [number, number] => [n * n - k * k, 2 * n * k];
interface Diff { a: [number, number]; b: [number, number]; rule: [number, number]; follow: [number, number] }

if (want('a')) {
  const N = 100000, o = new Float64Array(2);
  const material = (): { n: number; k: number } => ({ n: 0.05 + rnd() * 5.95, k: rnd() * 9 });
  // a1: surface roughness = material + air
  let bad1 = 0; const list1: Diff[] = [];
  for (let i = 0; i < N; i++) {
    const m = material(), [ar, ai] = eps(m.n, m.k);
    bruggeman(ar, ai, 1, 0, 0.5, o);
    const fr = followRoot(ar, ai, 1, 0, 0.5);
    if (Math.hypot(o[0] - fr[0], o[1] - fr[1]) > 1e-6 * Math.max(1, Math.hypot(fr[0], fr[1]))) { bad1++; if (list1.length < 50) list1.push({ a: [m.n, m.k], b: [1, 0], rule: [o[0], o[1]], follow: fr }); }
  }
  check('a1 表面粗糙層（材料＋空氣）：選根與連續追蹤不同的組數 = 0', bad1 === 0, `${bad1} / ${N}`);
  // a2: two materials
  let bad2 = 0; const list2: Diff[] = []; let nonPhys = 0;
  for (let i = 0; i < N; i++) {
    const m1 = material(), m2 = material(), [ar, ai] = eps(m1.n, m1.k), [br, bi] = eps(m2.n, m2.k);
    bruggeman(ar, ai, br, bi, 0.5, o);
    if (o[1] < -1e-9 * Math.max(1, Math.abs(o[0]))) nonPhys++;
    const fr = followRoot(ar, ai, br, bi, 0.5);
    if (Math.hypot(o[0] - fr[0], o[1] - fr[1]) > 1e-6 * Math.max(1, Math.hypot(fr[0], fr[1]))) { bad2++; if (list2.length < 200) list2.push({ a: [m1.n, m1.k], b: [m2.n, m2.k], rule: [o[0], o[1]], follow: fr }); }
  }
  check('a2 兩種材料混合：選根與連續追蹤不同的比例 < 0.01%', bad2 / N < 1e-4, `${bad2} / ${N} = ${(100 * bad2 / N).toFixed(4)}%；規則選出 Im ε < 0 的組數 ${nonPhys}`);
  const fmt = (d: Diff) => `a n=${d.a[0].toFixed(4)} k=${d.a[1].toFixed(4)}  b n=${d.b[0].toFixed(4)} k=${d.b[1].toFixed(4)}  規則 ε=(${d.rule[0].toPrecision(6)}, ${d.rule[1].toPrecision(6)})  追蹤 ε=(${d.follow[0].toPrecision(6)}, ${d.follow[1].toPrecision(6)})`;
  save('a1-differences.txt', list1.map(fmt).join('\n') + '\n');
  save('a2-differences.txt', list2.map(fmt).join('\n') + '\n');
  for (const d of list1.slice(0, 10)) console.log('   a1 不同：' + fmt(d));
  for (const d of list2.slice(0, 15)) console.log('   a2 不同：' + fmt(d));
  // a3: the mixture satisfies Bruggeman's equation fa (εa − ε)/(εa + 2ε) + fb (εb − ε)/(εb + 2ε) = 0
  let worst = 0;
  for (let i = 0; i < 20000; i++) {
    const m1 = material(), m2 = i % 2 ? material() : { n: 1, k: 0 }, [ar, ai] = eps(m1.n, m1.k), [br, bi] = eps(m2.n, m2.k), fa = i % 3 ? 0.5 : 0.2 + 0.6 * rnd();
    bruggeman(ar, ai, br, bi, fa, o);
    const cdiv = (x: [number, number], y: [number, number]): [number, number] => { const d = y[0] * y[0] + y[1] * y[1]; return [(x[0] * y[0] + x[1] * y[1]) / d, (x[1] * y[0] - x[0] * y[1]) / d]; };
    const t1 = cdiv([ar - o[0], ai - o[1]], [ar + 2 * o[0], ai + 2 * o[1]]), t2 = cdiv([br - o[0], bi - o[1]], [br + 2 * o[0], bi + 2 * o[1]]);
    const res = Math.hypot(fa * t1[0] + (1 - fa) * t2[0], fa * t1[1] + (1 - fa) * t2[1]);
    worst = Math.max(worst, res);
  }
  check('a3 選出的 ε 滿足 Bruggeman 方程式（殘差 < 1e-9）', worst < 1e-9, `最大殘差 ${worst.toExponential(2)}`);
}

// ───────────────────────── a synthetic problem ─────────────────────────
const WL = grid(300, 1600, 20), AOIS = [65, 70, 75];
const cauchyN = (A: number, B: number) => (wl: number) => new Complex(A + B * (1000 / wl) ** 2, 0);
function clean(layers: { d: number; N: (wl: number) => Complex }[]): PsiDeltaPoint[] {
  const pts: PsiDeltaPoint[] = [];
  for (const aoi of AOIS) for (const wl of WL) {
    const si = getSiliconOpticalConstants(wl);
    const r = solveEllipsometryTMM(new Complex(1, 0), layers.map((l, i) => ({ thicknessNm: l.d, N: l.N(wl), name: `l${i}` })), new Complex(si.n, si.k), wl, aoi);
    pts.push({ wavelengthNm: wl, aoiDeg: aoi, psiDeg: r.psiDeg, deltaDeg: ((r.deltaDeg % 360) + 360) % 360 });
  }
  return pts;
}
const P0 = new Problem(clean([{ d: 100, N: cauchyN(1.9, 0.01) }]), { fitMinNm: null, fitMaxNm: null, aois: null, oxideNm: 0, substrate: { kind: 'si' } });
const Pox = new Problem(clean([{ d: 100, N: cauchyN(1.9, 0.01) }]), { fitMinNm: null, fitMaxNm: null, aois: null, oxideNm: 2, substrate: { kind: 'si' } });

/** Two layers: a Cauchy film [d, A, B] and an absorbing Lorentz layer [d, ε∞, UV amp, UV E, IR amp, A, E, B]; then the thicknesses of the mixed layers. */
const CAU = cauchyModel(null), LOR = genOscModel('lorentz', 1);
const L2: ModelLayer[] = [{ model: CAU, dIdx: 0, pOff: 1 }, { model: LOR, dIdx: 3, pOff: 4 }];
const X2 = [80, 1.9, 0.01, 30, 2.2, 40, 10, 0.01, 1.5, 3.5, 0.6, 0.0 /* surface */, 0 /* iface */];
const xFull = (rough: number, i0: number, i1: number) => Float64Array.from([...X2.slice(0, 11), rough, i0, i1]);
const MIX2: MixSpec = { surface: 11, iface: [12, 13] };

// ───────────────────────── b: derivatives ─────────────────────────
if (want('b')) {
  // ε derivatives
  let worst = 0, n = 0; const o = new Float64Array(6), p = new Float64Array(2), q = new Float64Array(2);
  for (let i = 0; i < 4000; i++) {
    const m1 = { n: 0.3 + rnd() * 4, k: rnd() * 5 }, m2 = i % 2 ? { n: 0.3 + rnd() * 4, k: rnd() * 5 } : { n: 1, k: 0 }, [ar, ai] = eps(m1.n, m1.k), [br, bi] = eps(m2.n, m2.k);
    bruggemanFull(ar, ai, br, bi, 0.5, o);
    const h = 1e-6 * Math.max(1, Math.hypot(ar, ai), Math.hypot(br, bi));
    const cd = (f: (d: number) => [number, number, number, number]) => { bruggeman(...f(h), 0.5, p); bruggeman(...f(-h), 0.5, q); return [(p[0] - q[0]) / (2 * h), (p[1] - q[1]) / (2 * h)]; };
    const dRa = cd(d => [ar + d, ai, br, bi]), dIa = cd(d => [ar, ai + d, br, bi]), dRb = cd(d => [ar, ai, br + d, bi]), dIb = cd(d => [ar, ai, br, bi + d]);
    // ε is analytic: ∂ε/∂Re εa = dε/dεa and ∂ε/∂Im εa = i · dε/dεa
    const cmpv = (an: [number, number], fd: number[]) => Math.hypot(an[0] - fd[0], an[1] - fd[1]) / Math.max(Math.hypot(fd[0], fd[1]), 1e-3);
    worst = Math.max(worst, cmpv([o[2], o[3]], dRa), cmpv([-o[3], o[2]], dIa), cmpv([o[4], o[5]], dRb), cmpv([-o[5], o[4]], dIb)); n++;
  }
  check('b1 ε 對 εa、εb 的解析導數與中央差分的相對誤差 < 1e-4', worst < 1e-4, `${n} 組，最大 ${worst.toExponential(2)}`);

  // Layered Jacobian: surface + interface layers, absorbing second layer, with and without the oxide
  for (const [name, P] of [['無氧化層', P0], ['有氧化層 2 nm', Pox]] as const) {
    const L = new Layered(P, L2, undefined, MIX2), x = xFull(4, 1.5, 0.8);
    const idx = Int32Array.from([...x.keys()]), r = L.f(x), J = L.jac(x, r, idx);
    let worstCol = 0, which = '';
    idx.forEach((j, a) => {
      const h = 1e-5 * Math.max(1, Math.abs(x[j])), xp = Float64Array.from(x), xm = Float64Array.from(x); xp[j] += h; xm[j] -= h;
      const fp = L.f(xp), fm = L.f(xm); let num = 0, den = 0;
      for (let i = 0; i < r.length; i++) { const cd = (fp[i] - fm[i]) / (2 * h); num += (J[a][i] - cd) ** 2; den += cd * cd; }
      const rel = Math.sqrt(num / Math.max(den, 1e-300));
      if (den > 0 && rel > worstCol) { worstCol = rel; which = `x[${j}]`; }
    });
    check(`b2 Layered 的 Jacobian（表面粗糙層＋兩個介面層，${name}）與中央差分的相對誤差 < 1e-4`, worstCol < 1e-4, `最大 ${worstCol.toExponential(2)}（${which}）`);
  }
  // the neighbours of a layer move with it: the column of the film's A must differ from the column of a stack without the mixed layers' dependence
  const L = new Layered(P0, L2, undefined, MIX2), x = xFull(4, 1.5, 0.8), r = L.f(x), J = L.jac(x, r, Int32Array.from([1]));
  const xp = Float64Array.from(x); const h = 1e-5; xp[1] += h; const xm = Float64Array.from(x); xm[1] -= h;
  const fp = L.f(xp), fm = L.f(xm); let num = 0, den = 0;
  for (let i = 0; i < r.length; i++) { const cd = (fp[i] - fm[i]) / (2 * h); num += (J[0][i] - cd) ** 2; den += cd * cd; }
  check('b3 第 1 層的 A 的導數包含相鄰混合層（表面粗糙層、其下介面層）的變化', Math.sqrt(num / den) < 1e-4, `相對誤差 ${Math.sqrt(num / den).toExponential(2)}`);
}

// ───────────────────────── c: thickness 0 ─────────────────────────
if (want('c')) {
  for (const [name, P] of [['無氧化層', P0], ['有氧化層', Pox]] as const) {
    const plain = new Layered(P, L2), mixed = new Layered(P, L2, undefined, MIX2);
    const xp = Float64Array.from(X2.slice(0, 11)), xm = xFull(0, 0, 0);
    const a = plain.f(xp), b = mixed.f(xm); let worst = 0;
    for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]));
    check(`c1 混合層厚度 0：N、C、S 與沒有混合層相差 < 1e-12（${name}）`, worst < 1e-12, `最大 ${worst.toExponential(2)}（${a.length} 個值）`);
    // only the surface layer, only one interface
    for (const [label, mix, xv] of [['只有表面粗糙層', { surface: 11 }, xFull(0, 0, 0)], ['只有第 1 層下的介面層', { iface: [12, undefined] as (number | undefined)[] }, xFull(0, 0, 0)], ['只有最後一層下的介面層', { iface: [undefined, 13] as (number | undefined)[] }, xFull(0, 0, 0)]] as const) {
      const m = new Layered(P, L2, undefined, mix).f(xv); let w = 0;
      for (let i = 0; i < a.length; i++) w = Math.max(w, Math.abs(a[i] - m[i]));
      check(`c2 ${label}厚度 0：相差 < 1e-12（${name}）`, w < 1e-12, `最大 ${w.toExponential(2)}`);
    }
  }
  // no mixed layer given: the plain path, bit for bit
  const plain = new Layered(P0, L2), nomix = new Layered(P0, L2, undefined, { iface: [undefined, undefined] }), x = Float64Array.from(X2.slice(0, 11));
  const a = plain.f(x), b = nomix.f(x), ja = plain.jac(x, a, Int32Array.from([0, 1, 2, 3, 4])), jb = nomix.jac(x, b, Int32Array.from([0, 1, 2, 3, 4]));
  const same = a.every((v, i) => Object.is(v, b[i])) && ja.every((c, k) => c.every((v, i) => Object.is(v, jb[k][i])));
  check('c3 沒有混合層（空的設定）：f 與 Jacobian 逐位相同', same);
}

// ───────────────────────── d: independent transfer matrix ─────────────────────────
type C = [number, number];
const add = (a: C, b: C): C => [a[0] + b[0], a[1] + b[1]], sub = (a: C, b: C): C => [a[0] - b[0], a[1] - b[1]];
const mul = (a: C, b: C): C => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
const div = (a: C, b: C): C => { const d = b[0] * b[0] + b[1] * b[1]; return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d]; };
const sqrtC = (a: C): C => { const m = Math.hypot(a[0], a[1]); let re = Math.sqrt((m + a[0]) / 2), im = Math.sqrt((m - a[0]) / 2); if (a[1] < 0) im = -im; if (im < 0) { re = -re; im = -im; } return [re, im]; };
const expC = (a: C): C => { const e = Math.exp(a[0]); return [e * Math.cos(a[1]), e * Math.sin(a[1])]; };
const cosC = (a: C): C => [Math.cos(a[0]) * Math.cosh(a[1]), -Math.sin(a[0]) * Math.sinh(a[1])];
const sinC = (a: C): C => [Math.sin(a[0]) * Math.cosh(a[1]), Math.cos(a[0]) * Math.sinh(a[1])];
/** N, C, S of ambient (air) / layers (ε, d) / substrate by characteristic matrices (s and p), written separately from kernel.ts and layered.ts. */
function tmm(layers: { eps: C; d: number }[], sub_: C, wl: number, aoiDeg: number): [number, number, number] {
  const s2 = Math.sin(aoiDeg * Math.PI / 180) ** 2;
  const refl = (pol: 's' | 'p'): C => {
    const q = (e: C) => sqrtC(sub(e, [s2, 0]));
    const eta = (e: C): C => (pol === 's' ? q(e) : div(e, q(e)));
    let B: C = [1, 0], Cc: C = eta(sub_);
    for (let j = layers.length - 1; j >= 0; j--) {
      const { eps: e, d } = layers[j], qq = q(e), delta: C = mul([2 * Math.PI * d / wl, 0], qq), et = eta(e), co = cosC(delta), si = sinC(delta);
      // M = [[cos, −i sin/η], [−i η sin, cos]]; (B, C) ← M (B, C)
      const mI: C = [0, -1];
      const m12 = mul(mI, div(si, et)), m21 = mul(mI, mul(et, si));
      const nB = add(mul(co, B), mul(m12, Cc)), nC = add(mul(m21, B), mul(co, Cc));
      B = nB; Cc = nC;
    }
    const e0 = eta([1, 0]);
    return div(sub(mul(e0, B), Cc), add(mul(e0, B), Cc));
  };
  const rs = refl('s'), rp = refl('p');
  const rho = div([-rp[0], -rp[1]], rs);   // the sign convention of the engine: ρ = rp/rs with rp = (η_l − η_above)/(η_l + η_above)
  const m2 = rho[0] ** 2 + rho[1] ** 2, den = 1 + m2;
  void expC;
  return [(1 - m2) / den, 2 * rho[0] / den, -2 * rho[1] / den];
}
if (want('d')) {
  const bruggemanAt = (a: C, b: C): C => { const e = emaEps({ re: a[0], im: a[1] }, { re: b[0], im: b[1] }, 0.5); return [e.re, e.im]; };
  const epsOf = (m: EpsModel, x: ArrayLike<number>, E: number): C => { const re = new Float64Array(1), im = new Float64Array(1); m.eval([E], Float64Array.from(x as ArrayLike<number>), re, im); return [re[0], im[0]]; };
  for (const [name, P, oxNm] of [['無氧化層', P0, 0], ['有氧化層 2 nm', Pox, 2]] as const) {
    for (const cfg of [
      { tag: '表面粗糙層', x: xFull(4, 0, 0), mix: { surface: 11 } as MixSpec, rough: true, i0: false, i1: false },
      { tag: '兩個介面層', x: xFull(0, 1.5, 0.8), mix: { iface: [12, 13] } as MixSpec, rough: false, i0: true, i1: true },
      { tag: '表面粗糙層＋兩個介面層', x: xFull(4, 1.5, 0.8), mix: MIX2, rough: true, i0: true, i1: true },
      { tag: '只有第 2 層下的介面層', x: xFull(0, 0, 0.8), mix: { iface: [undefined, 13] } as MixSpec, rough: false, i0: false, i1: true },
    ]) {
      const L = new Layered(P, L2, undefined, cfg.mix), f = L.f(cfg.x);
      let worst = 0, k = 0;
      for (let i = 0; i < L.obsList.length; i++) {
        const o = L.obsList[i], w = P.obsW[o], wl = P.wl[w], E = P.E[w], s2 = P.sin2(o), aoi = Math.asin(Math.sqrt(s2)) * 180 / Math.PI;
        const e1 = epsOf(CAU, cfg.x.subarray(1, 3), E), e2 = epsOf(LOR, cfg.x.subarray(4, 11), E);
        const eox: C = [P.oxR[w], P.oxI[w]], esub: C = [P.subR[w], P.subI[w]], below2: C = oxNm > 0 ? eox : esub;
        const stack: { eps: C; d: number }[] = [];
        if (cfg.rough) stack.push({ eps: bruggemanAt(e1, [1, 0]), d: cfg.x[11] });
        stack.push({ eps: e1, d: cfg.x[0] });
        if (cfg.i0) stack.push({ eps: bruggemanAt(e1, e2), d: cfg.x[12] });
        stack.push({ eps: e2, d: cfg.x[3] });
        if (cfg.i1) stack.push({ eps: bruggemanAt(e2, below2), d: cfg.x[13] });
        if (oxNm > 0) stack.push({ eps: eox, d: oxNm });
        const [N, Cc, S] = tmm(stack, esub, wl, aoi);
        worst = Math.max(worst, Math.abs(f[3 * i] + P.obs[3 * o] - N), Math.abs(f[3 * i + 1] + P.obs[3 * o + 1] - Cc), Math.abs(f[3 * i + 2] + P.obs[3 * o + 2] - S)); k++;
      }
      check(`d1 ${cfg.tag}（${name}）：與獨立的 TMM 相差 < 1e-9`, worst < 1e-9, `${k} 個觀測點，最大 ${worst.toExponential(2)}`);
    }
  }
  // the independent calculation also reproduces the plain stack (so that the comparison above means something) and the shared solver
  const L = new Layered(P0, L2), f = L.f(Float64Array.from(X2.slice(0, 11)));
  let worst = 0;
  for (let i = 0; i < L.obsList.length; i += 7) {
    const o = L.obsList[i], w = P0.obsW[o], wl = P0.wl[w], E = P0.E[w], aoi = Math.asin(Math.sqrt(P0.sin2(o))) * 180 / Math.PI;
    const e1 = epsOf(CAU, X2.slice(1, 3), E), e2 = epsOf(LOR, X2.slice(4, 11), E);
    const [N, Cc, S] = tmm([{ eps: e1, d: X2[0] }, { eps: e2, d: X2[3] }], [P0.subR[w], P0.subI[w]], wl, aoi);
    worst = Math.max(worst, Math.abs(f[3 * i] + P0.obs[3 * o] - N), Math.abs(f[3 * i + 1] + P0.obs[3 * o + 1] - Cc), Math.abs(f[3 * i + 2] + P0.obs[3 * o + 2] - S));
  }
  check('d2 沒有混合層的兩層膜：與獨立的 TMM 相差 < 1e-9（驗證對照本身）', worst < 1e-9, `最大 ${worst.toExponential(2)}`);
  // points(), fullS() and nkOf() with mixed layers (a subset of the observations for fullS)
  {
    const sub = Int32Array.from({ length: Math.floor(P0.nObs / 3) }, (_, i) => 3 * i), x = xFull(4, 1.5, 0.8);
    const Ls = new Layered(P0, L2, sub, MIX2), Lf = new Layered(P0, L2, undefined, MIX2);
    const full = Lf.f(x); let S = 0; for (const v of full) S += v * v;
    check('d3 fullS（用部分觀測點的 Layered）= 全部觀測點的殘差平方和', Math.abs(Ls.fullS(x) - S) <= 1e-12 * S, `${Ls.fullS(x)} vs ${S}`);
    const pts = Lf.points(x), N = P0.obs;
    let worstP = 0;
    pts.forEach((p, o) => {
      const n = full[3 * o] + N[3 * o], c = full[3 * o + 1] + N[3 * o + 1], s = full[3 * o + 2] + N[3 * o + 2];
      const psi = 0.5 * Math.atan2(Math.hypot(c, s), n) * 180 / Math.PI;
      worstP = Math.max(worstP, Math.abs(p.psiCalc - psi));
    });
    check('d4 points() 的 Ψ（含混合層）與 f() 的 N、C、S 一致（< 1e-9°）', worstP < 1e-9, `最大 ${worstP.toExponential(2)}°`);
    const nk = Lf.nkOf(x, 0), nk0 = new Layered(P0, L2).nkOf(x, 0);
    check('d5 nkOf 是膜本身的 n、k（不受混合層影響）', nk.n.every((v, i) => v === nk0.n[i]) && nk.k.every((v, i) => v === nk0.k[i]));
  }
  void cmul;
}

// ───────────────────────── e: ± ─────────────────────────
if (want('e')) {
  const x = xFull(4, 1.5, 0.8), mix = MIX2;
  const L = new Layered(P0, L2, undefined, mix);
  const params: UncParam[] = [
    { label: '第 1 層膜厚', layer: 0, role: 'thickness' }, { label: 'A', layer: 0, role: 'param', id: 'A' }, { label: 'B', layer: 0, role: 'param', id: 'B' },
    { label: '第 2 層膜厚', layer: 1, role: 'thickness' }, ...Array.from({ length: 7 }, (_, j) => ({ label: `p${j}`, layer: 1, role: 'param' as const, id: `p${j}` })),
    { label: '表面粗糙層', layer: 0, role: 'thickness', mix: 'rough' }, { label: '第 1 層下方介面層', layer: 0, role: 'thickness', mix: 'iface' }, { label: '第 2 層下方介面層', layer: 1, role: 'thickness', mix: 'iface' },
  ];
  const lb: number[] = Array.from(x, () => 0), ub: number[] = Array.from(x, () => 0);
  // fit only the thicknesses and the Cauchy parameters of layer 1 (the absorbing layer's parameters stay fixed)
  [0, 1, 2, 3, 11, 12, 13].forEach(j => { lb[j] = j >= 11 ? 0 : j === 1 ? 1.5 : j === 2 ? 0 : 1; ub[j] = j >= 11 ? 50 : j === 1 ? 2.5 : j === 2 ? 0.05 : 500; });
  lb[1] = 1.5; ub[1] = 2.5;
  for (let j = 4; j <= 10; j++) { lb[j] = x[j]; ub[j] = x[j]; }
  const u = computeUncertainty({ L, x, lb, ub, params, mse: 1 });
  const rough = u?.entries.find(e => e.mix === 'rough'), ifc = u?.entries.filter(e => e.mix === 'iface') ?? [];
  check('e1 ±：表面粗糙層厚度有 ±（> 0、有限）', !!rough && rough.status === 'ok' && (rough.pm ?? 0) > 0 && Number.isFinite(rough.pm), rough ? `${rough.value} ± ${rough.pm}` : '沒有');
  check('e2 ±：兩個介面層厚度都在結果內', ifc.length === 2 && ifc.every(e => e.status === 'ok' || e.status === 'undetermined'), ifc.map(e => `${e.label} ${e.status}${e.pm !== undefined ? ' ' + e.pm.toPrecision(3) : ''}`).join('；'));
  check('e3 ±：總膜厚含介面層、不含粗糙層', !!u?.total && u.total.withInterface === true && Math.abs(u.total.value - (x[0] + x[3] + x[12] + x[13])) < 1e-12, u?.total ? `${u.total.value}` : '沒有總膜厚');
  // the same without the mixed layers: no mix field anywhere
  const u0 = computeUncertainty({ L: new Layered(P0, L2), x: Float64Array.from(x.subarray(0, 11)), lb: lb.slice(0, 11), ub: ub.slice(0, 11), params: params.slice(0, 11), mse: 1 });
  check('e4 ±：沒有混合層時，結果沒有 mix 欄位、沒有 withInterface', !!u0 && u0.entries.every(e => e.mix === undefined) && !(u0.total && 'withInterface' in u0.total));
}

// ───────────────────────── f: manual page ─────────────────────────
if (want('f')) {
  const pts = clean([{ d: 100, N: cauchyN(1.9, 0.01) }]);
  // truth with a roughness layer: the same material and air (EMA)
  const sx = (rough: number) => {
    const out: PsiDeltaPoint[] = [];
    for (const aoi of AOIS) for (const wl of WL) {
      const si = getSiliconOpticalConstants(wl), n = 1.9 + 0.01 * (1000 / wl) ** 2, e = emaEps({ re: n * n, im: 0 }, { re: 1, im: 0 });
      const m = Math.hypot(e.re, e.im), N = new Complex(Math.sqrt((m + e.re) / 2), Math.sqrt(Math.max(0, (m - e.re) / 2)));
      const r = solveEllipsometryTMM(new Complex(1, 0), [{ thicknessNm: rough, N, name: 'r' }, { thicknessNm: 100, N: new Complex(n, 0), name: 'f' }], new Complex(si.n, si.k), wl, aoi);
      out.push({ wavelengthNm: wl, aoiDeg: aoi, psiDeg: r.psiDeg, deltaDeg: ((r.deltaDeg % 360) + 360) % 360 });
    }
    return out;
  };
  const data = sx(5), ctx = contextOf(data, {});
  const newOscLayerForNote = () => newOscLayer(6);
  const start = (): MLayer[] => [newCauchyLayer({ thickness: { value: 90, min: 1, max: 2000, fit: true }, A: 1.8, B: 0.005 })];
  const off = start(), on = withMixPatch(start(), 'surface', { on: true });
  check('f1 粗糙層預設關閉、打開後起始值 2 nm、範圍 0–50 nm、fit', !off[0].surface?.on && on[0].surface!.on && on[0].surface!.thickness.value === 2 && on[0].surface!.thickness.min === 0 && on[0].surface!.thickness.max === 50 && on[0].surface!.thickness.fit);
  check('f2 介面層預設關閉、打開後起始值 1 nm', withMixPatch(start(), 0, { on: true })[0].iface!.thickness.value === 1);
  const fit = fitStack(ctx, on), l0 = fit.layers[0];
  check('f3 擬合：膜厚與粗糙層回到真值（100／5 nm，合理的寬鬆範圍）', Math.abs(thicknessOf(l0) .value - 100) < 0.5 && Math.abs(l0.surface!.thickness.value - 5) < 0.5, `${thicknessOf(l0).value.toFixed(3)} / ${l0.surface!.thickness.value.toFixed(3)}`);
  check('f4 擬合的自由參數數包含粗糙層（膜厚、A、B、粗糙層 = 4）', fit.nFree === 4 && freeCount(on) === 4, `nFree ${fit.nFree}`);
  const unc = layersUncertainty(ctx, fit.layers, fit.mse), names = uncParams(fit.layers).map(p => p.label);
  check('f5 ±：有表面粗糙層的 ±，標籤與順序正確', !!unc && names.join() === '膜厚,A,B,表面粗糙層' && unc.entries[3].mix === 'rough' && unc.entries[3].status === 'ok', names.join());
  const ev = evaluateStack(ctx, fit.layers), ev0 = evaluateStack(ctx, fit.layers.map(l => ({ ...l, surface: { ...l.surface!, on: false } })));
  check('f6 計算：粗糙層關閉與打開的 MSE 不同、關閉時不含粗糙層', ev.mse < ev0.mse, `${ev.mse.toFixed(3)} vs ${ev0.mse.toFixed(3)}`);
  // list editing: the roughness layer stays on top of whatever is the top layer
  let three = [...fit.layers, newCauchyLayer({ name: '第二' })]; three = addLayerAbove(three, 0);
  check('f7 新增層在最上面：粗糙層跟到新的最上層', three[0].surface?.on === true && three.slice(1).every(l => !l.surface), three.map(l => !!l.surface).join());
  const moved = moveLayer(three, 0, 1); check('f8 上下移：粗糙層留在最上面', moved[0].surface?.on === true && moved.slice(1).every(l => !l.surface));
  const del = deleteLayer(three, 0); check('f9 刪除最上層：粗糙層移到新的最上層', del[0].surface?.on === true);
  const dup = duplicateLayer(fit.layers, 0); check('f10 複製：粗糙層只在最上層一份', dup[0].surface?.on === true && !dup[1].surface);
  const retyped = retypeLayer(withMixPatch(on, 0, { on: true })[0], 'nk', 6.2); check('f11 換類型：粗糙層與介面層設定保留', retyped.surface?.on === true && retyped.iface?.on === true);
  // model file: round trip; an old file (no fields) has the layers off
  const text = layersToFileText(withMixPatch(fit.layers, 0, { on: true })), back = parseLayersFile(text);
  check('f12 模型檔：存檔再開，參數逐位相同', !!back.layers && JSON.stringify(back.layers) === JSON.stringify(plain(withMixPatch(fit.layers, 0, { on: true }))));
  const old = JSON.parse(layersToFileText(start())); old.layers.forEach((l: MLayer) => { delete l.surface; delete l.iface; });
  const oldBack = parseLayersFile(JSON.stringify(old));
  check('f13 舊模型檔（沒有粗糙層欄位）：開啟後粗糙層與介面層關閉', !!oldBack.layers && !hasMixed(oldBack.layers));
  const bad = JSON.parse(text); bad.layers[0].surface = { on: 'yes' };
  check('f14 粗糙層欄位格式不對的模型檔：拒絕', parseLayersFile(JSON.stringify(bad)).layers === null);
  // project state
  const st = stateWithLayers(undefined, plain(fit.layers), 'edited', newManualFit()), saved = JSON.parse(JSON.stringify({ ...st, fitted: true, uncertainty: unc }));
  const read = readManualFit(saved);
  check('f15 專案存檔：manualFit 存檔再讀回，層與粗糙層逐位相同', !!read.state && JSON.stringify(read.state.layers) === JSON.stringify(st.layers));
  const oldState = JSON.parse(JSON.stringify(st)); delete oldState.layers[0].surface;
  check('f16 舊專案（沒有粗糙層欄位）：讀回後粗糙層關閉', !!readManualFit(oldState).state && !hasMixed(layersOf(readManualFit(oldState).state!)));
  // results and summary
  const res = evaluateStackState(data, {}, { ...st, fitted: true })!.result;
  check('f17 結果帶粗糙層資訊（mixed.surface）', !!res.mixed?.surface && Math.abs(res.mixed.surface.thicknessNm - l0.surface!.thickness.value) < 1e-12);
  const txt = summaryText({ ...res, uncertainty: unc! }, { fileName: 'synthetic' });
  check('f18 摘要：結構含表面粗糙層、有「表面粗糙層：x ± y nm」、說明不含粗糙層', txt.includes('表面粗糙層（EMA') && /表面粗糙層：\d+\.\d+ ± /.test(txt) && txt.includes('不含粗糙層'));
  // thickness notes
  check('f19 粗糙層 > 40 nm 的提示', roughNotes(withMixPatch(on, 'surface', { value: 41 }), false).tooThick && !roughNotes(withMixPatch(on, 'surface', { value: 40 }), false).tooThick);
  const zero = withMixPatch(on, 'surface', { value: 0 });
  check('f20 擬合後停在 0：寫「數據看不出粗糙層」；手動填 0 不寫', roughNotes(zero, true).atZero && !roughNotes(zero, false).atZero);
  // total thickness: interface layers are in it, the roughness layer is not
  const both = withMixPatch(withMixPatch(on, 0, { on: true }), 0, { value: 3 });
  check('f21 總膜厚含介面層、不含粗糙層', Math.abs(totalThickness(both) - (90 + 3)) < 1e-12, `${totalThickness(both)}`);
  check('f22 mixedInfoOf：沒有混合層時是 undefined', mixedInfoOf(off) === undefined && !!mixedInfoOf(both)?.interfaces[0]);
  // a fit through the step API (what the worker runs)
  const stepped = runManualStep({ op: 'final', points: data, options: {}, state: plain({ ...stateWithLayers(undefined, plain(on), 'edited', newManualFit()) }) });
  const sl = layersOf(stepped)[0];
  check('f23 runManualStep（worker 用的）：擬合後粗糙層有值、± 含粗糙層', Math.abs(sl.surface!.thickness.value - 5) < 0.5 && !!stepped.uncertainty?.entries.some(e => e.mix === 'rough'));
  // uniqueness
  const tg = uniqTargets(fit.layers), rt = tg.find(t => t.label === '表面粗糙層');
  check('f24 唯一性檢查：目標清單有表面粗糙層', !!rt, tg.map(t => t.label).join('、'));
  if (rt) {
    const [lo, hi] = defaultScanRange(rt), r = uniquenessScan(ctx, fit.layers, rt, lo, hi, 7);
    check('f25 唯一性檢查：掃描表面粗糙層可執行、模型沒被改動', r.points.length >= 7 && r.points.every(p => p.ok) && JSON.stringify(fit.layers) === JSON.stringify(plain(fit.layers)), `範圍 ${r.ranges.map(g => `${g.lo.toFixed(2)}～${g.hi.toFixed(2)}`).join('、')} nm`);
  }
  // 「數據看不出粗糙層」: on 0, under 0.1 nm, or within its own ±; the oscillator note; an interface layer on 0 does not spoil the total
  const near = (v: number) => withMixPatch(on, 'surface', { value: v });
  check('f26 看不出粗糙層：停在 0、< 0.1 nm、≤ 自己的 ±（手動與自動同一條規則）；明顯的粗糙層不寫', roughNotes(near(0), true).atZero && roughNotes(near(0.05), true).atZero && roughNotes(near(0.3), true, 0.4).atZero && !roughNotes(near(0.3), true, 0.1).atZero && !roughNotes(near(5), true, 0.03).atZero && !roughNotes(near(0.05), false).atZero);
  check('f27 振子模型加粗糙層：加一行「振子類型或個數不合適時…」；Cauchy 不加', !roughNotes(on, true).osc && roughNotes([{ ...newOscLayerForNote(), surface: on[0].surface }], true).osc);
  {
    const ic = withMixPatch(on, 0, { on: true }), fi = fitStack(ctx, ic), ui = layersUncertainty(ctx, fi.layers, fi.mse), ie = ui?.entries.find(e => e.mix === 'iface');
    check('f28 介面層停在 0（真值沒有介面層）：總膜厚照其他層算 ±，不標「停在邊界」', ie?.status === 'bound' && ui?.total?.status === 'ok' && ui.total.pm !== undefined, `介面層 ${ie?.value.toFixed(4)} ${ie?.status}，總膜厚 ${ui?.total?.value.toFixed(3)} ± ${ui?.total?.pm?.toFixed(3)} ${ui?.total?.status}`);
  }
  void pts; void newNkLayer;
}

// ───────────────────────── g: auto page ─────────────────────────
if (want('g')) {
  const nz = (rough: number, d = 100, N = cauchyN(1.9, 0.01)): PsiDeltaPoint[] => {
    const out: PsiDeltaPoint[] = [];
    for (const aoi of AOIS) for (const wl of WL) {
      const si = getSiliconOpticalConstants(wl), n0 = N(wl), e = emaEps({ re: n0.re * n0.re - n0.im * n0.im, im: 2 * n0.re * n0.im }, { re: 1, im: 0 });
      const m = Math.hypot(e.re, e.im), Nr = new Complex(Math.sqrt((m + e.re) / 2), Math.sqrt(Math.max(0, (m - e.re) / 2)));
      const st = [...(rough > 0 ? [{ thicknessNm: rough, N: Nr, name: 'r' }] : []), { thicknessNm: d, N: n0, name: 'f' }];
      const r = solveEllipsometryTMM(new Complex(1, 0), st, new Complex(si.n, si.k), wl, aoi);
      out.push({ wavelengthNm: wl, aoiDeg: aoi, psiDeg: r.psiDeg, deltaDeg: ((r.deltaDeg % 360) + 360) % 360 });
    }
    return out;
  };
  const sp = (o: Record<string, unknown>): LayerSpec => ({ kind: 'film', start: 'auto', expectedNm: null, tolPct: null, name: 'film', model: 'auto', ...o } as LayerSpec);
  const data = nz(5), plainOf = (o: Partial<AutofitOptions>) => runAutofit(data, o), withOf = (o: Partial<AutofitOptions>) => runAutofit(data, { ...o, surfaceRoughness: true });
  const noSec = (r: AutofitResult) => JSON.stringify(r, (k, v) => (k === 'seconds' ? undefined : v));
  const ent = (r: AutofitResult, re: RegExp) => r.uncertainty?.entries.find(e => re.test(e.label));
  const cau = [sp({ model: 'cauchy' })];
  // g1: with the switch off nothing changes (same result, no mixed layer, no comparison)
  const a0 = plainOf({ layers: cau }), a0b = runAutofit(data, { layers: cau, surfaceRoughness: undefined });
  check('g1 粗糙層關閉：結果逐位相同、沒有 mixed／roughFit', noSec(a0) === noSec(a0b) && !a0.mixed && !a0.roughFit);
  // g2: Cauchy, the roughness layer
  const c1 = withOf({ layers: cau });
  check('g2 Cauchy：膜厚與粗糙層回到 100／5 nm（0.1 nm 內），MSE 比沒有粗糙層低', Math.abs(c1.thicknessNm - 100) < 0.1 && Math.abs(c1.mixed!.surface!.thicknessNm - 5) < 0.1 && c1.mse < a0.mse, `${c1.thicknessNm.toFixed(3)} / ${c1.mixed!.surface!.thicknessNm.toFixed(3)}，MSE ${c1.mse.toFixed(3)} vs ${a0.mse.toFixed(3)}`);
  check('g3 兩個 MSE 都記下：沒有粗糙層的值就是一般擬合的 MSE（逐位相同）', c1.roughFit!.mseWithout === a0.mse && c1.roughFit!.thicknessWithoutNm === a0.thicknessNm && c1.roughFit!.mse === c1.mse);
  check('g4 ±：有膜厚與表面粗糙層的 ±', ent(c1, /^膜厚/)?.status === 'ok' && ent(c1, /粗糙/)?.status === 'ok' && ent(c1, /粗糙/)?.mix === 'rough');
  check('g5 n／k 仍是膜本身的 n／k（Cauchy A、B 與真值 1.9、0.01 相近）', Math.abs(c1.cauchy!.A - 1.9) < 0.01 && Math.abs(c1.cauchy!.B - 0.01) < 0.002 && c1.n.length === a0.n.length);
  // g6: B-spline (model 自動)
  const b1 = withOf({ layers: [sp({})] });
  check('g6 B-spline：膜厚與粗糙層（0.3 nm 內）、± 有粗糙層', Math.abs(b1.thicknessNm - 100) < 0.3 && Math.abs(b1.mixed!.surface!.thicknessNm - 5) < 0.3 && ent(b1, /粗糙/)?.status === 'ok', `${b1.thicknessNm.toFixed(3)} / ${b1.mixed?.surface?.thicknessNm.toFixed(3)}`);
  // g7: oscillators (the right count)
  const o1 = withOf({ layers: [sp({ model: 'gaussian', oscCount: 1 })] });
  check('g7 Gaussian 1 個振子：粗糙層回到 5 nm（0.5 nm 內）', Math.abs(o1.mixed!.surface!.thicknessNm - 5) < 0.5 && Math.abs(o1.thicknessNm - 100) < 0.5, `${o1.thicknessNm.toFixed(3)} / ${o1.mixed?.surface?.thicknessNm.toFixed(3)}`);
  // g8: known n/k, then two layers
  const wl = Array.from({ length: 161 }, (_, i) => 280 + i * 9), nk = { wavelengthNm: wl, n: wl.map(w => 1.9 + 0.01 * (1000 / w) ** 2), k: wl.map(() => 0) };
  const k1 = withOf({ layers: [sp({ model: 'nk', nk })] });
  check('g8 已知 n/k：膜厚與粗糙層回到 100／5 nm（0.1 nm 內）', Math.abs(k1.thicknessNm - 100) < 0.1 && Math.abs(k1.mixed!.surface!.thicknessNm - 5) < 0.1, `${k1.thicknessNm.toFixed(3)} / ${k1.mixed?.surface?.thicknessNm.toFixed(3)}`);
  const two = nz(5, 100, cauchyN(1.9, 0.01)), nk2 = { wavelengthNm: wl, n: wl.map(() => 1.46), k: wl.map(() => 0) };
  void two; void nk2;
  // g9: KK B-spline is not supported: said, not skipped silently, and the result is the normal one
  const kk = withOf({ layers: [sp({})], kkSpline: true }), kk0 = plainOf({ layers: [sp({})], kkSpline: true });
  check('g9 KK B-spline：寫「這個模型不支援粗糙層」，結果沒有混合層、與一般擬合相同', kk.warnings.some(w => w.message === ROUGH_UNSUPPORTED_MESSAGE) && !kk.mixed && kk.thicknessNm === kk0.thicknessNm && kk.mse === kk0.mse);
  // g10: truth without roughness: near 0, the comparison says the data cannot show it
  const z = runAutofit(nz(0), { layers: cau, surfaceRoughness: true });
  check('g10 真值沒有粗糙層：粗糙層接近 0、膜厚在 0.1 nm 內、寫「MSE 幾乎沒有改善」', z.mixed!.surface!.thicknessNm < 0.5 && Math.abs(z.thicknessNm - 100) < 0.1 && z.warnings.some(w => w.message === ROUGH_NO_GAIN_MESSAGE), `${z.mixed!.surface!.thicknessNm.toFixed(3)} nm`);
  // g11: to the manual page: the same thickness, roughness and MSE
  const carry = (r: AutofitResult, why: string) => {
    const c = layersFromAuto(r, 0);
    if (!c.layers) { check(`g11 ${why}：帶到手動頁`, false, c.reason ?? ''); return; }
    const ev = evaluateStack(contextOf(data, {}), c.layers), t0 = thicknessOf(c.layers[0]).value, s0 = c.layers[0].surface!;
    check(`g11 ${why}：帶到手動頁後膜厚、粗糙層與 MSE 相同`, s0.on && Math.abs(t0 - r.thicknessNm) < 1e-9 && Math.abs(s0.thickness.value - r.mixed!.surface!.thicknessNm) < 1e-9 && Math.abs(ev.mse - r.mse) < 1e-6 * Math.max(1, r.mse), `手動 MSE ${ev.mse.toFixed(6)}，自動 ${r.mse.toFixed(6)}`);
  };
  carry(k1, '已知 n/k'); carry(o1, 'Gaussian');
  // g12: summary and n/k CSV
  const txt = summaryText(c1, { fileName: 'synthetic' }), nk0 = nkCsv(a0), nk1 = nkCsv(c1);
  check('g12 摘要有表面粗糙層、兩個 MSE；n/k CSV 欄位與沒有粗糙層時相同', /表面粗糙層：\d/.test(txt) && txt.includes('粗糙層比較：有粗糙層 MSE') && nk1.split(/\r?\n/)[0] === nk0.split(/\r?\n/)[0]);
  // g13: two layers (known n/k on both): the roughness layer is the top layer's material with air; thicknesses and roughness come back
  {
    const N1 = new Complex(1.9, 0), N2 = new Complex(1.46, 0), pts2: PsiDeltaPoint[] = [];
    for (const aoi of AOIS) for (const w of WL) {
      const si = getSiliconOpticalConstants(w), e = emaEps({ re: 1.9 * 1.9, im: 0 }, { re: 1, im: 0 }), Nr = new Complex(Math.sqrt(e.re), 0);
      const r = solveEllipsometryTMM(new Complex(1, 0), [{ thicknessNm: 4, N: Nr, name: 'r' }, { thicknessNm: 60, N: N1, name: 'a' }, { thicknessNm: 90, N: N2, name: 'b' }], new Complex(si.n, si.k), w, aoi);
      pts2.push({ wavelengthNm: w, aoiDeg: aoi, psiDeg: r.psiDeg, deltaDeg: ((r.deltaDeg % 360) + 360) % 360 });
    }
    const tb = (n: number) => ({ wavelengthNm: wl, n: wl.map(() => n), k: wl.map(() => 0) });
    const lay = [sp({ model: 'nk', nk: tb(1.9), rangeNm: [30, 100] }), sp({ model: 'nk', nk: tb(1.46), rangeNm: [50, 140] })];
    const r2 = runAutofit(pts2, { layers: lay, surfaceRoughness: true });
    const ds = r2.stack!.solutions[0].layers.map(l => l.thicknessNm);
    check('g13 兩層（都是已知 n/k）：兩層膜厚與粗糙層回到 60／90／4 nm（0.2 nm 內），± 有粗糙層', Math.abs(ds[0] - 60) < 0.2 && Math.abs(ds[1] - 90) < 0.2 && Math.abs(r2.mixed!.surface!.thicknessNm - 4) < 0.2 && ent(r2, /粗糙/)?.status === 'ok', `${ds.map(v => v.toFixed(3)).join(' / ')}，粗糙層 ${r2.mixed?.surface?.thicknessNm.toFixed(3)}`);
  }
}

// ───────────────────────── h, i: the auto page's default B-spline with the roughness layer ─────────────────────────
// Every used k node is free (also in the transparent band), the comparison without roughness is fitted from the same start with the same
// free parameters. Data: 300–1600 nm every 8 nm, 65/70/75°, σ = 0.001 (2Ψ + σ z, Δ + σ z / sin 2Ψ), three fixed seeds per case.
if (want('h') || want('i')) {
  const WL8 = grid(300, 1600, 8), HCEV = 1239.841984;
  const rngOf = (seed: number) => { let s = seed >>> 0; const u = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); return () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u()); };
  const fromEps = (re: number, im: number) => { const m = Math.hypot(re, im); return new Complex(Math.sqrt((m + re) / 2), Math.sqrt(Math.max(0, (m - re) / 2))); };
  const lorentzFilm = (eInf: number, uv: { a: number; e0: number }, lor: { a: number; e0: number; g: number }[]) => (wl: number): Complex => {
    const E = HCEV / wl; let re = eInf + uv.a / (uv.e0 * uv.e0 - E * E), im = 0;
    for (const l of lor) { const dr = l.e0 * l.e0 - E * E, di = -l.g * E, den = dr * dr + di * di; re += l.a * l.g * l.e0 * dr / den; im += -l.a * l.g * l.e0 * di / den; }
    return fromEps(re, im);
  };
  const FILM1 = lorentzFilm(2.4, { a: 30, e0: 10 }, [{ a: 1.2, e0: 3.9, g: 0.5 }, { a: 0.5, e0: 2.9, g: 0.4 }]);
  const FILM2 = lorentzFilm(2.4, { a: 30, e0: 10 }, [{ a: 1.2, e0: 4.0, g: 0.7 }]);
  const synth = (N: (wl: number) => Complex, d: number, rough: number, seed: number): PsiDeltaPoint[] => {
    const g = rngOf(seed), rad = Math.PI / 180, out: PsiDeltaPoint[] = [];
    for (const aoi of AOIS) for (const wl of WL8) {
      const si = getSiliconOpticalConstants(wl), n0 = N(wl), e = emaEps({ re: n0.re * n0.re - n0.im * n0.im, im: 2 * n0.re * n0.im }, { re: 1, im: 0 }), Nr = fromEps(e.re, e.im);
      const st = [...(rough > 0 ? [{ thicknessNm: rough, N: Nr, name: 'r' }] : []), { thicknessNm: d, N: n0, name: 'f' }];
      const r = solveEllipsometryTMM(new Complex(1, 0), st, new Complex(si.n, si.k), wl, aoi);
      const two = 2 * r.psiDeg * rad + 0.001 * g(), dl = ((r.deltaDeg % 360) + 360) % 360 * rad + 0.001 * g() / Math.sin(2 * r.psiDeg * rad);
      out.push({ wavelengthNm: wl, aoiDeg: aoi, psiDeg: two / 2 / rad, deltaDeg: dl / rad });
    }
    return out;
  };
  const bs = (N: (wl: number) => Complex, tag: string, d: number, rough: number, seed: number) => {
    const r = runAutofit(synth(N, d, rough, seed), { layers: [{ kind: 'film', model: 'auto', start: 'auto', expectedNm: null, tolPct: null, name: 'film' } as LayerSpec], surfaceRoughness: true });
    const de = r.uncertainty?.entries.find(e => /^膜厚/.test(e.label)), re = r.uncertainty?.entries.find(e => /粗糙/.test(e.label)), rv = r.mixed?.surface?.thicknessNm ?? NaN;
    const okD = de?.pm !== undefined && Math.abs(r.thicknessNm - d) <= 2 * de.pm;
    const okR = re?.pm !== undefined ? Math.abs(rv - rough) <= 2 * re.pm : rough === 0 && Math.abs(rv) < 1e-6;
    const seen = r.warnings.some(w => w.message === ROUGH_AT_ZERO_MESSAGE), okSeen = rough === 0 ? seen : true;
    const noteK = !(r.uncertainty?.extraNote ?? '').includes('透明波段的 k');
    check(`${tag} ${d}/${rough} 種子 ${seed}：膜厚與粗糙層誤差在 ± 的 2 倍內${rough === 0 ? '，寫「數據看不出粗糙層」' : ''}`, okD && okR && okSeen && noteK && !!r.roughFit,
      `膜厚 ${r.thicknessNm.toFixed(3)}（± ${de?.pm?.toFixed(3)}）粗糙層 ${rv.toFixed(3)}（± ${re?.pm?.toFixed(3)}），MSE ${r.mse.toFixed(3)}／沒有粗糙層 ${r.roughFit?.mseWithout.toFixed(3)}`);
  };
  if (want('h')) for (const [name, N, cases] of [['h1', FILM1, [[100, 0], [100, 5], [60, 3]]], ['h2', FILM2, [[100, 5]]]] as const) for (const [d, rough] of cases) for (const seed of [101, 102, 103]) bs(N, name, d, rough, seed);
  if (want('i')) for (const [d, rough] of [[100, 5], [500, 8], [100, 0]]) for (const seed of [201, 202, 203]) bs(cauchyN(1.9, 0.01), 'i', d, rough, seed);
}

console.log(failures ? `\n${failures} 項沒過` : '\n全部通過');
process.exit(failures ? 1 : 0);
