/**
 * Writers for the two SEA export formats (layouts copied from SEA's E-FIT.csv and E-FIT-NK.csv; CRLF, no BOM).
 *
 * E-FIT.csv  = three tables, each followed by 8 statistics rows:
 *   1. one row per site: Phase No., Phase Desc, SubLay No., Site No., X, Y, Z, d(nm), d 2Sigma(nm), parameters (value, 2Sigma), Eps_inf,
 *      n/k @ 248 and 632.8 nm, R2, Date&Time, Measure
 *   2. the substrate ("si") rows: only the n/k columns, R2, Date&Time, Measure are filled
 *   3. "Total thickness (nm) / AOI Shift / R2" per site
 * Statistics (verified against a SEA E-FIT.csv): Standard Deviation is the population SD (÷N); Standard Deviation Uniformity =
 * SD/mean·100; Uniformity = (max − min)/(max + min)·100; High-Low Variation = 2·Uniformity; a zero mean or denominator gives 0.
 *
 * Two sources, never mixed in one file: "program" (the values this page fitted) and "sea" (the values exactly as imported).
 */
import { dispersionNk } from './dispersion';
import { defaultFilm, filmBlocks } from './film';
import { phaseNk, substrateNk } from './forward';
import { composeModel, fitIsCurrent, paramsFromSea, SharedStructure, SiteParams, SiteState } from './state';
import { isFilmType, NkTable, OSCILLATOR_PARAMS } from './types';

export type ExportSource = 'program' | 'sea';

// ───────────── formatting ─────────────
/** Fixed decimals with trailing zeros removed ("0.5", "12.34", "0"). */
export function fixed(v: number, decimals: number): string {
  if (!Number.isFinite(v)) return '';
  const s = v.toFixed(decimals);
  const t = s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
  return t === '-0' ? '0' : t;
}

/** .NET-style "R"/G15: up to 15 significant digits, scientific (E-05) when the exponent is < −4 or ≥ 15. */
export function g15(v: number): string {
  if (v === 0) return '0';
  const exp = Math.floor(Math.log10(Math.abs(v)));
  const digits = Number(v.toPrecision(15));
  if (exp >= -4 && exp < 15) return String(digits);
  const [m, e] = digits.toExponential(14).split('e');
  const mant = m.replace(/0+$/, '').replace(/\.$/, '');
  const sign = e.startsWith('-') ? '-' : '+';
  return `${mant}E${sign}${e.replace(/^[+-]/, '').padStart(2, '0')}`;
}

function cell(v: string): string { return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; }
const line = (cells: string[]) => cells.map(cell).join(',') + '\r\n';

function pad(n: number, w = 2) { return String(n).padStart(w, '0'); }
/** `'2026/12/22 14:03:05.123'` — the apostrophes are part of SEA's text. */
export function seaDateTime(d: Date): string {
  return `'${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}'`;
}

// ───────────── statistics ─────────────
export interface SummaryStats { min: number; max: number; range: number; avg: number; sd: number; sdu: number; unif: number; hlv: number }

export function summaryStats(values: readonly number[]): SummaryStats | null {
  const v = values.filter(Number.isFinite);
  if (v.length === 0) return null;
  const min = Math.min(...v), max = Math.max(...v), avg = v.reduce((s, x) => s + x, 0) / v.length;
  const sd = Math.sqrt(v.reduce((s, x) => s + (x - avg) ** 2, 0) / v.length);
  const unif = max + min === 0 ? 0 : (max - min) / (max + min) * 100;
  return { min, max, range: max - min, avg, sd, sdu: avg === 0 ? 0 : sd / avg * 100, unif, hlv: 2 * unif };
}

const STAT_LABELS = ['Minimum', 'Maximum', 'Range', 'Average', 'Standard Deviation', 'Standard Deviation Uniformity', 'Uniformity', 'High-Low Variation'] as const;

