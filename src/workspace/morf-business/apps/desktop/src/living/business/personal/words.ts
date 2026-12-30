/**
 * Plain words about the owner's week, read into one small command. Deterministic: no model, so a day or a time can
 * never be anything the owner did not say.
 */
import { addDays, dayDate, isoDay } from './model';

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const ABBR: Record<string, number> = { sun: 0, mon: 1, tue: 2, tues: 2, wed: 3, thu: 4, thur: 4, thurs: 4, fri: 5, sat: 6 };
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH_RE = `(${MONTHS.join('|')}|${MONTHS.map((m) => m.slice(0, 3)).join('|')})\\.?`;
const DAY_WORD = `(?:${WEEKDAYS.join('|')}|${Object.keys(ABBR).join('|')})`;

export interface DayRead { readonly day: string; /** The words with the day phrase taken out. */ readonly rest: string; /** "next week" and the like name no single day. */ readonly weekOf?: true }

const strip = (text: string, m: RegExpExecArray) => `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`.replace(/\s+/g, ' ').replace(/\s+([,.!?])/g, '$1').trim();
const weekdayIndex = (w: string) => { const i = WEEKDAYS.indexOf(w); return i >= 0 ? i : ABBR[w]!; };

/** The first day the words name, counted from `now`: "tomorrow", "Thursday", "next Friday", "in 3 days", "Nov 20". */
export function readDay(text: string, now: Date): DayRead | null {
  const today = isoDay(now);
  const t = text;
  let m: RegExpExecArray | null;
  if ((m = /\bday after tomorrow\b/i.exec(t))) return { day: addDays(today, 2), rest: strip(t, m) };
  if ((m = /\b(?:tomorrow|tmrw|tmw)\b/i.exec(t))) return { day: addDays(today, 1), rest: strip(t, m) };
  if ((m = /\b(?:today|tonight|this (?:morning|afternoon|evening))\b/i.exec(t))) return { day: today, rest: strip(t, m) };
  if ((m = /\bin (\d{1,2}|a|one|two|three|four|five|six|seven) days?\b/i.exec(t))) {
    const n = /^\d/.test(m[1]!) ? Number(m[1]) : ['a', 'one', 'two', 'three', 'four', 'five', 'six', 'seven'].indexOf(m[1]!.toLowerCase()) || 1;
    return { day: addDays(today, Math.max(1, n)), rest: strip(t, m) };
  }
  if ((m = /\bnext week\b/i.exec(t))) return { day: addDays(today, 7 - now.getDay() + 1), rest: strip(t, m), weekOf: true };
  if ((m = /\bthis weekend\b/i.exec(t))) return { day: addDays(today, (6 - now.getDay() + 7) % 7), rest: strip(t, m) };
  if ((m = new RegExp(`\\b(next |this |on )?(${DAY_WORD})\\b`, 'i').exec(t))) {
    const target = weekdayIndex(m[2]!.toLowerCase());
    const ahead = (target - now.getDay() + 7) % 7;
    // "Friday" is the coming one (today when it is Friday); "next Friday" is never this week's.
    const days = /^next/i.test(m[1] ?? '') ? (ahead === 0 ? 7 : ahead + (ahead < 7 - now.getDay() + 1 && target !== 0 ? 7 : 0)) : ahead;
    return { day: addDays(today, days), rest: strip(t, m) };
  }
  const dated = new RegExp(`\\b${MONTH_RE}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b|\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH_RE}`, 'i').exec(t);
  if (dated) {
    const mon = (dated[1] ?? dated[4])!.toLowerCase().slice(0, 3);
    const dom = Number(dated[2] ?? dated[3]);
    const month = MONTHS.findIndex((x) => x.startsWith(mon));
    let year = now.getFullYear();
    let d = new Date(year, month, dom);
    if (isoDay(d) < today) { year += 1; d = new Date(year, month, dom); }
    if (d.getMonth() === month) return { day: isoDay(d), rest: strip(t, dated) };
  }
  return null;
}

