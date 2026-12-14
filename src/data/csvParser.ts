/**
 * Robust CSV/Data Parser for Spectroscopic Ellipsometry
 * Supports multiple delimiters (comma, semicolon, tab, space), automatic column detection,
 * custom column mapping, and fixed angle of incidence fallback.
 */
import { EllipsometryDataPoint } from '../types/ellipsometry';
import { normalizeDeltaDeg } from '../solver/ellipsometricAngles';

export interface CsvColumnMapping {
  wavelengthCol: number;
  psiCol: number;
  deltaCol: number;
  sigmaPsiCol: number; // -1 = absent
  sigmaDeltaCol: number; // -1 = absent
  deltaConvention: 'standard' | 'reversed';
  aoiCol: number; // -1 if using fixed angle
  fixedAoi: number;
  wavelengthUnit: 'nm' | 'um';
  hasHeader: boolean;
  /** Delimiter detected by inspectCsv. With ';' or tab, "12,5" is read as 12.5. Absent/',' = unchanged behaviour. */
  delimiter?: string;
}

export type SkipReason = 'blank_row' | 'non_numeric' | 'wavelength_nonpositive' | 'aoi_invalid' | 'psi_out_of_range';

export interface SkippedRows {
  reason: SkipReason;
  count: number;
  /** 1-based line numbers in the file (header = line 1), at most 5 */
  firstRows: number[];
}

export const SKIP_REASON_LABELS: Record<SkipReason, string> = {
  blank_row: '整列空白',
  non_numeric: 'λ/Ψ/Δ 為空白或非數字',
  wavelength_nonpositive: '波長 ≤ 0',
  aoi_invalid: 'AOI 欄值無效（非數字或不在 0–90°）',
  psi_out_of_range: 'Ψ 超出 [0°, 90°]',
};

/** Wavenumber-style headers (cm-1) are not wavelengths in µm; the user must confirm the unit. */
export function isWavenumberHeader(header: string): boolean {
  return /wave\s*number|cm\s*\^?\s*[-−⁻]\s*[1¹]|1\s*\/\s*cm|波數/i.test(header);
}

export interface ParseCsvResult {
  headers: string[];
  rawRows: string[][];
  suggestedMapping: CsvColumnMapping;
  distinctAngles: number[];
  points: EllipsometryDataPoint[];
  skipped?: SkippedRows[];
  /** Set when the wavelength header looks like a wavenumber; unit is left at nm and must be confirmed. */
  unitWarning?: string;
  error?: string;
}

/**
 * Detect delimiter from text sample
 */
export function detectDelimiter(text: string): string {
  const sample = text.slice(0, 4000);
  const commas = (sample.match(/,/g) || []).length;
  const semicolons = (sample.match(/;/g) || []).length;
  const tabs = (sample.match(/\t/g) || []).length;

  let result = ',';
  if (tabs > commas && tabs > semicolons) result = '\t';
  else if (semicolons > commas && semicolons > tabs) result = ';';
  if (result !== ',') return result;

  // Decimal-comma files (";"-separated) can have more commas than semicolons.
  // Only switch when ';'/tab appears the same number of times on every line and ',' does not.
  const lines = sample.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (text.length > 4000) lines.pop(); // last line may be cut off
  if (lines.length < 2) return ',';
  const consistent = (ch: string) => {
    const n = lines[0].split(ch).length - 1;
    return n > 0 && lines.every((l) => l.split(ch).length - 1 === n);
  };
  if (consistent(',')) return ',';
  if (consistent(';')) return ';';
  if (consistent('\t')) return '\t';
  return ',';
}

/**
 * Split CSV line respecting quoted fields
 */
function splitCsvLine(line: string, delimiter: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      inQuotes = !inQuotes;
    } else if (char === delimiter && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  result.push(current.trim());
  return result;
}

/**
 * Heuristically deduce column mapping from header names
 */
