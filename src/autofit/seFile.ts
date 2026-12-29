/**
 * Reader for CompleteEASE binary .SE files (isotropic SE data, one spot).
 *
 * Layout (two files of one version were available, so anything that does not match is rejected, never guessed):
 *  whole file XOR-ed with the repeating bytes 3E 4B 34 4E; after that big-endian:
 *  int32 L; L bytes ASCII header ("EllipsometerType=…, …"); int32 type (= EllipsometerType); int32 1; int32 nWl; int32 nAngle;
 *  nWl float32 wavelengths in Å; nAngle float32 angles (deg);
 *  nAngle × nWl records (angle outer loop) of 8 float32: Ψ, σΨ, Δ, σΔ, ?, 1, ?, 1;
 *  int32 nResult; per result uint16 len + name, int32, uint16 len + format; int32; nResult × 2 float32; 0x00 padding to a multiple of 4 bytes; 4 bytes.
 * The stored fit results are skipped: they are neither imported nor used as start values.
 */
import type { PsiDeltaPoint } from './types';

export const SE_UNSUPPORTED = '這個 .SE 檔的格式尚未支援，請在 CompleteEASE 匯出成文字檔。';
const KEY = [0x3e, 0x4b, 0x34, 0x4e];
const SE_TAIL_BYTES = 4;

export interface SeFile {
  header: string;
  aoisDeg: number[];
  wavelengthNm: number[];
  points: PsiDeltaPoint[];
  /** Measurement time from the header, if present. */
  measuredAt: string | null;
}

export class SeFormatError extends Error {
  constructor(public reason: string) { super(`${SE_UNSUPPORTED}（${reason}）`); this.name = 'SeFormatError'; }
}

/** True when the bytes decode to a .SE header (used to recognise a file by content, whatever its extension). */
export function looksLikeSe(buf: ArrayBuffer): boolean {
  const b = new Uint8Array(buf);
  if (b.length < 24) return false;
  const d = new Uint8Array(24);
  for (let i = 0; i < 24; i++) d[i] = b[i] ^ KEY[i & 3];
  const L = new DataView(d.buffer).getInt32(0, false);
  return L > 0 && L < 4096 && String.fromCharCode(...d.subarray(4, 21)) === 'EllipsometerType=';
}