/** `averageOnly` columns get only the Average row; Minimum, Maximum, Range, SD, both uniformities and High-Low Variation stay empty. */
function statRows(rows: string[][], width: number, statCols: number[], averageOnly: readonly number[] = []): string[][] {
  const out = STAT_LABELS.map(l => { const r = new Array<string>(width).fill(''); r[0] = l; return r; });
  const avgRow = STAT_LABELS.indexOf('Average');
  for (const c of statCols) {
    const st = summaryStats(rows.map(r => Number(r[c])).filter((v, i) => (rows[i][c] ?? '').trim() !== '' && Number.isFinite(v)));
    if (!st) continue;
    const only = averageOnly.includes(c);
    [st.min, st.max, st.range, st.avg, st.sd, st.sdu, st.unif, st.hlv].forEach((v, i) => { if (!only || i === avgRow) out[i][c] = fixed(v, 4); });
  }
  return out;
}

// ───────────── E-FIT ─────────────
export interface EFitSite { no: number; x: number | null; y: number | null; z: number | null; efit: string[]; si: string[]; aoi: string[] }

function oscHeaders(params: SiteParams): { valueHeader: string; sigmaHeader: string }[] {
  const out: { valueHeader: string; sigmaHeader: string }[] = [];
  params.oscillators.forEach((o, i) => {
    for (const spec of OSCILLATOR_PARAMS[o.type]) {
      const unit = spec.unit ? ` (${spec.unit})` : '';
      const h = `Ph1 - ${o.type}[${i + 1}] - ${spec.label}${unit}`;
      out.push({ valueHeader: h, sigmaHeader: `${h}2Sigma` });
    }
  });
  return out;
}

export function efitHeader(params: SiteParams): string[] {
  const head = ['Phase No.', 'Phase Desc', 'SubLay No.', 'Site No.', 'X', 'Y', 'Z', 'd(nm)', 'd 2Sigma(nm)'];
  const osc = oscHeaders(params).flatMap(h => [h.valueHeader, h.sigmaHeader]);
  return [...head, ...osc, 'Ph1 - Eps_inf', 'Ph1 - Eps_inf2Sigma', 'n@248nm', 'k@248nm', 'n@632.8nm', 'k@632.8nm', 'R2', 'Date&Time', 'Measure'];
}

export const AOI_HEADER = ['', '', '', 'Site No.', 'X', 'Y', 'Z', 'Total thickness (nm)', 'AOI Shift', 'R2', 'Date&Time', 'Measure'];

function statColumns(header: string[]): number[] {
  return header.map((h, i) => ({ h, i })).filter(({ h }) => h === 'd(nm)' || (/^Ph\d+ - /.test(h) && !/2Sigma$/.test(h)) || /^[nk]@/.test(h)).map(x => x.i);
}

export interface AssembleOptions {
  /** Thickness statistics (d(nm) and Total thickness) as Average only: used when some points of the set have no thickness, so the
   *  spread of the written points would look better than the real wafer (the points left out are often the thickest/thinnest). */
  thicknessAverageOnly?: boolean;
}

/** Assembles the whole file from per-site cell rows (shared by both sources). */
export function assembleEFit(header: string[], aoiHeader: string[], sites: readonly EFitSite[], options: AssembleOptions = {}): string {
  const width = header.length;
  const fit = (r: string[]) => { const a = r.slice(0, width); while (a.length < width) a.push(''); return a; };
  const t1 = sites.map(s => fit(s.efit)), t2 = sites.map(s => fit(s.si)), t3 = sites.map(s => fit(s.aoi));
  const blank = new Array<string>(width).fill('');
  const nkCols = header.map((h, i) => ({ h, i })).filter(({ h }) => /^[nk]@/.test(h)).map(x => x.i);
  const aoiW = aoiHeader.length ? Math.max(width, aoiHeader.length) : width;
  const aoiCols = [aoiHeader.indexOf('Total thickness (nm)'), aoiHeader.indexOf('AOI Shift'), aoiHeader.indexOf('R2')].filter(i => i >= 0);
  const avgOnly1 = options.thicknessAverageOnly ? [header.indexOf('d(nm)')].filter(i => i >= 0) : [];
  const avgOnly3 = options.thicknessAverageOnly ? [aoiHeader.indexOf('Total thickness (nm)')].filter(i => i >= 0) : [];
  const parts: string[][] = [
    header, ...t1, blank, ...statRows(t1, width, statColumns(header), avgOnly1), blank, blank,
    ...t2, blank, ...statRows(t2, width, nkCols), blank, blank,
    fit(aoiHeader), ...t3, blank, ...statRows(t3, aoiW, aoiCols, avgOnly3),
  ];
  return parts.map(line).join('');
}

