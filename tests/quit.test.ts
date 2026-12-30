import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { closeBeforeQuit } from '../electron/quit';

/**
 * Electron's part. A quit asks `will-quit` and ends the app unless a listener prevents it. Promise callbacks run before
 * it reads that answer, and until then another `quit()` does nothing.
 */
class FakeApp extends EventEmitter {
  exited = false;
  private quitting = false;
  quit() {
    if (this.quitting) return;
    this.quitting = true;
    let prevented = false;
    this.emit('will-quit', { preventDefault: () => { prevented = true; } });
    setImmediate(() => {
      this.quitting = false;
      if (!prevented) this.exited = true;
    });
  }
}

it('quits at once when there is nothing to close', async () => {
  const app = new FakeApp();
  closeBeforeQuit(app as never, async () => {}, 5_000);
  app.quit();
  await vi.waitFor(() => expect(app.exited).toBe(true));
});

it('a quit waits until everything is closed, once, however often it is asked for', async () => {
  const app = new FakeApp();
  let finish = () => {};
  const close = vi.fn(() => new Promise<void>((done) => { finish = done; }));
  const closing = closeBeforeQuit(app as never, close, 5_000);
  expect(closing()).toBe(false);
  app.quit();
  app.quit();
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(closing()).toBe(true);
  expect(app.exited).toBe(false);
  finish();
  await vi.waitFor(() => expect(app.exited).toBe(true));
  expect(close).toHaveBeenCalledOnce();
});

it.each([
  ['never finishes', () => new Promise(() => {})],
  ['fails', () => Promise.reject(new Error('disk full'))],
  ['throws', () => { throw new Error('disk full'); }],
])('still quits when closing %s', async (_, close) => {
  const said = vi.spyOn(console, 'error').mockImplementation(() => {});
  const app = new FakeApp();
  closeBeforeQuit(app as never, close as () => Promise<unknown>, 50);
  app.quit();
  await vi.waitFor(() => expect(app.exited).toBe(true));
  said.mockRestore();
});
