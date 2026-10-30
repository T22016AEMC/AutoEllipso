# 手冊對齊 Phase 2：NCS 量測目標

- 分支 manual-method；起點 be899e58a6ecaed23f096f40ff767a245fb6ff0f；本次單次本機提交，不推送／合併／部署／上傳。
- 使用 ponytail skill；未改 TMM、材料/氧化層引擎、LM 演算法/預算、B-spline 表示/節點規則、Gen-Osc n/k 參數化、Expert。實測數值僅在 QA/報告，未寫入程式或測試。

## 手冊核對與實作

- 本地手冊 §2.1、印刷 p.20–21、式 (2-2)；內文誤稱 (4-2)。p.20 明說取平方根，p.21 解釋 ×1000。
- 原文短引：“n is the number of wavelengths”；m 是 fit parameters；N=cos(2Ψ)，C=sin(2Ψ)cosΔ，S=sin(2Ψ)sinΔ。
- MSE=1000√[Σ((NE−NG)²+(CE−CG)²+(SE−SG)²)/(3n−m)]。σ 未出現在公式/說明；採不使用 σ、點權重及 Ψ/Δ 權重，屬未明示部分的實作選擇。
- 多 AOI 的 n=波長×AOI 點數是延伸推論，手冊原文字面為 wavelengths；m 計實際擬合且上下限不相同的參數，含啟用擬合的氧化層；3n−m≤0 回傳欠定/null。
- Automatic Cauchy、粗掃/盆地鬆弛、各 B 窗/節點、物理 multi-start/polish、free-form 與獨立透明診斷 LM 均用三列 NCS，Jacobian 不做角度環繞；Gen-Osc 仍擬合 n/k。
- BIC RSS/χ² 與觀測數改 NCS/3n；最終共變異同樣用 NCS Jacobian。未知 σ 不假稱統計充分；BIC M_eff/邊界規則與 free-form 的原 2n 節點准入規則保留。
- fitObjective 新選項 ncs（預設）/psiDelta；舊 JSON 不改寫，執行/報告揭露 objectiveDefaulted。手冊 MSE 為主，Raw MSE(deg²)對照；分波段 MSE=1000√(RSSb/3nb)，不扣 m。

## 暫時門檻換算（已獲使用者核准；階段 3/5 依手冊重新檢討）

- c=(8/3)(π/180)²=0.000812313119431223；NCS chord²≤4(π/180)²(δΨ²+δΔ²)，故 mean NCS RSS/(3n)≤c·Raw MSE。它是較寬鬆上界，非精確等價，不能拿相同數值沿用。

|檔案／名稱|原值／用途|NCS 暫時比較值|
|---|---|---|
|autoWorkflow.ts / useLongWlBaseline|25 deg²；Cauchy full 過大且 long/full cost<.25 時保留 long|0.020307828；.25 比值不改|
|autoWorkflow.ts / B diagnostic|200 deg²；B 診斷警告|0.162462624|
|autoWorkflow.ts / TARGET_MSE|config.targetMse??10 deg²；target 狀態及 B/physical mismatch，非停止條件|預設 0.00812313119|
|autoWorkflow.ts / freshCalculationVerified|0.001 deg²；fresh/candidate cost 差|8.12313119e−7；差值比較仍是啟發式，兩個 cost 差不具同一全域上界保證|
|autoWorkflow.ts、freeFormRefine.ts / lambdaN、lambdaK|.25、.6（×原 ladder scale）；平滑懲罰單位|.00020307828、.000487387872；正則化列 √(3n·c·λ)|

- 換算註解集中 measurementObjective.ts、autoWorkflow.ts；psiDelta 完全用舊值。ΔBIC>10、free-form score 改善 .05/相對 tie 1e−6、Cauchy .25 比例皆無量綱，原值保留。
- LM costEpsilon=1e−15、ftol/xtol/gtol=1e−9（各呼叫 tolerance/maxIterations 亦保留）、SVD/邊界數值規則未更動：這些是數值規則，非 Raw MSE 業務門檻。
- targetMse=10 的手冊等效閾值=1000√(c·10·3n/(3n−m))；m=0 時 90.1276；real=90.1850、sio2=90.6900、transparent=90.4391、U03=91.1792。此相容性標籤不代表 fitAdequacy。

