import {OpticalConstantsPanel} from './OpticalConstantsPanel';
import type {AutoNk} from './OpticalConstantsPanel';
import {clampDisplayRange, displayAutoAxis, formatDisplayTick} from './resultPlotView';
import type {AxisRange, AutoAxis, PlotDisplay, PlotId} from './resultPlotView';
import type {EllipsometryProject} from '../types/ellipsometry';
import {angleColor} from '../unified/anglePalette';
/**
 * Visualizer Panel (Center Panel)
 * Renders scientific spectroscopic graphs for:
 * 1. Experimental Ψ vs Calculated Ψ
 * 2. Experimental Δ vs Calculated Δ
 * 3. Ψ Residual (R_Ψ)
 * 4. Δ Residual (R_Δ)
 *
 * Supports interactive crosshair readout, angle filtering, series toggling, and zoom controls.
 */
import React, { useState, useRef, useMemo, useEffect, useCallback, useId } from 'react';
import { Filter } from 'lucide-react';
import {
  EllipsometryDataPoint,
  VisualizationSettings,
} from '../types/ellipsometry';

interface VisualizerPanelProps {
  viewRevision: number;
  opticalProject: EllipsometryProject;
  opticalBusy: boolean;
  points: EllipsometryDataPoint[];
  angles: number[];
  settings: VisualizationSettings;
  onUpdateSettings: (settings: VisualizationSettings) => void;
  activeFitAois?: number[];
  onToggleFitAoi?: (aoi: number) => void;
  onSelectAllFitAois?: (all: boolean) => void;
  perAoiMetrics?: Record<number, { mse: number; rmse: number }>;
  /** Auto-fit page: 'none' = no fit result (residual plots say 尚未擬合), 'stale' = the curves belong to an earlier setting. Unset = unchanged behaviour. */
  calcState?: 'none' | 'fresh' | 'stale';
  /** Auto-fit page: one colour per incidence angle (same as the result charts); measured = small dots, calculated = solid line drawn over them. Unset = unchanged. */
  angleColors?: boolean;
  /** Auto-fit page: n, k of the result on screen (null = none yet) for the n/k tab. Unset = the tab reads the project's fittingResult as before. */
  autoNk?: AutoNk | null;
  /** Manual page: the plot's coordinate box follows the shape of its canvas (no blank band above and below, axis numbers and title inside). Unset = the fixed 640 × 240 box as before. */
  fitHeight?: boolean;
}