function deduceColumnMapping(headers: string[]): CsvColumnMapping {
  let wavelengthCol = -1;
  let psiCol = -1;
  let deltaCol = -1;
  let aoiCol = -1;
  let sigmaPsiCol = -1;
  let sigmaDeltaCol = -1;
  let wavelengthUnit: 'nm' | 'um' = 'nm';

  headers.forEach((h, idx) => {
    const lower = h.toLowerCase().replace(/\s/g, '');
    if (/sig|σ|err|std|unc/.test(lower)) {
      if (/psi|ψ/.test(lower) && sigmaPsiCol < 0) sigmaPsiCol = idx;
      else if (/del|δ/.test(lower) && sigmaDeltaCol < 0) sigmaDeltaCol = idx;
    } else if (/wave|lambda|λ|wl/.test(lower) || /^(nm|um|µm)$/.test(lower) || /\((nm|um|µm)\)$/.test(lower)) {
      if (wavelengthCol < 0) {
        wavelengthCol = idx;
        if (!isWavenumberHeader(h) && /um|µm|mic/.test(lower)) wavelengthUnit = 'um';
      }
    } else if (/psi|ψ|tanpsi/.test(lower) || lower === 'p') {
      if (psiCol < 0) psiCol = idx;
    } else if (/delta|del|δ/.test(lower) || lower === 'd') {
      if (deltaCol < 0) deltaCol = idx;
    } else if (/aoi|angle|theta|phi/.test(lower) || lower === 'deg') {
      if (aoiCol < 0) aoiCol = idx;
    }
  });

  return {
    wavelengthCol: wavelengthCol < 0 ? 0 : wavelengthCol,
    psiCol: psiCol < 0 ? 1 : psiCol,
    deltaCol: deltaCol < 0 ? 2 : deltaCol,
    sigmaPsiCol,
    sigmaDeltaCol,
    deltaConvention: 'standard',
    aoiCol,
    fixedAoi: 70.0,
    wavelengthUnit,
    hasHeader: true,
  };
}

/**
 * Parse raw CSV text and provide initial preview and mapping
 */
export function inspectCsv(csvContent: string): ParseCsvResult {
  const trimmed = csvContent.trim();
  if (!trimmed) {
    return {
      headers: [],
      rawRows: [],
      suggestedMapping: {
        wavelengthCol: 0,
        psiCol: 1,
        deltaCol: 2,
        sigmaPsiCol: -1,
        sigmaDeltaCol: -1,
        deltaConvention: 'standard',
        aoiCol: -1,
        fixedAoi: 70.0,
        wavelengthUnit: 'nm',
        hasHeader: true,
      },
      distinctAngles: [],
      points: [],
      error: 'CSV content is empty.',
    };
  }

  const delimiter = detectDelimiter(trimmed);
  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);

  if (lines.length === 0) {
    return {
      headers: [],
      rawRows: [],
      suggestedMapping: {
        wavelengthCol: 0,
        psiCol: 1,
        deltaCol: 2,
        sigmaPsiCol: -1,
        sigmaDeltaCol: -1,
        deltaConvention: 'standard',
        aoiCol: -1,
        fixedAoi: 70.0,
        wavelengthUnit: 'nm',
        hasHeader: true,
      },
      distinctAngles: [],
      points: [],
      error: 'No valid data rows found in CSV.',
    };
  }

  const rawRows: string[][] = lines.map((line) => splitCsvLine(line, delimiter));

  // Determine if first row contains non-numeric strings (headers)
  const firstRow = rawRows[0];
  const isHeaderRow = firstRow.some((col) => isNaN(parseFloat(col)) && col.trim() !== '');

  const headers = isHeaderRow
    ? firstRow
    : firstRow.map((_, i) => `Column ${i + 1}`);

  const mapping = deduceColumnMapping(headers);
  mapping.hasHeader = isHeaderRow;
  mapping.delimiter = delimiter;
  const unitWarning = isHeaderRow && isWavenumberHeader(headers[mapping.wavelengthCol] ?? '')
    ? `波長欄標頭「${headers[mapping.wavelengthCol]}」看起來是波數（cm⁻¹）。程式不會自動換算，單位暫設為 nm，請確認單位與欄位。`
    : undefined;

  // Attempt initial conversion
  const parsed = convertRowsToPoints(rawRows, mapping);

  return {
    headers,
    rawRows,
    suggestedMapping: mapping,
    distinctAngles: parsed.distinctAngles,
    points: parsed.points,
    skipped: parsed.skipped,
    ...(unitWarning ? { unitWarning } : {}),
  };
}

