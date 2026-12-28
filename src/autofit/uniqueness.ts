/**
 * 唯一性檢查 (parameter uniqueness) of the manual model: pick one fitted parameter, hold it fixed at a series of values, refit all the
 * other fit-enabled parameters at each value and look at how the MSE moves. A flat bottom means the data cannot tell those values apart.
 *
 * The scan works on a copy of the layers; the model of the page is never touched. Each refit is `fitStack`, the very fit of the
 * 擬合 button, started from the neighbouring point's result (walking outward from the current solution in both directions).
 * The points are compared with the MSE counted for the same number of free parameters (that of the model the scan started from).
 */
import type { Ctx, MLayer, MParam, MThickness } from './manualFit';
import { fitStack, freeCount, stackMseWith, thicknessOf, uncParams } from './manualStack';
import type { UncParam } from './uncertainty';

export const UNIQ_RATIO = 1.3;        // the range reported: MSE within this factor of the lowest
export const UNIQ_LOWER = 0.99;       // a point at least 1 % lower than the current solution is offered
export const UNIQ_POINTS = 21;
export const UNIQ_MIN_POINTS = 5;
export const UNIQ_MAX_POINTS = 61;
/** Where a 1.3 × limit falls between two scanned points, the crossing is searched by bisection: at most this many refits per crossing. */
export const UNIQ_BISECT = 6;
/** The bisection stops when the point inside the limit is this close to it (relative). */
export const UNIQ_BISECT_TOL = 0.005;
/** A scanned value this close to the current value (relative to the spacing of the scan) is dropped: only the current value stays. */
export const UNIQ_MERGE = 0.01;

/** One parameter of the model that the scan can hold fixed. */
export interface UniqTarget { key: string; label: string; layer: number; role: 'thickness' | 'param'; id?: string; value: number; min: number; max: number }
export interface UniqOther { label: string; value: number }
export interface UniqPoint { value: number; mse: number; ok: boolean; others: UniqOther[]; /** added by the bisection of a crossing of the 1.3 × limit (not one of the scanned values) */ refined?: boolean }
export interface UniqRange { lo: number; hi: number; /** the range runs into the end of the scanned values (it may be wider) */ openLow: boolean; openHigh: boolean }
export interface UniqResult {
  version: 1;
  target: UniqTarget;
  /** the value of the parameter in the model the scan started from */
  current: number;
  /** MSE of the model as it is (not refitted), counted with the number of free parameters it has */
  currentMse: number;
  points: UniqPoint[];
  minMse: number; minValue: number;
  ranges: UniqRange[];
  /** a point whose MSE is at least 1 % below the current model's: its whole model (the scanned parameter back on fit) */
  lower: { value: number; mse: number; layers: MLayer[] } | null;
  seconds: number;
}

type Slot = MParam | MThickness;
/** The identity of a parameter of the model (the same for the same parameter in every copy of the layers). */
const keyOfParam = (p: UncParam) => `${p.layer}|${p.role}|${p.id ?? ''}${p.mix ? `|${p.mix}` : ''}`;
function slotOf(l: MLayer, p: UncParam): Slot | null {
  if (p.mix === 'rough') return l.surface?.thickness ?? null;    // the surface roughness layer is kept on layer 0
  if (p.mix === 'iface') return l.iface?.thickness ?? null;
  if (p.role === 'thickness') return thicknessOf(l);
  const id = p.id ?? '';
  if (l.type === 'osc') {
    if (id.startsWith('eps:')) return l.model.eps.find(e => e.id === id.slice(4)) ?? null;
    const k = id.lastIndexOf(':');
    return l.model.oscs.find(o => o.id === id.slice(0, k))?.params.find(q => q.id === id.slice(k + 1)) ?? null;
  }
  if (l.type === 'cauchy') return l.params.find(q => q.id === id) ?? null;
  return null;
}
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