## 四例完整 Automatic（與階段 1 相同設定）

- real：全 65/70/75°、完整資料範圍、起始 300–900 nm、Gaussian、初始 60 nm、固定 Franta 氧化層 2 nm；其他三例直接沿用 phase1/*-input.json。橢圓儀 n/k 未用於目標/調參。
- 其餘案例起始範圍空白；全部主來源 physical。n(1000) 在資料截止<1000 nm 的例子是模型外推，非擬合點。時間為 wall time，部分並行，不能當效能比較。

|案例／階段|d nm|手冊 MSE (n/m)|Raw deg²|n633 / n1000|max k≥450 / k230–280|秒|
|---|---:|---:|---:|---|---|---:|
|real P1|62.8206|6.03784 (2127/8)|0.217357|1.51867 / 1.51146|6.49527e-8 / 0.00233066|501.3|
|real P2 NCS|62.7676|5.55257 (2127/8)|0.201398|1.52027 / 1.51331|0.00000 / 0.00629254|1030.5|
|sio2 P1|100.276|1.32477 (216/8)|0.00568953|1.46420 / 1.45853|0.00129850 / 0.00000950274|86.2|
|sio2 P2 NCS|100.302|1.29039 (216/8)|0.00642499|1.46412 / 1.45826|0.00130244 / 0.0000153105|76.3|
|transparent P1|80.0019|0.647569 (243/5)|0.000856645|1.51015 / 1.51005|0.00000 / 0.00000|53.5|
|transparent P2 NCS|80.0052|0.646311 (243/5)|0.000872028|1.51014 / 1.51004|0.00000 / 0.00000|51.4|
|U03 P1|75.4488|44.2146 (160/9)|10.4468|1.51400 / 1.51298|0.00000 / 0.000915035|182.1|
|U03 P2 NCS|75.1835|42.6603 (160/11)|11.4527|1.51560 / 1.51447|0.00000 / 0.000792509|382.9|

- 實測 NCS 勝出者 max_iter/converged=false（其餘三例及四例 psiDelta 均 cost/true）；預算未增加。不能把 MSE 改善視為已收斂。
- P1 的手冊 MSE 由完全相同的 psiDelta 重跑結果重新計算；P1 時間沿用原階段 1，psiDelta 重跑耗時另存 threshold-ledger.json。

|案例／階段|分波段手冊 MSE（未扣自由度）|分波段 Raw MSE deg²|
|---|---|---|
|real P1|13.3702 / 5.61751 / 3.20788 / 5.49398|0.732977 / 0.151207 / 0.0540803 / 0.286578|
|real P2 NCS|11.2398 / 5.41940 / 2.90127 / 5.58642|0.561001 / 0.160021 / 0.0408479 / 0.298557|
|sio2 P1|2.31961 / 1.39550 / 0.889595 / —|0.0203517 / 0.00624015 / 0.00200380 / —|
|sio2 P2 NCS|2.23614 / 1.32349 / 0.898427 / —|0.0184660 / 0.00880481 / 0.00276959 / —|
|transparent P1|0.630645 / 0.679598 / 0.632161 / —|0.000840653 / 0.000889705 / 0.000847920 / —|
|transparent P2 NCS|0.630920 / 0.675096 / 0.632066 / —|0.000845661 / 0.000931552 / 0.000852628 / —|
|U03 P1|63.9327 / 2.66590 / 1.23343 / —|22.2457 / 0.0666891 / 0.00455050 / —|
|U03 P2 NCS|61.5568 / 2.49700 / 1.08457 / —|24.3990 / 0.0565627 / 0.00192739 / —|

- 波段順序：[190,300)、[300,450)、[450,900]、>900 nm；空波段 —。無擴張資料端點容差，U03 的原設定 900 排除浮點值 900.0000000000001。

## 門檻逐例稽核

- 下表每格為「psiDelta 完整流程 / NCS 完整流程」的實際判斷（T/F）；每一套曲線另套兩種單位的完整值/判斷在 threshold-ledger.json。

|案例|Cauchy >25 / long rescue|B>200|fresh 通過|target 通過|physical mismatch|Raw 門檻提前停止|
|---|---|---|---|---|---|---|
|real|F/F；F/F|F/F|T/T|T/T|F/F|F/F|
|sio2|F/F；F/F|F/F|T/T|T/T|F/F|F/F|
|transparent|F/F；F/F|F/F|T/T|T/T|F/F|F/F|
|U03|T/T；T/T|F/F|T/T|F/T|T/F|F/F|

- U03 是唯一絕對門檻判斷差異：psiDelta 曲線：Raw=10.4468>10、mean NCS=0.00191828<0.00812313；ncs 曲線：Raw=11.4527>10、mean NCS=0.00177819<0.00812313。兩種曲線都呈現舊 target F、新 target T；B 已通過，所以 mismatch T→F。
- 其他三例每個絕對門檻均無判斷差異；BIC 仍會依新目標改變節點停止/選擇，完整 ΔBIC history 已保存，不歸因於 Raw 門檻提前停止。
- NCS 實測手冊 MSE 6.03784→5.55257，但 k230–280 僅 0.00629254，仍未找回強 UV 吸收；本階段不是 UV 問題已解決的證據。

## 檢查、介面與待核准事項

- typecheck、production build 通過（僅既有 chunk-size 警告）；新單元 9/9：手算/DOF、Δ±360、解析 Jacobian 對中心差分、波段、無權重、σ 資料不可誤判 NCS 充分性、上界、舊 JSON 揭露、be899e5 原始碼獨立建置/完整 SiO2 逐位比對。
- 四例 psiDelta 的 d、Raw、layers、n/k、B 係數、Cauchy 都與 phase1 逐位相同；SiO2 另比 free-form 曲線/模型、共變異/統計（排除 elapsedMs）、模型比較；未把時間/新增揭露欄位算作科學結果差異。
- 核准的 Stage4.9c1 單一測試已改 physical/n=1.5/主結果與預設物理標籤，該組 8/8。其他既有斷言與容差未改。
- 待核准失敗 1 項：P1「Unconfigured SiO2 stays bitwise equal to 146ff37 (fresh full workflow)」；原 d=100.27649886490039，新 d=100.3018613081559。原因是未設定目標現在預設 NCS；P1 組 13/14，保留失敗斷言等待核准。
- Chromium 快取原路徑 spawn UNKNOWN；workspace 副本 141.0.7390.37 可啟動，但 localhost EACCES。以 Playwright route.fulfill 從本地 dist 提供 HTTPS 測試頁；同原始碼 worker 另本地 bundle 成 Blob，不經網路。
- 介面互動通過：完整範圍/AOI 顯示及編輯、起始欄位與說明、不合法範圍 fallback、改目標/範圍/AOI 後失效原因、主手冊 MSE/Raw、失效報告主結果 null 並保留歷史；pageerror=0。
- ui-settings.png、ui-invalid-range.png、ui-invalidated.png、ui-manual-mse.png 為階段 1 補測及本階段截圖。報告經實際 UI worker 產生、由 Blob/anchor 擷取並驗證；原生磁碟下載 canceled，未列為通過。
- 未跑 50 組、完整 verify；未上傳資料/預覽。暫時上界門檻較寬鬆及 NCS 目標改變後的模型/節點選擇需階段 3/5 重新檢討。
- 修改：App、FittingStrategyModal、FitAssessmentSummary、FittingStatusBottomBar、FinalFitResultModal、validationReport、autoWorkflow、measurementObjective（新）、freeFormRefine/Ladder/Optics、transparentResidual、ellipsometry types、核准 Stage4.9c1 測試、新 P2 測試及本報告。
- CLI tsx 原始輸出的 buildCommit=local（未偽造）；production 由 Vite 注入 Git SHA。基底 SHA、最終提交及各修改檔 SHA-256 另存 run-manifest.json 供追溯。
- 原始輸入/輸出/progress/report、完整比較、門檻值、測試、瀏覽器記錄在 .qa/manual_method/phase2/（不提交）。
