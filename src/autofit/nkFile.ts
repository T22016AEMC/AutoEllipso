/**
 * Reader of a known n/k file (a layer's 「已知 n/k 檔」 and the measured substrate): one function for both, so a file is read the same way everywhere.
 *
 * Formats:
 *  - plain: wavelength, n, k (comma / semicolon / tab / space separated), with or without a header row. A header row, when there is
 *    one, decides which column is which and the unit of the wavelength (nm, µm, eV, Å).
 *  - Semilab E-FIT-NK.csv: a title row ("NKChart"), a header row, then wavelength / n / wavelength / k (and empty "nodes" columns).
 *    The same layout rule as parseNkFile in src/semilab/seaImport.ts (the two wavelength columns are the same numbers; n is column 2, k is column 4).
 *  - CompleteEASE B-Spline material file (.mat), see bsplineMat.ts.
 *
 * Nothing is repaired silently: a file that cannot be read with certainty is refused with the reason (a negative k from
 * measurement noise is not set to 0, a repeated wavelength is not dropped, a column that looks like a wavelength is not taken as k).
 */
import { parseCsv, toNumber } from '../semilab/csv';
import { isBsplineMat, readBsplineMat } from './bsplineMat';

const HC_EV_NM = 1239.841984;
export const NK_MIN_ROWS = 5;
/** The wavelength where the confirmation line shows n and k. */
export const NK_REFERENCE_NM = 632.8;

export type NkUnit = 'nm' | 'µm' | 'eV' | 'Å';
export interface NkFile { name: string; wavelengthNm: number[]; n: number[]; k: number[]; unit: NkUnit; layout: 'plain' | 'sea' }
export class NkFileError extends Error { constructor(m: string) { super(m); this.name = 'NkFileError'; } }