/** The parameters with their fit switch on and room between the limits, in the order of the model (the first fitted thickness first). */
export function uniqTargets(layers: readonly MLayer[]): UniqTarget[] {
  const out: UniqTarget[] = [];
  for (const p of uncParams(layers)) {
    const s = slotOf(layers[p.layer], p);
    if (!s || !s.fit || !(s.max > s.min)) continue;
    out.push({ key: keyOfParam(p), label: p.label, layer: p.layer, role: p.role === 'thickness' ? 'thickness' : 'param', id: p.id, value: s.value, min: s.min, max: s.max });
  }
  // the thicknesses first (the parameter the question is usually about), the rest as they come
  return [...out.filter(t => t.role === 'thickness'), ...out.filter(t => t.role !== 'thickness')];
}

/** The default range of the scan: 0.5–1.5 × the current value, kept inside the parameter's limits (a value of 0 scans the limits). */
export function defaultScanRange(t: UniqTarget): [number, number] {
  let lo: number, hi: number;
  if (Math.abs(t.value) < 1e-12) { lo = t.min; hi = t.max; }
  else { const a = 0.5 * t.value, b = 1.5 * t.value; lo = Math.min(a, b); hi = Math.max(a, b); }
  lo = Math.max(lo, t.min); hi = Math.min(hi, t.max);
  if (!(hi > lo)) { lo = t.min; hi = t.max; }
  return [lo, hi];
}

/** Why the range or the number of points cannot be scanned (null = fine). */
export function scanProblem(t: UniqTarget, lo: number, hi: number, n: number): string | null {
  if (![lo, hi, n].every(Number.isFinite)) return '請填入數字。';
  if (!(hi > lo)) return '最大值要大於最小值。';
  if (lo < t.min - 1e-9 || hi > t.max + 1e-9) return `掃描範圍要在該參數的上下限內（${fmtNum(t.min)} ～ ${fmtNum(t.max)}）。`;
  if (!Number.isInteger(n) || n < UNIQ_MIN_POINTS || n > UNIQ_MAX_POINTS) return `點數要是 ${UNIQ_MIN_POINTS}–${UNIQ_MAX_POINTS} 的整數。`;
  return null;
}
const fmtNum = (v: number) => (Math.abs(v) >= 1000 || (v !== 0 && Math.abs(v) < 0.001) ? v.toExponential(3) : String(+v.toPrecision(6)));
/** Decimals of a thickness (nm) in the results: 2, and 3 when a range is narrower than 0.02 nm. */
export const NARROW_NM = 0.02;
export const thicknessDecimals = (ranges: readonly { lo: number; hi: number }[]) => (ranges.some(g => g.hi - g.lo < NARROW_NM) ? 3 : 2);

/** The scanned values: n evenly spaced from lo to hi, plus the current value (sorted, merged when it falls on a grid value). */
export function scanValues(lo: number, hi: number, n: number, current: number): number[] {
  const step = (hi - lo) / (n - 1), v: number[] = Array.from({ length: n }, (_, i) => lo + step * i);
  // a scanned value within 1 % of the spacing from the current value is the same point: only the current value is kept
  const near = v.filter(x => Math.abs(x - current) <= UNIQ_MERGE * step);
  const rest = v.filter(x => !near.includes(x));
  rest.push(current);
  return rest.sort((a, b) => a - b);
}

/** The runs of consecutive points whose MSE is within `ratio` of the lowest. */
export function rangesWithin(points: readonly UniqPoint[], ratio = UNIQ_RATIO): { ranges: UniqRange[]; minMse: number; minValue: number } {
  const ok = points.filter(p => p.ok && Number.isFinite(p.mse));
  if (!ok.length) return { ranges: [], minMse: NaN, minValue: NaN };
  const best = ok.reduce((a, b) => (b.mse < a.mse ? b : a)), lim = best.mse * ratio;
  const ranges: UniqRange[] = [];
  let run: { lo: number; hi: number; first: number; last: number } | null = null;
  points.forEach((p, i) => {
    const inside = p.ok && Number.isFinite(p.mse) && p.mse <= lim;
    if (inside) { if (!run) run = { lo: p.value, hi: p.value, first: i, last: i }; else { run.hi = p.value; run.last = i; } }
    if ((!inside || i === points.length - 1) && run) { ranges.push({ lo: run.lo, hi: run.hi, openLow: run.first === 0, openHigh: run.last === points.length - 1 }); run = null; }
  });
  return { ranges, minMse: best.mse, minValue: best.value };
}

