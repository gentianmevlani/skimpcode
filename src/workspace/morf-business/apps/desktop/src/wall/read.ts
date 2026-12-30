/**
 * Reading a whiteboard or wall calendar from a photo. A model looks at the photo; this file is the question it is asked
 * and the check on what it answers. What it reads is a proposal the owner corrects, never a fact: anything that does not
 * validate is "Morf couldn't read that photo".
 */

export type PhotoReader = (photo: { mime: string; base64: string }, ask: string) => Promise<{ ok: true; text: string } | { ok: false; reason: string }>;

/** One line on the board. Day is a civil date (YYYY-MM-DD), time is 24-hour HH:MM; both null when not written. */
export interface WallEntry {
  readonly text: string;
  readonly day: string | null;
  readonly time: string | null;
  readonly who: string | null;
  /** The handwriting could not be read: the owner types what it says. */
  readonly unclear: boolean;
}

export type WallRead = { readonly ok: true; readonly entries: readonly WallEntry[] } | { readonly ok: false; readonly reason: string };

export const UNREADABLE = "SkimpCode couldn't read that photo. Try again in better light, with the whole board in the picture.";

const MAX_ENTRIES = 200;
const MAX_TEXT = 200;
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** A civil date as YYYY-MM-DD, or null when it is not a real day. */
function civil(y: number, m: number, d: number): string | null {
  const at = new Date(Date.UTC(y, m - 1, d));
  if (at.getUTCFullYear() !== y || at.getUTCMonth() !== m - 1 || at.getUTCDate() !== d) return null;
  return at.toISOString().slice(0, 10);
}
const parts = (iso: string): [number, number, number] => [Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), Number(iso.slice(8, 10))];
export function addDays(iso: string, n: number): string {
  const [y, m, d] = parts(iso);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
export const weekdayOf = (iso: string): number => new Date(`${iso}T00:00:00Z`).getUTCDay();
/** The owner's own calendar day for a Date (not the UTC one). */
export function todayOf(now: Date): string {
  return civil(now.getFullYear(), now.getMonth() + 1, now.getDate()) as string;
}

/** A day the way a board gives it, made a civil date: 2026-11-14, "tomorrow", "Fri", "11/14", "Nov 14". Null when unsure. */
export function resolveDay(raw: unknown, today: string): string | null {
  if (typeof raw !== 'string') return null;
  const said = raw.trim().toLowerCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!said) return null;
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(said);
  if (iso) return civil(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  if (said === 'today') return today;
  if (said === 'tomorrow') return addDays(today, 1);
  if (said === 'yesterday') return addDays(today, -1);
  const weekday = WEEKDAYS.findIndex((w) => said === w || (said.length >= 3 && w.startsWith(said) && said.length <= 4));
  if (weekday >= 0) return addDays(today, (weekday - weekdayOf(today) + 7) % 7);
  let month = 0;
  let day = 0;
  let year: number | null = null;
  const slash = /^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2}|\d{4}))?$/.exec(said);
  const named = /^([a-z]{3,9}) (\d{1,2})(?: (\d{4}))?$/.exec(said);
  if (slash) { month = Number(slash[1]); day = Number(slash[2]); if (slash[3]) year = slash[3].length === 2 ? 2000 + Number(slash[3]) : Number(slash[3]); }
  else if (named) {
    month = MONTHS.findIndex((m) => m === named[1] || (named[1]!.length >= 3 && m.startsWith(named[1]!))) + 1;
    day = Number(named[2]);
    if (named[3]) year = Number(named[3]);
  } else return null;
  if (!month) return null;
  const thisYear = parts(today)[0];
  const first = civil(year ?? thisYear, month, day);
  if (!first || year !== null) return first;
  // A board in December that says 1/5 means next January: a day long past is read as the coming one.
  const ago = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) / 86400000;
  return ago > 180 ? civil(thisYear + 1, month, day) : first;
}

/** A time as HH:MM: "3pm", "3:30 pm", "15:30". Null when not a time. */
export function resolveTime(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{1,2})(?::(\d{2}))?\s*([ap])?\.?m?\.?$/.exec(raw.trim().toLowerCase());
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (min > 59) return null;
  if (m[3]) { if (h < 1 || h > 12) return null; h = (h % 12) + (m[3] === 'p' ? 12 : 0); }
  if (h > 23) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

