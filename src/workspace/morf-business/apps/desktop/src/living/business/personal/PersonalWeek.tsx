/**
 * The owner's week as one surface: seven days, what matters most, what has no day yet. Events come from the calendar
 * Morf can already read, tasks and reminders are kept on this Mac, and every change (a click here or words to Morf)
 * is the same edit to the same list.
 */
import { useCallback, useEffect, useState, type FormEvent, type ReactElement } from 'react';

import { Pill } from '../../../answers/components/parts';
import { boardWeekItems } from '../../../wall/saved';
import { applyCommand } from './commands';
import { addDays, changeItem, dayName, dayShort, defaultStorage, isoDay, layoutWeek, loadWeek, merged, saveWeek, timeWords, WEEK_CHANGED, weekDays, type WeekData, type WeekItem } from './model';
import { readOutside, type Outside } from './source';
import { readWeekWords } from './words';
import './personal-week.css';

export interface PersonalWeekProps {
  /** The business the list belongs to (its store's tenant). */
  readonly scope: string;
  /** First day shown, YYYY-MM-DD. */
  readonly from: string;
  /** Whose board to show in the week (wall/saved.ts wallScope), read only; null shows none. */
  readonly board?: string | null;
}

export function PersonalWeek({ scope, from, board = null }: PersonalWeekProps): ReactElement {
  const [data, setData] = useState<WeekData>(() => loadWeek(defaultStorage(), scope));
  const [outside, setOutside] = useState<Outside | null>(null);
  const [draft, setDraft] = useState('');
  const [hint, setHint] = useState<string | null>(null);

  useEffect(() => {
    setData(loadWeek(defaultStorage(), scope));
    const again = () => setData(loadWeek(defaultStorage(), scope));
    window.addEventListener(WEEK_CHANGED, again);
    return () => window.removeEventListener(WEEK_CHANGED, again);
  }, [scope]);

  useEffect(() => {
    let live = true;
    setOutside(null);
    readOutside(from, 7).then((o) => { if (live) setOutside(o); }, () => { if (live) setOutside({ items: [], note: null }); });
    return () => { live = false; };
  }, [from]);

  const now = new Date();
  const today = isoDay(now);
  const outsideItems = [...(outside?.items ?? []), ...(board ? boardWeekItems(board, from, 7) : [])];
  const items = merged(data, outsideItems);
  const view = layoutWeek(items, from);
  const save = useCallback((next: WeekData) => { setData(next); if (!saveWeek(defaultStorage(), next, scope)) setHint('That change could not be saved on this Mac.'); else setHint(null); }, [scope]);
  const run = (id: string, patch: Parameters<typeof changeItem>[2]) => save(changeItem(data, id, patch));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const said = draft.trim();
    if (!said) return;
    const cmd = readWeekWords(/^(?:add|remind|schedule|book|put|note)\b/i.test(said) ? said : `add ${said}`, now, true);
    if (!cmd || cmd.kind === 'show') { setHint('Say what it is, and a day if you have one: "call the bank tomorrow".'); return; }
    const done = applyCommand(data, outsideItems, cmd, now);
    if (done.changed) save(done.data);
    setHint(done.say);
    if (done.changed) setDraft('');
  };

  const days = weekDays(from);
  const row = (i: WeekItem, showDay = false) => (
    <li key={i.id} className="pw-item" data-kind={i.kind} data-done={i.done} data-item={i.id}>
      <button type="button" className="pw-check" aria-pressed={i.done} aria-label={i.done ? `Not done: ${i.title}` : `Done: ${i.title}`} onClick={() => run(i.id, { done: !i.done })}>{i.done ? '✓' : ''}</button>
      <span className="pw-text">
        <b>{i.title}</b>
        {(i.time || showDay || i.kind === 'reminder') ? <small>{[showDay && i.day ? `${dayName(i.day, today)} ${dayShort(i.day)}` : null, i.time ? timeWords(i.time) : null, i.kind === 'reminder' ? 'reminder' : null].filter(Boolean).join(' · ')}</small> : null}
      </span>
      <span className="pw-tools">
        <button type="button" className="pw-star" aria-pressed={i.priority} aria-label={i.priority ? `Not a priority: ${i.title}` : `Priority: ${i.title}`} onClick={() => run(i.id, { priority: !i.priority })}>{i.priority ? '★' : '☆'}</button>
        <select className="pw-move" aria-label={`Move ${i.title} to`} value="" onChange={(e) => { if (e.target.value) run(i.id, { day: e.target.value }); }}>
          <option value="">Move</option>
          {days.map((d) => <option key={d} value={d}>{dayName(d, today)}</option>)}
        </select>
        <button type="button" className="pw-x" aria-label={`Remove ${i.title}`} onClick={() => run(i.id, { hidden: true })}>{'×'}</button>
      </span>
    </li>
  );
  const list = (xs: readonly WeekItem[], empty: string, showDay = false) => (xs.length ? <ul className="pw-list" style={{ margin: 0, padding: 0, listStyle: 'none' }}>{xs.map((i) => row(i, showDay))}</ul> : <p className="pw-none">{empty}</p>);

  const label = from === today ? 'This week' : `Week of ${dayShort(from)}`;
  return (
    <div className="pw ma" data-personal-week="" data-from={from}>
      <header className="pw-head">
        <div>
          <h2>{label}</h2>
          <p>{dayShort(from)} to {dayShort(addDays(from, 6))}</p>
        </div>
        <div className="pw-count">
          <Pill tone="info">{view.open} to do</Pill>
          {view.done ? <Pill tone="good">{view.done} done</Pill> : null}
          {view.carried.length ? <Pill tone="warn">{view.carried.length} carried over</Pill> : null}
        </div>
      </header>

      <div className="pw-top">
        <section className="pw-box" data-box="priorities"><h3>What matters most</h3>{list(view.priorities, 'Nothing flagged. Star what can’t slip.', true)}</section>
        {view.carried.length ? <section className="pw-box" data-box="carried"><h3>Carried over</h3>{list(view.carried, '', true)}</section> : null}
        <section className="pw-box" data-box="someday"><h3>No day yet</h3>{list(view.someday, 'Everything has a day.')}</section>
      </div>

      <div className="pw-days">
        {view.days.map(({ day, items: rows }) => (
          <section key={day} className="pw-day" data-day={day} data-today={day === today}>
            <header><b>{dayName(day, today)}</b><span>{dayShort(day)}</span></header>
            {rows.length ? <ul style={{ margin: 0, padding: 0, listStyle: 'none' }}>{rows.map((i) => row(i))}</ul> : <p className="pw-none">Open</p>}
          </section>
        ))}
      </div>

      <form className="pw-add" onSubmit={submit}>
        <input type="text" aria-label="Add to your week" placeholder={'Add something: "call the bank tomorrow"'} value={draft} onChange={(e) => setDraft(e.target.value)} />
        <button type="submit">Add</button>
      </form>
      <p className="pw-foot" role="status">{hint ?? outside?.note ?? 'Tasks and reminders are kept on this Mac. Your calendar is read, never changed.'}</p>
    </div>
  );
}
