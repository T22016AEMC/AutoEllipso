/**
 * Result area of the auto-fit page (shared by the page): thickness, MSE, main peak, per-layer results, candidates, warnings,
 * parameter / oscillator tables, Ψ/Δ and n/k charts and the four downloads. Also the column-mapping step of the importer.
 */
import { THIN_ANGLE_NM } from '../autofit/engine';
import { useState } from 'react';
import { ChartSeries, SemilabChart } from '../semilab/SemilabChart';
import { describeColumns, PsiColumns } from '../semilab/fileImport';
import { ImportNeedsMapping } from '../autofit/importData';
import { ABSORBER_NOTE, cauchyText, efitLayerTag, nkCurve, peaksByHeight, solutionView, unusableReason, UNUSABLE_NO_SEA } from '../autofit/exports';
import { fixed } from '../autofit/numfmt';
import { LONGWAVE_BUTTON_BACK, LONGWAVE_BUTTON_FREE, longwaveAdoptedNote, longwaveInsufficientNote, longwaveKeptNote, longwaveOfferNote, longwaveSingleAngleNote } from '../autofit/longwaveText';
import { BSPLINE_ONLY_NOTE, flowLine, flowSteps, isBsplineResult, oscMseHighNote, type CompareNote } from '../autofit/flowText';
import { MODEL_LABEL, isOscModel, modelLabelIn, oscCountOf, stackModelLabel } from '../autofit/layerModels';
import { AutofitResult, OscKindName, ThicknessScan } from '../autofit/types';
import { FILL_RANGE_HINT, NO_RANGE_TAG, NO_RANGE_TOP, RANGE_DECIDES, UNDETERMINED_BY_SPECTRUM } from '../autofit/scanText';
import { onBound } from './autoBridge';
import { ANGLE_KEPT_WHY, ANGLE_NONE, ANGLE_NONE_WHY, angleState, oxideNote } from '../autofit/resultNotes';
import { blankBaseLine, thinResultLine } from '../autofit/thinFilmText';
import { uncParam, uncRough, uncThickness, type Uncertainty } from '../autofit/uncertainty';
import { pmSuffix, UncertaintyNotes, valueWithPm } from '../components/UncertaintyBits';
import { angleColor } from './anglePalette';
import { ThicknessScanChart } from './ThicknessScanChart';

const OSC_KIND_LABEL = { gaussian: 'Gaussian', lorentz: 'Lorentz', 'tauc-lorentz': 'Tauc-Lorentz' } as const;
const fmt = (v: number, d = 2) => (Number.isFinite(v) ? fixed(v, d) : '—');

