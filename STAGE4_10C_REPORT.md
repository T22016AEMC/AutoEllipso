# Stage 4.10c — 左側常駐氧化層設定（2026-10-27）

4.10b的控制項原在LayerParamPanel，必須點左側Substrate才顯示；左側卡片只有材料／模型。
舊瀏覽器六項分別檢查初始範例與CSV預設JSON、點卡片後可見、手動設定跨CSV保留、
舊JSON與換CSV、新專案、範圍與頁面錯誤。沒有涵蓋左側直接可見或接續擬合。

現在左側樣品結構的Substrate卡片直接顯示開關、0–5 nm厚度與Franta熔融石英來源。
原參數區共用同一控制元件，兩處同步；無獨立視窗。手動開關／輸入保存oxide.userSet=true。
CSV匯入對未手動設定的Si套用2 nm並顯示提示，名稱與膜層不變；已手動設定則保留。
JSON開啟當下完全依原設定，缺省仍無氧化層；之後若匯入CSV，依新規則判斷userSet。
既有projectWithImportedCsv呼叫保留原語意，App明示啟用新規則；標準工廠與引擎缺省不變。

改動9檔：src/App.tsx、src/types/ellipsometry.ts、src/data/userProjects.ts、
src/components/SampleStackPanel.tsx、LayerParamPanel.tsx、FitAssessmentSummary.tsx、
SubstrateOxideControls.tsx（後三者同在components/）、scripts/stage4_10c-browser.mjs、本報告。

新增真實瀏覽器6/6：初始範例卡片可見且關閉；真合成CSV替換後2 nm與提示、名稱／膜層不變；
開啟Automatic完成及標示；手動關閉／改厚度後CSV不覆蓋；關閉Automatic完成及標示；
儲存重開保留userSet與設定、舊JSON缺省且控制仍可見。測資為既有合成量測，沒有按樣品調參。
4.10a專項10/10、4.10b專項7/7、typecheck/build通過；既有斷言未改。
本階段無厚度擬合；4.10d另行實作、提交。完整三組回歸依本次任務於4.10d完成後各執行一次。
原始結果及截圖位於.qa/stage4_10c/，不提交；補充規劃與.mat不提交，不推送、不建立正式部署。
