/**
 * What builders are picking up: GitHub's repositories of the week, the most installed agent skills (skills.sh) and Claude
 * Code plugins (Anthropic's marketplace and its published install counts), and Product Hunt's launches. Keyless public
 * pages and files, read in main. Pure parsers, and each gives nothing rather than guessing when a page has changed.
 */
import { decode } from './home-feeds.js';
import { webLink, type PublicItem } from './public-feeds.js';

export const TRENDING_URL = 'https://github.com/trending?since=weekly';
export const SKILLS_URL = 'https://skills.sh/';
export const LAUNCHES_URL = 'https://www.producthunt.com/feed';
const OFFICIAL = 'https://raw.githubusercontent.com/anthropics/claude-plugins-official';
export const PLUGIN_URLS = [`${OFFICIAL}/refs/heads/stats/stats/plugin-installs.json`, `${OFFICIAL}/main/.claude-plugin/marketplace.json`] as const;

const REPO = /^[\w-]+\/[\w.-]+$/;
const line = (html: string, max = 220) => decode(html).replace(/\s+/g, ' ').trim().slice(0, max);
const count = (s: string | undefined) => Number((s ?? '').replace(/,/g, '')) || 0;
const byPoints = (a: PublicItem, b: PublicItem) => b.points! - a.points!;
const avatar = (owner: string) => `https://github.com/${owner}.png?size=96`;

/** GitHub's own weekly list, by the stars each one got this week. */
export function parseTrending(html: string): PublicItem[] {
  return html.split('<article').slice(1).flatMap((row): PublicItem[] => {
    const repo = /<h2[\s\S]*?\shref="\/([^"]+)"/.exec(row)?.[1] ?? '';
    if (!REPO.test(repo)) return [];
    return [{
      id: `gh-${repo}`, title: repo, url: `https://github.com/${repo}`, points: count(/([\d,]+)\s+stars this week/.exec(row)?.[1]),
      meta: line(/<p\b[^>]*>([\s\S]*?)<\/p>/.exec(row)?.[1] ?? ''), domain: line(/itemprop="programmingLanguage">([^<]*)</.exec(row)?.[1] ?? '', 40),
      image: avatar(repo.split('/')[0]!),
    }];
  }).sort(byPoints);
}

/** skills.sh's list, from the data its page carries. One skill for each repository: a single one would fill the page. */
export function parseSkills(html: string): PublicItem[] {
  const data = html.slice(Math.max(0, html.indexOf('initialSkills'))).replace(/\\"/g, '"');
  const best = new Map<string, PublicItem>();
  for (const [, source, id, name, installs] of data.matchAll(/\{"source":"([^"]+)","skillId":"([\w.:-]+)","name":"([^"]+)","installs":(\d+)/g)) {
    if (!REPO.test(source!) || (best.get(source!)?.points ?? -1) >= Number(installs)) continue;
    best.set(source!, { id: `skill-${source}/${id}`, title: line(name!, 80), url: `https://skills.sh/${source}/${id}`, domain: source!, points: Number(installs), image: avatar(source!.split('/')[0]!) });
  }
  return [...best.values()].sort(byPoints).slice(0, 40);
}

/** Anthropic's marketplace by install count. `external_plugins` there are other companies' work, so they do not get Anthropic's picture. */
export function parsePlugins(installs: unknown, market: unknown): PublicItem[] {
  const list = (v: unknown) => { const l = (v as { plugins?: unknown } | null)?.plugins; return (Array.isArray(l) ? l : []).filter((p): p is Record<string, unknown> => Boolean(p) && typeof p === 'object'); };
  const known = new Map(list(market).map((p) => [String(p.name), p]));
  return list(installs).flatMap((row): PublicItem[] => {
    const name = String(row.plugin ?? '').split('@')[0]!;
    const plugin = known.get(name);
    if (!plugin || typeof row.unique_installs !== 'number') return [];
    const url = webLink(plugin.homepage);
    const owner = /^https:\/\/github\.com\/([\w-]+)\//.exec(url ?? '')?.[1];
    const maker = line(String((plugin.author as { name?: unknown } | undefined)?.name ?? ''), 60) || (owner !== 'anthropics' && owner) || '';
    return [{
      id: `plugin-${name}`, title: name, url: url ?? 'https://claude.com/plugins', meta: line(String(plugin.description ?? '')), points: row.unique_installs,
      ...(maker && { domain: maker }), ...(owner && (owner !== 'anthropics' || maker === 'Anthropic') && { image: avatar(owner) }),
    }];
  }).sort(byPoints).slice(0, 40);
}

/** Product Hunt's Atom feed. Its pages turn apps away, so the picture comes from the card it gives other sites to show. */
export function parseLaunches(xml: string): PublicItem[] {
  return [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].flatMap(([, entry]): PublicItem[] => {
    const part = (name: string) => new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`).exec(entry!)?.[1] ?? '';
    const url = webLink(/<link\b[^>]*\bhref="([^"]+)"/.exec(entry!)?.[1]);
    const title = line(part('title'), 120);
    if (!title || !url?.startsWith('https://www.producthunt.com/')) return [];
    const at = Date.parse(part('published')), post = /Post\/(\d+)$/.exec(part('id').trim())?.[1];
    // The body is HTML written as text: the first paragraph is the tagline.
    const body = decode(part('content'));
    return [{ id: `ph-${part('id').split('/').pop()}`, title, url, meta: line(/<p>([\s\S]*?)<\/p>/.exec(body)?.[1] ?? ''), domain: line(part('name'), 60), at: Number.isFinite(at) ? at : null, ...(post && { image: `https://cards.producthunt.com/cards/posts/${post}` }) }];
  }).sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
}
