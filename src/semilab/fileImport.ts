/**
 * What kind of file was dropped, the message when it is the wrong one, the Ψ/Δ reader of the Ψ/Δ page (several files, a site column,
 * nm / µm / eV, an optional AOI column) and the "前 / 後" pairing of the material wizard.
 *
 * A file is never read as something it is not: an unknown layout is either refused with what it looks like, or (a plain numeric
 * table) shown to the user to name its columns. Nothing is guessed and then used.
 */
import { parseCsv, toNumber } from './csv';
import { HC_EV_NM } from './dispersion';
import { MATERIAL_FILE_FORMAT } from './materialStore';
import { parseSeaFitCsv, SeaFitFile } from './seaImport';
import { MeasuredData, MeasuredPoint } from './types';

export type FileKind = 'efit' | 'prefit' | 'efitNk' | 'nkTable' | 'psiDelta' | 'numeric' | 'materialJson' | 'stateJson' | 'image' | 'unknown';

export const FILE_KIND_LABEL: Record<FileKind, string> = {
  efit: 'SEA 擬合結果 E-FIT（SEA 重新擬合值（Refit））',
  prefit: '機台匯出的機台量測值（Recipe）CSV',
  efitNk: 'E-FIT-NK（n/k）檔',
  nkTable: 'n/k 檔（波長、n、k）',
  psiDelta: 'Ψ/Δ 量測檔',
  numeric: '沒有可辨識標題的數值表',
  materialJson: '本頁匯出的模型檔',
  stateJson: 'JSON 檔（不是本頁的模型檔）',
  image: '圖片',
  unknown: '無法辨識的檔案',
};

/** What each import expects, as said in the wrong-file message ("請改用 …"). */
export const EXPECTED_LABEL: Record<'efit' | 'prefit' | 'psiDelta' | 'nk' | 'materialJson' | 'image' | 'beforeAfter', string> = {
  efit: 'E-FIT.csv（SEA 擬合結果，檔名通常以 -E-FIT.csv 結尾）',
  prefit: '機台匯出的機台量測值（Recipe）CSV（含 Thickness [nm]、Goodness Of Fit 欄）',
  psiDelta: 'Ψ/Δ 量測檔（CSV：波長或能量、Ψ、Δ，可有 AOI、site 欄）',
  nk: 'n/k 檔（波長、n、k）',
  materialJson: '本頁「匯出模型檔」存下的 .json',
  image: 'SEA 畫面截圖（PNG／JPG）',
  beforeAfter: '機台量測值（Recipe）（機台 CSV）與 SEA 重新擬合值（Refit）（-E-FIT.csv）兩個檔',
};

export interface Classified { kind: FileKind; detail: string; sea?: SeaFitFile; seaError?: string }

/** A data row: at least three numeric cells (a text site column may come first). */
const isDataRow = (r: string[]) => r.filter(x => Number.isFinite(toNumber(x))).length >= 3;
const IMAGE_EXT =/\.(png|jpe?g|bmp|gif|webp|tiff?)$/i;

