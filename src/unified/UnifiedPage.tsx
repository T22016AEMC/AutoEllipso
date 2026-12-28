/**
 * The single entry page. Three tabs: 自動擬合 (default), 手動擬合 and Semilab 膜厚校正 (the before/after page with its calibration-model manager).
 * The two fit pages share one project, so a file imported on one is there on the other.
 * Stored materials keep their localStorage keys, so nothing a user saved is lost.
 */
import React, { useEffect, useState } from 'react';
import '../semilab/semilab.css';
import './unified.css';
import AutoPage from './AutoPage';
import ManualPage from './ManualPage';
import type { AutofitResult } from '../autofit/types';
import { newManualFit } from '../autofit/manualFit';
import { layersFromAuto, stateWithLayers } from '../autofit/manualStack';
import { useSharedProject } from './useSharedProject';
import BeforeAfterTab from '../semilab/BeforeAfterTab';
import MaterialTab from '../semilab/MaterialTab';
import { Material } from '../semilab/material';
import { loadMaterials, saveMaterials } from '../semilab/materialStore';

export type UnifiedTab = 'auto' | 'manual' | 'ba';
const TABS: { id: UnifiedTab; label: string }[] = [{ id: 'auto', label: '自動擬合' }, { id: 'manual', label: '手動擬合' }, { id: 'ba', label: 'Semilab 膜厚校正' }];
export const TAB_HASH: Record<UnifiedTab, string> = { auto: '', manual: '#manual', ba: '#before-after' };
const ACTIVE_KEY = 'autoellipso.semilab.activeMaterial';

export function tabFromHash(hash: string): UnifiedTab | null {
  const h = hash.toLowerCase();
  return (Object.keys(TAB_HASH) as UnifiedTab[]).find(t => TAB_HASH[t] && TAB_HASH[t] === h) ?? null;
}

export default function UnifiedPage({ initialTab }: { initialTab: UnifiedTab }) {
  const [tab, setTab] = useState<UnifiedTab>(initialTab);
  const [visited, setVisited] = useState<Set<UnifiedTab>>(() => new Set([initialTab]));
  const [baSub, setBaSub] = useState<'ba' | 'material'>('ba');
  const shared = useSharedProject();
  const [autoShown, setAutoShown] = useState<{ result: AutofitResult | null; sol: number }>({ result: null, sol: 0 });
  const autoResult = autoShown.result;
  const [materials, setMaterials] = useState<Material[]>(loadMaterials);
  const [activeId, setActiveId] = useState<string | null>(() => { try { return window.localStorage.getItem(ACTIVE_KEY); } catch { return null; } });
  const [storageFailed, setStorageFailed] = useState(false);
  const active = materials.find(m => m.id === activeId) ?? materials[0] ?? null;

  useEffect(() => { document.title = 'AutoEllipso'; }, []);
  useEffect(() => { try { if (active) window.localStorage.setItem(ACTIVE_KEY, active.id); } catch { /* ignore */ } }, [active]);
  const go = (t: UnifiedTab) => {
    setTab(t); setVisited(v => new Set(v).add(t));
    window.history.replaceState(null, '', '/' + TAB_HASH[t]);
  };
  /** 「到手動擬合調整」 on the auto page: the result's table becomes the manual page's model. */
  const sendToManual = (r: AutofitResult, sol: number) => {
    const c = layersFromAuto(r, sol);
    if (!c.layers) return;
    shared.compute.setProject(p => ({ ...p, manualFit: stateWithLayers(p.manualFit, c.layers!, 'auto', newManualFit(p.manualFit?.settings)) }));
    go('manual');
  };
  const change = (next: Material[], id?: string) => { setMaterials(next); setStorageFailed(!saveMaterials(next)); if (id) setActiveId(id); };

  return (
    <div className="sl-page uf-page">
      <header className="sl-header uf-header">
        <img src="/logo/autoellipso-logo.png" alt="AutoEllipso" />
        <div className="sl-tabs uf-tabs" role="tablist" aria-label="功能">
          {TABS.map(t => <button key={t.id} role="tab" id={`uf-tab-${t.id}`} aria-selected={tab === t.id} onClick={() => go(t.id)}>{t.label}</button>)}
        </div>
      </header>
      {visited.has('auto') && <AutoPage shared={shared} active={tab === 'auto'} onResult={(result, sol = 0) => setAutoShown({ result, sol })} onSendToManual={sendToManual} />}   {/* mounted when first opened, so a direct link to 手動擬合 has one set of page ids */}
      <div hidden={tab !== 'manual'} role="tabpanel" aria-label="手動擬合" className="uf-manual">
        {visited.has('manual') && <ManualPage shared={shared} active={tab === 'manual'} autoResult={autoResult} autoSol={autoShown.sol} />}
      </div>
      <div hidden={tab !== 'ba'} role="tabpanel" aria-label="Semilab 膜厚校正">
        <p className="uf-ba-lead" data-testid="ba-lead">用已在 SEA 重新擬合過的樣品建立校正模型，再校正同材料新樣品的機台膜厚。結果由統計推算，不是逐點重新擬合。</p>
        <div className="sl-tabs uf-subtabs" role="tablist" aria-label="Semilab 膜厚校正">
          <button role="tab" id="uf-ba-sub-ba" aria-selected={baSub === 'ba'} onClick={() => setBaSub('ba')}>膜厚校正</button>
          <button role="tab" id="uf-ba-sub-material" aria-selected={baSub === 'material'} onClick={() => setBaSub('material')}>校正模型管理</button>
        </div>
        <div hidden={baSub !== 'ba'}><BeforeAfterTab materials={materials} activeId={active?.id ?? null} onActive={setActiveId} onChange={change} /></div>
        <div hidden={baSub !== 'material'}><MaterialTab materials={materials} activeId={active?.id ?? null} storageFailed={storageFailed} onActive={setActiveId} onChange={change} fitSites={[]} fitPhaseType="dispersion" /></div>
      </div>
    </div>
  );
}