export function describeRange(r: UniqRange, unit = '', decimals?: number): string {
  // a thickness: 2 decimals, 3 when the range is narrower than 0.02 nm (the other parameters keep their significant digits)
  const dec = unit === 'nm' ? decimals ?? thicknessDecimals([r]) : undefined;
  const show = (v: number) => (dec === undefined ? fmtNum(v) : v.toFixed(dec));
  const a = show(r.lo), b = show(r.hi);
  if (r.lo === r.hi) return `${a}${unit ? ' ' + unit : ''}`;
  return `${a}～${b}${unit ? ' ' + unit : ''}${r.openLow || r.openHigh ? '（到達掃描範圍的邊緣，實際可能更寬）' : ''}`;
}

/** Whether the point lies in a flat part: more than one scanned value inside the 1.3 × band. */
export const unitOf = (t: UniqTarget) => (t.role === 'thickness' ? 'nm' : '');

export interface UniqHooks { onProgress?: (p: { stage: string; fraction: number }) => void; shouldStop?: () => boolean }

/**
 * Run the scan. `layers` is not modified. The refit of every point is the 擬合 button's fit with the scanned parameter held fixed;
 * with nothing else to fit a point is just the model evaluated at that value.
 */
export function uniquenessScan(ctx: Ctx, layers: readonly MLayer[], target: UniqTarget, lo: number, hi: number, n: number, hooks: UniqHooks = {}): UniqResult {
  const t0 = Date.now();
  const base = clone(layers as MLayer[]), nRef = freeCount(base);
  const up = uncParams(base).find(p => keyOfParam(p) === target.key);
  if (!up) throw new Error('找不到要掃描的參數。');
  const cur = slotOf(base[up.layer], up)!.value;
  const values = scanValues(lo, hi, n, cur);
  const start = values.findIndex(v => Math.abs(v - cur) <= (hi - lo) * 1e-9 || v === cur);
  const points: (UniqPoint | null)[] = values.map(() => null), kept: (MLayer[] | null)[] = values.map(() => null);
  let done = 0;

  const fixAt = (from: MLayer[], v: number): MLayer[] => { const c = clone(from); const s = slotOf(c[up.layer], up)!; s.value = v; s.fit = false; return c; };
  const solve = (from: MLayer[], v: number): { layers: MLayer[]; mse: number; ok: boolean } => {
    const fixed = fixAt(from, v);
    try {
      const out = freeCount(fixed) > 0 ? fitStack(ctx, fixed, { shouldStop: hooks.shouldStop }).layers : fixed;
      const mse = stackMseWith(ctx, out, nRef);
      return { layers: out, mse, ok: Number.isFinite(mse) };
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e;
      return { layers: fixed, mse: Infinity, ok: false };
    }
  };
  const others = (ls: MLayer[]): UniqOther[] => {
    const out: UniqOther[] = [];
    for (const p of uncParams(ls)) {
      if (keyOfParam(p) === target.key) continue;
      const s = slotOf(ls[p.layer], p);
      if (s && s.fit && s.max > s.min) out.push({ label: p.label, value: s.value });
    }
    return out;
  };
  const record = (i: number, r: { layers: MLayer[]; mse: number; ok: boolean }) => {
    points[i] = { value: values[i], mse: r.ok ? r.mse : NaN, ok: r.ok, others: others(r.layers) };
    kept[i] = r.layers; done++;
    hooks.onProgress?.({ stage: `唯一性檢查：${done} / ${values.length} 點`, fraction: done / values.length });
  };

  // the current value first (refitted with the parameter held), then outward both ways, each point starting from its neighbour
  const first = solve(base, values[start]); record(start, first);
  let prev = first;
  for (let i = start + 1; i < values.length; i++) { prev = solve(prev.layers, values[i]); record(i, prev); }
  prev = first;
  for (let i = start - 1; i >= 0; i--) { prev = solve(prev.layers, values[i]); record(i, prev); }

  // where the 1.3 × limit falls between two scanned points, find the crossing: bisect between them, refitting at each middle value
  // (starting from the layers of the point inside the limit); every refit becomes a point of the curve
  const scanned = points as UniqPoint[], limit = rangesWithin(scanned).minMse * UNIQ_RATIO;
  const extra: { p: UniqPoint; layers: MLayer[] }[] = [];
  if (Number.isFinite(limit)) {
    const inside = (p: UniqPoint) => p.ok && p.mse <= limit, bracketed: [number, number][] = [];
    for (let i = 0; i + 1 < scanned.length; i++) {
      const a = scanned[i], b = scanned[i + 1];
      if (a.ok && b.ok && inside(a) !== inside(b)) bracketed.push(inside(a) ? [i, i + 1] : [i + 1, i]);   // [inside, outside]
    }
    const budget = values.length + UNIQ_BISECT * bracketed.length;
    for (const [ii, oi] of bracketed) {
      let vIn = values[ii], mIn = scanned[ii].mse, from = kept[ii]!, vOut = values[oi];
      for (let t = 0; t < UNIQ_BISECT && mIn < limit * (1 - UNIQ_BISECT_TOL); t++) {
        const mid = (vIn + vOut) / 2, r = solve(from, mid);
        const p: UniqPoint = { value: mid, mse: r.ok ? r.mse : NaN, ok: r.ok, others: others(r.layers), refined: true };
        extra.push({ p, layers: r.layers }); done++;
        hooks.onProgress?.({ stage: `唯一性檢查：補算交界 ${done - values.length} 點`, fraction: Math.min(1, done / budget) });
        if (!r.ok) break;
        if (r.mse <= limit) { vIn = mid; mIn = r.mse; from = r.layers; } else vOut = mid;
      }
    }
  }
  const merged = [...scanned.map((p, i) => ({ p, layers: kept[i]! })), ...extra].sort((a, b) => a.p.value - b.p.value);
  const pts = merged.map(m => m.p);
  kept.length = 0; merged.forEach(m => kept.push(m.layers));
  const { ranges, minMse, minValue } = rangesWithin(pts);
  const currentMse = stackMseWith(ctx, base, nRef);
  let lower: UniqResult['lower'] = null;
  if (Number.isFinite(minMse) && Number.isFinite(currentMse) && minMse <= currentMse * UNIQ_LOWER) {
    const i = pts.findIndex(p => p.ok && p.value === minValue);
    const L = clone(kept[i]!), s = slotOf(L[up.layer], up)!, orig = slotOf(base[up.layer], up)!;
    s.fit = orig.fit; // the scanned parameter goes back to the switch it had
    lower = { value: minValue, mse: minMse, layers: L };
  }
  return { version: 1, target, current: cur, currentMse, points: pts, minMse, minValue, ranges, lower, seconds: (Date.now() - t0) / 1000 };
}

/** The scan as a CSV: the scanned value, the MSE and the other fitted parameters at that point (UTF-8 with a BOM, CRLF as the other CSVs). */
export function uniquenessCsv(r: UniqResult): string {
  const cell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const labels = r.points.find(p => p.others.length)?.others.map(o => o.label) ?? [];
  const head = [r.target.label, 'MSE', ...labels].map(cell).join(',');
  const rows = r.points.map(p => [p.value, p.ok ? p.mse : '', ...labels.map((_, i) => p.others[i]?.value ?? '')].join(','));
  return '\ufeff' + [head, ...rows].join('\r\n') + '\r\n';
}
