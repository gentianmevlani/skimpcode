/**
 * What the owner says about the schedule, read into steps for the Schedule maker (owner, 2026-11-16: "you should be able
 * to talk to morf about the whole thing and it gets its done"). One sentence can carry several:
 *
 *   "make next week's schedule: Maria 9 to 5 on weekdays, Ana Saturdays, and post it to the staff board"
 *     → week (next), propose ("Maria 9 to 5 on weekdays, Ana Saturdays"), post
 *   "copy last week", "keep it", "don't keep that", "use the poster style", "save it as a pdf", "take it down"
 *
 * The changes themselves are read by schedule-words.ts and shown on the grid to keep or not; posting puts the week on the
 * staff board as it is once the changes are kept.
 */
import { scheduleStyleInWords, type ScheduleStyleId } from './schedule-styles';

export type ScheduleAct =
  | { readonly kind: 'week'; readonly which: 'this' | 'next' | 'last' }
  | { readonly kind: 'propose'; readonly said: string }
  | { readonly kind: 'keep' }
  | { readonly kind: 'discard' }
  | { readonly kind: 'copy' }
  | { readonly kind: 'style'; readonly style: ScheduleStyleId }
  | { readonly kind: 'pdf' }
  | { readonly kind: 'post' }
  | { readonly kind: 'unpost' }
  | { readonly kind: 'calendar' }
  /** Close the business on the US federal holidays of the open week's year. */
  | { readonly kind: 'addHolidays' }
  /** Questions Morf answers in words: what the week costs, who is over the weekly hours. */
  | { readonly kind: 'cost' }
  | { readonly kind: 'overtime'; readonly hours: number | null }
  | { readonly kind: 'open' };

const LEAD = '(?:,?\\s*(?:and|then|also|&)?\\s*(?:please\\s+)?)';
const IT = '(?:it|this|that|them|the (?:schedule|week|shifts|rota|roster)|(?:this|next) week(?:\'s)?(?: (?:schedule|shifts))?)';
const BOARD = "(?:the\\s+)?(?:staff|team|crew|employee)(?:'s|s)?\\s+(?:board|page|app|screen|phones?)";

