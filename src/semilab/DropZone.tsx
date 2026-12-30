import { useRef, useState } from 'react';

interface Props {
  /** First line, e.g. 「拖放『前』到這裡，或點選」. */
  title: string;
  /** Which file(s), e.g. 「機台匯出的『前』CSV」. */
  hint: string;
  accept?: string;
  multiple?: boolean;
  disabled?: boolean;
  testId: string;
  onFiles: (files: File[]) => void;
  compact?: boolean;
}

/** A drop area that is also a button (click or Enter/Space opens the file picker). */
export function DropZone({ title, hint, accept, multiple, disabled, testId, onFiles, compact }: Props) {
  const ref = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const open = () => { if (!disabled && ref.current) { ref.current.value = ''; ref.current.click(); } };
  return (
    <div
      className={`sl-drop${over ? ' over' : ''}${disabled ? ' disabled' : ''}${compact ? ' compact' : ''}`}
      role="button" tabIndex={disabled ? -1 : 0} aria-disabled={disabled} aria-label={`${title}（${hint}）`} data-testid={testId}
      onClick={open}
      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } }}
      onDragOver={e => { if (disabled) return; e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={e => { e.preventDefault(); e.stopPropagation(); setOver(false); if (!disabled) { const f = [...e.dataTransfer.files]; if (f.length) onFiles(multiple ? f : f.slice(0, 1)); } }}
    >
      <input ref={ref} type="file" accept={accept} multiple={multiple} style={{ display: 'none' }} data-testid={`${testId}-input`}
        onClick={e => e.stopPropagation()}
        onChange={e => { const f = [...(e.target.files ?? [])]; if (f.length) onFiles(f); }} />
      <div className="sl-drop-title">{title}</div>
      <div className="sl-drop-hint">{hint}</div>
    </div>
  );
}

/** Reads dropped files as text (in order). */
export async function readTexts(files: readonly File[]): Promise<{ name: string; text: string; file: File }[]> {
  return Promise.all(files.map(async file => ({ name: file.name, text: await file.text(), file })));
}
