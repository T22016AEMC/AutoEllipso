# Stage 4.11 — 透明模型殘差診斷與完整搜尋稽核

## 核准後的範圍

使用者確認採用「新增殘差診斷，保留完整搜尋」，不重新引入透明捷徑。
本次不變更峰偵測、起點排程、搜尋邊界、模型評分、平滑權重、TMM、使用者膜層或氧化層引擎。
無實測樣品參數或固定短波波長的特例。

## 歷史紀錄與現行流程

STAGE4_REPORT.md 第 24 行描述的是 Stage 4 當時的
`max k < 0.035 && max ε₂ < 0.18` → transparent-legacy-fallback。
該分支已在 Stage 4.1、commit `5d73894ce3faae3d6988eb75818abce1057206e5` 移除。
STAGE4_1_REPORT.md「透明預判移除與完整搜尋」有逐項對照；本次替舊報告補歷史註記。

目前 Automatic 的 autoWorkflow.ts 呼叫 registry.initializePhysicalModelFromBSpline，
Expert 的 preparePhysical 也呼叫同一函式；共同入口為 models/peakInitialization.ts。
Gaussian、Lorentz、Tauc–Lorentz、multi_oscillator 一律進入 detectEpsilonPeaks，
無內部／邊界峰時建立 single-inband-fallback，非透明捷徑。
useLegacyFallback 現只用於不支援此共同峰初始化的模型（例如 Drude／Sellmeier）。
Expert 已有 expert_mixed／kk_bspline 時保留既有模型，不重新轉換使用者設定。

## UV 缺峰調查（先稽核並回報，再實作）

1. 峰偵測：ε₂ = 2nk，等距能量網格及二次 Savitzky–Golay；窗長約 N/15、至少 5。
   prominence ≥ 最大平滑 ε₂ 的 5%，峰距 ≥ 能量範圍的 4%；寬度限能量跨度的 1–30%。
   偵測容量仍受模板（最多三槽）與設定限制。小峰可能被相對 prominence／間距排除，
   且若上一階段 ε₂ 本身沒有峰，初始化器不可能從該光學曲線重建真實峰形；但仍執行完整搜尋。
2. 起點與範圍：B-spline 無 prefit 時 K 初值為 0.001；有 prefit 時來自 TL。
   K 下限 0，上限 min(3.5, max(0.4, Kinit+1.2))，沒有 0.02 或 0.035 的上限。
   Gaussian 的 A 0.01–100、E0 0.5–15 eV、sigma 0.05–3.5 eV；
   Lorentz 的 A 0.01–250、E0 0.5–15 eV、gamma 0.001–5 eV；
   TL 的 A 1–600、E0 0.5–15 eV、C 0.05–6 eV、Eg 0.2–11 eV，另有原本的耦合域限制。
   20 起點的第 0 組取峰種子，其餘沿用約四組 VUV 對一組帶內的確定性排程；
   這可能造成帶內探索較少，但不是透明分類。本次沒有改排程。
   另有既有 Cauchy 殘差 > 2 deg² 才啟用 TL prefit 的絕對門檻；它不是透明捷徑，亦未修改。
3. 評分：物理候選按 weightedMse 排序，不因參數較少而優先；AIC/BIC 被記錄但不作此排序。
   前段 B-spline 節點細化依 BIC 選擇，改善 ≤ 10 停止，可能偏好較少節點。
4. free-form：physical_seeded 確實從勝出物理曲線投影，若其 k 很小會以小 k 起步。
   精修沒有把物理曲線當吸引懲罰，K 仍可在 0–3.5 變動；另與原 ladder、ladder_v2 比較。
   原始 40 節點、scale=1 可能有明顯表示／平滑誤差；本次兩組合成都由 ladder_v2 保留吸收峰。
5. 平滑：原 lambdaN=0.25、lambdaK=0.6，懲罰二階係數差；ladder 的 scale 為 1/0.1/0.01，
   節點數依既有資料量規則增加。不存在強制 k=0 的下限、依低 k 鎖定 K 或最後裁為透明的處理。

