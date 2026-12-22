/**
 * E-FIT / E-FIT-NK writers for the "before → after" tab (values converted from the material data; no measured curve is fitted).
 * Layout, column order and statistics rows are the existing ones (exportSea.ts). Differences, all on purpose:
 *   estimate:  d 2Sigma = 95 % half-width of the thickness; Lorentz[2] E0, Γ and Eps_inf 2Sigma = 2 × the material's point-to-point sd; fixed
 *              parameters 0; R2 empty (there is no measured curve); Measure ends with " (換算)".
 *   machine:   the instrument's own fit (Goodness Of Fit > 0.9): file values, no 2Sigma (empty), Measure ends with " (機台擬合)".
 * One file holds one source only; points outside the trained range are not written (they are returned in `skipped`).
 * When any row has no thickness, the thickness statistics (d(nm), Total thickness) are written as Average only.
 */
import { assembleEFit, AOI_HEADER, efitHeader, fixed, fmtOrBlank, seaDateTime } from './exportSea';
import { EstimateRow, Material } from './material';
import { OSCILLATOR_PARAMS } from './types';

export type EstimateKind = 'estimate' | 'machine';
export const KIND_LABEL: Record<EstimateKind, string> = { estimate: '換算', machine: '機台擬合' };

export interface EstimateExportResult { text: string; written: number[]; skipped: { no: number; reason: string }[]; thicknessAverageOnly: boolean }

/** Points of the result set without a thickness (out of range / n/k only). */
export function pointsWithoutThickness(rows: readonly EstimateRow[]): number { return rows.filter(r => r.thicknessNm === null).length; }

export function buildEstimateEFit(rows: readonly EstimateRow[], kind: EstimateKind, material: Pick<Material, 'name' | 'measureBase' | 'substrate' | 'phaseDescription'>, now = new Date()): EstimateExportResult {
  const want = kind === 'estimate' ? 'estimated' : 'machine';
  const skipped: EstimateExportResult['skipped'] = [];
  const use: EstimateRow[] = [];
  for (const r of rows) {
    if (r.status === want) use.push(r);
    else if (r.status === 'machine' || r.status === 'estimated') skipped.push({ no: r.no, reason: `來源是${r.status === 'machine' ? '機台擬合' : '換算'}，不同來源不寫在同一個檔案` });
    else skipped.push({ no: r.no, reason: r.status === 'out-of-range' ? '超出範圍，需用 SEA 擬合' : '沒有膜厚（只有 n/k）' });
  }
  if (use.length === 0) throw new Error(`沒有可輸出的「${KIND_LABEL[kind]}」點。`);
  const header = efitHeader(use[0].params);
  const when = seaDateTime(now), tag = kind === 'estimate' ? ' (換算)' : ' (機台擬合)';
  const base = material.measureBase ?? material.name;
  const out = use.map(r => {
    const p = r.params, s2 = r.sigma2;
    const xyz = [r.x, r.y, r.z].map(v => fmtOrBlank(v, 3));
    const measure = `${base} ${r.no}${tag}`;
    const sig = (v: number | null | undefined, fixedZero: boolean) => (kind === 'machine' ? '' : fixedZero ? '0' : fmtOrBlank(v ?? null, 6));
    const cols: string[] = ['1', material.phaseDescription, '0', '', ...xyz, fixed(p.thicknessNm, 3), kind === 'machine' ? '' : fmtOrBlank(s2?.thickness ?? null, 3)];
    p.oscillators.forEach(o => {
      for (const spec of OSCILLATOR_PARAMS[o.type]) {
        cols.push(fixed(o.values[spec.key], 6), '');
      }
    });
    // 2Sigma cells of the variable parameters (Lorentz[2] E0, Γ), written by position
    let col = 9;
    p.oscillators.forEach(o => {
      for (const spec of OSCILLATOR_PARAMS[o.type]) {
        const isL2 = o.type === 'Lorentz' && header[col].startsWith('Ph1 - Lorentz[2] -');
        const v = isL2 && spec.key === 'E0' ? s2?.l2E0 : isL2 && spec.key === 'G' ? s2?.l2G : null;
        cols[col + 1] = sig(v, !(isL2 && (spec.key === 'E0' || spec.key === 'G')));
        col += 2;
      }
    });
    cols.push(fixed(p.epsInf, 6), sig(s2?.epsInf, false), fixed(r.n248, 4), fixed(r.k248, 4), fixed(r.n632, 4), fixed(r.k632, 4), '', when, measure);
    const siCells = new Array<string>(header.length).fill('');
    siCells.splice(0, 9, '0', 'si', '0', '', ...xyz, '   infinity', '   infinity');
    const nk0 = header.indexOf('n@248nm');
    if (material.substrate) siCells.splice(nk0, 4, fixed(material.substrate.n248, 4), fixed(material.substrate.k248, 4), fixed(material.substrate.n632, 4), fixed(material.substrate.k632, 4));
    siCells.splice(nk0 + 4, 3, '', when, measure);
    const aoi = ['', 'Model', '', '', ...xyz, fixed(p.thicknessNm, 3), fixed(p.aoiShiftDeg, 6), '', when, measure];
    return { no: r.no, x: r.x, y: r.y, z: r.z, efit: cols, si: siCells, aoi };
  });
  const thicknessAverageOnly = pointsWithoutThickness(rows) > 0;
  return { text: assembleEFit(header, AOI_HEADER, out, { thicknessAverageOnly }), written: use.map(r => r.no), skipped, thicknessAverageOnly };
}

export function estimateFileName(kind: EstimateKind, materialName: string, now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const safe = materialName.replace(/[\\/:*?"<>|]+/g, '_') || '材料';
  return `${safe}-E-FIT_${KIND_LABEL[kind]}_${stamp}.csv`;
}

export function estimateNkFileName(kind: EstimateKind, materialName: string, no: number): string {
  const safe = materialName.replace(/[\\/:*?"<>|]+/g, '_') || '材料';
  return `${safe}-site${no}-E-FIT-NK_${KIND_LABEL[kind]}.csv`;
}
