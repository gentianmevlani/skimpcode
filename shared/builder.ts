/* How someone builds, for the public profile: the rules, and the shape that may be published. Pure, so the app, the page
 * and the server share it. Everything is counted from sessions on their own Mac; nothing here ever holds a prompt. */
import { z } from 'zod';

export const WINDOW_MS = 90 * 86_400_000;
export const MIN_SESSIONS = 20;
export const MAX_LINES = 5;

export type Agent = 'claude' | 'codex';
/** What a prompt does, read from its English words. `shows` is a picture sent along. */
export const signs = ['asks', 'steers', 'checks', 'thanks', 'shows'] as const;
export type Sign = typeof signs[number];
export const signsIn = (text: string, picture = false): Record<Sign, boolean> => ({
  asks: /(?:^|[.!?\n]\s*)(?:what|why|how|which|where|who|should|is|are|does|did)\b/i.test(text),
  steers: /^(?:no|nope|wait|stop|actually|not)\b|\b(?:instead|not what i|that'?s wrong|undo|revert|go back)\b/i.test(text),
  checks: /\b(?:verify|double.?check|make sure|prove|proof|confirm|are you sure)\b/i.test(text),
  thanks: /\b(?:please|pls|thanks?|thank you|thx)\b/i.test(text),
  shows: picture,
});
/** One session, reduced to what the rules need. `minute` is when a prompt was sent, in minutes since 1970. */
export interface SessionUse {
  readonly agent: Agent;
  readonly prompts: readonly { readonly minute: number; readonly areas: readonly string[];
    /** How long it was and what it does, missing where an older count of this session is all there is. */
    readonly words?: number; readonly signs?: readonly Sign[] }[];
  readonly project?: string;
  /** Messages the agent wrote for each prompt. Claude Code only. */
  readonly replies?: number;
  /** The model that wrote most of it. */
  readonly model?: string;
  readonly skills: readonly string[];
  readonly planned: boolean;
  readonly delegated: boolean;
}

/** `bar` is the share, in percent, a type needs. The one furthest above its bar wins; on a tie, the first here.
 * ponytail: bars are a first guess from one person's history. Move them here once more people have a profile. */
export const builderTypes = {
  conductor: { label: 'Conductor', bar: 30, says: (n: number) => `Runs several sessions at once, ${n}% of the time` },
  planner: { label: 'Planner', bar: 25, says: (n: number) => `Plans before building in ${n}% of sessions` },
  inspector: { label: 'Inspector', bar: 30, says: (n: number) => `${n}% of requests are about testing` },
  mechanic: { label: 'Mechanic', bar: 40, says: (n: number) => `${n}% of requests are about fixing` },
  designer: { label: 'Designer', bar: 30, says: (n: number) => `${n}% of requests are about the interface` },
  maker: { label: 'Maker', bar: 0, says: () => 'Builds without one habit standing out' },
} as const;
export type BuilderType = keyof typeof builderTypes;

const count = z.number().int().safe().nonnegative();
const share = z.number().int().min(0).max(100);
/** How someone asks, when, and how long the agent works for it. Its owner chooses whether it is published. */
export const traitsSchema = z.object({
  /** The middle prompt's length, and the middle session's agent messages per prompt. */
  words: count, replies: count.optional(),
  asks: share, steers: share, checks: share, thanks: share, shows: share,
  /** The share of prompts sent in each hour of their day. */
  hours: z.array(share).length(24), weekends: share,
  /** Those with two sessions or more: a folder opened once is not one. */
  projects: count,
  /** Minutes of the longest stretch without a gap of more than half an hour. */
  run: count,
}).strict();
export type Traits = z.infer<typeof traitsSchema>;
export const habitsSchema = z.object({
  type: z.enum(Object.keys(builderTypes) as [BuilderType, ...BuilderType[]]),
  /** The number behind the type. */
  share, sessions: count,
  /** Of the ten-minute blocks with a prompt, those with prompts in two or more sessions that overlapped. */
  together: share,
  /** Only Claude Code records these two, so they are shares of its sessions, and missing below 20 of those. */
  planned: share.optional(), delegated: share.optional(),
  models: z.array(z.object({ name: z.string().regex(/^[\w. -]{1,40}$/), share }).strict()).max(3),
  traits: traitsSchema.optional(),
}).strict();
export type Habits = z.infer<typeof habitsSchema>;
export const skillUseSchema = z.object({ name: z.string().max(80).regex(/^[\w.-]+(:[\w.-]+)?$/), sessions: count }).strict();
export type SkillUse = z.infer<typeof skillUseSchema>;
/** What a sync sends: counts only, never the lines. */
export const builderCountsSchema = z.object({
  habits: habitsSchema.optional(),
  skills: z.array(skillUseSchema).max(12).refine(list => new Set(list.map(s => s.name)).size === list.length),
}).strict();
export type BuilderCounts = z.infer<typeof builderCountsSchema>;
export const builderSchema = builderCountsSchema.extend({ lines: z.array(z.string().trim().min(1).max(160)).max(MAX_LINES) });
export type Builder = z.infer<typeof builderSchema>;
/** Habits are always counted, and shown from 20 sessions: a sync can then take back a type that stopped being true. */
export const shownHabits = (from?: { readonly habits?: Habits }): Habits | undefined => from?.habits && from.habits.sessions >= MIN_SESSIONS ? from.habits : undefined;

export const withoutTraits = ({ traits: _, ...habits }: Habits): Habits => habits;

const title = (word: string) => word[0]!.toUpperCase() + word.slice(1);
/** A model's public name, or undefined for one we do not know: a private model's name can say who someone works for.
 * ponytail: a new model family reads "Other models" until its name is added here. */
export function modelName(id: string): string | undefined {
  const claude = /^claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(?:\[\w+\])?$/.exec(id);
  if (claude) return `${title(claude[1]!)} ${claude[2]}${claude[3] ? '.' + claude[3] : ''}`;
  const gpt = /^gpt-(\d+(?:\.\d+)?)((?:-(?:astra|sol|terra|luna|codex|mini|nano|pro|max))*)$/.exec(id);
  return gpt ? ['GPT-' + gpt[1], ...gpt[2]!.split('-').filter(Boolean).map(title)].join(' ') : undefined;
}

const percent = (part: number, whole: number) => whole ? Math.round(part / whole * 100) : 0;
const ranked = (names: Iterable<string>) => {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
};

/** Of the ten-minute blocks with a prompt, the share where someone went back and forth between sessions. Two sessions one after
 * the other can share a block without ever being open together, so the sessions themselves must overlap too. */
function several(sessions: readonly SessionUse[]): number {
  const blocks = new Map<number, Set<{ first: number; last: number }>>();
  for (const { prompts } of sessions) {
    const span = { first: Infinity, last: -Infinity };
    for (const { minute } of prompts) {
      span.first = Math.min(span.first, minute);
      span.last = Math.max(span.last, minute);
      const block = Math.floor(minute / 10);
      blocks.set(block, (blocks.get(block) ?? new Set()).add(span));
    }
  }
  const overlap = [...blocks.values()].filter(set => {
    const spans = [...set];
    return spans.some((a, i) => spans.slice(i + 1).some(b => a.first < b.last && b.first < a.last));
  });
  return percent(overlap.length, blocks.size);
}

const middle = (values: readonly number[]) => [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)] ?? 0;

