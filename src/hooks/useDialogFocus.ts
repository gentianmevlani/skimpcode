import { useEffect, useRef } from 'react';

const openDialogs: HTMLElement[] = [];
const focusableSelector = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])';

/** Keep keyboard interaction inside the frontmost dialog and return to its trigger on close. */
export function useDialogFocus(open: boolean, onClose: () => void, dismissible = true) {
  const ref = useRef<HTMLDivElement>(null);
  const options = useRef({ onClose, dismissible });
  options.current = { onClose, dismissible };

  useEffect(() => {
    const dialog = ref.current;
    if (!open || !dialog) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    openDialogs.push(dialog);
    const isFrontmost = () => openDialogs.at(-1) === dialog;
    const focusable = () => Array.from(dialog.querySelectorAll<HTMLElement>(focusableSelector))
      .filter((element) => element.tabIndex >= 0 && !element.closest('[hidden], [inert], [aria-hidden="true"]') && element.getClientRects().length > 0);
    const focusFirst = () => {
      const initial = dialog.querySelector<HTMLElement>('[data-dialog-initial]');
      (initial && !initial.matches(':disabled') ? initial : focusable()[0] ?? dialog).focus({ preventScroll: true });
    };
    const frame = requestAnimationFrame(() => { if (isFrontmost()) focusFirst(); });
    const onKey = (event: KeyboardEvent) => {
      if (!isFrontmost()) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (options.current.dismissible) options.current.onClose();
      } else if (event.key === 'Tab') {
        const items = focusable();
        const first = items[0];
        const last = items.at(-1);
        if (!first || !last) {
          event.preventDefault();
          dialog.focus();
        } else if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    const onFocus = (event: FocusEvent) => {
      if (isFrontmost() && event.target instanceof Node && !dialog.contains(event.target)) focusFirst();
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('focusin', onFocus);
    return () => {
      cancelAnimationFrame(frame);
      const shouldRestore = isFrontmost();
      const index = openDialogs.indexOf(dialog);
      if (index !== -1) openDialogs.splice(index, 1);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('focusin', onFocus);
      if (shouldRestore && previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, [open]);

  return ref;
}
