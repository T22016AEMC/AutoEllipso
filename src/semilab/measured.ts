/** Generic measured Ψ/Δ CSV reader: wavelength (nm) or energy (eV), Ψ, Δ, optional AOI column. */
import { parseCsv, toNumber } from './csv';
import { HC_EV_NM } from './dispersion';
import { MeasuredData, MeasuredPoint } from './types';

export function parseMeasuredCsv(text: string, name: string): { data: MeasuredData; warnings: string[] } {
  const rows = parseCsv(text).filter(r => r.some(c => c.trim() !== ''));
  const warnings: string[] = [];
  // An n/k table is not a Ψ/Δ measurement, even though its first three columns are numbers: refuse it instead of loading n as Ψ.
  const NK_HINT = '這看起來是 n/k 檔（折射率表），不是量測 Ψ/Δ。請改用「匯入 SEA n/k」。';
  const firstCell = (rows[0]?.[0] ?? '').trim();
  if (/^nkchart$/i.test(firstCell) || rows.slice(0, 3).some(r => r.some(c => /^X of [nk]\b|^nodes - k$|^[nk] - [nk]$/i.test(c.trim())))) throw new Error(NK_HINT);
  const firstData = rows.findIndex(r => r.length >= 3 && r.slice(0, 3).every(c => Number.isFinite(toNumber(c))));
  if (firstData < 0) throw new Error('找不到數值資料列：需要至少三欄（波長或能量、Ψ、Δ）。');
  const header = firstData > 0 ? rows[firstData - 1].map(h => h.trim().toLowerCase()) : [];
  const find = (re: RegExp) => header.findIndex(h => re.test(h));
  let cWl = find(/wavelength|lambda|λ|\bnm\b|波長/), cE = find(/energy|\bev\b|能量/);
  let cPsi = find(/psi|ψ|Ψ/i), cDelta = find(/delta|δ|Δ/i);
  const cAoi = find(/aoi|angle|incidence|θ|入射/);
  if (cPsi < 0 && cDelta < 0 && header.some(h => /^n(\s*\(.*\))?$/.test(h)) && header.some(h => /^k(\s*\(.*\))?$/.test(h))) throw new Error(NK_HINT);
  if (cPsi < 0 || cDelta < 0) { cPsi = 1; cDelta = 2; if (header.length) warnings.push('標題列未辨識出 Ψ／Δ 欄，採用第 2、3 欄。'); }
  if (cWl < 0 && cE < 0) { cWl = 0; }
  const useEnergy = cWl < 0 && cE >= 0;
  const cX = useEnergy ? cE : cWl;
  const points: MeasuredPoint[] = [];
  let looksLikeEnergy = 0;
  for (let r = firstData; r < rows.length; r++) {
    const row = rows[r];
    const x = toNumber(row[cX]), psi = toNumber(row[cPsi]), delta = toNumber(row[cDelta]);
    if (![x, psi, delta].every(Number.isFinite) || x <= 0) continue;
    const aoi = cAoi >= 0 ? toNumber(row[cAoi]) : NaN;
    if (!useEnergy && x < 20) looksLikeEnergy++;
    points.push({ wavelengthNm: useEnergy ? HC_EV_NM / x : x, psi, delta, ...(Number.isFinite(aoi) ? { aoi } : {}) });
  }
  if (points.length < 3) throw new Error('有效資料點少於 3 個。');
  if (looksLikeEnergy > points.length / 2) warnings.push('第一欄數值多半小於 20，但被當成波長（nm）。若為能量請在標題寫 eV。');
  points.sort((a, b) => a.wavelengthNm - b.wavelengthNm);
  const aoiOptions = [...new Set(points.filter(p => p.aoi !== undefined).map(p => Math.round(p.aoi! * 1000) / 1000))].sort((a, b) => a - b);
  return { data: { name, points, aoiOptions }, warnings };
}

/** Points to use for the chosen nominal AOI: when the file has an AOI column only matching rows are kept. */
export function pointsForAoi(data: MeasuredData, aoiDeg: number): MeasuredPoint[] {
  if (data.aoiOptions.length === 0) return data.points;
  return data.points.filter(p => p.aoi === undefined || Math.abs(p.aoi - aoiDeg) < 0.01);
}
