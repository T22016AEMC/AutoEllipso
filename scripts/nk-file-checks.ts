/**
 * Checks of the known n/k file reader (src/autofit/nkFile.ts) and of the coverage check before a fit (src/unified/autoBridge.ts nkCoverage),
 * on synthetic files only:
 *
 * R  plain file with and without header, tab / semicolon / space separated, descending order, µm and eV headers, the Semilab E-FIT-NK layout
 * X  files that must be refused with a reason: no unit, repeated wavelength, order, n ≤ 0, k < 0 (also a tiny one), a third column that is a wavelength,
 *    a header that says nothing, too few rows, a blank cell
 * C  coverage: a file shorter than the fit range is told before the fit, the overlap is offered, no overlap offers nothing, two files → common range
 *
 *   npx tsx scripts/nk-file-checks.ts
 */
import { nkSummaryText, readNkFile, summarizeNk } from '../src/autofit/nkFile';
import { createMultiAoiSiO2OnSiProject } from '../src/data/defaultProjects';
import { adoptProject, datasetFromPoints, nkCoverage, problemOf } from '../src/unified/autoBridge';
import { createBlankProject } from '../src/data/defaultProjects';
import type { EllipsometryProject } from '../src/types/ellipsometry';

const rows: { id: string; ok: boolean }[] = [];
const check = (id: string, ok: boolean, detail: string) => { rows.push({ id, ok }); console.log(`${ok ? 'pass  ' : 'FAIL  '} ${id.padEnd(30)} ${detail}`); };
const refused = (id: string, text: string, part: string) => { try { readNkFile(text, 'x.csv'); check(id, false, 'was read'); } catch (e) { const m = (e as Error).message; check(id, m.includes(part), m.slice(0, 90)); } };

const wl = Array.from({ length: 60 }, (_, i) => 200 + i * 20);                     // 200 … 1380 nm
const nOf = (w: number) => 1.45 + 5000 / (w * w), kOf = (w: number) => (w < 300 ? 0.02 : 0);
const plain = wl.map(w => `${w},${nOf(w)},${kOf(w)}`);
const csv = (h: string | null, body: string[], sep = ',') => `${h ? h.replace(/,/g, sep) + '\n' : ''}${body.map(r => r.replace(/,/g, sep)).join('\n')}\n`;

// R
{
  const a = readNkFile(csv('w,n,k', plain), 'a.csv');
  check('R1 header w,n,k', a.wavelengthNm.length === 60 && a.wavelengthNm[0] === 200 && Math.abs(a.n[10] - nOf(400)) < 1e-12 && a.k[0] === 0.02, nkSummaryText(a.name, a));
  const b = readNkFile(csv(null, plain), 'b.csv');
  check('R2 no header', b.wavelengthNm.length === 60 && b.n[5] === a.n[5], '');
  for (const [id, sep] of [['R3 tab', '\t'], ['R4 semicolon', ';']] as const) { const r = readNkFile(csv('wavelength (nm),n,k', plain, sep), 'c.csv'); check(id, r.wavelengthNm.length === 60 && r.k[0] === 0.02, ''); }
  const sp = readNkFile(plain.map(r => r.replace(/,/g, '  ')).join('\n'), 's.csv'); check('R5 spaces', sp.wavelengthNm.length === 60, '');
  const d = readNkFile(csv('w,n,k', [...plain].reverse()), 'd.csv'); check('R6 descending → ascending', d.wavelengthNm[0] === 200 && d.wavelengthNm[59] === 1380 && d.n[0] === a.n[0], '');
  const um = readNkFile(csv('wavelength (µm),n,k', wl.map(w => `${w / 1000},${nOf(w)},${kOf(w)}`)), 'u.csv'); check('R7 µm → nm', Math.abs(um.wavelengthNm[0] - 200) < 1e-9 && um.unit === 'µm', '');
  const ev = readNkFile(csv('energy (eV),n,k', wl.map(w => `${1239.841984 / w},${nOf(w)},${kOf(w)}`)), 'e.csv'); check('R8 eV → nm', Math.abs(ev.wavelengthNm[0] - 200) < 1e-6 && ev.unit === 'eV' && ev.n[0] === a.n[0], '');
  const sea = 'NKChart\nX of n [Wavelength (nm)],n - n,X of k [Wavelength (nm)],k - k,X of nodes [Wavelength (nm)],nodes - k\n' + [...wl].reverse().map(w => `${w},${nOf(w)},${w},${kOf(w) + 1e-4},,`).join('\r\n') + '\r\n';
  const s = readNkFile(sea, 'E-FIT-NK.csv');
  const i = s.wavelengthNm.indexOf(640);
  check('R9 Semilab E-FIT-NK', s.layout === 'sea' && s.wavelengthNm.length === 60 && s.n[i] === nOf(640) && s.k[i] === 1e-4, `k(640) = ${s.k[i]} (file 0.0001), not a wavelength`);
  const sm = summarizeNk(a);
  check('R10 value at 632.8 nm', !!sm.atRef && Math.abs(sm.atRef.n - nOf(632.8)) < 2e-4 && sm.count === 60, `n = ${sm.atRef?.n.toFixed(5)}`);
  check('R11 no 632.8 outside range', summarizeNk(readNkFile(csv('w,n,k', plain.slice(0, 10)), 'f.csv')).atRef === null, '');
}
// X
refused('X1 no unit, looks like eV', csv(null, wl.map(w => `${1239.841984 / w},${nOf(w)},0`)), '單位看不出來');
refused('X2 repeated wavelength', csv('w,n,k', [...plain.slice(0, 8), plain[3]]), '波長重複');
refused('X3 not monotone', csv('w,n,k', [plain[0], plain[2], plain[1], ...plain.slice(3, 8)]), '不是遞增也不是遞減');
refused('X4 n = 0', csv('w,n,k', [...plain.slice(0, 8), '1400,0,0']), 'n 要大於 0');
refused('X5 negative k', csv('w,n,k', [...plain.slice(0, 8), '1400,1.5,-0.5']), 'k 不可為負');
refused('X6 tiny negative k', csv('w,n,k', [...plain.slice(0, 8), '1400,1.5,-1e-6']), '不會自己改成 0');
refused('X7 third column is a wavelength', csv(null, wl.slice(0, 10).map(w => `${w},${nOf(w)},${w}`)), '像波長');
refused('X8 header says nothing', csv('foo,bar,baz', plain), '看不出哪一欄');
refused('X9 too few rows', csv('w,n,k', plain.slice(0, 3)), '至少需要');
refused('X10 blank cell', csv('w,n,k', [...plain.slice(0, 6), '1400,1.5,']), '不是完整的數值');
refused('X11 n and k on different wavelengths', 'X of n [Wavelength (nm)],n - n,X of k [Wavelength (nm)],k - k\n' + wl.slice(0, 8).map(w => `${w},${nOf(w)},${w + 1},0`).join('\n'), '波長不同');