export const VisualizerPanel: React.FC<VisualizerPanelProps> = ({
  viewRevision,
  opticalProject,
  opticalBusy,
  points,
  angles,
  settings,
  onUpdateSettings,
  activeFitAois,
  onToggleFitAoi,
  onSelectAllFitAois,
  perAoiMetrics,
  calcState,
  angleColors,
  autoNk,
  fitHeight,
}) => {
  const panelRef = useRef<HTMLElement>(null);
  // fitHeight: the height of each plot's coordinate box (width stays 640, so text and line widths keep their size) from the shape of its canvas
  const [plotHeights, setPlotHeights] = useState<Record<string, number>>({});
  const measurePlots = useRef<() => void>(() => {});
  measurePlots.current = () => {
    const els = Array.from(panelRef.current?.querySelectorAll<HTMLElement>('.plot-canvas[data-plot]') ?? []);
    setPlotHeights(old => {
      const next = { ...old }; let changed = false;
      for (const el of els) {
        const w = el.clientWidth, h = el.clientHeight, id = el.dataset.plot!;
        if (!(w > 60 && h > 60)) continue;
        const v = Math.max(120, Math.min(700, Math.round(640 * h / w)));
        if (next[id] !== v) { next[id] = v; changed = true; }
      }
      return changed ? next : old;
    });
  };
  // after every render (a plot may have just appeared) and whenever the panel changes size
  useEffect(() => { if (fitHeight) measurePlots.current(); });
  useEffect(() => {
    if (!fitHeight || !panelRef.current) return;
    const ro = new ResizeObserver(() => measurePlots.current());
    ro.observe(panelRef.current);
    return () => ro.disconnect();
  }, [fitHeight]);
  const [opticalTab, setOpticalTab] = useState(false);
  const clipPrefix = useId();
  // Keep labels and measured points readable in CSS pixels without touching plot data/scales.
  useEffect(() => {
    const charts = panelRef.current?.querySelectorAll<SVGSVGElement>('.plot-canvas svg');
    const resize = () => charts?.forEach(svg => {
      const scale = svg.getScreenCTM()?.a;
      if (!scale) return;
      svg.style.setProperty('--plot-label-size', `${11 / scale}px`);
      svg.style.setProperty('--plot-point-radius', `${2 / scale}px`);
    });
    const observer = new ResizeObserver(resize);
    charts?.forEach(svg => observer.observe(svg));
    resize();
    return () => observer.disconnect();
  }, [settings.activeTab, settings.showResiduals, opticalTab, plotHeights]);

  const [hoverData, setHoverData] = useState<{
    wavelength: number;
    aoi: number;
    psiExp?: number;
    psiCalc?: number;
    deltaExp?: number;
    deltaCalc?: number;
    psiRes?: number;
    deltaRes?: number;
  } | null>(null);

  // Filter points based on selected angle
  const filteredPoints = useMemo(() => {
    if (settings.selectedAoi === 'all') return points;
    return points.filter((p) => p.aoi === settings.selectedAoi);
  }, [points, settings.selectedAoi]);

  // Full bounds ignore AOI and fitting selections; all filtering below is display-only.
  const { wlMin:baseMin, wlMax:baseMax, distinctAngles } = useMemo(() => {
    if (points.length === 0) {
      return { wlMin: 300, wlMax: 800, distinctAngles: [] };
    }
    let minW = Infinity;
    let maxW = -Infinity;
    const aSet = new Set<number>();

    points.forEach((p) => {
      if(!Number.isFinite(p.wavelength))return;
      if (p.wavelength < minW) minW = p.wavelength;
      if (p.wavelength > maxW) maxW = p.wavelength;
    });
    filteredPoints.forEach(p=>aSet.add(p.aoi));

    return {
      wlMin: Number.isFinite(minW)?minW:300,
      wlMax: Number.isFinite(maxW)?maxW:800,
      distinctAngles: Array.from(aSet).sort((a, b) => a - b),
    };
  }, [points,filteredPoints]);

  const dataKey=JSON.stringify([viewRevision,opticalProject.id,opticalProject.experimentData?.filename,opticalProject.experimentData?.importedAt]);
  const [selection,setSelection]=useState<{key:string;range:AxisRange}|null>(null);
  const xRange=useMemo<AxisRange>(()=>clampDisplayRange(selection?.key===dataKey?selection.range:[baseMin,baseMax],[baseMin,baseMax]),[selection,dataKey,baseMin,baseMax]);
  const [wlMin,wlMax]=xRange;
  // the boxes show one decimal; the real range keeps every digit unless the box is edited
  const f1=(v:number)=>(Number.isFinite(v)?v.toFixed(1):String(v));
  const [start,setStartRaw]=useState(f1(baseMin)),[end,setEndRaw]=useState(f1(baseMax)),[rangeError,setRangeError]=useState('');
  const startEdited=useRef(false),endEdited=useRef(false);
  const setStart=(v:string,edited=false)=>{startEdited.current=edited;setStartRaw(v);};
  const setEnd=(v:string,edited=false)=>{endEdited.current=edited;setEndRaw(v);};
  const [manualY,setManualY]=useState<Partial<Record<PlotId,AxisRange>>>({});
  const [activePlot,setActivePlot]=useState<PlotId>('psi');
  const [kLog,setKLog]=useState(false);
  const [opticalAxes,setOpticalAxes]=useState<Partial<Record<PlotId,AutoAxis>>>({});
  useEffect(()=>{setSelection(null);setManualY({});setRangeError('');setHoverData(null);},[dataKey]);
  useEffect(()=>{setSelection(old=>{
    if(!old||old.key!==dataKey)return old;
    const bounded=clampDisplayRange(old.range,[baseMin,baseMax]);
    return bounded[0]===old.range[0]&&bounded[1]===old.range[1]?old:{...old,range:bounded};
  });},[baseMin,baseMax,dataKey]);
  useEffect(()=>{setStart(f1(wlMin));setEnd(f1(wlMax));setHoverData(null);},[wlMin,wlMax,dataKey]);
  const displayPoints=useMemo(()=>filteredPoints.filter(p=>p.wavelength>=wlMin&&p.wavelength<=wlMax),[filteredPoints,wlMin,wlMax]);
  const spectrumAxes=useMemo(()=>{
    const axes:Partial<Record<PlotId,AutoAxis>>={};
    for(const id of ['psi','delta','residual_psi','residual_delta'] as const){
      const values=displayPoints.flatMap(p=>id==='psi'?[...(settings.showExperimental?[p.psiExp]:[]),...(settings.showCalculated?[p.psiCalc]:[])]:id==='delta'?[...(settings.showExperimental?[p.deltaExp]:[]),...(settings.showCalculated?[p.deltaCalc]:[])]:[id==='residual_psi'?p.psiResidual:p.deltaResidual]).filter((v):v is number=>v!==undefined);
      axes[id]=displayAutoAxis(values,id==='psi'?[0,90]:id==='delta'?[0,360]:[-1,1]);
    }
    return axes;
  },[displayPoints,settings.showExperimental,settings.showCalculated]);
  const onAutoRange=useCallback((id:PlotId,axis:AutoAxis)=>setOpticalAxes(old=>old[id]?.range[0]===axis.range[0]&&old[id]?.range[1]===axis.range[1]&&old[id]?.minimumSpan===axis.minimumSpan?old:{...old,[id]:axis}),[]);
  const visiblePlots:PlotId[]=opticalTab?['n',kLog?'k_log':'k']:settings.activeTab==='psi'?['psi',...(settings.showResiduals?['residual_psi' as const]:[])]:settings.activeTab==='delta'?['delta',...(settings.showResiduals?['residual_delta' as const]:[])]:settings.activeTab==='residuals'?['residual_psi','residual_delta']:['psi','delta',...(settings.showResiduals?['residual_psi' as const,'residual_delta' as const]:[])];
  const currentPlot=visiblePlots.includes(activePlot)?activePlot:visiblePlots[0];
  const activeAxis=({...spectrumAxes,...opticalAxes})[currentPlot];
  const view:PlotDisplay={xRange,activePlot:currentPlot,manualY,onActivate:setActivePlot,onAutoRange,kLog,onKLogChange:setKLog};
  function applyRange(){
    const a=startEdited.current?Number(start):wlMin,b=endEdited.current?Number(end):wlMax;
    if((startEdited.current&&!start.trim())||(endEdited.current&&!end.trim())||!Number.isFinite(a)||!Number.isFinite(b)){setRangeError('起始與結束波長必須為數字。');return;}
    if(a>=b){setRangeError('起始 λ 必須小於結束 λ。');return;}
    const bounded:AxisRange=[Math.max(baseMin,Math.min(baseMax,a)),Math.max(baseMin,Math.min(baseMax,b))];
    setStart(f1(bounded[0]));setEnd(f1(bounded[1]));
    const count=points.filter(p=>p.wavelength>=bounded[0]&&p.wavelength<=bounded[1]).length;
    if(bounded[0]>=bounded[1]||count<5){setRangeError('範圍內至少需要 5 個資料點；已保留上一個有效範圍。');return;}
    setSelection({key:dataKey,range:bounded});setRangeError('');setHoverData(null);
  }
  function zoomY(factor:number){
    if(!activeAxis)return;
    const range=manualY[currentPlot]??activeAxis.range,center=(range[0]+range[1])/2;
    const span=Math.max(activeAxis.minimumSpan,Math.min((activeAxis.range[1]-activeAxis.range[0])*20,(range[1]-range[0])*factor));
    setManualY(old=>({...old,[currentPlot]:[center-span/2,center+span/2]}));
  }

  // Shared UI tokens; dash patterns distinguish incidence angles without relying on color.
  const DYNAMIC_PALETTE = Array.from({ length: 8 }, () => ({
    exp: 'var(--measurement)', calc: 'var(--accent)', res: 'var(--residual)',
  }));

  const getColorForAngle = (aoi: number) => {
    if (angleColors) { const c = angleColor(aoi); return { exp: c, calc: c, res: c }; }
    const idx = distinctAngles.indexOf(aoi);
    if (idx >= 0) {
      return DYNAMIC_PALETTE[idx % DYNAMIC_PALETTE.length];
    }
    // Fallback hash based on numerical aoi
    const hashIdx = Math.abs(Math.round(aoi * 7)) % DYNAMIC_PALETTE.length;
    return DYNAMIC_PALETTE[hashIdx];
  };

  // SVG Chart Dimensions
  const width = 640;
  const height = 240;
  const padding = { top: 20, right: 40, bottom: 45, left: 100 };
  const innerWidth = width - padding.left - padding.right;
  const innerHeight = height - padding.top - padding.bottom;

  // Scale functions
  const scaleX = (wl: number) => {
    return padding.left + ((wl - wlMin) / (wlMax - wlMin||1)) * innerWidth;
  };

  const scaleY = (val: number, yMin: number, yMax: number) => {
    return padding.top + innerHeight - ((val - yMin) / (yMax - yMin)) * innerHeight;
  };

  // Render Single Scientific Plot (Psi, Delta, or Residual)
  const renderPlot = (
    title: string,
    yLabel: string,
    dataKind: 'psi' | 'delta' | 'residual_psi' | 'residual_delta'
  ) => {
    const [yMin,yMax]=manualY[dataKind]??spectrumAxes[dataKind]!.range;
    // fitHeight: this plot's own coordinate box (see above); otherwise the fixed one
    const height = fitHeight ? plotHeights[dataKind] ?? 240 : 240;
    const innerHeight = height - padding.top - padding.bottom;
    const scaleY = (val: number, lo: number, hi: number) => padding.top + innerHeight - ((val - lo) / (hi - lo)) * innerHeight;
    const isRes=dataKind==='residual_psi'||dataKind==='residual_delta';
    const hasCalc=displayPoints.some(p=>(dataKind==='residual_psi'?p.psiResidual:dataKind==='residual_delta'?p.deltaResidual:dataKind==='psi'?p.psiCalc:p.deltaCalc)!==undefined);
    const noResidual=calcState!==undefined&&isRes&&!hasCalc;
    const clipId=`${clipPrefix}-${dataKind}`;
    // Generate horizontal gridlines
    const yTicksCount = 5;
    const yStep = (yMax - yMin) / yTicksCount;
    const yTicks = Array.from({ length: yTicksCount + 1 }, (_, i) => yMin + i * yStep);

    // Generate vertical gridlines (wavelength)
    const xTicksCount = 6;
    const xStep = (wlMax - wlMin) / xTicksCount;
    const xTicks = Array.from({ length: xTicksCount + 1 }, (_, i) => wlMin + i * xStep);

    // Group points by AOI for clean line tracing
    const pointsByAngle: Record<number, EllipsometryDataPoint[]> = {};
    displayPoints.forEach((p) => {
      if (!pointsByAngle[p.aoi]) pointsByAngle[p.aoi] = [];
      pointsByAngle[p.aoi].push(p);
    });

    Object.values(pointsByAngle).forEach((arr) =>
      arr.sort((a, b) => a.wavelength - b.wavelength)
    );

    const handleMouseMove = (e: React.PointerEvent<SVGSVGElement>) => {
      const point=e.currentTarget.createSVGPoint();point.x=e.clientX;point.y=e.clientY;
      const matrix=e.currentTarget.getScreenCTM();if(!matrix)return;
      const svgX=point.matrixTransform(matrix.inverse()).x;

      // Find closest wavelength
      const targetWl = wlMin + ((svgX - padding.left) / innerWidth) * (wlMax - wlMin);

      let closest: EllipsometryDataPoint | null = null;
      let minDistance = Infinity;

      displayPoints.forEach((p) => {
        const dist = Math.abs(p.wavelength - targetWl);
        if (dist < minDistance) {
          minDistance = dist;
          closest = p;
        }
      });

      if (closest) {
        const c = closest as EllipsometryDataPoint;
        setHoverData({
          wavelength: c.wavelength,
          aoi: c.aoi,
          psiExp: c.psiExp,
          psiCalc: c.psiCalc,
          deltaExp: c.deltaExp,
          deltaCalc: c.deltaCalc,
          psiRes: c.psiResidual,
          deltaRes: c.deltaResidual,
        });
      }
    };

    return (
      <div role="group" aria-label={title} tabIndex={0} data-plot-id={dataKind} data-active={currentPlot===dataKind} data-y-mode={manualY[dataKind]?'manual':'auto'} data-y-min={yMin} data-y-max={yMax} className="plot-card bg-slate-900 border border-slate-800 rounded-lg p-3 flex flex-col flex-1 shadow-sm" onPointerDownCapture={()=>setActivePlot(dataKind)} onFocusCapture={()=>setActivePlot(dataKind)}>
        {/* Plot Title & Sub-legend */}
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center space-x-2">
            <span className="text-xs font-semibold text-slate-100">{title}</span>
            <span className="text-[10px] text-slate-400 font-mono">({yLabel})</span>
          </div>

          <div className="flex items-center space-x-3 text-[11px]">
            <span className="plot-y-mode">{manualY[dataKind]?'Y 手動':'Y 自動'}</span>
            {distinctAngles.map((aoi) => {
              const c = getColorForAngle(aoi);
              return (
                <div key={aoi} className="flex items-center space-x-1.5" data-testid="angle-legend" data-aoi={aoi}>
                  <span
                    className="w-2.5 h-2.5 rounded-full"
                    style={{ backgroundColor: c.exp }}
                  />
                  <span className="text-slate-300 font-mono">{aoi}°</span>
                </div>
              );
            })}
            {angleColors && (dataKind === 'psi' || dataKind === 'delta') && <span className="plot-key text-slate-400" data-testid="plot-key"><span className="plot-key-dot" aria-hidden="true" />量測數據<span className="plot-key-line" aria-hidden="true" />模型擬合</span>}
          </div>
        </div>

        {/* SVG Plot */}
        <div className="plot-canvas relative flex-1 min-h-[180px]" data-plot={dataKind}>
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="w-full h-full cursor-crosshair overflow-visible select-none"
            onPointerMove={handleMouseMove}
            onPointerLeave={() => setHoverData(null)}
          >
            <defs><clipPath id={clipId}><rect x={padding.left} y={padding.top} width={innerWidth} height={innerHeight}/></clipPath></defs>
            {/* Background Grid */}
            <rect
              x={padding.left}
              y={padding.top}
              width={innerWidth}
              height={innerHeight}
              fill="var(--card)"
              stroke="var(--card-border)"
            />

            {/* Zero line for residuals (not drawn when there is nothing to compare) */}
            {(dataKind === 'residual_psi' || dataKind === 'residual_delta') && !noResidual && yMin < 0 && yMax > 0 && (
              <line
                x1={padding.left}
                y1={scaleY(0, yMin, yMax)}
                x2={padding.left + innerWidth}
                y2={scaleY(0, yMin, yMax)}
                stroke="var(--text-muted)"
                strokeWidth="1.5"
                strokeDasharray="4 2"
              />
            )}

            {/* Horizontal Grid lines */}
            {yTicks.map((val, idx) => {
              const y = scaleY(val, yMin, yMax);
              return (
                <g key={`y-${idx}`}>
                  <line
                    x1={padding.left}
                    y1={y}
                    x2={padding.left + innerWidth}
                    y2={y}
                    stroke="var(--card-border)"
                    strokeDasharray="3 3"
                  />
                  <text
                    x={padding.left - 8}
                    y={y + 3}
                    textAnchor="end"
                    fill="var(--text-muted)"
                    fontSize="10"
                    fontFamily="monospace"
                  >
                    {formatDisplayTick(val,yStep)}
                  </text>
                </g>
              );
            })}

            {/* Vertical Grid lines */}
            {xTicks.map((val, idx) => {
              const x = scaleX(val);
              return (
                <g key={`x-${idx}`}>
                  <line
                    x1={x}
                    y1={padding.top}
                    x2={x}
                    y2={padding.top + innerHeight}
                    stroke="var(--card-border)"
                    strokeDasharray="3 3"
                  />
                  <text
                    x={x}
                    y={padding.top + innerHeight + 16}
                    textAnchor="middle"
                    fill="var(--text-muted)"
                    fontSize="10"
                    fontFamily="monospace"
                  >
                    {Math.round(val)}
                  </text>
                </g>
              );
            })}

            {/* Axis Titles */}
            <text
              x={padding.left + innerWidth / 2}
              y={height - 4}
              textAnchor="middle"
              fill="var(--text-muted)"
              fontSize="11"
              fontWeight="500"
            >
              波長 λ (nm)
            </text>

            <text
              transform={`rotate(-90 ${16} ${padding.top + innerHeight / 2})`}
              x={16}
              y={padding.top + innerHeight / 2}
              textAnchor="middle"
              fill="var(--text-muted)"
              fontSize="11"
              fontWeight="500"
            >
              {dataKind.startsWith('residual') ? '殘差 (°)' : dataKind === 'psi' ? 'Ψ (°)' : 'Δ (°)'}
            </text>

            {/* Data Series Traces */}
            <g clipPath={`url(#${clipId})`}>
            {(angleColors ? ['exp', 'calc'] as const : ['both'] as const).flatMap(layer => Object.entries(pointsByAngle).map(([aoiStr, pts]) => {
              const aoi = parseFloat(aoiStr);
              const color = getColorForAngle(aoi);
              const showLine = layer !== 'exp', showDots = layer !== 'calc';
              const denseMeasured = pts.length>2000&&settings.showExperimental&&(dataKind==='psi'||dataKind==='delta') ?
                <polyline points={pts.map(p=>`${scaleX(p.wavelength)},${scaleY(dataKind==='psi'?p.psiExp:p.deltaExp,yMin,yMax)}`).join(' ')} fill="none" stroke={color.exp} strokeWidth="1"/> : null;

              if (dataKind === 'psi') {
                // Calculated Line
                const calcPath = pts
                  .filter((p) => p.psiCalc !== undefined)
                  .map((p, idx) => {
                    const x = scaleX(p.wavelength);
                    const y = scaleY(p.psiCalc!, yMin, yMax);
                    return `${idx === 0 ? 'M' : 'L'} ${x} ${y}`;
                  })
                  .join(' ');

                return (
                  <g key={`psi-${layer}-${aoi}`}>{showDots&&denseMeasured}
                    {showLine && settings.showCalculated && calcPath && (
                      <path
                        d={calcPath}
                        fill="none"
                        stroke={angleColors ? '#111827' : color.calc} strokeDasharray={angleColors ? '6 3' : [undefined, "6 3", "2 3", "8 3 2 3"][distinctAngles.indexOf(aoi) % 4]}
                        strokeWidth={angleColors ? '1.6' : '2.0'}
                      />
                    )}
                    {showDots && settings.showExperimental &&
                      (pts.length<=2000?pts:[]).map((p) => {
                        const x = scaleX(p.wavelength);
                        const y = scaleY(p.psiExp, yMin, yMax);
                        return (
                          <circle
                            key={p.id}
                            cx={x}
                            cy={y}
                            r="2.5"
                            fill={color.exp}
                            stroke="var(--card)"
                            strokeWidth="0.8"
                          />
                        );
                      })}
                  </g>
                );
              }

              if (dataKind === 'delta') {
                // Calculated Line
                const calcPath = pts
                  .filter((p) => p.deltaCalc !== undefined)
                  .map((p, idx) => {
                    const x = scaleX(p.wavelength);
                    const y = scaleY(p.deltaCalc!, yMin, yMax);
                    return `${idx === 0 ? 'M' : 'L'} ${x} ${y}`;
                  })
                  .join(' ');

                return (
                  <g key={`delta-${layer}-${aoi}`}>{showDots&&denseMeasured}
                    {showLine && settings.showCalculated && calcPath && (
                      <path
                        d={calcPath}
                        fill="none"
                        stroke={angleColors ? '#111827' : color.calc} strokeDasharray={angleColors ? '6 3' : [undefined, "6 3", "2 3", "8 3 2 3"][distinctAngles.indexOf(aoi) % 4]}
                        strokeWidth={angleColors ? '1.6' : '2.0'}
                      />
                    )}
                    {showDots && settings.showExperimental &&
                      (pts.length<=2000?pts:[]).map((p) => {
                        const x = scaleX(p.wavelength);
                        const y = scaleY(p.deltaExp, yMin, yMax);
                        return (
                          <circle
                            key={p.id}
                            cx={x}
                            cy={y}
                            r="2.5"
                            fill={color.exp}
                            stroke="var(--card)"
                            strokeWidth="0.8"
                          />
                        );
                      })}
                  </g>
                );
              }

              if (dataKind === 'residual_psi') {
                const resPath = pts
                  .filter((p) => p.psiResidual !== undefined)
                  .map((p, idx) => {
                    const x = scaleX(p.wavelength);
                    const y = scaleY(p.psiResidual!, yMin, yMax);
                    return `${idx === 0 ? 'M' : 'L'} ${x} ${y}`;
                  })
                  .join(' ');

                if (layer === 'calc') return null;
                return (
                  <g key={`res-psi-${aoi}`}>
                    {resPath && (
                      <path
                        d={resPath}
                        fill="none"
                        stroke={color.res}
                        strokeWidth="1.5"
                      />
                    )}
                    {(pts.length<=2000?pts:[]).map((p) => {
                      if (p.psiResidual === undefined) return null;
                      const x = scaleX(p.wavelength);
                      const y = scaleY(p.psiResidual, yMin, yMax);
                      return (
                        <circle
                          key={p.id}
                          cx={x}
                          cy={y}
                          r="2.0"
                          fill={color.res}
                        />
                      );
                    })}
                  </g>
                );
              }

              if (dataKind === 'residual_delta') {
                const resPath = pts
                  .filter((p) => p.deltaResidual !== undefined)
                  .map((p, idx) => {
                    const x = scaleX(p.wavelength);
                    const y = scaleY(p.deltaResidual!, yMin, yMax);
                    return `${idx === 0 ? 'M' : 'L'} ${x} ${y}`;
                  })
                  .join(' ');

                if (layer === 'calc') return null;
                return (
                  <g key={`res-delta-${aoi}`}>
                    {resPath && (
                      <path
                        d={resPath}
                        fill="none"
                        stroke={color.res}
                        strokeWidth="1.5"
                      />
                    )}
                    {(pts.length<=2000?pts:[]).map((p) => {
                      if (p.deltaResidual === undefined) return null;
                      const x = scaleX(p.wavelength);
                      const y = scaleY(p.deltaResidual, yMin, yMax);
                      return (
                        <circle
                          key={p.id}
                          cx={x}
                          cy={y}
                          r="2.0"
                          fill={color.res}
                        />
                      );
                    })}
                  </g>
                );
              }

              return null;
            }))}

            {/* Hover Crosshair vertical line */}
            {hoverData && (
              <line
                x1={scaleX(hoverData.wavelength)}
                y1={padding.top}
                x2={scaleX(hoverData.wavelength)}
                y2={padding.top + innerHeight}
                stroke="var(--accent)"
                strokeWidth="1"
                strokeDasharray="2 2"
              />
            )}
            </g>
          </svg>
          {noResidual&&<div className="plot-note plot-note-empty" role="status" data-testid="plot-not-fitted">尚未擬合</div>}
          {calcState==='stale'&&hasCalc&&<div className="plot-note plot-note-stale" data-testid="plot-stale">結果未更新，請重新擬合</div>}
        </div>
      </div>
    );
  };

  return (
    <main ref={panelRef} id="spectra-panel" data-angle-colors={angleColors ? 'true' : undefined} className="ui1-surface visualizer-panel flex-1 flex flex-col bg-slate-950 p-3 overflow-hidden select-none min-w-0">
        {/* Filters & Toggles */}
        <div className="view-controls flex flex-wrap items-center gap-2 text-xs">
          {/* Quick-Switch AOI View Buttons */}
          {angles.length > 1 && (
            <fieldset disabled={opticalTab} aria-disabled={opticalTab} className="view-control-group flex items-center space-x-1 bg-slate-900 border border-slate-800 rounded p-1">
              <span className="text-slate-400 px-1 text-[11px] flex items-center space-x-1">
                <Filter className="w-3 h-3 text-slate-500" />
                <span>檢視:</span>
              </span>
              <button
                aria-pressed={settings.selectedAoi === 'all'}
                onClick={() => onUpdateSettings({ ...settings, selectedAoi: 'all' })}
                className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
                  settings.selectedAoi === 'all'
                    ? 'bg-cyan-900/60 text-cyan-300 border border-cyan-700'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
                }`}
              >
                All AOIs
              </button>
              {angles.map((a) => {
                const isSelected = settings.selectedAoi === a;
                const col = getColorForAngle(a);
                return (
                  <button
                    key={a}
                    aria-pressed={isSelected}
                    onClick={() => onUpdateSettings({ ...settings, selectedAoi: a })}
                    className={`px-2 py-0.5 rounded text-[11px] font-mono font-medium transition-colors flex items-center space-x-1 ${
                      isSelected
                        ? 'bg-slate-800 text-white border border-slate-600'
                        : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
                    }`}
                  >
                    <span
                      className="w-2 h-2 rounded-full"
                      style={{ backgroundColor: col.exp }}
                    />
                    <span>{a}°</span>
                  </button>
                );
              })}
            </fieldset>
          )}

          {/* Fit Targets Multi-AOI Selection */}
          {angles.length > 1 && onToggleFitAoi && !angleColors && (
            <fieldset disabled={opticalTab} aria-disabled={opticalTab} className="view-control-group fit-target-controls flex items-center space-x-1.5 bg-slate-900/90 border border-slate-800 rounded px-2 py-1">
              <span className="text-[11px] text-slate-400 font-medium">參與擬合:</span>
              {angles.map((a) => {
                const isFitActive = !activeFitAois || activeFitAois.includes(a);
                const col = getColorForAngle(a);
                const aoiMetric = perAoiMetrics?.[a];

                return (
                  <label
                    key={a}
                    className={`flex items-center space-x-1 cursor-pointer px-1.5 py-0.5 rounded text-[11px] font-mono border transition-all ${
                      isFitActive
                        ? 'bg-slate-800/90 border-slate-600 text-slate-100 shadow-xs'
                        : 'bg-slate-950 border-slate-800/80 text-slate-500 opacity-60'
                    }`}
                    title={`點擊切換 ${a}° 是否參與全域最佳化擬合`}
                  >
                    <input
                      type="checkbox"
                      checked={isFitActive}
                      onChange={() => onToggleFitAoi(a)}
                      className="rounded border-slate-700 text-cyan-600 focus:ring-0 w-3 h-3"
                    />
                    <span
                      className="w-1.5 h-1.5 rounded-full"
                      style={{ backgroundColor: isFitActive ? col.exp : 'var(--text-muted)' }}
                    />
                    <span>{a}°</span>
                    {aoiMetric && (
                      <span className="text-[10px] text-cyan-400/90 ml-0.5">
                        ({aoiMetric.mse.toFixed(3)})
                      </span>
                    )}
                  </label>
                );
              })}

            </fieldset>
          )}

          {/* Series Toggles */}
          <div className="view-control-group flex items-center space-x-1 bg-slate-900 border border-slate-800 rounded p-1">
            <button
              onClick={() =>
                onUpdateSettings({
                  ...settings,
                  showExperimental: !settings.showExperimental,
                })
              }
              className={`px-2 py-0.5 rounded text-[11px] font-medium flex items-center space-x-1 ${
                settings.showExperimental
                  ? 'bg-slate-800 text-amber-300'
                  : 'text-slate-500 line-through'
              }`}
            >
              <span>量測數據（Exp. Data）</span>
            </button>
            <button
              onClick={() =>
                onUpdateSettings({
                  ...settings,
                  showCalculated: !settings.showCalculated,
                })
              }
              className={`px-2 py-0.5 rounded text-[11px] font-medium flex items-center space-x-1 ${
                settings.showCalculated
                  ? 'bg-slate-800 text-cyan-300'
                  : 'text-slate-500 line-through'
              }`}
            >
              <span>模型擬合（Model Fit）</span>
            </button>
          </div>
        </div>

        {/* Existing spectrum tabs plus a view-only optical-constants tab. */}
        <div className="plot-tabs flex items-center space-x-1 bg-slate-900 p-1 rounded-lg border border-slate-800 text-xs">
          <button
            aria-pressed={!opticalTab && settings.activeTab === 'both'}
            onClick={() => {setOpticalTab(false);onUpdateSettings({ ...settings, activeTab: 'both' });}}
            className={`px-3 py-1 rounded font-medium transition-colors ${
              !opticalTab && settings.activeTab === 'both'
                ? 'bg-cyan-600 text-white shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {angleColors ? '總覽' : 'Ψ & Δ 總覽圖'}
          </button>
          <button
            aria-pressed={!opticalTab && settings.activeTab === 'psi'}
            onClick={() => {setOpticalTab(false);onUpdateSettings({ ...settings, activeTab: 'psi' });}}
            className={`px-3 py-1 rounded font-medium transition-colors ${
              !opticalTab && settings.activeTab === 'psi'
                ? 'bg-cyan-600 text-white shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {angleColors ? 'Ψ' : '僅檢視 Ψ'}
          </button>
          <button
            aria-pressed={!opticalTab && settings.activeTab === 'delta'}
            onClick={() => {setOpticalTab(false);onUpdateSettings({ ...settings, activeTab: 'delta' });}}
            className={`px-3 py-1 rounded font-medium transition-colors ${
              !opticalTab && settings.activeTab === 'delta'
                ? 'bg-cyan-600 text-white shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {angleColors ? 'Δ' : '僅檢視 Δ'}
          </button>
          <button
            aria-pressed={!opticalTab && settings.activeTab === 'residuals'}
            onClick={() => {setOpticalTab(false);onUpdateSettings({ ...settings, activeTab: 'residuals' });}}
            className={`px-3 py-1 rounded font-medium transition-colors ${
              !opticalTab && settings.activeTab === 'residuals'
                ? 'bg-cyan-600 text-white shadow-sm'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {angleColors ? '殘差' : '殘差分佈 (R_Ψ, R_Δ)'}
          </button>
          <button aria-pressed={opticalTab} onClick={()=>setOpticalTab(true)}
            className={`px-3 py-1 rounded font-medium transition-colors ${opticalTab?'bg-cyan-600 text-white shadow-sm':'text-slate-400 hover:text-slate-200'}`}>
            {angleColors ? 'n/k' : 'n/k 曲線'}
          </button>
        </div>


      <div className="plot-zoom flex flex-wrap items-center gap-2 text-xs mb-2">
        <span>{angleColors ? '波長 (nm)' : '波長範圍 (nm)'}</span>
        <label className="range-input"><span className="range-field-label">起始 λ</span><input type="number" step="any" aria-label="起始 λ" value={start} onChange={e=>setStart(e.target.value,true)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();applyRange();}}} aria-invalid={!!rangeError} aria-describedby={rangeError?'plot-range-error':undefined}/><span className="range-unit">nm</span></label>
        <label className="range-input"><span className="range-field-label">結束 λ</span><input type="number" step="any" aria-label="結束 λ" value={end} onChange={e=>setEnd(e.target.value,true)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();applyRange();}}} aria-invalid={!!rangeError} aria-describedby={rangeError?'plot-range-error':undefined}/><span className="range-unit">nm</span></label>
        <button onClick={applyRange}>套用</button>
        <button onClick={()=>{setSelection(null);setStart(f1(baseMin));setEnd(f1(baseMax));setRangeError('');setHoverData(null);}}>全範圍</button>
        <span className="y-controls-label">Y 軸</span>
        <button disabled={!activeAxis} onClick={()=>zoomY(1/1.5)}>放大 Y</button>
        <button disabled={!activeAxis} onClick={()=>zoomY(1.5)}>縮小 Y</button>
        <button onClick={()=>setManualY(old=>{const next={...old};delete next[currentPlot];return next;})}>Y 自動</button>
        <span className="plot-range-status">顯示 {f1(wlMin)}–{f1(wlMax)} nm・僅影響顯示</span>
      </div>
      {rangeError&&<p id="plot-range-error" role="alert" className="plot-range-error">{rangeError}</p>}

      {/* Crosshair Readout Bar */}
      {!opticalTab && hoverData && (
        <div className="mb-2 px-3 py-1.5 bg-slate-900/90 border border-cyan-800/40 rounded-md text-xs font-mono flex items-center justify-between text-slate-300 shadow-sm shrink-0">
          <div className="flex items-center space-x-4">
            <span className="text-cyan-400 font-bold">
              λ = {hoverData.wavelength.toFixed(1)} nm
            </span>
            <span className="text-slate-400">入射角 = {hoverData.aoi}°</span>
          </div>

          <div className="flex items-center space-x-4">
            {hoverData.psiExp !== undefined && (
              <span>
                Ψ_exp = <b className="text-amber-400">{hoverData.psiExp.toFixed(2)}°</b>
              </span>
            )}
            {hoverData.psiCalc !== undefined && (
              <span>
                Ψ_calc = <b className="text-cyan-400">{hoverData.psiCalc.toFixed(2)}°</b>
              </span>
            )}
            {hoverData.deltaExp !== undefined && (
              <span>
                Δ_exp = <b className="text-amber-400">{hoverData.deltaExp.toFixed(2)}°</b>
              </span>
            )}
            {hoverData.deltaCalc !== undefined && (
              <span>
                Δ_calc = <b className="text-cyan-400">{hoverData.deltaCalc.toFixed(2)}°</b>
              </span>
            )}
            {hoverData.psiRes !== undefined && (
              <span>
                R_Ψ = <b className="text-slate-200">{hoverData.psiRes.toFixed(3)}°</b>
              </span>
            )}
          </div>
        </div>
      )}

      {/* Grid of Plots based on active tab */}
      <div hidden={opticalTab} className="flex-1 flex flex-col gap-3 overflow-hidden">
        {settings.activeTab === 'both' && (
          <>
            <div className="plot-grid flex-1 grid grid-cols-1 md:grid-cols-2 gap-3 min-h-0">
              {renderPlot('Ψ (Psi) 光譜響應曲線', 'Ψ 振幅角 (度 °)', 'psi')}
              {renderPlot('Δ (Delta) 相位差光譜', 'Δ 相位角 (度 °)', 'delta')}
            </div>
            {settings.showResiduals && (
              <div className="plot-grid h-44 grid grid-cols-1 md:grid-cols-2 gap-3 shrink-0">
                {renderPlot('Ψ 擬合殘差 (Calc - Exp)', '殘差 ΔΨ (°)', 'residual_psi')}
                {renderPlot('Δ 擬合殘差 (Calc - Exp)', '殘差 ΔΔ (°)', 'residual_delta')}
              </div>
            )}
          </>
        )}

        {settings.activeTab === 'psi' && (
          <div className="plot-grid flex-1 flex flex-col gap-3 min-h-0">
            {renderPlot('Ψ (Psi) 光譜響應曲線', 'Ψ 振幅角 (度 °)', 'psi')}
            {settings.showResiduals && (
              <div className="plot-grid h-44 shrink-0">
                {renderPlot('Ψ 擬合殘差 (Calc - Exp)', '殘差 ΔΨ (°)', 'residual_psi')}
              </div>
            )}
          </div>
        )}

        {settings.activeTab === 'delta' && (
          <div className="plot-grid flex-1 flex flex-col gap-3 min-h-0">
            {renderPlot('Δ (Delta) 相位差光譜', 'Δ 相位角 (度 °)', 'delta')}
            {settings.showResiduals && (
              <div className="plot-grid h-44 shrink-0">
                {renderPlot('Δ 擬合殘差 (Calc - Exp)', '殘差 ΔΔ (°)', 'residual_delta')}
              </div>
            )}
          </div>
        )}

        {settings.activeTab === 'residuals' && (
          <div className="plot-grid flex-1 grid grid-cols-1 md:grid-cols-2 gap-3 min-h-0">
            {renderPlot('Ψ 殘差分佈 (R_Ψ)', '殘差 ΔΨ (°)', 'residual_psi')}
            {renderPlot('Δ 殘差分佈 (R_Δ)', '殘差 ΔΔ (°)', 'residual_delta')}
          </div>
        )}
      </div>
      <div hidden={!opticalTab} className="optical-tab-content">
        <OpticalConstantsPanel project={opticalProject} busy={opticalBusy} view={view} autoNk={autoNk}/>
      </div>
    </main>
  );
};
