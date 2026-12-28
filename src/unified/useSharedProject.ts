/**
 * One project for the auto-fit page and the manual-fit page: the same layers, substrate and measured data, so a file imported on
 * one page is there on the other. Also the list of measured sites of the imported file (a multi-site file fits site by site;
 * the project's own data, and therefore the manual page, is site 1).
 */
import { useCallback, useState } from 'react';
import type { ImportedSite } from '../autofit/importData';
import { createBlankProject, createMultiAoiSiO2OnSiProject, createSiO2OnSiProject, createTiO2OnSiProject } from '../data/defaultProjects';
import { importProjectJson } from '../data/export';
import { projectWithImportedCsv } from '../data/userProjects';
import { useBrowserCompute } from '../hooks/useBrowserCompute';
import type { EllipsometryProject } from '../types/ellipsometry';
import { adoptProject, datasetFromPoints, UNCHOSEN_AUTO_LAYER, withRememberedModel } from './autoBridge';
import type { ImportedData } from './ImportModal';

/** The empty project of the auto-fit page: one layer without a chosen model (or the one chosen last in this browser), Si substrate, no oxide, no data. */
export function createAutoProject(): EllipsometryProject {
  const p = createBlankProject();
  return withRememberedModel({ ...p, name: '未命名專案', layers: p.layers.map(l => ({ ...l, auto: { ...UNCHOSEN_AUTO_LAYER } })), fittingConfig: { ...p.fittingConfig, fitWavelengthMin: undefined, fitWavelengthMax: undefined } });
}

export type Template = 'sio2_multi' | 'sio2' | 'tio2' | 'blank';
export interface SiteData { fileName: string; sites: ImportedSite[] }

export function useSharedProject() {
  const compute = useBrowserCompute(createAutoProject);
  const [siteData, setSiteData] = useState<SiteData | null>(null);
  const [notices, setNotices] = useState<string[]>([]);
  /** Counts the times the project's data was replaced (import, open, new): the auto-fit page clears its result when it changes, whichever page did it. */
  const [epoch, setEpoch] = useState(0);
  const { setProject } = compute;

  const importData = useCallback((d: ImportedData) => {
    setEpoch(e => e + 1);
    setSiteData({ fileName: d.fileName, sites: d.sites });
    setNotices(d.sites.length > 1 ? [`「${d.fileName}」有 ${d.sites.length} 個量測點：自動擬合逐點擬合，手動擬合用第 1 點。`] : []);
    setProject(prev => withRememberedModel(projectWithImportedCsv(prev, datasetFromPoints(d.fileName, d.sites[0].points), false)));
  }, [setProject]);

  const newProject = useCallback((t: Template) => {
    const base = t === 'sio2_multi' ? createMultiAoiSiO2OnSiProject() : t === 'sio2' ? createSiO2OnSiProject() : t === 'tio2' ? createTiO2OnSiProject() : createAutoProject();
    const adopted = t === 'blank' ? { project: base, notes: [] } : adoptProject(base, createBlankProject().fittingConfig, true);
    setEpoch(e => e + 1);
    setSiteData(null); setNotices(adopted.notes);
    setProject(adopted.project);
  }, [setProject]);

  /** Old and new project files. Settings that only applied to the old calculation are skipped and listed. */
  const openProject = useCallback((text: string, onLegacy?: () => void) => {
    const loaded = importProjectJson(text, onLegacy);
    const adopted = adoptProject(loaded, createBlankProject().fittingConfig);
    setEpoch(e => e + 1);
    setSiteData(null); setNotices(adopted.notes);
    setProject(adopted.project);
    return adopted.project;
  }, [setProject]);

  return { compute, siteData, setSiteData, notices, setNotices, epoch, importData, newProject, openProject };
}
export type SharedProject = ReturnType<typeof useSharedProject>;
