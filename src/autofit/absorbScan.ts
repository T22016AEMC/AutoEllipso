/**
 * Thickness scan for a single film that absorbs over the whole measured range.
 *
 * The transparent region is only a way to find a start; it is never a requirement. When the Cauchy step finds no transparent
 * region and the thickness is free, the thickness cannot be taken from a k = 0 fit. This module scans the thickness instead:
 *
 *   1. For every thickness of a (geometric, ~1.2×) grid the thickness is fixed, n and k are free at every wavelength and
 *      fitted with the KK-consistent B-spline plus six Drude terms (kkSpline `absorbing`). For speed the scan uses every 4th
 *      wavelength and one node spacing (0.1 eV). One pass from thin to thick, one from thick to thin, each thickness keeping
 *      the lower MSE; the neighbour's n, k are the start.
 *   2. Around the lowest MSE the grid is refined point by point (thickness fixed at each point).
 *   3. The best thickness is refitted on all wavelengths with the node spacings 0.05, 0.07, 0.1 eV (or the user's spacing),
 *      lowest MSE wins.
 *
 * Nothing is excluded: the whole curve (thickness, MSE) is returned together with the thickness intervals whose MSE is within
 * 1.3 × the lowest. The thickness is never declared unique.
 */
import { psiDeltaFromNcs } from './kernel';
import { KkRun, runKkSpline } from './kkSpline';
import { LsqStopped } from './lsq';
import { findPeaksFn } from './peaks';
import { Problem } from './problem';
import { kkDeviation } from './reliability';
import { Stopped } from './spline';
import { EQUIVALENT_NK_NOTE, RANGE_DECIDES, SCAN_NOTE, UNDETERMINED_BY_SPECTRUM } from './scanText';
import type { AutofitOptions, AutofitProgress, AutofitResult, AutofitWarning, ThicknessScan } from './types';

export const SCAN_DEFAULT_RANGE_NM: readonly [number, number] = [5, 250];
export const SCAN_STEP_RATIO = 1.2;
export const SCAN_MIN_POINTS = 6;
export const SCAN_GOOD_RATIO = 1.3;
export const SCAN_SUBSAMPLE = 4;
export const SCAN_NODE_EV = 0.1;
export const FINAL_NODE_EV = [0.05, 0.07, 0.1] as const;
/** The final fit on all wavelengths may move the thickness this far (relative) from the best scanned thickness. */
export const FINAL_D_REL = 0.05;
const POOR_MSE = 10;

export { RANGE_DECIDES, SCAN_NOTE, UNDETERMINED_BY_SPECTRUM };

export interface ScanHooks { onProgress?: (p: AutofitProgress) => void; shouldStop?: () => boolean }

/** Thickness grid, geometric with a ratio of at most SCAN_STEP_RATIO, at least SCAN_MIN_POINTS points. */
export function scanGrid(lo: number, hi: number): number[] {
  const n = Math.max(SCAN_MIN_POINTS, Math.ceil(Math.log(hi / lo) / Math.log(SCAN_STEP_RATIO) - 1e-9) + 1);
  return Array.from({ length: n }, (_, i) => (i === n - 1 ? hi : lo * (hi / lo) ** (i / (n - 1))));
}

/**
 * Thickness intervals whose MSE is within `ratio` × the lowest. Adjacent good points are merged into one interval; an interval
 * reaches to where the MSE (linearly interpolated between two points) crosses the limit, or to the end of the scanned range.
 */
export function goodIntervals(curve: readonly { thicknessNm: number; mse: number }[], ratio = SCAN_GOOD_RATIO): { loNm: number; hiNm: number }[] {
  if (!curve.length) return [];
  const lim = ratio * Math.min(...curve.map(c => c.mse)), out: { loNm: number; hiNm: number }[] = [];
  const cross = (a: { thicknessNm: number; mse: number }, b: { thicknessNm: number; mse: number }) => a.thicknessNm + (b.thicknessNm - a.thicknessNm) * (lim - a.mse) / (b.mse - a.mse);
  let i = 0;
  while (i < curve.length) {
    if (!(curve[i].mse <= lim)) { i++; continue; }
    let j = i;
    while (j + 1 < curve.length && curve[j + 1].mse <= lim) j++;
    out.push({ loNm: i > 0 ? cross(curve[i], curve[i - 1]) : curve[i].thicknessNm, hiNm: j + 1 < curve.length ? cross(curve[j], curve[j + 1]) : curve[j].thicknessNm });
    i = j + 1;
  }
  return out;
}

