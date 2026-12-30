/** The demo recorder in the app: the screen it films, the stop shortcut, and where the finished video goes (demo-recorder.ts has the take itself). */
import { app, BrowserWindow, desktopCapturer, dialog, globalShortcut, ipcMain, screen, session, shell, systemPreferences, type IpcMainInvokeEvent } from 'electron';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DEMO_STOP_SHORTCUT } from '../shared/demo-recorder.js';
import { DemoRecorder } from './demo-recorder.js';
import { transcribeNarration } from './demo-transcribe.js';

/** The Mac's own picker chooses what the plain recorder films (Canvas). With it on, macOS never asks the handler. */
export const useScreenPicker = (): void => session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => { callback({}); }, { useSystemPicker: true });

export function registerDemoRecorder({ window, native }: { readonly window: () => BrowserWindow | null; /** The folder of built helpers. */ readonly native: string }): void {
  const blocked = () => ['denied', 'restricted'].includes(systemPreferences.getMediaAccessStatus('screen'));
  const source = async (type: 'screen' | 'window', wanted: (s: Electron.DesktopCapturerSource) => boolean) =>
    blocked() ? null : (await desktopCapturer.getSources({ types: [type], thumbnailSize: { width: 0, height: 0 } })).find(wanted) ?? null;
  const front = () => { const win = window(); if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); };
  const recorder = new DemoRecorder({
    screenSource: async () => {
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      const found = await source('screen', (s) => s.display_id === String(display.id));
      return found && { bounds: display.bounds, source: found };
    },
    windowSource: async () => {
      const win = window();
      const found = win && await source('window', (s) => s.id === win.getMediaSourceId());
      return win && found ? { bounds: win.getContentBounds(), source: found } : null;
    },
    cursor: () => screen.getCursorScreenPoint(),
    launchInput: () => {
      const helper = join(native, 'islx-demo-input');
      if (process.platform !== 'darwin' || !existsSync(helper)) throw new Error('No input helper.');
      return spawn(helper, [String(process.pid)], { stdio: ['pipe', 'pipe', 'pipe'] });
    },
    hide: () => {
      const win = window();
      if (!win) return;
      if (win.isFullScreen()) { win.once('leave-full-screen', () => { if (recorder.recording) win.hide(); }); win.setFullScreen(false); } else win.hide();
    },
    show: front,
    summon: () => window()?.webContents.send('islx:demo-stop'),
  });
  /** Ends what a take holds in the app: the shortcut, the screen it was given, and the watch on its page. */
  let release = () => {};

  /** Only the app's main window records, and only from its own page. */
  const handle = <A extends unknown[], T>(name: string, run: (win: BrowserWindow, ...args: A) => T) =>
    ipcMain.handle(`islx:${name}`, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      const win = window();
      if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return { ok: false, message: 'Record from the main SkimpCode window.' };
      return run(win, ...(args as A));
    });

  handle('demo-start', async (win, target: unknown) => {
    const page = win.webContents;
    if (recorder.recording) return { ok: false, message: 'A demo is already recording. Stop it first.' };
    if (!globalShortcut.register(DEMO_STOP_SHORTCUT.keys, () => { recorder.summon(); })) return { ok: false, message: `Another app uses ${DEMO_STOP_SHORTCUT.label}, which stops the recording. Close it, then try again.` };
    const gone = () => { recorder.abandon(page.id); release(); };
    const left = (details: { isMainFrame: boolean; isSameDocument: boolean }) => { if (details.isMainFrame && !details.isSameDocument) gone(); };
    page.once('destroyed', gone); page.once('render-process-gone', gone); page.on('did-start-navigation', left);
    release = () => {
      release = () => {};
      globalShortcut.unregister(DEMO_STOP_SHORTCUT.keys);
      useScreenPicker();
      if (page.isDestroyed()) return;
      page.off('destroyed', gone); page.off('render-process-gone', gone); page.off('did-start-navigation', left);
    };
    const started = await recorder.start(page.id, target);
    if (!started.ok) { release(); return started; }
    // This take's screen is known, so its one request is answered here instead of by the Mac's picker.
    session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
      const film = request.frame === page.mainFrame ? recorder.answer(page.id) : null;
      useScreenPicker();
      callback(film ? { video: film as Electron.DesktopCapturerSource } : {});
    });
    page.setBackgroundThrottling(false); // The page films while its window is hidden.
    return started;
  });
  handle('demo-rolling', (win) => recorder.rolling(win.webContents.id));
  handle('demo-stop', (win) => { const log = recorder.stop(win.webContents.id); release(); return log; });
  handle('demo-produced', (win) => { if (!recorder.recording) win.webContents.setBackgroundThrottling(true); });
  handle('demo-save', async (win, bytes: unknown, extension: unknown) => {
    if (!(bytes instanceof Uint8Array) || (extension !== 'mp4' && extension !== 'webm' && extension !== 'gif')) return { ok: false, message: 'That video cannot be saved.' };
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '.');
    const picked = await dialog.showSaveDialog(win, { defaultPath: join(app.getPath('videos'), `Demo ${stamp}.${extension}`), filters: [{ name: extension === 'gif' ? 'GIF' : 'Video', extensions: [extension] }] });
    if (picked.canceled || !picked.filePath) return { ok: true, value: null };
    try { await writeFile(picked.filePath, bytes); } catch { return { ok: false, message: 'The video could not be saved there.' }; }
    return { ok: true, value: picked.filePath };
  });
  handle('demo-transcribe', (_win, wav: unknown) => transcribeNarration(wav, join(native, 'islx-speech-to-text')));
  handle('demo-settings', (_win, kind: unknown) => shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${kind === 'screen' ? 'Privacy_ScreenCapture' : 'Privacy_ListenEvent'}`));
}
