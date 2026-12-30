/* Pure helpers for the Marketplace view in Abilities: filtering, ordering and honest copy. */
import type { MarketplaceListing, MarketplaceVerification } from './desktop';

export type MarketType = 'all' | 'skill' | 'agent' | 'command' | 'hook';
export type MarketStatus = 'all' | 'has-islx' | 'verified' | 'original-only';

export interface MarketFilter {
  readonly q: string;
  readonly marketplace: string; // 'all' or a marketplace name
  readonly type: MarketType;
  readonly status: MarketStatus;
}

const spellings = new Map(Object.entries({
  ai: 'AI', api: 'API', aws: 'AWS', ci: 'CI', cli: 'CLI', css: 'CSS', github: 'GitHub',
  html: 'HTML', ios: 'iOS', json: 'JSON', js: 'JS', mcp: 'MCP', openai: 'OpenAI', pdf: 'PDF',
  pr: 'PR', sdk: 'SDK', seo: 'SEO', sql: 'SQL', typescript: 'TypeScript', ui: 'UI', ux: 'UX',
  pretooluse: 'Before Tool Use', posttooluse: 'After Tool Use', posttoolusefailure: 'Tool Failure',
  sessionstart: 'Session Start', sessionend: 'Session End', userpromptsubmit: 'Prompt Submission',
  subagentstart: 'Subagent Start', subagentstop: 'Subagent Stop', permissionrequest: 'Permission Request',
  precompact: 'Before Compaction', postcompact: 'After Compaction', instructionsloaded: 'Instructions Loaded',
}));

function readableName(value: string): string {
  return value.split(/[\s_.:/-]+/).filter(Boolean)
    .map(word => spellings.get(word.toLowerCase()) ?? (word[0]!.toUpperCase() + word.slice(1)).replace(/([a-z])([A-Z])/g, '$1 $2')).join(' ');
}

/** Imported hook names contain a plugin namespace and two one-based hook indices. */
export function marketplaceTitle(name: string): string {
  const raw = name.trim().replace(/^import\./i, '');
  if (!raw) return 'Untitled';
  if (/^import\./i.test(name.trim())) {
    const [plugin, ...rest] = raw.split('.');
    const action = rest.join(' ').replace(/_(\d+)_(\d+)$/, '');
    return [readableName(plugin!), readableName(action)].filter(Boolean).join(' · ');
  }
  if (/\s/.test(raw) && !raw.includes('_')) return raw;
  return readableName(raw) || raw;
}

export const hasIslx = (l: MarketplaceListing): boolean => l.islx.kind !== 'none';
export const isVerified = (l: MarketplaceListing): boolean => l.islx.assurance === 'VERIFIED_EQUIVALENT';

/** Verified first, then items with an SkimpCode version, then originals; by name within each group. */
const rank = (l: MarketplaceListing): number => (isVerified(l) ? 0 : hasIslx(l) ? 1 : 2);

export function filterListings(listings: readonly MarketplaceListing[], f: MarketFilter): MarketplaceListing[] {
  const words = f.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return listings
    .filter((l) => {
      if (f.marketplace !== 'all' && l.marketplace !== f.marketplace) return false;
      if (f.type !== 'all' && l.from !== f.type) return false;
      if (f.status === 'has-islx' && !hasIslx(l)) return false;
      if (f.status === 'verified' && !isVerified(l)) return false;
      if (f.status === 'original-only' && hasIslx(l)) return false;
      if (!words.length) return true;
      const hay = `${marketplaceTitle(l.name)} ${l.name} ${l.pluginId} ${l.marketplace} ${l.summary} ${l.author ?? ''}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    })
    .sort((a, b) => rank(a) - rank(b) || marketplaceTitle(a.name).localeCompare(marketplaceTitle(b.name)) || a.id.localeCompare(b.id));
}

/** "Original 87/90 · SkimpCode 87/90 · ties · Opus 5.5" */
export const verificationLine = (v: MarketplaceVerification): string =>
  `Original ${v.original} · SkimpCode ${v.islx} · ${v.verdict}${v.model && v.model !== 'unknown' ? ` · ${v.model}` : ''}`;

/** "procedure · 3 of 3 votes" or "split · skill 1, procedure 1 of 3 votes". */
export function voteLine(docClass: string | undefined, votes: Readonly<Record<string, number>> | undefined): string {
  if (!docClass) return 'Not classified yet';
  const entries = Object.entries(votes ?? {}).sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((n, [, v]) => n + v, 0);
  if (!total) return docClass;
  const won = votes?.[docClass];
  return won ? `${docClass} · ${won} of ${total} votes` : `${docClass} · ${entries.map(([c, n]) => `${c} ${n}`).join(', ')} of ${total} votes`;
}

/** Never "better" or "improved": the measured result is a tie with the original. */
export const assuranceCopy = (l: MarketplaceListing): string =>
  isVerified(l)
    ? 'Same result as the original in testing, plus a step-by-step receipt.'
    : hasIslx(l)
      ? 'Not yet checked against the original.'
      : 'No SkimpCode version to check.';
