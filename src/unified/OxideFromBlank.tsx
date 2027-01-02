/** 「用空白片求氧化層」 beside the oxide box of the 擬合設定 window. Nothing is filled in until the user gives a bare wafer. */
import React from 'react';
import { blankOxideText, oxideFromBlank } from '../autofit/blankOxide';
import { readSeFile } from '../autofit/seFile';
import type { PsiDeltaPoint } from '../autofit/types';
import { DropZone } from '../semilab/DropZone';
import type { EllipsometryProject } from '../types/ellipsometry';
import { defaultOxide, thinOf } from './autoBridge';

export function OxideFromBlank({ project, oxide, onChange }: { project: EllipsometryProject; oxide: number; onChange: (f: (p: EllipsometryProject) => EllipsometryProject) => void }) {
  const [found, setFound] = React.useState<{ value: number; line: string; note: string | null } | null>(null);
  const [err, setErr] = React.useState<string | null>(null);
  const blank = thinOf(project).blank;
  const fill = (name: string, points: readonly PsiDeltaPoint[]) => {
    const r = oxideFromBlank(points), value = Number(r.oxideNm.toFixed(2));
    onChange(p => ({ ...p, substrate: { ...p.substrate, oxide: defaultOxide(value) } }));
    setFound({ value, ...blankOxideText(name, r) });
  };
  const run = (f: () => void | Promise<void>) => { setErr(null); setFound(null); void (async () => { try { await f(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } })(); };
  if (project.substrate.measured) return <span className="text-slate-400" data-testid="oxide-blank-off">使用實測基板 n/k 時，不能用空白片求氧化層。</span>;
  return <>
    <span style={{ minWidth: 240 }}><DropZone compact title="用空白片求氧化層" hint="匯入沒有塗膜的矽晶圓 .SE" testId="oxide-blank" accept=".se" onFiles={files => run(async () => fill(files[0].name, readSeFile(await files[0].arrayBuffer()).points))} /></span>
    {blank && <button type="button" data-testid="oxide-blank-reuse" className="px-2 py-1 rounded border border-slate-700 bg-slate-800 hover:bg-slate-700" onClick={() => run(() => fill(blank.name, blank.points))}>用已匯入的空白片「{blank.name}」</button>}
    {/* only while the box still holds the value that was found */}
    {found && found.value === oxide && <span className="text-cyan-300" role="status" data-testid="oxide-blank-found">{found.line}</span>}
    {found?.note && found.value === oxide && <span className="text-amber-300" data-testid="oxide-blank-note">{found.note}</span>}
    {err && <span className="text-rose-300" role="alert" data-testid="oxide-blank-error">{err}</span>}
  </>;
}
