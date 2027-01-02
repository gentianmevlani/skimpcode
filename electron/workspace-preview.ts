// The Agent Workspace's app runner & preview: automatically finds or creates a startup script
// (electron/workspace-startup.ts) when a project loads, runs it in an allowlisted environment,
// detects loopback URLs dynamically for web apps, and supports desktop/process apps with live logs.
import { BrowserWindow, WebContentsView, ipcMain, type WebContents } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { freePort } from '../agent-hub/preview.js';
import { agentEnv } from '../agent-hub/runtimes/env.js';
import { searchDirs } from '../agent-hub/runtimes/probe.js';
import { CANCEL_PICK, parsePreviewPick, PICK_ELEMENT } from './workspace-preview-pick.js';
import { extractLoopbackUrls, prepareProjectStartup, stripAnsi, type ProjectStartupPlan } from './workspace-startup.js';

type Phase = 'idle' | 'detecting' | 'installing' | 'starting' | 'running' | 'failed' | 'stopped' | 'unsupported';
interface AppState {
  root: string;
  phase: Phase;
  plan: ProjectStartupPlan | null;
  slug: string | null;
  url: string | null;
  error: string | null;
  log: string[];
  startedAt: string | null;
}

const states = new Map<string, AppState>();
const children = new Map<string, ChildProcess>();
const urls = new Map<string, string>();
let view: WebContentsView | null = null;

const idle = (root: string): AppState => ({
  root,
  phase: 'idle',
  plan: null,
  slug: null,
  url: null,
  error: null,
  log: [],
  startedAt: null,
});

function killTree(c: ChildProcess | undefined): void {
  if (!c?.pid) return;
  const pid = c.pid;
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    try { c.kill('SIGTERM'); } catch { /* gone */ }
  }
  const timer = setTimeout(() => {
    try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ }
  }, 1500);
  timer.unref();
}

function killImmediate(c: ChildProcess | undefined): void {
  if (!c?.pid) return;
  try { process.kill(-c.pid, 'SIGKILL'); } catch {
    try { c.kill('SIGKILL'); } catch { /* gone */ }
  }
}

// One listener for the whole process: `children` is module-scoped, so registering again must not add another.
let exitHooked = false;
function hookProcessExit(): void {
  if (exitHooked) return;
  exitHooked = true;
  process.on('exit', () => { for (const c of children.values()) killImmediate(c); });
}