export function fmtOrBlank(v: number | null | undefined, d: number): string { return v === null || v === undefined || !Number.isFinite(v) ? '' : fixed(v, d); }

/** Substrate n/k at 248 and 632.8 nm as the program uses it (the Si-final table unless an nk file was loaded). */
function substrateRow(shared: SharedStructure): { n248: number; k248: number; n632: number; k632: number } {
  const model = composeModel(shared, { thicknessNm: 1, fitThickness: false, epsInf: 1, epsInfFit: false, oscillators: [], aoiShiftDeg: 0, fitAoiShift: false });
  const a = substrateNk(model, 248), b = substrateNk(model, 632.8);
  return { n248: a.n, k248: a.k, n632: b.n, k632: b.k };
}

export interface ProgramExportResult { text: string; written: number[]; skipped: { no: number; reason: string }[] }

/** "Program fit" source: only sites that have a successful fit; every other site is listed as skipped (no number is invented). */
export function buildProgramEFit(shared: SharedStructure, sites: readonly SiteState[], measureBase: string | null): ProgramExportResult {
  const skipped: { no: number; reason: string }[] = [];
  const usable = sites.filter(s => {
    if (!s.fit) { skipped.push({ no: s.no, reason: s.curve ? '尚未擬合' : '無曲線，未擬合' }); return false; }
    if (!s.fit.ok) { skipped.push({ no: s.no, reason: `擬合未成功（${s.fit.status}）` }); return false; }
    return true;
  });
  if (usable.length === 0) throw new Error('沒有任何 site 有成功的程式擬合結果，無法匯出「程式擬合結果」。');
  if (isFilmType(shared.phase.type)) return buildFilmProgramEFit(shared, usable, skipped, measureBase);
  const ref = usable[0].fit!.fitted;
  const sig = (p: SiteParams) => p.oscillators.map(o => o.type).join('|');
  const bad = usable.find(s => sig(s.fit!.fitted) !== sig(ref));
  if (bad) throw new Error(`site ${bad.no} 的色散公式結構與 site ${usable[0].no} 不同，無法寫在同一個 E-FIT 檔。`);
  const header = efitHeader(ref);
  const si = substrateRow(shared);
  const out: EFitSite[] = usable.map(s => {
    const f = s.fit!, p = f.fitted;
    const sigmaOf = (id: string) => f.params.find(q => q.id === id);
    const cellFor = (id: string, d: number): [string, string] => {
      const q = sigmaOf(id);
      return [fixed(q ? q.value : NaN, d), q?.fitted ? fmtOrBlank(q.sigma2, 6) : '0'];
    };
    const when = seaDateTime(new Date(f.at)), measure = `${measureBase ?? 'AutoEllipso'} ${s.no}`;
    const xyz = [s.x, s.y, s.z].map(v => fmtOrBlank(v, 3));
    const dd = cellFor('thickness', 3);
    const r2 = fmtOrBlank(f.metrics.r2, 5);
    const cols: string[] = ['1', shared.phase.description, '0', '', ...xyz, dd[0], q3(sigmaOf('thickness')?.fitted ? sigmaOf('thickness')!.sigma2 : 0)];
    p.oscillators.forEach(o => { for (const spec of OSCILLATOR_PARAMS[o.type]) { const c = cellFor(`${o.id}:${spec.key}`, 6); cols.push(c[0], c[1]); } });
    const eps = cellFor('epsInf', 6);
    cols.push(eps[0], eps[1], fmtOrBlank(f.n248, 4), fmtOrBlank(f.k248, 4), fmtOrBlank(f.n6328, 4), fmtOrBlank(f.k6328, 4), r2, when, measure);
    const siCells = new Array<string>(header.length).fill('');
    siCells.splice(0, 9, '0', 'si', '0', '', ...xyz, '   infinity', '   infinity');
    const nk0 = header.indexOf('n@248nm');
    siCells.splice(nk0, 4, fixed(si.n248, 4), fixed(si.k248, 4), fixed(si.n632, 4), fixed(si.k632, 4));
    siCells.splice(nk0 + 4, 3, r2, when, measure);
    const thickness = fixed(p.thicknessNm, 3);
    const aoi = ['', 'Model', '', '', ...xyz, thickness, fixed(p.aoiShiftDeg, 6), r2, when, measure];
    return { no: s.no, x: s.x, y: s.y, z: s.z, efit: cols, si: siCells, aoi };
  });
  return { text: assembleEFit(header, AOI_HEADER, out), written: usable.map(s => s.no), skipped };
}
const q3 = (v: number | null | undefined) => fmtOrBlank(v, 3);

