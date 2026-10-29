# Stage 4.14 — Gen-Osc n/k 參數化
父版本：8fb9490309373cb35fc6806d7ada766c489c2b88；本次提交可用 git log -1 -- STAGE4_14_REPORT.md 查得。
## 實作與範圍
Automatic：B-spline → 所選 registry 模板 n/k 參數化 → 原物理 Ψ/Δ 最佳化。auto 時各候選分別參數化。
B-spline 草稿無逐點成對 σ_n/σ_k，實際均勻權重；未估計新雜訊。若輸入具完整正有限成對 σ，才使用其倒數殘差權重。
殘差每點 [n_model−n_bs,k_model−k_bs]；不包含膜厚，僅記錄 B-spline d。原 calculateEpsilon、邊界與中央差分 LM 重用。
每階5個確定性起點、最多80迭代：原峰起點＋3帶內分層＋1帶外VUV；模型槽上限3，Drude單一結構，最多15次LM／模型。
階數1…槽上限；BIC=splineBic 無σ RSS公式，N=2×點數、p=未鎖定參數數；收斂候選中 ΔBIC≤10 取最少槽數。
精確零振幅槽壓縮並重計p，不使用振幅閾值；TL以既有聯合域驗證拒絕無效候選，未改原參數邊界。
無有效收斂候選回原峰初始化並揭露；可取消，未收斂不標成已收斂。逐起點初值、狀態、迭代、BIC、RMS與耗時均在DTO。
移除4.13b Ψ/Δ reference、混線型、UV極點及registry轉接器；舊JSON reference欄位可讀、保留其他語意但不顯示。
optimizer.ts 與8fb9490逐位元相同（含移除differenceScheme）；Expert/TMM/氧化層/模型公式/全域膜厚/多起點擾動與重匹配/free-form/defaultOpticalExport未改。
證據：.qa/stage4_14/source-invariants.json；保護路徑git diff為空，Automatic受保護程式區域正規化文字相同。
UI沿原面板顯示B-spline／Gen-Osc／物理n/k；進度「Gen-Osc 參數化」。CSV末尾附genosc模型、狀態、階數、fallback、n、k、短警告碼。
JSON及驗證報告保留完整候選與警告；舊CSV呼叫和舊欄順序保持。
## 合成驗收與33組對照
只用KK自洽合成資料；33組沿用4.12a既定分類（峰比0.75–1.25且能量誤差≤真值sigma為recovered，峰比<0.5為lost，其餘distorted）。
父版本：recovered 33/33；新版本：recovered 32/33、distorted 1/33。僅代表此33組，峰標記不等於整體擬合正確。
C16及VUV組明顯退化，未藉調整排程、門檻或斷言處理；Raw MSE升逾10%的33組案例為C11/C15/C16/C19。
C11仍recovered但Raw MSE由0.000924471升至0.180965124；C15由0.000928808升至1.641235705；C19由0.000922122升至0.004706535。
| ID | 標記 父→新 | 峰比 父→新 | 峰位誤差 eV 父→新 | d nm 父→新 | Raw MSE 父→新 | n MAE 父→新 | 模型 父→新 |
|---|---|---|---|---|---|---|---|
| C01 | recovered → recovered | 1.037401 → 1.000019 | 0.004531586 → 0.000000 | 30.48728 → 30.00092 | 1.371349 → 0.0009232567 | 0.01091616 → 0.00005152943 | tauc_lorentz → gaussian |
| C02 | recovered → recovered | 1.000345 → 1.000433 | 0.000000 → 0.000000 | 99.99579 → 99.99751 | 0.0009327792 → 0.0009016393 | 0.00004876125 → 0.00002409739 | gaussian → gaussian |
| C03 | recovered → recovered | 0.9999440 → 0.9999440 | 0.0008808128 → 0.0008808128 | 29.99978 → 29.99978 | 0.0009291838 → 0.0009291838 | 0.000002956608 → 0.000002956607 | gaussian → gaussian |
| C04 | recovered → recovered | 1.000045 → 1.000045 | 0.0008808128 → 0.0008808128 | 99.99989 → 99.99989 | 0.0009647560 → 0.0009647560 | 0.000008995921 → 0.000008995766 | gaussian → gaussian |
| C05 | recovered → recovered | 0.9996320 → 0.9996320 | 0.003409089 → 0.003409089 | 30.00190 → 30.00190 | 0.0009267769 → 0.0009267769 | 0.0001520604 → 0.0001520617 | gaussian → gaussian |
| C06 | recovered → recovered | 0.9995943 → 0.9996259 | 0.003409089 → 0.003409089 | 99.99944 → 99.99945 | 0.0009659849 → 0.0009639222 | 0.0001365469 → 0.0001367559 | gaussian → gaussian |
| C07 | recovered → recovered | 1.000076 → 1.000096 | 0.002144951 → 0.002144951 | 30.00019 → 30.00438 | 0.0009272885 → 0.0009187802 | 0.00002437416 → 0.0001376216 | gaussian → gaussian |
| C08 | recovered → recovered | 1.000063 → 1.000063 | 0.002144951 → 0.002144951 | 99.99950 → 99.99950 | 0.0009680984 → 0.0009680984 | 0.00001722660 → 0.00001722661 | gaussian → gaussian |
| C09 | recovered → recovered | 0.9976782 → 0.9976782 | 0.007821615 → 0.007821615 | 30.00338 → 30.00338 | 0.0009255002 → 0.0009255002 | 0.0001070786 → 0.0001070786 | gaussian → gaussian |
| C10 | recovered → recovered | 0.9986636 → 0.9986643 | 0.007821615 → 0.007821615 | 100.0154 → 100.0154 | 0.0009499633 → 0.0009499559 | 0.0001353528 → 0.0001354038 | gaussian → gaussian |
| C11 | recovered → recovered | 1.001675 → 1.128447 | 0.003300407 → 0.009811844 | 30.00440 → 30.62711 | 0.0009244711 → 0.1809651 | 0.0001450342 → 0.01400853 | gaussian → lorentz |
| C12 | recovered → recovered | 1.000061 → 0.9998685 | 0.003300407 → 0.003300407 | 100.0003 → 100.0032 | 0.0009641510 → 0.0009553040 | 0.00001086830 → 0.00003850986 | gaussian → gaussian |
| C13 | recovered → recovered | 0.9988710 → 0.9986896 | 0.005521942 → 0.005521942 | 30.00209 → 30.00505 | 0.0009267163 → 0.0009179999 | 0.00007038058 → 0.0001554928 | gaussian → gaussian |
| C14 | recovered → recovered | 0.9988561 → 0.9987846 | 0.005521942 → 0.005521942 | 99.99885 → 99.99994 | 0.0009705661 → 0.0009338928 | 0.00004042809 → 0.00004361521 | gaussian → gaussian |
| C15 | recovered → recovered | 1.000018 → 0.7767491 | 0.005494675 → 0.1274650 | 30.00163 → 39.07387 | 0.0009288076 → 1.641236 | 0.00004248802 → 0.2182844 | gaussian → lorentz |
| C16 | recovered → distorted | 1.029751 → 2.379075 | 0.04696189 → 2.788436 | 133.6727 → 58.01923 | 22.71519 → 225.0761 | 0.2105882 → 0.7982273 | lorentz → gaussian |
| C17 | recovered → recovered | 0.9999711 → 1.000064 | 0.001219409 → 0.001219409 | 60.00289 → 59.99801 | 0.0009612482 → 0.0009735635 | 0.00004391444 → 0.00004166629 | gaussian → gaussian |
| C18 | recovered → recovered | 0.9994009 → 0.9994101 | 0.008850234 → 0.008850234 | 60.00143 → 60.00189 | 0.0009272189 → 0.0009218233 | 0.00003496830 → 0.00005258408 | gaussian → gaussian |
| C19 | recovered → recovered | 0.9999572 → 0.9974720 | 0.002395217 → 0.002395217 | 99.99944 → 100.2180 | 0.0009221221 → 0.004706535 | 0.00001023450 → 0.001814455 | gaussian → gaussian |
| C20 | recovered → recovered | 0.9996983 → 0.9997352 | 0.004289902 → 0.004289902 | 30.00484 → 30.00494 | 0.0009598612 → 0.0009597282 | 0.0001382253 → 0.0001542328 | gaussian → gaussian |
| C21 | recovered → recovered | 0.9998351 → 0.9999074 | 0.0006253296 → 0.0006253296 | 100.0000 → 100.0001 | 0.0009259474 → 0.0009172549 | 0.00002198231 → 0.00002720086 | gaussian → gaussian |
| C22 | recovered → recovered | 0.9997162 → 0.9998234 | 0.002144951 → 0.002144951 | 30.00801 → 30.01169 | 0.0009568678 → 0.0009503089 | 0.0001732870 → 0.0003039419 | gaussian → gaussian |
| C23 | recovered → recovered | 1.000547 → 1.000400 | 0.003250611 → 0.003250611 | 60.00532 → 59.99982 | 0.0009570677 → 0.0009667866 | 0.00005239474 → 0.000009628964 | gaussian → gaussian |
| C24 | recovered → recovered | 0.9998005 → 0.9997201 | 0.004074594 → 0.004074594 | 59.99816 → 60.00297 | 0.0009513890 → 0.0009593114 | 0.00008734207 → 0.00008542930 | gaussian → gaussian |
| C25 | recovered → recovered | 0.9994750 → 0.9998890 | 0.006434852 → 0.006434852 | 30.00519 → 30.02314 | 0.0009659358 → 0.0009502821 | 0.0001276957 → 0.0005548131 | gaussian → gaussian |
| C26 | recovered → recovered | 0.9997929 → 0.9997929 | 0.006434852 → 0.006434852 | 99.99769 → 99.99769 | 0.0009570735 → 0.0009570735 | 0.00001753516 → 0.00001753495 | gaussian → gaussian |
| C27 | recovered → recovered | 1.000037 → 0.9999522 | 0.003863160 → 0.003863160 | 59.99732 → 60.00531 | 0.0009570867 → 0.0009496794 | 0.00004155079 → 0.00007728144 | gaussian → gaussian |
| C28 | recovered → recovered | 0.9998889 → 0.9998751 | 0.0008318174 → 0.0008318174 | 59.99728 → 59.99665 | 0.0009415558 → 0.0009268424 | 0.00005653916 → 0.00006881788 | gaussian → gaussian |
| C29 | recovered → recovered | 0.9998882 → 0.9998882 | 0.006264980 → 0.006264980 | 30.00729 → 30.00729 | 0.0009637427 → 0.0009637427 | 0.0001705007 → 0.0001705007 | gaussian → gaussian |
| C30 | recovered → recovered | 0.9982960 → 0.9982626 | 0.008579803 → 0.008579803 | 30.01519 → 30.00986 | 0.001117949 → 0.0009546566 | 0.0003675849 → 0.0003036926 | gaussian → gaussian |
| C31 | recovered → recovered | 0.9969475 → 0.9968442 | 0.009460616 → 0.009460616 | 30.01145 → 30.01089 | 0.0009469296 → 0.0009478143 | 0.0003749707 → 0.0003303831 | gaussian → gaussian |
| C32 | recovered → recovered | 0.9986285 → 0.9986285 | 0.005509310 → 0.005509310 | 30.00753 → 30.00753 | 0.0009597704 → 0.0009597704 | 0.0002705430 → 0.0002705422 | gaussian → gaussian |
| C33 | recovered → recovered | 0.9994410 → 0.9994315 | 0.004645403 → 0.004645403 | 30.00676 → 30.00712 | 0.0009557908 → 0.0009635961 | 0.0001938302 → 0.0002372171 | gaussian → gaussian |
| transparent | not_applicable → not_applicable | — → — | — → — | 80.00186 → 80.00186 | 0.0008566451 → 0.0008566451 | 0.00001536542 → 0.00001536541 | gaussian → gaussian |
| single | recovered → recovered | 1.001872 → 1.001873 | 0.01225810 → 0.01225810 | 80.00404 → 80.00398 | 0.0008536092 → 0.0008536113 | 0.00004924929 → 0.00004900678 | gaussian → gaussian |
| narrow-edge | recovered → recovered | 1.030211 → 1.032996 | 0.03092989 → 0.03092989 | 80.01881 → 80.00216 | 0.02104624 → 0.006072467 | 0.0005074272 → 0.0006368406 | gaussian → gaussian |
| broad-single-aoi | recovered → recovered | 0.9998073 → 0.9998083 | 0.01538229 → 0.01538229 | 80.14949 → 80.14940 | 0.003156668 → 0.003156669 | 0.001587133 → 0.001586422 | gaussian → gaussian |
| drude | distorted → distorted | 1.303398 → 1.303398 | 0.000000 → 0.000000 | 80.12910 → 80.12910 | 0.003203765 → 0.003203765 | 0.001687574 → 0.001687572 | drude → drude |
| vuv | recovered → distorted | 1.011121 → 9.359764 | 0.01225810 → 1.086124 | 80.02773 → 76.45284 | 6.311535 → 562.1204 | 0.007329842 → 0.3814711 | gaussian → gaussian |
完整CSV/JSON含weighted MSE、nm/eV峰誤差與fallback模型：.qa/stage4_14/comparison.{csv,json}；逐模型候選與完整曲線在runs/。
## 回歸與斷言（未修改）
scientific：98/100。失敗細節見下列原始差異檔。
stage4_10a：10/10。
stage4_10b：7/7。
stage4_10d：4/4。
stage4_11：9/11。失敗細節見下列原始差異檔。
stage4_14：20/20。
完整verify只執行一次，逐命令結果見 .qa/verification-summary.json；原始stdout/stderr見 .qa/stage4_14/verify.log。
既有期望值、實際值、首項逐位差異及數值差量：.qa/stage4_14/regression-differences.json；未更新既有基準JSON或容差。
stage3-before.json：d期望=99.99715906148896、實際=99.99826870301943、差=0.001109641530476324（既有容差0.001）；Raw MSE期望=0.009153355272130782、實際=0.008728388675258747、差=-0.000424966596872035（既有容差0.00001）。
stage4_1-before.json：d期望=99.99715991446588、實際=99.99826870301943、差=0.0011087885535516762（既有容差0.001）；Raw MSE期望=0.009153357823814337、實際=0.008728388675258747、差=-0.00042496914855559044（既有容差0.00001）。
scientific失敗：Automatic multi-AOI sigma fit converges and retains baseline fit within tolerance；AssertionError [ERR_ASSERTION]: 99.99826870301943 != 99.99715906148896, tolerance 0.001
scientific失敗：Stage4.1: SiO2 regression and timing against Stage3/4 baseline；AssertionError [ERR_ASSERTION]: The expression evaluated to a falsy value:    assert.ok(Math.abs(previous.deltaThickness)<1e-3)
stage4_11失敗：Full Automatic search recovers UV absorption shifted=false；AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal: + actual - expected    [     { +     eps1: 1.934084598676183, +     eps2: 0.05506840498402288, +     fitAdequacy: 'poor', +     k: 0.01979660748983091, +     n: 1.390854594968
stage4_11失敗：Full Automatic search recovers UV absorption shifted=true；AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal: + actual - expected    [     { +     eps1: 1.9934958636211104, +     eps2: 0.0006387259639797815, +     fitAdequacy: 'poor', +     k: 0.00022619182232933152, +     n: 1.411912
4.11 uv逐位差異首項 finalOpticalConstants.0.n：期望=1.412180288552534，實際=1.390854594968248，差=-0.021325693584286043；完整陣列見expected-/actual-uv.json。
4.11 uv逐位差異首項 freeFormOpticalConstants.0.n：期望=1.412690459864813，實際=1.4048967199126818，差=-0.007793739952131062；完整陣列見expected-/actual-uv.json。
4.11 uv逐位差異首項 rawMse：期望=0.0008395976141510594，實際=5.876229714441202，差=5.875390116827051；完整陣列見expected-/actual-uv.json。
4.11 uv逐位差異首項 initialization.oscillatorsUsed：期望=1，實際=2，差=1；完整陣列見expected-/actual-uv.json。
4.11 shifted逐位差異首項 finalOpticalConstants.0.n：期望=1.4122054709385587，實際=1.411912148394457，差=-0.0002933225441017484；完整陣列見expected-/actual-shifted.json。
4.11 shifted逐位差異首項 freeFormOpticalConstants.0.n：期望=1.4017028508579417，實際=1.40170286449697，差=1.3639028351164484e-8；完整陣列見expected-/actual-shifted.json。
4.11 shifted逐位差異首項 rawMse：期望=0.000825799886305957，實際=0.027382607040773495，差=0.026556807154467538；完整陣列見expected-/actual-shifted.json。
4.11 shifted逐位差異首項 initialization.method：期望="epsilon2-Savitzky-Golay"，實際="genosc-nk-parameterization"，差=null；完整陣列見expected-/actual-shifted.json。
4.13b汰換：reference混線型/極點KK、前向差分選項、reference不回寫逐位比較、原reference worker/UI/CSV專項及其fixture；改由4.14原模板參數恢復/BIC/確定性/取消/fallback/JSON/CSV/UI專項驗收。
## 耗時（同機同時段、父→新交替各3輪之中位數）
Intel Core Ultra 5 225U／Node v24.22.0；開始結束時刻與LM呼叫數留存timing/；量測在33組並行作業結束後序列執行。
未修改的B-spline中位數亦有波動；不把總時間差全歸因Gen-Osc，不推論未量測的背景負載或熱節流原因。
| 階段（秒，中位數） | SiO2 父→新 | 透明 父→新 | C18 父→新 |
|---|---:|---:|---:|
| Cauchy / TL prefit | 0.136 → 0.154 | 0.091 → 0.105 | 0.305 → 0.424 |
| B-spline | 15.909 → 28.275 | 8.737 → 8.583 | 145.948 → 175.408 |
| Gen-Osc | 0.000 → 17.323 | 0.000 → 14.756 | 0.000 → 6.484 |
| 物理初始化 | 0.003 → 0.000 | 0.004 → 0.000 | 0.004 → 0.000 |
| 全域膜厚 | 0.130 → 0.250 | 0.204 → 0.175 | 0.243 → 0.185 |
| 物理多起點 | 4.388 → 8.346 | 13.203 → 3.569 | 2.204 → 7.786 |
| free-form | 14.093 → 26.244 | 31.983 → 22.860 | 21.018 → 21.804 |
| 總計 | 34.358 → 80.756 | 54.352 → 50.162 | 176.036 → 211.584 |
sio2：Gen-Osc占新總耗時 21.4566831528%；相對父總耗時 50.4328885834%。
transparent：Gen-Osc占新總耗時 29.4244095329%；相對父總耗時 27.1560195413%。
absorbing：Gen-Osc占新總耗時 3.06584449541%；相對父總耗時 3.68494654510%。
| B節點（秒，中位數） | SiO2 父→新 | 透明 父→新 | C18 父→新 |
|---|---:|---:|---:|
| 8 | 0.506 → 0.604 | 0.601 → 0.589 | 4.852 → 3.945 |
| 12 | 0.922 → 0.961 | 1.249 → 1.275 | 7.206 → 8.070 |
| 16 | 1.354 → 1.398 | 2.251 → 2.146 | 10.311 → 15.309 |
| 20 | 2.638 → 5.097 | 4.342 → 4.445 | 17.016 → 28.590 |
| 24 | 2.785 → 5.055 | — → — | 19.203 → 26.975 |
| 32 | 7.007 → 12.807 | — → — | 24.254 → 33.636 |
| 40 | — → — | — → — | 57.085 → 53.864 |
SiO2：d=99.99826870301943 nm（相對指定基準Δ=-0.0001111455388667082）；Raw MSE=0.008728388675258747（Δ=0.00008819842172908508）。
## 修改檔案
SCIENTIFIC_REFERENCES.md；STAGE4_14_REPORT.md；scripts/stage4_14-tests.ts；src/components/GenOscReferencePanel.tsx；src/data/export.ts；src/data/validationReport.ts；src/fitting/autoWorkflow.ts；src/fitting/genOscWorkflow.ts；src/fitting/optimizer.ts；src/modelRegistry/registry.ts；src/types/ellipsometry.ts。
刪除：src/models/genOsc.ts；scripts/stage4_13b-fixture.ts；scripts/stage4_13b-tests.ts；scripts/stage4_13b-worker-tests.ts。
不納入：.qa/所有原始結果、si-final.mat、AutoEllipso_整合規劃_補充_2026-10-26.md。
## 提交與預覽
因4.11兩項逐位斷言失敗且伴隨明顯Raw MSE退化，依本次「測試因數值改變而失敗，留待使用者核准」要求停止於提交／上傳前；未改任何既有斷言或容差。
本次未提交、未上傳，無4.14 commit／版本ID／預覽網址；目前HEAD仍為4abd14113260f21d59f3eba8f183566f09b40586。
Wrangler whoami已確認正確帳號49414658feba62c8f09d39afe94a675a；僅執行唯讀登入／deployments查詢，無Cloudflare寫入、推送或流量指派。
正式版本仍為ac2cbe91-7446-415e-b14c-19ebc6c77a8b 100%；前後deployments逐項相同（.qa/stage4_14/deployments-before.json、deployments-after.json）。
警告：Vite既有>500kB chunk／plugin timing與Git CRLF提示；本次Wrangler未見EPERM。後續需先核准數值回歸處理方向。
