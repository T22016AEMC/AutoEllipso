/** v.toFixed(d) without the sign of a value that rounds to zero: 「-0.00000」 reads 「0.00000」. Display only. */
export const fixed = (v: number, d: number): string => { const s = v.toFixed(d); return s.startsWith('-') && Number(s) === 0 ? s.slice(1) : s; };
