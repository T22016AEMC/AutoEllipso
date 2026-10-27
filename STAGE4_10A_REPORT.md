# Stage 4.10a — 固定厚度基板氧化層（2026-10-27）

## 結果與設定

新增 `Substrate.oxide?: {enabled:boolean;thicknessNm:number;material:string}`。
缺省、停用或0 nm時不增加任何光學狀態，兩條計算路徑維持原數值。
只在Si上方的計算狀態末尾附加固定厚度層，不進入使用者膜層列表，
不改primaryLayerIndex、單層模式、TMM或擬合變數。

程式設定入口（預設2 nm、啟用；厚度可指定，建議0–5 nm）：

```ts
import {withSubstrateOxide} from './src/solver/substrateOxide';
project.substrate = withSubstrateOxide(project.substrate);
```

介面使用方法：匯出專案JSON，在 `substrate` 物件新增以下欄位，重新匯入並重新擬合：

```json
"oxide": {"enabled": true, "thicknessNm": 2, "material": "sio2_franta_fused"}
```

沿用同一份實測資料，分別以enabled=false與true重新擬合後比較190–210 nm；
不要重新生成量測資料。本階段沒有新增開啟預設或UI外觀設定。

## 改動檔案（待核准提交，共20檔）

1. `src/types/ellipsometry.ts`：設定與結果metadata型別。
2. `src/solver/substrateOxide.ts`：最小設定入口、來源描述、唯一展開函式。
3. `src/solver/calculator.ts`：calculatePoint使用共用展開。
4. `src/fitting/freeFormRefine.ts`：快取層狀態時使用同一展開。
5. `src/optics/sio2FrantaData.ts`：3704點ε表、來源及雜湊。
6. `src/optics/oxideMaterials.ts`：獨立氧化層材料登錄，可依ID更換來源。
7. `src/optics/epsilonPchip.ts`：共用ε／能量PCHIP及微小斜率縮放。
8. `src/optics/materials.ts`：Si改用共用PCHIP，普通算術順序不變。
9. `scripts/generate-sio2-franta.py`：從CC0原表產生資料。
10. `src/fitting/autoWorkflow.ts`：Automatic結果保存氧化層來源快照。
11. `src/fitting/engine.ts`：local結果保存來源快照。
12. `src/fitting/expertWorkflow.ts`：Expert結果保存來源快照。
13. `src/data/export.ts`：CSV尾端metadata與JSON設定／來源。
14. `src/data/validationReport.ts`：目前結構與擬合時來源分列。
15. `src/App.tsx`：既有下載動作傳入來源資訊。
16. `src/components/OpticalModelComparisonPanel.tsx`：既有雙下載傳入擬合快照。
17. `scripts/stage4_10a-tests.ts`：新增獨立專項，不接入scientific。
18. `SCIENTIFIC_REFERENCES.md`：出處、單位、授權、完整靈敏度與選擇理由。
19. `licenses/refractiveindex-info-CC0.txt`：來源資料庫完整CC0授權文字。
20. `STAGE4_10A_REPORT.md`：本報告。

CSV舊呼叫保持原格式；新可選metadata參數在所有舊欄位（含free_form_origin）
之後追加enabled、thickness、material、name、reference、source、license與range。
驗證報告分列目前重算的substrateOxide與擬合時substrateOxideAtFit。
既有mat_sio2、TMM、worker protocol、既有斷言與容差保持不變。

## TMM直接呼叫與處理

正式程式只有calculator.ts的calculatePoint與freeFormRefine.ts自行組裝層狀態並
直接呼叫TMM，兩者均使用expandSubstrateOxide。Expert、local residual、freshForward、
calculateSpectrum、驗證報告、worker派送及其他Automatic階段經calculator；
Automatic自由形式梯隊經refineFreeForm。視覺化面板與n/k匯出沒有額外TMM入口。
未發現無法安全共用的正式旁路。

以下14個獨立測試／歷史檔保持原文：`src/tests/unitTests.ts`、
`scripts/scientific-tests.ts`、`scripts/stage4_1-fixture.ts`、`scripts/stage4_5c-support.ts`、
`scripts/stage4_6d-refine.ts`、`scripts/stage4_6d-run.ts`、`scripts/stage4_7a-run.ts`、
`scripts/stage4_7b-run.ts`、`scripts/stage4_8a-run.ts`、`scripts/stage4_8b-audit.ts`、
`scripts/stage4_9a-worker.ts`、`scripts/stage4_9b-forward.ts`、
`scripts/stage4_9b-worker.ts`、`scripts/stage4_9c1-support.ts`。

