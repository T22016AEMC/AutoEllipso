/**
 * Semilab page state (multi-site) and its own localStorage keys. CompleteEASE keeps no browser storage and shares nothing with this.
 *
 * State version 2 keeps one list of sites. Every site has its number, X/Y/Z, its own model parameters, an optional measured curve
 * and an optional fit result. What the sites have in common (ambient, substrate, nk files, nominal AOI, phase description/type)
 * lives once in `shared`, so imported nk tables are not copied 25 times into localStorage.
 *
 * Version 1 (single model + single data set) is read from its old key, converted, and never deleted or overwritten: the first
 * save of the new state goes to the new key.
 */
import { newOscillatorId, SeaSite } from './seaImport';
import { FitMetrics, ParamResult } from './fit';
import { DEFAULT_SCAN, ScanReport, ScanSettings } from './scan';
import { ExtractionStats } from './screenshot';
import { MeasuredData, NkTable, Oscillator, PhaseType, SemilabModel } from './types';

export const STORAGE_KEY_V1 = 'autoellipso.semilab.v1';
export const STORAGE_KEY = 'autoellipso.semilab.v2';

export interface SiteParams {
  thicknessNm: number; fitThickness: boolean;
  epsInf: number; epsInfFit: boolean; oscillators: Oscillator[];
  aoiShiftDeg: number; fitAoiShift: boolean;
}

export interface SharedStructure {
  ambient: SemilabModel['ambient'];
  phase: { description: string; type: PhaseType; nk: NkTable | null };
  substrate: SemilabModel['substrate'];
  aoiDeg: number;
}

export function composeModel(sh: SharedStructure, p: SiteParams): SemilabModel {
  return {
    ambient: sh.ambient,
    phase: {
      description: sh.phase.description, type: sh.phase.type, nk: sh.phase.nk,
      thicknessNm: p.thicknessNm, fitThickness: p.fitThickness,
      dispersion: { epsInf: p.epsInf, epsInfFit: p.epsInfFit, oscillators: p.oscillators },
    },
    substrate: sh.substrate, aoiDeg: sh.aoiDeg, aoiShiftDeg: p.aoiShiftDeg, fitAoiShift: p.fitAoiShift,
  };
}

export function splitModel(m: SemilabModel): { shared: SharedStructure; params: SiteParams } {
  return {
    shared: { ambient: m.ambient, phase: { description: m.phase.description, type: m.phase.type, nk: m.phase.nk }, substrate: m.substrate, aoiDeg: m.aoiDeg },
    params: {
      thicknessNm: m.phase.thicknessNm, fitThickness: m.phase.fitThickness,
      epsInf: m.phase.dispersion.epsInf, epsInfFit: m.phase.dispersion.epsInfFit, oscillators: m.phase.dispersion.oscillators,
      aoiShiftDeg: m.aoiShiftDeg, fitAoiShift: m.fitAoiShift,
    },
  };
}

export type CurveSource = 'csv' | 'screenshot' | 'synthetic';

export interface SiteCurve extends MeasuredData {
  source: CurveSource;
  /** Screenshot only: name of the image the points were read from (the image itself is never stored). */
  imageName?: string;
  stats?: ExtractionStats;
}

export interface SiteFitRecord {
  at: string; // ISO time of the fit
  source: CurveSource;
  ok: boolean; status: string; message: string; iterations: number; weighted: boolean;
  params: ParamResult[]; metrics: FitMetrics; warnings: string[]; scan: ScanReport | null;
  /** The parameters as fitted, frozen (editing the working parameters afterwards does not change an exported result). */
  fitted: SiteParams;
  n248: number | null; k248: number | null; n6328: number | null; k6328: number | null;
  seconds: number;
}

export interface SiteState {
  no: number;
  x: number | null; y: number | null; z: number | null;
  params: SiteParams;
  /** null = no measured curve for this site. */
  curve: SiteCurve | null;
  fit: SiteFitRecord | null;
  /** The values exactly as imported from an SEA file (kept for "SEA 匯入原值" export and for comparison). */
  sea: SeaSite | null;
  seaFormat: 'E-FIT' | 'prefit' | null;
}

