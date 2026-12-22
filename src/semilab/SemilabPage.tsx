import { useEffect, useState } from 'react';
import './semilab.css';
import BeforeAfterTab from './BeforeAfterTab';
import MaterialTab from './MaterialTab';
import PsiDeltaTab from './PsiDeltaTab';
import { Material } from './material';
import { loadMaterials, saveMaterials } from './materialStore';
import { SemilabState } from './state';

type TabId = 'ba' | 'fit' | 'material';
const TABS: { id: TabId; label: string }[] = [{ id: 'ba', label: '前 → 後' }, { id: 'fit', label: 'Ψ/Δ 擬合' }, { id: 'material', label: '材料' }];
const ACTIVE_KEY = 'autoellipso.semilab.activeMaterial';

export default function SemilabPage() {
  const [tab, setTab] = useState<TabId>('ba');
  const [materials, setMaterials] = useState<Material[]>(loadMaterials);
  const [activeId, setActiveId] = useState<string | null>(() => { try { return window.localStorage.getItem(ACTIVE_KEY); } catch { return null; } });
  const [storageFailed, setStorageFailed] = useState(false);
  const [fit, setFit] = useState<{ sites: SemilabState['sites']; shared: SemilabState['shared'] }>({ sites: [], shared: undefined as unknown as SemilabState['shared'] });
  const active = materials.find(m => m.id === activeId) ?? materials[0] ?? null;

  useEffect(() => { document.title = 'AutoEllipso — Semilab（SEA 模型）'; }, []);
  useEffect(() => { try { if (active) window.localStorage.setItem(ACTIVE_KEY, active.id); } catch { /* ignore */ } }, [active]);
  const change = (next: Material[], id?: string) => {
    setMaterials(next);
    setStorageFailed(!saveMaterials(next));
    if (id) setActiveId(id);
  };

  return (
    <div className="sl-page">
      <header className="sl-header">
        <img src="/logo/autoellipso-logo.png" alt="AutoEllipso" />
        <div>
          <h1>Semilab（SEA 模型）</h1>
          <div className="sl-sub">獨立於 CompleteEASE 的頁面與模型；只共用最底層 Fresnel／傳輸矩陣。 <a href="/">← 首頁</a></div>
        </div>
      </header>
      <div className="sl-tabs" role="tablist" aria-label="功能">
        {TABS.map(t => <button key={t.id} role="tab" id={`sl-tab-${t.id}`} aria-selected={tab === t.id} onClick={() => setTab(t.id)}>{t.label}</button>)}
      </div>
      <div hidden={tab !== 'ba'} role="tabpanel"><BeforeAfterTab materials={materials} activeId={active?.id ?? null} onActive={setActiveId} goMaterials={() => setTab('material')} /></div>
      <div hidden={tab !== 'fit'} role="tabpanel"><PsiDeltaTab onSites={(sites, shared) => setFit({ sites, shared })} /></div>
      <div hidden={tab !== 'material'} role="tabpanel"><MaterialTab materials={materials} activeId={active?.id ?? null} storageFailed={storageFailed} onActive={setActiveId} onChange={change} fitSites={fit.sites} /></div>
    </div>
  );
}
