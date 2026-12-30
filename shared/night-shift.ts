// Night Shift: coding agents work through your ideas while you are away.
// The loop (find ideas, pick, write a spec, build, hand over at a usage limit) follows sleepytoken (MIT, see NOTICE.md).
// Types and defaults shared by electron/night-shift.ts and the settings panel.

import type { AgentCheck } from '../electron/agent-checks.js';

/** The subscriptions Night Shift can work on: each signed-in one takes tasks of its own at the same time. */
export type NightProvider = 'claude' | 'codex' | 'antigravity';
export type NightKind = 'build' | 'research' | 'fix';
export type NightTaskStatus = 'queued' | 'working' | 'done' | 'needs-you' | 'unfinished';

export interface NightTask {
  readonly id: string;
  readonly title: string;
  readonly kind: NightKind;
  readonly why: string;
  readonly brief: string;
  /** The project a 'fix' changes, on its own branch. */
  readonly repo?: string;
  dir?: string;
  /** Its git data, kept outside the folder its agent can write to. */
  gitDir?: string;
  branch?: string;
  base?: string;
  phase: 'spec' | 'build';
  status: NightTaskStatus;
  runs: number;
  /** How many times it was sent back by the project's checks. */
  rounds: number;
  lastAgent?: NightProvider;
  limitedBy: NightProvider[];
  /** What the project's own checks say about a 'fix' that is finished. */
  proof?: AgentCheck;
  /** Decisions nothing in the notes backed, from the spec. */
  guesses: string[];
  summary?: string;
  error?: string;
  files?: number;
  /** What its agent is doing right now. */
  activity?: string;
  /** Pinned by the user rather than picked; goes back in the queue if the night stops before it starts. */
  readonly pin?: NightPin;
}

export interface NightIdea {
  readonly id: string;
  readonly text: string;
  readonly sources: readonly string[];
  readonly mentions: number;
  readonly lastSeen: string;
  readonly repo?: string;
}

export interface NightPin {
  readonly id: string;
  readonly text: string;
  readonly kind: 'build' | 'fix';
  readonly repo?: string;
}

export interface NightSettings {
  readonly wake: string;
  readonly maxTasks: number;
  /** Keep this much of a plan window for the morning, on agents that report usage. */
  readonly reservePercent: number;
  readonly findIdeas: boolean;
  readonly nightly: boolean;
  /** Run Housekeeping on the open project when the night ends, without asking. */
  readonly tidy: boolean;
  readonly startAt: string;
  readonly notesDirs: readonly string[];
}

export interface NightEvent {
  readonly at: string;
  readonly text: string;
  readonly agent?: NightProvider;
  readonly task?: string;
}

/** One agent's answer to "Test it now": a small real job in the same sandbox and with the same logins as a night. */
export interface NightTest {
  readonly provider: NightProvider;
  readonly status: 'running' | 'passed' | 'failed';
  readonly at: string;
  readonly text: string;
  /** Signing in again would fix it. */
  readonly signIn?: boolean;
}

/** A nightly start that did not happen, and why. */
export interface NightMiss {
  readonly at: string;
  readonly why: string;
}

export interface NightRun {
  readonly id: string;
  readonly dir: string;
  readonly startedAt: string;
  readonly endsAt: string;
  endedAt?: string;
  status: 'running' | 'finished' | 'stopped';
  /** Told to use the whole plan: nothing is kept for the morning, and finished work is followed by more. */
  readonly spendAll?: boolean;
  /** Ideas it had to choose from, once it looked. */
  ideas?: number;
  /** What kept an agent from working, for each one whose last try failed. */
  problems?: Partial<Record<NightProvider, string>>;
  tasks: NightTask[];
  events: NightEvent[];
}

export interface NightView {
  readonly settings: NightSettings;
  readonly pins: readonly NightPin[];
  readonly run: NightRun | null;
  readonly providers: readonly NightProvider[];
  readonly tests: readonly NightTest[];
  /** The last nightly start, when it did not happen. */
  readonly missed: NightMiss | null;
}

