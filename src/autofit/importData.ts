/**
 * Ψ/Δ import of the auto-fit page.
 *
 *  - CompleteEASE binary .SE: recognised from the bytes (any extension); a file named .SE that is not one is refused.
 *  - Horizontal table (CompleteEASE copy): wavelength, Psi 65.00, Delta 65.00, Psi 70.00, … Columns marked "Model" in the row
 *    above the header (or in the header) are calculated values and are never imported.
 *  - Vertical table: wavelength or energy, AOI, Ψ, Δ (and an optional site column) — the existing reader of the Semilab page,
 *    including its "name the columns" step when the header cannot be recognised for certain.
 * A file of another kind is refused with what it is and where it belongs. Nothing is guessed and then used.
 */
import { parseCsv, toNumber } from '../semilab/csv';
import { classifyFile, Classified, FILE_KIND_LABEL, parsePsiDeltaFile, PsiColumns, PsiNeedsMapping } from '../semilab/fileImport';
import { looksLikeSe, readSeFile, SeFile, SeFormatError, SE_UNSUPPORTED } from './seFile';
import { HC } from './problem';
import type { PsiDeltaPoint } from './types';

export const DEFAULT_AOI = 75;

export interface ImportedSite { label: string; points: PsiDeltaPoint[] }
export interface ImportOk {
  status: 'ok';
  fileName: string;
  format: 'se' | 'horizontal' | 'vertical';
  sites: ImportedSite[];
  /** True when the file has no angle: every point carries NaN and the page asks for the AOI (default 75°). */
  needsAoi: boolean;
  notes: string[];
  se?: SeFile;
}
export interface ImportNeedsMapping extends Omit<PsiNeedsMapping, 'status'> { status: 'needsMapping'; fileName: string; text: string }
export type ImportResult = ImportOk | ImportNeedsMapping;

/** Where a wrongly dropped file belongs. */
const WHERE: Partial<Record<Classified['kind'], string>> = {
  efit: '請到「Semilab 膜厚校正」分頁使用',
  prefit: '請到「Semilab 膜厚校正」分頁的「機台量測值（Recipe CSV）」',
  efitNk: '這是 n/k，不是 Ψ/Δ；可在「擬合設定」的實測基板當基板 n/k 使用',
  nkTable: '這是 n/k，不是 Ψ/Δ；可在「擬合設定」的實測基板當基板 n/k 使用',
  materialJson: '請到「Semilab 膜厚校正」分頁的「校正模型管理」匯入',
  stateJson: '這裡只接受 Ψ/Δ 量測檔',
  image: '這是畫面截圖，不是量測檔；請匯入 Ψ/Δ 數值檔',
};

export function wrongFile(name: string, c: Classified): string {
  const what = c.kind === 'unknown' ? `無法辨識「${name}」${c.detail ? `（${c.detail}）` : ''}` : `「${name}」是${FILE_KIND_LABEL[c.kind]}`;
  return `${what}。${WHERE[c.kind] ?? ''}${WHERE[c.kind] ? '。' : ''}這裡需要 Ψ/Δ 量測檔：CompleteEASE .SE、直式 CSV（波長、AOI、Ψ、Δ）或橫式 CSV（波長、Psi 65.00、Delta 65.00…）。`;
}

type XUnit = 'nm' | 'um' | 'eV';
function unitOf(header: string, values: number[]): XUnit | null {
  if (/\bev\b|\(ev\)|energy|能量/i.test(header)) return 'eV';
  if (/µm|μm|\bum\b|micron/i.test(header)) return 'um';
  if (/\bnm\b|\(nm\)|\[nm\]/i.test(header)) return 'nm';
  if (/wavelength|λ|波長/i.test(header)) {
    if (values.length && values.every(v => v >= 100 && v <= 3000)) return 'nm';
    if (values.length && values.every(v => v >= 0.1 && v <= 3)) return 'um';
  }
  return null;
}
const toNm = (x: number, u: XUnit) => (u === 'eV' ? HC / x : u === 'um' ? x * 1000 : x);

const PD = /^\s*(psi|ψ|delta|δ|Δ)\s*[\s_(]*([0-9]+(?:\.[0-9]+)?)\s*(?:°|deg)?\s*\)?\s*(.*)$/i;

