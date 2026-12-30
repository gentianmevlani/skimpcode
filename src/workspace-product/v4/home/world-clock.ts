// Ported from Morf desktop-canvas/glance.ts. Keep the zone allowlist compatible with saved boards.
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

const key = 'skimpcode.home.world-clock.v1';
export function loadCities() {
  try { return normalizeCities(JSON.parse(localStorage.getItem(key) ?? 'null')); }
  catch { return defaultCities(); }
}

export function saveCities(zones: string[], onlyIfNew = false) {
  try {
    if (!onlyIfNew || localStorage.getItem(key) === null) localStorage.setItem(key, JSON.stringify({ zones }));
    return true;
  } catch { return false; }
}
