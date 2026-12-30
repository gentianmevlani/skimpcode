import { onSavedDataProblem } from '../shared/saved-data.mjs';

/** Shows damaged and unsaved files in one box at a time. Problems that arrive together, or while a box is open, share one. */
export function showSavedDataProblems(show: (detail: string) => Promise<unknown>, waitMs = 500): void {
  let waiting: string[] = [];
  let busy = false;
  onSavedDataProblem((message) => {
    console.warn(`[saved-data] ${message}`);
    waiting.push(message);
    if (busy) return;
    busy = true;
    setTimeout(() => void (async () => {
      try {
        while (waiting.length) await show(waiting.splice(0).join('\n\n'));
      } finally {
        busy = false;
      }
    })(), waitMs);
  });
}
