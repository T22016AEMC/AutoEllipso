import React from 'react';

export interface CurveSeries { name: string; color: string; points: [number, number][]; dots?: boolean; dash?: boolean }
/** Plain numbers on the axes (wavelengths never in scientific notation). */
const fmt = (v: number) => (Number.isFinite(v) ? (Math.abs(v) >= 100 ? String(Math.round(v)) : Math.abs(v) < 0.001 && v !== 0 ? v.toExponential(1) : String(+v.toPrecision(3))) : '—');
/** About `n` round tick values inside [lo, hi]. */
function ticks(lo: number, hi: number, n = 5): number[] {
  const span = hi - lo; if (!(span > 0)) return [lo];
  const raw = span / n, mag = 10 ** Math.floor(Math.log10(raw)), f = raw / mag, step = (f >= 5 ? 10 : f >= 2 ? 5 : f >= 1 ? 2 : 1) * mag;
  const out: number[] = []; for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9 * span; v += step) out.push(+v.toPrecision(12));
  return out;
}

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
        {ticks(ymin, ymax, 4).map(v => <g key={`y${v}`}><line x1="44" x2="740" y1={pos([xmin, v])[1]} y2={pos([xmin, v])[1]} stroke="var(--card-border)" strokeDasharray="2 4" /><text x="42" y={pos([xmin, v])[1] + 4} textAnchor="end" fill="var(--text-muted)" fontSize="12">{fmt(v)}</text></g>)}
        {ticks(xmin, xmax, 6).map(v => <g key={`x${v}`}><line y1="170" y2="175" x1={pos([v, ymin])[0]} x2={pos([v, ymin])[0]} stroke="var(--text-muted)" /><text x={pos([v, ymin])[0]} y="190" textAnchor="middle" fill="var(--text-muted)" fontSize="12">{fmt(v)}</text></g>)}
        <text x="740" y="12" textAnchor="end" fill="var(--text-muted)" fontSize="11">{unit}</text>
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