/** The question the photo model is asked: strict JSON, only what is written, nothing invented. */
export function wallInstruction(today: string): string {
  const weekday = WEEKDAYS[weekdayOf(today)];
  return [
    'This is a photo of a small business owner\'s whiteboard, chalkboard or wall calendar. List what is written on it.',
    `Today is ${weekday} ${today}.`,
    'Answer with JSON only, no other words, in exactly this shape:',
    '{"entries":[{"words":"the words as written","day":"the day as written, or null","time":"HH:MM or null","name":"person or customer or null","unreadable":false}]}',
    'Rules:',
    '- One entry per job, appointment, order or note. Copy the words as they are written; do not tidy, translate or add to them.',
    '- "day": only if a day is written next to the entry. Copy it as written ("Mon", "FRI", "11/14", "Nov 14", "tomorrow"). Do not work out the date yourself. If the entry sits in a calendar cell, give that cell\'s date as YYYY-MM-DD. Otherwise null.',
    '- "time": only if a time is written. Use 24-hour HH:MM. Otherwise null.',
    '- "name": only if a person or customer name is written for that entry. Otherwise null.',
    '- Never invent anything: no names, dates, times or entries that are not on the board. Skip decoration and crossed-out lines.',
    '- If handwriting cannot be read, add the entry with "unreadable": true and whatever part you are sure of in "words" (or an empty string). Do not guess.',
    '- A blank board is {"entries":[]}.',
  ].join('\n');
}

/**
 * A day written at the start of a line ("MON 8am Accord", "Fri: pickup", "Monday call", "11/20 Civic"), for when the
 * model left the day out (real run, 2026-11-12: it dated THU and SAT but not MON). A short day name counts only in
 * capitals or right before a time or a colon, so "Sun visor" and "Wed" as a word stay undated.
 */
export function leadingDay(words: string, today: string): string | null {
  const said = words.trim();
  const m = /^([A-Za-z]{3,9}|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)(?=$|[\s:,.-])/.exec(said);
  if (!m) return null;
  const token = m[1]!;
  if (/^[A-Za-z]/.test(token)) {
    const full = WEEKDAYS.includes(token.toLowerCase());
    const marked = token === token.toUpperCase() || /^[A-Za-z]+\s*(?::|\d)/.test(said);
    if (!full && !marked) return null;
    // Only weekdays: a month name alone ("May need rotors") is not a day.
    if (!WEEKDAYS.some((w) => w === token.toLowerCase() || (token.length <= 4 && w.startsWith(token.toLowerCase())))) return null;
  }
  return resolveDay(token, today);
}

const text = (v: unknown, max = MAX_TEXT): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** The JSON inside a model answer, with or without code fences or a sentence round it. */
function jsonIn(answer: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(answer);
  const body = (fenced ? fenced[1]! : answer).trim();
  try { return JSON.parse(body); } catch { /* look for the JSON inside the words */ }
  const open = body.search(/[[{]/);
  const close = Math.max(body.lastIndexOf('}'), body.lastIndexOf(']'));
  if (open < 0 || close <= open) return undefined;
  try { return JSON.parse(body.slice(open, close + 1)); } catch { return undefined; }
}

/** The model's text as entries, keeping only the fields Morf knows, or a plain failure. */
export function parseWall(answer: string, today: string): WallRead {
  const json = jsonIn(answer);
  const list = Array.isArray(json) ? json : json && typeof json === 'object' && Array.isArray((json as { entries?: unknown }).entries) ? (json as { entries: unknown[] }).entries : null;
  if (!list) return { ok: false, reason: UNREADABLE };
  const entries: WallEntry[] = [];
  for (const item of list.slice(0, MAX_ENTRIES)) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const words = text(o.words ?? o.text);
    const unclear = o.unreadable === true;
    if (!words && !unclear) continue;
    entries.push({ text: words, day: resolveDay(o.day, today) ?? leadingDay(words, today), time: resolveTime(o.time), who: text(o.name ?? o.who ?? o.person, 60) || null, unclear });
  }
  // A list that had lines but none usable is a failed reading, not an empty board.
  if (list.length > 0 && entries.length === 0) return { ok: false, reason: UNREADABLE };
  return { ok: true, entries };
}

/** Photo in, entries out. The reader is injected: the lead supplies the real one. */
export async function readWall(reader: PhotoReader, photo: { mime: string; base64: string }, today: string): Promise<WallRead> {
  let got: Awaited<ReturnType<PhotoReader>>;
  try { got = await reader(photo, wallInstruction(today)); } catch { return { ok: false, reason: UNREADABLE }; }
  // The reader's own reason (no AI set up, the plan at its limit) is said as it is: better light would not help.
  return got.ok ? parseWall(got.text, today) : { ok: false, reason: got.reason || UNREADABLE };
}