export const NIGHT_AGENT: Record<NightProvider, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };

const problemsOf = (run: Pick<NightRun, 'problems'>): string[] =>
  Object.entries(run.problems ?? {}).map(([who, why]) => `${NIGHT_AGENT[who as NightProvider] ?? who} ${why}`);

/** What a finished night came to, in one line. A night whose agents could not work never reads as "nothing to do". */
export function nightOutcome(run: Pick<NightRun, 'status' | 'tasks' | 'problems' | 'ideas'>): string {
  const count = (s: NightTaskStatus) => run.tasks.filter((t) => t.status === s).length;
  const problems = problemsOf(run);
  const done = run.tasks.length
    ? [`${count('done')} done`, count('needs-you') && `${count('needs-you')} need you`, count('unfinished') && `${count('unfinished')} unfinished`].filter(Boolean).join(', ')
    : run.status === 'stopped' ? 'Stopped before any work was chosen'
    : problems.length ? 'No work was chosen'
      : run.ideas ? `Looked at ${run.ideas} ${run.ideas === 1 ? 'idea' : 'ideas'} and none was worth doing without you`
        : 'There was nothing to work on';
  return `${[done, ...problems].join('. ')}.`;
}

/** Why the last night left nothing behind, when something went wrong rather than there being nothing to do. */
export function nightTrouble(view: Pick<NightView, 'run' | 'missed'>): { readonly at: string; readonly title: string; readonly detail: string } | null {
  const { run, missed } = view;
  if (missed) return { at: missed.at, title: 'Night Shift did not start', detail: missed.why };
  if (!run || run.status === 'running' || run.tasks.some((t) => t.status === 'done') || !problemsOf(run).length) return null;
  return { at: run.endedAt ?? run.startedAt, title: 'Night Shift got nothing done', detail: nightOutcome(run) };
}

export const DEFAULT_NIGHT_SETTINGS: NightSettings = {
  wake: '07:30', maxTasks: 5, reservePercent: 20, findIdeas: true, nightly: false, tidy: false, startAt: '23:30', notesDirs: [],
};

const clockTime = /^([01]\d|2[0-3]):[0-5]\d$/;
const clamp = (v: unknown, min: number, max: number, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback;

export function normalizeNightSettings(patch: unknown, base: NightSettings = DEFAULT_NIGHT_SETTINGS): NightSettings {
  const p = (patch && typeof patch === 'object' ? patch : {}) as Record<string, unknown>;
  const flag = (k: 'findIdeas' | 'nightly' | 'tidy') => (typeof p[k] === 'boolean' ? (p[k] as boolean) : base[k]);
  const time = (k: 'wake' | 'startAt') => (typeof p[k] === 'string' && clockTime.test(p[k] as string) ? (p[k] as string) : base[k]);
  return {
    wake: time('wake'),
    startAt: time('startAt'),
    maxTasks: clamp(p.maxTasks, 1, 12, base.maxTasks),
    reservePercent: clamp(p.reservePercent, 0, 90, base.reservePercent),
    findIdeas: flag('findIdeas'),
    nightly: flag('nightly'),
    tidy: flag('tidy'),
    notesDirs: Array.isArray(p.notesDirs)
      ? [...new Set(p.notesDirs.filter((d): d is string => typeof d === 'string' && d.startsWith('/')))].slice(0, 8)
      : base.notesDirs,
  };
}

/** The last time the clock showed `hhmm`, now included. */
export function lastClock(hhmm: string, now: Date): Date {
  const at = nextClock(hhmm, now);
  at.setDate(at.getDate() - 1);
  return at;
}

/** The next time the clock shows `hhmm`. */
export function nextClock(hhmm: string, now: Date): Date {
  const [h, m] = hhmm.split(':').map(Number);
  const at = new Date(now);
  at.setHours(h!, m!, 0, 0);
  if (at <= now) at.setDate(at.getDate() + 1);
  return at;
}
