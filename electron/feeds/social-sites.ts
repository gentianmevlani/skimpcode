/**
 * Main's side of the websites on Home: Social (shared/feeds/social-sites.ts) and Tools (shared/feeds/inspiration-sites.ts).
 * The window may embed these sites and nothing else: main picks the page, strips every privilege, and keeps each site in its own session.
 */
import { BrowserWindow, session, shell, webContents, type Session, type WebContents } from 'electron';
import { isMailPartition, MAIL_WEB_PROVIDERS, mailPartition } from '../../shared/feeds/mail-sites.js';
import { INSPIRATION_IDS, INSPIRATION_SITES, inspirationPartition, type InspirationId } from '../../shared/feeds/inspiration-sites.js';
import { siteDestination, SOCIAL_NETWORKS, SOCIAL_SITES, socialPartition, type EmbeddedSite, type SocialSite } from '../../shared/feeds/social-sites.js';

const GUEST = { sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webSecurity: true, webviewTag: false } as const;
const ALLOWED = new Set(['fullscreen', 'clipboard-sanitized-write']);
/** Every site the window may embed, by the partition its page asks for. */
const SITES = new Map<string, EmbeddedSite & Partial<Pick<SocialSite, 'login' | 'cookie'>>>([
  ...SOCIAL_NETWORKS.map((n) => [socialPartition(n), SOCIAL_SITES[n]] as const),
  ...INSPIRATION_IDS.map((id) => [inspirationPartition(id), INSPIRATION_SITES[id]] as const),
]);
type Site = NonNullable<ReturnType<typeof SITES.get>>;
const sessions = new Map<string, Session>();

/** The sites turn away browsers they do not know, so only Chromium's own part of the name is sent. */
const plainAgent = (ses: Session) => ses.getUserAgent().replace(/ (?!Mozilla|AppleWebKit|Chrome|Safari|Version)[\w.-]+\/[\d.]+(?= |$)/g, '');

export function siteSession(partition: string): Session {
  let ses = sessions.get(partition);
  if (!ses) {
    ses = session.fromPartition(partition);
    ses.setUserAgent(plainAgent(ses));
    ses.setPermissionCheckHandler((_contents, permission) => ALLOWED.has(permission));
    ses.setPermissionRequestHandler((_contents, permission, callback) => callback(ALLOWED.has(permission)));
    ses.on('will-download', (event) => event.preventDefault());
    sessions.set(partition, ses);
  }
  return ses;
}

/** Reads an address the way the site's own page in the app would, sign-in included. */
export const readFromSite = (id: InspirationId, url: string): Promise<Response> => siteSession(inspirationPartition(id)).fetch(url, { signal: AbortSignal.timeout(60_000) });

/**
 * A page to look at for Home › Tools: the site open in the window, by its id, or any https address the owner typed,
 * which is opened out of sight in a session that is thrown away.
 */
