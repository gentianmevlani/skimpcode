import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let ready: Promise<void>;
let becomeReady: () => void;
const app = Object.assign(new EventEmitter(), {
  getPath: vi.fn(() => { throw new Error('the real log folder'); }),
  getVersion: () => '1.2.3', isPackaged: true, getAppMetrics: () => [], quit: vi.fn(), whenReady: () => ready,
});
vi.mock('electron', () => ({ app, BrowserWindow: class {} }));

let dir: string;
let onProcess: Map<string, (arg: unknown) => void>;
const lines = () => readFileSync(join(dir, 'diagnostics.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
const last = () => lines().at(-1)!;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'diagnostics-'));
  onProcess = new Map();
  ready = new Promise((resolve) => { becomeReady = resolve; });
  vi.useFakeTimers();
  vi.spyOn(process, 'on').mockImplementation(((event: string, listener: (arg: unknown) => void) => { onProcess.set(event, listener); return process; }) as never);
  vi.resetModules();
  app.removeAllListeners();
  app.quit.mockClear();
  (await import('../electron/diagnostics')).installDiagnostics(dir);
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }); });

it('starts a private log in the folder it is given', () => {
  expect(existsSync(join(dir, 'diagnostics.jsonl'))).toBe(true);
  expect(statSync(join(dir, 'diagnostics.jsonl')).mode & 0o777).toBe(0o600);
  expect(lines()[0]).toMatchObject({ event: 'app.start', version: '1.2.3' });
});

it('watches a crash of the main process without hiding the error window Electron shows for it', () => {
  expect(onProcess.has('uncaughtException')).toBe(false);
  onProcess.get('uncaughtExceptionMonitor')!(new TypeError("Cannot read properties of undefined (reading 'id')"));
  expect(last()).toMatchObject({ event: 'main.uncaught-exception', name: 'TypeError', message: 'Cannot read properties of undefined (reading …)' });
  expect(String(last().stack)).toMatch(/diagnostics\.test\.ts:\d+/);
});

it('still prints a rejection nobody handled, as Node does when nothing listens for it', () => {
  const print = vi.spyOn(console, 'error').mockImplementation(() => {});
  const error = new Error('no model');
  onProcess.get('unhandledRejection')!(error);
  expect(print).toHaveBeenCalledWith(expect.any(String), error);
});

it('says what failed without the file, the folder or the words in it', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const missing = Object.assign(new Error("ENOENT: no such file or directory, open '/Users/dana/Movies/Smith divorce.mov'"), { code: 'ENOENT' });
  onProcess.get('uncaughtExceptionMonitor')!(missing);
  expect(last()).toMatchObject({ name: 'Error', code: 'ENOENT' });
  onProcess.get('unhandledRejection')!(new Error('Could not send Dana the Smith divorce papers'));
  expect(last()).toMatchObject({ event: 'main.unhandled-rejection', name: 'Error' });
  onProcess.get('unhandledRejection')!('Dana said no');
  onProcess.get('unhandledRejection')!(new SyntaxError('Unexpected token D, "Dana Smith" is not valid JSON'));
  expect(readFileSync(join(dir, 'diagnostics.jsonl'), 'utf8')).not.toMatch(/dana|smith|divorce|\/Users\//i);
});

it('notes a page error by its kind and place, not by what it printed', () => {
  const webContents = new EventEmitter();
  app.emit('browser-window-created', {}, Object.assign(new EventEmitter(), { id: 7, webContents }));
  webContents.emit('console-message', { level: 'error', message: 'Uncaught RangeError: Dana Smith is too long', lineNumber: 42, sourceId: 'file:///Users/dana/app/index-abc.js' });
  expect(last()).toMatchObject({ event: 'renderer.console-error', name: 'RangeError', at: 'index-abc.js:42' });
  webContents.emit('preload-error', {}, '/Users/dana/preload.js', new Error('no module /Users/dana/x'));
  webContents.emit('render-process-gone', {}, { reason: 'oom', exitCode: 5 });
  expect(last()).toMatchObject({ event: 'renderer.gone', reason: 'oom' });
  expect(readFileSync(join(dir, 'diagnostics.jsonl'), 'utf8')).not.toMatch(/dana|smith/i);
});

it('names a signal from outside and still quits the normal way', async () => {
  // Electron puts its own handler over any that is there before it is ready.
  expect(onProcess.has('SIGTERM')).toBe(false);
  becomeReady();
  await ready;
  onProcess.get('SIGTERM')!(undefined);
  expect(last()).toMatchObject({ event: 'main.signal', signal: 'SIGTERM' });
  expect(app.quit).toHaveBeenCalledOnce();
});
