import { useEffect, useMemo, useRef, useState } from 'react';
import { NumInput } from './NumInput';
import {
  AxisCalibration, Calibration, calibrationFromDetection, detectGrid, extractCurve, Extraction, GridDetection, RasterImage, Rect, toMeasuredPoints, validateCalibration,
} from './screenshot';
import { SiteCurve, SiteState } from './state';

export interface LoadedImage { name: string; bitmap: ImageBitmap; raster: RasterImage }

/** Decodes an image file into RGBA pixels (browser only). The image itself is never stored. */
export async function loadImageFile(file: File): Promise<LoadedImage> {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width; canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0);
  const data = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
  return { name: file.name, bitmap, raster: { width: data.width, height: data.height, data: data.data } };
}

type View = 'all' | 'psi' | 'delta';

interface Props {
  image: LoadedImage;
  sites: SiteState[];
  activeIndex: number;
  onApply: (siteIndex: number, curve: SiteCurve) => void;
  onClose: () => void;
}

function AxisEditor({ title, axis, onChange, testId }: { title: string; axis: AxisCalibration; onChange: (a: AxisCalibration) => void; testId: string }) {
  const setRow = (i: number, patch: Partial<{ px: number; value: number }>) => onChange({
    px: axis.px.map((p, j) => (j === i && patch.px !== undefined ? patch.px : p)),
    values: axis.values.map((v, j) => (j === i && patch.value !== undefined ? patch.value : v)),
    source: 'manual',
  });
  return (
    <div className="sl-axis" data-testid={testId}>
      <div className="sl-axis-title">{title} <span className="sl-muted">{axis.source === 'default' ? '（SEA 預設刻度，非 OCR，請對照圖上數字）' : axis.source === 'manual' ? '（手動）' : '（請輸入）'}</span></div>
      <table className="sl-table"><thead><tr><th>#</th><th>格線像素</th><th>數值</th></tr></thead>
        <tbody>
          {axis.px.map((p, i) => (
            <tr key={i}>
              <td>{i + 1}</td>
              <td><NumInput label={`${title} 格線 ${i + 1} 像素`} value={p} onCommit={v => setRow(i, { px: v })} width={64} /></td>
              <td><NumInput label={`${title} 格線 ${i + 1} 數值`} value={axis.values[i]} onCommit={v => setRow(i, { value: v })} width={72} /></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="sl-buttons" style={{ marginTop: 4 }}>
        <button onClick={() => onChange({ px: [...axis.px, (axis.px.at(-1) ?? 0) + 50], values: [...axis.values, NaN], source: 'manual' })}>＋ 加一條格線</button>
        {axis.px.length > 2 && <button onClick={() => onChange({ px: axis.px.slice(0, -1), values: axis.values.slice(0, -1), source: 'manual' })}>－ 刪最後一條</button>}
      </div>
    </div>
  );
}

function RectEditor({ title, rect, onChange, optional }: { title: string; rect: Rect | null; onChange: (r: Rect | null) => void; optional?: boolean }) {
  const r = rect ?? { x0: 0, x1: 0, y0: 0, y1: 0 };
  const set = (k: keyof Rect, v: number) => onChange({ ...r, [k]: v });
  return (
    <div className="sl-fields" style={{ marginTop: 4 }}>
      <span style={{ minWidth: 150 }}>{title}</span>
      {rect ? <>
        {(['x0', 'x1', 'y0', 'y1'] as const).map(k => <label key={k}>{k}<NumInput label={`${title} ${k}`} value={r[k]} onCommit={v => set(k, v)} width={60} /></label>)}
        {optional && <button onClick={() => onChange(null)}>移除</button>}
      </> : <button onClick={() => onChange({ x0: 0, x1: 0, y0: 0, y1: 0 })}>＋ 指定</button>}
    </div>
  );
}

export function ScreenshotPanel({ image, sites, activeIndex, onApply, onClose }: Props) {
  const [det, setDet] = useState<GridDetection | null>(null);
  const [cal, setCal] = useState<Calibration | null>(null);
  const [needsManual, setNeedsManual] = useState(true);
  const [problems, setProblems] = useState<string[]>([]);
  const [extraction, setExtraction] = useState<Extraction | null>(null);
  const [error, setError] = useState('');
  const [view, setView] = useState<View>('all');
  const [confirmed, setConfirmed] = useState(false);
  const [target, setTarget] = useState(activeIndex);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => { setTarget(activeIndex); }, [activeIndex]);
  useEffect(() => {
    const d = detectGrid(image.raster);
    const c = calibrationFromDetection(d);
    setDet(d); setCal(c.calibration); setNeedsManual(c.needsManual); setProblems(c.problems);
    setExtraction(null); setConfirmed(false); setError('');
  }, [image]);

  const calProblems = useMemo(() => (cal ? validateCalibration(cal) : ['尚未取得校正。']), [cal]);

  const viewRect = useMemo((): Rect => {
    const full = { x0: 0, x1: image.raster.width - 1, y0: 0, y1: image.raster.height - 1 };
    if (!cal || view === 'all') return full;
    const p = view === 'psi' ? cal.psi.rect : cal.delta.rect;
    return { x0: Math.max(0, p.x0 - 40), x1: Math.min(full.x1, p.x1 + 10), y0: Math.max(0, p.y0 - 10), y1: Math.min(full.y1, p.y1 + 30) };
  }, [cal, view, image]);

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const sw = viewRect.x1 - viewRect.x0 + 1, sh = viewRect.y1 - viewRect.y0 + 1;
    const W = 1100, scale = W / sw;
    cv.width = W; cv.height = Math.round(sh * scale);
    const ctx = cv.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(image.bitmap, viewRect.x0, viewRect.y0, sw, sh, 0, 0, cv.width, cv.height);
    const X = (x: number) => (x - viewRect.x0 + 0.5) * scale, Y = (y: number) => (y - viewRect.y0 + 0.5) * scale;
    if (cal) {
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(11,111,191,0.9)';
      for (const [panel, axis] of [[cal.psi, cal.psi.axis], [cal.delta, cal.delta.axis]] as const) {
        ctx.setLineDash([6, 4]); ctx.strokeRect(X(panel.rect.x0), Y(panel.rect.y0), (panel.rect.x1 - panel.rect.x0) * scale, (panel.rect.y1 - panel.rect.y0) * scale);
        ctx.setLineDash([]);
        for (const y of axis.px) { ctx.beginPath(); ctx.moveTo(X(panel.rect.x0), Y(y)); ctx.lineTo(X(panel.rect.x0) + 14, Y(y)); ctx.stroke(); }
        if (panel.legend) { ctx.strokeStyle = 'rgba(234,88,12,0.95)'; ctx.setLineDash([3, 3]); ctx.strokeRect(X(panel.legend.x0), Y(panel.legend.y0), (panel.legend.x1 - panel.legend.x0) * scale, (panel.legend.y1 - panel.legend.y0) * scale); ctx.setLineDash([]); ctx.strokeStyle = 'rgba(11,111,191,0.9)'; }
      }
      for (const x of cal.x.px) for (const panel of [cal.psi, cal.delta]) { ctx.beginPath(); ctx.moveTo(X(x), Y(panel.rect.y1)); ctx.lineTo(X(x), Y(panel.rect.y1) - 14); ctx.stroke(); }
    }
    if (extraction) {
      for (const p of extraction.points) {
        for (const [pxs, overlap] of [[p.psiPx, p.psiOverlap], [p.deltaPx, p.deltaOverlap]] as const) {
          const mid = (pxs[0] + pxs[1]) / 2;
          if (X(p.x) < 0 || X(p.x) > cv.width || Y(mid) < 0 || Y(mid) > cv.height) continue;
          ctx.fillStyle = overlap ? 'rgba(0,120,255,0.95)' : 'rgba(0,200,83,0.95)';
          ctx.beginPath(); ctx.arc(X(p.x), Y(mid), Math.max(1.6, scale * 0.9), 0, Math.PI * 2); ctx.fill();
        }
      }
    }
  }, [image, viewRect, cal, extraction]);

  const updateCal = (fn: (c: Calibration) => void) => { setCal(prev => { if (!prev) return prev; const next = structuredClone(prev); fn(next); return next; }); setExtraction(null); setConfirmed(false); };

  const read = () => {
    if (!cal) return;
    try { setExtraction(extractCurve(image.raster, cal)); setError(''); setConfirmed(false); }
    catch (e) { setExtraction(null); setError(e instanceof Error ? e.message : String(e)); }
  };

  const apply = () => {
    if (!extraction) return;
    const points = toMeasuredPoints(extraction.points);
    const curve: SiteCurve = { name: `截圖 ${image.name}`, points, aoiOptions: [], source: 'screenshot', imageName: image.name, stats: extraction.stats };
    onApply(target, curve);
  };

  const s = extraction?.stats;
  return (
    <section className="sl-card" style={{ marginTop: 16 }} aria-label="SEA 截圖" data-testid="sl-screenshot">
      <h2>匯入 SEA 截圖：讀出量測曲線 <button style={{ float: 'right' }} onClick={onClose}>關閉</button></h2>
      <div className="sl-fields">
        <span>圖檔：{image.name}（{image.raster.width}×{image.raster.height}）</span>
        <label>這張圖屬於 <select aria-label="截圖屬於哪個 site" value={target} onChange={e => { setTarget(Number(e.target.value)); setConfirmed(false); }}>
          {sites.map((st, i) => <option key={i} value={i}>site {st.no}{st.x !== null ? `（X=${st.x}, Y=${st.y}）` : ''}{st.curve ? ' — 已有曲線，將被取代' : ''}</option>)}
        </select></label>
        <span>檢視 {(['all', 'psi', 'delta'] as View[]).map(v => <button key={v} className={view === v ? 'primary' : ''} onClick={() => setView(v)}>{v === 'all' ? '全圖' : v === 'psi' ? 'Ψ 區' : 'Δ 區'}</button>)}</span>
      </div>
      <div style={{ margin: '8px 0' }}>
        <canvas ref={canvasRef} data-testid="sl-shot-canvas" style={{ width: '100%', maxWidth: 1100, border: '1px solid var(--card-border)', background: '#fff' }} />
        <div className="sl-muted" style={{ fontSize: 11 }}>藍色虛線 = 繪圖區範圍與格線位置；橘色虛線 = 排除的圖例區；讀出後：綠點 = 量測線可見，藍點 = 重疊（讀到的是 SEA 擬合線）。</div>
      </div>

      <ul className="sl-notes" role="status" aria-label="校正訊息">
        {det && det.panels.length === 2 && <li>找到 Ψ、Δ 兩個繪圖區；Ψ：{det.panels[0].hLines.length} 條水平格線，Δ：{det.panels[1].hLines.length} 條，垂直格線 {det.panels[0].vLines.length} 條。</li>}
        {problems.map((p, i) => <li key={i} className="warn">{p}</li>)}
        {needsManual && <li className="error" data-testid="sl-shot-manual">自動校正不可信或不完整：請在下方手動輸入格線像素與對應數值（本程式不會猜測）。</li>}
        {!needsManual && <li>格線整齊（間距均勻），已套用 SEA 預設刻度數值。刻度數字不是從圖上讀出的，請對照圖上的數字確認；不同可直接改下方數值。</li>}
        {calProblems.length > 0 && cal && calProblems.map((p, i) => <li key={`c${i}`} className="warn">{p}</li>)}
      </ul>

      {cal ? (
        <div className="sl-cal-grid">
          <AxisEditor title="波長軸（垂直格線）" axis={cal.x} testId="sl-axis-x" onChange={a => updateCal(c => { c.x = a; })} />
          <AxisEditor title="Ψ 軸（水平格線）" axis={cal.psi.axis} testId="sl-axis-psi" onChange={a => updateCal(c => { c.psi.axis = a; })} />
          <AxisEditor title="Δ 軸（水平格線）" axis={cal.delta.axis} testId="sl-axis-delta" onChange={a => updateCal(c => { c.delta.axis = a; })} />
        </div>
      ) : (
        <div className="sl-buttons">
          <button onClick={() => { setCal({ x: { px: [], values: [], source: 'none' }, psi: { rect: { x0: 0, x1: image.raster.width - 1, y0: 0, y1: 100 }, legend: null, axis: { px: [], values: [], source: 'none' } }, delta: { rect: { x0: 0, x1: image.raster.width - 1, y0: 0, y1: 100 }, legend: null, axis: { px: [], values: [], source: 'none' } } }); }}>手動建立校正</button>
        </div>
      )}
      {cal && <div style={{ marginTop: 8 }}>
        <RectEditor title="Ψ 繪圖區（像素）" rect={cal.psi.rect} onChange={r => r && updateCal(c => { c.psi.rect = r; })} />
        <RectEditor title="Ψ 圖例排除區" rect={cal.psi.legend} optional onChange={r => updateCal(c => { c.psi.legend = r; })} />
        <RectEditor title="Δ 繪圖區（像素）" rect={cal.delta.rect} onChange={r => r && updateCal(c => { c.delta.rect = r; })} />
        <RectEditor title="Δ 圖例排除區" rect={cal.delta.legend} optional onChange={r => updateCal(c => { c.delta.legend = r; })} />
      </div>}

      <div className="sl-buttons" style={{ marginTop: 12 }}>
        <button id="sl-shot-read" className="primary" disabled={!cal || calProblems.length > 0} title={calProblems.join(' ')} onClick={read}>讀出曲線</button>
        {error && <span className="sl-notes error" style={{ color: 'var(--danger)' }}>{error}</span>}
      </div>

      {s && (
        <div style={{ marginTop: 10 }} data-testid="sl-shot-stats">
          <div className="sl-cards">
            <div className="sl-stat"><div className="label">讀出的點（每像素欄 1 點）</div><div className="value">{s.points}</div><div className="sub">繪圖區 {s.columns} 欄，找不到紅線 {s.missing} 欄</div></div>
            <div className="sl-stat"><div className="label">量測線可見</div><div className="value" data-testid="sl-shot-visible">{(100 * s.visibleFraction).toFixed(1)}%</div><div className="sub">{s.visible} 點（Ψ 可見 {s.visiblePsi} 欄、Δ 可見 {s.visibleDelta} 欄）</div></div>
            <div className="sl-stat"><div className="label">重疊（量測線被擬合線蓋住）</div><div className="value" data-testid="sl-shot-overlap">{(100 * s.overlapFraction).toFixed(1)}%</div><div className="sub">{s.overlap} 點</div></div>
          </div>
          <div className="sl-notes warn" style={{ marginTop: 6, color: 'var(--warn)' }}>重疊處讀到的是 SEA 擬合線，不是獨立量測。擬合這類資料時，結果會偏向 SEA 自己的解。σΨ = 半高 + 0.4°，σΔ = 半高 + 3°（半高 = 該欄紅色像素範圍高度的一半）。</div>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8 }}>
            <input type="checkbox" data-testid="sl-shot-confirm" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
            我已對照上方疊圖，讀出的點位置正確（含校正刻度數字）
          </label>
          <div className="sl-buttons" style={{ marginTop: 8 }}>
            <button id="sl-shot-apply" className="primary" disabled={!confirmed} onClick={apply}>套用到 site {sites[target]?.no}</button>
          </div>
        </div>
      )}
    </section>
  );
}
