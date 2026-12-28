/**
 * 唯一性檢查 window of the manual page (CompleteEASE's "Parameter Uniqueness"): choose a fitted parameter and a range, the other
 * fitted parameters are refitted at every value, and the MSE is plotted against the value. The calculation runs in a worker on a
 * copy of the model (src/autofit/uniqueness.ts); closing the window or 停止 ends it and the model stays as it was.
 */
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { download } from '../autofit/exports';
import type { MLayer } from '../autofit/manualFit';
import { defaultScanRange, describeRange, scanProblem, thicknessDecimals, uniqTargets, uniquenessCsv, unitOf, UNIQ_POINTS, UNIQ_RATIO, type UniqResult, type UniqTarget } from '../autofit/uniqueness';
import { useUniquenessRun } from '../hooks/useUniquenessRun';
import type { UniqInput } from '../workers/uniqueness.worker';
import { useEscClose } from './useEscClose';

const fmt = (v: number) => (v === 0 ? '0' : Math.abs(v) >= 1000 || Math.abs(v) < 0.001 ? v.toExponential(3) : String(+v.toPrecision(6)));
/** A value of the scanned parameter as shown: a thickness with `dec` decimals (2, or 3 for a range narrower than 0.02 nm), the others with their significant digits. */
const show = (t: Pick<UniqTarget, 'role'>, v: number, dec = 2) => (t.role === 'thickness' ? v.toFixed(dec) : fmt(v));
const W = 640, H = 250, PAD = { l: 62, r: 16, t: 14, b: 40 };
const Y_CAP = 6;  // the vertical axis stops at this many times the lowest MSE (higher points are cut off at the top; the CSV has them all)

function Curve({ r, dec }: { r: UniqResult; dec: number }) {
  const clip = useId();
  const pts = r.points.filter(p => p.ok);
  const xs = pts.map(p => p.value), x0 = Math.min(...xs), x1 = Math.max(...xs);
  const top = Math.max(...pts.map(p => p.mse)), yMax = Math.min(top, r.minMse * Y_CAP) * 1.05, cut = top > r.minMse * Y_CAP;
  const X = (v: number) => PAD.l + ((v - x0) / (x1 - x0 || 1)) * (W - PAD.l - PAD.r);
  const Y = (v: number) => PAD.t + (1 - v / yMax) * (H - PAD.t - PAD.b);
  const xt = Array.from({ length: 6 }, (_, i) => x0 + ((x1 - x0) * i) / 5), yt = Array.from({ length: 5 }, (_, i) => (yMax * i) / 4);
  return (
    <>
      <svg viewBox={`0 0 ${W} ${H}`} className="uq-chart" role="img" aria-label="MSE 對參數值" data-testid="uq-chart">
        <defs><clipPath id={clip}><rect x={PAD.l} y={PAD.t} width={W - PAD.l - PAD.r} height={H - PAD.t - PAD.b} /></clipPath></defs>
        {r.ranges.map((g, i) => <rect key={i} x={X(g.lo) - 3} y={PAD.t} width={Math.max(6, X(g.hi) - X(g.lo) + 6)} height={H - PAD.t - PAD.b} fill="#bbf7d0" opacity=".55" data-testid="uq-band" />)}
        {yt.map((v, i) => <g key={i}><line x1={PAD.l} x2={W - PAD.r} y1={Y(v)} y2={Y(v)} stroke="#e2e8f0" /><text x={PAD.l - 6} y={Y(v) + 4} textAnchor="end" fontSize="11" fill="#475569">{v < 10 ? v.toFixed(2) : v.toFixed(1)}</text></g>)}
        {xt.map((v, i) => <g key={i}><line x1={X(v)} x2={X(v)} y1={PAD.t} y2={H - PAD.b} stroke="#f1f5f9" /><text x={X(v)} y={H - PAD.b + 16} textAnchor="middle" fontSize="11" fill="#475569">{fmt(+v.toPrecision(4))}</text></g>)}
        <line x1={PAD.l} x2={W - PAD.r} y1={Y(r.minMse * UNIQ_RATIO)} y2={Y(r.minMse * UNIQ_RATIO)} stroke="#16a34a" strokeDasharray="4 3" />
        <text x={W - PAD.r - 2} y={Y(r.minMse * UNIQ_RATIO) - 4} textAnchor="end" fontSize="10.5" fill="#15803d">最低值的 {UNIQ_RATIO} 倍</text>
        <g clipPath={`url(#${clip})`}>
          <polyline points={pts.map(p => `${X(p.value)},${Y(p.mse)}`).join(' ')} fill="none" stroke="#1d4ed8" strokeWidth="1.6" />
          {pts.map((p, i) => <circle key={i} cx={X(p.value)} cy={Y(p.mse)} r="3" fill={p.refined ? '#fff' : '#1d4ed8'} stroke="#1d4ed8" strokeWidth={p.refined ? 1.4 : 0} data-refined={p.refined ? '1' : undefined} />)}
        </g>
        {r.current >= x0 && r.current <= x1 && <g data-testid="uq-current"><line x1={X(r.current)} x2={X(r.current)} y1={PAD.t} y2={H - PAD.b} stroke="#dc2626" strokeWidth="1.4" strokeDasharray="5 3" /><text x={X(r.current) + 4} y={PAD.t + 11} fontSize="11" fill="#b91c1c">目前 {show(r.target, r.current, dec)}</text></g>}
        <text x={(PAD.l + W - PAD.r) / 2} y={H - 6} textAnchor="middle" fontSize="12" fill="#334155">{r.target.label}{unitOf(r.target) ? ` (${unitOf(r.target)})` : ''}</text>
        <text transform={`rotate(-90 14 ${(PAD.t + H - PAD.b) / 2})`} x="14" y={(PAD.t + H - PAD.b) / 2} textAnchor="middle" fontSize="12" fill="#334155">MSE</text>
      </svg>
      {cut && <p className="mw-sub" data-testid="uq-cut">縱軸只畫到最低值的 {Y_CAP} 倍，更高的點在圖外（CSV 有全部數值）。</p>}
    </>
  );
}

