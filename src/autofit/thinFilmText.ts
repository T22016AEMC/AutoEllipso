/** Words of an ultra-thin film result (result row, detail, summary). No statistical ±: the range for n ∓ 0.1 is given. */
import type { BlankBaseInfo, ThinFilmInfo, ThinFilmNSource } from './types';

export const THIN_N_SOURCE_LABEL: Record<ThinFilmNSource, string> = { user: '使用者輸入', file: '厚膜 n/k 檔', assumed: '假設值' };
export const THIN_ASSUMED_NOTE = 'n 為假設值';
export const THIN_OXIDE_NOTE = '膜下氧化層若與空白片差 0.1 nm，膜厚約差 0.1 nm。';
const nText = (v: number) => (Math.abs(v * 100 - Math.round(v * 100)) < 1e-6 ? v.toFixed(2) : v.toFixed(3));

/** The range as 「n = a～b 時為 A～B nm」, thinner end first with its own n; a failed end is said, never left out. */
export function thinRangeText(t: ThinFilmInfo): string {
  const [a, b] = t.range;
  const note = t.range.filter(r => r.note && r.thicknessNm !== null).map(r => `n = ${nText(r.n)} 的膜厚${r.note}`);
  const tail = note.length ? `（${note.join('、')}）` : '';
  if (a.thicknessNm !== null && b.thicknessNm !== null) {
    const [lo, hi] = a.thicknessNm <= b.thicknessNm ? [a, b] : [b, a];
    return `n = ${nText(lo.n)}～${nText(hi.n)} 時為 ${lo.thicknessNm!.toFixed(2)}～${hi.thicknessNm!.toFixed(2)} nm${tail}`;
  }
  return t.range.map(r => (r.thicknessNm === null ? `n = ${nText(r.n)} 的膜厚算不出來：${r.note}` : `n = ${nText(r.n)} 時為 ${r.thicknessNm.toFixed(2)} nm`)).join('；') + tail;
}

/** 空白片校正 in one line (result row, summary). */
export function blankBaseLine(b: BlankBaseInfo): string {
  return `空白片「${b.name}」：SiO2 ${b.oxideNm.toFixed(3)} nm、界面層 ${b.interfaceNm.toFixed(3)} nm、入射角偏移 ${b.aoiShiftDeg.toFixed(3)}°、MSE ${b.mse.toFixed(2)}；已扣除空白片殘差`;
}

export function thinResultLine(thicknessNm: number, t: ThinFilmInfo): string {
  return `膜厚 ${thicknessNm.toFixed(2)} nm（n = ${nText(t.n)} 時）；${thinRangeText(t)}${t.nSource === 'assumed' ? `；${THIN_ASSUMED_NOTE}` : ''}`;
}

export function thinSummaryLines(thicknessNm: number, t: ThinFilmInfo): string[] {
  const b = t.blank;
  return [
    '超薄膜模式（固定 n，只求膜厚；不附統計 ±）',
    `  參考波長：${t.refNm} nm`,
    `  n：${nText(t.n)}（來源：${THIN_N_SOURCE_LABEL[t.nSource]}${t.nSource === 'file' && t.nSourceName ? `「${t.nSourceName}」` : ''}${t.nSource === 'assumed' ? `；${THIN_ASSUMED_NOTE}` : ''}）`,
    `  ${thinResultLine(thicknessNm, t)}`,
    `  k = 0 起始波長：${t.kZeroAboveNm ? `${t.kZeroAboveNm} nm（設定值，不是量測結果）` : '不限制'}；參考波長的 k = ${t.kRef.toFixed(4)}`,
    b ? `  空白片：「${b.name}」；SiO2 ${b.oxideNm.toFixed(3)} nm、界面層 ${b.interfaceNm.toFixed(3)} nm、入射角偏移 ${b.aoiShiftDeg.toFixed(3)}°、MSE ${b.mse.toFixed(2)}` : '  空白片：未使用',
    `  扣除空白片殘差：${t.subtracted ? '是' : '否'}`,
    `  膜的入射角偏移：${t.aoiShiftDeg.toFixed(3)}°`,
    ...(b ? [`  ${THIN_OXIDE_NOTE}`] : []),
  ];
}