/** Classifies a file from its name and text. `text` may be the decoded bytes of a binary file (an image is recognised by name or signature). */
export function classifyFile(name: string, text: string): Classified {
  if (IMAGE_EXT.test(name) || text.startsWith('\uFFFDPNG') || text.startsWith('\x89PNG') || /^\uFFFD\uFFFD\uFFFD/.test(text)) return { kind: 'image', detail: '' };
  const t = text.replace(/^\uFEFF/, '').trim();
  if (!t) return { kind: 'unknown', detail: '檔案是空的' };
  if (t.startsWith('{') || t.startsWith('[')) {
    try {
      const j = JSON.parse(t) as { format?: string };
      return j && j.format === MATERIAL_FILE_FORMAT ? { kind: 'materialJson', detail: '' } : { kind: 'stateJson', detail: '' };
    } catch { return { kind: 'unknown', detail: '看起來像 JSON，但內容無法解析' }; }
  }
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x08\x0E-\x1F]/.test(t.slice(0, 2000))) return { kind: 'unknown', detail: '二進位檔（不是文字或 CSV）' };
  const rows = parseCsv(t).filter(r => r.some(c => c.trim() !== ''));
  const cells = (n: number) => rows.slice(0, n).flat().map(c => c.trim());
  if (/^nkchart$/i.test(rows[0]?.[0]?.trim() ?? '') || cells(4).some(c => /^X of [nk]\b|^nodes - k$|^[nk] - [nk]$/i.test(c))) return { kind: 'efitNk', detail: '' };
  const header = (rows[0] ?? []).map(h => h.trim());
  if (header.includes('Phase No.') && header.includes('d(nm)')) return seaKind('efit', t);
  if (header.includes('SiteNo') || header.some(h => /Thickness \[nm\]$/.test(h))) return seaKind('prefit', t);
  const firstData = rows.findIndex(isDataRow);
  const head =firstData > 0 ? rows[firstData - 1].map(h => h.trim().toLowerCase()) : [];
  const psi = head.some(h => /psi|ψ/i.test(h)), delta = head.some(h => /delta|δ|Δ/i.test(h));
  if (psi || delta) return { kind: 'psiDelta', detail: '' };
  if (head.some(h => /^n(\s*\(.*\))?$/.test(h)) && head.some(h => /^k(\s*\(.*\))?$/.test(h))) return { kind: 'nkTable', detail: '' };
  if (firstData >= 0) return { kind: 'numeric', detail: '' };
  return { kind: 'unknown', detail: '找不到至少三欄的數值資料列' };
}

function seaKind(kind: 'efit' | 'prefit', text: string): Classified {
  try {
    const sea = parseSeaFitCsv(text);
    return { kind: sea.format === 'E-FIT' ? 'efit' : 'prefit', detail: '', sea };
  } catch (e) {
    return { kind, detail: '', seaError: e instanceof Error ? e.message : String(e) };
  }
}

/** The message for a file that is not what the import wants (e.g. 「這是 E-FIT-NK（n/k）檔，請改用 E-FIT.csv」); null when it is. */
export function wrongFileMessage(c: Classified, want: keyof typeof EXPECTED_LABEL): string | null {
  const ok: Record<keyof typeof EXPECTED_LABEL, FileKind[]> = {
    efit: ['efit'], prefit: ['prefit'], psiDelta: ['psiDelta', 'numeric'], nk: ['efitNk', 'nkTable', 'numeric'],
    materialJson: ['materialJson'], image: ['image'], beforeAfter: ['efit', 'prefit'],
  };
  if (ok[want].includes(c.kind)) return null;
  const what = c.kind === 'unknown' ? `無法辨識這個檔案${c.detail ? `（${c.detail}）` : ''}` : `這是${/^[\u4e00-\u9fff「]/.test(FILE_KIND_LABEL[c.kind]) ? "" : " "}${FILE_KIND_LABEL[c.kind]}`;
  return `${what}，請改用 ${EXPECTED_LABEL[want]}。`;
}

// ───────────── Ψ/Δ ─────────────
export type XUnit = 'nm' | 'um' | 'eV';
export interface PsiColumns { x: number; unit: XUnit; psi: number; delta: number; aoi: number | null; site: number | null }

export interface PsiSite { label: string; data: MeasuredData }
export interface PsiParsed { status: 'ok'; sites: PsiSite[]; columns: PsiColumns; header: string[]; notes: string[]; hasAoi: boolean }
export interface PsiNeedsMapping {
  status: 'needsMapping'; reason: string;
  /** First rows as in the file (≤ 8), for the user to pick the columns from. */
  preview: string[][]; columnCount: number; header: string[];
  /** Columns that were recognised (shown pre-selected; the user still confirms). */
  partial: Partial<PsiColumns>;
}

const UNIT_LABEL: Record<XUnit, string> = { nm: '波長（nm）', um: '波長（µm）', eV: '能量（eV）' };
const notSigma = (h: string) => !/err|sigma|std|σ|unc/i.test(h);

