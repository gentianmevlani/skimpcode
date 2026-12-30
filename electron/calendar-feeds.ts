/**
 * Calendar feeds (main half). The owner pastes an iCal address; it is encrypted with the OS keychain
 * (the address of a private Google feed is a credential) and only ever read here. The renderer gets
 * the feed's label and host, and event titles and times.
 *
 * Fetching is careful: https only, never a private or loopback address, redirects re-checked, a size
 * cap and a time cap. Nothing is stored unless it parses as a calendar.
 */
import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { readSaved, writeSaved } from '../shared/saved-data.mjs';

import { CALENDAR_CHANNELS as C, MAX_FEEDS, type CalendarEvent, type CalendarEventsResult, type CalendarFeed } from '../shared/calendar-feeds.js';
/** The OS keychain, through Electron's safeStorage. */
export interface SecretBox {
  readonly available: () => boolean;
  readonly encrypt: (plain: string) => Buffer;
  readonly decrypt: (cipher: Buffer) => string;
}
import { eventsBetween } from './ics.js';

const MAX_BYTES = 4_000_000;
const TIMEOUT_MS = 15_000;
const CACHE_MS = 5 * 60_000;
const MAX_DAYS = 120;

/** A feed address we are willing to fetch, or a plain reason we are not. */
export function normalizeFeedUrl(input: unknown): { ok: true; url: URL } | { ok: false; reason: string } {
  if (typeof input !== 'string') return { ok: false, reason: 'Paste the calendar’s iCal link.' };
  const text = input.trim().replace(/^webcal:\/\//i, 'https://');
  if (text.length === 0 || text.length > 2000) return { ok: false, reason: 'Paste the calendar’s iCal link.' };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, reason: 'That is not a link.' };
  }
  if (url.protocol !== 'https:') return { ok: false, reason: 'Calendar links must start with https:// (or webcal://).' };
  if (url.username || url.password) return { ok: false, reason: 'Leave the username and password out of the link.' };
  if (!isPublicHost(url.hostname)) return { ok: false, reason: 'That address is not on the public internet.' };
  return { ok: true, url };
}

/** Rejects names and numbers that point inside this machine or network. */
export function isPublicHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return false;
  const kind = isIP(host);
  if (kind === 4) return isPublicV4(host);
  if (kind === 6) return !(host === '::1' || host === '::' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80') || host.startsWith('::ffff:'));
  return host.includes('.');
}

function isPublicV4(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number) as [number, number];
  if (a === 10 || a === 127 || a === 0 || a >= 224) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  return true;
}

export interface CalendarDeps {
  readonly file: string;
  readonly box: SecretBox;
  readonly now?: () => number;
  /** Reads a feed's text. Tests replace it; the default fetches carefully. */
  readonly fetchText?: (url: URL) => Promise<string>;
}

interface StoredFeed {
  readonly id: string;
  readonly label: string;
  readonly host: string;
  /** base64 of safeStorage ciphertext of the address. */
  readonly c: string;
}

