import { z } from 'zod';
import { type BuilderCounts, builderCountsSchema, builderSchema } from './builder.js';
import { contributionsSchema } from './contributions.js';
import { agentSchema } from './skim-agent.js';

const count = z.number().int().safe().nonnegative();
export const activitySchema = z.object({
  sessions: count, turns: count, saved: count, reuse: count,
  testing: count, debugging: count, design: count, refactoring: count, building: count,
  /** How many of the sessions were in Claude Code and in Codex. The rest are SkimpCode threads. */
  claude: count.default(0), codex: count.default(0),
}).strict().refine(a => a.claude + a.codex <= a.sessions);
export type Activity = z.infer<typeof activitySchema>;

export const areas = ['testing', 'debugging', 'design', 'refactoring', 'building'] as const;
export type AgentActivity = Record<'sessions' | 'turns' | typeof areas[number], number>;
export type AgentSessions = Record<'claude' | 'codex', AgentActivity>;
/** Those counts, and how the last 90 days were worked. `skills` lists every skill used, for its owner to pick from. */
export type AgentHistory = AgentSessions & { builder: BuilderCounts };
/** The kinds of work a prompt mentions. Each counts once, and a prompt can have several. */
export const classify = (prompt: string): Record<typeof areas[number], boolean> => ({
  testing: /\b(tests?|testing|coverage|specs?|assertions?|vitest|playwright)\b/i.test(prompt),
  debugging: /\b(fix(es|ed|ing)?|debug(s|ged|ging)?|diagnos(e|es|ed|ing)|bugs?|errors?|regressions?|crash(es|ed|ing)?|broken|failing)\b/i.test(prompt),
  design: /\b(ui|ux|css|layouts?|responsive|accessibility|user interfaces?)\b/i.test(prompt),
  refactoring: /\b(refactor(s|ed|ing)?|simplif(y|ies|ied|ying)|extract(s|ed|ing)?|deduplicat(e|es|ed|ing)|restructur(e|es|ed|ing)|clean(ed|ing)? up)\b/i.test(prompt),
  building: /\b(build(s|ing)?|creat(e|es|ed|ing)|implement(s|ed|ing)?|add(s|ed|ing)?|ship(s|ped|ping)?|features?)\b/i.test(prompt),
});

export const networks = {
  GitHub: 'github.com', LinkedIn: 'linkedin.com/in', X: 'x.com',
  Bluesky: 'bsky.app/profile', Instagram: 'instagram.com', YouTube: 'youtube.com/@',
};
export type Network = keyof typeof networks;
export function socialLink(raw: string) {
  const url = raw.trim().replace(/^https:\/\/(www\.)?/i, '').replace(/^twitter\.com\//i, 'x.com/').replace(/\/$/, '');
  const lower = url.toLowerCase();
  for (const [network, host] of Object.entries(networks)) {
    const base = host + (host.endsWith('@') ? '' : '/');
    const handle = url.slice(base.length);
    if (lower.startsWith(base) && /^[\w-][\w.-]{0,99}$/.test(handle)) {
      return { network: network as Network, url: 'https://' + base + handle };
    }
  }
}
export const identitySchema = z.object({
  name: z.string().trim().min(1).max(60),
  links: z.array(z.string().max(160).refine(url => socialLink(url)?.url === url)).max(6)
    .refine(links => new Set(links.map(url => socialLink(url)?.network)).size === links.length),
}).strict();
export type ProfileIdentity = z.infer<typeof identitySchema>;
export const blueprintSchema = identitySchema.extend({ activity: activitySchema, contributions: contributionsSchema.optional(), agent: agentSchema.optional(),
  /** From before the agent: still sent by older apps and kept on older pages, and not shown. */
  character: z.enum(['human', 'pilot', 'android', 'astronaut', 'alien', 'cat']).optional(), builder: builderSchema.optional() });
export type Blueprint = z.infer<typeof blueprintSchema>;
const revision = z.string().uuid();
export const profileRequest = z.discriminatedUnion('op', [
  z.object({ op: z.literal('load') }).strict(),
  z.object({ op: z.literal('import') }).strict(),
  z.object({ op: z.literal('publish'), data: blueprintSchema, revision: revision.nullable() }).strict(),
  z.object({ op: z.literal('sync'), revision, activity: activitySchema, contributions: contributionsSchema.optional(), builder: builderCountsSchema.optional() }).strict(),
  z.object({ op: z.literal('remove'), revision }).strict(),
]);
export const profileState = z.object({
  published: z.object({ id: z.string().regex(/^[a-f0-9]{32}$/), revision, data: blueprintSchema }).nullable(),
  suggestion: identitySchema.optional(), warning: z.string().optional(),
});
export type ProfileState = z.infer<typeof profileState> & { url?: string };
export type ProfileAction = { type: 'profile'; account: string; request: z.infer<typeof profileRequest> };