function detectColumns(head: string[], sample: number[][]): { cols: Partial<PsiColumns>; missing: string[] } {
  const find = (re: RegExp, extra: (h: string) => boolean = () => true) => head.findIndex(h => re.test(h) && extra(h));
  const cols: Partial<PsiColumns> = {};
  const missing: string[] = [];
  const cE = find(/energy|\(ev\)|\bev\b|能量|photon/i);
  const cW = find(/wavelength|lambda|λ|波長|\bwl\b/i);
  if (cW >= 0) {
    const h = head[cW];
    if (/µm|μm|\bum\b|micron/i.test(h)) { cols.x = cW; cols.unit = 'um'; }
    else if (/\bnm\b|\(nm\)|\[nm\]/i.test(h)) { cols.x = cW; cols.unit = 'nm'; }
    else {
      // header without a unit: only unambiguous value ranges are accepted
      const v = sample.map(r => r[cW]).filter(Number.isFinite);
      if (v.length && v.every(x => x >= 100 && x <= 3000)) { cols.x = cW; cols.unit = 'nm'; }
      else if (v.length && v.every(x => x >= 0.1 && x <= 3)) { cols.x = cW; cols.unit = 'um'; }
      else { cols.x = cW; missing.push('波長單位（nm 或 µm）'); }
    }
  } else if (cE >= 0) { cols.x = cE; cols.unit = 'eV'; }
  else missing.push('波長或能量欄');
  const cPsi = find(/psi|ψ/i, notSigma), cDelta = find(/delta|δ|Δ/i, notSigma);
  if (cPsi >= 0) cols.psi = cPsi; else missing.push('Ψ 欄');
  if (cDelta >= 0) cols.delta = cDelta; else missing.push('Δ 欄');
  const cAoi = find(/aoi|angle|incidence|入射|θ/i, h => !/shift/i.test(h));
  cols.aoi = cAoi >= 0 ? cAoi : null;
  const cSite = find(/^(site|site\s*no\.?|siteno|site\s*id|site\s*#|point|point\s*no\.?|點|點號|位置)$/i);
  cols.site = cSite >= 0 ? cSite : null;
  return { cols, missing };
}

/**
 * Reads one Ψ/Δ file. Without `columns` the columns are recognised from the header; anything that cannot be recognised for certain
 * returns `needsMapping` with the first rows (never a guess that is then used). With `columns` (the user's choice) they are used as given.
 */
export function parsePsiDeltaFile(text: string, name: string, columns?: PsiColumns): PsiParsed | PsiNeedsMapping {
  const c = classifyFile(name, text);
  if (c.kind !== 'psiDelta' && c.kind !== 'numeric') throw new Error(wrongFileMessage(c, 'psiDelta')!);
  const rows = parseCsv(text).filter(r => r.some(x => x.trim() !== ''));
  const isData = isDataRow;
  const firstData = rows.findIndex(isData);
  if (firstData < 0) throw new Error('找不到數值資料列：需要至少三欄（波長或能量、Ψ、Δ）。');
  const header = firstData > 0 ? rows[firstData - 1].map(h => h.trim()) : [];
  const dataRows = rows.slice(firstData).filter(isData);
  const width = Math.max(...rows.slice(Math.max(0, firstData - 1), firstData + 8).map(r => r.length));
  const preview = rows.slice(Math.max(0, firstData - 1), firstData + 7).map(r => Array.from({ length: width }, (_, i) => r[i] ?? ''));
  let cols: PsiColumns;
  if (columns) cols = columns;
  else {
    const sample = dataRows.slice(0, 50).map(r => r.map(toNumber));
    const { cols: found, missing } = detectColumns(header.map(h => h.toLowerCase()), sample);
    if (missing.length) {
      return {
        status: 'needsMapping', preview, columnCount: width, header, partial: found,
        reason: header.length ? `標題列認不出：${missing.join('、')}。請指定各欄的意義。` : `檔案沒有標題列，無法確定各欄的意義。請指定各欄。`,
      };
    }
    cols = found as PsiColumns;
  }
  for (const [k, v] of [['波長／能量', cols.x], ['Ψ', cols.psi], ['Δ', cols.delta]] as const) if (!(v >= 0 && v < width)) throw new Error(`「${k}」欄的位置不正確。`);
  if (new Set([cols.x, cols.psi, cols.delta]).size < 3) throw new Error('波長／能量、Ψ、Δ 必須是三個不同的欄。');
  const groups = new Map<string, MeasuredPoint[]>();
  let bad = 0;
  for (const r of dataRows) {
    const x = toNumber(r[cols.x]), psi = toNumber(r[cols.psi]), delta = toNumber(r[cols.delta]);
    if (![x, psi, delta].every(Number.isFinite) || x <= 0) { bad++; continue; }
    const wl = cols.unit === 'eV' ? HC_EV_NM / x : cols.unit === 'um' ? x * 1000 : x;
    const aoi = cols.aoi !== null ? toNumber(r[cols.aoi]) : NaN;
    const key = cols.site !== null ? (r[cols.site] ?? '').trim() || '?' : '';
    const list = groups.get(key) ?? [];
    list.push({ wavelengthNm: wl, psi, delta, ...(Number.isFinite(aoi) ? { aoi } : {}) });
    groups.set(key, list);
  }
  const notes: string[] = [];
  const sites: PsiSite[] = [];
  for (const [key, points] of groups) {
    if (points.length < 3) { notes.push(`site「${key}」只有 ${points.length} 點，未匯入。`); continue; }
    points.sort((a, b) => a.wavelengthNm - b.wavelengthNm);
    const aoiOptions = [...new Set(points.filter(p => p.aoi !== undefined).map(p => Math.round(p.aoi! * 1000) / 1000))].sort((a, b) => a - b);
    sites.push({ label: key ? `${name}｜site ${key}` : name, data: { name: key ? `${name} [site ${key}]` : name, points, aoiOptions } });
  }
  if (!sites.length) throw new Error('有效資料點少於 3 個。');
  if (bad) notes.push(`${bad} 列數值不完整或 x ≤ 0，已略過。`);
  const hasAoi = cols.aoi !== null && sites.some(s => s.data.aoiOptions.length > 0);
  return { status: 'ok', sites, columns: cols, header, notes, hasAoi };
}

export const describeColumns = (c: PsiColumns, header: string[]): string => {
  const n = (i: number | null) => (i === null ? '無' : `第 ${i + 1} 欄${header[i] ? `「${header[i]}」` : ''}`);
  return `${UNIT_LABEL[c.unit]}：${n(c.x)}；Ψ：${n(c.psi)}；Δ：${n(c.delta)}；AOI：${n(c.aoi)}；site：${n(c.site)}`;
};

// ───────────── material wizard: 前 / 後 in any order ─────────────
export interface BeforeAfterPair { pre: { name: string; file: SeaFitFile }; post: { name: string; file: SeaFitFile } }

/** Two files dropped together: whichever is the machine pre-fit is 機台量測值（Recipe）, whichever is the E-FIT is SEA 重新擬合值（Refit）, whatever the order. */
export function pairBeforeAfter(files: readonly { name: string; text: string }[]): BeforeAfterPair {
  if (files.length !== 2) throw new Error(`需要 2 個檔（機台量測值（Recipe）與 SEA 重新擬合值（Refit）），目前是 ${files.length} 個。`);
  const c = files.map(f => ({ f, c: classifyFile(f.name, f.text) }));
  for (const x of c) {
    const wrong = wrongFileMessage(x.c, 'beforeAfter');
    if (wrong) throw new Error(`「${x.f.name}」：${wrong}`);
    if (x.c.seaError) throw new Error(`「${x.f.name}」（${FILE_KIND_LABEL[x.c.kind]}）讀取失敗：${x.c.seaError}`);
  }
  const pre = c.filter(x => x.c.kind === 'prefit'), post = c.filter(x => x.c.kind === 'efit');
  if (pre.length !== 1 || post.length !== 1) {
    const both = c[0].c.kind;
    throw new Error(`兩個檔都是${FILE_KIND_LABEL[both]}；需要一個機台量測值（Recipe）（${EXPECTED_LABEL.prefit}）和一個SEA 重新擬合值（Refit）（${EXPECTED_LABEL.efit}）。`);
  }
  return { pre: { name: pre[0].f.name, file: pre[0].c.sea! }, post: { name: post[0].f.name, file: post[0].c.sea! } };
}

/** Default set name when the optional name is left empty: the shared part of the two file names (or the SEA 重新擬合值（Refit） file name). */
export function defaultSetName(preName: string, postName: string): string {
  const strip = (s: string) => s.replace(/\.(csv|txt)$/i, '').replace(/[-_ ]?E-FIT$/i, '');
  const a = strip(preName), b = strip(postName);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const common = a.slice(0, i).replace(/[-_ .]+$/, '');
  return common.length >= 3 ? common : b || a;
}
