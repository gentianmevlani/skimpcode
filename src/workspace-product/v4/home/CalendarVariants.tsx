/**
 * Two more calendars for the board (owner, 2026-11-09: "a couple different calendar widgets"), on the same connected
 * calendars as the month (CalendarWidget.tsx): Agenda is what is coming, day by day; Week is seven days side by side.
 * Neither invents anything: with no calendar connected they say so and offer to connect one.
 */
import { useMemo, useState } from 'react';

import type { CalendarEvent } from '../../../../shared/calendar-feeds';
import { dayKey, firstWeekday, SyncPanel, timeOf, useCalendarSync, useToday } from './CalendarWidget';
import './calendar-variants.css';

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

const sameDay = (e: CalendarEvent, d: Date) => dayKey(new Date(e.start)) === dayKey(d);
const endOf = (e: CalendarEvent) => (e.end ? Date.parse(e.end) : Date.parse(e.start) + 3_600_000);

function ConnectBar({ sync, panel, setPanel }: { sync: ReturnType<typeof useCalendarSync>; panel: boolean; setPanel: (open: boolean) => void }) {
  if (!sync.available) return null;
  return (
    <>
      <button type="button" className={`wcal__connect ${panel ? 'is-on' : ''}`} onClick={() => setPanel(!panel)} aria-expanded={panel} title="Connect Google Calendar, Outlook, Apple or Calendly">
        {sync.feeds.length > 0 ? `Calendars · ${sync.feeds.length}` : 'Connect a calendar'}
      </button>
      {sync.bridge && panel ? <SyncPanel feeds={sync.feeds} failed={sync.failed} bridge={sync.bridge} onChange={() => void sync.reload()} onClose={() => setPanel(false)} /> : null}
    </>
  );
}

/** What is coming over the next two weeks, grouped by day, starting with what is on now. */
export function CalendarAgendaWidget() {
  const today = useToday();
  const start = useMemo(() => startOfDay(today), [today]);
  const sync = useCalendarSync(start);
  const [panel, setPanel] = useState(false);
  const days = useMemo(() => {
    const out: { day: Date; events: CalendarEvent[] }[] = [];
    const live = [...sync.events].filter((e) => endOf(e) >= Date.now()).sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
    for (let i = 0; i < 14; i++) {
      const day = addDays(start, i);
      const events = live.filter((e) => sameDay(e, day));
      if (events.length) out.push({ day, events });
    }
    return out;
  }, [sync.events, start]);

  return (
    <section className="wcal wcal-ag" aria-label="Agenda">
      <header className="wcal__head">
        <h3 className="wcal__title">Agenda</h3>
        <span className="wcal-ag__range">Next 14 days</span>
      </header>
      {days.length ? (
        <div className="wcal-ag__list">
          {days.map(({ day, events }) => (
            <div key={dayKey(day)} className="wcal-ag__day">
              <h4>
                {dayKey(day) === dayKey(today) ? 'Today' : day.toLocaleDateString(undefined, { weekday: 'long' })}
                <small>{day.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</small>
              </h4>
              <ul>
                {events.map((e) => (
                  <li key={e.id}>
                    <time dateTime={e.start}>{timeOf(e)}</time>
                    <span className="truncate">{e.title}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : (
        <p className="wcal-ag__empty">{sync.unreachable ? 'Your calendars could not be read. SkimpCode tries again in a few minutes.' : sync.feeds.length ? 'Nothing scheduled in the next two weeks.' : 'No calendar connected.'}</p>
      )}
      <ConnectBar sync={sync} panel={panel} setPanel={setPanel} />
    </section>
  );
}

/** One week, seven days side by side, with what is on each. */
export function CalendarWeekWidget() {
  const today = useToday();
  const weekStart = useMemo(firstWeekday, []);
  const [offset, setOffset] = useState(0);
  const first = useMemo(() => {
    const t = startOfDay(today);
    return addDays(t, -((t.getDay() - weekStart + 7) % 7) + offset * 7);
  }, [today, weekStart, offset]);
  const sync = useCalendarSync(first);
  const [panel, setPanel] = useState(false);
  const days = Array.from({ length: 7 }, (_, i) => addDays(first, i));
  const last = days[6]!;
  const title = `${first.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} – ${last.toLocaleDateString(undefined, { month: first.getMonth() === last.getMonth() ? undefined : 'short', day: 'numeric' })}`;

  return (
    <section className="wcal wcal-wk" aria-label="Week">
      <header className="wcal__head">
        <h3 className="wcal__title" aria-live="polite">{title}</h3>
        <div className="wcal__nav">
          {offset !== 0 ? <button type="button" className="wcal__btn wcal__btn--text" onClick={() => setOffset(0)}>Today</button> : null}
          <button type="button" className="wcal__btn" onClick={() => setOffset((o) => o - 1)} aria-label="Previous week">‹</button>
          <button type="button" className="wcal__btn" onClick={() => setOffset((o) => o + 1)} aria-label="Next week">›</button>
        </div>
      </header>
      <div className="wcal-wk__days">
        {days.map((d) => {
          const events = sync.events.filter((e) => sameDay(e, d)).sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
          const isToday = dayKey(d) === dayKey(today);
          return (
            <div key={dayKey(d)} className={`wcal-wk__day ${isToday ? 'is-today' : ''}`} aria-current={isToday ? 'date' : undefined}>
              {/* Both lengths: the card shows the one it has room for (calendar-variants.css), so seven names never run together. */}
              <span className="wcal-wk__dow" aria-label={d.toLocaleDateString(undefined, { weekday: 'long' })}>
                <span className="wcal-wk__dow-short" aria-hidden="true">{d.toLocaleDateString(undefined, { weekday: 'short' })}</span>
                <span className="wcal-wk__dow-narrow" aria-hidden="true">{d.toLocaleDateString(undefined, { weekday: 'narrow' })}</span>
              </span>
              <span className="wcal-wk__num">{d.getDate()}</span>
              <ul>
                {events.slice(0, 4).map((e) => (
                  <li key={e.id} title={`${timeOf(e)} · ${e.title}`}>
                    <time dateTime={e.start}>{timeOf(e)}</time>
                    <span className="truncate">{e.title}</span>
                  </li>
                ))}
                {events.length > 4 ? <li className="wcal-wk__more">+{events.length - 4} more</li> : null}
              </ul>
            </div>
          );
        })}
      </div>
      {sync.unreachable ? <p className="wcal-ag__empty">Your calendars could not be read. SkimpCode tries again in a few minutes.</p> : !sync.feeds.length ? <p className="wcal-ag__empty">{sync.available ? 'No calendar connected.' : 'Your calendar shows here in the SkimpCode app.'}</p> : null}
      <ConnectBar sync={sync} panel={panel} setPanel={setPanel} />
    </section>
  );
}