/** parseFloat, but with ';'/tab delimiters "-?\d+,\d+" is read with a decimal comma. */
function parseCell(cell: string | undefined, decimalComma: boolean): number {
  if (cell === undefined) return NaN;
  const t = cell.trim();
  return parseFloat(decimalComma && /^-?\d+,\d+$/.test(t) ? t.replace(',', '.') : t);
}

/**
 * Convert parsed rows to typed EllipsometryDataPoint array using specified mapping.
 * Rows that cannot be used are skipped and reported in `skipped`; no value is altered or clamped.
 */
export function convertRowsToPoints(
  rawRows: string[][],
  mapping: CsvColumnMapping
): { points: EllipsometryDataPoint[]; distinctAngles: number[]; skipped: SkippedRows[]; error?: string } {
  const startIndex = mapping.hasHeader ? 1 : 0;
  const points: EllipsometryDataPoint[] = [];
  const anglesSet = new Set<number>();
  const decimalComma = mapping.delimiter === ';' || mapping.delimiter === '\t';
  const skippedMap = new Map<SkipReason, SkippedRows>();
  const skip = (reason: SkipReason, lineNo: number) => {
    let e = skippedMap.get(reason);
    if (!e) skippedMap.set(reason, (e = { reason, count: 0, firstRows: [] }));
    e.count++;
    if (e.firstRows.length < 5) e.firstRows.push(lineNo);
  };
  const skippedList = () => Array.from(skippedMap.values());

  for (let i = startIndex; i < rawRows.length; i++) {
    const row = rawRows[i];
    if (row.length === 0 || row.every((c) => c.trim() === '')) {
      skip('blank_row', i + 1);
      continue;
    }

    const rawWl = parseCell(row[mapping.wavelengthCol], decimalComma);
    const rawPsi = parseCell(row[mapping.psiCol], decimalComma);
    const rawDelta = parseCell(row[mapping.deltaCol], decimalComma);

    if (![rawWl, rawPsi, rawDelta].every(Number.isFinite)) {
      skip('non_numeric', i + 1);
      continue;
    }

    const wavelength = mapping.wavelengthUnit === 'um' ? rawWl * 1000 : rawWl;
    if (wavelength <= 0) {
      skip('wavelength_nonpositive', i + 1);
      continue;
    }

    let aoi = mapping.fixedAoi;
    if (mapping.aoiCol >= 0) {
      const parsedAoi = parseCell(row[mapping.aoiCol], decimalComma);
      if (!(Number.isFinite(parsedAoi) && parsedAoi > 0 && parsedAoi < 90)) {
        skip('aoi_invalid', i + 1);
        continue;
      }
      aoi = parsedAoi;
    }

    if (rawPsi < 0 || rawPsi > 90) {
      skip('psi_out_of_range', i + 1);
      continue;
    }

    // Standardize Delta to [0, 360] range
    let stdDelta = normalizeDeltaDeg(rawDelta);
    if (mapping.deltaConvention === 'reversed') stdDelta = normalizeDeltaDeg(360 - stdDelta);
    const psiSigma = mapping.sigmaPsiCol >= 0 ? parseCell(row[mapping.sigmaPsiCol], decimalComma) : NaN;
    const deltaSigma = mapping.sigmaDeltaCol >= 0 ? parseCell(row[mapping.sigmaDeltaCol], decimalComma) : NaN;

    anglesSet.add(aoi);
    points.push({
      id: `pt_${i}`,
      wavelength,
      aoi,
      psiExp: rawPsi,
      deltaExp: stdDelta,
      ...(Number.isFinite(psiSigma) && psiSigma > 0 ? { psiSigma } : {}),
      ...(Number.isFinite(deltaSigma) && deltaSigma > 0 ? { deltaSigma } : {}),
    });
  }

  if (points.length === 0) {
    return {
      points: [],
      distinctAngles: [],
      skipped: skippedList(),
      error: 'No valid numerical points could be extracted. Please check column mapping.',
    };
  }

  // Sort by AOI then wavelength
  points.sort((a, b) => (a.aoi === b.aoi ? a.wavelength - b.wavelength : a.aoi - b.aoi));

  return {
    points,
    distinctAngles: Array.from(anglesSet).sort((a, b) => a - b),
    skipped: skippedList(),
  };
}