// C: a project with data 200–1000 nm and a layer of known n/k
function project(range: [number, number][], dataRange: [number, number] = [200, 1000]): EllipsometryProject {
  const base = adoptProject(createMultiAoiSiO2OnSiProject(), createBlankProject().fittingConfig, true).project;
  const pts = Array.from({ length: 41 }, (_, i) => dataRange[0] + i * (dataRange[1] - dataRange[0]) / 40).map(w => ({ wavelengthNm: w, aoiDeg: 70, psiDeg: 30, deltaDeg: 100 }));
  const layer = base.layers[0];
  const nkOf = (r: [number, number]) => { const x = Array.from({ length: 30 }, (_, i) => r[0] + i * (r[1] - r[0]) / 29); return { name: 'x.csv', wavelengthNm: x, n: x.map(nOf), k: x.map(() => 0) }; };
  const layers = range.map((r, i) => ({ ...layer, id: `L${i}`, name: `L${i}`, auto: { model: 'nk' as const, start: 'auto' as const, oscCount: null, scan: true, nk: nkOf(r) } }));
  return { ...base, layers, experimentData: datasetFromPoints('d.csv', pts), fittingConfig: { ...base.fittingConfig, fitWavelengthMin: undefined, fitWavelengthMax: undefined, activeFitAois: undefined } };
}
{
  const ok = nkCoverage(project([[150, 1100]]));
  check('C1 file covers the data', ok === null, '');
  const c = nkCoverage(project([[240, 990]]));
  check('C2 shorter file is told', !!c && c.message === 'n/k 檔只有 240–990 nm，擬合波長是 200–1000 nm。' && !!c.overlap && c.overlap[0] === 240 && c.overlap[1] === 990, c?.message ?? '');
  check('C3 problem blocks the fit', problemOf(project([[240, 990]])) === c?.message, '');
  const none = nkCoverage(project([[1100, 1400]]));
  check('C4 no overlap → no button', !!none && none.overlap === null && none.message.includes('沒有重疊'), none?.message ?? '');
  const two = nkCoverage(project([[240, 990], [300, 1200]]));
  check('C5 two files → common range', !!two && !!two.overlap && two.overlap[0] === 300 && two.overlap[1] === 990 && two.message.includes('第 1 層的 n/k 檔只有 240–990 nm') && two.message.includes('第 2 層的 n/k 檔只有 300–1200 nm'), two?.message ?? '');
  const few = nkCoverage(project([[990, 1100]]));
  check('C6 overlap with too few points', !!few && few.overlap === null, few?.message ?? '');
  const p = project([[240, 990]]), o = nkCoverage(p)!.overlap!;
  const fixed = { ...p, fittingConfig: { ...p.fittingConfig, fitWavelengthMin: o[0], fitWavelengthMax: o[1] } };
  check('C7 after using the overlap the fit can start', nkCoverage(fixed) === null && problemOf(fixed) === null, String(problemOf(fixed)));
}
const bad = rows.filter(r => !r.ok);
console.log(`\n${rows.length - bad.length}/${rows.length} passed`);
process.exit(bad.length ? 1 : 0);