export interface FitFlags {
  thickness: boolean; epsInf: boolean; aoiShift: boolean;
  osc: { type: string; flags: Record<string, boolean> }[];
}

export function flagsOf(p: SiteParams): FitFlags {
  return { thickness: p.fitThickness, epsInf: p.epsInfFit, aoiShift: p.fitAoiShift, osc: p.oscillators.map(o => ({ type: o.type, flags: { ...o.fit } })) };
}

export function sameStructure(p: SiteParams, f: FitFlags): boolean {
  return p.oscillators.length === f.osc.length && p.oscillators.every((o, i) => o.type === f.osc[i].type && Object.keys(o.values).every(k => k in f.osc[i].flags));
}

export function applyFlags(p: SiteParams, f: FitFlags): void {
  p.fitThickness = f.thickness; p.epsInfFit = f.epsInf; p.fitAoiShift = f.aoiShift;
  p.oscillators.forEach((o, i) => { o.fit = { ...f.osc[i].flags }; });
}

export interface SeaFileState {
  name: string; format: 'E-FIT' | 'prefit'; warnings: string[];
  header?: string[]; aoiHeader?: string[];
  /** "Measure" label without the trailing site number, e.g. "LOT-WAFER_A". */
  measureBase: string | null;
}

export interface SemilabState {
  shared: SharedStructure;
  sites: SiteState[];
  active: number;
  fitRange: { minNm: number; maxNm: number };
  sim: { minNm: number; maxNm: number; stepNm: number };
  seaNk: NkTable | null;
  seaFile: SeaFileState | null;
  /** Fit flags of the E-FIT file that was loaded last (per site); prefit files of the same structure reuse them. */
  efitFlags: FitFlags[] | null;
  scan: ScanSettings;
  notes: string[];
}

export function defaultParams(): SiteParams {
  return {
    thicknessNm: 500, fitThickness: true, epsInf: 1, epsInfFit: false,
    oscillators: [{ id: newOscillatorId(), type: 'Tauc-Lorentz', values: { A: 40, E0: 6, C: 2, Eg: 3 }, fit: { A: false, E0: false, C: false, Eg: false } }],
    aoiShiftDeg: 0, fitAoiShift: false,
  };
}

export function defaultShared(): SharedStructure {
  return { ambient: { description: 'void', nk: null }, phase: { description: 'Phase 1', type: 'dispersion', nk: null }, substrate: { description: 'Si-final', nk: null }, aoiDeg: 75 };
}

export function newSite(no: number, params: SiteParams = defaultParams()): SiteState {
  return { no, x: null, y: null, z: null, params, curve: null, fit: null, sea: null, seaFormat: null };
}

export function defaultState(): SemilabState {
  return {
    shared: defaultShared(), sites: [newSite(1)], active: 0,
    fitRange: { minNm: 206.64, maxNm: 950 }, sim: { minNm: 206.64, maxNm: 950, stepNm: 0.5 },
    seaNk: null, seaFile: null, efitFlags: null, scan: { ...DEFAULT_SCAN }, notes: [],
  };
}

export function activeSite(s: SemilabState): SiteState { return s.sites[Math.min(Math.max(0, s.active), s.sites.length - 1)]; }
export function siteModel(s: SemilabState, site: SiteState = activeSite(s)): SemilabModel { return composeModel(s.shared, site.params); }

/** A site's fit result is current only while its working parameters still equal the fitted ones. */
export function fitIsCurrent(site: SiteState): boolean {
  return !!site.fit && JSON.stringify(site.fit.fitted) === JSON.stringify(site.params);
}

export function measureBaseOf(rawEfit: string[] | undefined): string | null {
  const v = rawEfit?.[rawEfit.length - 1]?.trim();
  return v ? v.replace(/\s+\d+$/, '') : null;
}

