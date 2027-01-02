/**
 * Studio Home's public feeds and pinned apps, main side (shared/feeds/public-feeds.ts).
 * Feeds: each read cached and bounded in time and size; a link leaves the app only if a feed served it this session.
 * Apps: paths the owner picked in the native dialog, kept in <stateDir>/pinned-apps.json; the renderer sends only a pin
 * id, never a path. Icons are read with plutil/sips in child processes (as Morf's electron/mac-app-icon.ts), because
 * Electron's own icon call can take the main process down for some bundles.
 */
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, extname, isAbsolute, join } from 'node:path';
import { readSaved, writeSaved } from '../../shared/saved-data.mjs';
import { promisify } from 'node:util';
import {
  CRYPTO_URL,
  MAX_PINNED_APPS,
  PUBLIC_FEED_HOME,
  IMMUNEFI_URL,
  STOCK_SYMBOLS,
  feedUrls,
  isPublicFeedId,
  pageImage,
  publicImageUrl,
  parseCoinGecko,
  parseDevpost,
  parseDiodb,
  parseHnStories,
  parseHnVideos,
  parseRecentImmunefi,
  parseYahoo,
  yahooUrl,
  type PinnedApp,
  type PublicFeedId,
  type PublicFeedRead,
  type PublicItem,
} from '../../shared/feeds/public-feeds.js';

import { BRIEFING_SOURCES, MAX_INTERESTS, briefingPrompt, gather, parseEntries, readBriefing, type Briefing } from '../../shared/feeds/briefing.js';
import { LAUNCHES_URL, PLUGIN_URLS, SKILLS_TRENDING_URL, TRENDING_URL, filterRecent24h, parseLaunches, parsePlugins, parseSkills24h, parseTrending } from '../../shared/feeds/latest-feeds.js';

const exec = promisify(execFile);
const TTL: Readonly<Record<PublicFeedId, number>> = { hackertube: 30 * 60_000, news: 5 * 60_000, 'ai-news': 15 * 60_000, hackathons: 15 * 60_000, bounties: 60 * 60_000, markets: 60_000, immunefi: 15 * 60_000, repos: 15 * 60_000, skills: 15 * 60_000, plugins: 15 * 60_000, launches: 10 * 60_000 };
const TIMEOUT_MS = 10_000;
const MAX_BYTES = 3_000_000;
const MAX_THUMB_BYTES = 250_000;
/** Stories that get a picture, and the most of a page or picture main reads for one. */
const PICTURES = 15;
const PICTURED: readonly PublicFeedId[] = ['news', 'ai-news', 'hackathons', 'immunefi', 'repos', 'skills', 'plugins', 'launches'];
/** Immunefi sends its whole program text, about 6.5 MB. */
const MAX_IMMUNEFI_BYTES = 20_000_000;
const MAX_PAGE_BYTES = 600_000;
const MAX_PICTURE_BYTES = 6_000_000;
const MAX_PICTURES_KEPT = 400;
/** The front page's lead picture is shown large, on a sharp screen. */
const COVER_WIDTH = 1200;
const PICTURE_TIMEOUT_MS = 6_000;
const HEADERS = { 'user-agent': 'SkimpCode/1.0', accept: 'application/json, text/plain' };

export interface PublicFeedsDeps {
  readonly stateDir: string;
  readonly openExternal: (url: string) => Promise<void> | void;
  /** Native picker for .app bundles; resolves to the chosen paths ([] when cancelled). */
  readonly pickApps: (event: Electron.IpcMainInvokeEvent) => Promise<string[]>;
  readonly openPath: (path: string) => Promise<string>;
  /** A small JPEG data: URL of an image (Electron's nativeImage in the app), or '' when it cannot be read. */
  readonly shrink?: (bytes: Buffer, width?: number) => string;
  readonly fetch?: typeof fetch;
  /** One question to the person's own signed-in agent (askSignedInAgent). */
  readonly ask?: <T>(prompt: string, accept: (text: string) => T | null) => Promise<T>;
}