/** Fetches `url` with the limits above, following at most two redirects and re-checking each hop. */
export async function fetchFeedText(url: URL): Promise<string> {
  let current = url;
  for (let hop = 0; hop < 3; hop++) {
    const addrs = isIP(current.hostname) ? [{ address: current.hostname }] : await lookup(current.hostname, { all: true });
    if (addrs.length === 0 || addrs.some((a) => !isPublicHost(a.address))) throw new Error('That address is not on the public internet.');
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(current, { redirect: 'manual', signal: ctl.signal, headers: { accept: 'text/calendar, text/plain;q=0.5', 'user-agent': 'SkimpCode' } });
      if (res.status >= 300 && res.status < 400) {
        const next = res.headers.get('location');
        if (!next) throw new Error('The calendar redirected nowhere.');
        const check = normalizeFeedUrl(new URL(next, current).toString());
        if (!check.ok) throw new Error(check.reason);
        current = check.url;
        continue;
      }
      if (!res.ok) throw new Error(`The calendar answered ${res.status}.`);
      const buf = await res.arrayBuffer();
      if (buf.byteLength > MAX_BYTES) throw new Error('That calendar is too large to read.');
      return new TextDecoder().decode(buf);
    } catch (err) {
      if ((err as Error).name === 'AbortError') throw new Error('The calendar took too long to answer.');
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('The calendar redirected too many times.');
}

export function createCalendarFeeds(deps: CalendarDeps) {
  const now = deps.now ?? Date.now;
  const fetchText = deps.fetchText ?? fetchFeedText;
  const cache = new Map<string, { at: number; text: string }>();

  const read = (): StoredFeed[] => {
    const list = readSaved<{ feeds?: unknown }>(deps.file, 'calendars')?.feeds;
    return Array.isArray(list)
      ? list.filter((f): f is StoredFeed => Boolean(f) && typeof f.id === 'string' && typeof f.label === 'string' && typeof f.host === 'string' && typeof f.c === 'string').slice(0, MAX_FEEDS)
      : [];
  };
  const write = (feeds: readonly StoredFeed[]) => {
    writeSaved(deps.file, { version: 1, feeds });
  };
  const view = (feeds: readonly StoredFeed[]): CalendarFeed[] => feeds.map(({ id, label, host }) => ({ id, label, host }));
  const urlOf = (f: StoredFeed): URL => new URL(deps.box.decrypt(Buffer.from(f.c, 'base64')));

  const text = async (f: StoredFeed): Promise<string> => {
    const hit = cache.get(f.id);
    if (hit && now() - hit.at < CACHE_MS) return hit.text;
    const body = await fetchText(urlOf(f));
    cache.set(f.id, { at: now(), text: body });
    return body;
  };

  return {
    list: () => view(read()),

    async add(url: unknown, label: unknown): Promise<CalendarFeed[]> {
      const checked = normalizeFeedUrl(url);
      if (!checked.ok) throw new Error(`SkimpCode: ${checked.reason}`);
      if (!deps.box.available()) throw new Error('SkimpCode: the system keychain is not available, so this calendar address cannot be stored safely.');
      const current = read();
      if (current.length >= MAX_FEEDS) throw new Error(`SkimpCode: up to ${MAX_FEEDS} calendars can be connected. Remove one first.`);
      let body: string;
      try {
        body = await fetchText(checked.url);
      } catch (err) {
        throw new Error(`SkimpCode: ${err instanceof Error ? err.message : 'That calendar could not be read.'}`);
      }
      if (!/BEGIN:VCALENDAR/i.test(body)) throw new Error('SkimpCode: that link did not return a calendar. Use the iCal (.ics) address.');
      const name = typeof label === 'string' && label.trim() ? label.trim().slice(0, 40) : checked.url.hostname.replace(/^www\./, '');
      const id = randomBytes(6).toString('hex');
      const stored: StoredFeed = { id, label: name, host: checked.url.hostname, c: deps.box.encrypt(checked.url.toString()).toString('base64') };
      cache.set(id, { at: now(), text: body });
      const next = [...current, stored];
      write(next);
      return view(next);
    },

    remove(id: unknown): CalendarFeed[] {
      const next = read().filter((f) => f.id !== id);
      write(next);
      cache.delete(String(id));
      return view(next);
    },

    async events(fromIso: unknown, days: unknown): Promise<CalendarEventsResult> {
      const from = new Date(typeof fromIso === 'string' ? fromIso : now());
      const span = Math.min(MAX_DAYS, Math.max(1, Number(days) || 42));
      if (Number.isNaN(from.getTime())) throw new Error('SkimpCode: bad date');
      const to = new Date(from.getTime() + span * 86_400_000);
      const events: CalendarEvent[] = [];
      const failed: Record<string, string> = {};
      await Promise.all(
        read().map(async (f) => {
          try {
            for (const e of eventsBetween(await text(f), from, to)) {
              events.push({ id: `${f.id}:${e.uid}:${e.start.getTime()}`, feed: f.id, title: e.title, start: e.start.toISOString(), end: e.end ? e.end.toISOString() : null, allDay: e.allDay });
            }
          } catch (err) {
            failed[f.id] = err instanceof Error ? err.message : 'Could not read this calendar.';
          }
        }),
      );
      events.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
      return { events, failed };
    },
  };
}

type Handle = (channel: string, fn: (...args: never[]) => unknown) => void;

export function registerCalendarIpc(options: { handle: Handle; file: string; box: SecretBox }): void {
  const feeds = createCalendarFeeds({ file: options.file, box: options.box });
  options.handle(C.list, () => feeds.list());
  options.handle(C.add, (url: unknown, label: unknown) => feeds.add(url, label));
  options.handle(C.remove, (id: unknown) => feeds.remove(id));
  options.handle(C.events, (from: unknown, days: unknown) => feeds.events(from, days));
}
