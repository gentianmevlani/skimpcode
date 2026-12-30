/**
 * Home widget: the calendar. Small, it is a plain month. Bigger, it leads with a day (today, or the one picked in the month):
 * its date and what is on it from the connected calendars, next to the month. Arrows page through months.
 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type FormEvent } from 'react';

import type { CalendarEvent, CalendarFeed } from '../../../../shared/calendar-feeds';
import type { WidgetSize } from './draggable-widget-grid';
import { calendarView, errorMessage, fromIsoDay, invoke, isoDay } from './widget-shims';
import './calendar-sync.css';

/** 0 = Sunday … 6 = Saturday, from the locale when the runtime knows it. */
export function firstWeekday(): number {
  try {
    const locale = new Intl.Locale(navigator.language) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    const first = locale.getWeekInfo?.().firstDay ?? locale.weekInfo?.firstDay;
    if (typeof first === 'number') return first % 7;
  } catch {
    // Older runtime: fall through.
  }
  return 0;
}

export const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

/** Six weeks covering `month`, starting on the locale's first weekday. */
export function monthGrid(year: number, month: number, weekStart: number): Date[] {
  const first = new Date(year, month, 1);
  const lead = (first.getDay() - weekStart + 7) % 7;
  return Array.from({ length: 42 }, (_, i) => new Date(year, month, 1 - lead + i));
}

export function useToday(): Date {
  const [today, setToday] = useState(() => new Date());
  useEffect(() => {
    // Roll over at midnight.
    const next = new Date(today);
    next.setHours(24, 0, 1, 0);
    const timer = window.setTimeout(() => setToday(new Date()), next.getTime() - Date.now());
    return () => window.clearTimeout(timer);
  }, [today]);
  return today;
}


const POLL_MS = 5 * 60_000;

const FEEDS_CHANGED = 'skimpcode:calendar-feeds-changed';

/** Connected calendars and their events for the six weeks on screen. Absent outside the desktop app. */
export function useCalendarSync(rangeStart: Date, rangeDays = 42) {
  const bridge = typeof window !== 'undefined' ? window.wholestackCalendar : undefined;
  const [feeds, setFeeds] = useState<CalendarFeed[]>([]);
  const [events, setEvents] = useState<readonly CalendarEvent[]>([]);
  const [failed, setFailed] = useState<Readonly<Record<string, string>>>({});
  /** The last read threw: an empty list then means "could not read", not "nothing connected". */
  const [unreachable, setUnreachable] = useState(false);
  const startKey = rangeStart.getTime();

  const load = useCallback(async () => {
    if (!bridge) return;
    try {
      const list = await bridge.list();
      setFeeds(list);
      if (list.length === 0) {
        setEvents([]);
        setFailed({});
        setUnreachable(false);
        return;
      }
      const out = await bridge.events(new Date(startKey).toISOString(), rangeDays);
      setEvents(out.events);
      setFailed(out.failed);
      setUnreachable(false);
    } catch {
      /* the widget keeps what it had, and says it could not read */
      setUnreachable(true);
    }
  }, [bridge, startKey, rangeDays]);

  useEffect(() => {
    void load();
    const t = window.setInterval(() => document.visibilityState !== 'hidden' && void load(), POLL_MS);
    // A calendar added or removed on one card shows on every card at once (Month, Agenda, Week).
    const again = () => void load();
    window.addEventListener(FEEDS_CHANGED, again);
    return () => { window.clearInterval(t); window.removeEventListener(FEEDS_CHANGED, again); };
  }, [load]);

  const reload = useCallback(async () => { window.dispatchEvent(new Event(FEEDS_CHANGED)); }, []);
  return { available: Boolean(bridge), bridge, feeds, events, failed, unreachable, reload };
}

type Provider = 'google' | 'calendly' | 'slack' | 'other';

const HOW: Record<Provider, { label: string; steps: string; canAdd: boolean }> = {
  google: {
    label: 'Google',
    steps: 'In Google Calendar open Settings, pick the calendar, then Integrate calendar, and copy “Secret address in iCal format”.',
    canAdd: true,
  },
  calendly: {
    label: 'Calendly, Cal.com',
    steps: 'Calendly and Cal.com have no feed of their own. Connect them to your Google or Outlook calendar (Calendly › Integrations › Calendar connections; Cal.com › Settings › Calendars) and their bookings show up in that calendar. Add that calendar here.',
    canAdd: false,
  },
  slack: {
    label: 'Slack',
    steps: 'Slack has no calendar to read. Meetings you schedule from Slack land in your Google or Outlook calendar; add that calendar here.',
    canAdd: false,
  },
  other: {
    label: 'Outlook, Apple, other',
    steps: 'Publish the calendar to get an ICS link (https:// or webcal://) and paste it here.',
    canAdd: true,
  },
};

