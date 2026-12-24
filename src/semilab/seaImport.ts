/**
 * Readers for SEA exports.
 *  - E-FIT.csv:  one row per site with d(nm), the 2Sigma columns and R2; AOI Shift lives in a second
 *    table further down the file ("Site No., X, Y, Z, Total thickness (nm), AOI Shift, R2, …").
 *  - prefit.csv: one row per site, "Incidence Angle [°]", "Ph1 - … - Thickness [nm]", …
 *  - E-FIT-NK.csv: "NKChart" title, then wavelength/n and wavelength/k column pairs.
 */
import { parseCsv, toNumber } from './csv';
import { NkTable, Oscillator, OscillatorType } from './types';
import { HC_EV_NM } from './dispersion';

export interface SeaOscillator { type: OscillatorType; index: number; values: Record<string, number>; sigma2: Record<string, number> }

/** Verbatim cells of an E-FIT.csv site, kept so that "SEA 匯入原值" can be written back unchanged. */
export interface SeaRawRows { efit: string[]; si: string[] | null; aoi: string[] | null }

export interface SeaSite {
  index: number; // 1-based position in the file
  label: string;
  x: number | null; y: number | null; z: number | null;
  /** E-FIT.csv only (prefit.csv has no raw rows in this format). */
  raw?: SeaRawRows;
  phaseDescription: string;
  thicknessNm: number;
  thicknessSigma2: number | null;
  /** E-FIT.csv carries no AOI; prefit.csv carries "Incidence Angle [°]". */
  aoiDeg: number | null;
  aoiShiftDeg: number | null;
  /** prefit.csv only: the "AOI Shift" cell exactly as in the file (full precision), even when aoiShiftDeg was replaced by 0. E-FIT: = aoiShiftDeg. */
  aoiShiftRaw?: number | null;
  /** prefit.csv only: the "Goodness Of Fit" cell (0 = the instrument did not fit). */
  goodnessOfFit?: number | null;
  /** prefit.csv only: the substrate n/k the instrument printed (its own "si" table values). */
  substrateNk?: { n248: number; k248: number; n632: number; k632: number } | null;
  r2: number | null;
  epsInf: number;
  epsInfSigma2: number | null;
  oscillators: SeaOscillator[];
  warnings: string[];
}

export interface SeaFitFile {
  format: 'E-FIT' | 'prefit'; sites: SeaSite[]; warnings: string[];
  /** E-FIT.csv: header cells of the main table and of the "Total thickness / AOI Shift" table, verbatim. */
  header?: string[]; aoiHeader?: string[];
}

/** Dispersion laws this page can evaluate; anything else under Ph1 must stop the import instead of being skipped. */
export const KNOWN_LAWS: readonly string[] = ['Tauc-Lorentz', 'Lorentz'];

const PARAM_KEY: Record<string, string> = { A: 'A', E0: 'E0', C: 'C', Eg: 'Eg', f: 'f', 'Γ': 'G' };
const OSC_RE = /^Ph(\d+)\s*-\s*(Tauc-Lorentz|Lorentz)\[(\d+)\]\s*-\s*(A|E0|C|Eg|f|Γ)(?:\s*\(eV\))?\s*(2Sigma)?\s*$/;

interface ColumnMap {
  osc: Map<string, { phase: number; type: OscillatorType; index: number; key: string; value?: number; sigma?: number }>;
  epsInf?: number; epsInfSigma?: number;
}

