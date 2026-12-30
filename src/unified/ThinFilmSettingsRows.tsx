/** 「超薄膜模式」 in the 擬合設定 window: the switch and, when it is on, its settings. */
import React from 'react';
import { readNkFile, summarizeNk } from '../autofit/nkFile';
import { readSeFile } from '../autofit/seFile';
import { DropZone } from '../semilab/DropZone';
import type { EllipsometryProject, ThinFilmSettings } from '../types/ellipsometry';
import { thinOf } from './autoBridge';

export const THIN_ASSUMED_N = 1.6;
const button = 'px-2 py-1 rounded border border-slate-700 bg-slate-800 hover:bg-slate-700 disabled:opacity-50';

/** n at `nm` from a table, linear between rows; null outside the table. */
function nAt(t: { wavelengthNm: number[]; n: number[] }, nm: number): number | null {
  const ix = t.wavelengthNm.map((_, i) => i).sort((a, b) => t.wavelengthNm[a] - t.wavelengthNm[b]);
  const x = ix.map(i => t.wavelengthNm[i]), y = ix.map(i => t.n[i]);
  if (nm < x[0] - 1e-9 || nm > x[x.length - 1] + 1e-9) return null;
  let j = 0;
  while (j < x.length - 2 && x[j + 1] < nm) j++;
  return y[j] + Math.min(1, Math.max(0, (nm - x[j]) / (x[j + 1] - x[j]))) * (y[j + 1] - y[j]);
}

interface Props {
  project: EllipsometryProject;
  onChange: (f: (p: EllipsometryProject) => EllipsometryProject) => void;
  Row: (p: { title: string; hint?: React.ReactNode; children: React.ReactNode }) => React.ReactNode;
  Num: (p: { value: number | undefined; onCommit: (v: number | undefined) => void; label: string; w?: string; allowBlank?: boolean; disabled?: boolean }) => React.ReactNode;
}

