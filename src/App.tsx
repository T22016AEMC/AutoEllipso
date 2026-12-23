import {describeSubstrateOxide} from './solver/substrateOxide';
import {createUserProject,projectWithImportedCsv} from './data/userProjects';
import {defaultOpticalExport} from './fitting/fitPresentation';
/**
 * Thin-Film Ellipsometry Fitting Tool - Main Application
 * Scientific workstation uniting Optical Models, Multilayer TMM Solvers,
 * Manual Parameter Tuning, and Bounded Levenberg-Marquardt Auto-Fitting.
 */
import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import {
  EllipsometryProject,
  Layer,
  Ambient,
  Substrate,
  ExperimentDataset,
  VisualizationSettings,
} from './types/ellipsometry';
import {
  createSiO2OnSiProject,
  createMultiAoiSiO2OnSiProject,
  createTiO2OnSiProject,
} from './data/defaultProjects';
import { calculateSpectrum } from './solver/calculator';
import {
  computeResidualMetrics,
  computeMultiAoiResidualMetrics,
  ResidualMetrics,
  MultiAoiResidualMetrics,
} from './fitting/residual';
import { runAutoFit } from './fitting/engine';
import { runAutomatedEllipsometryFit, WorkflowProgress } from './fitting/autoWorkflow';
import { modelRegistry } from './modelRegistry/registry';
import {
  exportProjectJson,
  exportResultsCsv,
  exportOpticalConstantsCsv,
  exportFittedCurveCsv,
  exportFittedParametersJson,
  exportFullFitResultCsv,
  importProjectJson,
} from './data/export';

// Components
import { TopToolbar } from './components/TopToolbar';
import { SampleStackPanel } from './components/SampleStackPanel';
import { VisualizerPanel } from './components/VisualizerPanel';
import { LayerParamPanel } from './components/LayerParamPanel';
import { FittingStatusBottomBar } from './components/FittingStatusBottomBar';
import { CsvImportModal } from './components/CsvImportModal';
import { ModelLibraryModal } from './components/ModelLibraryModal';
import { UnitTestsModal } from './components/UnitTestsModal';
import { FittingStrategyModal } from './components/FittingStrategyModal';
import { FinalFitResultModal } from './components/FinalFitResultModal';
const ExpertFittingPanel = React.lazy(() => import('./components/ExpertFittingPanel').then(m=>({default:m.ExpertFittingPanel})));
import { useBrowserCompute } from './hooks/useBrowserCompute';
import { downloadValidationReport } from './data/validationReport';
import type { Progress } from './workers/protocol';
import { ImportModal } from './unified/ImportModal';
import type { SharedProject } from './unified/useSharedProject';

