/**
 * Test app, the hidden browser: Electron's own Chromium, so nothing is
 * downloaded. One hidden window in a fresh in-memory session partition (no
 * cookies, storage or credentials from any other view), sandboxed,
 * no node, no preload.
 *
 * What it records per page, over the DevTools protocol: the document's HTTP
 * status, console errors, uncaught exceptions, failed and 4xx/5xx requests,
 * the visible text and links, a framework error overlay, and a screenshot.
 *
 * What it never does: click, type or submit; open a new window; download;
 * grant a permission; follow the page off the dev server's origin; answer a
 * dialog with anything but "cancel".
 */
import { randomBytes } from 'node:crypto';

import { BrowserWindow, session as electronSession, type WebContents } from 'electron';

import type { FailedRequest } from '../shared/app-test.js';
import { emptyVisit, type PageDriver, type PageVisit } from './app-test-crawl.js';

const SETTLE_QUIET_MS = 700;
const SETTLE_MAX_MS = 5_000;
const THUMB_WIDTH = 560;

interface Collect {
  consoleErrors: string[];
  pageErrors: string[];
  failed: FailedRequest[];
  requests: Map<string, { url: string; type: string }>;
  docStatus: number | null;
  lastNetwork: number;
  inflight: number;
}

const fresh = (): Collect => ({ consoleErrors: [], pageErrors: [], failed: [], requests: new Map(), docStatus: null, lastNetwork: Date.now(), inflight: 0 });

/** Reads the page without changing it: text, media, links and a known error overlay. */
const READ_PAGE = `(() => {
  const body = document.body;
  const text = body ? (body.innerText || '').trim() : '';
  const media = document.querySelectorAll('img, svg, canvas, video, iframe, picture, object, embed').length;
  const links = Array.from(document.querySelectorAll('a[href]'), (a) => a.href).filter((h) => typeof h === 'string').slice(0, 400);
  let overlay = null;
  const vite = document.querySelector('vite-error-overlay');
  if (vite) {
    const msg = vite.shadowRoot && vite.shadowRoot.querySelector('.message');
    overlay = 'Vite error overlay' + (msg && msg.textContent ? ': ' + msg.textContent.trim().slice(0, 300) : '');
  }
  if (!overlay) {
    for (const portal of document.querySelectorAll('nextjs-portal')) {
      const root = portal.shadowRoot;
      const dialog = root && root.querySelector('[data-nextjs-dialog], [data-nextjs-error-overlay], .nextjs-container-errors-header');
      if (dialog && /error/i.test(dialog.textContent || '')) { overlay = 'Next.js error overlay: ' + (dialog.textContent || '').trim().slice(0, 300); break; }
    }
  }
  return { title: document.title || '', textLength: text.length, textSample: text.slice(0, 2000), media, links, overlay };
})()`;

function describe(arg: unknown): string {
  const a = (arg ?? {}) as { value?: unknown; description?: string; unserializableValue?: string; type?: string };
  if (typeof a.value === 'string') return a.value;
  if (a.value !== undefined) {
    try {
      return JSON.stringify(a.value);
    } catch {
      return String(a.value);
    }
  }
  return a.description ?? a.unserializableValue ?? a.type ?? '';
}

export interface TestBrowser extends PageDriver {
  close(): Promise<void>;
}

