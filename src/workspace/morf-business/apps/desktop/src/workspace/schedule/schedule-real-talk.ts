/**
 * Talk first (owner, 2026-11-18: "the user can still talk to Morf and Morf can morph into the software as the conversation
 * goes on"): the real-schedule pieces read from the owner's words into a proposal, shown on the week to keep or not, the
 * same way "two people on Saturdays" is (schedule-words.ts). What this file doesn't recognise goes on to that reader.
 *
 *   "Maya's off Friday"                               → time off, her Friday shift open
 *   "Sam is on vacation the 22nd to the 26th"         → time off (vacation), his shifts then open
 *   "Jo can't work mornings", "Ana can only work 9 to 3" → availability
 *   "give everyone a 30 minute break"                 → a break on each shift
 *   "Leo closes Saturday 10pm to 2am"                 → a shift ending the next day
 *   "repeat Tuesday's shifts every week until March"  → the same shifts on later weeks
 *
 * Pure: it reads the week in hand and returns what would change; nothing is kept here.
 */
import { clockOf, DAY_WORD, dayIndex, joinNames, namedIn, proposeFromWords, type Proposed, type WeekInHand } from './schedule-words';
import {
  addDays, availableOn, breakOf, breakText, clockText, DAY_NAMES, endOnDay, isDay, MAX_REPEAT_WEEKS, newShiftId, newTimeOffId, repeatedWeekly, sameName, shiftProblem,
  shortClock, sorted, spanOf, TIME_OFF_WORDS, timeOffText, weekdayOf, weekDays, withAvailability, withTimes,
  type Availability, type DayHours, type Shift, type TimeOff, type TimeOffKind,
} from './shifts';

export interface BookInHand extends WeekInHand {
  readonly timeOff?: readonly TimeOff[];
  readonly availability?: readonly Availability[];
  /** Every shift in the book, so a repeat never adds one that is already there. */
  readonly all?: readonly Shift[];
}

/** The owner's words as a proposal: the real-schedule readings first, then the week reader's. */
export function proposeTalk(said: string, inHand: BookInHand, id: () => string = newShiftId, offId: () => string = newTimeOffId): Proposed {
  return realProposal(said, inHand, id, offId) ?? proposeFromWords(said, inHand, id);
}

const MONTH_WORDS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
const monthOf = (w: string): number => MONTH_WORDS.indexOf(w.slice(0, 3)) + 1;
const civil = (y: number, m: number, d: number): string => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const TIME = '(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm|a\\.m\\.|p\\.m\\.|a|p)?(?![a-z])';
const TIMES = new RegExp(`\\b(?:from\\s+)?${TIME}\\s*(?:-|–|—|to|till|until)\\s*${TIME}(?![\\d:])`);
const NUMBER_WORDS: Readonly<Record<string, number>> = { fifteen: 15, twenty: 20, thirty: 30, 'forty-five': 45, 'forty five': 45, sixty: 60, ninety: 90 };

const people = (text: string, inHand: WeekInHand): string[] =>
  namedIn(text, inHand.people.filter((p) => !new RegExp(`^${DAY_WORD}(?:'s)?$`).test(p.toLowerCase())));
