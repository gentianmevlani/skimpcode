/**
 * Main's side of Home › Social's Pulse strip and Drop Zone (shared/social-pulse.ts).
 *
 * Pulse keeps one hidden page per signed-in site, on the same session as that site's tab, and reads its unread items.
 * The tab the owner is looking at is never moved to read something. Nothing read here is sent anywhere or written to
 * disk; only the ids of handled items are kept. Staging writes in a site's own box, and a person presses send.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BrowserWindow, webContents, type Session, type WebContents } from 'electron';
import { SOCIAL_SITES } from '../../shared/feeds/social-sites.js';
import {
  cleanItems, isDropNetwork, isMailSource, mergeRead, order, PICTURE_MAX, PICTURE_TYPES, pulseDestination, pulsePartition, PULSE_SOURCES, stageProblem, stageUrl,
  type Picture, type PulseItem, type PulseSource, type PulseState, type PulseView, type StageResult,
} from '../../shared/social-pulse.js';
import type { SocialDraft } from '../../shared/social-write.js';
import { getMailSiteSession, isMailSiteSignedIn } from './mail-sites.js';
import { attachPicture, pageBox, pageCode, readPage, type BoxAsk, type BoxRead, type PageRead } from './social-page.js';
import { siteSession } from './social-sites.js';

const WORLD = 992;
const TICK = 20_000;
/** X, Reddit and Facebook do not add new items to an open list by themselves. */
const RELOAD = 5 * 60_000;
const GIVE_UP = 60_000;
const SIGNED_OUT_WAIT = 60_000;
const GUEST = { sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webSecurity: true, webviewTag: false, backgroundThrottling: false } as const;

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const run = <T>(page: WebContents, code: string) => page.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]) as Promise<T>;
const sessionOf = (s: PulseSource): Session => (isMailSource(s) ? getMailSiteSession(s) : siteSession(pulsePartition(s)));

async function signedIn(s: PulseSource): Promise<boolean> {
  if (s === 'gmail') return isMailSiteSignedIn(s);
  const cookies = sessionOf(s).cookies;
  const name = isMailSource(s) ? null : SOCIAL_SITES[s].cookie;
  // Discord and Outlook have no one cookie to go by: a site the owner has opened is tried, and its page says which it is.
  return (await cookies.get(name && !isMailSource(s) ? { url: SOCIAL_SITES[s].home, name } : {}).catch(() => [])).length > 0;
}

/** The page each site lists its unread items on. None of these opens a conversation, so nobody is told a message was read. */
async function listPage(s: PulseSource): Promise<string> {
  // A personal Outlook account lives on its own address.
  if (s === 'outlook') return (await sessionOf(s).cookies.get({ domain: 'outlook.live.com' }).catch(() => [])).length ? 'https://outlook.live.com/mail/0/' : 'https://outlook.office.com/mail/';
  return {
    x: 'https://x.com/notifications/mentions', reddit: 'https://www.reddit.com/notifications', facebook: 'https://www.facebook.com/notifications',
    discord: 'https://discord.com/channels/@me', gmail: 'https://mail.google.com/mail/u/0/#inbox',
  }[s];
}

interface Watch { win: BrowserWindow | null; loaded: number; next: number }