## 來源、授權與靈敏度

SiO2（熔融石英）光學常數，Franta et al., Proc. SPIE9890,989014(2016)，
doi:10.1117/12.2227580；refractiveindex.info Franta.yml，3704點，24.797–125141 nm。
原表波長μm、n/k無因次；生成ε後對能量eV做PCHIP，超出範圍拋含請求值與有效域的錯誤。
與Si組合的堆疊有效域為兩者交集。

資料檔原文：

> refractiveindex.info database is in the public domain
>
> copyright and related rights waived via CC0 1.0

可使用、修改、重新散布，包含商業用途；完整CC0文字另附。
完整9組靈敏度max/RMS及190–210 nm統計見SCIENTIFIC_REFERENCES.md。
Franta對Franta-300C在1/2/3 nm的最大Δ差0.166405/0.359067/0.572811°；
對Rodríguez-de Marcos為0.052280/0.090583/0.120325°。
檢查觸發停止後，使用者核准採用Franta。核准理由中的厚度換算約0.02–0.07 nm
是量級估計，本次固定厚度比較未做厚度反演；量化的是來源間光學常數差異，密度因素未隔離。

## worker查證與核准斷言

git archive將乾淨HEAD `6a6a7132e60c09ed466379de9567c080ab9c6e5c` 解到.qa/隔離目錄，
保留相同Node24.22.0、tsx4.23.15、esbuild0.25.12、啟動方法與forward輸入。
HEAD同樣在tsx的ESM載入器失敗：`TypeError: l.Int8Array is not a constructor`。
被校正的Node測試適配器位於本次新增的 `scripts/stage4_10a-tests.ts`，不是既有worker測試檔。
原因是該適配器把self設成只有postMessage/close的物件，
載入器選用該self作全域環境，缺少typed-array建構子。改為self=globalThis再接訊息方法，
隔離HEAD成功回傳，新增專項亦通過。正式worker與既有worker測試／設定不變。
沒有更動node_modules、package.json、鎖定檔；先前Wrangler使用外部CLI快取。

檢查statistics型別、產生函式與巢狀欄位：僅elapsedMs屬耗時／時間戳／隨機類欄位。
僅依使用者核准排除新增專項中的statistics.elapsedMs，其餘欄位逐位deepEqual，
不放寬容差、不修改既有斷言。原失敗與修復後重現均保存於.qa/stage4_10a/。

## 驗證結果

| 套件 | 4.9c-2基準 | 本次 | 差異 |
|---|---:|---:|---|
| original | 29/29 | 29/29 | 無 |
| worker | 8/8 | 8/8 | 無 |
| scientific | 98/100 | 98/100 | 同兩項已知失敗，錯誤文字及數值完全相同 |
| 新增獨立專項 | — | 10/10 | 不接入既有套件 |
| typecheck / build | exit0 / 0 | exit0 / 0 | 通過 |

完整verify只執行一次。scientific失敗原文與保存基準逐項完全相等：

1. `Automatic multi-AOI sigma fit converges and retains baseline fit within tolerance`：
   `99.9983798485583 != 99.99715906148896, tolerance 0.001`。
2. `Stage4.1: SiO2 regression and timing against Stage3/4 baseline`：
   `assert.ok(Math.abs(previous.deltaThickness)<1e-3)`。

專項涵蓋缺省／停用／0 nm兩路徑逐位一致、1/2/3 nm獨立TMM、精修與calculatePoint一致、
真Node worker線程的protocol傳輸及forward/local結果與錯誤、JSON往返與來源、CSV相容、
範圍錯誤、3704節點及3703中點ε/n/k有限及保形、Si-final711點逐位不變。

SciPy警告來自Franta近605.898 nm的極小吸收尾端，ε₂割線斜率約−3.75e−310與−6.49e−312，
倒數加權和溢位；原表有5個此類內點。新版只對非有限分母使用等價縮放，資料及容差不變。

建置有既有動態匯入提示及新增chunk>500kB提示（主chunk701.74kB、gzip243.23kB）；
未增加未核准的拆包或設定修改。Git另有LF→CRLF提示。
上次文件寫入曾因自動審查用量限制未執行，本次續行補齊；不是程式或測試失敗。

所有原始輸出在.qa/，不提交。尚未提交、推送或部署；si-final.mat與補充規劃檔未修改。