export function ColumnMapper({ m, cols, setCols, onUse }: { m: ImportNeedsMapping; cols: PsiColumns; setCols: (c: PsiColumns) => void; onUse: () => void }) {
  const opts = Array.from({ length: m.columnCount }, (_, i) => <option key={i} value={i}>第 {i + 1} 欄{m.header[i] ? `「${m.header[i]}」` : ''}</option>);
  const sel = (label: string, v: number | null, f: (x: number | null) => void, optional = false) => (
    <label>{label} <select aria-label={label} value={v ?? ''} onChange={e => f(e.target.value === '' ? null : Number(e.target.value))}>{optional && <option value="">無</option>}{opts}</select></label>);
  return (
    <div className="sl-warnbox" style={{ fontWeight: 400, marginTop: 6 }} data-testid="af-mapping">
      <div style={{ fontWeight: 700 }}>{m.reason}</div>
      <div className="sl-scroll" style={{ maxHeight: 120, margin: '6px 0', background: '#fff' }}><table className="sl-table sl-map-table"><tbody>{m.preview.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody></table></div>
      <div className="sl-fields">
        {sel('波長／能量', cols.x, x => setCols({ ...cols, x: x ?? 0 }))}
        <label>單位 <select aria-label="單位" value={cols.unit} onChange={e => setCols({ ...cols, unit: e.target.value as PsiColumns['unit'] })}><option value="nm">nm</option><option value="um">µm</option><option value="eV">eV</option></select></label>
        {sel('Ψ', cols.psi, x => setCols({ ...cols, psi: x ?? 0 }))}
        {sel('Δ', cols.delta, x => setCols({ ...cols, delta: x ?? 0 }))}
        {sel('AOI', cols.aoi, x => setCols({ ...cols, aoi: x }), true)}
        {sel('site', cols.site, x => setCols({ ...cols, site: x }), true)}
        <button className="primary" data-testid="af-mapping-use" onClick={onUse}>使用這些欄位</button>
      </div>
      <div className="sl-muted" style={{ fontSize: 11, marginTop: 4 }}>{describeColumns(cols, m.header)}</div>
    </div>
  );
}

export interface ScanView {
  /** The scan to draw (the one of this result, or the one the user picked a thickness from). */
  scan: ThicknessScan;
  /** The thickness the user picked from the curve (this result is the fixed-thickness refit), or null. */
  pickedNm: number | null;
  busy: boolean;
  onPick: (nm: number) => void;
  onGoRange: () => void;
}

/** 「擬合參數」: read-only table of the fitted parameters, one oscillator per row; values on a limit are marked. 編輯參數 / 到手動擬合調整 sit here. */
function FitParams({ r, onEdit, toManual, stale, unc }: { r: AutofitResult; onEdit?: () => void; toManual?: ToManual; stale?: boolean; unc?: Uncertainty }) {
  const fits = (r.layerFits ?? []).filter(f => f.params.length);
  let layerNo = 0;   // the layer of the table being drawn (± is looked up by layer and parameter)
  const cell = (q: { id?: string; value: number; min: number; max: number; fit: boolean } | undefined, d = 4) => {
    if (!q) return <td />;
    const b = q.fit ? onBound(q.value, q.min, q.max) : null;
    const u = q.fit && q.id ? uncParam(unc, layerNo, q.id) : undefined;
    const txt = u?.status === 'ok' && u.pm !== undefined ? valueWithPm(u, v => fmt(v, d)) : fmt(q.value, d);
    return <td className={`${b ? 'uf-atbound' : ''}${q.fit ? '' : ' uf-notfit'}`} data-testid={u ? 'af-param-pm' : undefined} title={b ? `停在${b === 'min' ? '下限' : '上限'}` : q.fit ? undefined : '固定（不擬合）'}>{txt}{b ? (b === 'min' ? ' ↓' : ' ↑') : u?.status === 'undetermined' ? ' （無法判定）' : ''}</td>;
  };
  return (
    <div className="uf-fitparams" data-testid="af-param-tables">
      <div className="uf-fitparams-head">
        <div className="sl-step-title" style={{ margin: 0 }}>擬合參數{stale ? '（結果未更新，請重新擬合）' : ''}</div>
        <span className="uf-fitparams-actions">
          {onEdit && <button type="button" data-testid="af-edit-params" onClick={onEdit}>編輯參數</button>}
          {toManual && <button type="button" data-testid="af-to-manual" disabled={toManual.disabled} title={toManual.disabled ? toManual.reason : '把這個結果送到手動擬合頁，接著手動調整'} onClick={toManual.go}>到手動擬合調整</button>}
        </span>
      </div>
      {toManual?.disabled && <div className="sl-muted" style={{ fontSize: 11 }} data-testid="af-to-manual-why">「到手動擬合調整」不能用：{toManual.reason}</div>}
      {fits.map((f, i) => {
        layerNo = (r.layerFits ?? []).indexOf(f);
        const osc = isOscModel(f.model), kind = f.model;
        const get = (id: string) => f.params.find(q => q.id === id);
        const n = osc ? oscCountOf(kind as OscKindName, f.params) : 0;
        const tc = kind === 'tauc-lorentz';
        return (
          <details key={i} open={i === 0} className="uf-fitparams-layer">
            <summary>第 {i + 1} 層 {modelLabelIn(f.model, (r.layerFits ?? []).length > 1)}：膜厚 {thicknessLine(unc, layerNo, f.thicknessNm)} nm（範圍 {fmt(f.thicknessRange[0], 1)}–{fmt(f.thicknessRange[1], 1)}）</summary>
            {osc ? <>
              <table className="sl-table uf-fitparams-table" data-testid="af-param-common"><thead><tr><th>ε∞</th><th>UV 極點 振幅</th><th>UV 極點 能量 (eV)</th><th>IR 極點 振幅</th></tr></thead>
                <tbody><tr>{cell(get('eps_inf'))}{cell(get('uv_amp'))}{cell(get('uv_e'))}{cell(get('ir_amp'))}</tr></tbody></table>
              <table className="sl-table uf-fitparams-table" data-testid="af-osc-table"><thead><tr><th>#</th><th>振幅</th><th>中心能量 (eV)</th><th>寬度 (eV)</th>{tc && <th>Eg (eV)</th>}</tr></thead>
                <tbody>{Array.from({ length: n }, (_, j) => <tr key={j} data-testid="af-osc-row"><td>{j + 1}</td>{cell(get(`A${j + 1}`))}{cell(get(`E${j + 1}`))}{cell(get(tc ? `C${j + 1}` : `W${j + 1}`))}{tc && cell(get(`Eg${j + 1}`))}</tr>)}</tbody></table>
            </> : <table className="sl-table uf-fitparams-table"><thead><tr><th>參數</th><th>值</th><th>下限</th><th>上限</th><th>擬合</th></tr></thead>
              <tbody>{f.params.map(q => { const b = q.fit ? onBound(q.value, q.min, q.max) : null; return <tr key={q.id} data-testid="af-param-row"><td>{q.name ?? q.id}</td>{cell(q, 5)}<td>{fmt(q.min, 4)}</td><td>{fmt(q.max, 4)}</td><td>{q.fit ? '開' : '關'}{b ? `（停在${b === 'min' ? '下限' : '上限'}）` : ''}</td></tr>; })}</tbody></table>}
          </details>
        );
      })}
      <div className="sl-muted" style={{ fontSize: 11 }}>↓ ↑ ＝ 停在下限／上限，數值可能受限制；灰字＝固定、沒有擬合。</div>
    </div>
  );
}

/** 膜厚 with its ±, or the plain number when there is none. */
function thicknessLine(unc: Uncertainty | undefined, layer: number, v: number): string {
  const e = uncThickness(unc, layer);
  return e?.status === 'ok' ? valueWithPm(e, x => fmt(x, 2)) : fmt(v, 2);
}

/** Thin film fitted with a free n: the n may be wrong although the MSE is low. Words only, no result is changed. */
export function thinAngleNote(r: AutofitResult): string | null {
  const splineStart = !r.model || r.model === 'bspline' || r.model === 'genosc';
  if (!splineStart || r.stack || r.thinFilm || !(r.thicknessNm < THIN_ANGLE_NM)) return null;
  const angle = r.options.fitAoiShift || r.blankBase ? '' : '膜厚小於 20 nm，入射角的小偏差會讓 n 整條偏高或偏低，MSE 不一定看得出來。建議在「擬合設定」開啟「空白片校正」；沒有空白片時，勾選「入射角偏移（Angle Offset）」。';
  const ultra = r.thicknessNm < 10 ? '膜厚小於 10 nm，n 和膜厚會互相補償，這裡的 n 僅供參考；建議改用「超薄膜模式」。' : '';
  return angle + ultra || null;
}

export interface ToManual { disabled: boolean; reason: string; go: () => void }

export function Result({ r: full, label, onDownload, stale, sol: solProp, onSol, scanView, onEditParams, toManual, onLongwave, compare }: { r: AutofitResult; label: string; onDownload: (k: 'nk' | 'psi' | 'efitnk' | 'summary', sol: number) => void; stale?: boolean; sol?: number; onSol?: (i: number) => void; scanView?: ScanView | null; onEditParams?: () => void; toManual?: ToManual; onLongwave?: (free: boolean) => void; compare?: CompareNote[] }) {
  const st = full.stack;
  const [solLocal, setSolLocal] = useState(0);
  const sol = solProp ?? solLocal;   // AutoPage keeps the candidate so the right-hand charts follow it
  const setSol = (i: number) => { setSolLocal(i); onSol?.(i); };
  const [layerShown, setLayerShown] = useState(st?.mainLayer ?? 0);
  const r = solutionView(full, sol);
  const angles = [...new Set(r.points.map(p => p.aoiDeg))].sort((a, b) => a - b);
  const xd: [number, number] = [r.wavelengthNm[0], r.wavelengthNm[r.wavelengthNm.length - 1]];
  // one colour per angle (the same as the charts on the right); every measured dot first, then every calculated line over them
  const series = (key: 'psi' | 'delta'): ChartSeries[] => {
    const per = angles.map(a => ({ a, c: angleColor(a), pts: r.points.filter(p => p.aoiDeg === a).sort((x, y) => x.wavelengthNm - y.wavelengthNm) }));
    return [
      ...per.map(({ a, c, pts }) => ({ name: `${a}° 量測`, color: c, kind: 'points' as const, legend: 'dot' as const, x: pts.map(p => p.wavelengthNm), y: pts.map(p => (key === 'psi' ? p.psiExp : p.deltaExp)) })),
      ...per.map(({ a, c, pts }) => ({ name: `${a}° 計算`, color: c, kind: 'line' as const, x: pts.map(p => p.wavelengthNm), y: pts.map(p => (key === 'psi' ? p.psiCalc : p.deltaCalc)) })),
    ];
  };
  const unc = sol === 0 && !stale ? full.uncertainty : undefined;   // ± belongs to the best solution, and to the settings it was fitted with
  const shownLayer = st ? st.solutions[sol].layers[layerShown] : null;
  const nk = shownLayer ? { w: r.wavelengthNm, n: shownLayer.n, k: shownLayer.k } : nkCurve(r);
  const undetermined = r.thicknessUndetermined;
  const bad = unusableReason(full);
  const peaks = peaksByHeight(r.peaks);
  const go = r.genosc;
  const angle = angleState(full);
  const cand = st?.nonUnique ? '（候選）' : '';
  const noRange = !!full.scan && full.scan.rangeSource === 'default';   // absorbing film, no thickness range from the user
  const refTag = noRange ? <span className="uf-ref-tag" data-testid="af-ref-tag" style={{ display: 'inline-block', whiteSpace: 'nowrap', fontSize: 12, fontWeight: 700, color: 'var(--warn, #b45309)', marginLeft: 6 }}>（{NO_RANGE_TAG}）</span> : null;
  return (
    <section className="sl-card" style={{ marginTop: 12 }} aria-label="結果" data-testid="af-result" data-seconds={full.seconds} data-stale={stale ? "true" : undefined}>
      {isBsplineResult(full) && <div className="sl-infobox" role="note" data-testid="af-bspline-note" style={{ border: '1px solid #7dd3fc', borderRadius: 8, padding: '6px 10px', margin: '6px 0', background: '#f0f9ff', fontSize: 13 }}>ⓘ {BSPLINE_ONLY_NOTE}</div>}
      {oscMseHighNote(full) && <div className="sl-infobox" role="note" data-testid="af-osc-mse-high" style={{ border: '1px solid #7dd3fc', borderRadius: 8, padding: '6px 10px', margin: '6px 0', background: '#f0f9ff', fontSize: 13 }}>ⓘ {oscMseHighNote(full)}</div>}
      {thinAngleNote(full) && <div className="sl-infobox" role="note" data-testid="af-thin-angle" style={{ border: '1px solid #7dd3fc', borderRadius: 8, padding: '6px 10px', margin: '6px 0', background: '#f0f9ff', fontSize: 13 }}>ⓘ {thinAngleNote(full)}</div>}
      {full.blankBase && <div className="sl-muted" data-testid="af-blank-base" style={{ fontSize: 13, margin: '4px 0' }}>空白片校正：{blankBaseLine(full.blankBase)}</div>}
      {compare?.map(n => <div key={n.kind} className="sl-muted" data-testid={`af-compare-${n.kind}`} style={{ fontSize: 13, margin: '4px 0' }}>{n.text}</div>)}
      {noRange && <div className="sl-warnbox" role="alert" data-testid="af-top-range-hint" style={{ fontSize: 15 }}><b>{NO_RANGE_TOP}</b>
        {scanView && <button type="button" className="uf-linkbtn" data-testid="af-top-goto-range" style={{ marginLeft: 10 }} onClick={scanView.onGoRange}>跳到膜厚欄位</button>}</div>}
      {stale && <div className="sl-warnbox" role="alert" data-testid="af-stale">設定已改變，請重新擬合。下面是舊設定的結果，不要當成目前設定的結果。</div>}
      <div className="sl-result-head"><h2>③ 結果{label ? `：${label}` : ''}</h2>
        <div className="sl-buttons">
          <button data-testid="af-dl-nk" onClick={() => onDownload('nk', sol)}>下載 n/k</button>
          <button data-testid="af-dl-psi" onClick={() => onDownload('psi', sol)}>下載 Ψ/Δ 對照</button>
          <button data-testid="af-dl-efitnk" disabled={!!bad} aria-describedby={bad ? 'af-dl-efitnk-why' : undefined} onClick={() => onDownload('efitnk', sol)}>下載 E-FIT-NK（SEA{efitLayerTag(full) ? `，${efitLayerTag(full)!.label}` : ''}）</button>
          {bad && <span id="af-dl-efitnk-why" className="sl-muted" style={{ color: 'var(--warn)' }} data-testid="af-dl-efitnk-why">{UNUSABLE_NO_SEA[bad]}</span>}
          <button data-testid="af-dl-summary" onClick={() => onDownload('summary', sol)}>下載摘要</button>
        </div>
      </div>
      {st?.thicknessCompensation && <div className="sl-infobox" role="note" data-testid="af-absorber-note" style={{ border: '1px solid var(--warn, #f59e0b)', borderRadius: 8, padding: '6px 10px', margin: '6px 0', background: '#fffbeb', fontSize: 13 }}>ⓘ {ABSORBER_NOTE}</div>}
      {r.warnings.length > 0 && <div data-testid="af-warnings">{r.warnings.map((w, i) => <div key={i} className="sl-warnbox" role="alert" data-code={w.code}>⚠ {w.message}{w.detail && <div style={{ fontWeight: 400, fontSize: 12 }}>{w.detail}</div>}</div>)}</div>}
      {longwaveInsufficientNote(full) && <div className="sl-infobox" role="note" data-testid="af-longwave-insufficient" style={{ border: '1px solid var(--warn, #f59e0b)', borderRadius: 8, padding: '6px 10px', margin: '6px 0', background: '#fffbeb', fontSize: 13 }}>ⓘ {longwaveInsufficientNote(full)}</div>}
      {longwaveOfferNote(full) && <div className="sl-infobox" role="note" data-testid="af-longwave-offer" style={{ border: '1px solid #7dd3fc', borderRadius: 8, padding: '6px 10px', margin: '6px 0', background: '#f0f9ff', fontSize: 13 }}>ⓘ {longwaveOfferNote(full)}{onLongwave && <button type="button" data-testid="af-longwave-free" className="uf-linkbtn" style={{ marginLeft: 10 }} onClick={() => onLongwave(true)}>{LONGWAVE_BUTTON_FREE}</button>}</div>}
      {longwaveAdoptedNote(full) && <div className="sl-infobox" role="note" data-testid="af-longwave-adopted" style={{ border: '1px solid #7dd3fc', borderRadius: 8, padding: '6px 10px', margin: '6px 0', background: '#f0f9ff', fontSize: 13 }}>ⓘ {longwaveAdoptedNote(full)}{onLongwave && <button type="button" data-testid="af-longwave-back" className="uf-linkbtn" style={{ marginLeft: 10 }} onClick={() => onLongwave(false)}>{LONGWAVE_BUTTON_BACK}</button>}</div>}
      {oxideNote(full) && <div className="sl-muted" style={{ fontSize: 12, margin: '4px 0' }} data-testid="af-oxide-note">ⓘ {oxideNote(full)}</div>}
      <div className="sl-cards">
        {st ? st.solutions[sol].layers.map((l, i) => <div key={i} className="sl-stat" data-testid="af-layer-thickness"><div className="label">第 {i + 1} 層 {l.name}{l.model ? `（${stackModelLabel(l.model)}）` : l.kind === 'cauchy' ? '（透明）' : l.kind === 'absorbing' ? '（有吸收）' : '（已知 n/k）'}</div>
            <div className="value" style={st.nonUnique ? { color: 'var(--warn)' } : undefined} data-testid="af-layer-thickness-value">{thicknessLine(unc, i, l.thicknessNm)} nm{cand && <span style={{ fontSize: 12 }}>{cand}</span>}</div>
            <div className="sub">{l.fixed ? '固定' : `範圍 ${fmt(l.range.lo, 1)}–${fmt(l.range.hi, 1)} nm${l.range.user ? '（你設定的）' : ''}`}{pmSuffix(uncThickness(unc, i)) && `　${pmSuffix(uncThickness(unc, i))}`}</div>
            {l.cauchy && <div className="sub" data-testid="af-cauchy-ab">{cauchyText(l.cauchy)}</div>}</div>).concat(unc?.total ? [<div key="total" className="sl-stat" data-testid="af-total-thickness"><div className="label">總膜厚</div><div className="value">{unc.total.status === 'ok' ? valueWithPm({ value: unc.total.value, status: 'ok', pm: unc.total.pm, role: 'thickness' }, v => fmt(v, 2)) : fmt(unc.total.value, 2)} nm</div><div className="sub">{unc.total.status === 'bound' ? '停在邊界' : unc.total.status === 'undetermined' ? '無法判定' : unc.total.status === 'reference' ? '僅供參考' : '各層共變異數合成'}</div></div>] : [])
          : <div className="sl-stat" data-testid="af-thickness"><div className="label">膜厚</div>
          {undetermined && r.scan ? <><div className="value" style={{ color: 'var(--warn)', fontSize: 15 }} data-testid="af-undetermined">{UNDETERMINED_BY_SPECTRUM}</div>
              <div className="sub">目前採用 {fmt(r.thicknessNm, 2)} nm（MSE 最低的膜厚）{refTag}</div>
              <div className="sub" data-testid="af-scan-intervals">符合的區間：{r.scan.intervals.map(v => `${fmt(v.loNm, 1)}–${fmt(v.hiNm, 1)}`).join('、')} nm</div></>
            : undetermined ? <><div className="value" style={{ color: 'var(--warn)' }}>無法唯一決定，僅供參考</div><div className="sub">僅供參考</div></>
            : <><div className="value" style={bad || noRange ? { color: 'var(--warn)' } : undefined} data-testid="af-thickness-value">{thicknessLine(unc, 0, r.thicknessNm)} nm{refTag}{pmSuffix(uncThickness(unc, 0)) && <span style={{ fontSize: 12 }}>（{pmSuffix(uncThickness(unc, 0))}）</span>}</div><div className="sub">{scanView?.pickedNm != null ? <span className="uf-picked" data-testid="af-picked-tag">你從曲線選的膜厚（已固定重新擬合）</span> : r.thicknessFixed ? '使用者固定' : r.scan && r.thicknessRange ? `${RANGE_DECIDES}（${fmt(r.thicknessRange.lo, 1)}–${fmt(r.thicknessRange.hi, 1)} nm）${r.thicknessRange.atBound ? '，停在邊界' : ''}` : r.thicknessRange ? `預計範圍 ${fmt(r.thicknessRange.lo, 1)}–${fmt(r.thicknessRange.hi, 1)} nm${r.thicknessRange.atBound ? '，停在邊界' : ''}` : r.thinFilm ? '超薄膜模式（固定 n；不附統計 ±）' : `初始值（Cauchy） ${fmt(r.cauchy?.thicknessNm ?? NaN, 1)} nm`}</div>{r.thinFilm && <div className="sub" data-testid="af-thin-line" style={{ fontWeight: 600 }}>{thinResultLine(r.thicknessNm, r.thinFilm)}</div>}</>}</div>}
        {full.mixed?.surface && (() => { const e = uncRough(unc), t = full.mixed!.surface!, zero = t.thicknessNm <= t.lo + 1e-6; return <div className="sl-stat" data-testid="af-roughness"><div className="label">表面粗糙層</div><div className="value" data-testid="af-roughness-value">{e?.status === 'ok' && e.pm !== undefined ? valueWithPm(e, v => fmt(v, 2)) : fmt(t.thicknessNm, 2)} nm{zero ? '（停在邊界）' : ''}</div><div className="sub">不計入膜厚；最上層材料與 50% 空氣的 EMA，範圍 {fmt(t.lo, 0)}–{fmt(t.hi, 0)} nm</div></div>; })()}
        {full.roughFit && <div className="sl-stat" data-testid="af-rough-compare"><div className="label">粗糙層比較</div><div className="sub">有粗糙層 MSE {fmt(full.roughFit.mse, 2)}；沒有粗糙層 MSE {fmt(full.roughFit.mseWithout, 2)}</div><div className="sub">採用有粗糙層的結果（沒有粗糙層時膜厚 {fmt(full.roughFit.thicknessWithoutNm, 2)} nm）</div></div>}
        <div className="sl-stat" data-testid="af-mse"><div className="label">MSE（手冊定義）</div><div className="value">{fmt(r.mse, 3)}</div><div className="sub">N、C、S ×1000</div></div>
        <div className="sl-stat" data-testid="af-peaks"><div className="label">k 峰（位置／高度）{st ? `：第 ${st.mainLayer + 1} 層` : ''}</div>
          {peaks.length ? <>
            <div className="value" style={{ fontSize: 15 }} data-testid="af-peak-main"><span className="sl-muted" style={{ fontSize: 11, fontWeight: 700, marginRight: 4 }}>主要吸收峰</span>{fmt(peaks[0].wavelengthNm, 1)} nm／{fmt(peaks[0].k, 4)}</div>
            {peaks.slice(1).map((p, i) => <div key={i} className="sub" data-testid="af-peak-other">{fmt(p.wavelengthNm, 1)} nm／{fmt(p.k, 4)}</div>)}
          </> : <div className="value">無</div>}</div>
        {(r.options.fitAoiShift || r.blankBase) && <div className="sl-stat"><div className="label">入射角偏移（Angle Offset）</div><div className="value" data-testid="af-angle">{angle === 'none' ? ANGLE_NONE : `${fmt(r.aoiShiftDeg, 3)}°`}</div>{angle === 'none' && <div className="sub">{ANGLE_NONE_WHY}</div>}{angle === 'kept' && <div className="sub">{ANGLE_KEPT_WHY}</div>}{r.blankBase && <div className="sub">空白片 {fmt(r.blankBase.aoiShiftDeg, 3)}°</div>}</div>}
        {go && <div className="sl-stat" data-testid="af-genosc-compare"><div className="label">對照：B-spline</div><div className="sub">膜厚 {fmt(go.bspline.thicknessNm, 2)} nm</div><div className="sub">MSE {fmt(go.bspline.mse, 3)}</div>
          <div className="sub">主要吸收峰 {go.bspline.mainPeak ? `${fmt(go.bspline.mainPeak.wavelengthNm, 1)} nm／${fmt(go.bspline.mainPeak.k, 4)}` : '無'}</div></div>}
        <div className="sl-stat" data-testid="af-model"><div className="label">模型</div>
          <div className="sub">{st ? (st.solutions[0].layers[0].model ? `${st.solutions[0].layers.length > 1 ? '多層：' : ''}${st.solutions[0].layers.map(l => stackModelLabel(l.model!)).join(' / ')}` : st.solutions[0].layers.length > 1 ? '多層（各層類型）' : '單層（類型自動決定）') : full.layerFits?.[0] && !go && full.model !== 'bspline' && full.layerFits[0].model !== 'auto' ? modelLabelIn(full.layerFits[0].model, false) : go ? `Gen-Osc ${OSC_KIND_LABEL[go.kind]} ${go.count} 個${go.auto ? '（自動）' : ''}` : r.model === 'cauchy' ? 'Cauchy（k = 0）' : r.thinFilm ? '超薄膜模式（固定 n 的 KK B-spline）' : 'B-Spline（只看 n/k，不做振子擬合）'}</div>
          {r.cauchyRangeNm && <div className="sub" data-testid="af-cauchy-range">只用 {fmt(r.cauchyRangeNm[0], 1)}–{fmt(r.cauchyRangeNm[1], 1)} nm</div>}
          {r.scan && !go ? <div className="sub">KK B-spline（含 Drude 項），節點 {r.settings?.nodeSpacingEv ?? '—'} eV</div>
            : !r.thinFilm && (!r.model || r.model === 'bspline' || go) && <div className="sub">節點 {r.settings?.nodeSpacingEv ?? '—'} eV／視窗 {r.settings?.windowNm ?? '—'} nm</div>}
          {r.cauchy && <div className="sub">透明波段 ≥ {r.cauchy.transparentMinNm} nm</div>}
          <div className="sub">{fmt(r.seconds, 1)} s</div></div>
      </div>
      {(() => { const steps = flowSteps(full); return <div className="uf-steps" data-testid="af-steps" style={{ margin: '6px 0' }}>
        <div className="sl-step-title" style={{ margin: 0 }}>擬合步驟</div>
        <div className="sl-muted" style={{ fontSize: 12 }} data-testid="af-flow-line">{flowLine(steps)}</div>
        <table className="sl-table" style={{ maxWidth: 560 }}><thead><tr><th>#</th><th>步驟</th><th>膜厚 (nm)</th><th>MSE</th></tr></thead>
          <tbody>{steps.map((s, i) => <tr key={i} data-testid="af-step-row"><td>{i + 1}</td><td>{s.label}</td><td>{s.thicknessNm ? s.thicknessNm.map(v => fmt(v, 2)).join(' / ') : '—'}</td><td>{s.mse !== undefined ? fmt(s.mse, 3) : '—'}</td></tr>)}</tbody></table>
        {steps.some(s => s.mse === undefined) && <div className="sl-muted" style={{ fontSize: 11 }}>Gen-Osc 是把振子配到 B-Spline 的 ε，沒有 Ψ/Δ 的 MSE，所以只寫個數；Final Fit 才是對量測 Ψ/Δ 的擬合。</div>}
      </div>; })()}
      <UncertaintyNotes u={unc} testId="af-unc" />
      {longwaveSingleAngleNote(full) && <div className="sl-muted" style={{ fontSize: 12, margin: '4px 0' }} data-testid="af-longwave-single">ⓘ {longwaveSingleAngleNote(full)}</div>}
      {longwaveKeptNote(full) && <div className="sl-muted" style={{ fontSize: 12, margin: '4px 0' }} data-testid="af-longwave-kept">ⓘ {longwaveKeptNote(full)}</div>}
      {st && st.solutions.length > 1 && <div style={{ marginTop: 10 }}>
        <div className="sl-step-title">候選解（點選查看曲線與 n/k）</div>
        <table className="sl-table" data-testid="af-candidates"><thead><tr><th>#</th>{st.solutions[0].layers.map((l, i) => <th key={i}>第 {i + 1} 層 {l.name} (nm)</th>)}<th>MSE</th><th>主要吸收峰</th></tr></thead>
          <tbody>{st.solutions.map((c, i) => { const p = peaksByHeight(c.peaks)[0]; return <tr key={i} className={i === sol ? 'sl-row-active' : ''} style={{ cursor: 'pointer' }} onClick={() => setSol(i)} data-testid="af-candidate">
            <td>{i + 1}</td>{c.layers.map((l, j) => <td key={j}>{fmt(l.thicknessNm, 2)}</td>)}<td>{fmt(c.mse, 3)}</td><td>{p ? `${fmt(p.wavelengthNm, 1)} nm／${fmt(p.k, 4)}` : '無'}</td></tr>; })}</tbody></table>
      </div>}
      {full.layerFits?.some(f => f.params.length) ? <FitParams r={full} onEdit={onEditParams} toManual={toManual} stale={stale} unc={unc} />
        : toManual && <div className="uf-fitparams" data-testid="af-to-manual-row">
          <div className="uf-fitparams-head"><span className="uf-fitparams-actions"><button type="button" data-testid="af-to-manual" disabled={toManual.disabled} title={toManual.disabled ? toManual.reason : '把這個結果送到手動擬合頁，接著手動調整'} onClick={toManual.go}>到手動擬合調整</button></span></div>
          {toManual.disabled && <div className="sl-muted" style={{ fontSize: 11 }} data-testid="af-to-manual-why">「到手動擬合調整」不能用：{toManual.reason}</div>}
        </div>}
      <details className="uf-explain" data-testid="af-explain"><summary>計算說明</summary>
      {go && <div className="sl-muted" style={{ fontSize: 12, marginTop: 4 }} data-testid="af-genosc-steps">每加一個振子的 MSE：{go.steps.map(s => `${s.count} 個 ${fmt(s.mse, 2)}`).join('、')}</div>}
      {full.kkSpline && <div className="sl-muted" style={{ marginTop: 8, fontSize: 12 }} data-testid="af-kk">B-spline（KK 開）：{full.kkSpline.userSpacing ? `你指定的B-Spline 解析度 ${full.kkSpline.chosenEv} eV` : `試了 ${full.kkSpline.tried.map(t => `${t.nodeSpacingEv} eV（MSE ${fmt(t.mse, 2)}）`).join('、')}，採用 ${full.kkSpline.chosenEv} eV（MSE 最低）`}；不開 KK 的 B-spline：膜厚 {fmt(full.kkSpline.plain.thicknessNm, 2)} nm、MSE {fmt(full.kkSpline.plain.mse, 2)}。</div>}
      {full.options.nodeSpacingEv != null && full.warnings.some(w => w.code === 'mse') && <div className="sl-warnbox" role="alert" data-testid="af-spacing-hint">你指定了 B-Spline 解析度（eV） {full.options.nodeSpacingEv} eV，MSE 偏高。建議在「擬合設定」把B-Spline 解析度改回「自動」再試。</div>}
      {r.notes.length > 0 && <ul className="sl-notes">{r.notes.map((n, i) => <li key={i} className="sl-muted">ℹ {n}</li>)}</ul>}
      </details>
      {st && <div className="sl-buttons" style={{ marginTop: 8 }} role="group" aria-label="n、k 顯示哪一層">n、k 顯示：
        {st.solutions[sol].layers.map((l, i) => <button key={i} data-testid="af-nk-layer" aria-pressed={i === layerShown} className={i === layerShown ? 'primary' : ''} onClick={() => setLayerShown(i)}>第 {i + 1} 層 {l.name}</button>)}</div>}
      {scanView && <div style={{ marginTop: 10 }} data-testid="af-scan">
        <div className="sl-step-title">膜厚掃描</div>
        {scanView.scan.rangeSource === 'default' && <div className="uf-scan-note" role="note" data-testid="af-scan-range-hint" style={{ borderColor: 'var(--warn)', background: '#fffbeb' }}>
          <b>{FILL_RANGE_HINT}。</b>沒有填範圍時掃描 {scanView.scan.rangeNm[0]}–{scanView.scan.rangeNm[1]} nm，符合的膜厚可能有好幾段。
          <button type="button" className="uf-linkbtn" data-testid="af-goto-range" onClick={scanView.onGoRange}>跳到該層的膜厚欄位</button></div>}
        <div className="uf-scan-note" data-testid="af-scan-summary">
          {undetermined ? <><b>{UNDETERMINED_BY_SPECTRUM}。</b>MSE ≤ 最低值 {scanView.scan.goodRatio} 倍（{fmt(scanView.scan.goodRatio * scanView.scan.minMse, 2)}）的膜厚：{scanView.scan.intervals.map(v => `${fmt(v.loNm, 1)}–${fmt(v.hiNm, 1)}`).join('、')} nm。不能只靠這份光譜說哪一個是真的；用 TEM、XRR 或已知膜厚確認。</>
            : <><b>{scanView.scan.rangeSource === 'user' ? `${RANGE_DECIDES}。` : '膜厚由使用者指定。'}</b>範圍 {fmt(scanView.scan.rangeNm[0], 1)}–{fmt(scanView.scan.rangeNm[1], 1)} nm 內，MSE ≤ 最低值 {scanView.scan.goodRatio} 倍的膜厚：{scanView.scan.intervals.map(v => `${fmt(v.loNm, 1)}–${fmt(v.hiNm, 1)}`).join('、')} nm。</>}
          {' '}點圖上的點，會用那個膜厚固定重新擬合。
        </div>
        <ThicknessScanChart scan={scanView.scan} adoptedNm={r.thicknessNm} pickedNm={scanView.pickedNm} stale={stale} busy={scanView.busy} onPick={scanView.onPick} />
      </div>}
      <div className="sl-charts3" style={{ marginTop: 10 }}>
        <SemilabChart title="Ψ（點：量測數據，線：模型擬合）" testId="af-chart-psi" series={series('psi')} xDomain={xd} yLabel="Ψ (°)" height={260} />
        <SemilabChart title="Δ（點：量測數據，線：模型擬合）" testId="af-chart-delta" series={series('delta')} xDomain={xd} yLabel="Δ (°)" height={260} />
        <SemilabChart title={undetermined ? (r.scan ? `n、k（膜厚${UNDETERMINED_BY_SPECTRUM}，這是目前採用膜厚的結果）` : 'n、k（膜厚無法唯一決定，僅供參考，僅供參考）') : shownLayer ? `n、k：第 ${layerShown + 1} 層 ${shownLayer.name}${cand}` : 'n、k'} testId="af-chart-nk" xDomain={xd} yLabel="n" yRightLabel="k" height={260}
          series={[{ name: 'n', color: '#0f766e', kind: 'line', x: nk.w, y: nk.n }, { name: 'k', color: '#6d28d9', kind: 'line', x: nk.w, y: nk.k, axis: 'right' }]} />
      </div>
    </section>
  );
}
