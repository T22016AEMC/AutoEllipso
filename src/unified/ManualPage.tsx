/**
 * 「手動擬合」: one main screen like CompleteEASE (model on top, charts below). Its toolbar, import, project files, 擬合設定 and
 * downloads are the auto-fit page's; the calculation is src/autofit (same functions as the auto page).
 */
import React, { useMemo, useRef, useState } from 'react';
import { download, efitLayerTag, efitNkCsv, nkCsv, psiDeltaCsv, summaryText, UNDETERMINED_FILE_SUFFIX, unusableReason } from '../autofit/exports';
import { evaluateState, type ManualFitState } from '../autofit/manualFit';
import type { AutofitResult } from '../autofit/types';
import { ExpertFittingPanel } from '../components/ExpertFittingPanel';
import { ModelLibraryModal } from '../components/ModelLibraryModal';
import { TopToolbar } from '../components/TopToolbar';
import { exportProjectJson } from '../data/export';
import { manualOptionsOf, pointsOf } from './autoBridge';
import { AutoSettingsModal } from './AutoSettingsModal';
import { ImportModal } from './ImportModal';
import type { SharedProject } from './useSharedProject';

const baseName = (name: string) => name.replace(/\.[^.]+$/, '');

export default function ManualPage({ shared, active, autoResult }: { shared: SharedProject; active: boolean; autoResult: AutofitResult | null }) {
  const { compute, siteData, notices, setNotices } = shared;
  const { project, setProject } = compute;
  const [importOpen, setImportOpen] = useState(false);
  const [dropFile, setDropFile] = useState<File | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const importSeq = useRef(0);
  const st: ManualFitState | undefined = project.manualFit;
  const name = baseName(siteData?.fileName ?? project.experimentData?.filename ?? 'manual');

  // the downloads are the auto page's functions on the result of the table as it is on screen
  const doDownload = (kind: 'nk' | 'psi' | 'efitnk' | 'summary') => {
    if (!st?.model) return;
    const ev = evaluateState(pointsOf(project), manualOptionsOf(project), st);
    if (!ev?.result) return;
    const cur = ev.result, bad = unusableReason(cur), sfx = bad ? UNDETERMINED_FILE_SUFFIX : '';
    if (kind === 'nk') download(`${name}_nk${sfx}.csv`, nkCsv(cur));
    if (kind === 'psi') download(`${name}_Psi_Delta_fit${sfx}.csv`, psiDeltaCsv(cur));
    if (kind === 'efitnk' && !bad) download(`${name}${efitLayerTag(cur)?.file ?? ''}-E-FIT-NK.csv`, efitNkCsv(cur), 'text/csv', false);
    if (kind === 'summary') download(`${name}_summary${sfx}.txt`, summaryText(cur, { fileName: siteData?.fileName ?? project.experimentData?.filename ?? '', site: undefined, measuredAt: null, pick: null }), 'text/plain');
  };
  const has = !!st?.model && project.layers.length === 1;
  const downloads = has ? [
    { id: 'nk', label: 'n/k CSV', sub: '波長、n、k', onClick: () => doDownload('nk') },
    { id: 'psi', label: 'Ψ/Δ 量測數據與模型擬合 CSV', sub: '量測值、擬合曲線', onClick: () => doDownload('psi') },
    { id: 'efitnk', label: 'E-FIT-NK（SEA）', sub: 'SEA 匯入格式', onClick: () => doDownload('efitnk') },
    { id: 'summary', label: '摘要 TXT', sub: '設定、膜厚、MSE、參數、警示', onClick: () => doDownload('summary') },
  ] : [];

  const openProjectFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]; e.target.value = '';
    if (!f) return;
    const seq = ++importSeq.current;
    const reader = new FileReader();
    reader.onerror = () => alert('無法讀取專案檔案');
    reader.onload = () => {
      if (seq !== importSeq.current) return;
      try { shared.openProject(String(reader.result)); } catch (err) { alert('專案載入失敗: ' + (err instanceof Error ? err.message : String(err))); }
    };
    reader.readAsText(f);
  };
  const noop = useMemo(() => () => {}, []);

  return (
    <div className="uf-autopage uf-manualpage" data-testid="manualpage" hidden={!active}
      onDragOver={e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
      onDrop={e => { const f = e.dataTransfer.files[0]; if (f && !/\.json$/i.test(f.name)) { e.preventDefault(); setDropFile(f); setImportOpen(true); } }}>
      <input type="file" ref={fileInput} accept=".json" className="hidden" style={{ display: 'none' }} data-testid="project-file-input" onChange={openProjectFile} />
      <TopToolbar
        project={project} isFitting={compute.busy} mode="manual" onModeChange={noop} manualOnly manualPage={{ downloads }}
        onNewProject={t => shared.newProject(t)}
        onOpenProject={() => fileInput.current?.click()} onSaveProject={() => exportProjectJson(project)}
        onOpenCsvModal={() => { setDropFile(null); setImportOpen(true); }}
        onExportResults={() => doDownload('psi')} onExportNk={() => doDownload('nk')} onExportParametersJson={() => doDownload('summary')}
        onAutoFit={noop} onStopFit={noop}
        onOpenModelLibrary={() => setLibraryOpen(true)} onOpenTestsModal={noop} onOpenStrategyModal={() => setSettingsOpen(true)}
      />
      {notices.length > 0 && <div className="uf-notices ui1-surface" role="status" data-testid="mp-notices">{notices.map((n, i) => <span key={i}>ℹ {n}</span>)}<button type="button" className="uf-linkbtn" onClick={() => setNotices([])}>知道了</button></div>}
      <ExpertFittingPanel project={project} onChange={setProject} disabled={compute.busy} autoResult={autoResult} onOpenSettings={() => setSettingsOpen(true)} />
      <AutoSettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} project={project} onChange={setProject} busy={false} />
      <ImportModal open={importOpen} initialFile={dropFile} onClose={() => { setImportOpen(false); setDropFile(null); }} onImported={d => shared.importData(d)} />
      <ModelLibraryModal isOpen={libraryOpen} onClose={() => setLibraryOpen(false)} />
    </div>
  );
}
