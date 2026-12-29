/**
 * CompleteEASE B-Spline material file (.mat, text) → n, k table.
 *
 * Layout: "B-Spline Layer"; "eV_BSpline"; TRUE (Kramers–Kronig on); offset; 2; "0 0.1"; "IR amplitude 0"; node count; then "energy (eV)  ε2 coefficient".
 *  ε2(E) = Σ c_i B_i(E), cubic B-spline basis centred on the nodes; ε1(E) = 1 + offset − IR/E² + (2/π) P∫ x ε2(x)/(x² − E²) dx.
 *  CompleteEASE converts with E = 1240/λ. The table covers only the evenly spaced nodes (the fitted range); the outer nodes only shape ε1.
 * Anything that does not match is refused, never guessed.
 */
export const isBsplineMat = (text: string) => /^\uFEFF?\s*B-Spline Layer\s*[\r\n]/.test(text);
const HC_CE = 1240, STEP_EV = 0.0005, STEP_NM = 1, MARGIN_NM = 0.5;

/** Cubic B-spline basis i at x (de Boor–Cox; the outer nodes are wider, so the knots are not uniform). */
function basis(t: number[], i: number, x: number): number {
  const b = [0, 0, 0, 0];
  for (let j = 0; j < 4; j++) b[j] = x >= t[i + j] && x < t[i + j + 1] ? 1 : 0;
  for (let p = 1; p < 4; p++) for (let j = 0; j < 4 - p; j++) {
    const a = t[i + j + p] - t[i + j], c = t[i + j + p + 1] - t[i + j + 1];
    b[j] = (a > 0 ? ((x - t[i + j]) / a) * b[j] : 0) + (c > 0 ? ((t[i + j + p + 1] - x) / c) * b[j + 1] : 0);
  }
  return b[0];
}

export function readBsplineMat(text: string): { wavelengthNm: number[]; n: number[]; k: number[] } {
  const bad = (why: string) => new Error(`這個 .mat 檔的格式尚未支援（${why}）。請在 CompleteEASE 把 n、k 匯出成文字檔再匯入。`);
  const L = text.replace(/^\uFEFF/, '').split(/\r?\n/).map(s => s.trim());
  const nums = (s: string | undefined) => (s ?? '').split(/\s+/).filter(Boolean).map(Number);
  if (L[0] !== 'B-Spline Layer' || L[1] !== 'eV_BSpline') throw bad('不是 eV 節點的 B-Spline 材料檔');
  if (L[2].toUpperCase() !== 'TRUE') throw bad('沒有開啟 KK，檔內缺少 ε₁');
  const off = nums(L[3]), a = nums(L[5]), ir = nums(L[6]), count = Number(L[7]);
  if (off.length !== 1 || !Number.isFinite(off[0]) || L[4] !== '2' || a.length !== 2 || a[0] !== 0 || a[1] !== 0.1 || ir.length !== 2 || !Number.isFinite(ir[0]) || ir[1] !== 0) throw bad('極點設定和已知的檔案不同');
  if (!(Number.isInteger(count) && count >= 12 && count <= 5000)) throw bad(`節點數 ${L[7]} 不合理`);
  const rows = L.slice(8, 8 + count).map(nums);
  if (rows.length !== count || rows.some(r => r.length !== 2 || !r.every(Number.isFinite)) || L.slice(8 + count).some(s => s !== '')) throw bad('節點列數和檔內標示不符');
  const x = rows.map(r => r[0]), c = rows.map(r => r[1]);
  for (let i = 1; i < count; i++) if (!(x[i] > x[i - 1])) throw bad('節點能量不是遞增');

  // fitted range = the longest run of evenly spaced nodes
  let from = 0, to = 0;
  for (let i = 0; i < count - 1;) {
    let j = i + 1;
    while (j < count - 1 && Math.abs((x[j + 1] - x[j]) / (x[i + 1] - x[i]) - 1) < 1e-3) j++;
    if (j - i > to - from) { from = i; to = j; }
    i = j;
  }
  if (to - from < 10 || !(x[from] > 0)) throw bad('找不到等間距的節點區間');

  const m = count - 1, d0 = x[1] - x[0], d1 = x[m] - x[m - 1];
  const t = [x[0] - 2 * d0, x[0] - d0, ...x, x[m] + d1, x[m] + 2 * d1];
  let seg = 0;
  const eps2 = (e: number) => {
    if (e < t[0] || e >= t[t.length - 1]) return 0;
    while (seg > 0 && t[seg] > e) seg--;
    while (t[seg + 1] <= e) seg++;
    let s = 0;
    for (let i = Math.max(0, seg - 3); i <= Math.min(m, seg); i++) s += c[i] * basis(t, i, e);
    return s;
  };
  const N = Math.ceil(t[t.length - 1] / STEP_EV), top = N * STEP_EV, g = new Float64Array(N), f = new Float64Array(N);
  for (let i = 0; i < N; i++) { g[i] = (i + 0.5) * STEP_EV; f[i] = g[i] * eps2(g[i]); }

  const lo = HC_CE / x[to] - MARGIN_NM, hi = HC_CE / x[from] + MARGIN_NM, wl: number[] = [];
  for (let w = lo; w < hi - 1e-6; w += STEP_NM) wl.push(w);
  wl.push(hi);
  const n: number[] = [], k: number[] = [];
  for (const w of wl) {
    const e = HC_CE / w, e2 = eps2(e), fe = e * e2;
    let s = 0;
    // principal value: subtract the value at the pole and add its integral back
    for (let i = 0; i < N; i++) { const q = g[i] * g[i] - e * e; if (Math.abs(q) > 1e-12) s += (f[i] - fe) / q; }
    const e1 = 1 + off[0] - ir[0] / (e * e) + (2 / Math.PI) * (s * STEP_EV + (e2 / 2) * Math.log((top - e) / (top + e)));
    const r = Math.hypot(e1, e2), nn = Math.sqrt(Math.max(0, (r + e1) / 2));
    n.push(nn); k.push(nn > 0 ? e2 / (2 * nn) : NaN);
  }
  if (n.some(v => !(v > 0)) || k.some(v => !(v >= 0))) throw bad('換算出的 n、k 不合理');
  return { wavelengthNm: wl, n, k };
}