function mapColumns(header: string[], warnings: string[]): ColumnMap {
  const map: ColumnMap = { osc: new Map() };
  const otherPhases = new Set<number>();
  header.forEach((raw, col) => {
    const h = raw.trim();
    const m = OSC_RE.exec(h);
    if (m) {
      const phase = Number(m[1]);
      if (phase !== 1) { otherPhases.add(phase); return; }
      const key = `${m[2]}[${m[3]}]/${PARAM_KEY[m[4]]}`;
      const entry = map.osc.get(key) ?? { phase, type: m[2] as OscillatorType, index: Number(m[3]), key: PARAM_KEY[m[4]] };
      if (m[5]) entry.sigma = col; else entry.value = col;
      map.osc.set(key, entry);
      return;
    }
    const e = /^Ph(\d+)\s*-\s*Eps_inf(2Sigma)?$/.exec(h);
    if (e && Number(e[1]) === 1) { if (e[2]) map.epsInfSigma = col; else map.epsInf = col; }
    else if (e) otherPhases.add(Number(e[1]));
  });
  const unknown = new Set<string>();
  header.forEach(raw => {
    const h = raw.trim();
    if (!/^Ph1\s*-\s*/.test(h) || OSC_RE.test(h) || /^Ph1\s*-\s*Eps_inf(2Sigma)?$/.test(h) || /^Ph1\s*-\s*.*-\s*Thickness \[nm\]$/.test(h)) return;
    const law = /^Ph1\s*-\s*([^\[\]]+?)\s*\[\d+\]\s*-/.exec(h)?.[1];
    unknown.add(law ?? h);
  });
  if (unknown.size) throw new Error(`Ph1 含有本頁不認得的色散公式或欄位：${[...unknown].join('、')}。為避免默默略過而得到錯誤的模型，已停止匯入（本頁只支援 ${KNOWN_LAWS.join('、')}）。`);
  if (otherPhases.size) warnings.push(`檔案含 Phase ${[...otherPhases].join('、')}；Semilab 頁目前只讀取單一 Phase（Ph1）。`);
  return map;
}

function oscillatorsFromRow(map: ColumnMap, row: string[], withSigma: boolean): SeaOscillator[] {
  const byId = new Map<string, SeaOscillator>();
  for (const [, e] of map.osc) {
    if (e.value === undefined) continue;
    const id = `${e.type}[${e.index}]`;
    const o = byId.get(id) ?? { type: e.type, index: e.index, values: {}, sigma2: {} };
    o.values[e.key] = toNumber(row[e.value]);
    if (withSigma && e.sigma !== undefined) o.sigma2[e.key] = toNumber(row[e.sigma]);
    byId.set(id, o);
  }
  return [...byId.values()].sort((a, b) => a.index - b.index);
}

function nullable(v: number): number | null { return Number.isFinite(v) ? v : null; }

