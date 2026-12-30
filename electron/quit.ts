import type { App } from 'electron';

/**
 * Holds a quit until `close` has stopped the agents and saved the chats, then lets it through. A `close` that fails or
 * hangs cannot keep the app open: after `limitMs` it quits anyway. Returns whether the app is on its way out.
 */
export function closeBeforeQuit(app: Pick<App, 'on' | 'quit'>, close: () => Promise<unknown>, limitMs: number): () => boolean {
  let state: 'open' | 'closing' | 'closed' = 'open';
  app.on('will-quit', (event) => {
    if (state === 'closed') return;
    event.preventDefault();
    if (state === 'closing') return;
    state = 'closing';
    const limit = new Promise((_, late) => setTimeout(() => late(new Error(`still closing after ${limitMs} ms`)), limitMs));
    void Promise.race([Promise.resolve().then(close), limit])
      .catch((err) => console.error('[skimpcode] quitting without a clean close:', err))
      // Not from this callback: until Electron has read the answer above, it ignores another quit.
      .then(() => setImmediate(() => { state = 'closed'; app.quit(); }));
  });
  return () => state !== 'open';
}
