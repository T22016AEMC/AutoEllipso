/**
 * Checks of the long-wave check (src/autofit/longwave.ts) of the auto page's plain B-spline. Synthetic data only (Si substrate,
 * 300–1600 nm every 8 nm, 65/70/75°, noise on 2Ψ and on Δ·sin 2Ψ, fixed seeds).
 *
 *   npx tsx scripts/longwave-checks.ts [a b c d e f]       (default: all)
 *
 * a  a film that is transparent at long wavelengths (Cauchy): the normal result is kept, bit for bit (result, CSV, ±) as with the check off
 * b  films that absorb at long wavelengths (two Lorentz oscillators 100 nm; Gaussian + Drude tail 300 nm): the free-k result is adopted,
 *    error within 2 × ±, no 「透明波段的 k 視為 0」, exports equal to the screen, peaks of the transparent band under 0.01 left out
 * c  kept result with a free-k thickness that differs by more than ±: the line for the detailed result; summary lines of both kinds
 * d  the threshold: gain just above and just below 10 %
 * e  not applied: surface roughness on, Cauchy target, Gaussian model; fixed thickness and a range are kept; a stop leaves the normal result
 * f  「-0.00000」 is shown as 「0.00000」
 * h  step 7: the free-k result is only OFFERED (the default result is the transparent one, bit for bit); `longwave.alt` is what the button
 *    「不假設長波透明」 puts on screen; the offer text, the summary lines (which one is shown, whether the user chose it), B-Spline only
 * g  the conditions (the numbers of the conditions are unchanged): 2 angles (65/75°) still adopted; 1 angle (also when only one is selected out of three): no refit, result
 *    untouched, the note only when MSE > 1.5 or a warning; the ± condition (≤ 5 % of the new thickness) on the judging function and
 *    end to end (kept result, reminder text, summary line)
 */
import { genOscModel, mixedOscModel, type EpsModel } from '../src/autofit/dispersion';
import { nkCsv, psiDeltaCsv, summaryText } from '../src/autofit/exports';
import { LONGWAVE_GAIN, longwaveControl, longwaveFit, longwaveThicknessOk, problemOfResult, withLongwaveCheck } from '../src/autofit/longwave';
import { LONGWAVE_BUTTON_BACK, LONGWAVE_BUTTON_FREE, longwaveOfferNote, LONGWAVE_INSUFFICIENT_NOTE, LONGWAVE_MAX_PM, LONGWAVE_SINGLE_ANGLE_NOTE, longwaveAdoptedNote, longwaveInsufficientNote, longwaveKeptNote, longwaveSingleAngleNote } from '../src/autofit/longwaveText';
import type { Uncertainty } from '../src/autofit/uncertainty';
import { fixed } from '../src/autofit/numfmt';
import { HC } from '../src/autofit/problem';
import { runAutofit } from '../src/autofit/target';
import type { AutofitResult, LayerSpec, PsiDeltaPoint } from '../src/autofit/types';
import { Complex } from '../src/optics/complex';
import { getSiliconOpticalConstants } from '../src/optics/materials';
import { solveEllipsometryTMM } from '../src/solver/transferMatrix';

