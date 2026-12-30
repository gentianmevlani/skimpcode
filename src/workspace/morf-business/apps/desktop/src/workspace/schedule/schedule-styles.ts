/**
 * How a business's printed schedule looks (owner, 2026-11-16: "lets have different style templates to choose from"):
 * four templates for the same week, kept per business on this Mac. The week on the board stays the grid it is edited on;
 * the style is what Export PDF prints and what the Preview shows (schedule-page.ts draws them).
 */
import { createStore } from '../../widget-runtime/registry';

export const SCHEDULE_STYLES = [
  { id: 'grid', name: 'Grid', blurb: 'People down, days across, hours at the end' },
  { id: 'timeline', name: 'Timeline', blurb: 'Each day as bars across the hours' },
  { id: 'roster', name: 'Roster', blurb: 'A card for each day, who works when' },
  { id: 'poster', name: 'Poster', blurb: 'Big type for the back-room wall' },
] as const;

export type ScheduleStyleId = (typeof SCHEDULE_STYLES)[number]['id'];
export const DEFAULT_SCHEDULE_STYLE: ScheduleStyleId = 'grid';
export const isScheduleStyle = (v: unknown): v is ScheduleStyleId => typeof v === 'string' && SCHEDULE_STYLES.some((s) => s.id === v);
export const scheduleStyleName = (id: ScheduleStyleId): string => SCHEDULE_STYLES.find((s) => s.id === id)!.name;

const STYLE_WORDS: Readonly<Record<string, ScheduleStyleId>> = {
  grid: 'grid', table: 'grid', spreadsheet: 'grid',
  timeline: 'timeline', bars: 'timeline', gantt: 'timeline',
  roster: 'roster', cards: 'roster', list: 'roster', daily: 'roster',
  poster: 'poster', wall: 'poster', big: 'poster', large: 'poster',
};
const NAME = Object.keys(STYLE_WORDS).join('|');
const AS_STYLE = new RegExp(`\\b(?:in|use|using|with|switch(?: it)? to|change(?: it)? to|make it|try|go with|as)?\\s*(?:the\\s+|a\\s+)?(${NAME})\\s+(?:style|template|look|layout|design|view|version)\\b`, 'i');
const STYLE_AS = new RegExp(`\\b(?:style|template|look|layout|design)\\s*(?:to|:|=|as)?\\s*(?:the\\s+|a\\s+)?(${NAME})\\b`, 'i');
const USE_NAME = /\b(?:use|switch(?: it)? to|change(?: it)? to|try|go with|make it)\s+(?:the\s+|a\s+)?(grid|timeline|roster|poster)\b/i;

/** The style the words ask for, and the words that asked; null when they name none. */
export function scheduleStyleInWords(words: string): { readonly style: ScheduleStyleId; readonly said: string } | null {
  const m = AS_STYLE.exec(words) ?? STYLE_AS.exec(words) ?? USE_NAME.exec(words);
  if (!m) return null;
  return { style: STYLE_WORDS[m[1]!.toLowerCase()]!, said: m[0] };
}

type Store = Pick<Storage, 'getItem' | 'setItem'> | null;
type Reads = Pick<Storage, 'getItem'> | null;
const KEY = 'morf.schedule-style.v1';
const local = (): Storage | null => { try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; } };

export const scheduleStyleTick = createStore(0);

export function loadScheduleStyle(scope: string, storage: Reads = local()): ScheduleStyleId {
  try { const v = storage?.getItem(`${KEY}:${scope}`); return isScheduleStyle(v) ? v : DEFAULT_SCHEDULE_STYLE; } catch { return DEFAULT_SCHEDULE_STYLE; }
}

export function saveScheduleStyle(scope: string, style: ScheduleStyleId, storage: Store = local()): boolean {
  try { storage?.setItem(`${KEY}:${scope}`, style); } catch { return false; }
  scheduleStyleTick.set((n) => n + 1);
  return storage !== null;
}
