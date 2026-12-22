/** Small dense linear algebra for the auto-fit (row-major Float64Array). */

/** Solve M x = b in place by LU with partial pivoting; returns false if singular. M (n×n) and b are overwritten. */
export function luSolve(M: Float64Array, b: Float64Array, n: number): boolean {
  for (let c = 0; c < n; c++) {
    let p = c, best = Math.abs(M[c * n + c]);
    for (let r = c + 1; r < n; r++) { const v = Math.abs(M[r * n + c]); if (v > best) { best = v; p = r; } }
    if (!(best > 0) || !Number.isFinite(best)) return false;
    if (p !== c) {
      for (let j = 0; j < n; j++) { const t = M[c * n + j]; M[c * n + j] = M[p * n + j]; M[p * n + j] = t; }
      const t = b[c]; b[c] = b[p]; b[p] = t;
    }
    const piv = M[c * n + c];
    for (let r = c + 1; r < n; r++) {
      const f = M[r * n + c] / piv;
      if (f === 0) continue;
      M[r * n + c] = 0;
      for (let j = c + 1; j < n; j++) M[r * n + j] -= f * M[c * n + j];
      b[r] -= f * b[c];
    }
  }
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r];
    for (let j = r + 1; j < n; j++) s -= M[r * n + j] * b[j];
    b[r] = s / M[r * n + r];
  }
  return true;
}

/** Linear least squares min‖A x − y‖ (A: m×p row-major) by normal equations; returns x or null. */
export function lstsq(A: number[][], y: number[]): number[] | null {
  const p = A[0].length, M = new Float64Array(p * p), b = new Float64Array(p);
  for (let i = 0; i < A.length; i++) {
    const a = A[i];
    for (let r = 0; r < p; r++) { b[r] += a[r] * y[i]; for (let c = 0; c < p; c++) M[r * p + c] += a[r] * a[c]; }
  }
  for (let r = 0; r < p; r++) M[r * p + r] *= 1 + 1e-12;
  return luSolve(M, b, p) ? Array.from(b) : null;
}
