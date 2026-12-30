import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { appUpdates } from '../electron/app-updates';

const HOUR = 3_600_000;
type Box = { message: string; detail?: string; buttons: string[] };

function setup(over: { version?: string; file?: string; answers?: string[]; working?: number; now?: () => number } = {}) {
  const updater = Object.assign(new EventEmitter(), { checkForUpdates: vi.fn(), quitAndInstall: vi.fn() });
  const boxes: Box[] = [];
  const answers = [...over.answers ?? []];
  const open = vi.fn(), updated = vi.fn();
  const file = over.file ?? join(mkdtempSync(join(tmpdir(), 'updates-')), 'updates.json');
  const updates = appUpdates({
    updater: updater as never, version: over.version ?? '1.0.0', file, now: over.now ?? (() => 0),
    ask: async (box) => { boxes.push(box as Box); return Math.max(0, box.buttons.indexOf(answers.shift() ?? 'none')); },
    working: async () => over.working ?? 0, open, updated,
  });
  const settle = () => new Promise((r) => setTimeout(r, 5));
  const ready = async (notes = 'Faster search.', name = 'SkimpCode 1.1.0') => { updater.emit('update-downloaded', {}, notes, name); await settle(); };
  return { updater, boxes, open, updated, updates, ready, settle, file };
}

it('names both versions and what changed, and restarts only when told to', async () => {
  const t = setup({ answers: ['Restart Now'] });
  await t.ready();
  expect(t.boxes[0]!.message).toBe('SkimpCode 1.1.0 is ready');
  expect(t.boxes[0]!.detail).toContain('You have 1.0.0.');
  expect(t.boxes[0]!.detail).toContain('Faster search.');
  expect(t.updater.quitAndInstall).toHaveBeenCalledOnce();
});

it('says what a restart stops and what is kept', async () => {
  const t = setup({ working: 2, answers: ['Remind Me Tomorrow'] });
  await t.ready();
  expect(t.boxes[0]!.detail).toContain('2 tasks are still working. Restarting stops them');
  expect(t.boxes[0]!.detail).toContain('unsent');
  expect(t.updater.quitAndInstall).not.toHaveBeenCalled();
});

it('stays quiet for a day after "Remind Me Tomorrow", also after a relaunch', async () => {
  const first = setup({ answers: ['Remind Me Tomorrow'], now: () => 0 });
  await first.ready();
  await first.ready();
  expect(first.boxes).toHaveLength(1);
  const hourLater = setup({ file: first.file, now: () => HOUR });
  await hourLater.ready();
  expect(hourLater.boxes).toHaveLength(0);
  const nextDay = setup({ file: first.file, now: () => 25 * HOUR, answers: ['Remind Me Tomorrow'] });
  await nextDay.ready();
  expect(nextDay.boxes).toHaveLength(1);
  // A newer one than the one put off is news again.
  const newer = setup({ file: first.file, now: () => 26 * HOUR, answers: ['Remind Me Tomorrow'] });
  await newer.ready('More.', 'SkimpCode 1.2.0');
  expect(newer.boxes).toHaveLength(1);
});

it('answers someone who looked, and is silent about its own checks', async () => {
  const t = setup();
  t.updates.check(false);
  t.updater.emit('update-not-available');
  t.updater.emit('error', new Error('net::ERR_INTERNET_DISCONNECTED'));
  await t.settle();
  expect(t.boxes).toHaveLength(0);
  t.updates.check(true);
  t.updater.emit('update-not-available');
  await t.settle();
  expect(t.boxes[0]!.message).toBe('SkimpCode is up to date');
  expect(t.boxes[0]!.detail).toContain('1.0.0');
});

it('says a failed download left this version alone, and tries again', async () => {
  const t = setup({ answers: ['Try Again'] });
  t.updates.check(true);
  t.updater.emit('error', new Error('The network connection was lost.'));
  await t.settle();
  expect(t.boxes[0]!.message).toBe('SkimpCode could not be updated');
  expect(t.boxes[0]!.detail).toContain('1.0.0 still works as before');
  expect(t.boxes[0]!.detail).toContain('The network connection was lost.');
  expect(t.updater.checkForUpdates).toHaveBeenCalledTimes(2);
});

it('does not start a second download while one runs', async () => {
  const t = setup();
  t.updates.check(false);
  t.updater.emit('update-available');
  t.updates.check(true);
  await t.settle();
  expect(t.updater.checkForUpdates).toHaveBeenCalledOnce();
  expect(t.boxes[0]!.message).toBe('A new version is downloading');
});

it('tells what changed once after an update, and keeps the notes to read later', async () => {
  const before = setup({ answers: ['Remind Me Tomorrow'] });
  expect(before.updated).not.toHaveBeenCalled(); // A first install has no news.
  await before.ready();
  const after = setup({ version: '1.1.0', file: before.file, answers: ['Close'] });
  expect(after.updated).toHaveBeenCalledWith('1.1.0');
  await after.updates.notes();
  expect(after.boxes[0]!.detail).toContain('Faster search.');
  const again = setup({ version: '1.1.0', file: before.file });
  expect(again.updated).not.toHaveBeenCalled();
});

it('opens the page of releases when it has no notes of its own', async () => {
  const t = setup();
  await t.updates.notes();
  expect(t.boxes).toHaveLength(0);
  expect(t.open).toHaveBeenCalledOnce();
});