function countTraits(sessions: readonly SessionUse[]): Traits | undefined {
  const read = sessions.filter(s => s.prompts.some(p => p.words !== undefined));
  if (read.length < MIN_SESSIONS) return undefined;
  const prompts = read.flatMap(s => s.prompts).filter(p => p.words !== undefined);
  const of = (sign: Sign) => percent(prompts.filter(p => p.signs?.includes(sign)).length, prompts.length);
  const hours = Array.from({ length: 24 }, () => 0);
  let weekend = 0;
  for (const { minute } of prompts) {
    const date = new Date(minute * 60_000);
    hours[date.getHours()]!++;
    if (date.getDay() % 6 === 0) weekend++;
  }
  const minutes = prompts.map(p => p.minute).sort((a, b) => a - b);
  let run = 0;
  let start = minutes[0]!;
  minutes.forEach((minute, i) => {
    if (i && minute - minutes[i - 1]! > 30) start = minute;
    run = Math.max(run, minute - start);
  });
  const replies = read.flatMap(s => s.replies === undefined ? [] : [s.replies]);
  return {
    words: middle(prompts.map(p => p.words!)), ...(replies.length >= MIN_SESSIONS && { replies: Math.round(middle(replies)) }),
    asks: of('asks'), steers: of('steers'), checks: of('checks'), thanks: of('thanks'), shows: of('shows'),
    hours: hours.map(n => percent(n, prompts.length)), weekends: percent(weekend, prompts.length),
    projects: ranked(read.flatMap(s => s.project || [])).filter(([, n]) => n > 1).length, run,
  };
}