因此：現行程式沒有題述的透明自鎖分支；下述合成完整搜尋能找回峰，沒有重現被某一步擋住。
這不等於已找到實測資料缺峰的根因，也不證明所有逆問題都可恢復。
此稽核只列出可能的初始化／表示／正則化限制，未用單一樣品去改任何參數。

## 獨立診斷與門檻

在正式擬合完成後，複製膜層及基板，將主要膜層換為 k0=0 的 Cauchy，
獨立擬合 d（遵循原厚度開關／界限）及 A/B/C，最多 80 次 LM。
診斷過程固定當前氧化層，所有狀態局限於副本；沒有把診斷參數回寫正式結果。
Automatic 及 Expert 共用此診斷；一般低階 engine 保留既有 API 及數值輸出。

- 短波端：資料能量 [Emin,Emax] 的最高三分之一，不指定某個 nm。
- 每個 AOI、Ψ／Δ 各自依能量排序；短波端少於 6 點不作判定。
- 有有效 σ：逐點以自身 σ 標準化（Ψ／Δ 分開）。
- 無 σ：用整段殘差的局部線性對比估計散佈。
  中間點以左右兩點在能量上線性預測，對比除以 sqrt(1+(1-t)²+t²)，
  再取 1.4826 × MAD；這會降低平滑模型偏差被誤當作雜訊的影響。
  若曲率大，估計仍可能混入模型誤差，屬保守的代理量，不等同儀器 σ。
  僅以機器 epsilon × 量測尺度作浮點下限，不使用固定度數門檻。
- 同時要求短波 RMS/σ > 2，以及至少 4 個連續同號殘差的
  |sum(z)|/sqrt(runLength) 超過 sqrt(2 ln(2 × AOI數 × 2 × 點數 / 0.01))。
  門檻隨多重檢查數提高；它是工程診斷，不宣稱已校準的顯著性檢定。
- 無資料、求解失敗、不收斂或點數不足會明確記為 unavailable／insufficient；取消仍傳回取消。

status 為 rejected 表示 k=0 Cauchy 與資料不符，不能單憑此區別吸收、色散表示不足、
結構或量測誤差；consistent 只表示未達警示門檻，不證明 k=0。
無論何種診斷，保留既有完整搜尋，transparent_shortcut_used 為 false。

## 揭露與匯出

FittingResult 新增 transparent_shortcut_used、transparent_shortcut_reason、
transparentResidualDiagnostic（含各 AOI／分量的雜訊方法、RMS 比值、同號 run、門檻及狀態）。
結果評估區顯示依據，rejected 使用警示；n/k CSV 及擬合光譜 CSV 的新欄位全部置於末尾，
舊 n/k 函式呼叫未提供新 metadata 時仍產生原表頭。JSON 與驗證報告保留完整診斷。
歷史／低階結果沒有紀錄時，匯出以空值及「未記錄透明捷徑診斷」表示，不替歷史結果捏造判斷。

## 合成完整搜尋與新專項

共同條件：Gaussian eps_inf=2.25、A=1.25；E0=Emin+0.78×跨度、sigma=0.08×跨度，
膜厚 100 nm（初值 90）、AOI 65/70/75、61 個能量點、共 183 點；
Ψ／Δ 各加 sigma=0.03° 的固定種子 411 Box–Muller 雜訊。
兩個測量能量範圍為 1.5–6.2 eV、1.35–5.6 eV，全部走 auto 選模及既有多起點。

| 項目 | 第一組 | 移動能量範圍 |
| --- | --- | --- |
| 真值取樣峰 k | 0.4050424921001338 | 0.40503940299667424 |
| 物理峰 k | 0.4086329922618914 | 0.40863674447648546 |
| 自由形式峰 k | 0.40985802979245256 | 0.4001607578319402 |
| 物理 Raw MSE deg² | 0.0008395976141510594 | 0.000825799886305957 |
| 物理模型／自由形式來源 | Gaussian / ladder_v2 | Gaussian / ladder_v2 |

