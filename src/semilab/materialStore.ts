/** Materials live in this browser's localStorage (own key, separate from the Ψ/Δ page state) and can be exported/imported as JSON. */
import { Material, MaterialPoint, MaterialSet, newId } from './material';

export const MATERIALS_KEY = 'autoellipso.semilab.materials.v1';
export const MATERIAL_FILE_FORMAT = 'autoellipso-semilab-material';

export function loadMaterials(): Material[] {
  try {
    const raw = window.localStorage.getItem(MATERIALS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.materials) ? (parsed.materials as unknown[]).filter(isMaterial) : [];
  } catch { return []; }
}

/** false = the browser refused (quota / private mode): the caller must tell the user nothing was saved. */
export function saveMaterials(list: readonly Material[]): boolean {
  try { window.localStorage.setItem(MATERIALS_KEY, JSON.stringify({ version: 1, materials: list })); return true; }
  catch { return false; }
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function isPoint(p: unknown): p is MaterialPoint {
  const q = p as MaterialPoint;
  return !!q && finite(q.no) && finite(q.x) && finite(q.y) && finite(q.pre?.thicknessNm) && finite(q.pre?.epsInf) && finite(q.pre?.aoiShiftRaw) && finite(q.pre?.gof)
    && finite(q.post?.thicknessNm) && finite(q.post?.epsInf) && finite(q.post?.l2E0) && finite(q.post?.l2G);
}
function isSet(s: unknown): s is MaterialSet {
  const q = s as MaterialSet;
  return !!q && typeof q.id === 'string' && typeof q.label === 'string' && (q.source === 'sea' || q.source === 'program') && Array.isArray(q.points) && q.points.every(isPoint);
}
export function isMaterial(m: unknown): m is Material {
  const q = m as Material;
  return !!q && typeof q.id === 'string' && typeof q.name === 'string' && finite(q.aoiDeg) && Array.isArray(q.oscillators) && q.oscillators.length > 0
    && q.oscillators.every(o => (o.type === 'Tauc-Lorentz' || o.type === 'Lorentz') && finite(o.index) && !!o.values)
    && Array.isArray(q.sets) && q.sets.every(isSet);
}

export function materialToJson(m: Material): string {
  return JSON.stringify({ format: MATERIAL_FILE_FORMAT, version: 1, exportedAt: new Date().toISOString(), material: m }, null, 1);
}

/** Reads a material file; always gives it a fresh id so it never overwrites a material with the same id. */
export function materialFromJson(text: string): Material {
  let j: unknown;
  try { j = JSON.parse(text); } catch { throw new Error('不是有效的 JSON 檔。'); }
  const o = j as { format?: string; version?: number; material?: unknown };
  if (o?.format !== MATERIAL_FILE_FORMAT) throw new Error('這不是本頁匯出的材料檔（format 不符）。');
  if (o.version !== 1) throw new Error(`不支援的材料檔版本 ${String(o.version)}。`);
  if (!isMaterial(o.material)) throw new Error('材料檔內容不完整或數值無效。');
  return { ...o.material, id: newId() };
}