const want = (s: string) => process.argv.length <= 2 || process.argv.slice(2).includes(s);
let failures = 0;
const check = (name: string, ok: boolean, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`); };

const WL = Array.from({ length: 163 }, (_, i) => 300 + 8 * i), AOIS = [65, 70, 75];
const rngOf = (seed: number) => { let s = seed >>> 0; const u = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); return () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u()); };
const fromEps = (re: number, im: number) => { const m = Math.hypot(re, im); return new Complex(Math.sqrt((m + re) / 2), Math.sqrt(Math.max(0, (m - re) / 2))); };
type Nfn = (wl: number) => Complex;
const epsN = (m: EpsModel, x: number[]): Nfn => wl => { const re = new Float64Array(1), im = new Float64Array(1); m.eval([HC / wl], x, re, im); return fromEps(re[0], im[0]); };
const UV = [2.4, 30, 10, 0];
const CAUCHY: Nfn = wl => new Complex(1.9 + 0.01 * (1000 / wl) ** 2, 0);
const LORENTZ2 = epsN(genOscModel('lorentz', 2), [...UV, 1.2, 3.9, 0.5, 0.5, 2.9, 0.4]);
const LORENTZ1 = epsN(genOscModel('lorentz', 1), [...UV, 0.8, 4.5, 0.3]);
const GAUSS_DRUDE = epsN(mixedOscModel(['gaussian', 'drude']), [...UV, 0.9, 4.0, 0.6, 0.15, 0.1]);
const synth = (N: Nfn, d: number, sigma: number, seed: number, aois: number[] = AOIS): PsiDeltaPoint[] => {
  const g = rngOf(seed), rad = Math.PI / 180, out: PsiDeltaPoint[] = [];
  for (const aoi of aois) for (const wl of WL) {
    const si = getSiliconOpticalConstants(wl), r = solveEllipsometryTMM(new Complex(1, 0), [{ thicknessNm: d, N: N(wl), name: 'f' }], new Complex(si.n, si.k), wl, aoi);
    const two = 2 * r.psiDeg * rad + sigma * g(), dl = ((r.deltaDeg % 360) + 360) % 360 * rad + sigma * g() / Math.sin(2 * r.psiDeg * rad);
    out.push({ wavelengthNm: wl, aoiDeg: aoi, psiDeg: two / 2 / rad, deltaDeg: dl / rad });
  }
  return out;
};
const spec = (o: Partial<LayerSpec> = {}): LayerSpec => ({ kind: 'film', model: 'auto', start: 'auto', expectedNm: null, tolPct: null, name: 'film', ...o } as LayerSpec);
const noSec = (x: unknown) => JSON.stringify(x, (k, v) => (k === 'seconds' ? undefined : v));   // the time of the calculation is the one thing that differs
const strip = (r: AutofitResult) => JSON.stringify(r, (k, v) => (k === 'seconds' || k === 'longwave' ? undefined : v));
const run = (pts: PsiDeltaPoint[], o: Record<string, unknown> = {}, on = true): AutofitResult => { longwaveControl.enabled = on; try { return runAutofit(pts, { layers: [spec()], ...o }); } finally { longwaveControl.enabled = true; } };
/** Step 7: with the offer, the free-k result is `longwave.alt` (what the button shows); without an offer the result itself. */
const applied = (r: AutofitResult): AutofitResult => r.longwave?.alt ?? r;
const pmOf = (r: AutofitResult) => r.uncertainty?.entries.find(e => e.role === 'thickness')?.pm;

const A = synth(CAUCHY, 100, 0.001, 7020);          // film 1, 100 nm
const B1 = synth(LORENTZ2, 100, 0.001, 7320);       // film 4, 100 nm
const B2 = synth(GAUSS_DRUDE, 300, 0.001, 7530);    // film 6, 300 nm
const C = synth(LORENTZ1, 100, 0.003, 7421);        // film 5, 100 nm, σ 0.003 (gain below 10 %, free-k thickness far from the normal one)

if (want('a')) {
  const on = run(A), off = run(A, {}, false);
  check('a1 透明的膜：維持原結果（longwave.adopted = false）', on.longwave?.adopted === false, JSON.stringify(on.longwave));
  check('a2 結果、n/k CSV、Ψ/Δ CSV、± 與關掉檢查時逐位相同', strip(on) === strip(off) && nkCsv(on) === nkCsv(off) && psiDeltaCsv(on) === psiDeltaCsv(off) && noSec(on.uncertainty) === noSec(off.uncertainty));
  check('a3 沒有長波吸收的字句', longwaveAdoptedNote(on) === null && longwaveKeptNote(on) === null);
}

if (want('b')) {
  for (const [tag, pts, d] of [['b1 兩個 Lorentz 100 nm', B1, 100], ['b2 Gaussian + Drude 尾 300 nm', B2, 300]] as const) {
    const dflt = run(pts), off = run(pts, {}, false), on = applied(dflt);
    check(`${tag}：預設是假設長波透明的結果（與關掉檢查逐位相同），提供「不假設長波透明」`, dflt.longwave?.adopted === false && dflt.longwave.offer !== undefined && dflt.longwave.alt !== undefined && strip(dflt) === strip(off) && nkCsv(dflt) === nkCsv(off) && psiDeltaCsv(dflt) === psiDeltaCsv(off) && noSec(dflt.uncertainty) === noSec(off.uncertainty));
    const e = on.uncertainty?.entries.find(q => q.role === 'thickness'), pm = e?.pm;
    check(`${tag}：採用放開 k 的結果`, on.longwave?.adopted === true && on.mse < off.mse * (1 - LONGWAVE_GAIN), `MSE ${off.mse.toFixed(2)} → ${on.mse.toFixed(2)}，膜厚 ${off.thicknessNm.toFixed(3)} → ${on.thicknessNm.toFixed(3)}`);
    check(`${tag}：膜厚誤差在 2 × ± 內或 ≤ 真值 0.2 %`, pm !== undefined && (Math.abs(on.thicknessNm - d) <= 2 * pm || Math.abs(on.thicknessNm - d) <= 0.002 * d), `誤差 ${(on.thicknessNm - d).toFixed(3)}，± ${pm?.toFixed(3)}（原膜厚誤差 ${(off.thicknessNm - d).toFixed(3)}，± ${pmOf(off)?.toFixed(3)}）`);
    check(`${tag}：± 不寫「透明波段的 k 視為 0」，只列膜厚`, !(on.uncertainty?.extraNote ?? '').includes('透明波段的 k') && on.uncertainty?.entries.every(q => q.role === 'thickness') === true);
    check(`${tag}：一行說明（原假設的膜厚與 MSE），不算警示`, longwaveAdoptedNote(on) === `這片膜在長波仍有吸收，已不假設長波透明。原假設下：膜厚 ${off.thicknessNm.toFixed(2)} nm、MSE ${off.mse.toFixed(2)}。` && !on.warnings.some(w => /長波/.test(w.message)));
    const rows = nkCsv(on).trim().split('\r\n').slice(1).map(l => l.split(',').map(Number));
    check(`${tag}：匯出的 n/k 和畫面（結果的 n、k）一致`, rows.length === on.wavelengthNm.length && rows.every((r, i) => r[0] === on.wavelengthNm[i] && r[1] === on.n[i] && r[2] === on.k[i]));
    const tr = on.cauchy!.transparentMinNm;
    check(`${tag}：透明波段內 k 高度 < 0.01 的峰不列入`, on.peaks.every(p => !(p.wavelengthNm >= tr && p.k < 0.01)));
    check(`${tag}：Ψ/Δ 是新結果的（MSE 與曲線一起換）`, on.points.length === off.points.length && on.points.some((p, i) => p.psiCalc !== off.points[i].psiCalc));
  }
  const on = applied(run(B2)), off = run(B2, {}, false), tr = on.cauchy!.transparentMinNm;
  check('b3 Drude 尾：透明波段內的 k 不再是 0（放開了），原結果是 0', off.k[off.k.length - 1] === 0 && on.k[on.k.length - 1] > 0 && tr < 1600, `最長波長 k = ${on.k[on.k.length - 1].toExponential(2)}`);
}

if (want('c')) {
  const on = run(C), note = longwaveKeptNote(on);
  const free = longwaveFit(problemOfResult(C, on), on, {}, false)!;
  check('c1 MSE 降低不到 10 %：維持原結果', on.longwave?.adopted === false && on.longwave.other !== undefined && on.longwave.gain! < LONGWAVE_GAIN, `降低 ${(100 * (on.longwave?.gain ?? NaN)).toFixed(1)} %`);
  check('c2 兩者膜厚差大於 ± 時，詳細結果寫「若不假設長波透明：膜厚 … nm、MSE …。改善不到 10%，未採用。」',
    note === `若不假設長波透明：膜厚 ${free.out.x[0].toFixed(2)} nm、MSE ${free.out.mse.toFixed(2)}。改善不到 10%，未採用。` && Math.abs(on.longwave!.other!.thicknessNm - on.thicknessNm) > (pmOf(on) ?? 0), String(note));
  const sTxt = summaryText(on, { fileName: 'x' }), sAdopt = summaryText(applied(run(B1)), { fileName: 'x' }), sA = summaryText(run(A), { fileName: 'x' });
  check('c3 摘要 TXT：維持原結果寫另一種的膜厚與 MSE', /長波吸收檢查：採用原假設/.test(sTxt) && sTxt.includes(`膜厚 ${on.longwave!.other!.thicknessNm.toFixed(3)} nm、MSE ${on.longwave!.other!.mse.toFixed(3)}`));
  check('c4 摘要 TXT：採用新結果寫原假設的膜厚與 MSE', /長波吸收檢查：採用「不假設長波透明」/.test(sAdopt) && /假設長波透明（預設）：膜厚 \d+\.\d{3} nm、MSE \d+\.\d{3}/.test(sAdopt));
  check('c5 摘要 TXT：檢查提早結束的結果也說明', /放開 k 後 MSE 幾乎沒有降低/.test(sA));
}

if (want('d')) {
  const base = run(C, {}, false), P = problemOfResult(C, base), fit = longwaveFit(P, base, {}, false)!;
  // the same free-k fit against a normal-fit MSE that is made to sit just either side of the threshold
  const at = (ratio: number) => withLongwaveCheck(C, { ...base, mse: fit.out.mse / ratio });
  const adopt = at(1 - LONGWAVE_GAIN - 0.0005), keep = at(1 - LONGWAVE_GAIN + 0.0005);
  check('d1 新 MSE 略低於 原 × 0.90：提供（預設結果不變，按鈕才套用）', adopt.longwave?.offer !== undefined && adopt.longwave.alt?.mse === fit.out.mse && adopt.mse === fit.out.mse / (1 - LONGWAVE_GAIN - 0.0005) && adopt.longwave.adopted === false, `新／原 = ${(1 - LONGWAVE_GAIN - 0.0005).toFixed(4)}`);
  check('d2 新 MSE 略高於 原 × 0.90：維持', keep.longwave?.adopted === false && keep.thicknessNm === base.thicknessNm, `新／原 = ${(1 - LONGWAVE_GAIN + 0.0005).toFixed(4)}`);
}

if (want('e')) {
  const rough = run(A, { surfaceRoughness: true });
  check('e1 勾選粗糙層：不做這個檢查', rough.longwave === undefined);
  const cauchy = run(B1, { layers: [spec({ model: 'cauchy' })] });
  check('e2 Cauchy：不做', cauchy.longwave === undefined);
  const gauss = run(B1, { layers: [spec({ model: 'gaussian', oscCount: 2 })] });
  check('e3 Gaussian：不做', gauss.longwave === undefined);
  const fx = run(B1, { layers: [spec({ rangeNm: [100, 100] })] });
  check('e4 膜厚固定：仍檢查，膜厚不動', fx.longwave !== undefined && fx.thicknessNm === 100 && fx.thicknessFixed, JSON.stringify(fx.longwave));
  const rg = run(B1, { layers: [spec({ rangeNm: [95, 105] })] });
  check('e5 膜厚範圍：仍檢查，結果在範圍內', rg.longwave !== undefined && rg.thicknessNm >= 95 && rg.thicknessNm <= 105, `${rg.thicknessNm.toFixed(3)} nm，${JSON.stringify(rg.longwave)}`);
  const base = run(B1, {}, false);
  const stopped = withLongwaveCheck(B1, base, { shouldStop: () => true });
  check('e6 檢查被停止：維持原結果，不丟錯', stopped === base);
  let partial: AutofitResult | null = null;
  longwaveControl.enabled = true;
  const full = runAutofit(B1, { layers: [spec()] }, { onPartial: r => { partial = r; } });
  check('e7 檢查前先交出完整的原結果（含 ±），停止時可保留', partial !== null && (partial as AutofitResult).uncertainty !== undefined && (partial as AutofitResult).longwave === undefined && full.longwave?.alt?.longwave?.adopted === true);
}

if (want('g')) {
  // g1: two angles (65/75°): the free-k result is adopted as with three
  for (const [tag, N, d, seed] of [['g1a 膜四 60 nm', LORENTZ2, 60, 7361], ['g1b 膜四 100 nm', LORENTZ2, 100, 7362], ['g1c 膜六 100 nm', GAUSS_DRUDE, 100, 7563]] as const) {
    const pts = synth(N, d, 0.001, seed, [65, 75]), dflt = run(pts), on = applied(dflt), off = run(pts, {}, false), pm = pmOf(on);
    check(`${tag}（65/75°）：提供「不假設長波透明」，按了就是這個結果`, dflt.longwave?.offer !== undefined && on.longwave?.adopted === true && !dflt.longwave.refused, `MSE ${off.mse.toFixed(2)} → ${on.mse.toFixed(2)}，膜厚 ${off.thicknessNm.toFixed(3)} → ${on.thicknessNm.toFixed(3)}，± ${pm?.toFixed(3)}（${pm === undefined ? '' : (100 * pm / on.thicknessNm).toFixed(2)} %）`);
    const err = Math.abs(on.thicknessNm - d);
    check(`${tag}：誤差 ≤ 2 × ± 或 ≤ 0.2 %`, pm !== undefined && (err <= 2 * pm || err <= 0.002 * d), `誤差 ${err.toFixed(3)} nm（${(100 * err / d).toFixed(3)} %）`);
  }
  // g2: one angle (75°): no refit, the result is the normal one bit for bit
  for (const [tag, N, d, seed] of [['g2a 膜四 60 nm', LORENTZ2, 60, 7364], ['g2b 膜六 60 nm', GAUSS_DRUDE, 60, 7566]] as const) {
    const pts = synth(N, d, 0.001, seed, [75]), on = run(pts), off = run(pts, {}, false);
    check(`${tag}（75°）：維持原結果，與關掉檢查逐位相同`, on.longwave?.singleAngle === true && on.longwave.adopted === false && strip(on) === strip(off) && nkCsv(on) === nkCsv(off) && psiDeltaCsv(on) === psiDeltaCsv(off) && noSec(on.uncertainty) === noSec(off.uncertainty), `膜厚 ${on.thicknessNm.toFixed(3)}，MSE ${on.mse.toFixed(3)}`);
    const shown = longwaveSingleAngleNote(on) !== null, due = on.mse > 1.5 || on.warnings.length > 0;
    check(`${tag}：「只用 1 個角度」那句只在 MSE > 1.5 或有警示時出現`, shown === due && (!shown || longwaveSingleAngleNote(on) === LONGWAVE_SINGLE_ANGLE_NOTE), `MSE ${on.mse.toFixed(2)}，警示 ${on.warnings.length} 個，${shown ? '顯示' : '不顯示'}`);
  }
  // the angles that took part in the fit count, not those in the file: three in the file, one selected
  const three = synth(LORENTZ2, 100, 0.001, 7320), sel = run(three, { aois: [75] }), selOff = run(three, { aois: [75] }, false);
  check('g3 檔案有 3 個角度、只選 75°：當單角度，不重擬合', sel.longwave?.singleAngle === true && strip(sel) === strip(selOff), `膜厚 ${sel.thicknessNm.toFixed(3)}`);
  const two = run(three, { aois: [65, 75] });
  check('g4 檔案有 3 個角度、選 2 個：照常檢查', two.longwave !== undefined && !two.longwave.singleAngle);
  // the note decision on made-up results (the fit itself does not matter here)
  const base = run(A, {}, false), lw = { adopted: false as const, singleAngle: true };
  const mk = (mse: number, warn: boolean): AutofitResult => ({ ...base, mse, warnings: warn ? [{ code: 'mse', message: 'x' }] : [], longwave: lw });
  check('g5 單角度的字句：MSE ≤ 1.5 且沒警示 → 不顯示；MSE > 1.5 → 顯示；有警示 → 顯示', longwaveSingleAngleNote(mk(1.5, false)) === null && longwaveSingleAngleNote(mk(1.501, false)) === LONGWAVE_SINGLE_ANGLE_NOTE && longwaveSingleAngleNote(mk(1.0, true)) === LONGWAVE_SINGLE_ANGLE_NOTE);
  check('g6 單角度的摘要行：只在字句顯示時寫', summaryText(mk(1.0, false), { fileName: 'x' }).includes('長波吸收檢查') === false && summaryText(mk(2.0, false), { fileName: 'x' }).includes(`長波吸收檢查：沒有做；${LONGWAVE_SINGLE_ANGLE_NOTE}`));

  // g7: condition c on the judging function
  const U = (status: string, pm?: number, role = 'thickness'): Uncertainty => ({ entries: [{ label: '膜厚', layer: 0, role, value: 100, status, pm }] } as unknown as Uncertainty);
  const ok = (f: boolean, d: number, u: Uncertainty | null) => longwaveThicknessOk(f, d, u).ok;
  check('g7a ± ≤ 新膜厚的 5 %（含剛好 5 %）→ 符合', LONGWAVE_MAX_PM === 0.05 && ok(false, 100, U('ok', 4.99)) && ok(false, 100, U('ok', 5)));
  check('g7b ± > 5 % → 不符合', !ok(false, 100, U('ok', 5.01)) && !ok(false, 60, U('ok', 3.1)) && !ok(false, 100, U('ok', 8.05)));
  check('g7c 沒有 ±、無法判定、停在邊界、不是有限數、算不出 ± → 不符合', !ok(false, 100, U('undetermined')) && !ok(false, 100, U('bound', 1)) && !ok(false, 100, U('ok')) && !ok(false, 100, U('ok', NaN)) && !ok(false, 100, null) && !ok(false, 100, { entries: [] } as unknown as Uncertainty) && !ok(false, 100, U('reference', 1)));
  check('g7d 膜厚本來就固定 → 這條不適用', ok(true, 100, U('fixed')) && ok(true, 100, null));
  // g8: end to end, the same rule with the threshold pushed so that a film that is adopted at 5 % is refused
  const pts = B1, onD = run(pts), on = applied(onD), off = run(pts, {}, false), pmOn = pmOf(on)!;
  longwaveControl.maxPm = pmOn / on.thicknessNm * 0.5;
  let ref: AutofitResult;
  try { ref = run(pts); } finally { longwaveControl.maxPm = LONGWAVE_MAX_PM; }
  check('g8a 條件 a 成立、c 不成立：維持原結果（與關掉檢查逐位相同）', ref.longwave?.adopted === false && ref.longwave.refused !== undefined && strip(ref) === strip(off) && nkCsv(ref) === nkCsv(off) && psiDeltaCsv(ref) === psiDeltaCsv(off) && noSec(ref.uncertainty) === noSec(off.uncertainty), `MSE 降低 ${(100 * (ref.longwave?.gain ?? NaN)).toFixed(1)} %，新膜厚 ${ref.longwave?.other?.thicknessNm.toFixed(3)}，新 ± ${ref.longwave?.refused?.newPm?.toFixed(3)}`);
  check('g8b 結果區寫提醒（不是警示）', longwaveInsufficientNote(ref) === LONGWAVE_INSUFFICIENT_NOTE && LONGWAVE_INSUFFICIENT_NOTE === '長波可能有吸收，但這份資料不足以重新決定膜厚，目前的 ± 可能偏小。建議增加量測角度。' && ref.warnings.length === off.warnings.length && longwaveKeptNote(ref) === null && longwaveAdoptedNote(ref) === null && longwaveSingleAngleNote(ref) === null);
  const txt = summaryText(ref, { fileName: 'x' });
  check('g8c 摘要 TXT 寫沒採用的原因', /長波吸收檢查：採用原假設（透明波段 k = 0）的結果；不假設長波透明：膜厚 \d+\.\d{3} nm、MSE \d+\.\d{3}（MSE 降低 [\d.]+%，但新膜厚的 ± [\d.]+ nm，超過新膜厚的 5%，這份資料不足以重新決定膜厚，未採用/.test(txt), txt.split('\r\n').find(l => l.startsWith('長波'))?.slice(0, 120));
  check('g8d 同一份資料、5 % 的條件下：照常提供，沒有「資料不足」提醒', onD.longwave?.offer !== undefined && longwaveInsufficientNote(onD) === null, `± ${pmOn.toFixed(3)}（${(100 * pmOn / on.thicknessNm).toFixed(2)} %）`);
  // the ± missing / on a limit: the same refusal with the text for "cannot be decided"
  const none: AutofitResult = { ...ref, longwave: { adopted: false, other: ref.longwave!.other, gain: ref.longwave!.gain, refused: {} } };
  check('g8e 新 ± 無法判定：摘要寫「無法判定或停在邊界」', summaryText(none, { fileName: 'x' }).includes('新膜厚的 ± 無法判定或停在邊界'));
}

if (want('h')) {
  const dflt = run(B1), off = run(B1, {}, false), alt = dflt.longwave!.alt!, o = dflt.longwave!.offer!;
  check('h1 預設結果是假設長波透明的結果，數字與 CSV 和關掉檢查逐位相同', strip(dflt) === strip(off) && nkCsv(dflt) === nkCsv(off) && dflt.thicknessNm === off.thicknessNm && dflt.mse === off.mse && dflt.longwave?.adopted === false);
  check('h2 提示的字句：長波可能有吸收。假設長波透明：膜厚 … nm、MSE …；不假設：… nm、MSE …。', longwaveOfferNote(dflt) === `長波可能有吸收。假設長波透明：膜厚 ${off.thicknessNm.toFixed(2)} nm、MSE ${off.mse.toFixed(2)}；不假設：${alt.thicknessNm.toFixed(2)} nm、MSE ${alt.mse.toFixed(2)}。` && o.transparent.mse === off.mse && o.free.mse === alt.mse, String(longwaveOfferNote(dflt)));
  check('h3 按鈕的字', LONGWAVE_BUTTON_FREE === '不假設長波透明' && LONGWAVE_BUTTON_BACK === '改回假設長波透明');
  check('h4 套用後（alt）：數字、CSV、± 都是放開 k 的結果；alt 自己帶同樣的提示數字（可以切回）', alt.longwave?.adopted === true && alt.longwave.userChosen === true && alt.longwave.offer?.transparent.mse === off.mse && longwaveOfferNote(alt) === null && longwaveAdoptedNote(alt) !== null && alt.thicknessNm === o.free.thicknessNm && alt.mse === o.free.mse);
  const sD = summaryText(dflt, { fileName: 'x' }), sA = summaryText(alt, { fileName: 'x' });
  check('h5 摘要 TXT：預設寫「採用假設長波透明（預設，不是使用者選的）」', /長波吸收檢查：目前採用「假設長波透明」的結果（預設，不是使用者選的）；不假設長波透明：膜厚 \d+\.\d{3} nm、MSE \d+\.\d{3}/.test(sD));
  check('h6 摘要 TXT：按了按鈕寫「採用不假設長波透明（使用者按了按鈕選的）」與假設透明時的膜厚、MSE', /長波吸收檢查：採用「不假設長波透明」的結果（使用者按了「不假設長波透明」選的/.test(sA) && sA.includes(`假設長波透明（預設）：膜厚 ${off.thicknessNm.toFixed(3)} nm、MSE ${off.mse.toFixed(3)}`));
  const keptC = run(C), sK = summaryText(keptC, { fileName: 'x' });
  check('h7 摘要 TXT：沒提供時也寫是預設、不是使用者選的', /預設，不是使用者選的/.test(sK));
  // only B-Spline is checked: an oscillator model is not
  const osc = run(B1, { layers: [spec({ model: 'lorentz', oscCount: 2 })] });
  check('h8 選振子模型：不做長波檢查', osc.longwave === undefined && osc.model === 'genosc');
}

if (want('f')) {
  check('f1 -0.00000 → 0.00000', fixed(-1e-9, 5) === '0.00000' && fixed(-0, 3) === '0.000' && fixed(-0.000004, 5) === '0.00000');
  check('f2 其他數字不變', fixed(-0.5, 2) === '-0.50' && fixed(1.23456, 3) === '1.235' && fixed(-0.00001, 5) === '-0.00001' && fixed(NaN, 2) === 'NaN');
}

console.log(failures ? `\n${failures} 項沒過` : '\n全部通過');
process.exit(failures ? 1 : 0);