/** Horizontal (one Ψ, Δ pair per angle) table, or null when the file is not one. */
export function parseHorizontal(text: string, fileName: string): ImportOk | null {
  const rows = parseCsv(text.replace(/^\uFEFF/, '')).map(r => r.map(c => c.trim()));
  const h = rows.findIndex(r => r.filter(c => PD.test(c)).length >= 2 && r.some(c => /^psi|^ψ/i.test(c)) && r.some(c => /^delta|^δ|^Δ/i.test(c)));
  if (h < 0) return null;
  const header = rows[h], above = h > 0 ? rows[h - 1] : [];
  const measured = new Map<number, { psi?: number; delta?: number }>();
  let modelCols = 0;
  header.forEach((cell, i) => {
    const m = PD.exec(cell);
    if (!m) return;
    if (/model|calc|generated|fit/i.test(above[i] ?? '') || /model|calc|generated|fit/i.test(m[3])) { modelCols++; return; }
    const angle = Number(m[2]), kind = /^(psi|ψ)$/i.test(m[1]) ? 'psi' : 'delta';
    const e = measured.get(angle) ?? {};
    if (e[kind] !== undefined) throw new Error(`「${fileName}」有兩個「${cell}」欄，且上方沒有標「Model」，無法分辨哪一個是量測值。請刪掉計算值欄，或改用直式（波長、AOI、Ψ、Δ）。`);
    e[kind] = i; measured.set(angle, e);
  });
  if (!measured.size) throw new Error(`「${fileName}」的 Ψ/Δ 欄全部標為 Model（計算值），沒有量測值可匯入。`);
  for (const [a, e] of measured) if (e.psi === undefined || e.delta === undefined) throw new Error(`「${fileName}」的 ${a}° 只有 ${e.psi === undefined ? 'Delta' : 'Psi'}，缺少另一欄。`);
  const xCol = header.findIndex(c => /wavelength|λ|波長|energy|\bev\b|能量|\bnm\b|µm|μm/i.test(c));
  if (xCol < 0) throw new Error(`「${fileName}」找不到波長或能量欄（標題需含 Wavelength、nm、µm 或 eV）。`);
  const data = rows.slice(h + 1).filter(r => Number.isFinite(toNumber(r[xCol])));
  const unit = unitOf(header[xCol], data.slice(0, 50).map(r => toNumber(r[xCol])));
  if (!unit) throw new Error(`「${fileName}」的「${header[xCol]}」看不出單位（nm、µm 或 eV）。請在標題寫明，例如 Wavelength (nm)。`);
  const points: PsiDeltaPoint[] = [];
  let skipped = 0;
  for (const r of data) {
    const x = toNumber(r[xCol]);
    for (const [a, e] of measured) {
      const psi = toNumber(r[e.psi!]), delta = toNumber(r[e.delta!]);
      if (!(x > 0) || !Number.isFinite(psi) || !Number.isFinite(delta)) { skipped++; continue; }
      points.push({ wavelengthNm: toNm(x, unit), aoiDeg: a, psiDeg: psi, deltaDeg: delta });
    }
  }
  if (points.length < 10) throw new Error(`「${fileName}」有效的 Ψ/Δ 點少於 10 個。`);
  const notes = [`橫式：角度 ${[...measured.keys()].join('、')}°`];
  if (modelCols) notes.push(`略過 ${modelCols} 個標為 Model 的計算值欄。`);
  if (skipped) notes.push(`${skipped} 個空白或非數值的格已略過。`);
  return { status: 'ok', fileName, format: 'horizontal', sites: [{ label: fileName, points }], needsAoi: false, notes };
}

/** Vertical table through the Semilab page reader. `columns`: the user's choice after a needsMapping answer. */
export function parseVertical(text: string, fileName: string, columns?: PsiColumns): ImportResult {
  const r = parsePsiDeltaFile(text, fileName, columns);
  if (r.status === 'needsMapping') return { ...r, status: 'needsMapping', fileName, text };
  const sites = r.sites.map(s => ({ label: s.label, points: s.data.points.map(p => ({ wavelengthNm: p.wavelengthNm, aoiDeg: p.aoi ?? NaN, psiDeg: p.psi, deltaDeg: p.delta })) }));
  const needsAoi = sites.some(s => s.points.some(p => !Number.isFinite(p.aoiDeg)));
  return { status: 'ok', fileName, format: 'vertical', sites, needsAoi, notes: r.notes };
}

/** Reads one dropped file. The bytes are looked at first; text decoding happens only for non-.SE files. */
export async function importFile(file: { name: string; arrayBuffer(): Promise<ArrayBuffer> }): Promise<ImportResult> {
  const buf = await file.arrayBuffer();
  return importBytes(file.name, buf);
}

export function importBytes(name: string, buf: ArrayBuffer, columns?: PsiColumns): ImportResult {
  if (looksLikeSe(buf)) {
    const se = readSeFile(buf);
    return { status: 'ok', fileName: name, format: 'se', sites: [{ label: name, points: se.points }], needsAoi: false, se,
      notes: ['CompleteEASE .SE：檔內存的先前擬合參數未匯入，也不當初始值。'] };
  }
  if (/\.se$/i.test(name)) throw new SeFormatError('內容不是 CompleteEASE .SE 檔（可能是改了副檔名的其他檔案）');
  const text = new TextDecoder('utf-8').decode(buf);
  const c = classifyFile(name, text);
  if (c.kind !== 'psiDelta' && c.kind !== 'numeric') throw new Error(wrongFile(name, c));
  if (!columns) { const h = parseHorizontal(text, name); if (h) return h; }
  return parseVertical(text, name, columns);
}

export { SE_UNSUPPORTED };

/** Fills the AOI of points that have none. */
export function withAoi(sites: ImportedSite[], aoiDeg: number): ImportedSite[] {
  return sites.map(s => ({ ...s, points: s.points.map(p => (Number.isFinite(p.aoiDeg) ? p : { ...p, aoiDeg })) }));
}

/** One-line description: angles, wavelength range, number of points. */
export function describeSite(points: readonly PsiDeltaPoint[]): { angles: number[]; minNm: number; maxNm: number; count: number } {
  const angles = [...new Set(points.map(p => p.aoiDeg).filter(Number.isFinite))].sort((a, b) => a - b);
  let minNm = Infinity, maxNm = -Infinity;
  for (const p of points) { minNm = Math.min(minNm, p.wavelengthNm); maxNm = Math.max(maxNm, p.wavelengthNm); }
  return { angles, minNm, maxNm, count: points.length };
}