type Col = 'wl' | 'wlk' | 'n' | 'k' | 'skip';
/** Role of one header cell. */
function classify(cell: string): Col {
  const h = cell.trim().toLowerCase();
  if (!h) return 'skip';
  if (/^x of n\b/.test(h)) return 'wl';
  if (/^x of k\b/.test(h)) return 'wlk';
  if (/^x of /.test(h) || /\bnodes?\b/.test(h)) return 'skip';
  if (/^n\s*-\s*n\b/.test(h)) return 'n';
  if (/^k\s*-\s*k\b/.test(h)) return 'k';
  if (/wavelength|^wave\b|^wl\b|^lambda|^λ|波長|^w$|^w\s*[(\[]|^nm$|^µm$|^μm$|^um$|^micron|energy|photon|^ev$|^e\s*[(\[]\s*ev|能量/.test(h)) return 'wl';
  if (/^n$|^n\s*[(\[:]|refractive|index|折射/.test(h)) return 'n';
  if (/^k$|^k\s*[(\[:]|extinction|消光/.test(h)) return 'k';
  return 'skip';
}
function unitOf(cell: string): NkUnit {
  const h = cell.trim().toLowerCase();
  if (/µm|μm|\bum\b|micron|micrometer/.test(h)) return 'µm';
  if (/\bev\b|energy|photon|能量/.test(h)) return 'eV';
  if (/å|angstrom|ångström/.test(h)) return 'Å';
  return 'nm';
}
const toNm = (x: number, u: NkUnit): number => (u === 'µm' ? x * 1000 : u === 'eV' ? HC_EV_NM / x : u === 'Å' ? x / 10 : x);
const num = (c: string | undefined) => (c === undefined || c.trim() === '' ? NaN : toNumber(c));
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : NaN; };
const g = (x: number) => String(Number(x.toPrecision(6)));

export function readNkFile(text: string, name: string): NkFile {
  if (isBsplineMat(text)) {
    try { return { name, ...readBsplineMat(text), unit: 'nm', layout: 'plain' }; }
    catch (e) { throw new NkFileError(e instanceof Error ? e.message : String(e)); }
  }
  if (/\.mat$/i.test(name)) throw new NkFileError('這個 .mat 檔的格式尚未支援，目前只讀 CompleteEASE 的 B-Spline 材料檔。請在 CompleteEASE 把 n、k 匯出成文字檔再匯入。');
  const rows = parseCsv(/[,;\t]/.test(text) ? text : text.replace(/[ ]+/g, ','));
  // first data row: the first two cells are numbers
  const first = rows.findIndex(r => Number.isFinite(num(r[0])) && Number.isFinite(num(r[1])));
  if (first < 0) throw new NkFileError('找不到數值列。n/k 檔要有「波長、n、k」三欄數字（可有標題列）。');
  let header: string[] | null = null;
  for (let i = first - 1; i >= 0; i--) { if (rows[i].filter(c => c.trim() !== '').length >= 2) { header = rows[i]; break; } }
  const line = (i: number) => i + 1;

  let wl = 0, n = 1, k = 2, wlk = -1, unit: NkUnit = 'nm', layout: 'plain' | 'sea' = 'plain';
  if (header) {
    const roles = header.map(classify);
    const at = (r: Col) => roles.indexOf(r);
    wl = at('wl'); n = at('n'); k = at('k'); wlk = at('wlk');
    const missing = [wl < 0 ? '波長' : '', n < 0 ? 'n' : '', k < 0 ? 'k' : ''].filter(Boolean);
    if (missing.length) throw new NkFileError(`標題列「${header.map(c => c.trim()).filter(Boolean).join('、')}」看不出哪一欄是${missing.join('、')}。請把標題改成「波長 (nm)、n、k」，或刪掉標題列（沒有標題時固定讀前三欄：波長、n、k）。`);
    unit = unitOf(header[wl]);
    if (wlk >= 0) layout = 'sea';
  } else {
    // no header: three columns wavelength, n, k — or the four-column Semilab layout (the third column repeats the first)
    const body = rows.slice(first).filter(r => r.some(c => c.trim() !== ''));
    const four = body.length > 0 && body.every(r => Number.isFinite(num(r[3])) && Number.isFinite(num(r[2])) && Math.abs(num(r[2]) - num(r[0])) <= 1e-9 * Math.max(1, Math.abs(num(r[0]))));
    if (four) { layout = 'sea'; k = 3; wlk = 2; }
    else {
      const third = body.map(r => num(r[2]));
      if (third.some(v => !Number.isFinite(v))) throw new NkFileError(`第 3 欄不是每一列都有數字（沒有標題列時固定讀前三欄：波長、n、k）。`);
      if (median(third) > 30) throw new NkFileError(`第 3 欄的數值像波長（中位數 ${g(median(third))}），不像 k，無法判斷各欄的意思。請加上標題列，例如「wavelength (nm)、n、k」。`);
    }
  }

  const pts: { wl: number; n: number; k: number; line: number }[] = [];
  for (let i = first; i < rows.length; i++) {
    const r = rows[i];
    if (r.every(c => c.trim() === '')) continue;
    const x = num(r[wl]), nn = num(r[n]), kk = num(r[k]);
    if (![x, nn, kk].every(Number.isFinite)) throw new NkFileError(`第 ${line(i)} 列不是完整的數值（波長、n、k 都要有數字）：「${r.join(',').slice(0, 60)}」。`);
    if (wlk >= 0) { const xk = num(r[wlk]); if (!(Math.abs(xk - x) <= 1e-9 * Math.max(1, Math.abs(x)))) throw new NkFileError(`第 ${line(i)} 列 n 與 k 的波長不同（${g(x)} 與 ${g(xk)}），不能直接配對。`); }
    pts.push({ wl: toNm(x, unit), n: nn, k: kk, line: line(i) });
  }
  if (pts.length < NK_MIN_ROWS) throw new NkFileError(`只讀到 ${pts.length} 列，至少需要 ${NK_MIN_ROWS} 列「波長、n、k」。`);
  if (pts.some(p => !(p.wl > 0) || !Number.isFinite(p.wl))) throw new NkFileError(`波長要大於 0（讀到 ${g(pts.find(p => !(p.wl > 0))!.wl)}）。`);

  const lo = Math.min(...pts.map(p => p.wl)), hi = Math.max(...pts.map(p => p.wl));
  if (hi < 50) throw new NkFileError(`波長只有 ${g(lo)}–${g(hi)}，換算成 nm 不合理，單位看不出來（nm？µm？eV？）。請在標題列寫單位，例如「wavelength (nm)」、「wavelength (µm)」或「energy (eV)」。`);

  // repeated wavelength (checked on the sorted list), then the order
  const sorted = [...pts].sort((a, b) => a.wl - b.wl);
  for (let i = 1; i < sorted.length; i++) if (sorted[i].wl === sorted[i - 1].wl) throw new NkFileError(`波長重複：${g(sorted[i].wl)} nm（第 ${sorted[i - 1].line}、${sorted[i].line} 列）。`);
  let up = true, down = true, bad = -1;
  for (let i = 1; i < pts.length; i++) { if (!(pts[i].wl > pts[i - 1].wl)) up = false; if (!(pts[i].wl < pts[i - 1].wl)) down = false; if (!up && !down && bad < 0) bad = i; }
  if (!up && !down) throw new NkFileError(`波長不是遞增也不是遞減（第 ${pts[bad].line} 列的順序和前面相反）。`);
  const ordered = up ? pts : [...pts].reverse();

  const lowN = ordered.filter(p => p.n <= 0);
  if (lowN.length) throw new NkFileError(`n 要大於 0：第 ${lowN[0].line} 列（${g(lowN[0].wl)} nm）n = ${g(lowN[0].n)}${lowN.length > 1 ? `，共 ${lowN.length} 列` : ''}。`);
  const negK = ordered.filter(p => p.k < 0);
  if (negK.length) {
    const m = negK.reduce((a, p) => (p.k < a.k ? p : a));
    throw new NkFileError(`k 不可為負：第 ${negK[0].line} 列（${g(negK[0].wl)} nm）k = ${g(negK[0].k)}，共 ${negK.length} 列，最小 ${g(m.k)}（${g(m.wl)} nm）。即使只是量測雜訊的小負值，程式也不會自己改成 0；請改好檔案再匯入。`);
  }
  return { name, wavelengthNm: ordered.map(p => p.wl), n: ordered.map(p => p.n), k: ordered.map(p => p.k), unit, layout };
}

export interface NkSummary { count: number; minNm: number; maxNm: number; atRef: { n: number; k: number } | null }
/** What the confirmation line shows: rows, wavelength range, and n, k at 632.8 nm (linear interpolation) when the range contains it. */
export function summarizeNk(t: { wavelengthNm: number[]; n: number[]; k: number[] }): NkSummary {
  const x = t.wavelengthNm, ix = x.map((_, i) => i).sort((a, b) => x[a] - x[b]);
  const xs = ix.map(i => x[i]), ns = ix.map(i => t.n[i]), ks = ix.map(i => t.k[i]);
  const minNm = xs[0], maxNm = xs[xs.length - 1];
  let atRef: NkSummary['atRef'] = null;
  if (minNm <= NK_REFERENCE_NM && NK_REFERENCE_NM <= maxNm) {
    let j = 0;
    while (j < xs.length - 2 && xs[j + 1] < NK_REFERENCE_NM) j++;
    const f = xs[j + 1] === xs[j] ? 0 : (NK_REFERENCE_NM - xs[j]) / (xs[j + 1] - xs[j]);
    atRef = { n: ns[j] + f * (ns[j + 1] - ns[j]), k: ks[j] + f * (ks[j + 1] - ks[j]) };
  }
  return { count: xs.length, minNm, maxNm, atRef };
}
const fx = (v: number) => (v >= 1e-3 || v === 0 ? v.toFixed(4) : v.toExponential(3));
export function nkSummaryText(name: string, t: { wavelengthNm: number[]; n: number[]; k: number[] }): string {
  const s = summarizeNk(t);
  return `「${name}」：${s.count} 筆，波長 ${s.minNm.toFixed(1)}–${s.maxNm.toFixed(1)} nm${s.atRef ? `；${NK_REFERENCE_NM} nm：n = ${fx(s.atRef.n)}、k = ${fx(s.atRef.k)}` : ''}`;
}