/** Parameters of an SEA site. E-FIT: 2Sigma > 0 marks a fitted parameter. prefit: flags come from `flags` (or none). */
export function paramsFromSea(site: SeaSite, format: 'E-FIT' | 'prefit', flags?: FitFlags | null): SiteParams {
  const oscillators: Oscillator[] = site.oscillators.map(o => ({
    id: newOscillatorId(), type: o.type, values: { ...o.values },
    fit: Object.fromEntries(Object.keys(o.values).map(k => [k, format === 'E-FIT' && (o.sigma2[k] ?? 0) > 0])),
  }));
  const p: SiteParams = {
    thicknessNm: site.thicknessNm, fitThickness: format === 'E-FIT' && (site.thicknessSigma2 ?? 0) > 0,
    epsInf: site.epsInf, epsInfFit: format === 'E-FIT' && (site.epsInfSigma2 ?? 0) > 0, oscillators,
    aoiShiftDeg: site.aoiShiftDeg ?? 0, fitAoiShift: format === 'E-FIT' && site.aoiShiftDeg !== null,
  };
  if (format === 'prefit' && flags && sameStructure(p, flags)) applyFlags(p, flags);
  return p;
}

// ───────────── persistence ─────────────
interface V1State {
  model: SemilabModel; data: MeasuredData | null;
  fitRange?: SemilabState['fitRange']; sim?: SemilabState['sim']; seaNk?: NkTable | null;
  seaFile?: { name: string; format: 'E-FIT' | 'prefit'; sites: SeaSite[]; siteIndex: number; warnings: string[] } | null;
}

/** Converts a version-1 save. The user's edited model and data stay on the site that was active; nothing is dropped. */
export function migrateV1(old: V1State): SemilabState {
  const base = defaultState();
  const { shared, params } = splitModel(old.model);
  const state: SemilabState = { ...base, shared, fitRange: old.fitRange ?? base.fitRange, sim: old.sim ?? base.sim, seaNk: old.seaNk ?? null };
  const curve: SiteCurve | null = old.data && old.data.points?.length ? { ...old.data, source: 'csv' } : null;
  const file = old.seaFile;
  if (file && Array.isArray(file.sites) && file.sites.length) {
    const idx = Math.min(Math.max(0, file.siteIndex ?? 0), file.sites.length - 1);
    state.sites = file.sites.map((s, i) => {
      const site = newSite(i + 1, i === idx ? params : paramsFromSea(s, file.format));
      site.x = s.x ?? null; site.y = s.y ?? null; site.z = s.z ?? null;
      site.sea = s; site.seaFormat = file.format;
      if (i === idx) site.curve = curve;
      return site;
    });
    state.active = idx;
    state.seaFile = { name: file.name, format: file.format, warnings: file.warnings ?? [], measureBase: measureBaseOf(file.sites[0]?.raw?.efit) };
    if (file.format === 'E-FIT') state.efitFlags = file.sites.map(s => flagsOf(paramsFromSea(s, 'E-FIT')));
  } else {
    const site = newSite(1, params);
    site.curve = curve;
    state.sites = [site];
  }
  return state;
}

function validState(x: unknown): x is SemilabState {
  const s = x as SemilabState | null;
  return !!s && Array.isArray(s.sites) && s.sites.length > 0 && !!s.shared?.phase && s.sites.every(t => !!t?.params?.oscillators);
}

export function loadState(): SemilabState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.version === 2 && validState(parsed.state)) {
        const st = parsed.state as SemilabState;
        return { ...defaultState(), ...st, active: Math.min(Math.max(0, st.active ?? 0), st.sites.length - 1), scan: { ...DEFAULT_SCAN, ...st.scan } };
      }
    }
    const old = window.localStorage.getItem(STORAGE_KEY_V1);
    if (old) {
      const parsed = JSON.parse(old);
      if (parsed?.version === 1 && parsed.state?.model?.phase?.dispersion) return migrateV1(parsed.state);
    }
  } catch { /* fall through to the default */ }
  return defaultState();
}

/** Returns false when the browser refused to store it (quota, private mode). */
export function saveState(state: SemilabState): boolean {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 2, state: { ...state, notes: [] } }));
    return true;
  } catch { return false; }
}

export function clearSavedState(): void {
  try { window.localStorage.removeItem(STORAGE_KEY); window.localStorage.removeItem(STORAGE_KEY_V1); } catch { /* ignore */ }
}