const daysIn = (text: string): { days: number[]; plural: boolean } => {
  const out: number[] = [];
  let plural = false;
  for (const m of text.matchAll(new RegExp(`\\b${DAY_WORD}\\b`, 'g'))) { out.push(dayIndex(m[1]!)); if (/s$/.test(m[0]) && !/'s$/.test(m[0])) plural = true; }
  if (/\bweekends?\b/.test(text)) { out.push(6, 0); plural = true; }
  if (/\bweekdays?\b/.test(text)) { out.push(1, 2, 3, 4, 5); plural = true; }
  return { days: [...new Set(out)], plural };
};
const weekDay = (monday: string, weekday: number): string => weekDays(monday).find((d) => weekdayOf(d) === weekday)!;
const shiftWord = (n: number) => `${n} shift${n === 1 ? '' : 's'}`;
const ok = (said: string, inHand: WeekInHand, shifts: readonly Shift[], lines: readonly string[], more: Partial<{ changed: number; later: Shift[]; book: { timeOff?: TimeOff[]; availability?: Availability[] } }> = {}): Proposed => {
  const before = new Set(inHand.shifts.map((s) => s.id));
  const after = new Set(shifts.map((s) => s.id));
  return { ok: true, proposal: { said, shifts: sorted(shifts), lines, added: shifts.filter((s) => !before.has(s.id)).length, removed: inHand.shifts.filter((s) => !after.has(s.id)).length, ...more } };
};

function realProposal(said: string, inHand: BookInHand, id: () => string, offId: () => string): Proposed | null {
  const words = said.trim();
  const t = ` ${words.toLowerCase().replace(/[’‘]/g, "'").replace(/[.!?]+$/, '')} `;
  return breaks(words, t, inHand)
    ?? repeat(words, t, inHand, id)
    ?? overnight(words, t, inHand, id)
    ?? availability(words, t, inHand)
    ?? timeOff(words, t, inHand, offId);
}

// ── Breaks ────────────────────────────────────────────────────────────────────────────────────────────────────────────

function breakMinutesIn(t: string): number | null {
  if (/\b(?:no|without|take away|remove|drop)\b[^.]*\bbreaks?\b/.test(t)) return 0;
  const n = /\b(\d{1,3})\s*-?\s*(?:min(?:ute)?s?|m)\b/.exec(t);
  if (n) return Number(n[1]);
  if (/\bhalf(?:[- ]an?)?[- ]hour\b/.test(t)) return 30;
  if (/\b(?:an?|one|1)\s*-?\s*hours?\b|\b1\s*h\b/.test(t)) return 60;
  for (const [w, v] of Object.entries(NUMBER_WORDS)) if (new RegExp(`\\b${w}\\b`).test(t)) return v;
  return null;
}

function breaks(said: string, t: string, inHand: WeekInHand): Proposed | null {
  if (!/\bbreaks?\b/.test(t)) return null;
  const minutes = breakMinutesIn(t);
  if (minutes === null) return { ok: false, say: 'How long a break? Say it like “give everyone a 30 minute break”.' };
  if (minutes > 240) return { ok: false, say: 'A break can be 4 hours at most.' };
  const names = people(t, inHand);
  const { days } = daysIn(t);
  const mine = (s: Shift) => (!names.length || names.some((n) => sameName(n, s.person))) && (!days.length || days.includes(weekdayOf(s.day)));
  let changed = 0;
  let short = 0;
  const shifts = inHand.shifts.map((s) => {
    if (!mine(s) || breakOf(s) === minutes) return s;
    if (minutes && minutes >= spanOf(s)) { short++; return s; }
    changed++;
    return withTimes(s, s.start, s.end, minutes);
  });
  const who = names.length ? joinNames(names) : 'Everyone';
  if (!changed) return { ok: false, say: short ? 'Those shifts are too short for that break.' : minutes ? `${who} already ${names.length > 1 ? 'have' : 'has'} a ${breakText(minutes)} on every shift.` : 'There are no breaks to take off.' };
  const line = minutes
    ? `${who} ${names.length > 1 ? 'get' : 'gets'} a ${breakText(minutes)}, unpaid, on ${shiftWord(changed)}.${short ? ` ${shiftWord(short)} too short for it.` : ''}`
    : `No breaks on ${shiftWord(changed)} now.`;
  return ok(said, inHand, shifts, [line], { changed });
}

// ── Shifts past midnight ──────────────────────────────────────────────────────────────────────────────────────────────

function overnight(said: string, t: string, inHand: WeekInHand, id: () => string): Proposed | null {
  const m = TIMES.exec(t);
  if (!m) return null;
  const start = clockOf(m[1]!, m[2], m[3]?.replace(/\./g, ''), null);
  const raw = start === null ? null : clockOf(m[4]!, m[5], m[6]?.replace(/\./g, ''), start);
  if (start === null || raw === null || raw > start || start >= 1440) return null;
  // "10pm to 2am": the end is before the start, so it runs past midnight. ("12am" as an end reads as 24:00 above.)
  const end = raw;
  const names = people(t, inHand);
  const { days } = daysIn(t.replace(m[0], ' '));
  if (!names.length || !days.length) return null;
  const role = /\bcloses\b|\bclosing\b/.test(t) ? 'Closes' : /\bopens\b|\bopening\b/.test(t) ? 'Opens' : '';
  let shifts = [...inHand.shifts];
  const put: string[] = [];
  for (const weekday of days) {
    const day = weekDay(inHand.monday, weekday);
    for (const person of names) {
      const s: Shift = { id: id(), person, day, start, end, role, overnight: true };
      if (shiftProblem(s)) return { ok: false, say: shiftProblem(s)! };
      shifts = shifts.filter((x) => !(x.day === day && sameName(x.person, person)));
      shifts.push(s);
    }
    put.push(DAY_NAMES[weekday]!);
  }
  return ok(said, inHand, shifts, [`${joinNames(names)} ${role === 'Closes' ? 'closes' : role === 'Opens' ? 'opens' : 'works'} ${joinNames(put)}, ${clockText(start)} to ${clockText(end)} the next day.`]);
}

// ── Availability ──────────────────────────────────────────────────────────────────────────────────────────────────────

function availability(said: string, t: string, inHand: BookInHand): Proposed | null {
  const cant = /\b(?:can'?t|cannot|can not|isn'?t able to|is not able to|doesn'?t|does not)\s+(?:work|do|come in|make)\b|\bisn'?t available\b|\bis not available\b|\bnot available\b/.test(t);
  const only = /\bcan\s+only\s+(?:work|do|come in)\b|\bonly\s+available\b|\bis\s+available\s+(?:from\s+)?\d/.test(t);
  if (!cant && !only) return null;
  const names = people(t, inHand);
  if (names.length !== 1) return names.length ? { ok: false, say: 'Tell me about one person at a time.' } : null;
  const person = names[0]!;
  const current = inHand.availability?.find((a) => sameName(a.person, person))?.days ?? {};
  const days: Partial<Record<number, DayHours>> = { ...current };
  const named = daysIn(t);
  const all = [0, 1, 2, 3, 4, 5, 6];
  let line: string;
  if (only) {
    const m = TIMES.exec(t);
    const start = m ? clockOf(m[1]!, m[2], m[3]?.replace(/\./g, ''), null) : null;
    const end = m && start !== null ? clockOf(m[4]!, m[5], m[6]?.replace(/\./g, ''), start) : null;
    if (start === null || end === null || end <= start) return { ok: false, say: `When can ${person} work? Say it like “${person} can only work 9 to 3”.` };
    for (const d of named.days.length ? named.days : all) days[d] = [start, end];
    line = `${person} can work ${clockText(start)} to ${clockText(end)}${named.days.length ? ` on ${joinNames(named.days.map((d) => `${DAY_NAMES[d]}s`))}` : ''}.`;
  } else if (/\bmornings?\b/.test(t)) {
    for (const d of named.days.length ? named.days : all) days[d] = [720, 1440];
    line = `${person} can't work mornings, so from noon on.`;
  } else if (/\b(?:evenings?|nights?|lates?)\b/.test(t)) {
    for (const d of named.days.length ? named.days : all) days[d] = [0, 1020];
    line = `${person} can't work evenings, so until 5 PM.`;
  } else if (named.days.length) {
    for (const d of named.days) days[d] = null;
    line = `${person} can't work ${joinNames(named.days.map((d) => `${DAY_NAMES[d]}s`))}.`;
  } else return null;
  const next = withAvailability(inHand.availability, person, days);
  const clash = inHand.shifts.filter((s) => {
    if (!sameName(s.person, person)) return false;
    const w = availableOn(next, person, s.day);
    return w === null || (w !== undefined && (s.start < w[0] || endOnDay(s) > w[1]));
  }).length;
  return ok(said, inHand, inHand.shifts, [`${line}${clash ? ` ${shiftWord(clash)} this week ${clash === 1 ? 'is' : 'are'} outside that.` : ''}`], { book: { availability: next } });
}

// ── Time off ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const KINDS: readonly (readonly [TimeOffKind, RegExp])[] = [
  ['sick', /\b(?:sick|ill|unwell|doctor'?s?)\b/],
  ['unpaid', /\bunpaid\b/],
  ['vacation', /\b(?:vacation|vacay|holiday|pto|trip|away)\b/],
  ['personal', /\b(?:off|personal|out|leave)\b/],
];

/** A day of the month near the week in hand: this month, or next when it is well past. */
function nearDay(inHand: WeekInHand, d: number, month: number | null): string | null {
  const [y, m] = inHand.monday.split('-').map(Number) as [number, number];
  if (month) {
    const year = month < m - 2 ? y + 1 : y;
    const day = civil(year, month, d);
    return isDay(day) && Number(day.slice(8)) === d ? day : null;
  }
  let day = civil(y, m, d);
  if (!isDay(day) || Number(day.slice(8)) !== d) return null;
  if (day < addDays(inHand.monday, -14)) day = m === 12 ? civil(y + 1, 1, d) : civil(y, m + 1, d);
  return isDay(day) ? day : null;
}

function datesIn(t: string, inHand: WeekInHand): { from: string; to: string; when: string } | null {
  const ord = '(\\d{1,2})(?:st|nd|rd|th)?';
  const range = new RegExp(`\\b(?:from\\s+)?(?:the\\s+)?(?:${MONTH}\\s+)?${ord}\\s*(?:-|–|—|to|through|thru|till|until)\\s*(?:the\\s+)?(?:${MONTH}\\s+)?${ord}\\b`).exec(t);
  if (range && (range[1] || range[3] || /\d(?:st|nd|rd|th)\b/.test(range[0]) || /\bthe\b/.test(range[0]))) {
    const from = nearDay(inHand, Number(range[2]), range[1] ? monthOf(range[1]) : null);
    let to = from ? nearDay({ ...inHand, monday: from }, Number(range[4]), range[3] ? monthOf(range[3]) : range[1] ? monthOf(range[1]) : null) : null;
    if (from && to && to < from) to = nearDay({ ...inHand, monday: addDays(from, 20) }, Number(range[4]), null);
    if (from && to && to >= from) return { from, to, when: '' };
  }
  const one = new RegExp(`\\b(?:on\\s+)?(?:the\\s+)?(?:${MONTH}\\s+${ord}|(\\d{1,2})(?:st|nd|rd|th))\\b`).exec(t);
  if (one) {
    const day = nearDay(inHand, Number(one[2] ?? one[3]), one[1] ? monthOf(one[1]) : null);
    if (day) return { from: day, to: day, when: '' };
  }
  const range2 = new RegExp(`\\b${DAY_WORD}\\s*(?:-|–|—|to|through|thru|till|until)\\s*${DAY_WORD}\\b`).exec(t);
  if (range2) {
    const a = weekDay(inHand.monday, dayIndex(range2[1]!));
    let b = weekDay(inHand.monday, dayIndex(range2[2]!));
    if (b < a) b = addDays(b, 7);
    return { from: a, to: b, when: `${DAY_NAMES[weekdayOf(a)]} to ${DAY_NAMES[weekdayOf(b)]}` };
  }
  const { days } = daysIn(t);
  if (days.length === 1) { const d = weekDay(inHand.monday, days[0]!); return { from: d, to: d, when: DAY_NAMES[days[0]!]! }; }
  if (/\b(?:all|this|the whole)\s+week\b/.test(t)) return { from: inHand.monday, to: addDays(inHand.monday, 6), when: 'all week' };
  return null;
}

function timeOff(said: string, t: string, inHand: BookInHand, offId: () => string): Proposed | null {
  const kind = KINDS.find(([, re]) => re.test(t))?.[0];
  if (!kind) return null;
  // "Maria off on Mondays" is every Monday this week, the week reader's; "nobody on Sunday" too.
  if (daysIn(t).plural) return null;
  const names = people(t, inHand);
  if (!names.length) return null;
  const when = datesIn(t, inHand);
  if (!when) return null;
  const h = /\b(\d{1,2}(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b/.exec(t);
  const hours = h ? Number(h[1]) : null;
  if (hours !== null && (hours <= 0 || hours > 24)) return { ok: false, say: 'A part day is 1 to 24 hours.' };
  const entries: TimeOff[] = names.map((person) => ({ id: offId(), person, from: when.from, to: when.to, kind, ...(hours ? { hours } : {}) }));
  // Whole days off open the shifts then; a part day leaves the shift for the owner to trim.
  const gone = hours ? [] : inHand.shifts.filter((s) => s.day >= when.from && s.day <= when.to && names.some((n) => sameName(n, s.person)));
  const shifts = inHand.shifts.filter((s) => !gone.includes(s));
  const who = joinNames(names);
  const what = kind === 'personal' ? 'off' : kind === 'sick' ? 'out sick' : kind === 'unpaid' ? 'off, unpaid,' : 'on vacation';
  const span = when.when || timeOffText(entries[0]!).replace(/^[A-Za-z]+, /, '').replace(/, .*$/, '');
  const head = `${who}${names.length === 1 ? "'s" : ' are'} ${what} ${span}${hours ? ` for ${hours} h` : ''}.`;
  const open = gone.length === 1 ? ` That ${shortClock(gone[0]!.start)}–${shortClock(gone[0]!.end)} is open now.` : gone.length ? ` ${shiftWord(gone.length)} then ${gone.length === 1 ? 'is' : 'are'} open now.` : '';
  return ok(said, inHand, shifts, [`${head}${open}`], { book: { timeOff: [...(inHand.timeOff ?? []), ...entries] } });
}

// ── Repeat ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** "until March" (the day before March 1), "until March 15", "until the 20th", "until 3/15". */
function untilIn(t: string, inHand: WeekInHand): string | null {
  const [y, m] = inHand.monday.split('-').map(Number) as [number, number];
  const md = new RegExp(`\\b(?:until|till|through|thru|to)\\s+${MONTH}(?:\\s+(\\d{1,2})(?:st|nd|rd|th)?)?\\b`).exec(t);
  if (md) {
    const month = monthOf(md[1]!);
    const year = month <= m && !(month === m && md[2]) ? y + 1 : y;
    if (md[2]) { const d = civil(year, month, Number(md[2])); return isDay(d) ? d : null; }
    return addDays(civil(year, month, 1), -1);
  }
  const slash = /\b(?:until|till|through|thru)\s+(\d{1,2})\/(\d{1,2})\b/.exec(t);
  if (slash) { const month = Number(slash[1]); const d = civil(month < m ? y + 1 : y, month, Number(slash[2])); return isDay(d) ? d : null; }
  const nth = /\b(?:until|till|through|thru)\s+the\s+(\d{1,2})(?:st|nd|rd|th)?\b/.exec(t);
  if (nth) return nearDay({ ...inHand, monday: addDays(inHand.monday, 7) }, Number(nth[1]), null);
  const weeks = /\bfor\s+(\d{1,2}|two|three|four|five|six|eight|ten|twelve)\s+(?:more\s+)?weeks\b/.exec(t);
  if (weeks) {
    const n = Number(weeks[1]) || { two: 2, three: 3, four: 4, five: 5, six: 6, eight: 8, ten: 10, twelve: 12 }[weeks[1]!]!;
    return addDays(inHand.monday, 7 * n + 6);
  }
  return null;
}

function repeat(said: string, t: string, inHand: BookInHand, id: () => string): Proposed | null {
  if (!/\b(?:repeat|recur|every\s+week|weekly)\b/.test(t) || /\blast\s+week\b/.test(t)) return null;
  const until = untilIn(t, inHand);
  if (!until) return { ok: false, say: 'Until when? Say it like “repeat Tuesday’s shifts every week until March”.' };
  const names = people(t, inHand);
  const { days } = daysIn(t);
  const source = inHand.shifts.filter((s) => (!days.length || days.includes(weekdayOf(s.day))) && (!names.length || names.some((n) => sameName(n, s.person))));
  const which = joinNames(days.map((d) => DAY_NAMES[d]!));
  if (!source.length) return { ok: false, say: `There are no ${days.length ? `${which} ` : ''}shifts this week to repeat.` };
  const all = inHand.all ?? inHand.shifts;
  const later: Shift[] = [];
  for (const s of source) {
    for (const copy of repeatedWeekly(s, until, id).slice(1, MAX_REPEAT_WEEKS)) {
      if ([...all, ...later].some((x) => x.day === copy.day && sameName(x.person, copy.person) && x.start === copy.start)) continue;
      later.push(copy);
    }
  }
  if (!later.length) return { ok: false, say: 'Those shifts are already on the weeks after this one.' };
  const last = later.reduce((a, s) => (s.day > a ? s.day : a), later[0]!.day);
  const [, lm, ld] = last.split('-').map(Number) as [number, number, number];
  const month = `${MONTH_WORDS[lm - 1]![0]!.toUpperCase()}${MONTH_WORDS[lm - 1]!.slice(1)}`;
  const whose = `${names.length ? `${joinNames(names)}'s ` : ''}${shiftWord(source.length)}${days.length ? ` on ${joinNames(days.map((d) => `${DAY_NAMES[d]}s`))}` : ''}`;
  return ok(said, inHand, inHand.shifts, [`${whose[0]!.toUpperCase()}${whose.slice(1)} repeat every week through ${month} ${ld}: ${later.length} more.`], { later });
}