/**
 * Program E-FIT of a film type (Cauchy, peak, Sellmeier, EMA): same three tables and statistics; the parameter columns are this program's
 * own "Ph1 - <type>[1] - <parameter>" names (CUSTOM_COLUMNS_NOTE), there is no Eps_inf column. A site whose fit used another film
 * structure is skipped, never written with blanks.
 */
function buildFilmProgramEFit(shared: SharedStructure, sites: SiteState[], skipped: { no: number; reason: string }[], measureBase: string | null): ProgramExportResult {
  const cols0 = filmEfitColumns(shared.phase.type, sites[0].fit!.fitted);
  const usable = sites.filter(s => {
    const ids = new Set(s.fit!.params.map(p => p.id)), mine = filmEfitColumns(shared.phase.type, s.fit!.fitted);
    if (mine.length === cols0.length && mine.every((c, i) => c.header === cols0[i].header && ids.has(c.id))) return true;
    skipped.push({ no: s.no, reason: '擬合時的膜類型或參數結構與目前不同' });
    return false;
  });
  if (usable.length === 0) throw new Error('沒有任何 site 的擬合結果屬於目前的膜類型，無法匯出。');
  const header = ['Phase No.', 'Phase Desc', 'SubLay No.', 'Site No.', 'X', 'Y', 'Z', 'd(nm)', 'd 2Sigma(nm)', ...cols0.flatMap(c => [c.header, `${c.header}2Sigma`]), 'n@248nm', 'k@248nm', 'n@632.8nm', 'k@632.8nm', 'R2', 'Date&Time', 'Measure'];
  const si = substrateRow(shared);
  const out: EFitSite[] = usable.map(s => {
    const f = s.fit!, p = f.fitted;
    const q = (id: string) => f.params.find(x => x.id === id);
    const when = seaDateTime(new Date(f.at)), measure = `${measureBase ?? 'AutoEllipso'} ${s.no}`;
    const xyz = [s.x, s.y, s.z].map(v => fmtOrBlank(v, 3));
    const r2 = fmtOrBlank(f.metrics.r2, 5);
    const th = q('thickness');
    const cols: string[] = ['1', shared.phase.description, '0', '', ...xyz, fixed(th ? th.value : NaN, 3), q3(th?.fitted ? th.sigma2 : 0)];
    for (const c of cols0) { const r = q(c.id); cols.push(r && Number.isFinite(r.value) ? g15(r.value) : '', r?.fitted ? (r.sigma2 !== null && Number.isFinite(r.sigma2) ? g15(r.sigma2) : '') : '0'); }
    cols.push(fmtOrBlank(f.n248, 4), fmtOrBlank(f.k248, 4), fmtOrBlank(f.n6328, 4), fmtOrBlank(f.k6328, 4), r2, when, measure);
    const siCells = new Array<string>(header.length).fill('');
    siCells.splice(0, 9, '0', 'si', '0', '', ...xyz, '   infinity', '   infinity');
    const nk0 = header.indexOf('n@248nm');
    siCells.splice(nk0, 4, fixed(si.n248, 4), fixed(si.k248, 4), fixed(si.n632, 4), fixed(si.k632, 4));
    siCells.splice(nk0 + 4, 3, r2, when, measure);
    const aoi = ['', 'Model', '', '', ...xyz, fixed(p.thicknessNm, 3), fixed(p.aoiShiftDeg, 6), r2, when, measure];
    return { no: s.no, x: s.x, y: s.y, z: s.z, efit: cols, si: siCells, aoi };
  });
  return { text: assembleEFit(header, AOI_HEADER, out), written: usable.map(s => s.no), skipped };
}

