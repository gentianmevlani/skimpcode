// @ts-nocheck
/**
 * The small widgets' arithmetic and their saved choices (GlanceWidgets.tsx): which clock each Clock card is, which cities
 * the World clock shows, and how a time reads in a city. Pure apart from load and save, which are wrapped: storage can be
 * blocked, and then a choice holds for the session only.
 *
 * 12 or 24 hours: the Mac's region decides, the way the top card's clock reads it (Intl with the system locale). The
 * separate "24-hour time" switch in System Settings is not visible to the page.
 */
import { ANALOG_FACES, ANALOG_FACE_LABELS, CLOCK_FACES as TYPEFACES, CLOCK_FACE_LABELS as TYPEFACE_LABELS, type AnalogFace, type ClockFace as Typeface, type ClockStyle } from '../lib/hero-style';

export { ANALOG_FACES, ANALOG_FACE_LABELS, TYPEFACES, TYPEFACE_LABELS, type AnalogFace, type Typeface };

/**
 * Every clock the top card had (owner, 2026-11-12: "bring back all the different clocks we used to have in the top card"),
 * in its order: Digital and Big in any of its eleven typefaces, Analog in any of its six faces, Lens, Flip and the disc
 * board. Digital, Big and Analog take the desktop look's inks; Lens, Flip and Disks are fixed dark objects.
 */
export const CLOCK_STYLES = ['digital', 'analog', 'big', 'lens', 'flip', 'disk'] as const satisfies readonly ClockStyle[];
export type DeskClockStyle = (typeof CLOCK_STYLES)[number];
export const CLOCK_STYLE_LABELS: Readonly<Record<DeskClockStyle, string>> = { digital: 'Digital', analog: 'Analog', big: 'Big', lens: 'Lens', flip: 'Flip', disk: 'Disks' };

/** One Clock card's choice: which clock, the digits' typeface (Digital, Big) and the dial's face (Analog). */
export interface ClockChoice {
  readonly style: DeskClockStyle;
  readonly type: Typeface;
  readonly face: AnalogFace;
}
/** What a new Clock is: the top card's own clock as it shipped, 3D digits. */
export const DEFAULT_CLOCK: ClockChoice = Object.freeze({ style: 'digital', type: 'extruded', face: 'classic' });

/**
 * Each Clock card's choice, by card id (`home:clock`, `home:clock#2`), kept on this Mac for the business whose desktop the
 * card is on: one desktop per business (board-scope.ts), so the same card id on two businesses' desktops is two clocks.
 */
export const CLOCKS_KEY = 'morf.desk.clocks.v2';
export const clocksKey = (scope: string): string => `${CLOCKS_KEY}:${scope || 'own'}`;
/** Before each card kept its own: one face for every clock on this Mac (`{ face }`). Read once, never written again. */
export const CLOCK_KEY = 'morf.desk.clock.v1';
/** Set once the old face has gone to a clock (the card it went to), so no second clock takes it. */
export const CLOCK_ADOPTED_KEY = 'morf.desk.clock.adopted.v1';
export const WORLD_CLOCK_KEY = 'morf.desk.world-clock.v1';