export function SyncPanel({ feeds, failed, bridge, onChange, onClose }: { feeds: CalendarFeed[]; failed: Readonly<Record<string, string>>; bridge: NonNullable<Window['wholestackCalendar']>; onChange: () => void; onClose: () => void }) {
  const [provider, setProvider] = useState<Provider>('google');
  const [url, setUrl] = useState('');
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const how = HOW[provider];

  const add = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await bridge.add(url, label || (provider === 'google' ? 'Google Calendar' : ''));
      setUrl('');
      setLabel('');
      onChange();
    } catch (err) {
      setError(errorMessage(err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '').replace(/^(SkimpCode|Morf): /, ''));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="wcal-sync" role="region" aria-label="Connect calendars">
      <div className="wcal-sync__top">
        <p className="wcal-sync__heading">Connect a calendar</p>
        <button type="button" className="wcal-sync__done" onClick={onClose}>
          Done
        </button>
      </div>
      <div className="wcal-sync__tabs" role="tablist" aria-label="Calendar service">
        {(Object.keys(HOW) as Provider[]).map((p) => (
          <button key={p} type="button" role="tab" aria-selected={provider === p} className={`wcal-sync__tab ${provider === p ? 'is-on' : ''}`} onClick={() => { setProvider(p); setError(null); }}>
            {HOW[p].label}
          </button>
        ))}
      </div>
      <p className="wcal-sync__how">{how.steps}</p>
      {how.canAdd ? (
        <form className="wcal-sync__form" onSubmit={add}>
          <input className="wcal-sync__input" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://calendar.google.com/…/basic.ics" spellCheck={false} autoComplete="off" aria-label="Calendar link" />
          <input className="wcal-sync__input wcal-sync__input--label" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Name (optional)" aria-label="Calendar name" maxLength={40} />
          <button type="submit" className="wcal-sync__go" disabled={busy || url.trim() === ''}>
            {busy ? 'Reading…' : 'Connect'}
          </button>
        </form>
      ) : null}
      {error ? (
        <p className="wcal-sync__error" role="alert">
          {error}
        </p>
      ) : null}
      {feeds.length > 0 ? (
        <ul className="wcal-sync__list" aria-label="Connected calendars">
          {feeds.map((f) => (
            <li key={f.id}>
              <span className="wcal-sync__name">{f.label}</span>
              <span className="wcal-sync__host">{failed[f.id] ?? f.host}</span>
              <button type="button" className="wcal-sync__remove" onClick={() => void bridge.remove(f.id).then(onChange, onChange)} aria-label={`Disconnect ${f.label}`}>
                Disconnect
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export const timeOf = (e: CalendarEvent) => (e.allDay ? 'All day' : new Date(e.start).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }));

export function CalendarWidget({ size }: { size: WidgetSize }) {
  const today = useToday();
  // The month and day shown live in the calendar's capability (widget-runtime/calendar.ts): its buttons and Morf move the same view.
  const shown = useSyncExternalStore(calendarView.subscribe, calendarView.get, calendarView.get);
  const view = { year: shown.year, month: shown.month };
  const picked = shown.picked ? fromIsoDay(shown.picked) : null;
  const byHand = (action: string, input: unknown) => void invoke('calendar', action, input, { origin: 'hand', widgetId: 'home:calendar' });
  const weekStart = useMemo(firstWeekday, []);
  const days = monthGrid(view.year, view.month, weekStart);
  const weekdays = days.slice(0, 7).map((d) => d.toLocaleDateString(undefined, { weekday: size === 'sm' ? 'narrow' : 'short' }));
  const title = new Date(view.year, view.month, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const onThisMonth = view.year === today.getFullYear() && view.month === today.getMonth();
  const page = (delta: number) => byHand('showMonth', { year: view.year + Math.floor((view.month + delta) / 12), month: (((view.month + delta) % 12) + 12) % 12 });
  const todayKey = dayKey(today);
  const big = size !== 'sm';
  const selected = picked ?? today;
  const selectedKey = dayKey(selected);
  // The day panel can show a day outside the month on screen (picked, or today): read from whichever comes first.
  const selectedDay = new Date(selected.getFullYear(), selected.getMonth(), selected.getDate());
  const readFrom = selectedDay < days[0]! ? selectedDay : days[0]!;
  const gridEnd = days[0]!.getTime() + 42 * 86_400_000;
  const readTo = Math.max(gridEnd, selectedDay.getTime() + 86_400_000);
  const sync = useCalendarSync(readFrom, Math.round((readTo - readFrom.getTime()) / 86_400_000));
  const [panel, setPanel] = useState(false);
  const byDay = useMemo(() => {
    const m = new Map<string, CalendarEvent[]>();
    for (const e of [...sync.events].sort((a, b) => Date.parse(a.start) - Date.parse(b.start))) {
      const k = dayKey(new Date(e.start));
      m.set(k, [...(m.get(k) ?? []), e]);
    }
    return m;
  }, [sync.events]);
  const upcoming = useMemo(() => sync.events.filter((e) => (e.end ? Date.parse(e.end) : Date.parse(e.start) + 3_600_000) >= Date.now()).slice(0, 2), [sync.events]);
  const dayEvents = byDay.get(selectedKey) ?? [];
  const pick = (d: Date) => byHand('pickDay', { date: isoDay(d) });

  const month = (
    <div className="wcal__month">
      <header className="wcal__head">
        <h3 className="wcal__title" aria-live="polite">
          {title}
        </h3>
        <div className="wcal__nav">
          {!onThisMonth || picked ? (
            <button type="button" className="wcal__btn wcal__btn--text" onClick={() => byHand('today', null)}>
              Today
            </button>
          ) : null}
          <button type="button" className="wcal__btn" onClick={() => page(-1)} aria-label="Previous month">
            ‹
          </button>
          <button type="button" className="wcal__btn" onClick={() => page(1)} aria-label="Next month">
            ›
          </button>
        </div>
      </header>
      <table className="wcal__grid">
        <thead>
          <tr>
            {weekdays.map((w, i) => (
              <th key={i} scope="col" abbr={days[i]!.toLocaleDateString(undefined, { weekday: 'long' })}>
                {w}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: 6 }, (_, week) => (
            <tr key={week}>
              {days.slice(week * 7, week * 7 + 7).map((d) => {
                const outside = d.getMonth() !== view.month;
                const isToday = dayKey(d) === todayKey;
                const events = byDay.get(dayKey(d));
                const dots = events ? (
                  <i className="wcal__dots" aria-label={`${events.length} events`}>
                    {events.slice(0, 3).map((e) => (
                      <b key={e.id} />
                    ))}
                  </i>
                ) : null;
                return (
                  <td key={dayKey(d)} className={`${outside ? 'is-outside' : ''} ${isToday ? 'is-today' : ''}`} aria-current={isToday ? 'date' : undefined}>
                    {big ? (
                      <button type="button" aria-pressed={dayKey(d) === selectedKey} aria-label={d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })} onClick={() => pick(d)}>
                        {d.getDate()}
                        {dots}
                      </button>
                    ) : (
                      <>
                        <span>{d.getDate()}</span>
                        {dots}
                      </>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  if (!big) {
    return (
      <section className="wcal" aria-label="Calendar">
        {month}
        {upcoming.length > 0 ? (
          <ul className="wcal__upcoming" aria-label="Coming up">
            {upcoming.map((e) => (
              <li key={e.id}>
                <time dateTime={e.start}>
                  {new Date(e.start).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' })} · {timeOf(e)}
                </time>
                <span className="truncate">{e.title}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    );
  }

  const next = dayEvents.length === 0 ? sync.events.find((e) => Date.parse(e.start) > selected.getTime()) : undefined;
  return (
    <section className="wcal wcal--big" aria-label="Calendar">
      <div className="wcal__layout">
        <aside className="wcal__day" aria-label={selected.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}>
          <span className="wcal__dow">{dayKey(selected) === todayKey ? `Today · ${selected.toLocaleDateString(undefined, { weekday: 'long' })}` : selected.toLocaleDateString(undefined, { weekday: 'long' })}</span>
          <span className="wcal__num">{selected.getDate()}</span>
          <span className="wcal__monthname">{selected.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</span>
          <ul className="wcal__agenda" aria-label="On this day">
            {dayEvents.length ? (
              dayEvents.map((e) => (
                <li key={e.id}>
                  <time dateTime={e.start}>{timeOf(e)}</time>
                  <span className="truncate">{e.title}</span>
                </li>
              ))
            ) : (
              <li className="wcal__free">{sync.unreachable ? 'Calendars could not be read' : sync.feeds.length ? 'Nothing scheduled' : 'No calendar connected'}</li>
            )}
          </ul>
          {next ? (
            <p className="wcal__next">
              Next · {new Date(next.start).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' })} · <span className="truncate">{next.title}</span>
            </p>
          ) : null}
          {sync.available ? (
            <button type="button" className={`wcal__connect ${panel ? 'is-on' : ''}`} onClick={() => setPanel((v) => !v)} aria-expanded={panel} title="Connect Google Calendar, Outlook, Apple or Calendly">
              {sync.feeds.length > 0 ? `Calendars · ${sync.feeds.length}` : 'Connect a calendar'}
            </button>
          ) : null}
        </aside>
        {month}
      </div>
      {sync.available && sync.bridge && panel ? <SyncPanel feeds={sync.feeds} failed={sync.failed} bridge={sync.bridge} onChange={() => void sync.reload()} onClose={() => setPanel(false)} /> : null}
    </section>
  );
}
