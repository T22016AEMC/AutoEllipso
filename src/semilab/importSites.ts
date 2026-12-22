/** Turns a parsed SEA fit file (E-FIT.csv / prefit.csv) into the page's site list. Mutates the draft state it is given. */
import { SeaFitFile } from './seaImport';
import { flagsOf, measureBaseOf, newSite, paramsFromSea, sameStructure, SemilabState, SiteState } from './state';

export interface ImportNote { kind: 'info' | 'warn'; text: string }

export function importSeaFile(draft: SemilabState, name: string, parsed: SeaFitFile): ImportNote[] {
  const notes: ImportNote[] = [];
  const first = paramsFromSea(parsed.sites[0], parsed.format);
  let flags = draft.efitFlags;
  if (parsed.format === 'prefit') {
    const usable = !!flags && flags.length > 0 && sameStructure(first, flags[0]);
    if (usable) notes.push({ kind: 'info', text: 'prefit 檔沒有 2Sigma；已沿用先前載入的 E-FIT 的擬合勾選（結構相同）。' });
    else {
      flags = null;
      notes.push({ kind: 'warn', text: 'prefit 檔沒有 2Sigma，無法判斷哪些參數要擬合，所有參數都未勾選。請在「色散公式」與「結構」表自行勾選要擬合的參數（或先匯入同結構的 E-FIT.csv 再匯入 prefit）。' });
    }
  }
  const old = draft.sites;
  const sites: SiteState[] = parsed.sites.map((s, i) => {
    const f = parsed.format === 'prefit' && flags ? flags[Math.min(i, flags.length - 1)] : null;
    const site = newSite(i + 1, paramsFromSea(s, parsed.format, f));
    site.x = s.x; site.y = s.y; site.z = s.z; site.sea = s; site.seaFormat = parsed.format;
    const prev = old[i];
    if (prev?.curve && (prev.x === null || site.x === null || (prev.x === site.x && prev.y === site.y))) site.curve = prev.curve; // keep curves read earlier
    return site;
  });
  const keptCurves = sites.filter(s => s.curve).length;
  if (keptCurves) notes.push({ kind: 'info', text: `已保留 ${keptCurves} 個 site 先前讀入的量測曲線；它們的擬合結果因參數更新而清除，請重新擬合。` });
  draft.sites = sites;
  draft.active = Math.min(Math.max(0, draft.active), sites.length - 1);
  draft.shared.phase.type = 'dispersion';
  draft.start = 'efit';
  draft.shared.phase.description = parsed.sites[0].phaseDescription;
  const aoi = parsed.sites.find(s => s.aoiDeg !== null)?.aoiDeg;
  if (aoi !== undefined && aoi !== null) draft.shared.aoiDeg = aoi;
  if (parsed.format === 'E-FIT') draft.efitFlags = parsed.sites.map(s => flagsOf(paramsFromSea(s, 'E-FIT')));
  draft.seaFile = { name, format: parsed.format, warnings: parsed.warnings, header: parsed.header, aoiHeader: parsed.aoiHeader, measureBase: measureBaseOf(parsed.sites[0].raw?.efit) };
  return notes;
}
