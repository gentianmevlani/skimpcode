/**
 * Reading a question for the desktop: which of the owner's widgets it names, and the words for the period an answer shows.
 * Pure, so the prompt and its tests load no widgets.
 */
import { describeRange, isWriteRequest, resolveGrammar, type DateRange } from '../../../../packages/morph/src/index.js';
import { WIDGET_FEED_IDS, type FeedId, type FeedRange } from '../../shared/integration-feeds';
import { coreFiveCatalog } from '../data/core-five';
import { looksLikeQuestion, understand } from '../answers/understand';
import { dayToolHeard } from '../day-tools/heard';
import { feedWidgetId, homeId } from './home-widget-ids';

/** A question about money means Stripe's number once Stripe is connected; a feed value is never written into the store. */
export const TOOL_ANSWERS: Readonly<Record<string, FeedId>> = { revenue_this_month: 'stripe' };

/** Names that are also plain English: they count only after a word like "show". */
const PLAIN_ENGLISH = new Set(['together', 'email', 'inbox', 'mail', 'resend', 'linear', 'neon', 'news', 'videos', 'music', 'markets', 'timer']);
const SHOW = /^(?:morf[,\s]+)?(?:show|open|see|pull up|bring up|display|check|look at|go to|give me|get me)\b/;

const NAMES: readonly (readonly [name: string, widgetId: string])[] = [
  ...WIDGET_FEED_IDS.map((id) => [id, feedWidgetId(id)] as const),
  ['email', homeId('email')], ['my email', homeId('email')], ['inbox', homeId('email')], ['gmail', homeId('email')], ['mail', homeId('email')],
  ['hacker news', homeId('news')], ['hn', homeId('news')], ['news', homeId('news')],
  ['contractor videos', homeId('hn-videos')], ['construction videos', homeId('hn-videos')], ['hacker news videos', homeId('hn-videos')], ['hn videos', homeId('hn-videos')], ['hackertube', homeId('hn-videos')], ['hacker tube', homeId('hn-videos')], ['videos', homeId('hn-videos')],
  // "My numbers" is the top card's Your numbers again (owner, 2026-11-12); Stack pulse answers to its own name.
  ['my numbers', homeId('numbers')], ['your numbers', homeId('numbers')], ['stack pulse', homeId('stack-pulse')],
  ['markets', homeId('markets')], ['stock market', homeId('markets')], ['stocks', homeId('markets')],
  ['calendar', homeId('calendar')],
  ['music', homeId('music')],
  ['twitter', homeId('social-x')], ['my x', homeId('social-x')],
  ['reddit', homeId('social-reddit')],
  ['calculator', homeId('calculator')],
  // The small ones (GlanceWidgets): their names, and the plain questions they answer at a glance. Not "clock" or "date"
  // alone: "who is on the clock", "the date of the Baker inspection" are the business's own questions.
  ['world clock', homeId('world-clock')], ['time zones', homeId('world-clock')], ['what time is it in', homeId('world-clock')],
  ['a clock', homeId('clock')], ['clock widget', homeId('clock')], ['what time is it', homeId('clock')],
  ['date widget', homeId('date')], ["today's date", homeId('date')], ['todays date', homeId('date')], ['what day is it', homeId('date')],
  ['weather', homeId('weather')],
  ['focus timer', homeId('focus-timer')], ['pomodoro', homeId('focus-timer')], ['timer', homeId('focus-timer')], ['a timer', homeId('focus-timer')],
  // Notes is the pad on the desktop. Not "notes" alone: "the notes on the Baker job" is the business's own.
  ['notes widget', homeId('notes')], ['take a note', homeId('notes')], ['notepad', homeId('notes')], ['note pad', homeId('notes')], ['scratchpad', homeId('notes')], ['scratch pad', homeId('notes')], ['sticky note', homeId('notes')],
  ['next up', homeId('next-up')],
];
/** Longest first: "hacker news videos" is not the news. */
const BY_LENGTH = [...NAMES].sort((a, b) => b[0].length - a[0].length);

const mentions = (text: string, name: string): boolean => {
  const at = text.indexOf(name);
  if (at < 0) return false;
  const before = text[at - 1];
  const after = text[at + name.length];
  return !(before && /[a-z0-9]/.test(before)) && !(after && /[a-z0-9]/.test(after));
};

