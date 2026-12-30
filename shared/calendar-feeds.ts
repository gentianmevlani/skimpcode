/**
 * Calendars on Home. The owner adds an iCal feed (Google Calendar's "secret address in iCal format",
 * or any provider's .ics link); main keeps the address encrypted, fetches it, and hands the renderer
 * only titles and times. The renderer never sees the address after it is added.
 *
 * Calendly has no feed of its own: connect Calendly to a Google or Outlook calendar and its bookings
 * arrive through that calendar's feed. Slack has no calendar to read.
 */

export const CALENDAR_CHANNELS = {
  list: 'calendar:list',
  add: 'calendar:add',
  remove: 'calendar:remove',
  events: 'calendar:events',
} as const;

export interface CalendarFeed {
  readonly id: string;
  /** What the owner called it. */
  readonly label: string;
  /** The host the feed comes from (never the full address, which holds a secret). */
  readonly host: string;
}

export interface CalendarEvent {
  readonly id: string;
  readonly feed: string;
  readonly title: string;
  /** ISO time. For an all-day event, midnight local on its first day. */
  readonly start: string;
  /** ISO time, or null when the event carries no end. */
  readonly end: string | null;
  readonly allDay: boolean;
}

export interface CalendarEventsResult {
  readonly events: readonly CalendarEvent[];
  /** Feeds that could not be read right now, by id, with why. */
  readonly failed: Readonly<Record<string, string>>;
}

export interface CalendarBridge {
  list(): Promise<CalendarFeed[]>;
  /** Adds a feed after reading it once; rejects with a plain reason when it cannot be read. */
  add(url: string, label: string): Promise<CalendarFeed[]>;
  remove(id: string): Promise<CalendarFeed[]>;
  /** Events from the start of `fromIso` for `days` days. */
  events(fromIso: string, days: number): Promise<CalendarEventsResult>;
}

export const MAX_FEEDS = 6;
