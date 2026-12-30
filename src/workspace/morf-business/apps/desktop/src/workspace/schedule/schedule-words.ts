/**
 * "Ask Morf" on the Schedule maker: the owner's words ("two people on Saturdays, Maria not on Mondays", "Ana 9 to 5 on
 * weekdays", "nobody on Sunday") read into changes to the week, the way the invoice capability reads "make it net 30":
 * plainly, by rule, never guessed at. The result is a proposal, shown on the grid for the owner to keep or not; nothing
 * here keeps anything. What it can't read it says so, with examples.
 */
import { clockText, DAY_NAMES, hoursOn, minutesByPerson, newShiftId, sameName, sorted, weekdayOf, weekDays, type Availability, type Shift, type TimeOff, type WeekHours } from './shifts';

export interface WeekInHand {
  readonly monday: string;
  /** This week's shifts. */
  readonly shifts: readonly Shift[];
  /** Everyone on the schedule, in its order. */
  readonly people: readonly string[];
  readonly hours: WeekHours | null;
}

export interface Proposal {
  readonly said: string;
  /** The whole week as it would be. */
  readonly shifts: readonly Shift[];
  /** What changes, one plain line each. */
  readonly lines: readonly string[];
  readonly added: number;
  readonly removed: number;
  /** Shifts changed in place (a break given), counted apart from added and removed. */
  readonly changed?: number;
  /** Shifts on later weeks the change adds (a repeat), kept with the week. */
  readonly later?: readonly Shift[];
  /** Book pieces the change replaces whole: time off, availability (schedule-real-talk.ts). */
  readonly book?: { readonly timeOff?: readonly TimeOff[]; readonly availability?: readonly Availability[] };
}

export type Proposed = { readonly ok: true; readonly proposal: Proposal } | { readonly ok: false; readonly say: string };

export const ASK_EXAMPLES = ['two people on Saturdays', 'Maria not on Mondays', 'Ana 9 to 5 on weekdays', 'nobody on Sunday'];
const DIDNT_FOLLOW = `SkimpCode didn't follow that. Try “${ASK_EXAMPLES[0]}”, “${ASK_EXAMPLES[1]}” or “${ASK_EXAMPLES[2]}”.`;

// ── Reading the words ────────────────────────────────────────────────────────────────────────────────────────────────

export const DAY_WORD = '(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues?|weds?|thurs?|thu|fri|sat|sun)s?';
const DAY_INDEX: Readonly<Record<string, number>> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
export const dayIndex = (word: string): number => DAY_INDEX[word.slice(0, 3)]!;
/** A set of days as one mark: digits joined by "x", so no clause split, time or name ever reads inside it. */
const days = (list: readonly number[]) => `@d${[...new Set(list)].join('x')}@`;
const range = (a: number, b: number): number[] => { const out = [a]; for (let d = a; d !== b; ) { d = (d + 1) % 7; out.push(d); } return out; };

/** Day words to `@d1x2x3@` marks, lists and ranges joined, so "Saturdays and Sundays" is one set of days. */
function markDays(text: string): string {
  let t = text
    .replace(/\b(?:every ?day|each day|daily|all week|7 days(?: a week)?|the whole week)\b/g, days([0, 1, 2, 3, 4, 5, 6]))
    .replace(/\b(?:week ?days?)\b/g, days([1, 2, 3, 4, 5]))
    .replace(/\b(?:week ?ends?)\b/g, days([6, 0]))
    .replace(new RegExp(`\\b${DAY_WORD}\\s*(?:-|–|—|to|through|thru|till|until)\\s*${DAY_WORD}\\b`, 'g'), (_, a: string, b: string) => days(range(dayIndex(a), dayIndex(b))))
    .replace(new RegExp(`\\b${DAY_WORD}\\b`, 'g'), (_, a: string) => days([dayIndex(a)]));
  const join = /@d([\dx]+)@\s*(?:,|&|\+|\/|\band\b|\bor\b)\s*(?:on\s+)?@d([\dx]+)@/;
  for (let m = join.exec(t); m; m = join.exec(t)) t = t.replace(m[0], days([...m[1]!.split('x'), ...m[2]!.split('x')].map(Number)));
  return t;
}