/** n, k given on `from` (ascending wavelengths) onto `to`, linear in wavelength. */
export function resampleNk(from: ArrayLike<number>, n: ArrayLike<number>, k: ArrayLike<number>, to: ArrayLike<number>): { n: number[]; k: number[] } {
  const on: number[] = [], ok: number[] = [];
  let j = 0;
  for (let i = 0; i < to.length; i++) {
    const w = to[i];
    while (j < from.length - 2 && from[j + 1] < w) j++;
    const t = Math.min(1, Math.max(0, (w - from[j]) / (from[j + 1] - from[j])));
    on.push(n[j] + t * (n[j + 1] - n[j])); ok.push(k[j] + t * (k[j + 1] - k[j]));
  }
  return { n: on, k: ok };
}

const flatSeeds = (wl: ArrayLike<number>) => [
  { n: Array.from(wl, () => 2.5), k: Array.from(wl, () => 1.2) },
  { n: Array.from(wl, () => 1.5), k: Array.from(wl, w => w / 250) },
];

/** KK B-spline with Drude terms, every wavelength absorbing (no transparent region). */
export function kkAbsorbing(P: Problem, start: { n: ArrayLike<number>; k: ArrayLike<number> }, d: number, dE: number, o: { shouldStop?: () => boolean; fixedD?: boolean; dBounds?: [number, number] | null } = {}): KkRun {
  return runKkSpline(P, { n: start.n, k: start.k, d }, dE, P.wl[P.wl.length - 1] + 1, { shouldStop: o.shouldStop, absorbing: true, ...(o.fixedD ? { fixedD: d } : { dBounds: o.dBounds ?? null }) });
}

interface ScanPoint { d: number; run: KkRun }

/** Scanning machinery shared by the free-thickness scan and the fixed-thickness fit. */
export class AbsorbingFitter {
  readonly sub: Problem;
  readonly step: number;
  constructor(readonly P: Problem, readonly opt: AutofitOptions, readonly hooks: ScanHooks = {}) {
    const nw = P.wl.length;
    this.step = nw >= 100 ? SCAN_SUBSAMPLE : 1;
    if (this.step === 1) this.sub = P;
    else {
      const keep = new Set<number>();
      P.wl.forEach((w, i) => { if (i % this.step === 0) keep.add(w); });
      this.sub = new Problem(P.source.filter(p => keep.has(p.wavelengthNm)), opt);
    }
  }
  stop(): void { if (this.hooks.shouldStop?.()) throw new Stopped(); }

  /** Best of several starts at one fixed thickness (subsampled wavelengths, 0.1 eV). */
  fitSub(d: number, starts: { n: ArrayLike<number>; k: ArrayLike<number> }[]): KkRun | null {
    let best: KkRun | null = null;
    for (const s of starts) {
      this.stop();
      try {
        const q = kkAbsorbing(this.sub, s, d, SCAN_NODE_EV, { shouldStop: this.hooks.shouldStop, fixedD: true });
        if (!best || q.mse < best.mse) best = q;
      } catch (e) { if (e instanceof LsqStopped || e instanceof Stopped) throw e; }
    }
    return best;
  }

  /** Full-wavelength refit of a subsampled solution: node spacings 0.05, 0.07, 0.1 eV (the user's spacing if given), lowest MSE. */
  final(from: ScanPoint, o: { fixed: boolean; bounds: [number, number] | null }): { best: KkRun; tried: KkRun[] } {
    const start = resampleNk(this.sub.wl, from.run.n, from.run.k, this.P.wl);
    const spacings = this.opt.nodeSpacingEv ? [this.opt.nodeSpacingEv] : [...FINAL_NODE_EV];
    const tried: KkRun[] = [];
    for (const dE of spacings) {
      this.stop();
      const lo = Math.max(from.d * (1 - FINAL_D_REL), o.bounds?.[0] ?? 0), hi = Math.min(from.d * (1 + FINAL_D_REL), o.bounds?.[1] ?? Infinity);
      tried.push(kkAbsorbing(this.P, start, from.d, dE, { shouldStop: this.hooks.shouldStop, fixedD: o.fixed, dBounds: lo <= hi ? [lo, hi] : [from.d, from.d] }));
    }
    return { best: tried.reduce((a, b) => (b.mse < a.mse ? b : a)), tried };
  }

