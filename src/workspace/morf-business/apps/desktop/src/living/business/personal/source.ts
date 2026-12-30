/**
 * What the owner's calendar and Reminders hold, read through the two doors Morf already has and nothing new: the iCal
 * feeds pasted on the Calendar widget (window.wholestackCalendar) and, on a Mac that allows it, Apple Calendar and
 * Apple Reminders (window.wholestackNativeMac). Read only: Morf never writes to either from the week.
 */
import { addDays, dayDate, isoDay, type WeekItem } from './model';

export interface Outside {
  readonly items: readonly WeekItem[];
  /** Plain words when nothing could be read, else null. */
  readonly note: string | null;
}

const TIMEOUT = 4000;
const within = <T,>(p: Promise<T>): Promise<T | null> => Promise.race([p.catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), TIMEOUT))]);
const hm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
const valid = (d: Date) => !Number.isNaN(d.getTime());

export const NO_CALENDAR = 'No calendar is connected yet. Paste a calendar link on the Calendar widget and your events appear here.';

export async function readOutside(from: string, days: number): Promise<Outside> {
  const last = addDays(from, days - 1);
  const items: WeekItem[] = [];
  const seen = new Set<string>();
  let connected = false;
  const take = (id: string, kind: 'event' | 'reminder', title: string, start: Date | null, allDay: boolean) => {
    const day = start && valid(start) ? isoDay(start) : null;
    if (kind === 'event' && (day === null || day < from || day > last)) return;
    if (kind === 'reminder' && day !== null && day > last) return;
    const key = `${kind}|${title.toLowerCase()}|${day ?? ''}|${allDay || !start ? '' : hm(start)}`;
    if (seen.has(key) || !title.trim()) return;
    seen.add(key);
    items.push({ id, kind, title: title.trim(), day, time: allDay || !start || !valid(start) ? null : hm(start), priority: false, done: false });
  };

  const feeds = typeof window !== 'undefined' ? window.wholestackCalendar : undefined;
  if (feeds) {
    const list = await within(feeds.list());
    if (list?.length) {
      connected = true;
      const got = await within(feeds.events(`${from}T00:00:00`, days));
      for (const e of got?.events ?? []) take(`cal:${e.feed}:${e.id}`, 'event', e.title, new Date(e.start), e.allDay);
    }
  }

  const mac = typeof window !== 'undefined' ? window.wholestackNativeMac : undefined;
  if (mac?.calendarEvents) {
    const ahead = Math.max(1, Math.ceil((dayDate(last).getTime() - Date.now()) / 86_400_000) + 1);
    const got = await within(mac.calendarEvents(ahead));
    if (got) {
      connected = true;
      for (const e of got) {
        const start = new Date(e.startIso);
        const allDay = valid(start) && e.endIso ? new Date(e.endIso).getTime() - start.getTime() >= 86_399_000 && hm(start) === '00:00' : false;
        take(`mac:${e.title}:${e.startIso}`, 'event', e.title, start, allDay);
      }
    }
  }
  if (mac?.reminders) {
    const got = await within(mac.reminders());
    if (got) {
      connected = true;
      for (const r of got) if (!r.completed) take(`rem:${r.id}`, 'reminder', r.name, r.dueDateIso ? new Date(r.dueDateIso) : null, false);
    }
  }
  return { items, note: connected ? null : NO_CALENDAR };
}
