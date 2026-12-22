/**
 * Film types other than SEA's dispersion-law list. Convention as everywhere on this page: N = n + ik, ε = N².
 *
 *  Cauchy (Semilab SAM/SEA basic training, slide 52)
 *      n = A + B/λ² + C/λ⁴,  k = D + E/λ² + F/λ⁴      λ in µm  (λ unit µm: chosen here, NOT checked against SEA)
 *
 *  Cauchy + absorption peak (same slide, one peak)
 *      εr = Ap·λ²·(λ² − λ0²) / [(λ² − λ0²)² + γ²·λ²]
 *      εi = Ap·λ³·γ        / [(λ² − λ0²)² + γ²·λ²]          λ, λ0, γ in nm
 *      ε  = (n + ik)² + εr + i·εi  with n, k of the Cauchy part  (adding in ε is an INFERENCE: the slide prints both parts, not how
 *      they combine). Equivalent to a Lorentz oscillator f = Ap, E0 = hc/λ0, Γ = γ·hc/λ0².
 *
 *  Sellmeier (not on the slide: general formula, NOT checked against SEA)
 *      n² = A + Σ Bi·λ² / (λ² − λi²),  k = 0,  1–3 terms, λ and λi in nm. n² ≤ 0 or λ = λi is an error (never NaN).
 *
 *  EMA (slide 52, two n/k materials, complex N)
 *      L = V·(N1² − 1)/(N1² + 2) + (1 − V)·(N2² − 1)/(N2² + 2),  N_eff² = (1 + 2L)/(1 − L);  V = fraction of material 1.
 *      Materials: air or an imported n/k table (linear interpolation, no extrapolation). A missing table is an error, never a default.
 *      This is the Lorentz–Lorenz mixing rule of the slide, NOT the Bruggeman EMA CompleteEASE usually uses.
 *
 *  k < 0 (only possible from the Cauchy k terms) is computed as 0; negativeKRanges() reports where.
 */
import { epsilonToNk } from './dispersion';
import { nkTableAt } from './nkTable';
import { EmaMaterial, EmaMaterials, FilmParams, ParamBlock, ParamSpec, PhaseType } from './types';

export class FilmError extends Error { constructor(message: string) { super(message); this.name = 'FilmError'; } }

export const CAUCHY_SPECS: ParamSpec[] = [
  { key: 'A', label: 'A', unit: '' }, { key: 'B', label: 'B', unit: 'µm²' }, { key: 'C', label: 'C', unit: 'µm⁴' },
  { key: 'D', label: 'D', unit: '' }, { key: 'E', label: 'E', unit: 'µm²' }, { key: 'F', label: 'F', unit: 'µm⁴' },
];
export const PEAK_SPECS: ParamSpec[] = [{ key: 'Ap', label: 'Ap', unit: '' }, { key: 'L0', label: 'λ0', unit: 'nm' }, { key: 'G', label: 'γ', unit: 'nm' }];
export const SELLMEIER_MAX_TERMS = 3;
export function sellmeierSpecs(terms: number): ParamSpec[] {
  const out: ParamSpec[] = [{ key: 'A', label: 'A', unit: '' }];
  for (let i = 1; i <= Math.min(Math.max(1, Math.round(terms)), SELLMEIER_MAX_TERMS); i++) out.push({ key: `B${i}`, label: `B${i}`, unit: '' }, { key: `L${i}`, label: `λ${i}`, unit: 'nm' });
  return out;
}
export const EMA_SPECS: ParamSpec[] = [{ key: 'V', label: 'V', unit: '' }];

const block = (values: Record<string, number>): ParamBlock => ({ values, fit: Object.fromEntries(Object.keys(values).map(k => [k, false])) });

/** Starting values (task card): Cauchy A=1.5, B=0.005, rest 0; peak Ap=0.01, λ0=270, γ=30; Sellmeier A=1, B1=1.1, λ1=90; EMA V=0.5. */
export function defaultFilm(): FilmParams {
  return {
    cauchy: block({ A: 1.5, B: 0.005, C: 0, D: 0, E: 0, F: 0 }),
    peak: block({ Ap: 0.01, L0: 270, G: 30 }),
    sellmeier: { ...block({ A: 1, B1: 1.1, L1: 90, B2: 0, L2: 150, B3: 0, L3: 10000 }), terms: 1 },
    ema: block({ V: 0.5 }),
  };
}
export const defaultEma = (): EmaMaterials => ({ m1: { kind: 'air' }, m2: { kind: 'nk', nk: null } });