/** variant 'manualOnly': the 「手動擬合」 tab — starts in manual mode and hides the old automatic mode (the 自動擬合 tab now has its own page). */
interface AppProps { variant?: 'full' | 'manualOnly'; /** The project shared with the auto-fit page (one dataset for both pages). */ shared?: SharedProject }
export default function App(props: AppProps = {}) {
  return props.shared ? <AppBody {...props} compute={props.shared.compute} /> : <AppStandalone {...props} />;
}
function AppStandalone(props: AppProps) {
  // Initialize with standard 100 nm SiO2 on Si benchmark sample
  const compute = useBrowserCompute(() => location.hash==='#empty'?createUserProject():createSiO2OnSiProject());
  return <AppBody {...props} compute={compute} />;
}
function AppBody({ variant = 'full', shared, compute }: AppProps & { compute: ReturnType<typeof useBrowserCompute> }) {
  const manualOnly = variant === 'manualOnly';
  const [oxideNotice,setOxideNotice]=useState('');
  const { project, setProject } = compute;
  const importSequence = useRef(0);
  const [resultViewRevision, setResultViewRevision] = useState(0);
  const automaticBusy = useRef(false);

  // Currently selected layer/ambient/substrate in the sample stack
  const [selectedTarget, setSelectedTarget] = useState<string | 'ambient' | 'substrate'>(
    () => project.layers[0]?.id || 'layer_sio2'
  );

  // Modals state
  const [csvModalOpen, setCsvModalOpen] = useState(false);
  const [modelLibraryOpen, setModelLibraryOpen] = useState(false);
  const [testsModalOpen, setTestsModalOpen] = useState(false);
  const [strategyModalOpen, setStrategyModalOpen] = useState(false);
  const [resultModalOpen, setResultModalOpen] = useState(false);
  const [mode, setMode] = useState<'automatic' | 'manual'>(manualOnly ? 'manual' : 'automatic');
  const [manualVisited, setManualVisited] = useState(manualOnly);
  const [manualStage, setManualStage] = useState<number | null>(null);
  const [manualProgress, setManualProgress] = useState<WorkflowProgress | null>(null);
  const changeMode = (next: 'automatic' | 'manual') => {
    if (next === 'manual') setManualVisited(true);
    setMode(next);
  };
  const manualForwardError=compute.error;

  // Optimizer running state
  const [isFitting, setIsFitting] = useState(false);
  const [currentIter, setCurrentIter] = useState(0);
  const [liveCost, setLiveCost] = useState(0);
  const [prevCost, setPrevCost] = useState<number | null>(null);
  const [liveParams, setLiveParams] = useState<{ name: string; value: number }[]>([]);
  const [paramHistory, setParamHistory] = useState<{ [name: string]: number[] }>({});
  const [workflowProgress, setWorkflowProgress] = useState<WorkflowProgress | null>(null);
  const [pipelineCache,setPipelineCache]=useState<{result:EllipsometryProject['fittingResult'];data:any}|null>(null);
  const pipelineData=project.fittingResult&&pipelineCache?.result===project.fittingResult?pipelineCache.data:null;
  const finalOpticalConstants=project.fittingResult?.finalOpticalConstants??[];
  useEffect(()=>{if(!project.expert&&project.automaticFit?.invalidation&&!project.fittingResult){setWorkflowProgress(null);setResultModalOpen(false);}},[project.expert,project.automaticFit,project.fittingResult]);
  const requireCurrentFit=()=>{if(!project.expert&&project.automaticFit?.invalidation&&!project.fittingResult)throw new Error('Automatic 結果已失效，請重新擬合；驗證報告可查看失效原因。');};
  const shouldStopRef = useRef<boolean>(false);

  // Hidden file input for opening project JSON
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Calculate current residual metrics (with Multi-AOI support)
  const residualMetrics: MultiAoiResidualMetrics = useMemo(() => {
    if (!project.experimentData || project.experimentData.points.length === 0) {
      return {
        mse: 0,
        rmse: 0,
        rawMse: 0,
        rawRmse: 0,
        weightedMse: 0,
        weightedRmse: 0,
        chiSquare: 0,dof:1,underdetermined:true,mseWoollam:0,reducedChiSquare:0,weightingMode:'uniform',
        psiMse: 0,
        deltaMse: 0,
        totalPoints: 0,
        fittingMode: 'single_aoi',
        selectedAois: [],
        perAoi: {},
      };
    }
    return computeMultiAoiResidualMetrics(
      project.experimentData.points,
      project.fittingConfig.activeFitAois,
      project.fittingConfig.fitWeighting,project.fittingConfig.psiWeight,project.fittingConfig.deltaWeight,project.fittingResult?.numParameters??0
    );
  }, [project.experimentData, project.fittingConfig, project.fittingResult]);

  // Recalculate optical spectrum with current parameter values (Manual Mode)
  const handleManualCalculate = () => compute.refresh(0);

  // Run Automated Closed-Loop Ellipsometry Fit (Strict 5-Stage Pipeline)
  const recordProgressParams=(params:{name:string;value:number}[])=>{
    setLiveParams(params);
    setParamHistory(previous=>{const next={...previous};for(const p of params){const history=next[p.name]??[];
      if(!history.length||Math.abs(history[history.length-1]-p.value)>1e-4)next[p.name]=[...history,p.value];}
      return next;});
  };
  const handleAutoFit = async () => {
    if(automaticBusy.current || compute.busy)return;
    if(!project.experimentData?.points.length){alert('請先匯入實驗數據');return;}
    automaticBusy.current=true;setIsFitting(true);setCurrentIter(0);setWorkflowProgress(null);setParamHistory({});
    try {
      const output=await compute.run('automatic',undefined,undefined,(progress:Progress)=>{
        setCurrentIter(progress.iteration);setLiveCost(progress.currentMse);
        if('stage' in progress){setWorkflowProgress(progress);if(progress.currentParams)recordProgressParams(progress.currentParams);}
        else if('paramValues' in progress)recordProgressParams(progress.paramValues);
      });
      setPipelineCache({result:output.project?.fittingResult??null,data:output.workflow?.pipelineData??null});setResultModalOpen(true);
    }catch(e){if(typeof e==='object'&&e!==null&&'completedResults' in e)setProject(previous=>({...previous,fittingResult:null,automaticPartialResults:{message:String(e),completedResults:e.completedResults,numericalFailures:'numericalFailures' in e?e.numericalFailures:undefined}}));if(!(typeof e==='object'&&e!==null&&'name' in e&&e.name==='AbortError'))alert('擬合失敗: '+String(e));}
    finally{automaticBusy.current=false;setIsFitting(false);}
  };

  // Free-form comparison on demand: the same fitted result, computed in the compute Worker, cancellable.
  const [freeFormRun,setFreeFormRun]=useState<{busy:boolean;message?:string;error?:string}>({busy:false});
  const handleComputeFreeForm=async()=>{
    if(automaticBusy.current||compute.busy)return;
    setFreeFormRun({busy:true});
    try {
      const output=await compute.run('free-form',undefined,undefined,(progress:Progress)=>{if('stage' in progress)setFreeFormRun(r=>({...r,message:progress.message}));});
      setPipelineCache(cache=>cache?{...cache,result:output.project?.fittingResult??cache.result}:cache);
      setFreeFormRun({busy:false});
    }catch(e){setFreeFormRun({busy:false,...(typeof e==='object'&&e!==null&&'name' in e&&e.name==='AbortError'?{}:{error:String(e)})});}
  };

  const handleValidationReport=async()=>{
    try{const output=await compute.run('validation');downloadValidationReport(output.report);}
    catch(e){if(!(typeof e==='object'&&e!==null&&'name' in e&&e.name==='AbortError'))alert('驗證報告失敗: '+String(e));}
  };

  // Export Optical Constants (n, k) vs Wavelength CSV
  const handleExportNk = () => {
    try {
      requireCurrentFit();
      if (!project.expert && project.fittingResult && finalOpticalConstants && finalOpticalConstants.length > 0) {
        const selected=defaultOpticalExport({...project.fittingResult,finalOpticalConstants});
        exportOpticalConstantsCsv(selected.points!,'AutoEllipso_optical_constants.csv',selected.source,project.fittingResult?.substrateOxide??describeSubstrateOxide(project.substrate),project.fittingResult??{},project.fittingResult?.genOsc);
        return;
      }

      // If workflow has not run yet, extract from current primary layer model
      const targetLayer = project.layers[0];
      if (!targetLayer) {
        alert('無膜層可匯出光學常數');
        return;
      }
      const modelDef = modelRegistry.get(targetLayer.modelId);
      if (!modelDef) {
        alert('找不到該膜層之色散模型');
        return;
      }
      const paramRecord: Record<string, number> = {};
      for (const [k, p] of Object.entries(targetLayer.parameters)) {
        paramRecord[k] = p.current;
      }
      const wls = project.experimentData?.points.map((p) => p.wavelength) || [];
      const uniqueWls = Array.from(new Set(wls)).sort((a, b) => a - b);
      const pointsNk = uniqueWls.map((wl) => {
        const opt = modelDef.calculate(wl, paramRecord);
        return { wavelength: wl, n: opt.n, k: opt.k };
      });
      exportOpticalConstantsCsv(pointsNk.map(q=>({...q,fitAdequacy:project.fittingResult?.fitAdequacy})), `${project.name}_${targetLayer.name}_nk`,'physical',project.fittingResult?.substrateOxide??describeSubstrateOxide(project.substrate),project.fittingResult??{},project.fittingResult?.genOsc);
    } catch (err: any) {
      alert('匯出 n/k 失敗: ' + err.message);
    }
  };

  // Export Fitted Curve CSV (AutoEllipso_fitted_curve.csv)
  const handleExportFittedCurve = async () => {
    try {
      requireCurrentFit();
      exportFittedCurveCsv(await compute.ensureForward());
    } catch (err: any) {
      alert('匯出擬合曲線失敗: ' + err.message);
    }
  };

  // Export Fitted Parameters JSON (AutoEllipso_fitted_parameters.json)
  const handleExportParametersJson = async () => {
    try {
      requireCurrentFit();
      exportFittedParametersJson(await compute.ensureForward(), pipelineData);
    } catch (err: any) {
      alert('匯出擬合參數 JSON 失敗: ' + err.message);
    }
  };

  // Export Full Fit Report CSV (Header with final thickness/parameters + Point-by-point columns)
  const handleExportFullReport = () => {
    try {
      requireCurrentFit();
      const optMap = new Map<number, { n: number; k: number }>();
      if (finalOpticalConstants && finalOpticalConstants.length > 0) {
        for (const pt of finalOpticalConstants) {
          optMap.set(pt.wavelength, { n: pt.n, k: pt.k });
        }
      }
      exportFullFitResultCsv(project, project.layers[0], optMap);
    } catch (err: any) {
      alert('匯出完整擬合報告失敗: ' + err.message);
    }
  };

  // Toggle active AOI for Multi-AOI fitting
  const handleToggleFitAoi = (aoi: number) => {
    const allAois = project.experimentData?.angles || [];
    const currentActive = project.fittingConfig.activeFitAois || allAois;
    let nextActive: number[];
    if (currentActive.includes(aoi)) {
      if (currentActive.length <= 1) {
        return; // Retain at least one angle
      }
      nextActive = currentActive.filter((a) => a !== aoi);
    } else {
      nextActive = [...currentActive, aoi].sort((a, b) => a - b);
    }

    setProject((prev) => ({
      ...prev,
      fittingConfig: {
        ...prev.fittingConfig,
        activeFitAois: nextActive,
      },
    }));
  };

  const handleSelectAllFitAois = (all: boolean) => {
    const allAois = project.experimentData?.angles || [];
    const nextActive = all ? allAois : allAois.slice(0, 1);
    setProject((prev) => ({
      ...prev,
      fittingConfig: {
        ...prev.fittingConfig,
        activeFitAois: nextActive,
      },
    }));
  };

  // Stop running optimizer
  const handleStopFit = () => {
    shouldStopRef.current = true;
    compute.cancel();
  };

  // Project Templates
  const handleNewProject = (template: 'sio2_multi' | 'sio2' | 'tio2' | 'blank') => {
    if (shared) { shared.newProject(template); importSequence.current++; setResultViewRevision(v=>v+1); return; }
    setOxideNotice('');
    importSequence.current++;
    setResultViewRevision(v=>v+1);
    if (template === 'sio2_multi') {
      const p = createMultiAoiSiO2OnSiProject();
      setProject(p);
      setSelectedTarget(p.layers[0]?.id || 'layer_sio2_multi');
    } else if (template === 'sio2') {
      const p = createSiO2OnSiProject();
      setProject(p);
      setSelectedTarget(p.layers[0]?.id || 'layer_sio2');
    } else if (template === 'tio2') {
      const p = createTiO2OnSiProject();
      setProject(p);
      setSelectedTarget(p.layers[0]?.id || 'layer_tio2');
    } else {
      const p = createUserProject();
      setProject(p);
      setSelectedTarget(p.layers[0]?.id || 'ambient');
    }
  };

  // Save Project JSON
  const handleSaveProject = () => {
    exportProjectJson(project);
  };

  // Open Project JSON
  const handleOpenProjectClick = () => {
    fileInputRef.current?.click();
  };

  const handleProjectFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const sequence=++importSequence.current, inputVersion=compute.revision.current;
    const reader = new FileReader();
    reader.onerror=()=>alert('無法讀取專案檔案');
    reader.onload = async (event) => {
      if(sequence!==importSequence.current||inputVersion!==compute.revision.current)return;
      try {
        const content = event.target?.result as string;
        let legacyProject = false;
        const loadedProj = shared ? shared.openProject(content, () => { legacyProject = true; }) : importProjectJson(content, () => { legacyProject = true; });
        setOxideNotice('');
        // Forward evaluation is performed in the dedicated browser worker.
        setProject(loadedProj);
        setResultViewRevision(v=>v+1);
        setSelectedTarget(loadedProj.layers[0]?.id || 'ambient');
        setPipelineCache(null);setWorkflowProgress(null);setLiveCost(0);setPrevCost(null);setParamHistory({});setResultModalOpen(false);
        if (legacyProject) {
          await compute.ensureForward();
          if (sequence === importSequence.current) alert('此專案由舊版建立。舊版 Δ 計算慣例與量測儀器相反，模擬曲線已依新慣例重算；先前的擬合參數是在錯誤慣例下得到，請重新擬合。');
        }
      } catch (err: any) {
        if (err.name === 'AbortError') return;
        alert('專案載入失敗: ' + err.message);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  // Export results CSV
  const handleExportResults = async () => {
    try {
      exportResultsCsv(await compute.ensureForward());
    } catch (err: any) {
      alert(err.message);
    }
  };

  // Handle experimental CSV import
  const handleImportCsvSuccess = (dataset: ExperimentDataset) => {
    importSequence.current++;
    setResultViewRevision(v=>v+1);
    if(project.substrate.modelId==='tabulated_si'&&!project.substrate.oxide?.userSet)setOxideNotice('已套用 Native–Jellison 公開代理，固定 1 nm 氧化層');
    setProject(prev=>projectWithImportedCsv(prev,dataset,true,true));
  };

  // Layer stack operations
  const handleAddLayer = () => {
    const newId = `layer_${Date.now()}`;
    const newLayer: Layer = {
      id: newId,
      name: `薄膜層 ${project.layers.length + 1}`,
      materialName: '介電質薄膜 (Dielectric)',
      thickness: 50.0,
      thicknessFit: true,
      thicknessMin: 1.0,
      thicknessMax: 300.0,
      thicknessInitial: 50.0,
      modelId: 'cauchy',
      parameters: modelRegistry.createParameterSet('cauchy'),
    };

    const newLayers = [...project.layers, newLayer];
    const updatedPoints=project.experimentData?.points??[];

    setProject((prev) => ({
      ...prev,
      layers: newLayers,
      experimentData: prev.experimentData
        ? { ...prev.experimentData, points: updatedPoints }
        : null,
    }));
    setSelectedTarget(newId);
  };

  const handleDeleteLayer = (id: string) => {
    if (project.layers.length <= 1) return;
    const newLayers = project.layers.filter((l) => l.id !== id);

    const updatedPoints=project.experimentData?.points??[];

    setProject((prev) => ({
      ...prev,
      layers: newLayers,
      experimentData: prev.experimentData
        ? { ...prev.experimentData, points: updatedPoints }
        : null,
    }));
    if (selectedTarget === id) {
      setSelectedTarget(newLayers[0]?.id || 'ambient');
    }
  };

  const handleDuplicateLayer = (id: string) => {
    const target = project.layers.find((l) => l.id === id);
    if (!target) return;

    const newId = `layer_${Date.now()}`;
    const duplicated: Layer = {
      ...target,
      id: newId,
      name: `${target.name} (副本)`,
      parameters: JSON.parse(JSON.stringify(target.parameters)),
    };

    const newLayers = [...project.layers, duplicated];
    const updatedPoints=project.experimentData?.points??[];

    setProject((prev) => ({
      ...prev,
      layers: newLayers,
      experimentData: prev.experimentData
        ? { ...prev.experimentData, points: updatedPoints }
        : null,
    }));
    setSelectedTarget(newId);
  };

  const handleMoveLayerUp = (index: number) => {
    if (index === 0) return;
    const copy = [...project.layers];
    const temp = copy[index - 1];
    copy[index - 1] = copy[index];
    copy[index] = temp;

    const updatedPoints=project.experimentData?.points??[];

    setProject((prev) => ({
      ...prev,
      layers: copy,
      experimentData: prev.experimentData
        ? { ...prev.experimentData, points: updatedPoints }
        : null,
    }));
  };

  const handleMoveLayerDown = (index: number) => {
    if (index >= project.layers.length - 1) return;
    const copy = [...project.layers];
    const temp = copy[index + 1];
    copy[index + 1] = copy[index];
    copy[index] = temp;

    const updatedPoints=project.experimentData?.points??[];

    setProject((prev) => ({
      ...prev,
      layers: copy,
      experimentData: prev.experimentData
        ? { ...prev.experimentData, points: updatedPoints }
        : null,
    }));
  };

  const handleUpdateLayer = (updatedLayer: Layer) => {
    const newLayers = project.layers.map((l) => (l.id === updatedLayer.id ? updatedLayer : l));

    // Dynamic reactive recalculation
    const updatedPoints=project.experimentData?.points??[];

    setProject((prev) => ({
      ...prev,
      layers: newLayers,
      experimentData: prev.experimentData
        ? { ...prev.experimentData, points: updatedPoints }
        : null,
    }));
  };

  const handleUpdateAmbient = (updatedAmbient: Ambient) => {
    const updatedPoints=project.experimentData?.points??[];

    setProject((prev) => ({
      ...prev,
      ambient: updatedAmbient,
      experimentData: prev.experimentData
        ? { ...prev.experimentData, points: updatedPoints }
        : null,
    }));
  };

  const handleUpdateSubstrate = (updatedSubstrate: Substrate) => {
    if(updatedSubstrate.oxide?.userSet)setOxideNotice('');
    const updatedPoints=project.experimentData?.points??[];

    setProject((prev) => ({
      ...prev,
      substrate: updatedSubstrate,
      experimentData: prev.experimentData
        ? { ...prev.experimentData, points: updatedPoints }
        : null,
    }));
  };

  const handleUpdateSettings = (newSettings: VisualizationSettings) => {
    setProject((prev) => ({
      ...prev,
      visualizationSettings: newSettings,
    }));
  };

  return (
    <div className="app-shell flex flex-col h-screen w-screen overflow-hidden bg-slate-950 font-sans text-slate-100">
      {/* Hidden File Input for Opening Projects */}
      <input
        type="file"
        ref={fileInputRef}
        onChange={handleProjectFileChange}
        accept=".json"
        className="hidden"
      />

      {/* Top Application Toolbar */}
      <TopToolbar
        project={project}
        isFitting={isFitting || compute.busy}
        mode={mode}
        onModeChange={changeMode}
        manualOnly={manualOnly}
        onNewProject={handleNewProject}
        onOpenProject={handleOpenProjectClick}
        onSaveProject={handleSaveProject}
        onOpenCsvModal={() => setCsvModalOpen(true)}
        onExportResults={handleExportFittedCurve}
        onExportNk={handleExportNk}
        onExportParametersJson={handleExportParametersJson}
        onAutoFit={handleAutoFit}
        onStopFit={handleStopFit}
        onOpenModelLibrary={() => setModelLibraryOpen(true)}
        onOpenTestsModal={() => setTestsModalOpen(true)}
        onOpenStrategyModal={() => setStrategyModalOpen(true)}
      />

      {/* Automated Closed-Loop Workflow Stage Indicator */}
      {(isFitting || workflowProgress) && (
        <div role="status" aria-label="自動擬合進度" className="ui1-surface workflow-summary bg-slate-900 border-b border-cyan-900/50 px-4 py-2 flex flex-col xl:flex-row items-center justify-between text-xs font-mono shrink-0 shadow-inner gap-2">
          {/* Left: Stage Name & Message */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="flex items-center space-x-1.5 font-bold text-cyan-400 bg-slate-800/80 px-2 py-0.5 rounded border border-cyan-900/60">
              <span className={`w-2 h-2 rounded-full bg-cyan-400 ${isFitting ? 'animate-ping' : ''}`} />
              <span>
                階段 [{workflowProgress?.stepNumber || 1}/{workflowProgress?.totalSteps || 7}]
              </span>
            </span>

            <span className="text-slate-100 font-sans font-semibold">
              {workflowProgress?.stageName || '初始化管線...'}
            </span>

            {workflowProgress?.currentModelName && (
              <span className="px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-cyan-300 text-[11px]">
                模型: {workflowProgress.currentModelName}
              </span>
            )}

            <span className="text-slate-400 text-[11px] truncate max-w-md">
              {workflowProgress?.message}
            </span>
          </div>

          {/* Right: Rich Telemetry Grid (Current MSE, Best MSE, Target, Thickness, Knots, Oscillators) */}
          <div className="flex flex-wrap items-center gap-3">
            {workflowProgress && (
              <>
                <div className="flex items-center space-x-2 text-[11px]">
                  <span className="text-slate-400">
                    膜厚: <b className="text-cyan-300">{workflowProgress.currentThickness.toFixed(2)} nm</b>
                  </span>

                  <span className="text-slate-400">
                    當前 {project.expert||project.fittingConfig.fitObjective==='psiDelta'?'MSE (Woollam)':'手冊 MSE'}: <b className="text-amber-400">{workflowProgress.currentMse.toFixed(4)}</b>
                  </span>

                  <span className="text-slate-400">
                    最佳 {project.expert||project.fittingConfig.fitObjective==='psiDelta'?'MSE (Woollam)':'手冊 MSE'}: <b className="text-emerald-400">{workflowProgress.bestMse.toFixed(4)}</b>
                  </span>

                  <span className="text-slate-400">
                    擬合充分性由最終統計評估
                  </span>

                  {workflowProgress.oscillatorsCount !== undefined && (
                    <span className="text-slate-400">
                      振盪子:{' '}
                      <b className="text-slate-200">
                        {workflowProgress.oscillatorsCount}/{workflowProgress.maxOscillators ?? 3}
                      </b>
                    </span>
                  )}

                  {workflowProgress.bsplineKnots !== undefined && (
                    <span className="text-slate-400">
                      Knots:{' '}
                      <b className="text-slate-200">
                        {workflowProgress.bsplineKnots}/{workflowProgress.maxBsplineKnots ?? 40}
                      </b>
                    </span>
                  )}

                  {workflowProgress.multiStartRun !== undefined && (
                    <span className="text-rose-400 bg-rose-950/40 px-1 rounded border border-rose-900/60">
                      Multi-start: {workflowProgress.multiStartRun}/{workflowProgress.totalMultiStartRuns}
                    </span>
                  )}
                </div>

                {/* Progress bar */}
                <div className="w-24 bg-slate-800 rounded-full h-2 overflow-hidden border border-slate-700">
                  <div
                    className="bg-gradient-to-r from-cyan-500 to-emerald-400 h-full transition-all duration-300"
                    style={{ width: `${Math.min(100, Math.max(5, workflowProgress.progressPercent))}%` }}
                  />
                </div>
                <span className="text-cyan-400 font-bold">{Math.round(workflowProgress.progressPercent)}%</span>

                {/* Quick Results Modal Opener button */}
                {project.fittingResult && (
                  <button
                    onClick={() => setResultModalOpen(true)}
                    className="px-2 py-0.5 rounded bg-cyan-900/60 hover:bg-cyan-800 text-cyan-200 border border-cyan-700 text-[11px] font-sans transition-colors"
                  >
                    檢視成果報告
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}


      {/* Main Workspace: Left Stack Panel + Center Visualizer + Right Parameter Panel */}
      <div className="ui1-surface privacy-bar flex flex-wrap gap-3 items-center px-4 py-1 bg-slate-900 text-slate-200 text-sm">
        <span className="text-xs">資料只在本分頁記憶體；未儲存、不上傳。</span>
        <button aria-label="Download Validation Report" data-testid="download-validation-report" className="px-2 py-1 border border-slate-600 rounded" disabled={compute.busy} onClick={handleValidationReport}>下載驗證報告</button>
        <button className="px-2 py-1 border border-slate-600 rounded" onClick={()=>{compute.cancel();importSequence.current++;if(shared){shared.newProject('blank');return;}setMode('automatic');setProject(createUserProject());setSelectedTarget('ambient');location.hash='empty';location.reload();}}>清除本分頁資料</button>
        {compute.forwardPending && <span role="status" className="text-amber-300">完整 TMM 重算中；目前 Ψ/Δ 曲線為上一輪。</span>}
        {manualForwardError && <span role="alert" className="text-red-400">{manualForwardError}</span>}
      </div>
      {manualStage !== null && <div className="ui1-surface workflow-summary" role="status" aria-label="手動擬合進度">
        手動擬合 · 步驟 {manualStage+1} · {manualProgress
          ? `迭代 ${manualProgress.iteration} · ${project.fittingConfig.fitObjective==='psiDelta'?'舊 Ψ／Δ 最佳化指標':'手冊 MSE'} ${manualProgress.currentMse.toPrecision(7)} · 最佳值 ${manualProgress.bestMse.toPrecision(7)}`
          : '準備中…'}
      </div>}
      <section id="manual-mode-panel" className="mode-panel manual-mode-card" role="tabpanel" aria-labelledby="manual-mode-tab" hidden={mode !== 'manual'}>
        {manualVisited && <React.Suspense fallback={<p>載入手動分步擬合…</p>}><ExpertFittingPanel project={project} onChange={setProject} disabled={isFitting}
          onCancel={compute.cancel}
          onRunStage={async(stage,onProgress)=>{
            setManualStage(stage);
            try {await compute.run('manual-stage',stage,undefined,p=>{if('stage' in p){onProgress(p);setManualProgress(p);}});}
            finally {setManualStage(null);setManualProgress(null);}
          }}/></React.Suspense>}
      </section>
      <section id="automatic-mode-panel" className="mode-panel" role="tabpanel" aria-labelledby="automatic-mode-tab" hidden={mode !== 'automatic'}>
      <div className="fit-context px-4 py-2 text-sm" role="status">
        <p className="current-project-name" aria-label="目前專案名稱">目前專案名稱：<span>{project.name}</span></p>
        <span className="fit-range">擬合範圍：{project.fittingConfig.fitWavelengthMin??project.experimentData?.wavelengthMin??'—'}–{project.fittingConfig.fitWavelengthMax??project.experimentData?.wavelengthMax??'—'} nm；AOI：{(project.fittingConfig.activeFitAois??project.experimentData?.angles??[]).join(' / ')}°</span>
        {!project.expert&&project.fittingResult&&<button className="ml-3 rounded border px-3 py-1" onClick={()=>setResultModalOpen(true)}>檢視 Automatic 手冊結果</button>}
        {project.automaticPartialResults&&<p role="alert">數值問題：已保留完成的 B-spline／Gen-Osc 階段，請下載驗證報告；沒有有效最終物理結果。{project.automaticPartialResults.message}</p>}
        {project.importWarnings?.map((warning,i)=><p key={i} role="alert" className="text-amber-400">{warning}</p>)}
        {project.automaticFit?.invalidation&&<p role="alert" className="text-amber-400">上次 Automatic 結果已失效：{project.automaticFit.invalidation.reasons.join('、')}。請重新擬合；不沿用舊結果。</p>}
        {project.fittingResult?.execution?.startingRange.warning&&<p role="alert" className="text-amber-400">{project.fittingResult.execution.startingRange.warning}</p>}
      </div>
      <nav className="ui1-surface mobile-workspace-nav" aria-label="Workspace sections"><a href="#spectra-panel">Ψ/Δ 圖表</a><a href="#stack-panel">膜層</a><a href="#parameter-panel">參數</a></nav>
      <div className="workspace flex-1 flex overflow-hidden min-h-0">
        <SampleStackPanel
          onUpdateSubstrate={handleUpdateSubstrate}
          oxideNotice={oxideNotice}
          sampleStructure={project.fittingConfig.sampleStructure ?? 'single_layer'}
          onToggleSampleStructure={(mode) =>
            setProject((prev) => ({
              ...prev,
              fittingConfig: { ...prev.fittingConfig, sampleStructure: mode },
            }))
          }
          ambient={project.ambient}
          layers={project.layers}
          substrate={project.substrate}
          selectedLayerId={selectedTarget}
          onSelectLayer={setSelectedTarget}
          onAddLayer={handleAddLayer}
          onDeleteLayer={handleDeleteLayer}
          onDuplicateLayer={handleDuplicateLayer}
          onMoveLayerUp={handleMoveLayerUp}
          onMoveLayerDown={handleMoveLayerDown}
        />

        <LayerParamPanel
          points={project.experimentData?.points??[]}
          selectedTarget={selectedTarget}
          ambient={project.ambient}
          layers={project.layers}
          substrate={project.substrate}
          onUpdateAmbient={handleUpdateAmbient}
          onUpdateLayer={handleUpdateLayer}
          onUpdateSubstrate={handleUpdateSubstrate}
          onManualCalculate={handleManualCalculate}
        />

        <VisualizerPanel
          viewRevision={resultViewRevision}
          opticalProject={project}
          opticalBusy={isFitting || compute.busy}
          points={project.experimentData?.points || []}
          angles={project.experimentData?.angles || [70.0]}
          settings={project.visualizationSettings}
          onUpdateSettings={handleUpdateSettings}
          activeFitAois={project.fittingConfig.activeFitAois}
          onToggleFitAoi={handleToggleFitAoi}
          onSelectAllFitAois={handleSelectAllFitAois}
          perAoiMetrics={residualMetrics.perAoi}
        />
      </div>

      </section>

      {/* Bottom Status & Optimizer Metrics Bar */}
      <FittingStatusBottomBar
        automaticObjective={project.expert?undefined:project.fittingConfig.fitObjective??'ncs'}
        metrics={residualMetrics}
        fittingResult={project.fittingResult}
        isFitting={isFitting}
        currentIter={currentIter}
        liveCost={liveCost}
        prevCost={prevCost}
        liveParams={liveParams}
        paramHistory={paramHistory}
        activeFitAois={project.fittingConfig.activeFitAois}
      />

      {/* Modals */}
      <FittingStrategyModal
        isOpen={strategyModalOpen}
        onClose={() => setStrategyModalOpen(false)}
        config={project.fittingConfig}
        points={project.experimentData?.points??[]}
        aois={project.experimentData?.angles??[]}
        onUpdateConfig={(newConfig) =>
          setProject((prev) => ({
            ...prev,
            fittingConfig: newConfig,
          }))
        }
        onStartFit={handleAutoFit}
        isFitting={isFitting}
        substrate={project.substrate}
        ambient={project.ambient}
        onUpdateSubstrate={handleUpdateSubstrate}
      />

      {project.fittingResult && (
        <FinalFitResultModal
          automatic={!project.expert}
          isOpen={resultModalOpen}
          onClose={() => setResultModalOpen(false)}
          fittingResult={project.fittingResult}
          primaryLayer={project.layers[0]}
          onExportNk={handleExportNk}
          onExportFullReport={handleExportFittedCurve}
          onExportParametersJson={handleExportParametersJson}
          freeForm={{onCompute:handleComputeFreeForm,onCancel:compute.cancel,busy:freeFormRun.busy,message:freeFormRun.message,error:freeFormRun.error}}
        />
      )}

      {shared ? <ImportModal open={csvModalOpen} onClose={() => setCsvModalOpen(false)} onImported={d => { importSequence.current++; setResultViewRevision(v=>v+1); shared.importData(d); }} /> : <CsvImportModal
        isOpen={csvModalOpen}
        onClose={() => setCsvModalOpen(false)}
        onImportSuccess={handleImportCsvSuccess}
      />}

      <ModelLibraryModal
        isOpen={modelLibraryOpen}
        onClose={() => setModelLibraryOpen(false)}
      />

      <UnitTestsModal
        isOpen={testsModalOpen}
        onClose={() => setTestsModalOpen(false)}
      />
    </div>
  );
}