export function createPublicFeedsHost(deps: PublicFeedsDeps) {
  const cache = new Map<PublicFeedId, { at: number; items: readonly PublicItem[] }>();
  const served = new Set<string>(Object.values(PUBLIC_FEED_HOME));
  const get = deps.fetch ?? fetch;

  const body = async (url: string, max = MAX_BYTES, headers: Record<string, string> = HEADERS): Promise<string> => {
    const res = await get(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    if (text.length > max) throw new Error('response too large');
    return text;
  };
  const thumb = async (url: string | undefined): Promise<string> => {
    if (!url || !/^https:\/\/i\.ytimg\.com\/vi\/[\w-]{11}\/mqdefault\.jpg$/.test(url)) return '';
    try {
      const res = await get(url, { headers: { 'user-agent': HEADERS['user-agent'] }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok || !(res.headers.get('content-type') ?? '').startsWith('image/jpeg')) return '';
      const bytes = Buffer.from(await res.arrayBuffer());
      return bytes.length && bytes.length <= MAX_THUMB_BYTES ? `data:image/jpeg;base64,${bytes.toString('base64')}` : '';
    } catch {
      return '';
    }
  };

  /* ---------- story pictures: read in the background, so a feed shows at once and its pictures follow ---------- */
  // Keyed by the story page (its share picture) or the picture itself; '' remembers that there is none.
  const pictures = new Map<string, string>();
  const reading = new Set<string>();
  /** At most `max` bytes of a response: a page's head, or a picture. */
  const capped = async (res: Response, max: number): Promise<Buffer | null> => {
    const reader = res.body?.getReader();
    if (!reader) return null;
    const parts: Uint8Array[] = [];
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      n += value.length;
      if (n >= max) { void reader.cancel(); break; }
    }
    return Buffer.concat(parts);
  };
  /** A GET that follows at most four redirects, each to a public host by name (a story link cannot lead main to this network). */
  const publicGet = async (url: string, accept: string): Promise<Response | null> => {
    let at: string | null = url;
    const signal = AbortSignal.timeout(PICTURE_TIMEOUT_MS);
    for (let hop = 0; hop < 5 && at; hop++) {
      const res: Response = await get(at, { headers: { 'user-agent': 'Mozilla/5.0 (Macintosh) SkimpCode/1.0', accept }, redirect: 'manual', signal });
      if (res.status === 429 || res.status >= 500) throw new Error(`${res.status} from ${at}`);
      if (res.status < 300 || res.status >= 400) return res;
      const next = res.headers.get('location');
      at = next ? publicImageUrl(new URL(next, at).toString()) : null;
    }
    return null;
  };
  const picture = async (url: string, width?: number): Promise<string> => {
    const res = await publicGet(url, 'image/*');
    if (!res) return '';
    const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    if (!res.ok || !/^image\/(jpeg|png|webp|gif)$/.test(type)) return '';
    const bytes = await capped(res, MAX_PICTURE_BYTES);
    if (!bytes?.length || bytes.length >= MAX_PICTURE_BYTES) return '';
    const small = deps.shrink?.(bytes, width) ?? '';
    return small || (bytes.length <= MAX_THUMB_BYTES ? `data:${type};base64,${bytes.toString('base64')}` : '');
  };
  const sharePicture = async (page: string): Promise<string> => {
    const res = await publicGet(page, 'text/html');
    if (!res?.ok || !/html/i.test(res.headers.get('content-type') ?? '')) return '';
    const html = (await capped(res, MAX_PAGE_BYTES))?.toString('utf8') ?? '';
    const found = pageImage(html, res.url || page);
    return found ? picture(found) : '';
  };
  /** The picture a repository's owner chose. GitHub draws a white card for the rest, which only repeats the name. */
  const coverPicture = async (page: string): Promise<string> => {
    const res = await publicGet(page, 'text/html');
    if (!res?.ok) return '';
    const found = pageImage((await capped(res, MAX_PAGE_BYTES))?.toString('utf8') ?? '', page);
    return found && new URL(found).hostname !== 'opengraph.githubassets.com' ? picture(found, COVER_WIDTH) : '';
  };
  /** A launch's card names its pictures in the page's own data. */
  const launchPicture = async (card: string): Promise<string> => {
    const res = await publicGet(card, 'text/html');
    if (!res?.ok) return '';
    const state = /initialState = '([\w+/=]+)'/.exec((await capped(res, MAX_PAGE_BYTES))?.toString('utf8') ?? '')?.[1];
    if (!state) return '';
    const media = (JSON.parse(Buffer.from(state, 'base64').toString('utf8')) as { post?: { media?: { image_uuid?: unknown }[] } }).post?.media ?? [];
    const file = media.map((m) => String(m?.image_uuid)).find((name) => /^(?:[\w-]+\/)?[\w-]+\.(?:png|jpe?g|webp|gif)$/i.test(name));
    return file ? picture(`https://ph-files.imgix.net/${file}?fm=jpg&w=480&h=270&fit=crop`) : '';
  };
  const fill = (key: string, job: () => Promise<string>) => {
    if (pictures.has(key) || reading.has(key)) return;
    reading.add(key);
    // Kept until the app restarts, so a busy or slow page gets a second try before its story goes without.
    void job().catch(() => new Promise((r) => setTimeout(r, 1500)).then(job)).catch(() => '').then((v) => {
      pictures.set(key, v);
      while (pictures.size > MAX_PICTURES_KEPT) pictures.delete(pictures.keys().next().value!);
    }).finally(() => reading.delete(key));
  };
  /** The feed's first stories with the pictures read so far; starts reading the rest. */
  const withPictures = (id: PublicFeedId, items: readonly PublicItem[]): { items: readonly PublicItem[]; pending: boolean } => {
    if (!PICTURED.includes(id)) return { items, pending: false };
    let pending = false;
    const lead = id === 'repos' ? items[0] : undefined;
    const cover = lead && `cover ${lead.url}`;
    if (cover && !pictures.has(cover)) { fill(cover, () => coverPicture(lead.url)); pending = true; }
    const shown = items.map((item, i) => {
      // Hacker News names no picture, so it comes from the page. The others give one, or go without.
      const fromPage = !item.image && ['news', 'ai-news'].includes(id);
      const key = fromPage ? (item.url !== item.discuss ? publicImageUrl(item.url) : null) : publicImageUrl(item.image);
      const { image: _raw, ...rest } = item;
      if (!key || i >= PICTURES) return rest;
      if (!pictures.has(key)) {
        fill(key, () => (fromPage ? sharePicture(key) : id === 'launches' ? launchPicture(key) : picture(key)));
        pending = true;
        return rest;
      }
      const image = pictures.get(key);
      return image ? { ...rest, image } : rest;
    });
    const wide = cover && pictures.get(cover);
    return { items: wide ? [{ ...shown[0]!, thumb: wide }, ...shown.slice(1)] : shown, pending };
  };

  const load = async (id: PublicFeedId): Promise<readonly PublicItem[]> => {
    if (id === 'markets') {
      const [crypto, ...stocks] = await Promise.all([
        body(CRYPTO_URL).then((b) => parseCoinGecko(JSON.parse(b))).catch(() => [] as PublicItem[]),
        ...STOCK_SYMBOLS.map((s) => body(yahooUrl(s)).then((b) => parseYahoo(JSON.parse(b), s)).catch(() => null)),
      ]);
      return [...(stocks as (PublicItem | null)[]).filter((q): q is PublicItem => q !== null), ...(crypto as PublicItem[])];
    }
    // These answer something that looks like a browser.
    const page = (url: string) => body(url, MAX_BYTES, { 'user-agent': 'Mozilla/5.0 (Macintosh) SkimpCode/1.0', accept: 'text/html, application/xml, application/json' });
    if (id === 'repos') return parseTrending(await page(TRENDING_URL));
    if (id === 'skills') return parseSkills24h(await page(SKILLS_TRENDING_URL));
    if (id === 'launches') return filterRecent24h(parseLaunches(await page(LAUNCHES_URL)));
    if (id === 'plugins') { const [installs, market] = await Promise.all(PLUGIN_URLS.map(page)); return parsePlugins(JSON.parse(installs!), JSON.parse(market!)); }
    if (id === 'immunefi') return parseRecentImmunefi(JSON.parse(await body(IMMUNEFI_URL, MAX_IMMUNEFI_BYTES)));
    const json: unknown = JSON.parse(await body(feedUrls(id, Date.now() / 1000)));
    if (id === 'hackertube') {
      const videos = parseHnVideos(json);
      return Promise.all(videos.map(async (v, i) => ({ ...v, thumb: i < 24 ? await thumb(v.thumb) : '' })));
    }
    return id === 'hackathons' ? parseDevpost(json) : id === 'bounties' ? parseDiodb(json) : parseHnStories(json);
  };

  const read = async (id: unknown, force: unknown): Promise<PublicFeedRead> => {
    if (!isPublicFeedId(id)) return { ok: false, message: 'Unknown feed.' };
    const hit = cache.get(id);
    if (hit && force !== true && Date.now() - hit.at < TTL[id]) return { ok: true, at: hit.at, ...withPictures(id, hit.items) };
    try {
      const items = await load(id);
      if (!items.length) throw new Error('empty');
      const at = Date.now();
      cache.set(id, { at, items });
      for (const i of items) { served.add(i.url); if (i.discuss) served.add(i.discuss); }
      return { ok: true, at, ...withPictures(id, items) };
    } catch {
      // A stale read beats an empty widget.
      return hit ? { ok: true, at: hit.at, ...withPictures(id, hit.items) } : { ok: false, message: 'This feed could not be reached. It will try again shortly.' };
    }
  };

  /* ---------- the daily briefing: read when asked, written only when the person says so (it uses their agent's plan) ---------- */
  const briefingFile = join(deps.stateDir, 'briefing.json');
  const isBriefing = (v: unknown): v is Briefing => Array.isArray((v as Briefing | null)?.stories);
  const briefing = (): Briefing => {
    const kept = readSaved<Briefing>(briefingFile, 'briefing', isBriefing) ?? { interests: '', at: null, read: 0, stories: [] };
    for (const s of kept.stories) served.add(s.url);
    return kept;
  };
  let writing: Promise<Briefing> | null = null;
  const writeBriefing = async (raw: unknown): Promise<Briefing> => {
    const interests = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, MAX_INTERESTS) : '';
    const [news, ...feeds] = await Promise.all([
      load('news').then((items) => items.flatMap((i) => (i.at ? [{ title: i.title, url: i.url, source: 'Hacker News', at: i.at, text: '' }] : [])), () => []),
      ...BRIEFING_SOURCES.map(([name, url]) => body(url, MAX_BYTES, { 'user-agent': HEADERS['user-agent'], accept: 'application/rss+xml, application/atom+xml, application/xml' }).then((xml) => parseEntries(xml, name), () => [])),
    ]);
    const stories = gather([...feeds, news], Date.now());
    if (!stories.length) throw new Error('The news sources could not be reached. Check your connection and try again.');
    if (!deps.ask) throw new Error('Sign in to Claude Code or Codex first.');
    const chosen = await deps.ask(briefingPrompt(stories, interests), (answer) => readBriefing(answer, stories));
    writeSaved(briefingFile, { interests, at: Date.now(), read: stories.length, stories: chosen });
    return briefing();
  };

  /* ---------- pinned apps ---------- */
  const file = join(deps.stateDir, 'pinned-apps.json');
  const launchable = (p: unknown): p is string => typeof p === 'string' && isAbsolute(p) && extname(p).toLowerCase() === '.app';
  const pinId = (p: string) => createHash('sha256').update(p).digest('hex').slice(0, 16);
  const appName = (p: string) => basename(p, extname(p)).trim() || basename(p);
  const readPins = (): string[] => {
    const raw = readSaved<unknown[]>(file, 'pinned apps', Array.isArray) ?? [];
    return [...new Set(raw.filter(launchable))].slice(0, MAX_PINNED_APPS);
  };
  const writePins = (paths: readonly string[]) => writeSaved(file, paths);
  const icons = new Map<string, string | null>();
  const icon = async (appPath: string): Promise<string | null> => {
    if (icons.has(appPath)) return icons.get(appPath)!;
    let out: string | null = null;
    const plist = join(appPath, 'Contents', 'Info.plist');
    if (process.platform === 'darwin' && existsSync(plist)) {
      let icns: string | null = null;
      for (const key of ['CFBundleIconFile', 'CFBundleIconName']) {
        const name = await exec('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plist], { timeout: 5_000 }).then((r) => r.stdout.trim(), () => '');
        if (!name || name.includes('/') || name === '..') continue;
        const candidate = join(appPath, 'Contents', 'Resources', /\.icns$/i.test(name) ? name : `${name}.icns`);
        if (existsSync(candidate)) { icns = candidate; break; }
      }
      if (icns) {
        const dir = mkdtempSync(join(tmpdir(), 'skimp-icon-'));
        try {
          const png = join(dir, 'icon.png');
          await exec('/usr/bin/sips', ['-s', 'format', 'png', '-Z', '128', icns, '--out', png], { timeout: 5_000 });
          const bytes = readFileSync(png);
          out = bytes.length ? `data:image/png;base64,${bytes.toString('base64')}` : null;
        } catch {
          out = null;
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }
    }
    icons.set(appPath, out);
    return out;
  };
  const view = (paths: readonly string[]): Promise<PinnedApp[]> => Promise.all(paths.map(async (p) => ({ id: pinId(p), name: appName(p), icon: await icon(p) })));
  const pathOf = (id: unknown): string => {
    const p = readPins().find((x) => pinId(x) === id);
    if (!p) throw new Error('That app is not pinned.');
    return p;
  };

  const handlers: Record<string, (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown> = {
    publicFeed: (_e, id, force) => read(id, force),
    briefing: async () => briefing(),
    briefingWrite: (_e, interests) => (writing ??= writeBriefing(interests).finally(() => { writing = null; })),
    publicFeedOpen: async (_e, url) => {
      if (typeof url !== 'string' || !served.has(url)) throw new Error('Refusing a link no feed served.');
      await deps.openExternal(url);
    },
    appsList: () => view(readPins()),
    appsAdd: async (event) => {
      const current = readPins();
      const picked = (await deps.pickApps(event)).filter((p) => launchable(p) && existsSync(p));
      const next = [...new Set([...current, ...picked])].slice(0, MAX_PINNED_APPS);
      if (next.length !== current.length) writePins(next);
      return view(next);
    },
    appsRemove: (_e, id) => {
      const next = readPins().filter((p) => pinId(p) !== id);
      writePins(next);
      return view(next);
    },
    appsOpen: async (_e, id) => {
      const p = pathOf(id);
      if (!existsSync(p)) throw new Error(`${appName(p)} is no longer on this computer.`);
      const error = await deps.openPath(p);
      if (error) throw new Error(`${appName(p)} did not open (${error}).`);
    },
  };
  /** A page's share picture as a data: image ('' when it has none), read once and kept: for Morf's News card (home-feeds.ts). */
  const pagePicture = async (page: string): Promise<string> => {
    const key = publicImageUrl(page);
    if (!key) return '';
    if (pictures.has(key)) return pictures.get(key)!;
    const image = await sharePicture(key).catch(() => '');
    pictures.set(key, image);
    return image;
  };
  return { handlers, pagePicture };
}