/** Fills what an old save (or a hand-edited file) lacks, keeping every value that is there and finite. Never throws. */
export function normalizeFilm(f: unknown): FilmParams {
  const d = defaultFilm(), src = (f ?? {}) as Partial<FilmParams>;
  const fix = (def: ParamBlock, b: Partial<ParamBlock> | undefined): ParamBlock => ({
    values: Object.fromEntries(Object.keys(def.values).map(k => [k, Number.isFinite(b?.values?.[k]) ? b!.values![k] : def.values[k]])),
    fit: Object.fromEntries(Object.keys(def.values).map(k => [k, typeof b?.fit?.[k] === 'boolean' ? b!.fit![k] : false])),
  });
  const terms = Number(src.sellmeier?.terms);
  return {
    cauchy: fix(d.cauchy, src.cauchy), peak: fix(d.peak, src.peak), ema: fix(d.ema, src.ema),
    sellmeier: { ...fix(d.sellmeier, src.sellmeier), terms: Number.isInteger(terms) && terms >= 1 && terms <= SELLMEIER_MAX_TERMS ? terms : 1 },
  };
}
export function normalizeEma(e: unknown): EmaMaterials {
  const ok = (m: unknown): EmaMaterial | null => {
    const q = m as EmaMaterial | null;
    if (q?.kind === 'air') return { kind: 'air' };
    if (q?.kind === 'nk') return { kind: 'nk', nk: q.nk && Array.isArray(q.nk.wavelengthNm) ? q.nk : null };
    return null;
  };
  const src = (e ?? {}) as Partial<EmaMaterials>, d = defaultEma();
  return { m1: ok(src.m1) ?? d.m1, m2: ok(src.m2) ?? d.m2 };
}

export const FILM_TYPE_LABEL: Record<PhaseType, string> = {
  dispersion: '色散公式清單（Tauc-Lorentz／Lorentz／Drude＋Eps_inf）', nkfile: 'n/k 檔',
  cauchy: 'Cauchy', cauchyPeak: 'Cauchy＋吸收峰', sellmeier: 'Sellmeier', ema: 'EMA（兩份 n/k 混合）',
};
/** Short honest notes shown next to each film type. */
export const FILM_TYPE_NOTE: Partial<Record<PhaseType, string>> = {
  cauchy: 'λ 單位採 µm，未與 SEA 核對。',
  cauchyPeak: 'λ 單位：Cauchy 採 µm（未與 SEA 核對），λ0、γ 為 nm；吸收峰以 ε 相加，為推論。',
  sellmeier: '通用公式，未與 SEA 核對。',
  ema: '兩份 n/k 以 Lorentz–Lorenz 式混合，與 CompleteEASE 常用的 Bruggeman 不同。',
};

/** Parameter specs (in display order) of the film type's blocks. */
export function filmBlocks(type: PhaseType, film: FilmParams): { name: 'cauchy' | 'peak' | 'sellmeier' | 'ema'; title: string; specs: ParamSpec[] }[] {
  switch (type) {
    case 'cauchy': return [{ name: 'cauchy', title: 'Cauchy', specs: CAUCHY_SPECS }];
    case 'cauchyPeak': return [{ name: 'cauchy', title: 'Cauchy', specs: CAUCHY_SPECS }, { name: 'peak', title: '吸收峰', specs: PEAK_SPECS }];
    case 'sellmeier': return [{ name: 'sellmeier', title: 'Sellmeier', specs: sellmeierSpecs(film.sellmeier.terms) }];
    case 'ema': return [{ name: 'ema', title: 'EMA', specs: EMA_SPECS }];
    default: return [];
  }
}

// ───────────── formulas ─────────────
/** Cauchy n and the raw (possibly negative) k. */
export function cauchyRaw(v: Record<string, number>, wavelengthNm: number): { n: number; k: number } {
  const l2 = (wavelengthNm / 1000) ** 2, l4 = l2 * l2;
  return { n: v.A + v.B / l2 + v.C / l4, k: v.D + v.E / l2 + v.F / l4 };
}

/** Absorption-peak ε (λ, λ0, γ in nm). */
export function peakEpsilon(v: Record<string, number>, wavelengthNm: number): { e1: number; e2: number } {
  const l = wavelengthNm, l2 = l * l, d = l2 - v.L0 * v.L0, den = d * d + v.G * v.G * l2;
  if (!(den > 0)) return { e1: 0, e2: 0 };
  return { e1: v.Ap * l2 * d / den, e2: v.Ap * l2 * l * v.G / den };
}

/** Sellmeier n² (throws FilmError at a pole or when n² ≤ 0). */
export function sellmeierN2(v: Record<string, number>, terms: number, wavelengthNm: number): number {
  const l2 = wavelengthNm * wavelengthNm;
  let n2 = v.A;
  for (let i = 1; i <= Math.min(Math.max(1, Math.round(terms)), SELLMEIER_MAX_TERMS); i++) {
    const li = v[`L${i}`], d = l2 - li * li;
    if (Math.abs(wavelengthNm - Math.abs(li)) < 1e-6 || d === 0) throw new FilmError(`Sellmeier：λ = ${fmt(wavelengthNm)} nm 等於 λ${i}，公式發散，無法計算。請調整 λ${i} 或擬合波長範圍。`);
    n2 += v[`B${i}`] * l2 / d;
  }
  if (!Number.isFinite(n2)) throw new FilmError(`Sellmeier：λ = ${fmt(wavelengthNm)} nm 的 n² 不是有限數值，請檢查參數。`);
  if (n2 <= 0) throw new FilmError(`Sellmeier：λ = ${fmt(wavelengthNm)} nm 時 n² = ${fmt(n2)} ≤ 0，無法計算 n。請調整參數（λi 太靠近資料波長或 Bi 太大）。`);
  return n2;
}

