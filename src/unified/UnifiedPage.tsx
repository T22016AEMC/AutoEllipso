/**
 * The single entry page. Tabs: 自動擬合 (default), 手動擬合 (the existing CompleteEASE manual fit, unchanged), 前 → 後 (the existing
 * Semilab before/after page with its material manager). The old automatic fits live under 「進階工具」, not on the main screen.
 * Stored materials keep their localStorage keys, so nothing a user saved is lost.
 */
import React, { Suspense, useEffect, useState } from 'react';
import '../semilab/semilab.css';
import './unified.css';
import AutoFitTab from './AutoFitTab';
import BeforeAfterTab from '../semilab/BeforeAfterTab';
import MaterialTab from '../semilab/MaterialTab';
import { Material } from '../semilab/material';
import { loadMaterials, saveMaterials } from '../semilab/materialStore';
import type { SemilabState } from '../semilab/state';
import type { PhaseType } from '../semilab/types';

const CompleteEaseApp = React.lazy(() => import('../App'));
const PsiDeltaTab = React.lazy(() => import('../semilab/PsiDeltaTab'));

export type UnifiedTab = 'auto' | 'manual' | 'ba' | 'advanced';
const TABS: { id: Exclude<UnifiedTab, 'advanced'>; label: string }[] = [{ id: 'auto', label: '自動擬合' }, { id: 'manual', label: '手動擬合' }, { id: 'ba', label: '前 → 後' }];
export const TAB_HASH: Record<UnifiedTab, string> = { auto: '', manual: '#manual', ba: '#before-after', advanced: '#advanced' };
const ACTIVE_KEY = 'autoellipso.semilab.activeMaterial';
const loading = <div role="status" style={{ padding: 24 }}>載入中…</div>;

export function tabFromHash(hash: string): UnifiedTab | null {
  const h = hash.toLowerCase();
  return (Object.keys(TAB_HASH) as UnifiedTab[]).find(t => TAB_HASH[t] && TAB_HASH[t] === h) ?? null;
}

export default function UnifiedPage({ initialTab }: { initialTab: UnifiedTab }) {
  const [tab, setTab] = useState<UnifiedTab>(initialTab);
  const [visited, setVisited] = useState<Set<UnifiedTab>>(() => new Set([initialTab]));
  const [baSub, setBaSub] = useState<'ba' | 'material'>('ba');
  const [advSub, setAdvSub] = useState<'ce' | 'sl'>('ce');
  const [advSeen, setAdvSeen] = useState<Set<'ce' | 'sl'>>(() => new Set(['ce']));
  const goAdv = (t: 'ce' | 'sl') => { setAdvSub(t); setAdvSeen(v => new Set(v).add(t)); };
  const [materials, setMaterials] = useState<Material[]>(loadMaterials);
  const [activeId, setActiveId] = useState<string | null>(() => { try { return window.localStorage.getItem(ACTIVE_KEY); } catch { return null; } });
  const [storageFailed, setStorageFailed] = useState(false);
  const [fit, setFit] = useState<{ sites: SemilabState['sites']; phaseType: PhaseType }>({ sites: [], phaseType: 'dispersion' });
  const active = materials.find(m => m.id === activeId) ?? materials[0] ?? null;

  useEffect(() => { document.title = 'AutoEllipso'; }, []);
  useEffect(() => { try { if (active) window.localStorage.setItem(ACTIVE_KEY, active.id); } catch { /* ignore */ } }, [active]);
  const go = (t: UnifiedTab) => {
    setTab(t); setVisited(v => new Set(v).add(t));
    window.history.replaceState(null, '', '/' + TAB_HASH[t]);
  };
  const change = (next: Material[], id?: string) => { setMaterials(next); setStorageFailed(!saveMaterials(next)); if (id) setActiveId(id); };

  return (
    <div className="sl-page uf-page">
      <header className="sl-header uf-header">
        <img src="/logo/autoellipso-logo.png" alt="AutoEllipso" />
        <div className="sl-tabs uf-tabs" role="tablist" aria-label="功能">
          {TABS.map(t => <button key={t.id} role="tab" id={`uf-tab-${t.id}`} aria-selected={tab === t.id} onClick={() => go(t.id)}>{t.label}</button>)}
          <span className="uf-spacer" />
          <button role="tab" id="uf-tab-advanced" className="uf-advanced-tab" aria-selected={tab === 'advanced'} onClick={() => go('advanced')}>進階工具</button>
        </div>
      </header>
      <div hidden={tab !== 'auto'} role="tabpanel" aria-label="自動擬合"><AutoFitTab /></div>
      <div hidden={tab !== 'manual'} role="tabpanel" aria-label="手動擬合" className="uf-ce">
        {visited.has('manual') && <Suspense fallback={loading}><CompleteEaseApp variant="manualOnly" /></Suspense>}
      </div>
      <div hidden={tab !== 'ba'} role="tabpanel" aria-label="前 → 後">
        <div className="sl-tabs uf-subtabs" role="tablist" aria-label="前 → 後">
          <button role="tab" id="uf-ba-sub-ba" aria-selected={baSub === 'ba'} onClick={() => setBaSub('ba')}>前 → 後</button>
          <button role="tab" id="uf-ba-sub-material" aria-selected={baSub === 'material'} onClick={() => setBaSub('material')}>材料管理</button>
        </div>
        <div hidden={baSub !== 'ba'}><BeforeAfterTab materials={materials} activeId={active?.id ?? null} onActive={setActiveId} onChange={change} /></div>
        <div hidden={baSub !== 'material'}><MaterialTab materials={materials} activeId={active?.id ?? null} storageFailed={storageFailed} onActive={setActiveId} onChange={change} fitSites={fit.sites} fitPhaseType={fit.phaseType} /></div>
      </div>
      <div hidden={tab !== 'advanced'} role="tabpanel" aria-label="進階工具">
        <p className="sl-muted" style={{ margin: '0 0 8px' }}>舊的自動擬合流程，保留供比對；一般請用「自動擬合」分頁。</p>
        <div className="sl-tabs uf-subtabs" role="tablist" aria-label="進階工具">
          <button role="tab" id="uf-adv-ce" aria-selected={advSub === 'ce'} onClick={() => goAdv('ce')}>CompleteEASE 舊自動擬合</button>
          <button role="tab" id="uf-adv-sl" aria-selected={advSub === 'sl'} onClick={() => goAdv('sl')}>Semilab 振子模型擬合（含從 E-FIT 帶入）</button>
        </div>
        {visited.has('advanced') && <Suspense fallback={loading}>
          {/* each sub-tab is mounted when first opened (the hidden one adds no inputs to the page until then) */}
          <div hidden={advSub !== 'ce'} className="uf-ce"><CompleteEaseApp variant="full" /></div>
          {advSeen.has('sl') && <div hidden={advSub !== 'sl'}><PsiDeltaTab onSites={(sites, shared) => setFit({ sites, phaseType: shared.phase.type })} /></div>}
        </Suspense>}
      </div>
    </div>
  );
}
