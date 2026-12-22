import { useState } from 'react';
import { buildNkCsv, buildProgramEFit, buildSeaEFit, efitFileName, ExportSource, nkFileName, nkGrid } from './exportSea';
import { SemilabState } from './state';

export function downloadText(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

interface Props { state: SemilabState; onNote: (kind: 'info' | 'warn' | 'error', text: string) => void }

export function ExportPanel({ state, onNote }: Props) {
  const [nkSite, setNkSite] = useState(state.active);
  const [source, setSource] = useState<ExportSource>('program');
  const seaAvailable = state.sites.some(s => s.sea?.raw && s.seaFormat === 'E-FIT');
  const programCount = state.sites.filter(s => s.fit?.ok).length;
  const base = state.seaFile?.measureBase ?? 'AutoEllipso';
  const nkIndex = Math.min(nkSite, state.sites.length - 1);

  const exportNk = () => {
    const site = state.sites[nkIndex];
    if (state.shared.phase.type !== 'dispersion') { onNote('error', 'Phase 1 目前是 nkfile，沒有色散公式可以匯出 E-FIT-NK。'); return; }
    const grid = nkGrid(state.seaNk);
    const text = buildNkCsv(site.params, grid);
    const name = nkFileName(base, site);
    downloadText(name, text);
    onNote('info', `已匯出 ${name}（${grid.length} 點，${state.seaNk ? '使用已載入的 SEA n/k 格點' : '預設 949.452248–206.770410 nm 等距格點'}；參數＝site ${site.no} 目前參數）。`);
  };

  const exportEFit = () => {
    try {
      const r = source === 'program'
        ? buildProgramEFit(state.shared, state.sites, state.seaFile?.measureBase ?? null)
        : buildSeaEFit(state.seaFile?.header, state.seaFile?.aoiHeader, state.sites);
      const name = efitFileName(source, base);
      downloadText(name, r.text);
      onNote('info', `已匯出 ${name}：${source === 'program' ? '程式擬合結果' : 'SEA 匯入原值'}，${r.written.length} 個 site（${r.written.join('、')}）。`);
      if (r.skipped.length) onNote('warn', `未輸出的 site：${r.skipped.map(s => `${s.no}（${s.reason}）`).join('、')}。`);
    } catch (e) { onNote('error', `匯出失敗：${e instanceof Error ? e.message : String(e)}`); }
  };

  return (
    <section className="sl-card" style={{ marginTop: 16 }} aria-label="匯出" data-testid="sl-export">
      <h2>匯出（SEA 格式）</h2>
      <div className="sl-fields">
        <strong>E-FIT-NK</strong>
        <label>site <select aria-label="匯出 NK 的 site" value={nkIndex} onChange={e => setNkSite(Number(e.target.value))}>
          {state.sites.map((s, i) => <option key={i} value={i}>site {s.no}</option>)}
        </select></label>
        <button id="sl-export-nk" onClick={exportNk}>匯出 E-FIT-NK.csv</button>
        <span className="sl-muted">波長由大到小；格點：{state.seaNk ? `已載入 SEA n/k（${state.seaNk.wavelengthNm.length} 點）` : '預設 947 點等距'}</span>
      </div>
      <div className="sl-fields" style={{ marginTop: 12 }}>
        <strong>E-FIT</strong>
        <label><input type="radio" name="sl-efit-source" checked={source === 'program'} onChange={() => setSource('program')} /> 程式擬合結果（{programCount} 個 site 有結果）</label>
        <label><input type="radio" name="sl-efit-source" disabled={!seaAvailable} checked={source === 'sea'} onChange={() => setSource('sea')} /> SEA 匯入原值{seaAvailable ? '' : '（需先匯入 E-FIT.csv）'}</label>
        <button id="sl-export-efit" onClick={exportEFit}>匯出 E-FIT.csv</button>
      </div>
      <div className="sl-muted" style={{ marginTop: 6, fontSize: 11, lineHeight: 1.6 }}>
        兩種來源不會混在同一個檔案，檔名會標明來源。程式擬合結果只含有成功擬合的 site，其餘列為「未輸出」，不會填入數值；時間欄為實際擬合時間；
        來自截圖的擬合，2σ 僅供參考。統計列：Standard Deviation 為母體標準差（÷N）。
      </div>
    </section>
  );
}