export function registerWorkspacePreview(
  mainWindow: () => BrowserWindow | null,
  stateRoot?: () => string,
): {
  readonly prepare: (root: string) => AppState;
  readonly start: (root: string, restart?: boolean) => Promise<AppState>;
  readonly state: (root: string) => AppState;
  readonly stop: (root: string) => AppState;
} {
  const listeners = new Set<WebContents>();
  let previewOrigin: string | null = null;
  let pickGeneration = 0;

  const fallbackDir = () => (stateRoot ? join(stateRoot(), 'startup-scripts') : undefined);

  const inPreview = (url: string) => {
    try { return previewOrigin !== null && new URL(url).origin === previewOrigin; } catch { return false; }
  };

  const cancelPick = () => {
    pickGeneration++;
    const contents = view?.webContents;
    if (contents && !contents.isDestroyed() && inPreview(contents.getURL())) {
      void contents.executeJavaScript(CANCEL_PICK).catch(() => undefined);
    }
  };

  const publish = (state: AppState) => {
    states.set(state.root, state);
    for (const wc of listeners) {
      if (!wc.isDestroyed()) wc.send('workspace:app-state', state);
    }
    return state;
  };

  const update = (root: string, patch: Partial<AppState>) => publish({ ...(states.get(root) ?? idle(root)), ...patch });

  const appendLog = (root: string, text: string) => {
    const clean = stripAnsi(text);
    const lines = clean.split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);
    if (lines.length === 0) return;
    const s = states.get(root) ?? idle(root);
    publish({ ...s, log: [...s.log, ...lines].slice(-80) });
  };

  const prepare = (root: string, regenerate = false): AppState => {
    if (!root.startsWith('/') || !existsSync(root)) {
      return update(root, { phase: 'unsupported', plan: null, slug: null, url: null, error: 'Open a repository first.' });
    }
    const existing = states.get(root);
    if (!regenerate && existing?.phase === 'detecting') return existing;
    if (!regenerate && existing && ['installing', 'starting', 'running'].includes(existing.phase)) {
      if (existing.plan) return existing;
    }
    const plan = prepareProjectStartup(root, { regenerate, fallbackDir: fallbackDir() });
    if (!plan) {
      return update(root, {
        phase: 'unsupported',
        plan: null,
        slug: null,
        url: null,
        error: 'No runnable project or startup script was found in this folder.',
      });
    }
    if (existing && ['installing', 'starting', 'running'].includes(existing.phase) && !regenerate) {
      return update(root, { plan });
    }
    return update(root, {
      phase: 'idle',
      plan,
      slug: null,
      url: null,
      error: null,
    });
  };

  const probeUrl = async (candidate: string): Promise<boolean> => {
    try {
      const r = await fetch(candidate, { redirect: 'manual', signal: AbortSignal.timeout(2500) });
      return r.status < 500;
    } catch {
      return false;
    }
  };

  /** The first of these local addresses that serves a page. A server that was just started gets a few seconds. */
  const firstPage = async (urls: readonly unknown[]): Promise<string | null> => {
    const local = urls.flatMap((raw) => {
      try {
        const u = new URL(String(raw));
        if (!/^https?:$/.test(u.protocol) || u.hostname !== '127.0.0.1') return [];
        const other = new URL(u);
        other.hostname = 'localhost'; // some dev servers listen on ::1 only
        return [String(raw), other.href];
      } catch { return []; }
    });
    for (let tries = 0; local.length && tries < 8; tries++) {
      if (tries) await new Promise((r) => setTimeout(r, 500));
      const pages = await Promise.all(local.map(async (url) => {
        try {
          const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(2500) });
          void r.body?.cancel().catch(() => undefined);
          return (r.status >= 300 && r.status < 400) || (r.ok && /text\/html/i.test(r.headers.get('content-type') ?? ''));
        } catch { return false; }
      }));
      const hit = pages.indexOf(true);
      if (hit >= 0) return local[hit]!;
    }
    return null;
  };

  const start = async (root: string, restart: boolean): Promise<AppState> => {
    if (!root.startsWith('/') || !existsSync(root)) throw new Error('Open a repository first.');
    if (restart) {
      killTree(children.get(root));
      children.delete(root);
    }
    const current = states.get(root);
    if (current && ['detecting', 'installing', 'starting', 'running'].includes(current.phase) && !restart) return current;

    const detecting = update(root, { phase: 'detecting', error: null, slug: null, url: null, log: [], startedAt: null });
    const plan = prepareProjectStartup(root, { fallbackDir: fallbackDir() });
    if (!plan) {
      return update(root, {
        phase: 'unsupported',
        plan: null,
        slug: null,
        url: null,
        error: 'No runnable project or startup script was found in this folder.',
      });
    }

    let port: number;
    try {
      port = await freePort();
    } catch (err) {
      if (states.get(root) !== detecting) return states.get(root)!;
      const detail = err instanceof Error ? err.message : String(err);
      return update(root, { phase: 'failed', plan, error: `Could not open a local preview port: ${detail}` });
    }
    if (states.get(root) !== detecting) return states.get(root)!;
    const assignedUrl = `http://127.0.0.1:${port}`;
    const slug = `repo-${port}`;
    const extraDirs = [...searchDirs(), join(homedir(), '.blood', 'bin'), dirname(process.execPath)];
    const env: NodeJS.ProcessEnv = {
      ...agentEnv(process.env, { extraPath: extraDirs }),
      JARGONAUT_PROJECT_ROOT: root,
      PORT: String(port),
      HOST: '127.0.0.1',
      HOSTNAME: '127.0.0.1',
      NEXT_TELEMETRY_DISABLED: '1',
      BROWSER: 'none',
      FORCE_COLOR: '0',
    };

    const initialPhase: Phase = plan.install ? 'installing' : 'starting';
    update(root, {
      phase: initialPhase,
      plan,
      url: plan.mode === 'web' ? assignedUrl : null,
      slug: null,
      error: null,
      log: [`$ ${plan.scriptRelPath}  (${plan.label} · ${plan.commandDisplay})`],
      startedAt: new Date().toISOString(),
    });

    const discoveredUrls = new Set<string>();
    const [cmd, ...args] = plan.execArgv;
    if (!cmd) {
      return update(root, { phase: 'failed', error: 'Startup script command is empty.' });
    }

    const child = spawn(cmd, args, {
      cwd: plan.cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    children.set(root, child);

    const onOutput = (buf: Buffer) => {
      const text = buf.toString('utf8');
      appendLog(root, text);
      for (const found of extractLoopbackUrls(text)) {
        discoveredUrls.add(found);
      }
      const cur = states.get(root);
      if (cur && cur.phase === 'starting' && /\[jargonaut\]\s*Installing|Creating \.venv/i.test(text)) {
        update(root, { phase: 'installing' });
      } else if (cur && cur.phase === 'installing' && !/\[jargonaut\]\s*Installing|Creating \.venv/i.test(text) && /(?:listening|ready|started|local:|running on|uvicorn|compiling)/i.test(text)) {
        update(root, { phase: 'starting' });
      }
    };

    child.stdout?.on('data', onOutput);
    child.stderr?.on('data', onOutput);

    child.on('error', (err) => {
      if (children.get(root) !== child) return;
      children.delete(root);
      update(root, { phase: 'failed', slug: null, error: `Could not launch startup script: ${err.message}` });
    });

    child.on('close', (code) => {
      if (children.get(root) !== child) return;
      children.delete(root);
      const s = states.get(root);
      if (!s || s.phase === 'stopped') return;
      if (code === 0 && (s.phase === 'running' || plan.mode !== 'web')) {
        update(root, { phase: 'stopped', slug: null, error: null });
      } else {
        update(root, {
          phase: 'failed',
          slug: null,
          error: `Startup script exited (${code ?? 'signal'}).`,
        });
      }
    });

    // Readiness monitor: dynamically probes announced loopback URLs and the assigned port for web apps,
    // and promotes desktop/process apps cleanly once alive (still auto-upgrading to preview if they bind HTTP).
    void (async () => {
      const startedMs = Date.now();
      const webDeadline = startedMs + 180_000;
      let promotedNonWeb = false;

      while (Date.now() < webDeadline && children.get(root) === child) {
        const candidates = plan.mode === 'web'
          ? [...discoveredUrls, assignedUrl]
          : [...discoveredUrls];

        for (const candidate of candidates) {
          if (children.get(root) !== child) return;
          if (await probeUrl(candidate)) {
            if (children.get(root) !== child) return;
            urls.set(slug, candidate);
            update(root, { phase: 'running', url: candidate, slug, error: null });
            return;
          }
        }

        if (plan.mode !== 'web' && !promotedNonWeb && Date.now() - startedMs >= 1_500) {
          promotedNonWeb = true;
          if (children.get(root) !== child) return;
          update(root, { phase: 'running', url: null, slug: null, error: null });
        }

        // Stop polling non-web processes after 15s once already marked running.
        if (plan.mode !== 'web' && promotedNonWeb && Date.now() - startedMs >= 15_000) {
          return;
        }

        await new Promise((r) => setTimeout(r, 400));
      }

      if (children.get(root) === child && states.get(root)?.phase !== 'running') {
        if (plan.mode !== 'web') {
          update(root, { phase: 'running', url: null, slug: null, error: null });
        } else {
          update(root, { phase: 'failed', slug: null, error: 'The dev server did not answer on localhost in time.' });
        }
      }
    })();

    return states.get(root)!;
  };

  const stop = (root: string): AppState => {
    killTree(children.get(root));
    children.delete(root);
    return update(root, { phase: 'stopped', slug: null });
  };

  const handlers: Record<string, (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown> = {
    appPrepare: (event, root, opts) => {
      listeners.add(event.sender);
      return prepare(String(root), !!(opts as { regenerate?: boolean } | undefined)?.regenerate);
    },
    appStart: (event, root, opts) => {
      listeners.add(event.sender);
      return start(String(root), !!(opts as { restart?: boolean } | undefined)?.restart);
    },
    appStop: (_e, root) => stop(String(root)),
    appReload: () => {
      const contents = view?.webContents;
      if (contents && !contents.isDestroyed() && inPreview(contents.getURL())) {
        contents.reload();
      }
    },
    appState: (event, root) => {
      listeners.add(event.sender);
      return states.get(String(root)) ?? idle(String(root));
    },
    appAnswers: (_e, urls) => firstPage(Array.isArray(urls) ? urls.slice(0, 6) : []),
    studioPreviewShow: (_e, slug, rect) => {
      const url = urls.get(String(slug));
      const win = mainWindow();
      if (!url || !win) return;
      if (previewOrigin !== url) { cancelPick(); previewOrigin = url; }
      if (!view) {
        view = new WebContentsView({ webPreferences: { partition: 'jargonaut-workspace-preview', sandbox: true, contextIsolation: true, nodeIntegration: false } });
        view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        // The preview may only show the loopback app it was opened for.
        view.webContents.on('will-navigate', (e, next) => { if (!inPreview(next)) e.preventDefault(); });
        view.webContents.on('will-redirect', (e, next) => { if (!inPreview(next)) e.preventDefault(); });
        win.contentView.addChildView(view);
        win.once('closed', () => {
          const contents = view?.webContents;
          view = null;
          previewOrigin = null;
          pickGeneration++;
          if (contents && !contents.isDestroyed()) contents.close();
        });
      }
      setBounds(rect);
      if (!inPreview(view.webContents.getURL())) void view.webContents.loadURL(url).catch(() => undefined);
      view.setVisible(true);
    },
    studioPreviewBounds: (_e, rect) => setBounds(rect),
    studioPreviewHide: () => { cancelPick(); view?.setVisible(false); },
    studioPreviewPick: async () => {
      const contents = view?.webContents;
      if (!view?.getVisible() || !contents || contents.isDestroyed() || !inPreview(contents.getURL())) return null;
      const generation = ++pickGeneration;
      const picked = await contents.executeJavaScript(PICK_ELEMENT).catch(() => null);
      const url = contents.isDestroyed() ? '' : contents.getURL();
      return generation === pickGeneration && inPreview(url) ? parsePreviewPick(picked, url) : null;
    },
    studioPreviewPickCancel: cancelPick,
  };

  function setBounds(rect: unknown) {
    const r = rect as { x?: number; y?: number; width?: number; height?: number } | undefined;
    if (!view || !r) return;
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0);
    view.setBounds({ x: n(r.x), y: n(r.y), width: n(r.width), height: n(r.height) });
  }

  for (const [name, handler] of Object.entries(handlers)) {
    ipcMain.handle('workspace:' + name, (event, ...args) => {
      const win = mainWindow();
      if (!win || win.isDestroyed() || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) {
        throw new Error('The preview is available in the main workspace window.');
      }
      return handler(event, ...args);
    });
  }

  hookProcessExit();
  return { prepare: (root) => prepare(root), start: (root, restart = false) => start(root, restart), state: (root) => states.get(root) ?? idle(root), stop };
}
