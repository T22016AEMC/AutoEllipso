# Stage 4.13b — Gen-Osc reference
實作範圍：Automatic 的 B-spline 草稿與既有物理初始化之間新增獨立參考階段。
不將 Gen-Osc 的曲線、參數、膜厚或氧化層回寫到後續；Expert、TMM、氧化層引擎、選模優先序均未修改。
父 commit：8fb9490309373cb35fc6806d7ada766c489c2b88；本報告所屬提交以 git log -1 -- STAGE4_13B_REPORT.md 查得。

## 物理模型與選擇
ε=b0+Σχ+s Ep²/(Ep²−E²)；b0為唯一 ε∞／ε1 常數偏移；最多四吸收振子，可混 G/L/TL/Drude（最多一 Drude）。
重用原解析 G(Dawson)、L、TL、Drude 核心，不複製其公式；UV極點獨立解析計算，未傳 Γ=0 給舊 helper。
能量 eV、真空波長 nm、膜厚 nm、ε/n/k 無因次；原始來源與公式見 SCIENTIFIC_REFERENCES.md 和結果 provenance。
b0∈[1,30]，Ep∈[1.5Emax,4Emax]，s∈[0,30]；G/L/TL振幅上限100/250/600，下限0。
E0∈[0.1Emin,4Emax]，寬度下限最小正能量間隔的一半，上限2ΔE；Drude wp∈[0,15]、Γ∈[0.005,2.5]。
TL透過原核心安全域處理；膜厚／氧化層只在獨立副本中用原邊界擬合，不改專案設定或既有引擎。
BIC重用 splineBic：有σ為χ²+p lnN，無σ為N ln(RSS/N)+p lnN；σ缺席沿用原均勻權重規則。
p為所有未鎖定結構參數（碰界仍計數），p>N/2拒絕；精確零振幅選定槽刪除後重擬合；零強度極點位置／強度鎖定。
在收斂候選中，ΔBIC≤10取參數最少者；沒有收斂候選才提供 provisional，明確警示，絕不標成已收斂。
容量不足或同資料 BIC 差>10時顯示「所選物理模型可能無法表達 Gen-Osc 參考結構；未自動更換模型。」

## 成本控制
M=0兩起點；M=1…4每階八起點，含峰種子、實際帶內分層、VUV、G/L/TL/Drude與混線型的兩種排列；不用隨機。
每個AOI使用相同的最多20個波長，依排序波長索引等距抽取並保留兩端；原觀測值／σ不修改。
粗擬合10迭代，依粗資料 weightedMse取前二名全資料各32迭代；最佳者若max_iter最多再續一次32迭代。
每階起點與實際迭代／耗時／狀態／碰界均存runs；最多49次搜尋LM＋1次刪槽LM，選定點統計另算。
連續兩階 BIC改善不超過10就停止，最多M=4；不依max k分流，不改既有物理20/24起點或free-form排程。
可取消；失敗／未收斂均在結果揭露；所有後續舊流程仍只使用原本輸入。

## 驗證結果
完整verify一次：typecheck／build通過；original29/29、worker8/8、scientific98/100。
scientific兩項失敗名稱及detail與4.11留存基準逐位相同，未修改任何既有斷言或容差，100總數不變。
第一項仍為99.9983798485583與99.99715906148896比較、容差0.001；第二項仍為Stage4.1 SiO2 regression and timing。
既有獨立專項：4.10a 10/10；4.10b 7/7；4.10d 4/4；4.11 11/11。
新專項：12/12；實際Automatic worker／進度／JSON／SiO2精確值1/1；C01/C16額外探針2/2。
獨立數值檢查含：UV有限阻尼極限／數值KK、四核心KK／有限值／被動性、前向差分選用、參數計數／零振幅選定槽、確定性／取消、DTO／JSON／CSV／UI。
三個完整流程與4.13a留存輸出deepEqual：只排除新增genOsc、elapsedMs、executionTimeMs與log時間前綴，其餘所有舊欄位逐位相同。
SiO2舊流程d=99.9983798485583 nm、Raw MSE=0.008640190253529662，主流程及實際worker均精確相等。

