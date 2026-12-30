import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { askBeforeQuit } from '../electron/quit-question';

function setup(hint: number, count: number | Error, answer = false) {
  const app = Object.assign(new EventEmitter(), {
    quits: 0,
    /** As Electron does: a prevented before-quit stops the quit. */
    quit() { let stopped = false; app.emit('before-quit', { preventDefault: () => { stopped = true; } }); if (!stopped) app.quits++; },
  });
  const ask = vi.fn(async () => answer);
  const gate = askBeforeQuit(app as never, { hint: () => hint, count: async () => { if (count instanceof Error) throw count; return count; }, ask });
  const quit = async () => { app.quit(); await new Promise((r) => setTimeout(r, 0)); };
  return { app, ask, gate, quit };
}

it('quits at once when nothing is working', async () => {
  const t = setup(0, 0);
  await t.quit();
  expect(t.ask).not.toHaveBeenCalled();
  expect([t.app.quits, t.gate.quitting()]).toEqual([1, true]);
});

it('asks before stopping work, and stays open when told to', async () => {
  const t = setup(2, 2, false);
  await t.quit();
  expect(t.ask).toHaveBeenCalledWith(2);
  expect([t.app.quits, t.gate.quitting()]).toEqual([0, false]);
  await t.quit(); // Asked again the next time, not remembered.
  expect(t.ask).toHaveBeenCalledTimes(2);
});

it('quits when told to, and asks once however often ⌘Q is pressed', async () => {
  const t = setup(1, 1, true);
  t.app.quit(); t.app.quit();
  await new Promise((r) => setTimeout(r, 0));
  expect(t.ask).toHaveBeenCalledOnce();
  expect(t.app.quits).toBe(1);
});

it('does not ask about work that has ended, and never gets stuck when it cannot tell', async () => {
  const done = setup(1, 0);
  await done.quit();
  expect(done.ask).not.toHaveBeenCalled();
  expect(done.app.quits).toBe(1);
  const unsure = setup(3, new Error('no controller'), true);
  await unsure.quit();
  expect(unsure.ask).toHaveBeenCalledWith(3);
  expect(unsure.app.quits).toBe(1);
});

it('lets an update restart through', async () => {
  const t = setup(1, 1);
  t.gate.allow();
  await t.quit();
  expect(t.ask).not.toHaveBeenCalled();
  expect(t.app.quits).toBe(1);
});