export function readSeFile(buf: ArrayBuffer): SeFile {
  const raw = new Uint8Array(buf), len = raw.length;
  const d = new Uint8Array(len);
  for (let i = 0; i < len; i++) d[i] = raw[i] ^ KEY[i & 3];
  const v = new DataView(d.buffer);
  const need = (o: number, n: number, what: string) => { if (o + n > len) throw new SeFormatError(`檔案長度不足，讀到${what}時已到檔尾，可能被截斷`); };
  need(0, 4, '檔頭');
  const L = v.getInt32(0, false);
  if (!(L > 0 && L < 4096)) throw new SeFormatError('檔頭長度不合理，不是 CompleteEASE .SE 檔或內容已損壞');
  need(4, L, '檔頭');
  let header = '';
  for (let i = 0; i < L; i++) header += String.fromCharCode(d[4 + i]);
  if (!header.startsWith('EllipsometerType=')) throw new SeFormatError('檔頭不是 EllipsometerType=，不是 CompleteEASE .SE 檔');
  let o = 4 + L;
  need(o, 16, '資料大小');
  const type = v.getInt32(o, false), one = v.getInt32(o + 4, false), nw = v.getInt32(o + 8, false), na = v.getInt32(o + 12, false);
  o += 16;
  const typeInHeader = /EllipsometerType=(\d+)/.exec(header)?.[1];
  if (typeInHeader !== undefined && Number(typeInHeader) !== type) throw new SeFormatError(`儀器類型 ${type} 與檔頭 ${typeInHeader} 不一致`);
  if (one !== 1) throw new SeFormatError(`資料區標記為 ${one}，預期 1`);
  if (!(nw >= 2 && nw <= 5000)) throw new SeFormatError(`波長數 ${nw} 不合理`);
  if (!(na >= 1 && na <= 30)) throw new SeFormatError(`角度數 ${na} 不合理`);
  need(o, 4 * (nw + na) + 32 * nw * na + 4, '量測資料');
  const wl: number[] = [], aoi: number[] = [];
  for (let i = 0; i < nw; i++) wl.push(v.getFloat32(o + 4 * i, false) / 10);
  o += 4 * nw;
  for (let i = 0; i < na; i++) aoi.push(v.getFloat32(o + 4 * i, false));
  o += 4 * na;
  const rec = (a: number, w: number, f: number) => v.getFloat32(o + 4 * (8 * (a * nw + w) + f), false);
  for (let i = 1; i < nw; i++) if (!(wl[i] > wl[i - 1])) throw new SeFormatError('波長不是遞增，內容不合理');
  if (!(wl[0] > 10 && wl[nw - 1] < 4000)) throw new SeFormatError(`波長範圍 ${wl[0].toFixed(1)}–${wl[nw - 1].toFixed(1)} nm 不合理`);
  if (!aoi.every(a => a > 0 && a < 90)) throw new SeFormatError('入射角不在 0–90° 之間，內容不合理');
  const points: PsiDeltaPoint[] = [];
  for (let a = 0; a < na; a++) for (let w = 0; w < nw; w++) {
    const r = [0, 1, 2, 3, 4, 5, 6, 7].map(f => rec(a, w, f));
    if (!r.every(Number.isFinite)) throw new SeFormatError('資料含非數值，內容不合理');
    if (!(r[0] >= 0 && r[0] <= 90) || !(Math.abs(r[2]) <= 360) || r[5] !== 1 || r[7] !== 1) throw new SeFormatError(`第 ${a + 1} 個角度、${wl[w].toFixed(1)} nm 的 Ψ/Δ 不合理`);
    points.push({ wavelengthNm: wl[w], aoiDeg: aoi[a], psiDeg: r[0], deltaDeg: r[2] });
  }
  o += 32 * nw * na;
  // stored fit results: walk them only to check that the file ends where the layout says it does
  const nRes = v.getInt32(o, false); o += 4;
  if (!(nRes >= 0 && nRes <= 1000)) throw new SeFormatError('擬合結果區的筆數不合理');
  for (let i = 0; i < nRes; i++) {
    need(o, 2, '擬合結果'); o += 2 + v.getUint16(o, false) + 4;
    need(o, 2, '擬合結果'); o += 2 + v.getUint16(o, false);
  }
  // int32, nResult × (float32 0, float32 value), then 0x00 padding up to a multiple of 4 bytes and a 4-byte tail.
  // The padding length depends on the stored result names, so it differs from file to file.
  o += 4 + 8 * nRes;
  const pad = (4 - (o % 4)) % 4;
  need(o, pad + SE_TAIL_BYTES, '檔尾');
  for (let i = 0; i < pad; i++) if (d[o + i] !== 0) throw new SeFormatError('檔尾補齊位元組不是 0，內容不合理');
  o += pad + SE_TAIL_BYTES;
  if (o !== len) throw new SeFormatError(`檔案長度 ${len} 位元組與格式推算的 ${o} 不符`);
  const time = /Measurement Start Time=([^,\r\n]+)/.exec(header);
  return { header, aoisDeg: aoi, wavelengthNm: wl, points, measuredAt: time ? time[1].trim() : null };
}

/** Ψ/Δ as CSV (wavelength nm, AOI, Ψ, Δ). */
export function seToCsv(f: SeFile): string {
  return 'Wavelength (nm),AOI (deg),Psi (deg),Delta (deg)\n' + f.points.map(p => `${p.wavelengthNm},${p.aoiDeg},${p.psiDeg},${p.deltaDeg}`).join('\n') + '\n';
}
