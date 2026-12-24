import React from 'react';

export interface CurveSeries { name: string; color: string; points: [number, number][]; dots?: boolean; dash?: boolean }
const fmt = (v: number) => (Number.isFinite(v) ? (Math.abs(v) >= 1000 || (Math.abs(v) < 0.01 && v !== 0) ? v.toExponential(1) : String(+v.toPrecision(4))) : '—');

/** A small line chart (no dependencies): every series is drawn on the same axes, min and max of both axes are printed. */
export function ManualCurves({ series, title, unit = 'nm', testId }: { series: CurveSeries[]; title: string; unit?: string; testId?: string }) {
  const pts = series.flatMap(s => s.points).filter(p => p.every(Number.isFinite));
  const xmin = pts.length ? Math.min(...pts.map(p => p[0])) : 0, xmax = pts.length ? Math.max(...pts.map(p => p[0])) : 1;
  let ymin = pts.length ? Math.min(...pts.map(p => p[1])) : 0, ymax = pts.length ? Math.max(...pts.map(p => p[1])) : 1;
  if (!(ymax > ymin)) { ymax = ymin + 1; }
  const pad = 0.05 * (ymax - ymin); ymin -= pad; ymax += pad;
  const pos = ([x, y]: [number, number]) => [48 + (x - xmin) / Math.max(1e-12, xmax - xmin) * 692, 170 - (y - ymin) / Math.max(1e-12, ymax - ymin) * 150];
  return (
    <figure className="expert-chart border expert-border rounded p-2" data-testid={testId}>
      <figcaption className="manual-chart-caption">
        {title}
        <span className="manual-legend">{series.map(s => <span key={s.name}><i className={s.dash ? 'dash' : undefined} style={s.dash ? { borderTopColor: s.color } : { background: s.color }} />{s.name}</span>)}</span>
      </figcaption>
      <svg viewBox="0 0 780 200" role="img" aria-label={title} className="w-full">
        <path d="M48 20V170H740" stroke="var(--card-border)" fill="none" />
        <text x="2" y="26" fill="var(--text-muted)" fontSize="12">{fmt(ymax)}</text>
        <text x="2" y="170" fill="var(--text-muted)" fontSize="12">{fmt(ymin)}</text>
        <text x="48" y="192" fill="var(--text-muted)" fontSize="12">{fmt(xmin)} {unit}</text>
        <text x="650" y="192" fill="var(--text-muted)" fontSize="12">{fmt(xmax)} {unit}</text>
        {series.map(s => {
          const q = s.points.filter(p => p.every(Number.isFinite));
          return (
            <g key={s.name}>
              {!s.dots && <polyline points={q.map(p => pos(p).join(',')).join(' ')} fill="none" stroke={s.color} strokeWidth="1.8" strokeDasharray={s.dash ? '6 4' : undefined} />}
              {s.dots && q.map((p, i) => <circle key={i} cx={pos(p)[0]} cy={pos(p)[1]} r="1.8" fill={s.color} />)}
            </g>
          );
        })}
      </svg>
    </figure>
  );
}
