import {useEffect} from 'react';
import {ROUTE_PATHS} from '../routing';

const ENTRIES = [
  {
    route: 'completeease' as const,
    title: 'CompleteEASE',
    lead: '自動擬合／手動擬合',
    body: 'Cauchy → B-spline → 物理振子的完整擬合流程，以及手動 B-spline／Gen-Osc 編輯。結果以 CompleteEASE 手冊的 MSE 呈現。',
  },
  {
    route: 'semilab' as const,
    title: 'Semilab',
    lead: 'SEA 模型（Tauc-Lorentz／Lorentz）',
    body: '依 Semilab SEA 的結構表與色散公式表運作：匯入 SEA 擬合結果、量測 Ψ/Δ，擬合並輸出 R²、各參數 2σ。與 CompleteEASE 為獨立頁面、不共用模型。',
  },
];

export default function HomePage() {
  useEffect(() => { document.title = 'AutoEllipso — 選擇模式'; }, []);
  return (
    <main style={{minHeight: '100dvh', background: 'var(--bg)', color: 'var(--text)', fontFamily: 'var(--font-ui)', padding: '56px var(--page-gutter)'}}>
      <header style={{marginBottom: 40}}>
        <img src="/logo/autoellipso-logo.png" alt="AutoEllipso" style={{height: 56, width: 'auto'}} />
        <h1 style={{fontSize: 22, margin: '24px 0 8px'}}>選擇要開啟的頁面</h1>
        <p style={{margin: 0, color: 'var(--text-muted)', fontSize: 14, lineHeight: 1.7}}>
          兩個頁面是各自獨立的視窗與模型，只共用最底層的 Fresnel／傳輸矩陣計算；各自在新分頁開啟，可同時使用。所有計算都在瀏覽器內完成。
        </p>
      </header>
      <nav aria-label="頁面入口" style={{display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 24, maxWidth: 960}}>
        {ENTRIES.map(entry => (
          <a key={entry.route} id={`entry-${entry.route}`} href={ROUTE_PATHS[entry.route]} target="_blank" rel="noopener"
            style={{display: 'block', background: 'var(--card)', border: '1px solid var(--card-border)', borderRadius: 'var(--radius-card)', padding: 32, color: 'inherit', textDecoration: 'none', boxShadow: 'var(--card-shadow)'}}>
            <div style={{fontSize: 24, fontWeight: 700, color: 'var(--primary)'}}>{entry.title}</div>
            <div style={{margin: '6px 0 14px', fontWeight: 600}}>{entry.lead}</div>
            <p style={{margin: 0, color: 'var(--text-muted)', fontSize: 14, lineHeight: 1.7}}>{entry.body}</p>
            <div style={{marginTop: 20, color: 'var(--accent)', fontSize: 13}}>在新分頁開啟 ↗</div>
          </a>
        ))}
      </nav>
    </main>
  );
}