const STEPS: readonly (readonly [Exclude<ScheduleAct['kind'], 'week' | 'propose' | 'style'>, RegExp])[] = [
  ['unpost', new RegExp(`${LEAD}\\b(?:take|pull)\\s+(?:${IT}\\s+)?(?:down|off)(?:\\s+(?:of\\s+)?${BOARD})?\\b|${LEAD}\\b(?:un-?post|un-?publish)(?:\\s+${IT})?\\b`, 'i')],
  ['post', new RegExp(`${LEAD}\\b(?:post|put|publish|share|send|pin)\\s+(?:${IT}\\s+)?(?:up\\s+)?(?:on|to)\\s+${BOARD}\\b|${LEAD}\\b(?:post|publish)\\s+${IT}\\b|${LEAD}\\blet\\s+(?:the\\s+)?(?:staff|team|crew)\\s+see\\s+${IT}\\b`, 'i')],
  ['pdf', new RegExp(`${LEAD}\\b(?:save|export|make|download|print|keep|turn)\\s+(?:${IT}\\s+)?(?:as|to|into)?\\s*(?:an?\\s+)?pdf\\b|${LEAD}\\b(?:an?\\s+)?pdf(?:\\s+(?:of it|copy))?\\b|${LEAD}\\bprint\\s+${IT}\\b`, 'i')],
  ['calendar', new RegExp(`${LEAD}\\b(?:add|put)\\s+(?:${IT}\\s+)?(?:to|on|in)\\s+(?:my\\s+|the\\s+)?calendar\\b`, 'i')],
  ['copy', /\b(?:copy|repeat|reuse|carry over)\s+(?:over\s+)?(?:from\s+)?last\s+week(?:'s)?(?:\s+(?:schedule|shifts))?\b|\bsame\s+as\s+last\s+week\b/i],
  ['addHolidays', /\b(?:(?:add|put\s+in|mark|close\s+(?:on|for))|(?:we(?:'re|\s+are)\s+|we'll\s+be\s+)?closed\s+(?:on|for))\s+(?:the\s+)?(?:us\s+|u\.s\.\s+|federal\s+|public\s+|bank\s+|national\s+)*holidays\b/i],
  ['cost', /\b(?:what\s+(?:does|will|would)\s+.{0,30}\bcost\b|how\s+much\s+(?:does|will|is)\s+.{0,30}\b(?:cost|costing)\b|(?:labou?r|wage|payroll)\s+cost|cost\s+of\s+(?:the\s+)?(?:week|schedule|shifts))[^.?!]*/i],
  ['overtime', /\b(?:who(?:'s|\s+is)?|anyone|anybody|is\s+anyone|is\s+anybody)\s+(?:going\s+|getting\s+|working\s+|down\s+for\s+|scheduled\s+)?(?:over|past|more\s+than|above)\s+(\d{1,3})(?:\s*(?:h|hrs?|hours?))?\b[^.?!]*|\bovertime\s+risk\b|\bwho(?:'s|\s+is)?\s+(?:getting\s+|in\s+)?overtime\b/i],
  ['discard', /\b(?:don'?t\s+keep(?:\s+(?:it|that|those|them|these))?|discard(?:\s+(?:it|that|those|them))?|scrap\s+(?:it|that)|no,?\s+not\s+that|forget\s+(?:it|that|those changes))\b/i],
  ['keep', /^(?:ok(?:ay)?|yes|yep|yeah|great|perfect|good)?[,\s]*(?:keep\s+(?:it|them|that|those|these|the changes)|looks\s+good|that\s+works|lock\s+it\s+in|do\s+it)\b/i],
  ['open', /\b(?:make|build|create|plan|do|draft|write|set\s+up|open|show(?:\s+me)?|work\s+on|start|bring\s+up|pull\s+up)\s+(?:me\s+)?(?:up\s+)?(?:the|a|my|our|this\s+week'?s?|next\s+week'?s?|last\s+week'?s?)?\s*(?:new\s+)?(?:staff\s+|work\s+|shift\s+|weekly\s+)?(?:schedule|rota|roster|shifts)\b/i],
];

const WEEK = /\b(this|next|last|coming)\s+week(?:'s)?\b/i;
/** Words that are about who works when: days, times, counts, people off. */
const ABOUT = /\b(?:vacation|holiday|sick|unpaid|leave|breaks?|mornings?|evenings?|nights?|repeat|weekly|until|closes|available|can'?t\s+work|only\s+work|\d{1,2}(?:st|nd|rd|th))\b|\b(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\b|\bweek\s?(?:days?|ends?)\b|\b(?:every\s?day|daily|all week)\b|\b\d{1,2}(?::\d\d)?\s*(?:am|pm|a|p)?\s*(?:-|–|—|to|till|until)\s*\d|\b(?:noon|midnight|nobody|no one|everyone|everybody|people|person|off|opens?|closes?)\b/i;

const tidy = (s: string) => s.replace(/\s+/g, ' ').replace(/^[\s,.;:&-]+|[\s,.;:&-]+$/g, '').replace(/^(?:and|then|also|with)\s+/i, '').trim();

/** The steps the words ask for, in the order they should be done. */
export function readScheduleTalk(words: string): ScheduleAct[] {
  // Curly apostrophes, as a phone or a Mac types them ("next week’s"), read as straight ones.
  let t = ` ${words.trim().replace(/[’‘]/g, "'").replace(/[.!?]+$/, '')} `;
  const acts: ScheduleAct[] = [];
  const style = scheduleStyleInWords(t);
  if (style) t = t.replace(style.said, ' ');
  // The week to work on, read before the steps take their words ("make next week's schedule"); "copy last week" names
  // last week as where from, not the week to work on.
  const copyWords = STEPS.find(([k]) => k === 'copy')![1];
  const week = WEEK.exec(t.replace(copyWords, ' '));
  if (week) {
    const w = week[1]!.toLowerCase();
    acts.push({ kind: 'week', which: w === 'coming' ? 'next' : (w as 'this' | 'next' | 'last') });
  }
  const found = new Set<ScheduleAct['kind']>();
  let overHours: number | null = null;
  for (const [kind, pattern] of STEPS) {
    if (kind === 'post' && found.has('unpost')) continue;
    const m = pattern.exec(t);
    if (m) { found.add(kind); t = t.replace(m[0], ' '); if (kind === 'overtime' && m[1]) overHours = Number(m[1]); }
  }
  if (week) t = t.replace(WEEK, ' ');
  if (found.has('open')) acts.push({ kind: 'open' });
  if (found.has('copy')) acts.push({ kind: 'copy' });
  if (found.has('addHolidays')) acts.push({ kind: 'addHolidays' });
  if (found.has('cost')) acts.push({ kind: 'cost' });
  if (found.has('overtime')) acts.push({ kind: 'overtime', hours: overHours });
  const said = tidy(t.replace(/\b(?:for|on|the)\s*$/i, '').replace(/^\s*(?:for|with|:)\s*/i, ''));
  if (said && ABOUT.test(said)) acts.push({ kind: 'propose', said });
  if (found.has('discard')) acts.push({ kind: 'discard' });
  if (found.has('keep')) acts.push({ kind: 'keep' });
  if (style) acts.push({ kind: 'style', style: style.style });
  for (const kind of ['pdf', 'calendar', 'post', 'unpost'] as const) if (found.has(kind)) acts.push({ kind });
  return acts;
}

const QUESTION = /^(?:how|what|which|who|when|why|where|did|do|does|have|has|is|are|was|were)\b(?!.*\b(?:make|build|create|plan|draft|post)\b)/i;
const NAMES_SCHEDULE = /\b(?:schedule|rota|roster|shifts?)\b/i;

/**
 * Whether the words are for the Schedule maker. Anywhere: asking for the schedule to be made or opened, posting it to the
 * staff board, or naming the schedule with a step. While its tab is showing: any step it can do, or a change to the week.
 */
export function claimsScheduleTalk(words: string, onTab: boolean): boolean {
  const w = words.trim();
  if (!w) return false;
  // A kept schedule routine: "…like last time" about the schedule (any time on its tab), or "do the week schedule".
  const routine = /\b(?:like|same\s+as)\s+(?:the\s+)?last\s+time\b|\bthe\s+usual\b/i.test(w);
  if (routine && (onTab || NAMES_SCHEDULE.test(w) || /\bweek\b/i.test(w))) return true;
  if (/^(?:please\s+)?(?:run|do|use)\s+(?:the\s+|my\s+)?week\s+schedule\b/i.test(w)) return true;
  const acts = readScheduleTalk(w);
  // Questions Morf answers from the schedule: what it costs, who is over the weekly hours.
  if (acts.some((a) => a.kind === 'cost' || a.kind === 'overtime') && (onTab || NAMES_SCHEDULE.test(w) || /\bweek\b|\bover\s+\d/i.test(w))) return true;
  if (QUESTION.test(w)) return false;
  if (onTab) return acts.length > 0;
  if (acts.some((a) => a.kind === 'open')) return true;
  if (NAMES_SCHEDULE.test(w)) return acts.some((a) => a.kind !== 'week');
  // The staff board named without the schedule: only putting the week on it or taking it off.
  return new RegExp(BOARD, 'i').test(w) && acts.some((a) => a.kind === 'post' || a.kind === 'unpost');
}