export interface UniquenessDialogProps {
  layers: MLayer[];
  /** Builds what the worker needs (the page's data, options and state) for one scan. */
  buildInput: (targetKey: string, lo: number, hi: number, n: number) => UniqInput;
  onUse: (layers: MLayer[]) => void;
  onClose: () => void;
}

export function UniquenessDialog({ layers, buildInput, onUse, onClose }: UniquenessDialogProps) {
  const targets = useMemo(() => uniqTargets(layers), [layers]);
  const runner = useUniquenessRun();
  const [key, setKey] = useState(targets[0]?.key ?? '');
  const target = targets.find(t => t.key === key) ?? targets[0];
  const [lo, setLo] = useState(''), [hi, setHi] = useState(''), [n, setN] = useState(String(UNIQ_POINTS));
  // the boxes show the default range rounded as the results do; the calculation keeps the full values until a box is edited
  const dflt = useRef<{ lo: string; hi: string; loV: number; hiV: number } | null>(null);
  const [result, setResult] = useState<UniqResult | null>(null), [error, setError] = useState(''), [used, setUsed] = useState(false);
  useEffect(() => { if (!target) return; const [a, b] = defaultScanRange(target); const sa = target.role === 'thickness' ? a.toFixed(2) : String(+a.toPrecision(6)), sb = target.role === 'thickness' ? b.toFixed(2) : String(+b.toPrecision(6)); dflt.current = { lo: sa, hi: sb, loV: a, hiV: b }; setLo(sa); setHi(sb); setResult(null); setError(''); setUsed(false); }, [target?.key]);   // eslint-disable-line react-hooks/exhaustive-deps
  const close = () => { runner.stop(); onClose(); };
  useEscClose(true, close);

  const loV = dflt.current && lo === dflt.current.lo ? dflt.current.loV : Number(lo), hiV = dflt.current && hi === dflt.current.hi ? dflt.current.hiV : Number(hi);
  const problem = target ? scanProblem(target, loV, hiV, Number(n)) : '沒有設為 fit 的參數可以檢查。';
  async function start() {
    if (!target || problem) return;
    setError(''); setResult(null); setUsed(false);
    try { setResult(await runner.run(buildInput(target.key, loV, hiV, Number(n)))); }
    catch (e) { setError((e as Error).name === 'AbortError' ? '已停止；模型沒有任何改動。' : (e as Error).message); }
  }
  const lower = result?.lower ?? null;
  const pctLower = lower && result ? Math.round((1 - lower.mse / result.currentMse) * 100) : 0;
  const unit = target ? unitOf(target) : '';
  const dec = result ? thicknessDecimals(result.ranges) : 2;

  return (
    <div className="mw-overlay" role="dialog" aria-modal="true" aria-label="唯一性檢查" data-testid="uniqueness-dialog">
      <div className="mw-box mw-small uq-box">
        <header className="mw-head"><h2>唯一性檢查</h2><button type="button" className="mw-x" aria-label="關閉" data-testid="uq-close" onClick={close}>✕</button></header>
        <div className="mw-body">
          <p className="mp-muted uq-lead">把一個參數固定在一系列數值，其餘設為 fit 的參數重新擬合，看 MSE 怎麼變。曲線底部很平，代表數據分不出那一段數值。檢查在模型的副本上進行，不會改動目前的模型。</p>
          {!target ? <p className="mp-note" data-testid="uq-none">沒有設為 fit 的參數可以檢查：請先把膜厚或參數改成 fit。</p> : (
            <div className="uq-form">
              <label>參數
                <select value={target.key} data-testid="uq-param" disabled={runner.busy} onChange={e => setKey(e.target.value)}>
                  {targets.map(t => <option key={t.key} value={t.key}>{t.label}（目前 {show(t, t.value)}{unitOf(t) ? ' ' + unitOf(t) : ''}）</option>)}
                </select>
              </label>
              <label>最小值<input type="number" step="any" value={lo} data-testid="uq-min" disabled={runner.busy} onChange={e => setLo(e.target.value)} /></label>
              <label>最大值<input type="number" step="any" value={hi} data-testid="uq-max" disabled={runner.busy} onChange={e => setHi(e.target.value)} /></label>
              <label>點數<input type="number" step="1" value={n} data-testid="uq-n" disabled={runner.busy} onChange={e => setN(e.target.value)} /></label>
              {runner.busy
                ? <button type="button" className="mp-btn stop" data-testid="uq-stop" onClick={runner.stop}>停止</button>
                : <button type="button" className="mp-btn primary" data-testid="uq-start" disabled={!!problem} title={problem ?? undefined} onClick={() => void start()}>開始檢查</button>}
            </div>
          )}
          {target && problem && !runner.busy && <p className="mp-alert" data-testid="uq-problem">{problem}</p>}
          {runner.busy && <p role="status" className="mp-note" data-testid="uq-progress">{runner.progress?.stage ?? '準備中…'}　<progress max={1} value={runner.progress?.fraction ?? 0} /></p>}
          {error && <p className="mp-alert" role="alert" data-testid="uq-error">{error}</p>}
          {result && !runner.busy && (
            <div data-testid="uq-result">
              <Curve r={result} dec={dec} />
              <p className="uq-fact" data-testid="uq-min-line">最低 MSE {result.minMse.toFixed(3)}，在 {result.target.label} = {show(result.target, result.minValue, dec)}{unit ? ' ' + unit : ''}；目前的值是 {show(result.target, result.current, dec)}{unit ? ' ' + unit : ''}。</p>
              {result.ranges.map((g, i) => (
                <p className="uq-fact" key={i} data-testid="uq-range">{g.lo === g.hi ? <>只有 {describeRange(g, unit, dec)} 這一點的 MSE 在最低值的 {UNIQ_RATIO} 倍內（其餘掃描值都更高）。</> : <>{describeRange(g, unit, dec)} 的 MSE 都在最低值的 {UNIQ_RATIO} 倍內。</>}</p>
              ))}
              {lower && (
                <div className="mp-alert uq-lower" role="alert" data-testid="uq-lower">
                  掃描中找到比目前模型更低的解：MSE {result.currentMse.toFixed(3)} → {lower.mse.toFixed(3)}（低 {pctLower}%），在 {result.target.label} = {show(result.target, lower.value, dec)}{unit ? ' ' + unit : ''}。目前的模型可能停在局部極小。
                  {used ? <b data-testid="uq-used">　已改用這個解（可用「復原」回到原來的參數）。</b>
                    : <button type="button" className="mp-btn" data-testid="uq-use" onClick={() => { onUse(lower.layers); setUsed(true); }}>改用這個解</button>}
                </div>
              )}
              <div className="uq-actions">
                <button type="button" className="mp-btn" data-testid="uq-csv" onClick={() => download(`唯一性檢查_${result.target.label}.csv`, uniquenessCsv(result), 'text/csv', false)}>下載 CSV</button>
                <span className="mp-muted">{result.points.length} 點，{result.seconds.toFixed(1)} 秒。每個點都是固定該參數後重新擬合其餘參數的結果。</span>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
