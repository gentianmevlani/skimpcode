import type { App } from 'electron';

/**
 * Quitting while something works asks first. `hint` answers at once, so a quit with nothing running is never held up;
 * `count` is the truth, looked up only when the hint says there is work.
 */
export function askBeforeQuit(app: Pick<App, 'on' | 'quit'>, on: {
  readonly hint: () => number;
  readonly count: () => Promise<number>;
  readonly ask: (working: number) => Promise<boolean>;
}): { quitting(): boolean; allow(): void } {
  let state: 'open' | 'asking' | 'quitting' = 'open';
  app.on('before-quit', (event) => {
    const hint = on.hint();
    if (state === 'quitting' || (state === 'open' && !hint)) { state = 'quitting'; return; }
    event.preventDefault();
    if (state === 'asking') return;
    state = 'asking';
    void on.count().catch(() => hint).then((working) => working === 0 || on.ask(working)).catch(() => true).then((go) => {
      state = go ? 'quitting' : 'open';
      if (go) app.quit();
    });
  });
  return { quitting: () => state === 'quitting', allow: () => { state = 'quitting'; } };
}
