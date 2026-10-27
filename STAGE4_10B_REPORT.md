# Stage 4.10b — 基板氧化層介面與新專案預設（2026-10-27）

## 路徑稽核與隔離

- UI新增專案：App.handleNewProject('blank')；初始#empty與清除本分頁後重載亦使用UI新專案入口。
- CSV：App.handleImportCsvSuccess，原本併入當前專案，現在經projectWithImportedCsv套用UI預設。
- 基板UI：LayerParamPanel的substrate卡片；摘要：FitAssessmentSummary。
- 新增createUserProject包裝原createBlankProject；defaultProjects工廠、標準SiO₂/TiO₂樣品、引擎缺省均不變。
- 舊JSON直接importProjectJson，不套用新預設；App記錄該專案來自JSON，後續換CSV也不追加原本不存在的oxide。
- 由UI新建或初始示範工作區匯入CSV時，Si且未有明示oxide設定者預設enabled=true、2 nm。
- 已設定的停用／厚度選擇在CSV匯入時保留；非Si基板不加入預設。切換成非Si模型時停用氧化層。
- 基準測試使用defaultProjects，4.9c-1另有createBlankProject呼叫；全部未變，沒有將UI預設放入工廠或引擎。

## 介面、結果與匯出

既有基板卡片內新增「基板氧化層」開關、固定厚度nm輸入（0–5，初值2）、
SiO2（熔融石英）光學常數，Franta et al.資料名稱。沿用卡片樣式，不新增視窗或改整體版面。
結果摘要顯示「基板氧化層：包含 2 nm」及來源；設定變動沿既有hook使舊擬合結果失效。
厚度沒有加入擬合變數。

n/k CSV、驗證報告及擬合結果來源沿用4.10a；CSV舊欄位順序與舊呼叫格式不變，metadata在尾端。
專案JSON除保留substrate.oxide外，即使尚未擬合也加入substrateOxide來源描述。
重新匯入舊JSON沒有oxide欄位仍保持無氧化層。

## 改動檔案（4.10b共9檔）

1. `src/data/userProjects.ts`：UI專用新專案與CSV入口。
2. `src/App.tsx`：使用UI工廠、JSON/CSV來源隔離。
3. `src/components/LayerParamPanel.tsx`：開關／厚度／來源卡片。
4. `src/components/FitAssessmentSummary.tsx`：擬合氧化層摘要。
5. `src/data/export.ts`：未擬合專案JSON也保存來源說明。
6. `scripts/stage4_10b-tests.ts`：新預設、隔離、JSON與匯出專項。
7. `scripts/stage4_10b-workflows.ts`：Automatic及Expert新專案流程檢查。
8. `scripts/stage4_10b-browser.mjs`：本機實際瀏覽器操作檢查。
9. `STAGE4_10B_REPORT.md`：本報告。

4.10a已先依20檔清單獨立提交：`b588f20f1996ff69bd425ddbf938bce9a091981d`。
其報告已補明worker失敗根因及被校正的適配器位於新增scripts/stage4_10a-tests.ts，
由self={postMessage,close}校正成self=globalThis後再接訊息方法；不是修改既有worker測試。
兩階段不修改node_modules、套件、鎖定檔、既有斷言或14個歷史／獨立TMM測試。

## 驗證

- 4.10b獨立專項7/7；4.10a專項10/10。
- 瀏覽器6/6：初始標樣不變、CSV新專案2 nm、可見來源卡片、厚度／開關保留、
  舊JSON與換CSV保持缺省、新增專案選單2 nm、輸入0–5 nm、無頁面執行錯誤。
- 首次Edge在沙箱中啟動失敗（存取／crashpad），同一腳本在核准的沙箱外通過；斷言及瀏覽器設定未改。
- typecheck/build通過；建置有既有動態匯入、效能與chunk>500 kB提示，不另改拆包設定。
- 完整verify僅執行一次：original29/29、worker8/8、scientific98/100；所有案例名稱與通過狀態和基準相同，兩項已知失敗的完整錯誤文字及數值完全一致，新增失敗0。
- 未擬合JSON來源補充後只重跑短專項與typecheck；提交後將重建dist供commit版本核對，不重跑完整擬合回歸。

同一份既有createSiO2OnSiProject合成量測資料，透過UI新專案／CSV入口開啟2 nm氧化層，
未重生量測值、未調σ、未針對樣品改參數：

| 流程 | 完成 | converged | Raw MSE deg² | 膜厚nm | 耗時s |
|---|---|---|---:|---:|---:|
| Automatic，既有gaussian流程 | 是 | true | 0.01006323072989135 | 97.99032057740465 | 18.813 |
| Expert，階段0–5 | 是 | true | 0.005349619383475647 | 98.32557483144268 | 23.025 |

兩者輸出Ψ/Δ有限且保留enabled=true、thicknessNm=2與Franta來源。
這驗證新預設可走完整流程；原合成量測未含這2 nm層，因此不將上述膜厚視為同結構真值恢復測試。

## 提交與預覽程序

4.10a與4.10b分開提交；不推送。清單外的補充規劃檔不提交，.qa與原始.mat均不提交。
只使用本機Wrangler whoami確認帳號49414658feba62c8f09d39afe94a675a，
新commit後重建並核對dist/version.json；只使用wrangler versions upload，標籤為commit前7碼。
正式deployment與流量比例用上傳前後deployments list唯讀比對；不建立正式deployment。
預覽網址需以實際CLI輸出為準，並讀取預覽version.json確認HTTP200與完整commit一致。
預覽實際版本ID／網址／前後核對結果保存於.qa/stage4_10b/並在最終回覆交付。
