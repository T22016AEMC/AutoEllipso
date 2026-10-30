# 手冊對齊：階段 1

分支 `manual-method`；起點 `146ff378d23824d9adae0fdcb462e2566972b369`。本報告與本階段程式同次本機提交；不推送、不合併、不部署、不上傳預覽。
手冊依據：`.qa/reference/CompleteEASE_Data_Analysis_Manual_v3.65.txt` §3.3「Limit Wvl Range for Fit」p.77–78、§3.4 振子取代 B-spline 後擬合量測資料 p.82。

## 四項變更

- 新 CSV：完整資料波長範圍、全部 AOI；新空白使用者專案不帶190–900預設。舊 JSON 不補新設定、不覆寫原範圍/AOI。Automatic 的 spline 備援依執行範圍；Expert 舊備援不變；物理 n/k 輸出不再截於190/1200並補齊末端。
- 新欄位 `startingWavelengthMin/startingWavelengthMax`（nm；選用）：合法時 Cauchy 兩次最佳化都只使用此窗，M1 從此窗向兩側按能量比例0/25/50/75/100%擴展。留空保留原自動規則與數值運算順序。
- 不合法/半填/超界/資料不足時保留原輸入、提示並退回自動；門檻依既有第一窗8節點規則=17點（同時滿足 Cauchy 的6點要求），避免「通過 Cauchy 卻直接略過第一窗」。結果保存 requested/effective/source/warning。
- 主結果與預設 n/k 匯出固定物理模型。free-form 照算，完整曲線及明確匯出保留在可展開的「僅供對照（非因果自由形式）」區域。
- 新 `execution` 保存執行前 config、resolved AOI/fitRange/startingRange/targetModel、各層全部參數/界限、ambient、substrate/oxide、SHA-256量測雜湊、buildCommit、開始/完成時間、物理 d/MSE/來源摘要。
- `fittingConfig` 保留原始欄位，`selectedAois/fitRangeNm/targetModelId/startingRange` 記錄解析後設定；雜湊為有序量測值、Δ正規化與σ/weight，不含計算欄或顯示ID，不是CSV檔案位元組雜湊。
- 輸入變更使有效 fittingResult 清空，但 `automaticFit` 保留一份歷史結果/執行快照與 changedAt/reasons（欄位路徑）。改回原值不會恢復舊結果；n/k圖、進度、一般結果匯出不沿用失效資料；驗證報告明示 invalidated、mainResultSummary=null 並可查歷史。
- 主畫面增加目前擬合範圍/AOI/物理來源；設定窗可改完整範圍、AOI、起始最小/最大值，附指定透明波段說明。無效起始窗提示自動退回；失效後列出變更欄位並要求重跑。

## 驗證

|檢查|結果|
|---|---|
|typecheck / build|通過；build只有chunk-size/耗時提示|
|本階段單元測試|14/14；預設命令會從Git建立146ff37並跑新舊完整SiO2，不依賴預存QA檔|
|未設定起始範圍 SiO2|膜厚、Raw MSE、完整 n/k、updatedLayers全部物理參數、B係數、Cauchy結果逐位相同；sio2-bitwise.json及獨立unit重播均通過|
|既有 Stage4.9c1 / Stage4.10b|7/8、7/7；下列1項為指定行為改變，未修改斷言|
|界限與保護|Si/oxide超出資料表仍明確拋錯；舊JSON原設定、起始範圍往返/退回、Cauchy窗外資料隔離、物理預設、報告快照/失效原因通過|
|介面驗證|SSR欄位/說明/警告測試通過；本機Edge/Chromium headless啟動失敗，未完成瀏覽器互動/截圖，未將其列為通過|
|範圍限制|未跑50組或完整verify；未改TMM、Si/oxide表/引擎、optimizer、MSE定義、Gen-Osc/物理演算法與預算、Expert算法；既有測試檔未修改|

## 四組完整 Automatic

均為物理主結果；Raw MSE 單位deg²，波段順序190–300/300–450/450–900/>900（900歸前段）；無擬合點記—。n(1000)在標準/transparent/U03擬合域外，僅為模型預測。k最大值取擬合域內1nm曲線及末點；不同域的峰值不能當共同域評分。