const NUMBER: Readonly<Record<string, number>> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const COUNT = /\b(?:(at least|at most|no more than|only|just|max(?:imum)?)\s+)?(one|two|three|four|five|six|seven|eight|nine|ten|\d{1,2})\s+(?:people|persons|staff|workers|employees|folks|crew|of (?:us|them)|on (?:shift|staff)|person|worker|employee)\b/;
const NEGATE = /\b(?:not|off|never|no|without|doesn'?t|does not|isn'?t|is not|can'?t|cannot|won'?t|will not)\b/;
const NOBODY = /\b(?:no ?one|nobody|closed)\b/;
const EVERYONE = /\b(?:everyone|everybody|all (?:of )?(?:us|them|staff|the staff)|the (?:whole )?team|whole team)\b/;
const OPEN_TO_CLOSE = /\b(?:open(?:ing)? (?:to|till|until|-) clos(?:e|ing)|all day)\b/;
const TIME = '(\\d{1,2})(?::(\\d{2}))?\\s*(?:(am|pm|a\\.m\\.|p\\.m\\.|a|p)(?![a-z]))?';
const TIMES = new RegExp(`\\b(?:from\\s+)?${TIME}\\s*(?:-|–|—|to|till|until)\\s*${TIME}(?![\\d:])`);
const ROLE = /\bas (?:an? |the )?([a-z][a-z'&/ -]{0,40})/;

/** "noon" and "midnight" as times. */
const markTimes = (t: string) => t.replace(/\bnoon\b/g, '12pm').replace(/\bmidnight\b/g, '12am');

/** A clock time from its parts; `after` (the start) decides an unmarked end ("9 to 5" ends at 5 PM). */
export function clockOf(h: string, mi: string | undefined, half: string | undefined, after: number | null): number | null {
  let hour = Number(h);
  const minute = mi ? Number(mi) : 0;
  if (hour > 24 || minute > 59) return null;
  const pm = half?.startsWith('p');
  const am = half?.startsWith('a');
  if (pm && hour < 12) hour += 12;
  if (am && hour === 12) hour = after === null ? 0 : 24;
  if (!half && hour <= 12) {
    if (after === null) { if (hour < 7) hour += 12; } // "from 2" is 2 PM; nobody opens at 2 AM
    else if (hour * 60 + minute <= after && hour < 12) hour += 12; // "9 to 5": 5 PM
    else if (hour === 12 && after >= 12 * 60) hour = 24; // "6 to 12": midnight
  }
  const v = hour * 60 + minute;
  return v >= 0 && v <= 24 * 60 ? v : null;
}

function timesIn(text: string): { start: number; end: number; rest: string } | null {
  const m = TIMES.exec(text);
  if (!m) return null;
  const start = clockOf(m[1]!, m[2], m[3]?.replace(/\./g, ''), null);
  const end = start === null ? null : clockOf(m[4]!, m[5], m[6]?.replace(/\./g, ''), start);
  if (start === null || end === null || end <= start) return null;
  return { start, end, rest: text.replace(m[0], ' ') };
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The people a clause names: a full name first, then a first name only one person has. */
export function namedIn(text: string, people: readonly string[]): string[] {
  const hits: string[] = [];
  for (const p of people) {
    const full = new RegExp(`\\b${escape(p.toLowerCase())}\\b`);
    if (full.test(text)) { hits.push(p); continue; }
    const first = p.toLowerCase().split(/\s+/)[0]!;
    if (first.length < 2) continue;
    const sharing = people.filter((q) => q.toLowerCase().split(/\s+/)[0] === first);
    if (sharing.length === 1 && new RegExp(`\\b${escape(first)}(?:'s)?\\b`).test(text)) hits.push(p);
  }
  return hits;
}

type Who = { readonly kind: 'people'; readonly names: readonly string[] } | { readonly kind: 'everyone' } | { readonly kind: 'nobody' };

interface Clause {
  readonly text: string;
  readonly who: Who | null;
  readonly days: readonly number[] | null;
  readonly times: { readonly start: number; readonly end: number } | 'open' | null;
  readonly negate: boolean;
  readonly count: { readonly n: number; readonly mode: 'least' | 'most' } | null;
  readonly role: string;
}

function readClause(raw: string, people: readonly string[]): Clause | null {
  let text = raw.trim();
  if (!text) return null;
  let role = '';
  const r = ROLE.exec(text);
  if (r) { role = r[1]!.replace(/@d[\dx]+@.*$/, '').replace(/\s+(?:on|from|at|every|each)\b.*$/, '').trim(); text = text.replace(r[0], ' '); }
  let count: Clause['count'] = null;
  const c = COUNT.exec(text);
  if (c) {
    const n = NUMBER[c[2]!] ?? Number(c[2]);
    if (n > 0 && n <= 50) count = { n, mode: c[1] && !/at least/.test(c[1]) ? 'most' : 'least' };
    text = text.replace(c[0], ' ');
  }
  let times: Clause['times'] = null;
  const t = timesIn(text);
  if (t) { times = { start: t.start, end: t.end }; text = t.rest; } else if (OPEN_TO_CLOSE.test(text)) times = 'open';
  const dayMarks = [...text.matchAll(/@d([\dx]+)@/g)].flatMap((m) => m[1]!.split('x').map(Number));
  const named = namedIn(text, people);
  const who: Who | null = NOBODY.test(text) ? { kind: 'nobody' } : named.length ? { kind: 'people', names: named } : EVERYONE.test(text) ? { kind: 'everyone' } : null;
  const negate = who?.kind === 'nobody' || NEGATE.test(text.replace(/@d[\dx]+@/g, ' '));
  return { text: raw.trim(), who, days: dayMarks.length ? [...new Set(dayMarks)] : null, times, negate, count, role: role.slice(0, 80) };
}

/** Splits the words into clauses; one that only names people ("Maria and") lends them to the next. */
function clausesOf(said: string, people: readonly string[]): Clause[] {
  const text = markDays(markTimes(said.toLowerCase().replace(/[’‘]/g, "'")));
  const parts = text.split(/[;,.\n]|\b(?:and|but|also|then|plus)\b/).map((p) => p.trim()).filter(Boolean);
  const out: Clause[] = [];
  let lent: string[] = [];
  for (const part of parts) {
    const clause = readClause(part, people);
    if (!clause) continue;
    if (clause.who?.kind === 'people' && !clause.days && !clause.times && !clause.count && !clause.negate) { lent = [...lent, ...clause.who.names]; continue; }
    if (lent.length && clause.who?.kind === 'people') out.push({ ...clause, who: { kind: 'people', names: [...new Set([...lent, ...clause.who.names])] } });
    else if (lent.length && !clause.who) out.push({ ...clause, who: { kind: 'people', names: lent } });
    else out.push(clause);
    lent = [];
  }
  return out;
}

// ── Working out the week ─────────────────────────────────────────────────────────────────────────────────────────────

export const joinNames = (names: readonly string[]) => (names.length <= 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
const dayNames = (list: readonly string[]) => joinNames(list.map((d) => DAY_NAMES[weekdayOf(d)]!));

/** The hours a new shift on `day` gets when the words don't say: opening hours, else the day's usual shift, else 9 to 5. */
function usualTimes(day: string, week: readonly Shift[], hours: WeekHours | null): { start: number; end: number } {
  const open = hoursOn(hours, day);
  if (open) return { start: open[0], end: open[1] };
  const tally = new Map<string, number>();
  for (const s of week) if (s.day === day) tally.set(`${s.start}-${s.end}`, (tally.get(`${s.start}-${s.end}`) ?? 0) + 1);
  const best = [...tally.entries()].sort((a, b) => b[1] - a[1])[0];
  if (best) { const [a, b] = best[0].split('-').map(Number); return { start: a!, end: b! }; }
  return { start: 9 * 60, end: 17 * 60 };
}

/**
 * Reads the owner's words into a proposal for the week in hand. People named must be on the schedule; days are this
 * week's. Order: shifts set ("Ana 9 to 5 on weekdays"), then people taken off ("Maria not on Mondays"), then how many
 * work a day ("two people on Saturdays"), which never puts back someone just taken off.
 */
export function proposeFromWords(said: string, inHand: WeekInHand, id: () => string = newShiftId): Proposed {
  const words = said.trim();
  if (!words) return { ok: false, say: DIDNT_FOLLOW };
  if (words.length > 600) return { ok: false, say: 'That is a lot at once. Ask for one or two changes at a time.' };
  const clauses = clausesOf(words, inHand.people);
  const week = weekDays(inHand.monday);
  const onDays = (list: readonly number[] | null) => (list ? week.filter((d) => list.includes(weekdayOf(d))) : week);
  let shifts: Shift[] = [...inHand.shifts];
  const lines: string[] = [];
  const blocked = new Set<string>();
  const block = (person: string, day: string) => blocked.add(`${person.toLowerCase()}|${day}`);
  const isBlocked = (person: string, day: string) => blocked.has(`${person.toLowerCase()}|${day}`);
  const everyone = () => [...inHand.people];
  const namesOf = (who: Who | null) => (who?.kind === 'people' ? [...who.names] : everyone());
  let understood = 0;

  // 1. Shifts the words set: a person (or everyone) at a time on days. A closed day in a set of days ("every day") is
  //    skipped; a closed day named alone is the owner's call, and the grid warns about it.
  for (const c of clauses) {
    if (c.negate || c.count || !c.times || !c.who || c.who.kind === 'nobody') continue;
    understood++;
    const names = namesOf(c.who);
    const when = c.times === 'open' ? 'opening to closing' : `${clockText(c.times.start)} to ${clockText(c.times.end)}`;
    if (!c.days) { lines.push(`Which days should ${joinNames(names)} work ${when}? Say the days too, like “${ASK_EXAMPLES[2]}”.`); continue; }
    const set: string[] = [];
    const group = onDays(c.days).length > 1;
    for (const day of onDays(c.days)) {
      const open = hoursOn(inHand.hours, day);
      if (open === null && group) { lines.push(`You're closed on ${DAY_NAMES[weekdayOf(day)]}, so no one was put on then.`); continue; }
      const span = c.times === 'open' ? (open ? { start: open[0], end: open[1] } : null) : c.times;
      if (!span) { lines.push(`No opening hours are set for ${DAY_NAMES[weekdayOf(day)]}. Say the times, like “${ASK_EXAMPLES[2]}”.`); continue; }
      for (const person of names) {
        shifts = shifts.filter((s) => !(s.day === day && sameName(s.person, person)));
        shifts.push({ id: id(), person, day, start: span.start, end: span.end, role: c.role });
      }
      set.push(day);
    }
    if (set.length) lines.push(`${joinNames(names)}: ${when} on ${dayNames(set)}${c.role ? `, as ${c.role}` : ''}.`);
  }

  // 2. People taken off days: "Maria not on Mondays", "nobody on Sunday", "Maria off" (the whole week).
  for (const c of clauses) {
    if (!c.negate || !c.who || c.count) continue;
    if (c.who.kind === 'everyone' && !c.days) continue;
    understood++;
    const names = namesOf(c.who);
    const daysOff = onDays(c.days);
    const before = shifts.length;
    for (const day of daysOff) for (const person of names) block(person, day);
    shifts = shifts.filter((s) => !(daysOff.includes(s.day) && names.some((n) => sameName(n, s.person))));
    const gone = before - shifts.length;
    const whenText = c.days ? dayNames(daysOff) : 'this week';
    const taken = `${gone} shift${gone === 1 ? '' : 's'} taken off`;
    if (c.who.kind === 'nobody') lines.push(gone ? `Nobody on ${whenText}: ${taken}.` : `Nobody is on ${whenText} already.`);
    else lines.push(gone ? `${joinNames(names)} off on ${whenText}: ${taken}.` : `${joinNames(names)} already had no shifts on ${whenText}.`);
  }

  // 3. How many work a day: at least (people added, the fewest hours first) or at most (the most hours come off first).
  for (const c of clauses) {
    if (!c.count || c.negate) continue;
    understood++;
    for (const day of onDays(c.days)) {
      const working = [...new Set(shifts.filter((s) => s.day === day).map((s) => s.person))];
      const hours = minutesByPerson(shifts);
      const dayName = DAY_NAMES[weekdayOf(day)];
      if (c.count.mode === 'most') {
        if (working.length <= c.count.n) continue;
        const off = [...working].sort((a, b) => (hours.get(b) ?? 0) - (hours.get(a) ?? 0)).slice(0, working.length - c.count.n);
        shifts = shifts.filter((s) => !(s.day === day && off.includes(s.person)));
        lines.push(`${dayName}: ${joinNames(off)} taken off, so ${c.count.n} ${c.count.n === 1 ? 'person works' : 'people work'}.`);
        continue;
      }
      if (working.length >= c.count.n) continue;
      if (hoursOn(inHand.hours, day) === null) { lines.push(`You're closed on ${dayName}, so no one was added. Change your opening hours first.`); continue; }
      const free = inHand.people
        .filter((p) => !working.some((w) => sameName(w, p)) && !isBlocked(p, day))
        .sort((a, b) => (hours.get(a) ?? 0) - (hours.get(b) ?? 0));
      const take = free.slice(0, c.count.n - working.length);
      const t = c.times && c.times !== 'open' ? c.times : usualTimes(day, shifts, inHand.hours);
      for (const person of take) shifts.push({ id: id(), person, day, start: t.start, end: t.end, role: c.role });
      if (take.length) lines.push(`${dayName}: ${joinNames(take)} added, ${clockText(t.start)} to ${clockText(t.end)}.`);
      if (working.length + take.length < c.count.n) {
        const have = working.length + take.length;
        lines.push(`${dayName}: only ${have} ${have === 1 ? 'person' : 'people'} can work. Add more people to the schedule first.`);
      }
    }
  }

  // A clause that named someone and a day but asked nothing ("Maria on Saturday"): a shift at the day's usual hours.
  for (const c of clauses) {
    if (c.negate || c.count || c.times || !c.days || !c.who || c.who.kind === 'nobody') continue;
    understood++;
    const put: string[] = [];
    for (const day of onDays(c.days)) {
      if (hoursOn(inHand.hours, day) === null) { lines.push(`You're closed on ${DAY_NAMES[weekdayOf(day)]}, so no one was put on then.`); continue; }
      for (const person of namesOf(c.who)) {
        if (shifts.some((s) => s.day === day && sameName(s.person, person)) || isBlocked(person, day)) continue;
        const t = usualTimes(day, shifts, inHand.hours);
        shifts.push({ id: id(), person, day, start: t.start, end: t.end, role: c.role });
        put.push(`${person} on ${DAY_NAMES[weekdayOf(day)]}, ${clockText(t.start)} to ${clockText(t.end)}`);
      }
    }
    if (put.length) lines.push(`${put.join('; ')}.`);
  }

  if (!understood) {
    const unknown = clauses.find((c) => !c.who && (c.days || c.times));
    return { ok: false, say: unknown && !inHand.people.length ? 'Add the people who work for you first, then ask SkimpCode to fill in the week.' : DIDNT_FOLLOW };
  }
  const before = new Set(inHand.shifts.map((s) => s.id));
  const after = new Set(shifts.map((s) => s.id));
  const added = shifts.filter((s) => !before.has(s.id)).length;
  const removed = inHand.shifts.filter((s) => !after.has(s.id)).length;
  if (!added && !removed) return { ok: false, say: lines.length ? lines.join(' ') : "That's already how the week looks." };
  return { ok: true, proposal: { said: words, shifts: sorted(shifts), lines, added, removed } };
}

/** The proposal's shifts for the grid: what stays, what is new, and what would come off. */
export function proposalDiff(current: readonly Shift[], proposal: Proposal): { readonly kept: Shift[]; readonly added: Shift[]; readonly removed: Shift[] } {
  const now = new Set(current.map((s) => s.id));
  const next = new Set(proposal.shifts.map((s) => s.id));
  return {
    kept: proposal.shifts.filter((s) => now.has(s.id)),
    added: proposal.shifts.filter((s) => !now.has(s.id)),
    removed: current.filter((s) => !next.has(s.id)),
  };
}