let opened = 0;
export async function withPage<T>(page: { readonly guest?: number; readonly url?: string; /** Opened the way a phone would. */ readonly phone?: boolean }, use: (contents: WebContents) => Promise<T>): Promise<T> {
  if (page.guest !== undefined) {
    const guest = webContents.fromId(page.guest);
    if (!guest || guest.getType() !== 'webview' || ![...sessions.values()].includes(guest.session)) throw new Error('That page is not open any more.');
    return use(guest);
  }
  const typed = (page.url ?? '').trim();
  const url = URL.canParse(typed) ? new URL(typed) : URL.canParse(`https://${typed}`) ? new URL(`https://${typed}`) : null;
  if (!url || url.protocol !== 'https:' || !url.hostname.includes('.')) throw new Error('Enter a web address like linear.app.');
  const ses = session.fromPartition(`skimpcode-look-${opened += 1}`, { cache: false });
  ses.setUserAgent(page.phone ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1' : plainAgent(ses));
  ses.setPermissionCheckHandler(() => false);
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.on('will-download', (event) => event.preventDefault());
  const win = new BrowserWindow({ show: false, useContentSize: true, width: page.phone ? 390 : 1440, height: page.phone ? 844 : 900, webPreferences: { ...GUEST, session: ses, backgroundThrottling: false } });
  win.webContents.setAudioMuted(true);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, to) => { if (!to.startsWith('https://')) event.preventDefault(); });
  try {
    // Before the first page is in, this call crashes the whole app.
    if (page.phone) win.webContents.on('did-navigate', () => win.webContents.enableDeviceEmulation({ screenPosition: 'mobile', screenSize: { width: 390, height: 844 }, viewSize: { width: 390, height: 844 }, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 0, scale: 1 }));
    let failed = '';
    win.webContents.on('did-fail-load', (_e, code, why, _url, main) => { if (main && code !== -3) failed = why; });
    // Some pages never finish loading; what is there after a while is enough.
    await Promise.race([win.loadURL(url.href).catch(() => undefined), new Promise((done) => setTimeout(done, 15_000))]);
    if (failed) throw new Error(`${url.hostname} did not open.`);
    // Most people's scrollbars are hidden until they scroll.
    await win.webContents.insertCSS('* { scrollbar-width: none !important; }').catch(() => undefined);
    // Fonts, pictures and entrance animations.
    await new Promise((done) => setTimeout(done, 2_500));
    return await use(win.webContents);
  } finally { if (!win.isDestroyed()) win.destroy(); }
}

function guardGuest({ hosts }: Site, contents: WebContents): void {
  contents.setWindowOpenHandler(({ url }) => {
    const to = siteDestination(hosts, url);
    if (to === 'sign-in') {
      return { action: 'allow', overrideBrowserWindowOptions: { width: 520, height: 680, autoHideMenuBar: true, title: 'Sign in', webPreferences: GUEST } };
    }
    if (to === 'widget') void contents.loadURL(url).catch(() => undefined);
    if (to === 'browser') void shell.openExternal(url);
    return { action: 'deny' };
  });
  contents.on('did-create-window', (popup) => {
    popup.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    popup.webContents.on('will-navigate', (event, url) => { if (!url.startsWith('https://')) event.preventDefault(); });
  });
  contents.on('will-navigate', (event, url) => {
    const to = siteDestination(hosts, url);
    if (to === 'widget' || to === 'sign-in') return;
    event.preventDefault();
    if (to === 'browser') void shell.openExternal(url);
  });
}

/** Signed in: the feed. Signed out: the sign-in page, which the site itself follows with the feed. */
async function start({ home, login, cookie }: Site, contents: WebContents): Promise<void> {
  const signedIn = !cookie || !login || await contents.session.cookies.get({ url: home, name: cookie }).then((found) => found.length > 0, () => false);
  if (!contents.isDestroyed()) await contents.loadURL(signedIn ? home : login!);
}

export function hostSocialSites(win: BrowserWindow): void {
  win.webContents.on('will-attach-webview', (event, prefs, params) => {
    if (isMailPartition(params.partition)) return; // delegated to hostMailSites
    if (!SITES.has(params.partition ?? '') || params.src !== 'about:blank') return event.preventDefault();
    siteSession(params.partition!);
    delete prefs.preload;
    Object.assign(prefs, GUEST);
  });
  win.webContents.on('did-attach-webview', (_event, contents) => {
    const site = [...sessions].find(([, ses]) => ses === contents.session)?.[0];
    if (!site) {
      const isMailSes = MAIL_WEB_PROVIDERS.some((p) => session.fromPartition(mailPartition(p)) === contents.session);
      if (isMailSes) return; // hosted and guarded by hostMailSites
      return contents.close();
    }
    guardGuest(SITES.get(site)!, contents);
    // A failed load shows in the widget, which hears did-fail-load itself.
    void start(SITES.get(site)!, contents).catch(() => undefined);
  });
}