type Store = Pick<Storage, 'getItem' | 'setItem'>;
const store = (): Store | null => {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
};
function read(key: string, s: Store | null = store()): unknown {
  try {
    const raw = s?.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
function write(key: string, value: unknown, s: Store | null = store()): void {
  try {
    s?.setItem(key, JSON.stringify(value));
  } catch {
    // Storage blocked: the choice holds until the page closes.
  }
}

const record = (raw: unknown): Record<string, unknown> => (raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {});
const oneOf = <T extends string>(list: readonly T[], value: unknown, fallback: T): T => ((list as readonly unknown[]).includes(value) ? (value as T) : fallback);

/** Whatever was saved for a card, as a choice: anything unknown falls back field by field. */
export function normalizeClock(raw: unknown): ClockChoice {
  const r = record(raw);
  return { style: oneOf(CLOCK_STYLES, r.style, DEFAULT_CLOCK.style), type: oneOf(TYPEFACES, r.type, DEFAULT_CLOCK.type), face: oneOf(ANALOG_FACES, r.face, DEFAULT_CLOCK.face) };
}

/**
 * The one face the old key held, as a choice: Digital, Analog, Flip and Lens carry over; anything else showed as Digital.
 * The old Digital was flat digits in the desktop look's own typeface, so it stays flat (Thin), never turned into 3D.
 */
export const FLAT_TYPEFACE: Typeface = 'thin';
export function fromOneFace(raw: unknown): ClockChoice {
  const style = oneOf(['digital', 'analog', 'flip', 'lens'] as const, record(raw).face, DEFAULT_CLOCK.style);
  return { ...DEFAULT_CLOCK, style, type: style === 'digital' ? FLAT_TYPEFACE : DEFAULT_CLOCK.type };
}

const clocks = (scope: string, s: Store | null | undefined): Record<string, unknown> => record(read(clocksKey(scope), s));

/**
 * The choice of the Clock card `cardId` on the desktop of the business `scope`. A card never chosen for is a new Clock,
 * except the first one read after each card got its own: it takes the face this Mac had for every clock, once, so the
 * clock the owner had looks as it did. That face was the owner's: a sample business's clock never takes it.
 */
export function loadClock(cardId: string, scope = '', s?: Store | null): ClockChoice {
  const all = clocks(scope, s);
  if (cardId in all) return normalizeClock(all[cardId]);
  const before = read(CLOCK_KEY, s);
  if (before === null || scope.startsWith('demo:') || read(CLOCK_ADOPTED_KEY, s) !== null) return DEFAULT_CLOCK;
  const choice = fromOneFace(before);
  write(clocksKey(scope), { ...all, [cardId]: choice }, s);
  write(CLOCK_ADOPTED_KEY, { scope: scope || 'own', card: cardId }, s);
  return choice;
}

/** Keeps one card's choice; every other card's stays as it is. */
export function saveClock(cardId: string, choice: ClockChoice, scope = '', s?: Store | null): void {
  write(clocksKey(scope), { ...clocks(scope, s), [cardId]: normalizeClock(choice) }, s);
}

/** What the card's button says: "Digital · 3D", "Analog · Ring", "Lens". */
export function clockLabel(choice: ClockChoice): string {
  const style = CLOCK_STYLE_LABELS[choice.style];
  if (choice.style === 'digital' || choice.style === 'big') return `${style} · ${TYPEFACE_LABELS[choice.type]}`;
  if (choice.style === 'analog') return `${style} · ${ANALOG_FACE_LABELS[choice.face]}`;
  return style;
}

/** The first Clock card's id; a second is `home:clock#2`, and so on, each with its own choice. */
export const CLOCK_ID = 'home:clock';
const CLOCK_CARD = /^home:clock(?:#[a-z0-9-]{1,24})?$/;
export const isClockCard = (id: string): boolean => CLOCK_CARD.test(id);
/** The id for one more Clock beside the ones in `taken`: the first one free, from `home:clock` up. */
export function nextClockCard(taken: readonly string[]): string {
  if (!taken.includes(CLOCK_ID)) return CLOCK_ID;
  for (let n = 2; ; n++) if (!taken.includes(`${CLOCK_ID}#${n}`)) return `${CLOCK_ID}#${n}`;
}

/** The time for the disc board, in its 5 by 7 font (digits and a colon): "9:41" on a 12-hour Mac, "09:41" on a 24-hour one. */
export function diskText(now: Date, twelve: boolean): string {
  const minutes = String(now.getMinutes()).padStart(2, '0');
  return twelve ? `${((now.getHours() + 11) % 12) + 1}:${minutes}` : `${String(now.getHours()).padStart(2, '0')}:${minutes}`;
}

/** Whether this Mac writes the time on a 12-hour clock (with AM and PM), as its region does. */
export function usesTwelveHours(locale?: string): boolean {
  try {
    const cycle = new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions().hourCycle;
    return cycle === 'h11' || cycle === 'h12';
  } catch {
    return false;
  }
}

/** The time as this Mac writes it, split from its AM/PM so the period can be set smaller. `zone` is an IANA zone. */
export function clockText(now: Date, opts: { zone?: string; locale?: string } = {}): { time: string; period: string | null } {
  const parts = new Intl.DateTimeFormat(opts.locale, { hour: 'numeric', minute: '2-digit', ...(opts.zone ? { timeZone: opts.zone } : {}) }).formatToParts(now);
  const time = parts.filter((p) => p.type !== 'dayPeriod').map((p) => p.value).join('').trim();
  const period = parts.find((p) => p.type === 'dayPeriod')?.value ?? null;
  return { time, period };
}

/** A city the World clock can show: its name and its IANA zone. */
export interface City { readonly name: string; readonly zone: string }

/** The cities on offer, west to east. Enough to pick a business's suppliers, clients and family from. */
export const CITIES: readonly City[] = [
  { name: 'Honolulu', zone: 'Pacific/Honolulu' },
  { name: 'Anchorage', zone: 'America/Anchorage' },
  { name: 'Los Angeles', zone: 'America/Los_Angeles' },
  { name: 'Vancouver', zone: 'America/Vancouver' },
  { name: 'Denver', zone: 'America/Denver' },
  { name: 'Phoenix', zone: 'America/Phoenix' },
  { name: 'Chicago', zone: 'America/Chicago' },
  { name: 'Mexico City', zone: 'America/Mexico_City' },
  { name: 'New York', zone: 'America/New_York' },
  { name: 'Toronto', zone: 'America/Toronto' },
  { name: 'Bogotá', zone: 'America/Bogota' },
  { name: 'Halifax', zone: 'America/Halifax' },
  { name: 'São Paulo', zone: 'America/Sao_Paulo' },
  { name: 'Buenos Aires', zone: 'America/Argentina/Buenos_Aires' },
  { name: 'Reykjavík', zone: 'Atlantic/Reykjavik' },
  { name: 'London', zone: 'Europe/London' },
  { name: 'Dublin', zone: 'Europe/Dublin' },
  { name: 'Lisbon', zone: 'Europe/Lisbon' },
  { name: 'Madrid', zone: 'Europe/Madrid' },
  { name: 'Paris', zone: 'Europe/Paris' },
  { name: 'Amsterdam', zone: 'Europe/Amsterdam' },
  { name: 'Berlin', zone: 'Europe/Berlin' },
  { name: 'Rome', zone: 'Europe/Rome' },
  { name: 'Stockholm', zone: 'Europe/Stockholm' },
  { name: 'Warsaw', zone: 'Europe/Warsaw' },
  { name: 'Athens', zone: 'Europe/Athens' },
  { name: 'Istanbul', zone: 'Europe/Istanbul' },
  { name: 'Cairo', zone: 'Africa/Cairo' },
  { name: 'Lagos', zone: 'Africa/Lagos' },
  { name: 'Johannesburg', zone: 'Africa/Johannesburg' },
  { name: 'Nairobi', zone: 'Africa/Nairobi' },
  { name: 'Moscow', zone: 'Europe/Moscow' },
  { name: 'Dubai', zone: 'Asia/Dubai' },
  { name: 'Karachi', zone: 'Asia/Karachi' },
  { name: 'Mumbai', zone: 'Asia/Kolkata' },
  { name: 'Dhaka', zone: 'Asia/Dhaka' },
  { name: 'Bangkok', zone: 'Asia/Bangkok' },
  { name: 'Singapore', zone: 'Asia/Singapore' },
  { name: 'Hong Kong', zone: 'Asia/Hong_Kong' },
  { name: 'Shanghai', zone: 'Asia/Shanghai' },
  { name: 'Manila', zone: 'Asia/Manila' },
  { name: 'Seoul', zone: 'Asia/Seoul' },
  { name: 'Tokyo', zone: 'Asia/Tokyo' },
  { name: 'Brisbane', zone: 'Australia/Brisbane' },
  { name: 'Sydney', zone: 'Australia/Sydney' },
  { name: 'Melbourne', zone: 'Australia/Melbourne' },
  { name: 'Auckland', zone: 'Pacific/Auckland' },
];
export const cityOf = (zone: string): City | undefined => CITIES.find((c) => c.zone === zone);

/** At most this many cities: a small widget, not a wall of clocks. */
export const MAX_CITIES = 3;
/** The cities it starts with, skipping the one this Mac is in (the Clock already shows that). */
const STARTERS = ['America/New_York', 'Europe/London', 'Asia/Tokyo', 'Australia/Sydney', 'America/Los_Angeles'];

export function localZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return 'UTC';
  }
}

export const defaultCities = (here: string = localZone()): string[] => STARTERS.filter((z) => z !== here).slice(0, MAX_CITIES);

/** Whatever was saved, as one to three known cities, each once; anything else gives the starting three. */
export function normalizeCities(raw: unknown, here?: string): string[] {
  const zones = raw && typeof raw === 'object' ? (raw as { zones?: unknown }).zones : undefined;
  const known = Array.isArray(zones) ? [...new Set(zones.filter((z): z is string => typeof z === 'string' && cityOf(z) !== undefined))].slice(0, MAX_CITIES) : [];
  return known.length ? known : defaultCities(here);
}
export const loadCities = (s?: Store | null): string[] => normalizeCities(read(WORLD_CLOCK_KEY, s));
export const saveCities = (zones: readonly string[], s?: Store | null): void => write(WORLD_CLOCK_KEY, { zones: zones.slice(0, MAX_CITIES) }, s);

/** The wall clock in `zone` at `now`, as minutes since a fixed day, so two zones can be compared. */
function wallMinutes(now: Date, zone: string): { day: number; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(now);
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const day = Date.UTC(n('year'), n('month') - 1, n('day')) / 86_400_000;
  return { day, minutes: day * 1440 + n('hour') * 60 + n('minute') };
}

/** How a city's time stands against this Mac's: whole and half hours ahead (+) or behind (−), and which day it is there. */
export function cityOffset(now: Date, zone: string, here: string = localZone()): { minutes: number; day: -1 | 0 | 1 } {
  const there = wallMinutes(now, zone);
  const home = wallMinutes(now, here);
  const shift = Math.max(-1, Math.min(1, there.day - home.day)) as -1 | 0 | 1;
  return { minutes: there.minutes - home.minutes, day: shift };
}

/** "Today, +5h", "Tomorrow, +9h", "Yesterday, −8h", "Today, +5h 30m", "Today, same time". */
export function offsetWords(offset: { minutes: number; day: -1 | 0 | 1 }): string {
  const day = offset.day === 1 ? 'Tomorrow' : offset.day === -1 ? 'Yesterday' : 'Today';
  if (offset.minutes === 0) return `${day}, same time`;
  const sign = offset.minutes > 0 ? '+' : '−';
  const abs = Math.abs(offset.minutes);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `${day}, ${sign}${h ? `${h}h` : ''}${h && m ? ' ' : ''}${m ? `${m}m` : ''}`;
}