/** A hidden browser confined to `origin`. Call close() when done. */
export async function openTestBrowser(origin: string): Promise<TestBrowser> {
  const partition = `app-test-${randomBytes(8).toString('hex')}`; // no "persist:": in memory only
  const ses = electronSession.fromPartition(partition, { cache: false });
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on('will-download', (event) => event.preventDefault());

  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 800,
    paintWhenInitiallyHidden: true,
    webPreferences: {
      partition,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webviewTag: false,
      javascript: true,
      backgroundThrottling: false,
      spellcheck: false,
      offscreen: false,
      safeDialogs: true,
    },
  });
  const wc: WebContents = win.webContents;
  wc.setAudioMuted(true);
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  const offOrigin = (url: string) => {
    try {
      return new URL(url).origin !== origin;
    } catch {
      return true;
    }
  };
  let blockedNavigation: string | null = null;
  const guard = (event: { preventDefault(): void }, url: string) => {
    if (offOrigin(url)) {
      event.preventDefault();
      blockedNavigation = url;
    }
  };
  wc.on('will-navigate', (e, url) => guard(e, url));
  wc.on('will-redirect', (e, url) => guard(e, url));
  wc.on('will-frame-navigate', (e) => {
    if (e.isMainFrame) guard(e, e.url);
  });
  wc.on('did-navigate', (_e, _url, code) => {
    if (code > 0 && c.docStatus === null) c.docStatus = code;
  });
  wc.on('will-prevent-unload', (e) => e.preventDefault()); // leave the page; never wait on "are you sure"
  wc.on('login', (e, _details, _auth, cb) => {
    e.preventDefault();
    cb(); // no credentials, ever
  });

  // The DevTools domains need a live renderer: give the window a blank page first.
  await wc.loadURL('about:blank');
  let c = fresh();
  const dbg = wc.debugger;
  dbg.attach('1.3');
  dbg.on('message', (_event, method, params: Record<string, unknown>) => {
    switch (method) {
      case 'Runtime.consoleAPICalled':
        if (params.type === 'error' || params.type === 'assert') c.consoleErrors.push(((params.args as unknown[]) ?? []).map(describe).join(' '));
        break;
      case 'Runtime.exceptionThrown': {
        const d = (params.exceptionDetails ?? {}) as { text?: string; exception?: { description?: string } };
        c.pageErrors.push(d.exception?.description ?? d.text ?? 'Uncaught exception');
        break;
      }
      case 'Log.entryAdded': {
        const e = (params.entry ?? {}) as { level?: string; source?: string; text?: string };
        if (e.level === 'error' && e.source !== 'network' && e.text) c.consoleErrors.push(e.text);
        break;
      }
      case 'Network.requestWillBeSent': {
        const r = (params.request ?? {}) as { url?: string };
        c.requests.set(String(params.requestId), { url: r.url ?? '', type: String(params.type ?? '') });
        c.inflight += 1;
        c.lastNetwork = Date.now();
        break;
      }
      case 'Network.responseReceived': {
        const res = (params.response ?? {}) as { url?: string; status?: number; statusText?: string };
        if (params.type === 'Document' && c.docStatus === null && typeof res.status === 'number') c.docStatus = res.status;
        else if (typeof res.status === 'number' && res.status >= 400) c.failed.push({ url: res.url ?? '', status: res.status, reason: `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}` });
        c.lastNetwork = Date.now();
        break;
      }
      case 'Network.loadingFinished':
        c.inflight = Math.max(0, c.inflight - 1);
        c.lastNetwork = Date.now();
        break;
      case 'Network.loadingFailed': {
        c.inflight = Math.max(0, c.inflight - 1);
        c.lastNetwork = Date.now();
        if (params.canceled === true) break;
        const req = c.requests.get(String(params.requestId));
        if (params.type === 'Document' && req && !offOrigin(req.url)) break; // the page itself: reported as its navigation error
        c.failed.push({ url: req?.url ?? '', status: null, reason: String(params.errorText ?? params.blockedReason ?? 'failed') });
        break;
      }
      case 'Page.javascriptDialogOpening':
        void dbg.sendCommand('Page.handleJavaScriptDialog', { accept: false }).catch(() => undefined);
        break;
      default:
        break;
    }
  });
  await dbg.sendCommand('Runtime.enable');
  await dbg.sendCommand('Log.enable');
  await dbg.sendCommand('Network.enable');
  await dbg.sendCommand('Page.enable');
  await dbg.sendCommand('Network.setCacheDisabled', { cacheDisabled: true }).catch(() => undefined);

  const settle = async (until: number) => {
    const stopAt = Math.min(until, Date.now() + SETTLE_MAX_MS);
    while (Date.now() < stopAt) {
      if (c.inflight <= 0 && Date.now() - c.lastNetwork >= SETTLE_QUIET_MS) return;
      await new Promise((r) => setTimeout(r, 120));
    }
  };

  return {
    async visit(url: string, timeoutMs: number): Promise<PageVisit> {
      if (win.isDestroyed()) return emptyVisit(url, 'The browser was closed.');
      if (offOrigin(url)) return emptyVisit(url, 'Not on the app.');
      c = fresh();
      blockedNavigation = null;
      const started = Date.now();
      const until = started + timeoutMs;
      let navigationError: string | null = null;
      const timer = new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), timeoutMs));
      const load = wc.loadURL(url).then(
        () => 'loaded' as const,
        (err: unknown) => {
          const m = err instanceof Error ? err.message : String(err);
          // ERR_ABORTED is a client-side redirect or our own off-origin block: the page still rendered.
          if (!/ERR_ABORTED/.test(m)) navigationError = m.replace(/^.*?(ERR_[A-Z_]+).*$/s, '$1');
          return 'failed' as const;
        },
      );
      const how = await Promise.race([load, timer]);
      if (how === 'timeout') {
        wc.stop();
        navigationError = `Did not finish loading within ${Math.round(timeoutMs / 1000)} seconds`;
      }
      const loadMs = Date.now() - started;
      if (!navigationError) await settle(until);
      if (blockedNavigation && !navigationError && c.docStatus === null) navigationError = `Tried to leave the app for ${blockedNavigation}`;
      let read: { title: string; textLength: number; textSample: string; media: number; links: string[]; overlay: string | null } = { title: '', textLength: 0, textSample: '', media: 0, links: [], overlay: null };
      if (!navigationError) {
        try {
          read = (await Promise.race([wc.executeJavaScript(READ_PAGE, false), new Promise((_, no) => setTimeout(() => no(new Error('read timed out')), 3_000))])) as typeof read;
        } catch {
          /* leave the defaults: an unreadable page counts as blank */
        }
      }
      let screenshot: Uint8Array | null = null;
      if (!navigationError) {
        try {
          const img = await wc.capturePage();
          if (!img.isEmpty()) screenshot = img.resize({ width: THUMB_WIDTH, quality: 'good' }).toJPEG(72);
        } catch {
          /* no screenshot */
        }
      }
      return {
        finalUrl: wc.getURL() || url,
        status: navigationError ? null : c.docStatus ?? (wc.getURL() ? 200 : null),
        title: String(read.title ?? ''),
        textLength: Number(read.textLength) || 0,
        textSample: String(read.textSample ?? ''),
        mediaCount: Number(read.media) || 0,
        links: Array.isArray(read.links) ? read.links.filter((l): l is string => typeof l === 'string') : [],
        consoleErrors: [...c.consoleErrors],
        pageErrors: [...c.pageErrors],
        failedRequests: [...c.failed],
        overlay: typeof read.overlay === 'string' ? read.overlay : null,
        navigationError,
        loadMs,
        screenshot,
      };
    },
    async close() {
      try {
        if (dbg.isAttached()) dbg.detach();
      } catch {
        /* already detached */
      }
      if (!win.isDestroyed()) win.destroy();
      await ses.clearStorageData().catch(() => undefined);
      await ses.clearCache().catch(() => undefined);
    },
  };
}