兩組修改前後的物理曲線、自由形式曲線、Raw MSE 與峰初始化均逐位相同。
新專項 11/11：兩個能量範圍 × 透明／吸收 × 有／無 σ，共 8 個獨立診斷；
兩個完整搜尋恢復、Expert／稀疏／取消檢查。透明資料不警示、吸收資料警示，沒有切換搜尋。
恢復檢查要求題示的峰 k 0.3–0.5，峰能量誤差小於生成的振子寬度，不設定樣品波長容差。
無修改任何既有斷言或容差。

瀏覽器 3/3：實際 Automatic 擬合後的可見提示、真正下載 n/k CSV 的尾端欄位、
儲存 JSON 的診斷內容；pageerror 為零。
初版測試直接重開已擬合 JSON，既有 useBrowserCompute.setProject 會因輸入變更清除舊結果，
所以沒有可顯示的診斷；測試已改走實際重新擬合，沒有修改該既有行為或既有斷言。

typecheck、build 通過；original 29/29、worker 8/8、scientific 98/100。
三組各執行一次；scientific 兩個既有失敗與修改前逐字相同：

1. Automatic multi-AOI sigma fit converges and retains baseline fit within tolerance：
   `99.9983798485583 != 99.99715906148896, tolerance 0.001`。
2. Stage4.1: SiO2 regression and timing against Stage3/4 baseline：
   `assert.ok(Math.abs(previous.deltaThickness)<1e-3)`。

4.10a 專項 10/10、4.10b 專項 7/7、4.10d 專項 4/4，維持基準。
SiO2 的乾淨 4.10d 原始碼對照結果：

| SiO2 指標 | 4.10d | 4.11 | 差值 |
| --- | --- | --- | --- |
| 膜厚 nm | 99.9983798485583 | 99.9983798485583 | 0 |
| Raw MSE deg² | 0.008640190253529662 | 0.008640190253529662 | 0 |

對照從 git show 2eaa17e 載入乾淨原始碼，執行相同標準多 AOI SiO2 案例，
與本次 scientific 記錄的結果逐位比較；並非以舊 Stage 3 的歷史參考當作修改前結果。
相對 Stage 3 的既有膜厚差 0.0012207870693430323 nm 未變。
新診斷會額外花費時間，耗時不是逐位數值比較項目。

第一組透明資料的 RMS/σ 範圍為 0.7073–1.1653（有 σ）／0.8260–1.2705（估計雜訊），
最大 runZ 分別為 2.1678／2.6325，低於共同門檻 4.95975。
吸收資料的最小 RMS/σ 分別為 601.289／134.972，所有通道均觸發警示。
這些是合成案例的診斷數字，不用來調整門檻。

build 只有既有動態／靜態 import 混用、大於 500 kB bundle 提示；
本次並列執行時另有建置 callback 耗時提示，沒有編譯錯誤。

## 修改檔案

- src/fitting/transparentResidual.ts（新增共用診斷）
- src/fitting/autoWorkflow.ts
- src/fitting/expertWorkflow.ts
- src/types/ellipsometry.ts
- src/components/FitAssessmentSummary.tsx
- src/components/OpticalModelComparisonPanel.tsx
- src/App.tsx
- src/data/export.ts
- src/data/validationReport.ts
- scripts/stage4_11-fixture.ts
- scripts/stage4_11-tests.ts
- scripts/stage4_11-browser.mjs
- STAGE4_REPORT.md（歷史註記）
- STAGE4_11_REPORT.md

## 提交與預覽查核

本報告與實作一併提交；提交 hash／預覽版本 ID／網址於上傳後寫入本機
`.qa/stage4_11/preview.json` 發佈收據，並列於最終回報（收據不提交）。
以 git log -1 -- STAGE4_11_REPORT.md 可取得本報告所屬 commit；
預覽 /version.json 的 commit 必須相同且回 200。
僅允許本機 Wrangler versions upload，不推送、不分配流量。
上傳前後以 deployments list 比對，正式版本必須保持
ac2cbe91-7446-415e-b14c-19ebc6c77a8b、100%。
