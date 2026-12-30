/**
 * What the calendar and music cards ported from Morf need from Morf's widget runtime, kept to the parts they use:
 * the month the calendar shows, its three moves, and one way to send a command to the music player.
 */
import type { CalendarBridge } from '../../../../shared/calendar-feeds';
import type { MusicCommand, MusicResult, MusicPlayer } from '../../../../shared/native-music';

declare global {
  interface Window {
    wholestackCalendar?: CalendarBridge;
  }
}

type Store<S> = { get(): S; set(next: S | ((s: S) => S)): void; subscribe(listener: () => void): () => void };
function createStore<S>(initial: S): Store<S> {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set: (next) => {
      const value = typeof next === 'function' ? (next as (s: S) => S)(state) : next;
      if (Object.is(value, state)) return;
      state = value;
      for (const l of [...listeners]) l();
    },
    subscribe: (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
  };
}

export interface CalendarView { readonly year: number; readonly month: number; readonly picked: string | null }
const thisMonth = (now = new Date()): CalendarView => ({ year: now.getFullYear(), month: now.getMonth(), picked: null });
export const calendarView = createStore<CalendarView>(thisMonth());
export const isoDay = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const fromIsoDay = (s: string): Date => { const [y, m, d] = s.split('-').map(Number); return new Date(y!, m! - 1, d!); };

/** The calendar card's buttons: another month, a day picked, back to today. */
export async function invoke(_widget: 'calendar', action: string, input: unknown, _op?: unknown): Promise<void> {
  const now = new Date();
  if (action === 'today') return calendarView.set(thisMonth(now));
  const i = (input ?? {}) as { year?: number; month?: number; date?: string };
  if (action === 'showMonth' && typeof i.year === 'number' && typeof i.month === 'number') {
    const { year, month } = i;
    return calendarView.set((v) => ({ ...v, year, month }));
  }
  if (action === 'pickDay' && i.date) {
    const day = fromIsoDay(i.date);
    calendarView.set({ year: day.getFullYear(), month: day.getMonth(), picked: isoDay(day) === isoDay(now) ? null : i.date });
  }
}

export function errorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  return raw.replace(/^Error invoking remote method '[^']*':\s*/, '').replace(/^(?:Type)?Error:\s*/, '') || 'Something went wrong.';
}

/** The player's last answer to a command: the card shows it at once. */
export const musicNow = createStore<{ readonly result: MusicResult | null }>({ result: null });
export async function musicCommand(player: MusicPlayer, command: MusicCommand): Promise<MusicResult> {
  const b = window.wholestackNativeMac?.music;
  if (!b) return { ok: false, code: 'UNSUPPORTED', error: 'Music control works in the SkimpCode app on a Mac.' };
  const result = await b.command(player, command);
  musicNow.set({ result });
  return result;
}
