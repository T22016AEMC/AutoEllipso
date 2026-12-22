/**
 * Reads the measured Ψ/Δ curves out of an SEA screenshot (pure functions on RGBA pixels; no DOM, no Node).
 *
 * Pipeline: detectGrid() finds the two plot panels and their dotted grid lines → a Calibration (pixel ↔ value for the shared
 * wavelength axis, the Ψ axis and the Δ axis) that the user can correct → extractCurve() reads one point per pixel column.
 *
 * What is read (and what is not):
 *  - SEA draws "Measured" in bright red and "Generated" (the SEA fit) in dark red, both on top of each other. Where the fit
 *    line hides the measured line, only the dark red is visible: such columns are marked "overlap" and the value read there is the
 *    SEA fit line, NOT an independent measurement.
 *  - The legend box is excluded (its sample lines are red as well).
 *  - Axis tick values are NOT read from the image (no OCR). Detected grid lines get SEA's default tick values only when the layout
 *    is the usual one (7 wavelength lines, 5 + 5 value lines); otherwise the values are left empty and must be typed in.
 */
import { MeasuredPoint } from './types';

export interface RasterImage { width: number; height: number; data: ArrayLike<number> /* RGBA */ }
export interface Rect { x0: number; x1: number; y0: number; y1: number }

export interface PanelDetection { rect: Rect; vLines: number[]; hLines: number[]; legend: Rect | null }
export interface GridDetection {
  panels: PanelDetection[];
  /** Reasons why the automatic calibration cannot be trusted; non-empty → manual calibration is required. */
  problems: string[];
}

/** Pixel ↔ value pairs of one axis. Values may be empty strings while the user has not typed them yet. */
export interface AxisCalibration { px: number[]; values: number[]; source: 'default' | 'manual' | 'none' }
export interface PanelCalibration { rect: Rect; legend: Rect | null; axis: AxisCalibration }
export interface Calibration {
  x: AxisCalibration;
  psi: PanelCalibration;
  delta: PanelCalibration;
}

export const SIGMA_PSI_FLOOR = 0.4;
export const SIGMA_DELTA_FLOOR = 3;

// ───────────── colours ─────────────
const px4 = (img: RasterImage, x: number, y: number): [number, number, number] => {
  const i = (y * img.width + x) * 4;
  return [img.data[i], img.data[i + 1], img.data[i + 2]];
};
export const isBrightRed = (r: number, g: number, b: number) => r > 215 && g < 60 && b < 60;
/** Any red line pixel (dark red "Generated", or bright red). Anti-aliased pink edge pixels are not counted. */
export const isRedLine = (r: number, g: number, b: number) => g < 60 && b < 60 && r - Math.max(g, b) >= 60;
const isDark = (r: number, g: number, b: number) => r <= 100 && g <= 100 && b <= 100 && Math.max(r, g, b) - Math.min(r, g, b) <= 40;
const isLegendGray = (r: number, g: number, b: number) => r >= 186 && r <= 198 && Math.abs(r - g) <= 2 && Math.abs(r - b) <= 2;

// ───────────── grid detection ─────────────
interface Run { a: number; b: number }

/** Dotted runs along one scan line: dark pixels at most `gap` apart, merged across gaps up to `bridge` (curve / legend). */
function dottedRuns(isDarkAt: (i: number) => boolean, length: number, gap: number, bridge: number, minSpan: number): Run[] {
  const runs: Run[] = [];
  let start = -1, last = -1, count = 0;
  const close = () => { if (start >= 0 && count >= 8) runs.push({ a: start, b: last }); start = -1; count = 0; };
  for (let i = 0; i < length; i++) {
    if (!isDarkAt(i)) continue;
    if (start >= 0 && i - last > gap) close();
    if (start < 0) { start = i; count = 0; }
    last = i; count++;
  }
  close();
  const merged: Run[] = [];
  for (const r of runs) {
    const prev = merged[merged.length - 1];
    if (prev && r.a - prev.b <= bridge) prev.b = r.b; else merged.push({ ...r });
  }
  return merged.filter(r => r.b - r.a >= minSpan);
}

interface Line { pos: number; a: number; b: number }

