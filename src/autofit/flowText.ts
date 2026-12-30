/**
 * Words of the auto page's result about the flow Cauchy → B-Spline → Gen-Osc → Final Fit: the steps that were really done (from the
 * numbers already in the result; nothing is fitted for this) and the two reminders that depend on the model the user chose.
 */
import { stackModelLabel } from './layerModels';
import { OSC_LABEL } from './dispersion';
import type { AutofitResult, ModelKey, OscKindName } from './types';

export interface FlowStep {
  label: string;
  /** Thickness of the step (one number per layer); absent: the step has none (Gen-Osc matches ε of the B-Spline, it has no Ψ/Δ MSE of its own). */
  thicknessNm?: number[];
  mse?: number;
}

const oscLabel = (k: OscKindName) => OSC_LABEL[k];

/** The steps that were done, in order. Only steps that exist for the model are listed (Cauchy, known n/k, a formula: one or two). */
export function flowSteps(r: AutofitResult): FlowStep[] {
  if (r.blankBase) { const { blankBase: b, ...rest } = r; return [{ label: '空白片基材', mse: b.mse }, ...flowSteps(rest)]; }
  const out: FlowStep[] = [];
  const final: FlowStep = { label: 'Final Fit', thicknessNm: [r.thicknessNm], mse: r.mse };
  const plainStart = !!r.cauchy && !r.scan && !r.fullBandAbsorbing;
  if (r.thinFilm) return [...(r.thinFilm.blank ? [{ label: '空白片基材', mse: r.thinFilm.blank.mse }] : []), { label: '超薄膜（固定 n，求膜厚）', thicknessNm: [r.thicknessNm], mse: r.mse }];
  if (r.genosc) {
    const g = r.genosc;
    if (plainStart) out.push({ label: 'Cauchy（起始值）', thicknessNm: [r.cauchy!.thicknessNm], mse: r.cauchy!.mse });
    out.push({ label: r.scan || r.fullBandAbsorbing ? 'B-Spline（KK，整段吸收）' : 'B-Spline', thicknessNm: [g.bspline.thicknessNm], mse: g.bspline.mse });
    out.push({ label: `Gen-Osc（${g.count} 個 ${oscLabel(g.kind)}${g.auto ? '，個數自動' : ''}）` });
    out.push(final);
    return out;
  }
  if (r.model === 'cauchy') return [{ label: 'Cauchy', thicknessNm: [r.thicknessNm], mse: r.mse }];
  if (r.stack) {
    const st = r.stack, layers = st.solutions[0].layers, multi = layers.length > 1;
    const fin: FlowStep = { label: 'Final Fit', thicknessNm: layers.map(l => l.thicknessNm), mse: st.solutions[0].mse };
    if (st.oscLayer) {
      const o = st.oscLayer;
      if (r.flowStart) out.push({ label: multi ? '多層擬合（各層的起點）' : 'B-Spline', ...r.flowStart });
      out.push({ label: `Gen-Osc（第 ${o.layer + 1} 層 ${o.count} 個 ${oscLabel(o.kind)}${o.auto ? '，個數自動' : ''}）` });
      out.push(fin);
      return out;
    }
    if (!multi && r.flowStart) out.push({ label: 'B-Spline', ...r.flowStart });
    const m = layers[0].model;
    out.push({ label: multi ? '多層擬合（多組起點）' : m === 'nk' ? '已知 n/k（只擬合膜厚）' : `${m ? stackModelLabel(m) : '擬合'} 擬合`, thicknessNm: fin.thicknessNm, mse: fin.mse });
    return out;
  }
  // B-Spline (plain, KK, thickness scan; with or without the roughness layer)
  if (r.scan) return [{ label: 'B-Spline（KK，膜厚掃描）', thicknessNm: [r.thicknessNm], mse: r.mse }];
  if (plainStart) out.push({ label: 'Cauchy（起始值）', thicknessNm: [r.cauchy!.thicknessNm], mse: r.cauchy!.mse });
  const tail = [r.kkSpline ? '（KK）' : '', r.mixed?.surface ? '＋粗糙層' : '', r.longwave?.adopted ? '（不假設長波透明）' : ''].join('');
  out.push({ label: `B-Spline${tail}`, thicknessNm: [r.thicknessNm], mse: r.mse });
  return out;
}

/** 「1 Cauchy（起始值）｜2 B-Spline｜3 Gen-Osc（10 個 Gaussian）｜4 Final Fit」 */
export const flowLine = (steps: FlowStep[]): string => steps.map((s, i) => `${i + 1} ${s.label}`).join('｜');

/** The result is the B-Spline one: no oscillator fit was done. */
export const isBsplineResult = (r: AutofitResult): boolean => !r.thinFilm && !r.genosc && !r.stack && r.model !== 'cauchy' && r.model !== 'genosc';
export const BSPLINE_ONLY_NOTE = '這是 B-Spline 結果，還沒做振子擬合。要完成擬合，請選 Gaussian、Lorentz 或 Tauc-Lorentz。';
export const OSC_MSE_HIGH_NOTE = '這個模型的 MSE 偏高，可以換另一種振子模型比較。';
/** MSE of an oscillator model more than this times the B-Spline's. */
export const OSC_MSE_HIGH_RATIO = 1.5;
/** An oscillator model's result whose final MSE is above 1.5 × the B-Spline's, or above the existing 「擬合不佳」 limit (null: not the case). */
export function oscMseHighNote(r: AutofitResult): string | null {
  const poor = r.warnings.some(w => w.code === 'mse');
  const bs = r.genosc?.bspline.mse;
  if (r.genosc) return poor || (bs !== undefined && r.mse > OSC_MSE_HIGH_RATIO * bs) ? OSC_MSE_HIGH_NOTE : null;
  if (r.stack?.oscLayer) return poor ? OSC_MSE_HIGH_NOTE : null;
  return null;
}

/** The oscillator model of a result (null: it is not an oscillator model result). */
export function oscModelOf(r: AutofitResult): ModelKey | null {
  const k = r.genosc?.kind ?? r.stack?.oscLayer?.kind;
  return k === 'gaussian' || k === 'lorentz' || k === 'tauc-lorentz' ? k : null;
}
/** The current MSE is more than this times the lowest one of the comparison table. */
export const COMPARE_MSE_RATIO = 1.5;
export interface CompareRow { model: string; result: AutofitResult }
export interface CompareNote { kind: 'only' | 'higher'; text: string }
/**
 * Plain notes under the 「MSE 偏高」 reminder, only numbers and no recommendation (empty: none).
 * only: the data was tried with one oscillator model only (not repeated when the reminder is shown);
 * higher: the table has two or more rows and the shown one is above 1.5 × the lowest MSE.
 */
export function compareNotes(cur: AutofitResult, rows: readonly CompareRow[], curName: string, reminderShown: boolean): CompareNote[] {
  if (!oscModelOf(cur)) return [];
  const out: CompareNote[] = [];
  const tried = new Set(rows.filter(x => oscModelOf(x.result)).map(x => x.model));
  if (tried.size <= 1 && !reminderShown) out.push({ kind: 'only', text: `目前只試過 ${curName}。可換另一種振子模型，比較 MSE 與膜厚。` });
  if (rows.length >= 2) {
    const lo = rows.reduce((a, b) => (b.result.mse < a.result.mse ? b : a));
    if (cur.mse > COMPARE_MSE_RATIO * lo.result.mse) out.push({ kind: 'higher', text: `目前 ${curName} 的 MSE 是 ${cur.mse.toFixed(2)}；${lo.model} 是 ${lo.result.mse.toFixed(2)}。` });
  }
  return out;
}
