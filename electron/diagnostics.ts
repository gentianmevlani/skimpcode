// Lifecycle diagnostics: every way the app, a window, the renderer or the engine can end leaves one line in
// <logs>/diagnostics.jsonl. No user content, no repository paths, no file names: event names, codes, signals, sizes, times
// and places in our own code. It stays on this Mac.
import { app, BrowserWindow, type WebContents } from 'electron';
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';

const MAX_BYTES = 5 * 1024 * 1024;
let file: string | null = null;
let started = 0;

export function diagnosticsFile(): string | null { return file; }

/** One structured line. Failure to log must never affect the app. */
export function record(event: string, data: Record<string, unknown> = {}): void {
  if (!file) return;
  try {
    if (existsSync(file) && statSync(file).size > MAX_BYTES) renameSync(file, file + '.1');
    appendFileSync(file, JSON.stringify({ t: new Date().toISOString(), up: Math.round((Date.now() - started) / 1000), pid: process.pid, event, ...data }) + '\n', { mode: 0o600 });
  } catch { /* diagnostics are best effort */ }
}

/** The kind of an error and where in our code it came from. Its words can quote a file, a prompt or a reply, so only the engine's own are kept. */
function failure(e: unknown): Record<string, unknown> {
  if (!(e instanceof Error)) return { name: typeof e };
  const { code } = e as { code?: unknown };
  const own = /^(?:Cannot \w+|\S+ is not \w+|Maximum call stack|Invalid (?:array|string) length|Class constructor)/.test(e.message)
    && /^(?:Type|Reference|Range)Error$/.test(e.name);
  const stack = String(e.stack ?? '').split('\n').flatMap((line) => {
    const at = /^\s+at (?:(.*?) \()?.*?([^/\\]+:\d+:\d+)\)?$/.exec(line);
    return at ? [`${at[1] ?? ''} ${at[2]}`.trim()] : [];
  }).slice(0, 6).join(' | ').slice(0, 500);
  return {
    name: /^\w{1,40}$/.test(e.name) ? e.name : 'Error',
    ...(typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(code) && { code }),
    ...(own && { message: e.message.replace(/(['"`]).*\1/g, '…').slice(0, 200) }),
    ...(stack && { stack }),
  };
}

const mb = (n: number) => Math.round(n / 1024 / 1024);

function watchContents(wc: WebContents): void {
  wc.on('render-process-gone', (_e, d) => record('renderer.gone', { reason: d.reason, exitCode: d.exitCode }));
  wc.on('unresponsive', () => record('renderer.unresponsive'));
  wc.on('responsive', () => record('renderer.responsive'));
  wc.on('did-fail-load', (_e, code, desc, _url, isMain) => record('renderer.load-failed', { code, desc, isMain }));
  wc.on('preload-error', (_e, _p, err) => record('renderer.preload-error', failure(err)));
  wc.on('console-message', (e) => {
    if (e.level !== 'error') return;
    const name = /^(?:Uncaught (?:\(in promise\) )?)?([A-Z]\w{0,30}Error)\b/.exec(e.message)?.[1] ?? 'Error';
    // Our own pages are files of the app. A page from a server is the person's, and so are the names in it.
    record('renderer.console-error', { name, ...(e.sourceId?.startsWith('file:') && { at: `${e.sourceId.split('/').at(-1)}:${e.lineNumber}` }) });
  });
}

export function installDiagnostics(folder?: string): void {
  started = Date.now();
  try {
    const dir = folder ?? process.env.JARGONAUT_LOG_DIR ?? app.getPath('logs');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    file = join(dir, 'diagnostics.jsonl');
  } catch { file = null; }
  record('app.start', { version: app.getVersion(), electron: process.versions.electron, node: process.versions.node, packaged: app.isPackaged, arch: process.arch, ppid: process.ppid });

  // Only watches: a listener on uncaughtException itself would silence the error window Electron shows.
  process.on('uncaughtExceptionMonitor', (e) => record('main.uncaught-exception', failure(e)));
  // Node prints one that nobody listens for, so this prints it too.
  process.on('unhandledRejection', (r) => { console.error('[skimpcode] a promise failed and nothing handled it:', r); record('main.unhandled-rejection', failure(r)); });
  process.on('exit', (code) => record('main.exit', { code }));
  // A signal from outside is the one way a window can vanish with no event inside the app; name it.
  // Electron puts its own handler over any that is there before it is ready.
  void app.whenReady().then(() => {
    for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(sig, () => { record('main.signal', { signal: sig }); app.quit(); });
  });

  app.on('browser-window-created', (_e, win: BrowserWindow) => {
    record('window.created', { id: win.id });
    win.on('close', () => record('window.close', { id: win.id, quitting: quitting }));
    win.on('closed', () => record('window.closed', { id: win.id }));
    watchContents(win.webContents);
  });
  let quitting = false;
  app.on('before-quit', () => { quitting = true; record('app.before-quit'); });
  app.on('will-quit', () => record('app.will-quit'));
  app.on('window-all-closed', () => record('app.window-all-closed'));
  app.on('render-process-gone', (_e, _wc, d) => record('app.render-process-gone', { reason: d.reason, exitCode: d.exitCode }));
  app.on('child-process-gone', (_e, d) => record('app.child-process-gone', { type: d.type, reason: d.reason, exitCode: d.exitCode, name: d.name }));

  // Resource exhaustion: sample memory and handles; a sample that crosses a limit is logged as a warning.
  const sample = () => {
    const m = process.memoryUsage();
    const metrics = app.getAppMetrics();
    const rss = mb(m.rss), totalMb = mb(metrics.reduce((n, p) => n + (p.memory?.workingSetSize ?? 0) * 1024, 0));
    record(rss > 1500 || totalMb > 3000 ? 'resource.high' : 'resource.sample', { mainRssMb: rss, heapMb: mb(m.heapUsed), allProcessesMb: totalMb, processes: metrics.length });
  };
  setInterval(sample, 30_000).unref();
  sample();
}