export function parseSeaFitCsv(text: string): SeaFitFile {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new Error('SEA 檔案沒有資料列。');
  const header = rows[0].map(h => h.trim());
  const warnings: string[] = [];
  const isEFit = header.includes('Phase No.') && header.some(h => h === 'd(nm)');
  const isPrefit = header.includes('SiteNo') || header.some(h => /Thickness \[nm\]$/.test(h));
  if (!isEFit && !isPrefit) throw new Error('無法辨識的 SEA 擬合結果格式：需要 SEA 匯出的 E-FIT.csv（含 d(nm)）或擬合前 CSV（含 Thickness [nm]）。');
  const map = mapColumns(header, warnings);
  if (map.osc.size === 0) throw new Error('找不到 Tauc-Lorentz／Lorentz 參數欄位。');
  const col = (name: string) => header.indexOf(name);
  const sites: SeaSite[] = [];
  let aoiHeader: string[] | undefined;

  if (isEFit) {
    const cd = col('d(nm)'), cs = col('d 2Sigma(nm)'), cr = col('R2'), cx = col('X'), cy = col('Y'), cz = col('Z'), cdesc = col('Phase Desc');
    let firstEnd = rows.length;
    for (let r = 1; r < rows.length; r++) {
      const row = rows[r];
      if (!/^\d+$/.test((row[0] ?? '').trim())) { firstEnd = r; break; } // first table ends at the first row without a phase number
      const oscillators = oscillatorsFromRow(map, row, true);
      sites.push({
        index: sites.length + 1,
        x: nullable(toNumber(row[cx])), y: nullable(toNumber(row[cy])), z: nullable(toNumber(row[cz])),
        raw: { efit: [...row], si: null, aoi: null },
        label: `#${sites.length + 1}  X=${row[cx] ?? ''} Y=${row[cy] ?? ''}  d=${toNumber(row[cd])} nm`,
        phaseDescription: (row[cdesc] ?? 'Phase 1').trim() || 'Phase 1',
        thicknessNm: toNumber(row[cd]), thicknessSigma2: nullable(toNumber(row[cs])),
        aoiDeg: null, aoiShiftDeg: null, aoiShiftRaw: null, r2: nullable(toNumber(row[cr])),
        epsInf: map.epsInf !== undefined ? toNumber(row[map.epsInf]) : NaN,
        epsInfSigma2: map.epsInfSigma !== undefined ? nullable(toNumber(row[map.epsInfSigma])) : null,
        oscillators, warnings: [],
      });
    }
    // Second table: the substrate ("si") rows, one per site in the same order.
    const siRows = rows.slice(firstEnd).filter(r => (r[0] ?? '').trim() === '0' && /^si$/i.test((r[1] ?? '').trim()));
    if (siRows.length === sites.length) siRows.forEach((r, i) => { sites[i].raw!.si = [...r]; });
    else if (siRows.length) warnings.push(`基板（si）表有 ${siRows.length} 列，與 ${sites.length} 個 site 不一致；匯出「SEA 匯入原值」時不寫入 si 表。`);
    // Third table: AOI Shift per site (matched by order).
    const headRow = rows.findIndex(r => r.some(c => c.trim() === 'AOI Shift') && r.some(c => c.trim() === 'Total thickness (nm)'));
    if (headRow >= 0) {
      const h2 = rows[headRow].map(c => c.trim()), ca = h2.indexOf('AOI Shift'), cr2 = h2.indexOf('R2');
      aoiHeader = [...rows[headRow]];
      let k = 0;
      for (let r = headRow + 1; r < rows.length && k < sites.length; r++) {
        if (rows[r].every(c => c.trim() === '')) break;
        const shift = toNumber(rows[r][ca]);
        sites[k].aoiShiftDeg = nullable(shift); sites[k].aoiShiftRaw = nullable(shift);
        sites[k].raw!.aoi = [...rows[r]];
        const r2 = toNumber(rows[r][cr2]);
        if (Number.isFinite(r2)) sites[k].r2 = r2;
        k++;
      }
      if (k !== sites.length) warnings.push(`AOI Shift 表有 ${k} 列，與 ${sites.length} 個 site 不一致；多出的 site 未設定 AOI shift。`);
    } else warnings.push('找不到 AOI Shift 表；AOI shift 設為 0。');
  } else {
    const cthick = header.findIndex(h => /^Ph1\s*-\s*.*-\s*Thickness \[nm\]$/.test(h));
    if (cthick < 0) throw new Error('找不到 Ph1 的 Thickness [nm] 欄位。');
    const desc = /^Ph1\s*-\s*(.*?)\s*-\s*Thickness/.exec(header[cthick])?.[1] ?? 'Phase 1';
    const caoi = col('Incidence Angle [°]'), cshift = col('AOI Shift'), cgof = col('Goodness Of Fit'), csite = col('SiteNo'), cx = col('X [mm]'), cy = col('Y [mm]'), cz = col('Z mm');
    let flagged = false;
    const colRe = (re: RegExp) => header.findIndex(h => re.test(h));
    const cs = [colRe(/^Substrate \[.*\] n @ 248 nm$/), colRe(/^Substrate \[.*\] k @ 248 nm$/), colRe(/^Substrate \[.*\] n @ 632\.8 nm$/), colRe(/^Substrate \[.*\] k @ 632\.8 nm$/)];
    for (let r = 1; r < rows.length; r++) {
      const row = rows[r];
      if (!Number.isFinite(toNumber(row[cthick]))) continue;
      const shift = toNumber(row[cshift]), gof = toNumber(row[cgof]);
      const siteWarnings: string[] = [];
      let aoiShift: number | null = nullable(shift);
      // Seen in a prefit export: the "AOI Shift" column holds values just below 1 and "Goodness Of Fit" is 0 for every site —
      // the values look like R² shifted by one column. Treat that pattern as "no AOI shift stored" (0°) and say so.
      if (Number.isFinite(shift) && Math.abs(shift) > 0.9 && Math.abs(shift) <= 1 && gof === 0) {
        aoiShift = 0;
        flagged = true;
        siteWarnings.push(`機台量測值的入射角偏移（Angle Offset）接近 1°（${shift.toPrecision(6)}），可能卡在上限，不是有效結果；Ψ/Δ 擬合頁仍把 AOI shift 起點設為 0°，原始值另存供「膜厚校正」膜厚校正使用。`);
      }
      sites.push({
        index: sites.length + 1,
        x: nullable(toNumber(row[cx])), y: nullable(toNumber(row[cy])), z: nullable(toNumber(row[cz])),
        label: `#${sites.length + 1}  SiteNo=${(row[csite] ?? '').trim()} X=${row[cx] ?? ''} Y=${row[cy] ?? ''}  d=${toNumber(row[cthick]).toFixed(3)} nm`,
        phaseDescription: desc, thicknessNm: toNumber(row[cthick]), thicknessSigma2: null,
        aoiDeg: caoi >= 0 ? nullable(toNumber(row[caoi])) : null, aoiShiftDeg: aoiShift, aoiShiftRaw: nullable(shift), goodnessOfFit: nullable(gof),
        substrateNk: cs.every(i => i >= 0) && cs.every(i => Number.isFinite(toNumber(rows[r][i]))) ? { n248: toNumber(rows[r][cs[0]]), k248: toNumber(rows[r][cs[1]]), n632: toNumber(rows[r][cs[2]]), k632: toNumber(rows[r][cs[3]]) } : null,
        r2: gof > 0 ? gof : null,
        epsInf: map.epsInf !== undefined ? toNumber(row[map.epsInf]) : NaN, epsInfSigma2: null,
        oscillators: oscillatorsFromRow(map, row, false), warnings: siteWarnings,
      });
    }
    if (flagged) warnings.push('機台量測值的入射角偏移（Angle Offset）接近 1°，可能卡在上限，不是有效結果（Ψ/Δ 擬合頁的 AOI shift 起點仍為 0°；原始值已保留）。');
  }
  if (sites.length === 0) throw new Error('SEA 檔案中沒有可用的 site 資料列。');
  return { format: isEFit ? 'E-FIT' : 'prefit', sites, warnings, ...(isEFit ? { header: rows[0], aoiHeader } : {}) };
}

