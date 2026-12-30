/** 「擬合建議」: five read-only reference tables. It reads and changes nothing of the project. */
import React from 'react';
import { useEscClose } from './useEscClose';

const link = (url: string) => <a href={url} target="_blank" rel="noreferrer" className="underline break-all">{url}</a>;

interface Table { title: string; head: string[]; rows: React.ReactNode[][]; note?: string }
const TABLES: Table[] = [
  { title: '各種膜厚的擬合方法', head: ['膜厚', '方法', 'n 怎麼處理', '程式怎麼選', '注意'], rows: [
    ['10 nm 以下', '固定 n，只求膜厚', '用同材料厚膜的 n；沒有就用假設值', '「超薄膜模式」；有完整 n/k 檔可選「已知 n/k」', '膜厚要附 n ±0.1 的範圍；空白片要用同一台、同一種設定量'],
    ['10–20 nm', '固定 n 和放開 n 各做一次', '兩次膜厚接近，才採用放開的 n', '「超薄膜模式」與 B-Spline（開啟「空白片校正」）各跑一次', '差很多時，以固定 n 的結果為準'],
    ['20–100 nm', 'Cauchy → B-Spline → Gen-Osc', '和膜厚一起擬合', 'Gaussian、Lorentz 或 Tauc-Lorentz', '適合用來量材料的 n，再給薄膜使用'],
    ['100 nm–1 µm', '同上，先用長波透明區找膜厚，再往短波擴展', '和膜厚一起擬合', '同上，用「膜厚自動搜尋」', '干涉條紋變多，要防止膜厚跳到錯的一階'],
    ['1–2 µm 以上', '先只用透明波段擬合 Cauchy，確認膜厚後再加波段', '透明波段先定 n', 'Cauchy，縮小波長範圍', '要考慮膜厚不均勻與儀器頻寬'],
  ] },
  { title: '依吸收情況選模型', head: ['膜的情況', '模型'], rows: [
    ['量測範圍內完全透明', 'Cauchy'],
    ['只有短波（UV）吸收，多數光阻屬於這種', 'Cauchy → B-Spline → Gen-Osc'],
    ['整段都吸收', 'B-Spline 加膜厚掃描；最好有另外量到的膜厚'],
  ] },
  { title: '薄膜的 n 從哪裡來', head: ['順序', '來源', '做法'], rows: [
    ['1', '同材料的厚膜', '同樣烘烤條件塗 50–100 nm，擬合後取 632.8 nm 的 n'],
    ['2', '其他儀器的膜厚', '用 XRR 或 TEM 量同一片，反推 n'],
    ['3', '供應商或配方的 n/k', '先確認烘烤條件'],
    ['4', '同類材料的參考值', '查表四'],
    ['5', '完全沒有資料', '用 1.60，膜厚寫成 n = 1.50–1.70 的範圍'],
  ], note: '不要用 MSE 選 n。10 nm 以下，n 差 0.1，膜厚約差 5–7%。' },
  { title: 'n 參考值（約 633 nm，只能當起點）', head: ['材料', 'n', '來源'], rows: [
    ['PMMA', '1.488', link('https://nanolithography.gatech.edu/ellipsometry_pmma.html')],
    ['UV6（KrF 光阻）', '1.57', link('https://wiki.nanofab.ucsb.edu/w/images/3/38/UV6-Positive-Resist-Datasheet.pdf')],
    ['UVN30（KrF 光阻）', '1.57', link('https://kayakuam.com/wp-content/uploads/2019/09/UVN30-Datasheet.pdf')],
    ['聚苯乙烯（塊材）', '1.587', link('https://xopto.github.io/pyxopto/docs/html/apidoc/xopto.materials.ri.polystyrene.html')],
  ] },
  { title: '結果怎麼判斷', head: ['檢查', '合格的樣子', '不合格時'], rows: [
    ['MSE', '薄膜約 0.5–2；條紋很多的厚膜可到 10–20', '換模型，或檢查基材與氧化層'],
    ['唯一性', '膜厚改變時，MSE 有明顯最低點', '固定 n，或加入另外量到的膜厚'],
    ['n、k 合理', '透明區的 n 隨波長平滑下降，k 不小於 0', '開啟 KK，或減少參數'],
    ['薄膜的 n 隨膜厚改變', '同配方不同膜厚，n 曲線接近', '每台用自己的空白片開啟「空白片校正」；只勾入射角偏移不一定夠'],
    ['膜厚', '沒有停在上下限', '放寬範圍後重跑'],
  ] },
];
const ORDINAL = ['一', '二', '三', '四', '五'];

export function FitGuideModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  useEscClose(open, onClose);
  if (!open) return null;
  return (
    <div className="ui1-surface ui1-modal fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-label="擬合建議" data-testid="fit-guide-modal">
      <div className="bg-slate-900 border border-slate-700 rounded-xl shadow-2xl w-full max-w-5xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="px-5 py-3 border-b border-slate-700 flex items-center justify-between">
          <div><h2 className="text-sm font-bold text-slate-100">擬合建議</h2><div className="text-xs text-slate-400">適用：矽晶圓上的單層有機膜。</div></div>
          <button type="button" onClick={onClose} aria-label="關閉" className="text-slate-400 hover:text-white p-1 rounded text-sm">✕</button>
        </div>
        <div className="overflow-y-auto min-h-0 flex-1 p-5 space-y-5 text-xs text-slate-200" data-testid="fit-guide-scroll" tabIndex={0}>
          {TABLES.map((t, i) => <section key={t.title}>
            <h3 className="text-sm font-bold text-slate-100 mb-1.5">表{ORDINAL[i]}「{t.title}」</h3>
            <table className="w-full border-collapse" data-testid="fit-guide-table">
              <thead><tr>{t.head.map(h => <th key={h} className="border border-slate-700 bg-slate-800 px-2 py-1 text-left">{h}</th>)}</tr></thead>
              <tbody>{t.rows.map((r, j) => <tr key={j}>{r.map((c, k) => <td key={k} className="border border-slate-700 px-2 py-1 align-top">{c}</td>)}</tr>)}</tbody>
            </table>
            {t.note && <p className="mt-1.5 text-slate-300">{t.note}</p>}
          </section>)}
          <p className="text-slate-400 border-t border-slate-700 pt-3">膜厚分界主要依 CompleteEASE 手冊 v3.65 第 22、32、66、70、78、79、104 頁；兩次比較法與 50–100 nm 為本程式的建議。</p>
        </div>
      </div>
    </div>
  );
}