export interface TimeRead { readonly time: string; readonly rest: string }

/** "at 3pm", "3:30 pm", "at 15:00", "at noon". Bare numbers are not times. */
export function readTime(text: string): TimeRead | null {
  let m = /\b(?:at |@ ?)?(noon|midday|midnight)\b/i.exec(text);
  if (m) return { time: /midnight/i.test(m[1]!) ? '00:00' : '12:00', rest: strip(text, m) };
  m = /\b(?:at |@ ?)?(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?(?=\W|$)/i.exec(text);
  if (m) {
    const h = Number(m[1]);
    const min = Number(m[2] ?? 0);
    if (h < 1 || h > 12 || min > 59) return null;
    return { time: `${String((h % 12) + (m[3]!.toLowerCase() === 'p' ? 12 : 0)).padStart(2, '0')}:${String(min).padStart(2, '0')}`, rest: strip(text, m) };
  }
  m = /\bat (\d{1,2}):(\d{2})\b/i.exec(text);
  if (m && Number(m[1]) < 24 && Number(m[2]) < 60) return { time: `${m[1]!.padStart(2, '0')}:${m[2]}`, rest: strip(text, m) };
  return null;
}

export type WeekCommand =
  | { readonly kind: 'show'; readonly next: boolean }
  | { readonly kind: 'add'; readonly title: string; readonly item: 'task' | 'event' | 'reminder'; readonly day: string | null; readonly time: string | null; readonly priority: boolean }
  | { readonly kind: 'move'; readonly what: string; readonly day: string; readonly time: string | null }
  | { readonly kind: 'done'; readonly what: string; readonly undo: boolean }
  | { readonly kind: 'priority'; readonly what: string; readonly on: boolean }
  | { readonly kind: 'remove'; readonly what: string }
  | { readonly kind: 'clear' };

/** Things that belong to the business's own records, so "add a customer" is never a task. */
const BUSINESS_OBJECT = /^(?:a |an |the |new )*(?:customers?|clients?|jobs?|projects?|invoices?|estimates?|bids?|expenses?|products?|orders?|suppliers?|vendors?|employees?|workers?|crew|payroll|quotes?|change orders?|rfis?|submittals?|subcontract\w*|materials?|inventory|sales?|payments?|payroll)\b/i;
const BUSINESS_ANY = /\b(?:invoice|estimate|bid|customer|job|project|expenses?|products?|supplier|payroll|change order|rfi|inventory|reservations?|restock\w*)\b/i;
const OWN_LIST = /\b(?:my (?:week|list|tasks?|to-?do(?:s| list)?|calendar|schedule|reminders?|agenda|priorities)|the week)\b/i;
const PRIORITY = /\b(?:as )?(?:a |an )?(?:high[- ])?priority\b|\bimportant\b|\burgent(?:ly)?\b|\bASAP\b/gi;

const tidy = (s: string) => s.replace(/\b(?:please|for me)\b/gi, '').replace(/\s+/g, ' ').replace(/^[\s,.:;-]+|[\s,.:;!?-]+$/g, '').trim();
const dropOwnList = (s: string) => tidy(s.replace(/\b(?:to|on|in|onto|into|for)\s+(?:my |the )?(?:week|list|tasks?|to-?do(?: list)?|calendar|schedule|reminders?|agenda)\b/gi, ''));

/**
 * What the words ask of the week, or null when they are about something else. `open` is true while the week is on
 * screen: then shorter words count ("add call the bank tomorrow", "dentist to Thursday").
 */
export function readWeekWords(said: string, now: Date, open: boolean): WeekCommand | null {
  const text = said.trim().replace(/\s+/g, ' ');
  const lower = text.toLowerCase();
  if (!text) return null;

  // Show the week. A question about the business's numbers for a week ("show me my sales for the week") is the
  // business answer's, not the personal week.
  const next = /\bnext week\b/.test(lower);
  const numbers = /\b(?:sales|sold|revenue|income|profit|billed|billing|invoices?|paid|owe[sd]?|owing|orders?|money|cash|spend|spent|costs?|expenses?|takings|tips|bookings?|jobs?)\b/.test(lower);
  if (!numbers && (
    /\b(?:organi[sz]e|plan|sort out|map out|clear up|get on top of|set up|show|see|open|pull up|look at|check)\b.{0,24}\b(?:my|the|this|next) (?:week|week ahead|days)\b/.test(lower) ||
    /\b(?:what(?:'s| is| do i have| have i got| am i doing)|how(?:'s| is| does)|where do i stand).{0,24}\b(?:my|this|next|the) (?:week|schedule|agenda|calendar)\b/.test(lower) ||
    /^(?:my |the |this |next )?(?:week|week ahead|weekly (?:plan|view)|weekly planner)\??$/.test(lower) ||
    /\b(?:week ahead|weekly planner|my agenda|what'?s on my plate|what do i have (?:on|this|next|coming up)|what'?s coming up this week)\b/.test(lower) ||
    /\b(?:i'?m|i am|feeling) (?:swamped|overwhelmed|all over the place|behind)\b.*\b(?:week|schedule|plate)\b/.test(lower) ||
    /\bhelp me (?:with|plan|organi[sz]e|get through|manage)\b.{0,16}\b(?:my )?(?:week|schedule|days|to-?do)/.test(lower) ||
    /\b(?:organi[sz]e|plan|sort out|map out|structure|prioriti[sz]e)\b.{0,12}\b(?:my|the|this) (?:day|days|schedule|tasks|to-?do list|to-?dos|time|workload|priorities)\b/.test(lower) ||
    /\b(?:help me|let'?s|i need to|i want to|can you help me) (?:get|stay|be|become) (?:more )?(?:organi[sz]ed|on top of things|on top of my week)\b/.test(lower)
  )) return { kind: 'show', next };

  // Clear what is done.
  if (/^(?:clear|remove|delete|tidy)(?: up)? (?:all )?(?:the )?(?:done|completed|finished|ticked) (?:tasks?|items?|things|ones)?(?: off)?(?: my (?:list|week))?$/.test(lower)) return { kind: 'clear' };

  // Move: "move the dentist to Thursday", "push my 2pm to tomorrow", "reschedule the call with Dana for next week".
  const mv = /^(?:please |can you |could you )?(?:move|push|reschedule|shift|bump|postpone|put off|delay)\s+(.+?)\s+(?:to|until|till|for|onto|back to)\s+(.+)$/i.exec(text);
  if (mv) {
    const when = readDay(mv[2]!, now);
    const time = readTime(mv[2]!)?.time ?? null;
    if (when) return { kind: 'move', what: tidy(mv[1]!), day: when.day, time };
  }
  // "Dentist to Thursday" while the week is up.
  const bare = open ? /^(.+?)\s+(?:to|on|until)\s+(.+)$/i.exec(text) : null;
  if (bare && !/^(?:add|remind|show|what|how)\b/i.test(text)) {
    const when = readDay(bare[2]!, now);
    if (when && !when.rest) return { kind: 'move', what: tidy(bare[1]!), day: when.day, time: readTime(bare[2]!)?.time ?? null };
  }

  // Priority.
  let m = /^(?:please )?(?:make|mark|flag|set|star)\s+(.+?)\s+(?:as |a |an |as a )?(?:(not|no longer) )?(?:high[- ])?(?:priority|important|urgent)$/i.exec(text) ?? /^(?:prioriti[sz]e|flag|star)\s+(.+)$/i.exec(text);
  if (m) return { kind: 'priority', what: tidy(m[1]!), on: !m[2] };
  m = /^(.+?)\s+is\s+(?:(not|no longer) )?(?:a |an )?(?:high[- ])?(?:priority|important|urgent)$/i.exec(text);
  if (m) return { kind: 'priority', what: tidy(m[1]!), on: !m[2] };
  m = /^(?:un-?flag|un-?star|deprioriti[sz]e)\s+(.+)$/i.exec(text);
  if (m) return { kind: 'priority', what: tidy(m[1]!), on: false };

  // Done.
  m = /^(?:please )?(?:mark|tick|check|cross|strike)\s+(?:off\s+)?(.+?)(?:\s+(?:as )?(?:done|complete[d]?|finished)|\s+off)?$/i.exec(text);
  if (m && /\b(?:done|complete[d]?|finished|off)\b/i.test(text) && !/^mark .* (?:paid|sent|lost|won)$/i.test(text)) return { kind: 'done', what: tidy(m[1]!), undo: false };
  m = /^(?:i(?:'ve| have)?\s+)?(?:done|finished|completed|called|booked|paid|sent|bought|picked up|handled|sorted|did)\s+(?:with\s+)?(.+)$/i.exec(text);
  if (m && (open || OWN_LIST.test(lower))) return { kind: 'done', what: tidy(m[1]!), undo: false };
  m = /^(?:i'?m )?(?:done|finished) with (.+)$/i.exec(text);
  if (m) return { kind: 'done', what: tidy(m[1]!), undo: false };
  m = /^(?:un-?do|re-?open|put back|not done)\s+(.+)$/i.exec(text) ?? /^(.+?)\s+(?:isn'?t|is not) (?:done|finished)(?: yet)?$/i.exec(text);
  if (m && (open || OWN_LIST.test(lower))) return { kind: 'done', what: tidy(m[1]!), undo: true };

  // Remove.
  m = /^(?:please )?(?:delete|remove|drop|scratch|cancel|forget|take off)\s+(.+?)$/i.exec(text);
  if (m && !BUSINESS_OBJECT.test(m[1]!) && (open || OWN_LIST.test(lower) || /\b(?:appointment|meeting|reminder|dentist|doctor)\b/i.test(lower))) return { kind: 'remove', what: dropOwnList(m[1]!) };

  // Add.
  const reminder = /^(?:please )?(?:remind me|remember|don'?t let me forget|don'?t forget)(?: to| about)?\s+(.+)$/i.exec(text);
  const add = /^(?:please |can you |could you )?(?:add|put|schedule|book|create|jot down|note|new|todo:?|to-?do:?)\s+(.+)$/i.exec(text);
  const body = reminder?.[1] ?? add?.[1] ?? null;
  if (body === null) return null;
  if (!reminder) {
    if (BUSINESS_OBJECT.test(body)) return null;
    // "Schedule the Riverside job" is the job's own business; "add dentist Friday" is the owner's.
    if (BUSINESS_ANY.test(body) && !OWN_LIST.test(lower)) return null;
  }
  let rest = body;
  const when = readDay(rest, now);
  if (when) rest = when.rest;
  const at = readTime(rest);
  if (at) rest = at.rest;
  const priority = PRIORITY.test(rest);
  PRIORITY.lastIndex = 0;
  rest = dropOwnList(rest.replace(PRIORITY, ''));
  rest = rest.replace(/^(?:a |an |the )?(?:new )?(?:task|reminder|event|appointment|to-?do|item)(?: to| for| called| named|:)?\s+/i, '').replace(/^(?:to|that i need to)\s+/i, '');
  rest = tidy(rest);
  if (!rest) return null;
  // Unclear words on their own are not a task: "add" with no day, no time, nothing from the owner's list or week.
  if (!reminder && !when && !at && !open && !OWN_LIST.test(lower)) return null;
  const title = rest.charAt(0).toUpperCase() + rest.slice(1);
  return { kind: 'add', title, item: at && !reminder ? 'event' : reminder ? 'reminder' : /\b(?:appointment|meeting|call with|lunch|dinner|dentist|doctor)\b/i.test(lower) && when ? 'event' : 'task', day: when?.day ?? null, time: at?.time ?? null, priority };
}

/** The first of the week's days that `dayDate` helper names, for tests and the surface. */
export const weekdayOf = (day: string) => WEEKDAYS[dayDate(day).getDay()]!;