let oscSeq = 0;
export function newOscillatorId(): string { oscSeq += 1; return `osc${Date.now().toString(36)}${oscSeq}`; }

/** SEA reports a 2Sigma of exactly 0 for parameters that were held fixed; a non-zero 2Sigma marks a fitted parameter (inference). */
export function oscillatorsFromSea(site: SeaSite): Oscillator[] {
  return site.oscillators.map(o => ({
    id: newOscillatorId(), type: o.type, values: { ...o.values },
    fit: Object.fromEntries(Object.keys(o.values).map(k => [k, (o.sigma2[k] ?? 0) > 0])),
  }));
}

/**
 * n/k tables: SEA E-FIT-NK.csv ("NKChart" title, columns X of n, n, X of k, k, …) or a plain file with
 * wavelength(nm) n k per line (comma / semicolon / tab / space separated). A first column headed "eV"/"energy" is converted.
 */
export function parseNkFile(text: string, name: string): NkTable {
  const rows = parseCsv(text.includes(',') || text.includes(';') || text.includes('\t') ? text : text.replace(/[ ]+/g, ','));
  const data: number[][] = [];
  let energyUnits = false;
  for (const row of rows) {
    const nums = row.map(toNumber);
    if (nums.length >= 3 && nums[0] !== undefined && Number.isFinite(nums[0]) && Number.isFinite(nums[1])) data.push(nums);
    else if (data.length === 0 && /\bev\b|energy/i.test(row[0] ?? '') && !/wavelength|nm/i.test(row[0] ?? '')) energyUnits = true;
  }
  if (data.length < 2) throw new Error('nk 檔至少需要 2 列數值（波長 n k）。');
  const seaLayout = data[0].length >= 4 && Number.isFinite(data[0][2]) && Math.abs(data[0][0] - data[0][2]) < 1e-9 && Number.isFinite(data[0][3]);
  const out = data.map(r => ({ x: r[0], n: r[1], k: seaLayout ? r[3] : Number.isFinite(r[2]) ? r[2] : 0 }))
    .map(r => ({ ...r, wl: energyUnits ? HC_EV_NM / r.x : r.x }))
    .filter(r => Number.isFinite(r.wl) && r.wl > 0 && Number.isFinite(r.n) && Number.isFinite(r.k))
    .sort((a, b) => a.wl - b.wl);
  if (out.length < 2) throw new Error('nk 檔沒有足夠的有效資料列。');
  for (let i = 1; i < out.length; i++) if (out[i].wl === out[i - 1].wl) throw new Error(`nk 檔有重複的波長 ${out[i].wl}。`);
  return { name, wavelengthNm: out.map(r => r.wl), n: out.map(r => r.n), k: out.map(r => r.k) };
}