  /** Fixed thickness on every wavelength: coarse fit from flat starts, then the full-wavelength refit at that thickness. */
  fitFixed(d: number): { best: KkRun; tried: KkRun[] } {
    const run = this.fitSub(d, flatSeeds(this.sub.wl));
    if (!run) throw new Error(`膜厚 ${d} nm 的 KK B-spline 擬合失敗。`);
    return this.final({ d, run }, { fixed: true, bounds: null });
  }
}

export interface ScanContext { t0: number; notes: string[] }

/** The whole scan; returns a complete auto-fit result (model 自動) of the best thickness. */
export function runAbsorbingScan(P: Problem, opt: AutofitOptions, hooks: ScanHooks, ctx: ScanContext): AutofitResult {
  const progress = (stage: string, fraction: number) => hooks.onProgress?.({ stage, fraction });
  const F = new AbsorbingFitter(P, opt, hooks);
  const userRange = opt.thicknessBoundsNm ?? null;
  const [lo, hi] = userRange ?? SCAN_DEFAULT_RANGE_NM;
  const ds = scanGrid(lo, hi), N = ds.length, pts: ScanPoint[] = [];
  const insert = (p: ScanPoint) => { const i = pts.findIndex(q => q.d > p.d); if (i < 0) pts.push(p); else pts.splice(i, 0, p); };
  const seeds = flatSeeds(F.sub.wl);

  // ── 1. thin → thick, then thick → thin ──
  const forward: (ScanPoint | null)[] = [];
  let prev: ScanPoint | null = null;
  ds.forEach((d, i) => {
    progress(`膜厚掃描：${d.toFixed(1)} nm（${i + 1}／${N}，由薄到厚）`, 0.03 + 0.4 * i / N);
    const run = F.fitSub(d, prev ? [...seeds, prev.run] : seeds);
    const p = run ? { d, run } : null;
    forward.push(p); if (p) prev = p;
  });
  let back: ScanPoint | null = null;
  for (let i = N - 1; i >= 0; i--) {
    progress(`膜厚掃描：${ds[i].toFixed(1)} nm（${N - i}／${N}，由厚到薄）`, 0.43 + 0.22 * (N - 1 - i) / N);
    let cur = forward[i];
    if (back) { const run = F.fitSub(ds[i], [back.run]); if (run && (!cur || run.mse < cur.run.mse)) cur = { d: ds[i], run }; }
    if (cur) { insert(cur); back = cur; }
  }
  if (!pts.length) throw new Error('膜厚掃描：每個膜厚的擬合都失敗。');

  // ── 2. finer thickness grid around the lowest MSE ──
  const best = () => pts.reduce((a, b) => (b.run.mse < a.run.mse ? b : a));
  const refine = (count: number, label: string, f0: number, f1: number) => {
    const i = pts.indexOf(best()), a = pts[Math.max(0, i - 1)].d, b = pts[Math.min(pts.length - 1, i + 1)].d;
    if (!(b - a > 1e-3 * Math.max(a, 1))) return;
    for (let j = 1; j <= count; j++) {
      const d = a + (b - a) * j / (count + 1);
      if (pts.some(q => Math.abs(q.d - d) < 1e-6 * Math.max(1, d))) continue;
      progress(`膜厚掃描：${d.toFixed(2)} nm（${label}）`, f0 + (f1 - f0) * j / count);
      const near = [...pts].sort((p, q) => Math.abs(p.d - d) - Math.abs(q.d - d)).slice(0, 2).map(q => q.run);
      const run = F.fitSub(d, near);
      if (run) insert({ d, run });
    }
  };
  refine(5, '細化', 0.65, 0.78);
  refine(3, '再細化', 0.78, 0.84);

  // ── 3. all wavelengths ──
  const top = best();
  progress(`全部波長重算（${top.d.toFixed(2)} nm）`, 0.86);
  // the thickness stays at the best scanned one (a refit that also moves the thickness drifts along a flat valley and ends on its edge)
  const { best: r, tried } = F.final(top, { fixed: true, bounds: userRange });

  const curve = pts.map(p => ({ thicknessNm: p.d, mse: p.run.mse }));
  const minMse = Math.min(...curve.map(c => c.mse));
  const scan: ThicknessScan = {
    rangeNm: [lo, hi], rangeSource: userRange ? 'user' : 'default', curve, minMse, bestNm: top.d,
    intervals: goodIntervals(curve), goodRatio: SCAN_GOOD_RATIO, adoptedNm: r.d, subsample: F.step, nodeSpacingEv: SCAN_NODE_EV,
  };

  // ── result ──
  const calc = new Float64Array(3);
  const points = P.source.map((p, o) => {
    const w = P.obsW[o];
    P.point(o, r.n[w], r.k[w], r.d, calc, 0);
    const m = psiDeltaFromNcs(calc[0], calc[1], calc[2]);
    let dc = m.delta;
    while (dc - p.deltaDeg > 180) dc -= 360;
    while (p.deltaDeg - dc > 180) dc += 360;
    return { wavelengthNm: p.wavelengthNm, aoiDeg: p.aoiDeg, psiExp: p.psiDeg, deltaExp: p.deltaDeg, psiCalc: m.psi, deltaCalc: dc };
  });
  const wMin = P.wl[0], wMax = P.wl[P.wl.length - 1];
  const kkc = kkDeviation(P.E, r.n, r.k);
  const warnings: AutofitWarning[] = [];
  if (r.mse > POOR_MSE) warnings.push({ code: 'mse', message: `擬合不佳（MSE ${r.mse.toFixed(1)}），結果不可直接使用。` });
  // an amplitude that is zero (IR pole) is a natural limit, not a sign that the true value lies outside
  for (const b of r.atBounds.filter(q => !(q.name === 'IR 極點振幅' && q.side === 'lower'))) warnings.push({ code: 'bound', message: `KK B-spline 的「${b.name}」停在${b.side === 'lower' ? '下限' : '上限'}，實際值可能在範圍外。` });
  const notes = [...ctx.notes, SCAN_NOTE];
  notes.push(`膜厚掃描範圍 ${lo.toFixed(1)}–${hi.toFixed(1)} nm（${userRange ? '使用該層填的範圍' : '沒有填範圍，用預設範圍'}），共 ${curve.length} 個膜厚；每個膜厚固定、所有波長的 n、k 放開，用 KK 一致的 B-spline（另加 Drude 項）擬合；掃描時每 ${F.step} 個波長取 1 個、節點 ${SCAN_NODE_EV} eV；最後用全部波長重算，節點 ${tried.map(t => t.dE).join('、')} eV，取 MSE 最低的 ${r.dE} eV${opt.nodeSpacingEv ? '（你指定）' : ''}。`);
  notes.push(`MSE ≤ 最低值 ${SCAN_GOOD_RATIO} 倍（${(SCAN_GOOD_RATIO * minMse).toFixed(2)}）的膜厚區間：${scan.intervals.map(v => `${v.loNm.toFixed(1)}–${v.hiNm.toFixed(1)} nm`).join('、')}。`);
  if (opt.fitAoiShift) notes.push('膜厚掃描時沒有擬合 入射角偏移（Angle Offset）。');
  notes.push(EQUIVALENT_NK_NOTE);
  progress('完成', 1);
  return {
    thicknessNm: r.d, thicknessUndetermined: !userRange, thicknessFixed: false, mse: r.mse, aoiShiftDeg: 0,
    wavelengthNm: Array.from(P.wl), n: r.n, k: r.k, peaks: findPeaksFn(r.kAt, wMin, wMax), points, nodes: r.nodes,
    candidates: tried.map(t => ({ thicknessNm: t.d, mse: t.mse, kkDev: 0, peakK: Math.max(0, ...t.k), source: `全部波長，節點 ${t.dE} eV` })),
    kk: { maxDevN: kkc.maxDevN, rmsDevN: kkc.rmsDevN, consistent: true, checked: kkc.checked }, maxJumpN: 0,
    warnings, notes, seconds: (Date.now() - ctx.t0) / 1000, options: opt, model: 'bspline', fullBandAbsorbing: true, scan,
    settings: { windowNm: 0, nodeSpacingEv: r.dE },
  };
}