function fmt(v: number): string { return String(Number(v.toPrecision(6))); }

/** n, k of one EMA constituent at λ (throws FilmError when not imported / out of the table's range). */
export function emaMaterialNk(m: EmaMaterial, which: 1 | 2, wavelengthNm: number): { n: number; k: number } {
  if (m.kind === 'air') return { n: 1, k: 0 };
  if (!m.nk) throw new FilmError(`EMA 材料 ${which} 尚未匯入 n/k 檔：請在「調整模型」匯入，或改選空氣。不會用預設值代替。`);
  try { return nkTableAt(m.nk, wavelengthNm); } catch (e) { throw new FilmError(`EMA 材料 ${which}：${e instanceof Error ? e.message : String(e)}`); }
}

/** EMA ε from the two constituents' n, k and the volume fraction V of material 1. */
export function emaEpsilon(V: number, a: { n: number; k: number }, b: { n: number; k: number }): { e1: number; e2: number } {
  // complex helpers on [re, im]
  const sq = (n: number, k: number): [number, number] => [n * n - k * k, 2 * n * k];
  const div = (p: [number, number], q: [number, number]): [number, number] => {
    const d = q[0] * q[0] + q[1] * q[1];
    if (!(d > 0)) throw new FilmError('EMA：分母為 0（N² = −2 或 L = 1），無法計算。');
    return [(p[0] * q[0] + p[1] * q[1]) / d, (p[1] * q[0] - p[0] * q[1]) / d];
  };
  const lorenz = (e: [number, number]) => div([e[0] - 1, e[1]], [e[0] + 2, e[1]]);
  const l1 = lorenz(sq(a.n, a.k)), l2 = lorenz(sq(b.n, b.k));
  const L: [number, number] = [V * l1[0] + (1 - V) * l2[0], V * l1[1] + (1 - V) * l2[1]];
  const e = div([1 + 2 * L[0], 2 * L[1]], [1 - L[0], -L[1]]);
  return { e1: e[0], e2: e[1] };
}

/**
 * n, k of a film type at λ. `ema` must be given for type 'ema'; `emaNk` (precomputed constituents) may replace the table lookups.
 * Throws FilmError for the errors above; never returns NaN.
 */
export function filmNk(type: PhaseType, film: FilmParams, wavelengthNm: number, ema?: EmaMaterials, emaNk?: { a: { n: number; k: number }; b: { n: number; k: number } }): { n: number; k: number } {
  let out: { n: number; k: number };
  switch (type) {
    case 'cauchy': { const r = cauchyRaw(film.cauchy.values, wavelengthNm); out = { n: r.n, k: Math.max(0, r.k) }; break; }
    case 'cauchyPeak': {
      const r = cauchyRaw(film.cauchy.values, wavelengthNm), k = Math.max(0, r.k), p = peakEpsilon(film.peak.values, wavelengthNm);
      out = epsilonToNk(r.n * r.n - k * k + p.e1, 2 * r.n * k + p.e2);
      break;
    }
    case 'sellmeier': out = { n: Math.sqrt(sellmeierN2(film.sellmeier.values, film.sellmeier.terms, wavelengthNm)), k: 0 }; break;
    case 'ema': {
      const m = ema ?? defaultEma();
      const a = emaNk?.a ?? emaMaterialNk(m.m1, 1, wavelengthNm), b = emaNk?.b ?? emaMaterialNk(m.m2, 2, wavelengthNm);
      const e = emaEpsilon(film.ema.values.V, a, b);
      out = epsilonToNk(e.e1, e.e2);
      break;
    }
    default: throw new FilmError(`不是膜的類型：${type}`);
  }
  if (!Number.isFinite(out.n) || !Number.isFinite(out.k)) throw new FilmError(`${type} 在 λ = ${fmt(wavelengthNm)} nm 算出非有限的 n、k，請檢查參數。`);
  return out;
}

/** Wavelength ranges (from the given list, ascending) where the Cauchy k terms are negative and k is computed as 0. */
export function negativeKRanges(type: PhaseType, film: FilmParams | undefined, wavelengthsNm: readonly number[]): [number, number][] {
  if (!film || (type !== 'cauchy' && type !== 'cauchyPeak')) return [];
  const out: [number, number][] = [];
  let start: number | null = null, last = 0;
  for (const w of [...wavelengthsNm].sort((a, b) => a - b)) {
    const neg = cauchyRaw(film.cauchy.values, w).k < 0;
    if (neg && start === null) start = w;
    if (!neg && start !== null) { out.push([start, last]); start = null; }
    last = w;
  }
  if (start !== null) out.push([start, last]);
  return out;
}

export function negativeKWarning(ranges: [number, number][]): string | null {
  if (!ranges.length) return null;
  return `Cauchy 的 k = D + E/λ² + F/λ⁴ 在 ${ranges.map(([a, b]) => (a === b ? `${a.toFixed(1)}` : `${a.toFixed(1)}–${b.toFixed(1)}`)).join('、')} nm 小於 0，這些波長以 k = 0 計算。`;
}