export function ThinFilmSettingsRows({ project, onChange, Row, Num }: Props) {
  const t = thinOf(project);
  const [fileErr, setFileErr] = React.useState<string | null>(null);
  const [blankErr, setBlankErr] = React.useState<string | null>(null);
  const set = (patch: Partial<ThinFilmSettings>) => onChange(p => ({ ...p, autoFit: { ...p.autoFit, thinFilm: { ...thinOf(p), ...patch } } }));
  const loadNk = async (files: File[]) => {
    setFileErr(null);
    try {
      const f = readNkFile(await files[0].text(), files[0].name), v = nAt(f, t.refNm);
      if (v === null) { const s = summarizeNk(f); throw new Error(`「${f.name}」的波長是 ${s.minNm.toFixed(1)}–${s.maxNm.toFixed(1)} nm，不含參考波長 ${t.refNm} nm。`); }
      set({ n: Number(v.toFixed(5)), nSource: 'file', nSourceName: f.name });
    } catch (e) { setFileErr(e instanceof Error ? e.message : String(e)); }
  };
  const loadBlank = async (files: File[]) => {
    setBlankErr(null);
    try {
      const f = readSeFile(await files[0].arrayBuffer());
      set({ blank: { name: files[0].name, importedAt: new Date().toISOString(), points: f.points } });
    } catch (e) { setBlankErr(e instanceof Error ? e.message : String(e)); }
  };
  const blankRow = (
    <Row title="空白片" hint="請用同一台橢圓儀、同一種設定量的空白片，晶圓與表面處理也要和樣品相同。有空白片時，基材改用它擬合出的 SiO2 與界面層，不使用下面的氧化層設定。">
      {t.blank ? <>
        <span data-testid="thin-blank-name">「{t.blank.name}」（{t.blank.points.length} 筆）</span>
        <button type="button" data-testid="thin-blank-remove" className={button} onClick={() => set({ blank: null, subtractBlank: false })}>移除</button>
      </> : <span data-testid="thin-blank-name">未匯入</span>}
      <span style={{ minWidth: 240 }}><DropZone compact title="匯入空白片 .SE" hint="CompleteEASE .SE" testId="thin-blank" accept=".se" onFiles={f => void loadBlank(f)} /></span>
      {blankErr && <span className="text-rose-300" role="alert">{blankErr}</span>}
    </Row>
  );
  return (
    // the whole auto page takes a dropped file as new sample data: a file dropped here (bare wafer, n/k) must not get that far
    <div className="space-y-3" data-testid="thin-settings" onDrop={e => { e.preventDefault(); e.stopPropagation(); }}>
      <Row title="超薄膜模式（約 10 nm 以下）" hint={t.on ? '指定參考波長的 n，只求膜厚。只用於單層、模型「B-Spline」、起始值自動、沒開粗糙層。這個模式不用下面的透明波段、膜厚初值搜尋、解析度、KK 與入射角偏移設定（膜的入射角偏移固定會擬合，±1°）。矽晶圓建議擬合到 1000 nm 以下，避免背面反射。' : '預設關閉；關閉時不影響任何結果。'}>
        <label className="flex items-center gap-1.5"><input type="checkbox" aria-label="超薄膜模式" checked={t.on} onChange={e => set({ on: e.target.checked })} />開啟超薄膜模式</label>
      </Row>
      {t.on && <div className="space-y-3 pl-3 border-l-2 border-cyan-800">
        <Row title="參考波長 (nm)" hint="n 是在這個波長的值。預設 632.8。">
          {/* a value taken from a file belongs to the wavelength it was read at */}
          <Num value={t.refNm} label="參考波長 (nm)" onCommit={v => v !== undefined && v > 0 && set({ refNm: v, ...(t.nSource === 'file' && v !== t.refNm ? { n: null, nSource: 'user' as const, nSourceName: null } : {}) })} />
        </Row>
        <Row title="該波長的 n" hint="空白時不能擬合。改了參考波長後，從檔案帶入的值會清掉，請再帶入一次。">
          <Num value={t.n ?? undefined} label="該波長的 n" allowBlank onCommit={v => set({ n: v ?? null, nSource: 'user', nSourceName: null })} />
          <button type="button" data-testid="thin-assume" className={button} onClick={() => { setFileErr(null); set({ n: THIN_ASSUMED_N, nSource: 'assumed', nSourceName: null }); }}>沒有 n，用假設值 {THIN_ASSUMED_N.toFixed(2)}</button>
          <span style={{ minWidth: 240 }}><DropZone compact title="從厚膜 n/k 檔帶入" hint="CompleteEASE B-Spline .mat，或 CSV：波長 (nm)、n、k" testId="thin-nk" accept=".mat,.csv,.txt" onFiles={f => void loadNk(f)} /></span>
          {t.n !== null && t.nSource === 'file' && <span data-testid="thin-n-source" className="text-cyan-300">來自「{t.nSourceName}」：{t.refNm} nm 的 n = {t.n}</span>}
          {t.n !== null && t.nSource === 'assumed' && <span data-testid="thin-n-source" className="text-amber-300">n 為假設值</span>}
          {fileErr && <span className="text-rose-300" role="alert">{fileErr}</span>}
        </Row>
        <Row title="此波長以上 k = 0 (nm)" hint="這是設定值，不是量測結果。請填這片膜確定不吸收的起始波長。">
          <label className="flex items-center gap-1.5"><input type="checkbox" aria-label="限制 k = 0" checked={t.kZeroOn} onChange={e => set({ kZeroOn: e.target.checked })} />開啟</label>
          <Num value={t.kZeroNm ?? undefined} label="k = 0 起始波長 (nm)" allowBlank disabled={!t.kZeroOn} onCommit={v => set({ kZeroNm: v ?? null })} />
        </Row>
        {blankRow}
        <Row title="扣除空白片殘差" hint="把空白片的「模型 − 量測」從膜的數據扣掉。沒有空白片時不能開啟。">
          <label className="flex items-center gap-1.5"><input type="checkbox" aria-label="扣除空白片殘差" checked={!!t.blank && t.subtractBlank} disabled={!t.blank} onChange={e => set({ subtractBlank: e.target.checked })} />扣除空白片殘差</label>
        </Row>
      </div>}
      {!t.on && <Row title="空白片校正（一般擬合）" hint={t.forNormalFit ? '先用空白片求出基材、入射角偏移與機台殘差，再擬合膜的 n、k 和膜厚。只用於單層、Si 基板、沒開粗糙層。開啟時不使用下面的氧化層設定，入射角會自動微調。矽晶圓建議擬合到 1000 nm 以下。' : '薄膜要同時擬合 n 和膜厚時建議開啟。預設關閉；關閉時不影響任何結果。'}>
        <label className="flex items-center gap-1.5"><input type="checkbox" aria-label="空白片校正" checked={!!t.forNormalFit} onChange={e => set({ forNormalFit: e.target.checked })} />開啟空白片校正</label>
      </Row>}
      {!t.on && t.forNormalFit && <div className="space-y-3 pl-3 border-l-2 border-cyan-800">{blankRow}</div>}
    </div>
  );
}
