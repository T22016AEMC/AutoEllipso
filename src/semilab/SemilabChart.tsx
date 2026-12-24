import React from 'react';

export interface ChartSeries {
  name: string;
  color: string;
  x: readonly number[];
  y: readonly number[];
  kind: 'line' | 'points';
  axis?: 'left' | 'right';
  dash?: string;
  /** Legend mark: 'dot' for measured points (default: a bar / dashed bar as before). */
  legend?: 'dot';
}

interface Props {
  title: string;
  testId: string;
  series: ChartSeries[];
  xDomain: [number, number];
  yDomain?: [number, number];
  yRightDomain?: [number, number];
  yTicks?: number[];
  yLabel: string;
  yRightLabel?: string;
  xLabel?: string;
  height?: number;
  note?: string;
}

const W = 760;

export function niceTicks(min: number, max: number, target = 6): number[] {
  if (!(max > min)) return [min];
  const raw = (max - min) / target;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 5, 10].map(m => m * mag).find(s => s >= raw) ?? 10 * mag;
  const out: number[] = [];
  for (let v = Math.ceil(min / step - 1e-9) * step; v <= max + step * 1e-9; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return out;
}

function fmtTick(v: number): string {
  const a = Math.abs(v);
  if (a !== 0 && (a < 0.01 || a >= 1e5)) return v.toExponential(1);
  return String(Number(v.toPrecision(4)));
}

function autoDomain(series: ChartSeries[]): [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (const s of series) for (const v of s.y) if (Number.isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; }
  if (!Number.isFinite(lo)) return [0, 1];
  if (hi - lo < 1e-12) return [lo - 0.5, hi + 0.5];
  const pad = (hi - lo) * 0.06;
  return [lo - pad, hi + pad];
}

export function SemilabChart({ title, testId, series, xDomain, yDomain, yRightDomain, yTicks, yLabel, yRightLabel, xLabel = '波長 (nm)', height = 250, note }: Props) {
  const hasRight = series.some(s => s.axis === 'right');
  const m = { l: 62, r: hasRight ? 62 : 16, t: 14, b: 40 };
  const pw = W - m.l - m.r, ph = height - m.t - m.b;
  const left = yDomain ?? autoDomain(series.filter(s => s.axis !== 'right'));
  const right = yRightDomain ?? autoDomain(series.filter(s => s.axis === 'right'));
  const sx = (v: number) => m.l + (v - xDomain[0]) / (xDomain[1] - xDomain[0]) * pw;
  const sy = (v: number, d: [number, number]) => m.t + (1 - (v - d[0]) / (d[1] - d[0])) * ph;
  const xt = niceTicks(xDomain[0], xDomain[1], 8), lt = yTicks ?? niceTicks(left[0], left[1], 5), rt = niceTicks(right[0], right[1], 5);
  const clipId = `clip-${testId}`;
  return (
    <figure className="sl-chart" data-testid={testId} aria-label={title}>
      <figcaption>{title}{note ? <span className="sl-chart-note">{note}</span> : null}</figcaption>
      <svg viewBox={`0 0 ${W} ${height}`} role="img" aria-label={title} preserveAspectRatio="xMidYMid meet">
        <defs><clipPath id={clipId}><rect x={m.l} y={m.t} width={pw} height={ph} /></clipPath></defs>
        <rect x={m.l} y={m.t} width={pw} height={ph} fill="#fff" stroke="#c9d4d9" />
        {xt.map(v => <g key={`x${v}`}><line x1={sx(v)} x2={sx(v)} y1={m.t} y2={m.t + ph} stroke="#e6ecee" /><text x={sx(v)} y={m.t + ph + 15} textAnchor="middle" fontSize="11" fill="#5E7078">{fmtTick(v)}</text></g>)}
        {lt.map(v => <g key={`l${v}`}><line x1={m.l} x2={m.l + pw} y1={sy(v, left)} y2={sy(v, left)} stroke="#e6ecee" /><text x={m.l - 6} y={sy(v, left) + 4} textAnchor="end" fontSize="11" fill="#5E7078">{fmtTick(v)}</text></g>)}
        {hasRight && rt.map(v => <text key={`r${v}`} x={m.l + pw + 6} y={sy(v, right) + 4} fontSize="11" fill="#6d28d9">{fmtTick(v)}</text>)}
        <g clipPath={`url(#${clipId})`}>
          {series.map(s => {
            const d = s.axis === 'right' ? right : left;
            if (s.kind === 'line') {
              let path = '';
              s.x.forEach((xv, i) => { const yv = s.y[i]; if (Number.isFinite(yv)) path += `${path === '' || !Number.isFinite(s.y[i - 1]) ? 'M' : 'L'}${sx(xv).toFixed(1)},${sy(yv, d).toFixed(1)}`; });
              return <path key={s.name} d={path} fill="none" stroke={s.color} strokeWidth={1.6} strokeDasharray={s.dash} />;
            }
            return <g key={s.name} fill={s.color}>{s.x.map((xv, i) => Number.isFinite(s.y[i]) ? <circle key={i} cx={sx(xv)} cy={sy(s.y[i], d)} r={1.7} /> : null)}</g>;
          })}
        </g>
        <text x={m.l + pw / 2} y={height - 6} textAnchor="middle" fontSize="12" fill="#1F2D33">{xLabel}</text>
        <text transform={`translate(14 ${m.t + ph / 2}) rotate(-90)`} textAnchor="middle" fontSize="12" fill="#1F2D33">{yLabel}</text>
        {hasRight && <text transform={`translate(${W - 8} ${m.t + ph / 2}) rotate(-90)`} textAnchor="middle" fontSize="12" fill="#6d28d9">{yRightLabel}</text>}
      </svg>
      <ul className="sl-legend">{series.map(s => <li key={s.name}><i className={s.legend === 'dot' ? 'dot' : undefined} style={s.legend === 'dot' ? { background: s.color } : { background: s.color, borderTop: s.dash ? `2px dashed ${s.color}` : undefined, height: s.dash ? 0 : 3 }} />{s.name}</li>)}</ul>
    </figure>
  );
}