/** "SEA original" source: the verbatim cells of the imported E-FIT.csv, statistics recomputed. */
export function buildSeaEFit(header: string[] | undefined, aoiHeader: string[] | undefined, sites: readonly SiteState[]): ProgramExportResult {
  const skipped: { no: number; reason: string }[] = [];
  const usable = sites.filter(s => {
    if (!s.sea?.raw || s.seaFormat !== 'E-FIT') { skipped.push({ no: s.no, reason: '不是從 E-FIT.csv 匯入，沒有 SEA 原值' }); return false; }
    return true;
  });
  if (!header || usable.length === 0) throw new Error('沒有從 E-FIT.csv 匯入的 SEA 原值（prefit.csv 沒有 2Sigma 等欄位，不能當作 E-FIT 原值匯出）。');
  const out: EFitSite[] = usable.map(s => {
    const raw = s.sea!.raw!;
    return { no: s.no, x: s.x, y: s.y, z: s.z, efit: raw.efit, si: raw.si ?? [], aoi: raw.aoi ?? [] };
  });
  return { text: assembleEFit(header, aoiHeader ?? AOI_HEADER, out), written: usable.map(s => s.no), skipped };
}

export function efitFileName(source: ExportSource, base: string, now = new Date()): string {
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const safe = base.replace(/[\\/:*?"<>|]+/g, '_') || 'AutoEllipso';
  return source === 'program' ? `${safe}-E-FIT_程式擬合結果_${stamp}.csv` : `${safe}-E-FIT_SEA擬合原值_${stamp}.csv`;
}

// ───────────── E-FIT-NK ─────────────
export type NkExportLabel = '擬合' | 'SEA擬合原值' | '未擬合';

/** Same numbers (thickness, Eps_inf, AOI shift, oscillator types and values); oscillator ids and fit flags are ignored. */
function sameValues(a: SiteParams, b: SiteParams): boolean {
  return a.thicknessNm === b.thicknessNm && a.epsInf === b.epsInf && a.aoiShiftDeg === b.aoiShiftDeg && a.oscillators.length === b.oscillators.length
    && a.oscillators.every((o, i) => {
      const q = b.oscillators[i], ka = Object.keys(o.values), kb = Object.keys(q.values);
      return o.type === q.type && ka.length === kb.length && ka.every(k => o.values[k] === q.values[k]);
    });
}

/**
 * What the Ψ/Δ tab's E-FIT-NK file of a site holds (its current parameters):
 *  擬合        the site was fitted to its measured curve and the parameters were not changed afterwards;
 *  SEA擬合原值  the parameters are the ones imported from an E-FIT.csv, unchanged;
 *  未擬合      anything else.
 */
export function nkExportLabel(site: SiteState, phaseType: SharedStructure['phase']['type'] = 'dispersion'): NkExportLabel {
  if (site.fit?.ok && site.curve && fitIsCurrent(site)) return '擬合';
  if (phaseType === 'dispersion' && site.sea && site.seaFormat === 'E-FIT' && sameValues(site.params, paramsFromSea(site.sea, 'E-FIT'))) return 'SEA擬合原值';
  return '未擬合';
}

export function nkFileName(base: string, site: SiteState, phaseType: SharedStructure['phase']['type'] = 'dispersion'): string {
  const safe = base.replace(/[\\/:*?"<>|]+/g, '_') || 'AutoEllipso';
  return `${safe}-site${site.no}-E-FIT-NK_${nkExportLabel(site, phaseType)}.csv`;
}
export const NK_DEFAULT_GRID = { from: 949.452248414477, to: 206.770410361913, points: 947 };

/** SEA's wavelength grid: the loaded SEA n/k table's own grid (large → small), else 947 equally spaced points. */
export function nkGrid(seaNk: NkTable | null): number[] {
  if (seaNk && seaNk.wavelengthNm.length >= 2) return [...seaNk.wavelengthNm].sort((a, b) => b - a);
  const { from, to, points } = NK_DEFAULT_GRID;
  return Array.from({ length: points }, (_, i) => from + (to - from) * i / (points - 1));
}

export function buildNkCsv(law: SiteParams, grid: readonly number[]): string {
  const dispersion = { epsInf: law.epsInf, epsInfFit: false, oscillators: law.oscillators };
  let out = 'NKChart\r\n' + line(['X of n [Wavelength (nm)]', 'n - n', 'X of k [Wavelength (nm)]', 'k - k', 'X of nodes [Wavelength (nm)]', 'nodes - k']);
  for (const w of grid) {
    const v = dispersionNk(dispersion, w);
    out += line([g15(w), g15(v.n), g15(w), g15(v.k), '', '']);
  }
  return out;
}

/**
 * E-FIT-NK of any film type, same format. The dispersion-law list goes through buildNkCsv unchanged; every other type (Cauchy, peak,
 * Sellmeier, EMA, n/k file) is evaluated with the page's phase n/k. Errors (pole, missing EMA material, table out of range) are thrown.
 */
export function buildPhaseNkCsv(shared: SharedStructure, params: SiteParams, grid: readonly number[]): string {
  if (shared.phase.type === 'dispersion') return buildNkCsv(params, grid);
  const model = composeModel(shared, params);
  let out = 'NKChart\r\n' + line(['X of n [Wavelength (nm)]', 'n - n', 'X of k [Wavelength (nm)]', 'k - k', 'X of nodes [Wavelength (nm)]', 'nodes - k']);
  for (const w of grid) {
    const v = phaseNk(model, w);
    out += line([g15(w), g15(v.n), g15(w), g15(v.k), '', '']);
  }
  return out;
}

// ───────────── E-FIT columns of the film types (this program's own names) ─────────────
const FILM_HEADER_TYPE: Record<string, string> = { cauchy: 'Cauchy', peak: 'Cauchy peak', sellmeier: 'Sellmeier', ema: 'EMA' };
/** Note shown with every E-FIT that contains such columns. */
export const CUSTOM_COLUMNS_NOTE = '欄名為本程式自訂，SEA 不一定能讀。';

/** "Ph1 - <type>[1] - <parameter> (<unit>)" for each parameter of the film type, with its ParamRef id. */
export function filmEfitColumns(type: SharedStructure['phase']['type'], params: SiteParams): { id: string; header: string }[] {
  const film = params.film ?? defaultFilm();
  return filmBlocks(type, film).flatMap(b => b.specs.map(s => ({ id: `${b.name}:${s.key}`, header: `Ph1 - ${FILM_HEADER_TYPE[b.name]}[1] - ${s.label}${s.unit ? ` (${s.unit})` : ''}` })));
}

/** true when an E-FIT of this model has columns SEA does not write (film types, Drude). */
export function hasCustomColumns(type: SharedStructure['phase']['type'], params: SiteParams): boolean {
  return isFilmType(type) || (type === 'dispersion' && params.oscillators.some(o => o.type === 'Drude'));
}