export const clock = (hour: number) => `${hour % 12 || 12} ${hour < 12 ? 'AM' : 'PM'}`;
const DAYPARTS = [['Night owl', 'at night'], ['Morning person', 'in the morning'], ['Afternoon builder', 'in the afternoon'], ['Evening builder', 'in the evening']] as const;
/** One thing the counts say about someone: a name for it, the number behind it, and how it reads in a sentence. */
export interface Trait { readonly label: string; readonly says: string; readonly phrase: string }
/** What stands out, and only that: a count in the middle says nothing about anyone, so it is left out.
 * ponytail: the bars are a first guess, like the types' above. */
export function personality(from: { readonly traits?: Traits }): Trait[] {
  const t = from.traits;
  if (!t) return [];
  const out: Trait[] = [];
  const add = (when: boolean, label: string, says: string, phrase: string) => { if (when) out.push({ label, says, phrase }); };
  add(t.words <= 12, 'Few words', `Half of their requests are ${t.words} ${t.words === 1 ? 'word' : 'words'} or fewer`, 'keeps requests short');
  add(t.words >= 50, 'Full briefs', `Half of their requests are ${t.words} words or longer`, 'writes full briefs');
  if (t.replies !== undefined) {
    add(t.replies >= 12, 'Lets it run', `The agent takes about ${t.replies} steps on each request before they step in`, 'lets the agent run');
    add(t.replies <= 4, 'Stays close', `The agent takes about ${t.replies} ${t.replies === 1 ? 'step' : 'steps'} before they step in again`, 'stays close to the work');
  }
  add(t.asks >= 15, 'Curious', `${t.asks}% of their requests ask a question`, 'asks a lot of questions');
  add(t.checks >= 8, 'Wants proof', `${t.checks}% of their requests ask the agent to verify or confirm something`, 'asks for proof');
  add(t.steers >= 12, 'Changes course', `${t.steers}% of their requests turn the work another way`, 'changes course freely');
  add(t.shows >= 10, 'Shows, not tells', `${t.shows}% of their requests come with a picture`, 'shows what they mean');
  add(t.thanks >= 10, 'Good manners', `Says please or thank you in ${t.thanks}% of requests`, 'says please and thank you');
  const parts = [0, 6, 12, 18].map(start => t.hours.slice(start, start + 6).reduce((a, b) => a + b, 0));
  const top = parts.indexOf(Math.max(...parts));
  // Twice an even day's share. Under that, the top hour is chance.
  const most = Math.max(...t.hours);
  const peak = most >= 9 ? `, busiest around ${clock(t.hours.indexOf(most))}` : '';
  // Someone who starts at ten in the evening is up at night too.
  const night = parts[0]! + t.hours[22]! + t.hours[23]!;
  if (Math.min(...parts) >= 15) add(true, 'Around the clock', `Builds at every time of day${peak}`, 'builds around the clock');
  else if (night >= 40) add(true, 'Night owl', `Sends ${Math.min(100, night)}% of requests between 10 PM and 6 AM${peak}`, 'works at night');
  else add(parts[top]! >= 40, DAYPARTS[top]![0], `Sends ${Math.min(100, parts[top]!)}% of requests ${DAYPARTS[top]![1]}${peak}`, `works mostly ${DAYPARTS[top]![1]}`);
  add(t.weekends >= 30, 'Weekends too', `${t.weekends}% of their requests are sent on a Saturday or Sunday`, 'builds through the weekend');
  add(t.run >= 180, 'Goes long', `Longest stretch without a half-hour break: ${Math.floor(t.run / 60)} h ${t.run % 60} min`, 'goes for hours');
  add(t.projects >= 8, 'Many projects', `Came back to ${t.projects} different projects in 90 days`, 'moves between many projects');
  add(t.projects === 1, 'One thing at a time', 'Came back to only one project in 90 days', 'sticks to one project');
  return out;
}

