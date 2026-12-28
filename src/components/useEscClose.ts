/**
 * Esc closes the window that is open. Only the topmost window answers (a window opened over another one is closed first), and a window
 * that must not lose anything — a fit running, an edit not applied yet — passes `blocked` and Esc leaves it as it is.
 */
import { useEffect, useRef } from 'react';

const stack: symbol[] = [];

export function useEscClose(open: boolean, onClose: () => void, blocked = false) {
  const latest = useRef({ onClose, blocked });
  latest.current = { onClose, blocked };
  useEffect(() => {
    if (!open) return;
    const id = Symbol('esc-window');
    stack.push(id);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
      if (stack[stack.length - 1] !== id || latest.current.blocked) return;
      e.preventDefault();
      latest.current.onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); const i = stack.indexOf(id); if (i >= 0) stack.splice(i, 1); };
  }, [open]);
}