|案例|d nm|Raw MSE|分波段Raw|n633/n1000|k≥450 / k230–280|主來源|耗時秒|
|---|---:|---:|---|---|---|---|---:|
|real|62.82064|0.2173566|0.7329770/0.1512066/0.05408031/0.2865783|1.518668/1.511459|6.495266e-8/0.002330658|physical|501.3280|
|sio2|100.2765|0.005689526|0.02035173/0.006240155/0.002003795/—|1.464204/1.458525|0.001298497/0.000009502736|physical|86.23500|
|transparent|80.00186|0.0008566451|0.0008406533/0.0008897054/0.0008479200/—|1.510152/1.510051|0.000000/0.000000|physical|53.50600|
|U03|75.44885|10.44680|22.24572/0.06668913/0.004550504/—|1.514003/1.512979|0.000000/0.0009150350|physical|182.1470|

- real：原CSV全部65/70/75°、193.653595–1688.036499 nm、起始300–900 nm、Gaussian、初始60 nm、2 nm Franta。其餘基礎Layer/設定沿用已保存的還原輸入；未用橢圓儀n/k作目標或調參。
- real 實際擴展窗：300.0000/900.0000 → 263.7851/1018.917 → 235.3718/1174.043 → 212.4844/1384.886 → 193.6536/1688.036（完整節點階梯）；每窗端點留存在rangeExpansionHistory。
- SiO2＝既有標準3 AOI、190–900、未設起始窗；transparent＝既有合成組、201.6003226–855.0634372、3 AOI、未設起始窗；U03＝4.18a凍結組、190–900、75°、未設起始窗。完整輸入均留存，不更換案例或改預算。
- 橢圓儀僅對照：n633/n1000=1.556599/1.538772；450以上最大k=0.000412、230–280最大k=0.427632。此階段未修復UV不一致，U03高殘差亦未改判為成功。
- 新主摘要 mainResultSummary 使用執行範圍/角度的物理MSE；驗證報告既有 finalRawMse 等欄仍為全部量測資料的目前前向回算，另以 resultStatus/invalidation 分辨是否有有效擬合。QA直接Node執行的buildCommit為local；Vite會注入Git buildCommit，未偽造QA構建標記。

## 待核准的既有測試失敗（未改斷言或容差）

|名稱|原期望|新實際|原因|
|---|---|---|---|
|Stage4.9c1: default optical export uses lower raw MSE and physical ties|source=free_form、n=1.6、標籤預設自由形式|source=physical、n=1.5、標籤主結果與預設物理模型|本任務明定主結果/預設改物理；原測試於第一個source斷言失敗，後兩項由同一fixture另查得|

以上不是放寬精度或修改算法造成；原測試保留待使用者另行核准更新。未執行的完整測試不能宣稱全綠。

## 修改檔案

- `src/App.tsx`
- `src/components/FittingStrategyModal.tsx`
- `src/components/OpticalConstantsPanel.tsx`
- `src/components/OpticalModelComparisonPanel.tsx`
- `src/data/userProjects.ts`
- `src/data/fitExecution.ts`
- `src/data/export.ts`
- `src/data/validationReport.ts`
- `src/fitting/automaticRange.ts`
- `src/fitting/autoWorkflow.ts`
- `src/fitting/fitPresentation.ts`
- `src/fitting/splineRefinement.ts`
- `src/hooks/useBrowserCompute.ts`
- `src/models/bspline.ts`
- `src/types/ellipsometry.ts`
- `src/workers/compute.worker.ts`
- `scripts/manual-method-p1-tests.ts`
- `STAGE_MANUAL_P1_REPORT.md`（本報告）。原始輸入/輸出/日誌、手冊與實測資料均不提交。

原始證據：`.qa/manual_method/phase1/` 的 *-input/output/report/summary/progress.json、sio2-parent.json、sio2-bitwise.json、unit-tests.json、legacy-9c1-tests.json、legacy-10b-tests.json、typecheck.log、build.log、ui-check.log。
完成整理：2026-10-30 15:24:28（Asia/Taipei）；原始執行耗時為同機並行測量，非嚴格效能比較。
