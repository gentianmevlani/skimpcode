import type { WebContents } from 'electron';

/** Whether a window's page listens yet, and what it is to be told as soon as it does. */
export function pageListening() {
  let page: WebContents | null = null;
  let next: (() => void) | null = null;
  return {
    /** The page just spoke, so it listens until it is replaced. `did-start-loading` would also fire for a frame inside it. */
    heard(sender: WebContents): void {
      if (page !== sender) { page = sender; sender.once('did-navigate', () => { if (page === sender) page = null; }); }
      next?.();
      next = null;
    },
    tell(contents: WebContents, go: () => void): void {
      if (page === contents) go(); else next = go;
    },
  };
}