| KK自洽合成驗收 | 所選階數 | 峰高／真值 | 峰位誤差 eV | 狀態 |
|---|---:|---:|---:|---|
| transparent | 0 | 不適用 | 不適用 | converged |
| single | 1 | 1.000033 | 0.000000 | converged |
| narrow-edge | 1 | 0.999953 | 0.000000 | converged |
| broad-single-aoi | 1 | 1.000032 | 0.000000 | converged |
| mixed | 2 | 1.000047 | 0.000000 | converged |
| drude | 1 | 1.027609 | 0.000000 | converged |
| vuv | 1 | 1.000055 | 0.000000 | converged |
透明真值用KK自洽零吸收＋帶外極點；單／三AOI、有／無σ、窄中寬峰、近短波端／較遠峰、混線型、Drude、VUV均包含。
吸收門檻預先固定為峰高0.7–1.3倍、峰位誤差小於生成峰寬；沒有事後修改門檻。
C01（4.12a合成、平坦草稿探針）：比值1.00003150，峰位誤差0.00000000 eV／寬0.15443646 eV，所選1振子。
C16（4.12a合成、平坦草稿探針）：比值0.99986907，峰位誤差0.01072475 eV／寬0.77218229 eV，所選1振子。

## 耗時（各一輪，與4.13a同串行Node量測方法）
Node24.22.0、Core Ultra5 225U；指定Gaussian，保留原設定；不含UI／worker傳輸；原始階段／節點／LM紀錄在.qa/stage4_13b。
| 案例 | 4.13a總秒 | 本輪總秒 | Gen-Osc秒 | 占原總時間 | 占本輪總時間 |
|---|---:|---:|---:|---:|---:|
| sio2 | 30.369 | 67.545 | 9.724 | 32.0% | 14.4% |
| transparent | 27.440 | 53.045 | 5.304 | 19.3% | 10.0% |
| absorbing | 116.713 | 225.773 | 7.941 | 6.8% | 3.5% |
**SiO2為原總耗時32.0%，略高於約30%目標，未宣稱達標。** 不以放寬容差、砍準確度或強制階數掩蓋。
本輪其他舊階段也較4.13a慢；跨時段單輪量測有環境差異，不能把總時間差全部歸因於Gen-Osc。
效能用的既有4.11 Cauchy透明對照本輪選到三振子；不能宣稱所有透明輸入都會0–1。
它與KK自洽透明驗收案例（零振子）不同；有限帶表達與局部解因素未單獨隔離，未以max k限制／強制簡化改結果。

## UI／資料相容
Automatic結果比較區顯示B-spline草稿／Gen-Osc參考／物理n/k兩張並列圖、收斂狀態、BIC、警告與明確Gen-Osc下載鈕；進度新增Gen-Osc。
GenOscResult為純DTO；protocol.ts現有workflow結果型別已可承載，未變更協定；使用者層列表與defaultOpticalExport規則不變。
n/k CSV使用新增最後選用參數傳入Gen-Osc，舊呼叫／欄序原樣；UI所有匯出入口會傳入；擬合曲線CSV有新結果時亦末尾附欄。
genosc_*字串只含reference／genosc_kk_v1／狀態／see_json等短代碼；長來源、參數、警告保留在專案JSON、參數JSON與驗證報告。
本機Wrangler第一次受限網路whoami無法更新token；解除沙箱網路限制的唯讀whoami已確認正確帳號，未要求金鑰或執行login；未再出現日誌EPERM。
建置有>500 kB chunk及plugin耗時提示；PowerShell啟動偶見InitializeDefaultDrives警告；未為消除提示改設定。

## 修改檔案（本次唯一提交清單）
- SCIENTIFIC_REFERENCES.md
- src/App.tsx
- src/models/genOsc.ts
- src/fitting/genOscWorkflow.ts
- src/fitting/autoWorkflow.ts
- src/fitting/optimizer.ts
- src/modelRegistry/registry.ts
- src/types/ellipsometry.ts
- src/components/GenOscReferencePanel.tsx
- src/components/OpticalModelComparisonPanel.tsx
- src/data/export.ts
- src/data/validationReport.ts
- scripts/stage4_13b-fixture.ts
- scripts/stage4_13b-tests.ts
- scripts/stage4_13b-worker-tests.ts
- STAGE4_13B_REPORT.md

## 提交與預覽收據
僅提交上述檔案；.qa/、外部si-final.mat、補充規劃檔不提交；不推送。
提交後從同一commit重新build，確認dist/version.json commit相等，再只用本機wrangler versions upload --tag <hash前7碼>。
版本ID、完整預覽URL、HTTP200與commit核對、上傳前後deployments比較寫入.qa/stage4_13b/preview.json並於最終回覆列出；收據不提交，避免第二次提交／自參照hash。
正式版本必須保持ac2cbe91-7446-415e-b14c-19ebc6c77a8b、100%；未使用deploy／versions deploy或任何指定流量的指令。
