/**
 * Small pieces of the screen that show the ± (src/autofit/uncertainty.ts): the notes under a result and the text of one value.
 * Used by the auto page and the manual page.
 */
import React from 'react';
import { corrText, formatPm, POOR_NOTE, UNC_NOTE, type UncEntry, type Uncertainty } from '../autofit/uncertainty';

/** 「60.94 ± 0.03」 for a value with a ± (the plain number otherwise, with the reason when there is one). */
export function valueWithPm(e: Pick<UncEntry, 'value' | 'status' | 'pm' | 'role'> | undefined | null, plain: (v: number) => string): string {
  if (!e) return '';
  if (e.status === 'ok' && e.pm !== undefined) return formatPm(e.value, e.pm, e.role === 'thickness');
  return plain(e.value);
}
/** The ± next to a parameter box: 「± 0.031」, or why there is none; '' for a fixed value. */
export function pmText(e: Pick<UncEntry, 'value' | 'status' | 'pm' | 'role'> | undefined | null): string {
  if (!e) return '';
  if (e.status === 'ok' && e.pm !== undefined) { const s = formatPm(e.value, e.pm, e.role === 'thickness'); return `± ${s.split(' ± ')[1]}`; }
  return pmSuffix(e);
}
/** Short suffix for an entry without ± (停在邊界／無法判定); '' when none. */
export function pmSuffix(e: Pick<UncEntry, 'status'> | undefined | null): string {
  return e?.status === 'bound' ? '停在邊界' : e?.status === 'undetermined' ? '無法判定' : '';
}

/** Notes under a result: why there is no ±, which parameters compensate each other, what the calculation used, what the ± means. */
/** `compact`: only the lines that need room (correlations, scope); the poor-fit tag and the meaning of ± are placed by the page itself (UncPoorTag, UncMeaning). */
export function UncertaintyNotes({ u, testId = 'unc-notes', compact = false }: { u: Uncertainty | undefined | null; testId?: string; compact?: boolean }) {
  if (!u) return null;
  if (u.unavailable) return <p className="sl-muted unc-note" style={{ fontSize: 12, margin: '4px 0' }} data-testid={`${testId}-unavailable`}>± ：{u.unavailable}</p>;
  const shown = u.correlations.slice(0, 3), rest = u.correlations.slice(3);
  const any = u.entries.some(e => e.status === 'ok') || u.total?.status === 'ok';
  if (!any && !u.correlations.length) return null;
  if (compact && !u.correlations.length && !u.scope) return null;
  return (
    <div className="unc-notes" style={{ fontSize: 12, margin: '6px 0' }} data-testid={testId}>
      {!compact && u.poorFit && any && <p className="sl-warnbox" role="note" style={{ margin: '4px 0', fontWeight: 400 }} data-testid={`${testId}-poor`}>{POOR_NOTE}（MSE {u.mse?.toFixed(1)}）。</p>}
      {shown.map((c, i) => <p key={i} className="sl-muted" style={{ margin: '2px 0' }} data-testid={`${testId}-corr`}>⚠ {corrText(c)}</p>)}
      {rest.length > 0 && <details style={{ margin: '2px 0' }}><summary className="sl-muted">還有 {rest.length} 組相關係數超過 0.95</summary>{rest.map((c, i) => <p key={i} className="sl-muted" style={{ margin: '2px 0' }}>{corrText(c)}</p>)}</details>}
      {u.scope && <p className="sl-muted" style={{ margin: '2px 0' }} data-testid={`${testId}-scope`}>± {u.scope}</p>}
      {!compact && <p className="sl-muted" style={{ margin: '2px 0' }} data-testid={`${testId}-meaning`}>ⓘ ± 的意思：{UNC_NOTE}{u.extraNote ? ` ${u.extraNote}` : ''}</p>}
    </div>
  );
}

/** 「擬合不佳，± 僅供參考」 as a small tag next to the numbers (null unless the fit is poor and there is a ±). */
export function UncPoorTag({ u, testId }: { u: Uncertainty | undefined | null; testId: string }) {
  if (!u || u.unavailable || !u.poorFit || !(u.entries.some(e => e.status === 'ok') || u.total?.status === 'ok')) return null;
  return <span className="mp-poor-tag" role="note" title={`MSE ${u.mse?.toFixed(1)}`} data-testid={testId}>{POOR_NOTE}</span>;
}
/** The short note on what the ± means, one line (the whole text is in the tooltip). */
export function UncMeaning({ u, testId }: { u: Uncertainty | undefined | null; testId: string }) {
  if (!u || u.unavailable || !(u.entries.some(e => e.status === 'ok') || u.total?.status === 'ok')) return null;
  return <span className="mp-unc-meaning" title={UNC_NOTE + (u.extraNote ? ` ${u.extraNote}` : '')} data-testid={testId}>ⓘ ± 的意思：{UNC_NOTE}{u.extraNote ? ` ${u.extraNote}` : ''}</span>;
}
