/** Home › Tools › Weekly picks: a handful of new work from the sites' own feeds, picked again every Friday. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseRss } from '../shared/feeds/home-feeds.js';
import { INSPIRATION_SITES, type InspirationId } from '../shared/feeds/inspiration-sites.js';
import { siteDestination } from '../shared/feeds/social-sites.js';
import type { WeeklyPick, WeeklyPicks } from '../shared/tools.js';

const FEEDS: readonly (readonly [site: InspirationId, url: string, take: number])[] = [
  ['reactbits', 'https://reactbits.dev/rss.xml', 5],
  ['codrops', 'https://tympanus.net/codrops/feed/', 4],
  ['awwwards', 'https://www.awwwards.com/blog/feed/', 2],
  ['codepen', 'https://codepen.io/spark/feed', 1],
];
/** React Bits files its components by address. */
const kindOf = (site: InspirationId, url: string): string =>
  site === 'reactbits' ? (new URL(url).pathname.split('/')[1] ?? '').replace(/-/g, ' ').replace(/s$/, '').replace(/^micro$/, 'small interaction').replace(/^\w/, (c) => c.toUpperCase())
    : { codrops: 'Article', awwwards: 'Case study', codepen: 'Weekly round-up' }[site as string] ?? '';

/** The latest Friday, today included, in the owner's own time zone. */
export function lastFriday(now: Date): Date {
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  day.setDate(day.getDate() - ((day.getDay() + 2) % 7));
  return day;
}
const named = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function createWeeklyPicks({ file, fetch, now = () => new Date() }: { readonly file: string; readonly fetch: (site: InspirationId, url: string) => Promise<Response>; readonly now?: () => Date }) {
  let asking: Promise<WeeklyPicks> | null = null;
  const kept = (): WeeklyPicks | null => { try { return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as WeeklyPicks : null; } catch { return null; } };

  const pick = async (friday: Date): Promise<WeeklyPicks> => {
    const end = new Date(friday);
    end.setDate(end.getDate() + 1);
    const found = await Promise.all(FEEDS.map(async ([site, url, take]): Promise<WeeklyPick[]> => {
      try {
        const res = await fetch(site, url);
        if (!res.ok) return [];
        const all = parseRss(await res.text(), 'hn').filter((i) => !/^Updated: /.test(i.title) && i.url.startsWith('https://') && siteDestination(INSPIRATION_SITES[site].hosts, i.url) === 'widget');
        // A change to something old is not a find. What came out after Friday waits for the next one, so the list holds still all week.
        const ready = all.filter((i) => !i.at || i.at < end.getTime());
        const picks = (ready.length ? ready : all).map((i) => ({ site, title: i.title.replace(/^New: /, ''), url: i.url, kind: kindOf(site, i.url) }));
        // A mix: at most two React Bits pieces of a kind.
        return picks.filter((p, n) => site !== 'reactbits' || picks.slice(0, n).filter((q) => q.kind === p.kind).length < 2).slice(0, take);
      } catch { return []; }
    }));
    const picks = found.flat();
    if (!picks.length) throw new Error('The sites did not answer. Check your internet connection.');
    const week = { friday: named(friday), picks };
    // A week with a site missing is shown, and asked for again next time.
    if (found.every((f) => f.length)) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(week)); }
    return week;
  };

  return (): Promise<WeeklyPicks> => {
    const friday = lastFriday(now()), old = kept();
    if (old?.friday === named(friday)) return Promise.resolve(old);
    asking ??= pick(friday).catch((error) => { if (old) return old; throw error; }).finally(() => { asking = null; });
    return asking;
  };
}