/** Adjacent scan lines (≤ 2 px apart) with overlapping extents are one thick line: keep the longer. */
function collapse(items: Line[]): Line[] {
  const out: Line[] = [];
  for (const it of items) {
    const j = out.findIndex(o => it.pos - o.pos <= 2 && it.pos !== o.pos && Math.min(o.b, it.b) - Math.max(o.a, it.a) > 0.5 * Math.min(o.b - o.a, it.b - it.a));
    if (j >= 0) { if (it.b - it.a > out[j].b - out[j].a) out[j] = it; } else out.push(it);
  }
  return out;
}

const overlapFraction = (a0: number, a1: number, b0: number, b1: number) =>
  Math.max(0, Math.min(a1, b1) - Math.max(a0, b0)) / Math.max(1, Math.min(a1 - a0, b1 - b0));

/** Splits sorted positions where one gap is far larger than both neighbouring gaps (a different chart sharing the same rows). */
function splitByGaps(xs: number[]): number[][] {
  if (xs.length < 3) return [xs];
  const gaps = xs.slice(1).map((v, i) => v - xs[i]);
  const cuts: number[] = [];
  gaps.forEach((g, i) => {
    const l = gaps[i - 1] ?? g, r = gaps[i + 1] ?? g;
    if ((i > 0 || i < gaps.length - 1) && g > 1.6 * Math.max(i > 0 ? l : 0, i < gaps.length - 1 ? r : 0)) cuts.push(i + 1);
  });
  const out: number[][] = [];
  let from = 0;
  for (const c of [...cuts, xs.length]) { out.push(xs.slice(from, c)); from = c; }
  return out;
}

export function detectGrid(img: RasterImage): GridDetection {
  const { width: W, height: H } = img;
  const problems: string[] = [];
  const dark = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const [r, g, b] = px4(img, x, y); dark[y * W + x] = isDark(r, g, b) ? 1 : 0; }

  const minV = Math.max(120, Math.round(H * 0.15));
  const vCands: Line[] = [];
  for (let x = 0; x < W; x++) {
    for (const r of dottedRuns(i => dark[i * W + x] === 1, H, 3, 60, minV)) vCands.push({ pos: x, a: r.a, b: r.b });
  }
  const vLines = collapse(vCands);

  // Groups of vertical lines that share (most of) their vertical extent, then split where another chart sits on the same rows.
  const groups: { y0: number; y1: number; items: Line[] }[] = [];
  for (const v of vLines) {
    const g = groups.find(q => overlapFraction(q.y0, q.y1, v.a, v.b) >= 0.6);
    if (g) { g.items.push(v); g.y0 = Math.min(g.y0, v.a); g.y1 = Math.max(g.y1, v.b); } else groups.push({ y0: v.a, y1: v.b, items: [v] });
  }
  const clusters: { y0: number; y1: number; xs: number[] }[] = [];
  for (const g of groups) for (const xs of splitByGaps(g.items.map(i => i.pos).sort((a, b) => a - b))) if (xs.length >= 3) clusters.push({ y0: g.y0, y1: g.y1, xs });
  clusters.sort((a, b) => (b.xs[b.xs.length - 1] - b.xs[0]) - (a.xs[a.xs.length - 1] - a.xs[0]));
  const first = clusters[0];
  const second = first && clusters.find(c => c !== first && overlapFraction(first.y0, first.y1, c.y0, c.y1) < 0.2 && overlapFraction(first.xs[0], first.xs[first.xs.length - 1], c.xs[0], c.xs[c.xs.length - 1]) > 0.8);
  const panelGroups = [first, second].filter((g): g is NonNullable<typeof g> => !!g).sort((a, b) => a.y0 - b.y0);
  if (panelGroups.length !== 2) problems.push(`找到 ${panelGroups.length} 個繪圖區（需要上下兩個：Ψ、Δ）。`);

  const panels: PanelDetection[] = [];
  for (const g of panelGroups) {
    const sp = g.xs.length > 1 ? (g.xs[g.xs.length - 1] - g.xs[0]) / (g.xs.length - 1) : 150;
    const xa = Math.max(0, Math.round(g.xs[0] - 1.5 * sp)), xb = Math.min(W - 1, Math.round(g.xs[g.xs.length - 1] + 1.5 * sp));
    const hCands: Line[] = [];
    for (let y = Math.max(0, g.y0 - 3); y <= Math.min(H - 1, g.y1 + 3); y++) {
      for (const r of dottedRuns(i => dark[y * W + xa + i] === 1, xb - xa + 1, 3, 420, Math.max(150, Math.round(0.5 * (g.xs[g.xs.length - 1] - g.xs[0]))))) hCands.push({ pos: y, a: r.a + xa, b: r.b + xa });
    }
    const hLines = collapse(hCands);
    const rect: Rect = {
      x0: hLines.length ? Math.min(...hLines.map(h => h.a)) : g.xs[0], x1: hLines.length ? Math.max(...hLines.map(h => h.b)) : g.xs[g.xs.length - 1],
      y0: g.y0, y1: g.y1,
    };
    panels.push({ rect, vLines: g.xs, hLines: hLines.map(h => h.pos), legend: detectLegend(img, rect) });
  }

  if (panels.length === 2) {
    const [p, d] = panels;
    if (p.hLines.length < 3) problems.push(`Ψ 繪圖區只找到 ${p.hLines.length} 條水平格線（需要至少 3 條）。`);
    if (d.hLines.length < 3) problems.push(`Δ 繪圖區只找到 ${d.hLines.length} 條水平格線（需要至少 3 條）。`);
    if (p.vLines.length !== d.vLines.length || p.vLines.some((x, i) => Math.abs(x - d.vLines[i]) > 2))
      problems.push(`Ψ 與 Δ 繪圖區的垂直格線不在同一位置（Ψ：${p.vLines.join('、')}；Δ：${d.vLines.join('、')}）。`);
    for (const [name, lines] of [['波長（垂直格線）', p.vLines], ['Ψ（水平格線）', p.hLines], ['Δ（水平格線）', d.hLines]] as const) {
      const msg = unevenSpacing(lines);
      if (msg) problems.push(`${name}${msg}`);
    }
  }
  return { panels, problems };
}

