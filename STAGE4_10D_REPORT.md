# Stage 4.10d — 基板氧化層厚度擬合（2026-10-27）

## 行為與接入位置

左側「樣品結構」的 Substrate 卡片常駐氧化層開關、厚度、來源，以及
「擬合氧化層厚度」與上下限；後者預設不勾選，勾選時預設 1–3 nm，允許 0–5 nm。
目前厚度作為初始值。舊 JSON 沒有 fit 欄位仍為固定值，引擎與標準樣品缺省不變。

原膜厚 d 是 bounded LM 的變數，依 thicknessMin/thicknessMax 約束。
Automatic 的 Cauchy 長波／全譜初始化、物理模型預擬合、global relaxation、
20 個獨立起點及候選拋光，現在在擬合 d 時附加 substrate.oxideThickness。
B-spline n/k 與 freeFormRefine 自由形式精修固定當時的氧化層厚度，
不與樣條係數同時擬合；仍保留這些階段原有的膜厚自由度。
一般 engine 及 Expert 的物理模型 local/global 也在膜厚可擬合時加入此變數；
含 B-spline／KK B-spline／Expert 自由形式光學係數時不加入。
沒有修改 TMM、使用者膜層列表或 primaryLayerIndex。

Automatic 的 20 個起點均重用目前輸入的氧化層初始厚度，由既有 bounded LM 投影至範圍，
不另外隨機打散；每個候選及拋光候選保存自己的氧化層厚度，選勝後一併還原。
Expert 的 global starts 沿用其原有、範圍內的確定性擾動及 clamp。
主要風險為膜厚與氧化層相關、光學自由度補償，以及候選狀態混用；
以自由形式階段固定氧化層、各候選分別保存，以及共變異數／碰界警告處理。

最終物理模型的 Jacobian 包含氧化層，沿用既有統計：標準誤、95% CI、共變異數與相關矩陣。
|r| > 0.99 顯示高度相關警告；碰界時明確警告，依既有規則不估計該參數的標準誤／CI。
結果摘要、n/k CSV、驗證報告及 JSON 包含固定／擬合狀態、厚度、SE、CI、界限與碰界狀態。
CSV 新欄位全部接在原欄位末尾；舊呼叫保留。

## 新增驗證

- 引擎專項 4/4：含雜訊恢復、對乾淨 4.10c 的逐位比較、Expert／freeFormRefine、界限／匯出。
- 真實瀏覽器 7/7：範例卡片可見且關閉、CSV 自動 2 nm 與提示、固定開啟 Automatic、
  手動設定不被 CSV 覆蓋、關閉 Automatic、勾選擬合 Automatic 與界限／結果／儲存、JSON 重開。
- 固定開啟與關閉的瀏覽器結果，相對 4.10c 的膜層、量測與計算點、基板、rawMse、
  物理／自由形式 n/k 與 statistics（只排除 elapsedMs）逐位相同。
- 引擎專項以 git show 載入乾淨 4.10c 原始碼，再比較完整求解輸出；
  只排除 executionTimeMs 及 statistics.elapsedMs，沒有放寬數值容差。
- 本次新增瀏覽器測試初版誤要求碰界參數仍出現在 covariance.ids；
  已依既有統計規則檢查 parameters、碰界警告與 null SE。沒有修改任何既有斷言。

合成資料：既有 TiO2 光學參數固定，膜厚真值 35 nm、氧化層真值 2.5 nm；
初始值分別 42 / 1.5 nm，AOI 65/70/75、190–900 nm（10 nm 間距，共 216 點），
Ψ／Δ 各加 sigma = 0.03° 的 Box–Muller 雜訊，固定種子 4100041。
不事後設定或調整恢復精度門檻，回報實測值：

| 項目 | 結果 |
| --- | --- |
| 膜厚 | 34.99509255501405 nm |
| 氧化層厚度 | 2.5059156219142826 nm |
| 氧化層恢復誤差 | +0.005915621914282632 nm |
| 標準誤 | 0.006252209301377315 nm |
| 95% CI | [2.493626928343519, 2.5182043154850464] nm |
| 與膜厚相關係數 | -0.9847648400645951 |
| 收斂／碰界／警告 | true / false / 無 |

瀏覽器匯入的內建合成資料原本沒有氧化層；允許 1–3 nm 擬合後結果為 1 nm 下限，
正確顯示碰界警告、SE / CI 為 null。這是流程／警告驗證，恢復精度以另一組已知 2.5 nm 測試量化。

## 回歸

typecheck、build 通過；original 29/29、worker 8/8、scientific 98/100，
三組各執行一次，相對基準無差異。scientific 兩項既有 SiO2 失敗及數值原文均相同：

1. Automatic multi-AOI sigma fit converges and retains baseline fit within tolerance：
   `99.9983798485583 != 99.99715906148896, tolerance 0.001`。
2. Stage4.1: SiO2 regression and timing against Stage3/4 baseline：
   `assert.ok(Math.abs(previous.deltaThickness)<1e-3)`。

build 有原有的動態／靜態 import 混用及 bundle 大於 500 kB 提示，無編譯錯誤。
4.10a 專項 10/10、4.10b 專項 7/7；既有測試、標準工廠及 14 個歷史 TMM 測試不變。

## 改動檔案（13）

- src/types/ellipsometry.ts
- src/components/SubstrateOxideControls.tsx
- src/components/FitAssessmentSummary.tsx
- src/fitting/oxideFit.ts
- src/fitting/autoWorkflow.ts
- src/fitting/engine.ts
- src/fitting/expertWorkflow.ts
- src/solver/substrateOxide.ts
- src/data/export.ts
- src/data/validationReport.ts
- scripts/stage4_10d-tests.ts
- scripts/stage4_10d-browser.mjs
- STAGE4_10D_REPORT.md

資料仍為 Franta et al., Proc. SPIE 9890, 989014 (2016)，熔融石英，
CC0 1.0，3704 點、24.797–125141 nm；來源與密度因素說明沿用 SCIENTIFIC_REFERENCES.md。
原始檢查輸出與截圖放 .qa/stage4_10d/，不提交；.mat、補充規劃檔不提交。
不推送，只使用 Wrangler versions upload 建立預覽版本，不切換正式版本或流量。
