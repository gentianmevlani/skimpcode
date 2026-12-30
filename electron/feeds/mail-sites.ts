/**
 * Main-process host for standalone persistent sandboxed webmail partitions (`electron/feeds/mail-sites.ts`).
 *
 * Mirrors `electron/feeds/social-sites.ts`:
 *   - Isolated Electron partitions `persist:skimpcode-mail-gmail` and `persist:skimpcode-mail-outlook`.
 *   - Strict guest hardening: `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`,
 *     `nodeIntegrationInSubFrames: false`, `webSecurity: true`, `webviewTag: false`.
 *   - Strips Electron/app tokens from User-Agent so Google/Microsoft sign-in accepts the embedded Chromium session.
 *   - Host-pinned navigation and HTTPS-only SSO sign-in popups; downloads blocked by default.
 */
import { session, shell, type BrowserWindow, type Session, type WebContents } from 'electron';
import {
  MAIL_WEB_PROVIDERS,
  MAIL_WEB_SITES,
  mailPartition,
  mailSiteDestination,
  type MailWebProvider,
} from '../../shared/feeds/mail-sites.js';

const MAIL_GUEST_PREFS = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  webSecurity: true,
  webviewTag: false,
} as const;

const MAIL_ALLOWED_PERMISSIONS = new Set(['fullscreen', 'clipboard-sanitized-write']);
const mailSessions = new Map<MailWebProvider, Session>();

export function cleanChromiumUserAgent(ua: string): string {
  return ua.replace(/ (?!Mozilla|AppleWebKit|Chrome|Safari|Version)[\w.-]+\/[\d.]+(?= |$)/g, '');
}

export function getMailSiteSession(provider: MailWebProvider): Session {
  let ses = mailSessions.get(provider);
  if (!ses) {
    ses = session.fromPartition(mailPartition(provider));
    ses.setUserAgent(cleanChromiumUserAgent(ses.getUserAgent()));
    ses.setPermissionCheckHandler((_contents, permission) => MAIL_ALLOWED_PERMISSIONS.has(permission));
    ses.setPermissionRequestHandler((_contents, permission, callback) =>
      callback(MAIL_ALLOWED_PERMISSIONS.has(permission)),
    );
    ses.on('will-download', (event) => event.preventDefault());
    mailSessions.set(provider, ses);
  }
  return ses;
}

/** Read-only cookie check for whether the owner has completed one-time sign-in in this partition. */
export async function isMailSiteSignedIn(provider: MailWebProvider): Promise<boolean> {
  try {
    const ses = getMailSiteSession(provider);
    const { home, cookies } = MAIL_WEB_SITES[provider];
    for (const name of cookies) {
      const found = await ses.cookies.get({ url: home, name }).catch(() => []);
      if (found.length > 0) return true;
    }
    return false;
  } catch {
    return false;
  }
}

function guardMailGuest(provider: MailWebProvider, contents: WebContents): void {
  contents.setWindowOpenHandler(({ url }) => {
    const dest = mailSiteDestination(provider, url);
    if (dest === 'sign-in') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 520,
          height: 680,
          autoHideMenuBar: true,
          title: `Sign in to ${MAIL_WEB_SITES[provider].name}`,
          webPreferences: MAIL_GUEST_PREFS,
        },
      };
    }
    if (dest === 'widget') void contents.loadURL(url).catch(() => undefined);
    if (dest === 'browser') void shell.openExternal(url);
    return { action: 'deny' };
  });
  contents.on('did-create-window', (popup) => {
    popup.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    popup.webContents.on('will-navigate', (event, url) => {
      if (!url.startsWith('https://')) event.preventDefault();
    });
  });
  contents.on('will-navigate', (event, url) => {
    const dest = mailSiteDestination(provider, url);
    if (dest === 'widget' || dest === 'sign-in') return;
    event.preventDefault();
    if (dest === 'browser') void shell.openExternal(url);
  });
}

async function startMailWebview(provider: MailWebProvider, contents: WebContents): Promise<void> {
  const { home, login } = MAIL_WEB_SITES[provider];
  const signedIn = await isMailSiteSignedIn(provider);
  if (!contents.isDestroyed()) {
    await contents.loadURL(signedIn ? home : login);
  }
}

/** Attaches sandboxed webmail partition guards to an Electron host `BrowserWindow`. */
export function hostMailSites(win: BrowserWindow): void {
  win.webContents.on('will-attach-webview', (event, prefs, params) => {
    const provider = MAIL_WEB_PROVIDERS.find((p) => mailPartition(p) === params.partition);
    if (!provider) return; // let other hosts (e.g. social-sites) handle their own partitions
    if (params.src !== 'about:blank') return event.preventDefault();
    getMailSiteSession(provider);
    delete prefs.preload;
    Object.assign(prefs, MAIL_GUEST_PREFS);
  });
  win.webContents.on('did-attach-webview', (_event, contents) => {
    const provider = MAIL_WEB_PROVIDERS.find((p) => getMailSiteSession(p) === contents.session);
    if (!provider) return;
    guardMailGuest(provider, contents);
    void startMailWebview(provider, contents).catch(() => undefined);
  });
}
