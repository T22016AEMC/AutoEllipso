# Stage 4.9c-2 — Si-final 基板表（2026-10-27）

## 先讀取、先回報

修改前已在對話中回報：外部 `../si-final.mat` 實際是 ASCII 文字，沒有
MATLAB 變數或 struct。前三行為來源說明、`eV`、`e1e2`；資料為 636×3，
欄位依序為能量（eV）、ε₁、ε₂（介電常數無因次）。能量嚴格遞減、無重複，
由 6.6 至 0.2 eV；首列 `(6.6, -6.003154, 4.274203)`、末列 `(0.2, 11.71568, 0)`。

- 原始檔 SHA256：`4a9bc5d7debae3522c46cbcb50c8df0a61db33240dd1423e8254a425d47457b2`。
- 以高精度 hc 換算的先行回報：187.854846110909–6199.209921660013 nm。
- 程式沿用既有 `HC_EV_NM = 1239.841984`，實際支援 **187.854846060606–6199.209920 nm**。
- 完整涵蓋舊表190–1000 nm、既有註冊上限1200 nm、4.9c-1測試190–900 nm；未觸發範圍停止條件。
- 此為提供檔案的涵蓋範圍，不將全部資料範圍宣稱為論文實測範圍。

## 改動檔案

- `scripts/generate-si-final.py`：唯讀解析外部原始檔、驗證格式，產生升冪能量資料；不複製.mat。
- `src/optics/siFinalData.ts`：636列原始ε資料、來源與雜湊。
- `src/optics/materials.ts`：ε₁／ε₂對能量PCHIP，再轉n/k；移除舊線性內插與端點夾值；保留供4.9a診斷使用的衍生n/k節點檢視。
- `src/models/tabulated.ts`：Si模型引用、方程式、版本與實際範圍；calculateEpsilon直接回傳內插ε。
- `src/materialRegistry/materialRegistry.ts`：Si材料引用與範圍一致化。
- `SCIENTIFIC_REFERENCES.md`：Herzinger et al., J. Appl. Phys.83,3323–3336(1998)，doi:10.1063/1.367101；資料來源、單位與PCHIP方法。
- `scripts/stage4_9c2-tests.ts`：獨立專項檢查，不接入或更改既有套件，保留scientific總數100。
- `STAGE4_9C2_REPORT.md`：本報告。

PCHIP採加權調和平均內點導數、極值點零導數與受限單側端點導數，對ε₁、ε₂分別計算；
正式Si路徑不對n/k線性內插。非有限或範圍外波長拋RangeError，含請求值與有效範圍，
經模型各入口與基板calculator傳遞；不改4.9c-1未知模型直接拋錯的做法。

## 驗證

- Si-final專項：通過。636列與來源逐值一致、636節點回復、獨立展開Hermite多項式的離點檢查、5715取樣的保形／非負k，以及邊界內與邊界外各模型入口／calculator拋錯。
- 最終typecheck：exit 0；最終build：exit 0。首次typecheck因4.9a腳本的既有匯出引用失敗，補回由新資料推導的節點檢視後通過。
- original：29/29；worker：8/8，與基準一致。
- scientific：**98/100**，與基準98/100相同；兩個失敗名稱完全相同，新增失敗0。保持原斷言，不需修改任何斷言來完成換表。

| 驗證 | 4.9c-1基準 | 本次 | 差異 |
|---|---:|---:|---|
| original | 29/29 | 29/29 | 無 |
| worker | 8/8 | 8/8 | 無 |
| scientific | 98/100 | 98/100 | 同兩項已知SiO₂失敗，新增0 |

兩項失敗的實際輸出：

1. `Automatic multi-AOI sigma fit converges and retains baseline fit within tolerance`：
   基準為 `100.27386919748632 != 99.99715906148896, tolerance 0.001`；
   本次為 `99.9983798485583 != 99.99715906148896, tolerance 0.001`。
   數值改變，但仍超過既有0.001 nm容差（約0.001220787 nm），保持失敗。
2. `Stage4.1: SiO2 regression and timing against Stage3/4 baseline`：
   仍為 `assert.ok(Math.abs(previous.deltaThickness)<1e-3)`，錯誤文字與基準相同。

完整verify只執行一次；其合併摘要仍如實保留首次typecheck失敗。
修復診斷匯出後僅重跑typecheck、build與短專項檢查，沒有重跑完整擬合。
最終彙整為 `.qa/stage4_9c2-verification.json`，完整結果與日誌為
`.qa/scientific-tests.json`、`.qa/v2-scientific-tests.log`、`.qa/v2-original-tests.log`、
`.qa/v2-worker-tests.log`；舊scientific結果另保存於`.qa/stage4_9c2-scientific-baseline.json`。

既有測試／斷言／容差未改；核對scientific、baseline、worker、unitTests主檔均與HEAD相同。
原始檔讀取前後SHA256一致；未加入Git、未複製到src、未提交任何檔案。
未調整單一樣品參數，未處理三項延後小修，未推送或部署。