function unevenSpacing(lines: readonly number[]): string | null {
  if (lines.length < 3) return null;
  const gaps = lines.slice(1).map((v, i) => v - lines[i]);
  const med = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
  const bad = gaps.filter(g => Math.abs(g - med) > Math.max(2, 0.02 * med));
  return bad.length ? `間距不均勻（${gaps.join('、')} px）。` : null;
}

/** The legend box has a flat (192,192,192) fill; the red sample lines inside it must never be read as data. */
export function detectLegend(img: RasterImage, rect: Rect): Rect | null {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, n = 0;
  for (let y = rect.y0; y <= rect.y1; y++) for (let x = rect.x0; x <= rect.x1; x++) {
    const [r, g, b] = px4(img, x, y);
    if (isLegendGray(r, g, b)) { n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (n < 400) return null;
  const pad = 8; // border and drop shadow
  return { x0: Math.max(rect.x0, x0 - pad), x1: Math.min(rect.x1, x1 + pad), y0: Math.max(rect.y0, y0 - pad), y1: Math.min(rect.y1, y1 + pad) };
}

// ───────────── calibration ─────────────
const DEFAULT_X = [300, 400, 500, 600, 700, 800, 900];
const DEFAULT_PSI = [80, 60, 40, 20, 0];
const DEFAULT_DELTA = [300, 200, 100, 0, -100];

const emptyAxis = (px: number[]): AxisCalibration => ({ px, values: px.map(() => NaN), source: 'none' });
const axisWith = (px: number[], values: number[] | null): AxisCalibration =>
  values && values.length === px.length ? { px, values: [...values], source: 'default' } : emptyAxis(px);

/** Builds a calibration from a detection. Default tick values are applied only for SEA's usual layout. */
export function calibrationFromDetection(det: GridDetection): { calibration: Calibration | null; needsManual: boolean; problems: string[] } {
  const problems = [...det.problems];
  if (det.panels.length !== 2) return { calibration: null, needsManual: true, problems };
  const [p, d] = det.panels;
  const clean = problems.length === 0;
  const calibration: Calibration = {
    x: axisWith(p.vLines, clean && p.vLines.length === DEFAULT_X.length ? DEFAULT_X : null),
    psi: { rect: p.rect, legend: p.legend, axis: axisWith(p.hLines, clean && p.hLines.length === DEFAULT_PSI.length ? DEFAULT_PSI : null) },
    delta: { rect: d.rect, legend: d.legend, axis: axisWith(d.hLines, clean && d.hLines.length === DEFAULT_DELTA.length ? DEFAULT_DELTA : null) },
  };
  const complete = [calibration.x, calibration.psi.axis, calibration.delta.axis].every(a => a.source === 'default');
  if (clean && !complete) problems.push('格線數量不是 SEA 預設版面（7 條波長、5 條 Ψ、5 條 Δ），刻度數值無法自動指定，請手動輸入。');
  return { calibration, needsManual: !complete, problems };
}

export interface Linear { a: number; b: number; maxResidualPx: number }

/** value = a + b·pixel (least squares). */
export function fitAxis(axis: AxisCalibration): Linear | string {
  const n = axis.px.length;
  if (n < 2) return '至少需要 2 條格線。';
  if (axis.values.length !== n || axis.values.some(v => !Number.isFinite(v))) return '還有格線沒有填對應數值。';
  const mx = axis.px.reduce((s, v) => s + v, 0) / n, mv = axis.values.reduce((s, v) => s + v, 0) / n;
  let sxx = 0, sxv = 0;
  for (let i = 0; i < n; i++) { sxx += (axis.px[i] - mx) ** 2; sxv += (axis.px[i] - mx) * (axis.values[i] - mv); }
  if (sxx === 0) return '格線像素位置重複。';
  const b = sxv / sxx, a = mv - b * mx;
  if (b === 0) return '數值全部相同，無法校正。';
  let maxResidualPx = 0;
  for (let i = 0; i < n; i++) maxResidualPx = Math.max(maxResidualPx, Math.abs((axis.values[i] - a) / b - axis.px[i]));
  return { a, b, maxResidualPx };
}

/** Everything that must hold before a curve may be read; returns the problems (empty = ready). */
export function validateCalibration(c: Calibration): string[] {
  const out: string[] = [];
  for (const [name, axis] of [['波長軸', c.x], ['Ψ 軸', c.psi.axis], ['Δ 軸', c.delta.axis]] as const) {
    const f = fitAxis(axis);
    if (typeof f === 'string') out.push(`${name}：${f}`);
    else {
      if (f.maxResidualPx > 1.5) out.push(`${name}：格線像素與數值不成線性（最大偏差 ${f.maxResidualPx.toFixed(1)} px）。`);
      const slopes = axis.px.slice(1).map((p, i) => (axis.values[i + 1] - axis.values[i]) / (p - axis.px[i]));
      if (slopes.some(s => Math.sign(s) !== Math.sign(f.b))) out.push(`${name}：數值沒有單調排列。`);
    }
  }
  for (const [name, r] of [['Ψ', c.psi.rect], ['Δ', c.delta.rect]] as const) {
    if (!(r.x1 > r.x0 && r.y1 > r.y0)) out.push(`${name} 繪圖區範圍無效。`);
  }
  return out;
}

// ───────────── curve extraction ─────────────
export interface ExtractionStats {
  columns: number; points: number;
  visible: number; overlap: number; missing: number;
  visiblePsi: number; visibleDelta: number;
  visibleFraction: number; overlapFraction: number;
  notice: string;
}
export interface ExtractedPoint extends MeasuredPoint { x: number; psiPx: [number, number]; deltaPx: [number, number]; psiOverlap: boolean; deltaOverlap: boolean }
export interface Extraction { points: ExtractedPoint[]; stats: ExtractionStats }

interface PanelRead { mid: number; half: number; overlap: boolean; lo: number; hi: number }

function readColumn(img: RasterImage, x: number, p: PanelCalibration): PanelRead | null {
  let bLo = Infinity, bHi = -Infinity, rLo = Infinity, rHi = -Infinity;
  for (let y = p.rect.y0; y <= p.rect.y1; y++) {
    if (p.legend && x >= p.legend.x0 && x <= p.legend.x1 && y >= p.legend.y0 && y <= p.legend.y1) continue;
    const [r, g, b] = px4(img, x, y);
    if (isBrightRed(r, g, b)) { if (y < bLo) bLo = y; if (y > bHi) bHi = y; }
    if (isRedLine(r, g, b)) { if (y < rLo) rLo = y; if (y > rHi) rHi = y; }
  }
  if (bHi >= bLo) return { lo: bLo, hi: bHi, mid: (bLo + bHi) / 2, half: (bHi - bLo + 1) / 2, overlap: false };
  if (rHi >= rLo) return { lo: rLo, hi: rHi, mid: (rLo + rHi) / 2, half: (rHi - rLo + 1) / 2, overlap: true };
  return null;
}

/**
 * One point per pixel column inside the plot area. Value = middle of the column's pixel extent; the extent also sets σ:
 * σΨ = half-height + 0.4°, σΔ = half-height + 3° (a near-vertical stroke, e.g. Δ crossing 270/−90, has a huge half-height and
 * therefore almost no weight — it is deliberately not interpolated).
 */
export function extractCurve(img: RasterImage, c: Calibration): Extraction {
  const problems = validateCalibration(c);
  if (problems.length) throw new Error(`校正不完整：${problems.join(' ')}`);
  const fx = fitAxis(c.x) as Linear, fp = fitAxis(c.psi.axis) as Linear, fd = fitAxis(c.delta.axis) as Linear;
  const x0 = Math.max(c.psi.rect.x0, c.delta.rect.x0), x1 = Math.min(c.psi.rect.x1, c.delta.rect.x1);
  const points: ExtractedPoint[] = [];
  let visible = 0, overlap = 0, missing = 0, visiblePsi = 0, visibleDelta = 0;
  for (let x = x0; x <= x1; x++) {
    const a = readColumn(img, x, c.psi), b = readColumn(img, x, c.delta);
    if (a && !a.overlap) visiblePsi++;
    if (b && !b.overlap) visibleDelta++;
    if (!a || !b) { missing++; continue; }
    const isOverlap = a.overlap || b.overlap;
    if (isOverlap) overlap++; else visible++;
    points.push({
      x, wavelengthNm: fx.a + fx.b * x,
      psi: fp.a + fp.b * a.mid, delta: fd.a + fd.b * b.mid,
      sigmaPsi: Math.abs(fp.b) * a.half + SIGMA_PSI_FLOOR, sigmaDelta: Math.abs(fd.b) * b.half + SIGMA_DELTA_FLOOR,
      overlap: isOverlap, psiOverlap: a.overlap, deltaOverlap: b.overlap,
      psiPx: [a.lo, a.hi], deltaPx: [b.lo, b.hi],
    });
  }
  points.sort((p, q) => p.wavelengthNm - q.wavelengthNm);
  const n = points.length, columns = Math.max(0, x1 - x0 + 1);
  const pct = (v: number) => (n ? (100 * v) / n : 0);
  const stats: ExtractionStats = {
    columns, points: n, visible, overlap, missing, visiblePsi, visibleDelta,
    visibleFraction: n ? visible / n : 0, overlapFraction: n ? overlap / n : 0,
    notice: `量測線可見 ${visible} 欄（${pct(visible).toFixed(1)}%），被擬合線蓋住（重疊）${overlap} 欄（${pct(overlap).toFixed(1)}%）` +
      (missing ? `，找不到紅線 ${missing} 欄` : '') + '。重疊處讀到的是 SEA 擬合線，不是獨立量測。',
  };
  return { points, stats };
}

/** Points as stored in a site curve (rounded; pixel bookkeeping dropped). */
export function toMeasuredPoints(points: readonly ExtractedPoint[]): MeasuredPoint[] {
  const r = (v: number, d: number) => Number(v.toFixed(d));
  return points.map(p => ({ wavelengthNm: r(p.wavelengthNm, 3), psi: r(p.psi, 4), delta: r(p.delta, 3), sigmaPsi: r(p.sigmaPsi!, 4), sigmaDelta: r(p.sigmaDelta!, 3), overlap: p.overlap }));
}