export function countHabits(sessions: readonly SessionUse[]): { habits: Habits; skills: SkillUse[] } {
  const skills = ranked(sessions.flatMap(s => [...new Set(s.skills)]))
    .map(([name, n]) => ({ name, sessions: n })).filter(skill => skillUseSchema.safeParse(skill).success);
  const prompts = sessions.flatMap(s => s.prompts);
  const about = (area: string) => percent(prompts.filter(p => p.areas.includes(area)).length, prompts.length);
  const claude = sessions.filter(s => s.agent === 'claude');
  const enough = claude.length >= MIN_SESSIONS;
  const planned = enough ? percent(claude.filter(s => s.planned).length, claude.length) : 0;
  const together = several(sessions);
  const measured: Record<BuilderType, number> = {
    conductor: together, planner: planned, inspector: about('testing'), mechanic: about('debugging'), designer: about('design'), maker: 0,
  };
  let type: BuilderType = 'maker';
  let best = 0;
  for (const [id, { bar }] of Object.entries(builderTypes) as [BuilderType, { bar: number }][]) {
    const times = bar ? measured[id] / bar : 0;
    if (times >= 1 && times > best) { type = id; best = times; }
  }
  const traits = countTraits(sessions);
  const models = sessions.flatMap(s => s.model ? [modelName(s.model) ?? 'Other models'] : []);
  return {
    skills,
    habits: {
      type, share: measured[type], sessions: sessions.length, together,
      ...(enough && { planned, delegated: percent(claude.filter(s => s.delegated).length, claude.length) }),
      models: ranked(models).slice(0, 3).map(([name, n]) => ({ name, share: percent(n, models.length) })),
      ...(traits && { traits }),
    },
  };
}

/* The private review. It stays on the Mac: only a line its owner puts on their page is ever published, as one of `lines`. */
/** Well over what is asked for, because project names are put in afterwards. */
export const MAX_MOMENT = 1000;
const point = z.object({ title: z.string().trim().min(1).max(60), line: z.string().trim().min(1).max(160), moment: z.string().trim().min(1).max(MAX_MOMENT) });
export type ReviewPoint = z.infer<typeof point>;
/** What the agent has to answer. */
export const reviewAnswer = z.object({ strengths: z.array(point).min(1).max(3), improve: z.array(point).min(1).max(3),
  /** What they are like to work with. Missing from reviews made before it was asked for. */
  personality: z.array(point).max(3).optional() });
export const reviewSchema = reviewAnswer.extend({ at: z.string(), agent: z.enum(['claude', 'codex']), sessions: count });
export type Review = z.infer<typeof reviewSchema>;
export const reviewAction = z.discriminatedUnion('op', [
  z.object({ op: z.literal('state') }).strict(),
  z.object({ op: z.literal('run') }).strict(),
  z.object({ op: z.literal('stop') }).strict(),
  z.object({ op: z.literal('delete') }).strict(),
  z.object({ op: z.literal('check'), line: z.string().max(1000) }).strict(),
]);
export type ReviewAction = z.infer<typeof reviewAction>;
export interface ReviewState {
  /** Whose plan a review would use, and how many sessions it would read. Missing when no agent can do it. */
  readonly plan?: { readonly agent: Agent; readonly sessions: number };
  readonly running: boolean;
  readonly review?: Review;
  readonly error?: string;
  /** For `check`: why a line should not be published as it is. */
  readonly problems?: ('private' | 'project')[];
}
