import { useEffect, useRef, useState } from 'react';

export function formatNumber(v: number): string {
  return Number.isFinite(v) ? String(Number(v.toPrecision(9))) : '';
}

/** Text field that keeps what the user is typing and commits every valid number immediately. */
export function NumInput({ value, onCommit, label, disabled, width }: { value: number; onCommit: (v: number) => void; label: string; disabled?: boolean; width?: number }) {
  const [text, setText] = useState(formatNumber(value));
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setText(formatNumber(value)); }, [value]);
  return (
    <input type="text" inputMode="decimal" aria-label={label} value={text} disabled={disabled} style={width ? { width } : undefined}
      onFocus={() => { focused.current = true; }}
      onChange={e => {
        setText(e.target.value);
        const v = Number(e.target.value);
        if (e.target.value.trim() !== '' && Number.isFinite(v)) onCommit(v);
      }}
      onBlur={() => { focused.current = false; setText(formatNumber(value)); }} />
  );
}
