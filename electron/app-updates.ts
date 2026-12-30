import { app, autoUpdater, dialog, shell, type AutoUpdater, type MessageBoxOptions } from 'electron';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Written next to each release by islx-commercial/scripts/release-desktop.mjs. */
const FEED = 'https://github.com/gentianmevlani/skimpcode/releases/latest/download/update.json';
const RELEASES = 'https://github.com/gentianmevlani/skimpcode/releases';
const EVERY_MS = 6 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface AppUpdates {
  /** By hand it always answers. On its own it speaks only when an update is ready. */
  check(byHand: boolean): void;
  /** What changed in this version. */
  notes(): Promise<void>;
}

/** What is kept between runs: the version last opened, the notes that came with a download, and an update put off. */
interface Kept { version?: string; notes?: { name: string; text: string }; later?: { name: string; until: number } }

export function appUpdates(on: {
  readonly updater: Pick<AutoUpdater, 'on' | 'checkForUpdates' | 'quitAndInstall'>;
  readonly version: string;
  readonly file: string;
  readonly now: () => number;
  /** The index of the button pressed. */
  readonly ask: (box: MessageBoxOptions & { buttons: string[] }) => Promise<number>;
  readonly working: () => Promise<number>;
  readonly open: () => void;
  /** Called once, the first time a newer version runs. */
  readonly updated: (version: string) => void;
}): AppUpdates {
  let kept: Kept = {};
  try { kept = JSON.parse(readFileSync(on.file, 'utf8')) as Kept; } catch { /* first run */ }
  const keep = (change: Kept) => {
    kept = { ...kept, ...change };
    try { writeFileSync(on.file, JSON.stringify(kept), 'utf8'); } catch { /* it asks again next time */ }
  };
  if (kept.version !== on.version) {
    const before = kept.version;
    keep({ version: on.version });
    if (before) on.updated(on.version);
  }

  let state: 'idle' | 'checking' | 'downloading' | 'ready' = 'idle';
  let byHand = false;
  let ready = '';
  let asking = false;
  const show = async (box: MessageBoxOptions & { buttons: string[] }): Promise<string> => {
    asking = true;
    try { return box.buttons[await on.ask({ noLink: true, defaultId: 0, cancelId: box.buttons.length - 1, ...box })] ?? ''; } finally { asking = false; }
  };
  const offer = async () => {
    const working = await on.working().catch(() => 0);
    const answer = await show({
      message: `${ready} is ready`,
      detail: [
        `You have ${on.version}.`,
        kept.notes?.name === ready ? kept.notes.text : '',
        working ? `${working === 1 ? 'A task is' : `${working} tasks are`} still working. Restarting stops ${working === 1 ? 'it' : 'them'}; files already changed stay changed.` : '',
        'Your conversations and unsent words are kept. If you do not restart now, it updates the next time you quit.',
      ].filter(Boolean).join('\n\n'),
      buttons: ['Restart Now', 'Remind Me Tomorrow'],
    });
    if (answer === 'Restart Now') on.updater.quitAndInstall();
    else keep({ later: { name: ready, until: on.now() + DAY_MS } });
  };
  const check = (hand: boolean) => {
    byHand ||= hand;
    if (asking) return;
    if (state === 'ready') { if (hand) void offer(); return; }
    if (state === 'downloading') {
      if (hand) void show({ message: 'A new version is downloading', detail: 'You can keep working. SkimpCode tells you when it is ready.', buttons: ['OK'] });
      return;
    }
    if (state === 'checking') return;
    state = 'checking';
    on.updater.checkForUpdates();
  };

  on.updater.on('update-available', () => {
    state = 'downloading';
    if (byHand) void show({ message: 'A new version is downloading', detail: 'You can keep working. SkimpCode tells you when it is ready.', buttons: ['OK'] });
  });
  on.updater.on('update-not-available', () => {
    state = 'idle';
    if (byHand) void show({ message: 'SkimpCode is up to date', detail: `${on.version} is the newest version.`, buttons: ['OK'] });
    byHand = false;
  });
  on.updater.on('error', (err) => {
    console.warn('Update check failed:', err.message);
    if (state === 'ready') return;
    state = 'idle';
    // Its own checks stay quiet: the next one is a few hours away, and nothing is lost meanwhile.
    if (byHand) void show({
      message: 'SkimpCode could not be updated',
      detail: `${on.version} still works as before. Check your internet connection and try again, or download the new version yourself.\n\n${err.message}`,
      buttons: ['Try Again', 'Open Downloads', 'Close'],
    }).then((answer) => { if (answer === 'Try Again') check(true); else if (answer === 'Open Downloads') on.open(); });
    byHand = false;
  });
  on.updater.on('update-downloaded', (_event, notes, name) => {
    state = 'ready';
    ready = name || 'A new version of SkimpCode';
    if (notes?.trim()) keep({ notes: { name: ready, text: notes.trim() } });
    const putOff = kept.later?.name === ready && on.now() < kept.later.until;
    if (!asking && (byHand || !putOff)) void offer();
    byHand = false;
  });

  return {
    check,
    async notes() {
      if (!kept.notes?.name.endsWith(` ${on.version}`)) { on.open(); return; }
      if (await show({ message: `What changed in ${kept.notes.name}`, detail: kept.notes.text, buttons: ['Close', 'All Versions'], cancelId: 0 }) === 'All Versions') on.open();
    },
  };
}

/**
 * Keeps a released app current. macOS checks that the download carries the same Developer ID signature,
 * so development runs are skipped and ad-hoc signed builds are refused by the system.
 */
export function startAppUpdates(on: { readonly working: () => Promise<number>; readonly updated: (version: string) => void }): AppUpdates {
  const open = () => { void shell.openExternal(RELEASES); };
  const updates = appUpdates({
    updater: autoUpdater, version: app.getVersion(), file: join(app.getPath('userData'), 'updates.json'), now: Date.now, open, ...on,
    ask: async (box) => {
      // Never over another app: it waits until someone is back here.
      if (process.platform === 'darwin' && !app.isActive()) await new Promise<void>((back) => app.once('did-become-active', () => back()));
      return (await dialog.showMessageBox(box)).response;
    },
  });
  let off = !app.isPackaged || process.platform !== 'darwin';
  if (!off) try {
    autoUpdater.setFeedURL({ url: FEED, serverType: 'json' });
  } catch (err) {
    console.warn('Updates are off for this build:', err instanceof Error ? err.message : err);
    off = true;
  }
  if (off) return { ...updates, check: (byHand) => { if (byHand) open(); } };
  updates.check(false);
  setInterval(() => updates.check(false), EVERY_MS).unref();
  return updates;
}