export function createSocialPulse(deps: { readonly stateDir: string; changed(view: PulseView): void }) {
  const file = join(deps.stateDir, 'social-pulse.json');
  let done = new Set<string>();
  try { const kept = JSON.parse(readFileSync(file, 'utf8')) as { done?: unknown }; done = new Set((Array.isArray(kept.done) ? kept.done : []).filter((v): v is string => typeof v === 'string')); } catch { /* Nothing handled yet. */ }
  const keep = () => { try { writeFileSync(file, JSON.stringify({ done: [...done].slice(-2000) }), { mode: 0o600 }); } catch { /* Kept until the app closes. */ } };

  let items: PulseItem[] = [];
  const states = Object.fromEntries(PULSE_SOURCES.map((s) => [s, 'off'])) as Record<PulseSource, PulseState>;
  const watches = new Map<PulseSource, Watch>();
  let timer: NodeJS.Timeout | null = null, busy = false, last = '';

  const view = (): PulseView => ({ items, sources: { ...states } });
  const tell = () => { const v = view(), now = JSON.stringify(v); if (now !== last) { last = now; deps.changed(v); } };
  const close = (w: Watch) => { if (w.win && !w.win.isDestroyed()) w.win.destroy(); w.win = null; };
  const off = (s: PulseSource) => { states[s] = 'off'; items = items.filter((i) => i.source !== s); };

  async function open(s: PulseSource, w: Watch): Promise<void> {
    const win = new BrowserWindow({ show: false, width: 1280, height: 900, skipTaskbar: true, webPreferences: { ...GUEST, session: sessionOf(s) } });
    w.win = win;
    win.webContents.setAudioMuted(true);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event, url) => { if (!['widget', 'sign-in'].includes(pulseDestination(s, url))) event.preventDefault(); });
    win.webContents.on('render-process-gone', () => close(w));
    // A page may ask "leave this page?" when it is reloaded; nobody is there to answer.
    win.webContents.on('will-prevent-unload', (event) => event.preventDefault());
    w.loaded = Date.now();
    void win.loadURL(await listPage(s)).catch(() => undefined);
  }

  async function check(s: PulseSource): Promise<void> {
    const w = watches.get(s) ?? { win: null, loaded: 0, next: 0 };
    watches.set(s, w);
    const now = Date.now();
    if (now < w.next) return;
    if (!await signedIn(s)) { close(w); off(s); return; }
    if (!timer) return;
    if (!w.win || w.win.isDestroyed()) {
      if (states[s] === 'off') states[s] = 'reading';
      await open(s, w);
      return;
    }
    const page = w.win.webContents;
    const read = await Promise.race([run<PageRead>(page, pageCode(readPage, s)), wait(10_000).then(() => null)]).catch(() => null);
    if (!timer) return;
    if (read?.state === 'signed-out') { close(w); off(s); w.next = now + SIGNED_OUT_WAIT; return; }
    if (read?.state === 'ok') {
      const fresh = cleanItems(s, read.items, now), ids = new Set(fresh.map((i) => i.id));
      // A handled count or unread item that left the page was read there. If it comes back, it is new again.
      const back = [...done].filter((id) => id.startsWith(`${s}:`) && !ids.has(id) && (isMailSource(s) || s === 'discord' || id.includes(':chats:')));
      for (const id of back) done.delete(id);
      if (back.length) keep();
      items = mergeRead(items, s, fresh, done, now);
      states[s] = 'ok';
    } else if (now - w.loaded > GIVE_UP) states[s] = 'unreadable';
    const stale = states[s] === 'unreadable' || s === 'x' || s === 'reddit' || s === 'facebook';
    if (stale && now - w.loaded > RELOAD) { w.loaded = now; page.reload(); }
  }

  async function tick(): Promise<void> {
    if (busy) return;
    busy = true;
    // One site at a time, so six pages never open at once.
    try { for (const s of PULSE_SOURCES) { if (!timer) break; const before = watches.get(s)?.win; await check(s).catch(() => undefined); tell(); if (watches.get(s)?.win !== before) await wait(1_500); } } finally { busy = false; }
  }
  const start = () => { if (!timer) { timer = setInterval(() => void tick(), TICK); timer.unref(); } void tick(); };
  const stop = () => {
    if (timer) clearInterval(timer);
    timer = null;
    for (const w of watches.values()) close(w);
    watches.clear();
    for (const s of PULSE_SOURCES) off(s);
    tell();
  };

  /** The site open in the window, and only the site that was asked for. */
  const guestOf = (id: unknown, s: PulseSource): WebContents => {
    const guest = typeof id === 'number' ? webContents.fromId(id) : undefined;
    if (!guest || guest.getType() !== 'webview' || guest.session !== sessionOf(s)) throw new Error('That site is not open any more.');
    return guest;
  };
  const load = (page: WebContents, url: string) => Promise.race([page.loadURL(url).catch(() => undefined), wait(15_000)]);
  const signIn = (page: WebContents) => /^\/(login|i\/flow\/login|accounts\/login)/.test(new URL(page.getURL() || 'about:blank').pathname) || /^(accounts\.google|login\.)/.test(new URL(page.getURL() || 'about:blank').hostname);
  const bare = (t: string) => t.replace(/[^\p{L}\p{N}]/gu, '');
  const holds = (box: string, text: string) => { const b = bare(box), t = bare(text); return t ? b.includes(t.slice(0, 60)) && b.includes(t.slice(-20)) : box.length > 0; };

  /** Puts text in the site's own box, and says so only once the box really holds it. */
  async function write(page: WebContents, ask: Omit<BoxAsk, 'act'>, text: string, prefilled: boolean): Promise<StageResult> {
    const box = (act: BoxAsk['act']) => run<BoxRead>(page, pageCode(pageBox, { ...ask, act })).catch((): BoxRead => ({ found: false, opened: false, text: '' }));
    const until = Date.now() + 12_000;
    let read = await box('open'), opened = read.opened, pressed = Date.now();
    while (!read.found && Date.now() < until) {
      await wait(400);
      if (signIn(page)) return 'signed-out';
      const again = !opened || Date.now() - pressed > 4_000;
      read = await box(again ? 'open' : 'read');
      if (read.opened) { opened = true; pressed = Date.now(); }
    }
    if (!read.found) return 'no-box';
    // A page given the text in its address fills its own box a moment later.
    for (let i = 0; prefilled && !read.text && i < 8; i += 1) { await wait(400); read = await box('read'); }
    if (holds(read.text, text)) return 'staged';
    // Only a box Pulse opened itself may hold something, such as a mail signature.
    if (read.text && !opened) return 'not-empty';
    page.focus();
    await box('focus');
    await page.insertText(text);
    for (let i = 0; i < 6; i += 1) { await wait(250); if (holds((await box('read')).text, text)) return 'staged'; }
    return 'no-box';
  }

  async function stage(p: Record<string, unknown>): Promise<StageResult> {
    const network = p.network;
    if (!isDropNetwork(network)) throw new Error('Pick a site.');
    const page = guestOf(p.guest, network);
    const d = (p.draft ?? {}) as Record<string, unknown>;
    const draft: SocialDraft = { text: typeof d.text === 'string' ? d.text.trim() : '', ...(typeof d.title === 'string' ? { title: d.title.trim() } : {}) };
    const raw = p.picture as Picture | null | undefined;
    const picture = raw && (PICTURE_TYPES as readonly string[]).includes(raw.type) && typeof raw.data === 'string' && raw.data.length < PICTURE_MAX * 1.4 ? { name: String(raw.name || 'picture').slice(0, 120), type: raw.type, data: raw.data } : null;
    if (raw && !picture) throw new Error('Use a PNG, JPEG, GIF or WebP under 8 MB.');
    const problem = stageProblem(network, draft, Boolean(picture));
    if (problem) throw new Error(problem);

    const url = stageUrl(network, draft, Boolean(picture));
    if (url) await load(page, url);
    if (signIn(page)) return 'signed-out';
    if (network === 'reddit') {
      const title = await write(page, { source: network, mode: 'title' }, draft.title!, true);
      if (title !== 'staged') return title;
    }
    // Reddit's picture posts take a title and no text.
    if (draft.text && !(network === 'reddit' && picture)) {
      const text = await write(page, { source: network, mode: 'post' }, draft.text, Boolean(url) && network !== 'facebook');
      if (text !== 'staged') return text;
    } else if (network === 'facebook') await run(page, pageCode(pageBox, { source: network, mode: 'post', act: 'open' })).catch(() => undefined);
    if (!picture) return 'staged';
    for (let i = 0; i < 10; i += 1) {
      if (await run<boolean>(page, pageCode(attachPicture, picture)).catch(() => false)) return 'staged';
      await wait(500);
    }
    return 'no-picture';
  }

  const askFor = (i: PulseItem): Omit<BoxAsk, 'act'> => ({ source: i.source, mode: 'reply', ...(i.source === 'reddit' ? { comment: i.id.slice('reddit:'.length) } : {}) });
  const itemOf = (id: unknown): PulseItem => {
    const found = replying.get(String(id)) ?? items.find((i) => i.id === id);
    if (!found) throw new Error('That message is gone from Pulse.');
    return found;
  };
  /** Opening an item can mark it read on the site, which takes it off the strip while its reply is still being written. */
  const replying = new Map<string, PulseItem>();

  async function reply(p: Record<string, unknown>): Promise<StageResult> {
    const item = itemOf(p.id), text = typeof p.text === 'string' ? p.text.trim().slice(0, 5_000) : '';
    if (!text) throw new Error('Write a reply first.');
    const page = guestOf(p.guest, item.source);
    replying.set(item.id, item);
    await load(page, item.url);
    const result = signIn(page) ? 'signed-out' : item.canReply ? await write(page, askFor(item), text, false) : 'no-box';
    if (result !== 'staged') replying.delete(item.id);
    return result;
  }

  /** True once the box that held a reply is empty again on the same page. */
  async function sent(p: Record<string, unknown>): Promise<boolean> {
    const item = itemOf(p.id), page = guestOf(p.guest, item.source), at = page.getURL();
    let had = false;
    try {
      for (const until = Date.now() + 10 * 60_000; Date.now() < until; await wait(1_000)) {
        if (page.isDestroyed() || page.getURL() !== at) return false;
        const box = await run<BoxRead>(page, pageCode(pageBox, { ...askFor(item), act: 'read' })).catch(() => null);
        if (!box) return false;
        if (box.text) had = true;
        else if (had) return true;
      }
      return false;
    } finally { replying.delete(item.id); }
  }

  return {
    stop,
    async handle(op: unknown, payload: unknown): Promise<unknown> {
      const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
      switch (op) {
        case 'start': start(); return view();
        case 'stop': stop(); return view();
        case 'done': {
          for (const id of Array.isArray(p.ids) ? p.ids : []) if (typeof id === 'string' && items.some((i) => i.id === id)) done.add(id);
          items = order(items.filter((i) => !done.has(i.id)));
          keep(); tell();
          return view();
        }
        case 'stage': return stage(p);
        case 'reply': return reply(p);
        case 'sent': return sent(p);
        default: throw new Error('Unknown Pulse request.');
      }
    },
  };
}