/** The desktop widget the owner named, or null when they asked something else. */
export function askedHomeWidget(said: string): string | null {
  const text = said.toLowerCase().trim();
  const showing = SHOW.test(text);
  for (const [name, widgetId] of BY_LENGTH) {
    if (mentions(text, name) && (showing || !PLAIN_ENGLISH.has(name))) return widgetId;
  }
  return null;
}

/** "Add a focus timer", "start a pomodoro", "put a clock on my desktop": one of the small widgets, not a record to write. */
const ADD_WIDGET = /^(?:morf[,\s]+)?(?:please\s+)?(?:can you\s+)?(?:add|put|start|set up|take)\s+(?:a |an |the |my )?(.+?)(?:\s+(?:widget|card))?(?:\s+(?:to|on) (?:my|the) desktop)?[.!?]*$/;
/** The whole of what follows "add" must be one of these, so "clock" and "date" are safe here. */
const ADDABLE: ReadonlyMap<string, string> = new Map([
  ['clock', 'clock'], ['world clock', 'world-clock'], ['date', 'date'], ['weather', 'weather'], ['focus timer', 'focus-timer'], ['timer', 'focus-timer'], ['pomodoro', 'focus-timer'],
  // "Add a notes widget", "take a note": the pad itself. "Add a note to the Baker job" is more than these words, so it is not.
  ['notes', 'notes'], ['note', 'notes'], ['notepad', 'notes'], ['sticky note', 'notes'], ['scratchpad', 'notes'],
  ['numbers', 'numbers'], ['your numbers', 'numbers'], ['next up', 'next-up'], ['calculator', 'calculator'],
]);
export function addedGlanceWidget(said: string): string | null {
  const kind = ADDABLE.get(ADD_WIDGET.exec(said.toLowerCase().trim())?.[1] ?? '');
  return kind ? homeId(kind) : null;
}

/**
 * Whether a question typed at the notch is one the desktop shows, so Morf turns into it there. Words only, no model: the
 * notch has to know at once. "Go to" stays with the notch, which opens the owner's browser.
 */
export function answersOnDesktop(said: string): boolean {
  if (/^(?:morf[,\s]+)?go to\b/i.test(said.trim())) return false;
  if (addedGlanceWidget(said)) return true;
  // A day tool's own words ("read my whiteboard", "print tomorrow's sheet", "closing time…"): its panel is on the desktop.
  if (dayToolHeard(said)) return true;
  // A question that holds a write verb is still a question ("what did I charge the Hendersons"), as on the desktop's own prompt.
  if (isWriteRequest(said) && !looksLikeQuestion(said)) return false;
  if (askedHomeWidget(said) !== null || resolveGrammar(said, coreFiveCatalog).ok) return true;
  // A business question Morf has an answer for: he turns into it on the desktop. Anything vaguer stays with the notch.
  return understand(said, { now: new Date() }).ok;
}

const PERIOD_IN_TITLE = /\b(?:today|this (?:week|month|quarter|year))\b/i;
const PERIOD_WORDS: Readonly<Record<string, string>> = {
  today: 'today',
  week: 'this week',
  month: 'this month',
  quarter: 'this quarter',
  ytd: 'this year',
  last_30d: 'the last 30 days',
  next_30d: 'the next 30 days',
};

/** A widget's title says one period; an answer may show another. The title must say what the number covers. */
export function answerTitle(title: string, range: unknown, now: Date, timeZone?: string): string {
  if (!PERIOD_IN_TITLE.test(title)) return title;
  if (typeof range === 'string') return PERIOD_WORDS[range] ? title.replace(PERIOD_IN_TITLE, PERIOD_WORDS[range]) : title;
  if (range && typeof range === 'object') return title.replace(PERIOD_IN_TITLE, `for ${describeRange(range as DateRange, now, timeZone)}`);
  return title;
}

/** A question's period in a tool's own ranges; undefined leaves the owner's saved range. */
export function feedRangeFor(range: unknown): FeedRange | undefined {
  if (range === 'today') return '24h';
  if (range === 'week') return '7d';
  if (range === 'month' || range === 'last_30d') return '30d';
  return undefined;
}
