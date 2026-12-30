import { useCallback, useEffect, useState } from 'react';

/**
 * Sample data and what can go wrong with it. SkimpCode sets window.__SKIMP_CHAOS_MODE__ before the page loads and
 * looks at the result. Send every list through getFixtures or useFixtures until there is a real server.
 */
export type ChaosMode = 'baseline' | 'zero_items' | 'extreme_strings' | 'high_cardinality' | 'network_jitter_500';

declare global {
  interface Window { __SKIMP_CHAOS_MODE__?: ChaosMode }
}

const chaosMode = (): ChaosMode => (typeof window === 'undefined' ? undefined : window.__SKIMP_CHAOS_MODE__) ?? 'baseline';

const LONG_WORD = 'Rindfleischetikettierungsueberwachungsaufgabenuebertragungsgesetzesnovelle'.slice(0, 70);
/** Fields the code compares with ===, and values with a format: a longer one would be wrong, not just long. */
const FIXED_KEY = /^(?:id|key|slug|status|state|type|kind|role|currency|locale|.*(?:Id|Url|At))$/;
const FIXED_VALUE = /^(?:https?:|\/|#|data:|\d[\d:.,TZ+-]*$)/;

function lengthen<T>(value: T, key = ''): T {
  if (typeof value === 'string') return (FIXED_KEY.test(key) || FIXED_VALUE.test(value) ? value : `${value} ${LONG_WORD}`) as T;
  if (Array.isArray(value)) return value.map((item) => lengthen<unknown>(item, key)) as T;
  if (value === null || typeof value !== 'object' || value instanceof Date) return value;
  return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, lengthen<unknown>(item, name)])) as T;
}

function numbered<T>(row: T, index: number): T {
  if (row === null || typeof row !== 'object' || !('id' in row)) return row;
  return { ...row, id: typeof row.id === 'number' ? index + 1 : `${row.id}-${index + 1}` };
}

/** The rows as they are, or in the state being tested: none, very long words, 1,200 of them, or a failed request (throws). */
export function getFixtures<T>(rows: readonly T[]): T[] {
  switch (chaosMode()) {
    case 'zero_items': return [];
    case 'extreme_strings': return rows.map((row) => lengthen(row));
    case 'high_cardinality': return rows.length ? Array.from({ length: 1200 }, (_, i) => numbered(rows[i % rows.length]!, i)) : [];
    case 'network_jitter_500': throw new Error('The server answered 500.');
    default: return [...rows];
  }
}

export type Status = 'loading' | 'empty' | 'error' | 'filled' | 'pending';

const wait = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms); });

/** Loads rows the way a server would, with a short wait. `save` adds one at the top, or rejects when the request fails. */
export function useFixtures<T>(source: readonly T[]) {
  const [view, setView] = useState<{ status: Status; rows: T[] }>({ status: 'loading', rows: [] });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    void wait(400).then(() => {
      if (!current) return;
      try {
        const rows = getFixtures(source);
        setView({ status: rows.length ? 'filled' : 'empty', rows });
      } catch {
        setView({ status: 'error', rows: [] });
      }
    });
    return () => { current = false; };
  }, [source, attempt]);

  const retry = useCallback(() => {
    setView({ status: 'loading', rows: [] });
    setAttempt((n) => n + 1);
  }, []);

  const save = useCallback(async (row: T) => {
    setView((now) => ({ ...now, status: now.status === 'filled' ? 'pending' : now.status }));
    await wait(700);
    try {
      if (chaosMode() === 'network_jitter_500') throw new Error('The server answered 500.');
      setView(({ rows }) => ({ status: 'filled', rows: [row, ...rows] }));
    } catch (error) {
      setView((now) => ({ ...now, status: now.status === 'pending' ? 'filled' : now.status }));
      throw error;
    }
  }, []);

  return { ...view, retry, save };
}

export interface Lift {
  id: string;
  /** ISO date and time at the yard. */
  startsAt: string;
  boat: string;
  model: string;
  owner: string;
  job: string;
  lengthM: number;
  draughtM: number;
  fee: number;
  status: 'to confirm' | 'booked' | 'ashore';
}

const lift = (startsAt: string, boat: string, model: string, owner: string, job: string, lengthM: number, draughtM: number, fee: number, status: Lift['status']): Lift =>
  ({ id: `lift-${startsAt}`, startsAt, boat, model, owner, job, lengthM, draughtM, fee, status });

/** A made-up week. The names, boats and prices belong to nobody. */
export const LIFTS: readonly Lift[] = [
  lift('2026-03-23T07:10', 'Kittiwake', 'Westerly Centaur', 'Morag Abernethy', 'Lift, wash, relaunch', 7.9, 0.9, 412.6, 'ashore'),
  lift('2026-03-23T08:05', 'Margaret Ellen II', 'Creel boat, larch on oak', 'Iain and Margaret Ellen Drummond-Hay', 'Replank port quarter', 11.4, 1.5, 14820.4, 'ashore'),
  lift('2026-03-23T19:20', 'Tern', 'Folkboat', 'P. Okafor', 'Hull survey', 7.6, 1.2, 286, 'ashore'),
  lift('2026-03-24T06:40', 'Sula', 'Contessa 32', 'Ruaridh Pike', 'New cutless bearing', 9.8, 1.65, 1174.35, 'ashore'),
  lift('2026-03-24T07:55', 'Bonny Dawn', 'Orkney Longliner', 'Wen Li', 'Antifoul, two coats', 4.9, 0.4, 338.9, 'booked'),
  lift('2026-03-24T18:30', 'Solan Goose', 'Rustler 36', 'Hetty Van der Linden', 'Lift, wash, relaunch', 10.8, 1.7, 561.6, 'booked'),
  lift('2026-03-24T20:05', 'Ailsa', 'Hallberg-Rassy 352', 'Tomasz Wierzbicki', 'Rudder play, find and fix', 10.5, 1.7, 2093.75, 'booked'),
  lift('2026-03-25T07:15', 'Puffin', 'Drascombe Lugger', 'Jo Sato', 'Centre plate pin', 5.7, 0.25, 189.2, 'booked'),
  lift('2026-03-25T08:30', 'Venture', 'Colvic Watson 28', 'Clyde Reach Sea Cadets', 'Shaft alignment', 8.6, 1.1, 947, 'to confirm'),
  lift('2026-03-25T19:45', 'Isla Rose', 'Moody 33', 'Farah Nasser', 'Lift, wash, relaunch', 10.2, 1.5, 530.4, 'booked'),
  lift('2026-03-26T08:10', 'Corran', 'Achilles 24', 'Dougal Mackie', 'Keel bolts, draw two', 7.2, 1.15, 1660.15, 'to confirm'),
  lift('2026-03-26T09:00', 'Whimbrel', 'Cornish Crabber 24', 'Annelise Brandt', 'Bowsprit and stem repair', 7.3, 0.75, 3248.8, 'booked'),
  lift('2026-03-26T20:25', 'Fair Wind', 'Nicholson 32', 'Bao Tran', 'Hull survey', 9.8, 1.7, 344, 'to confirm'),
  lift('2026-03-27T08:55', 'Stormcock', 'Cygnus workboat', 'Lochbuie Shellfish', 'Propeller and rope cutter', 10, 1.3, 2415.05, 'booked'),
  lift('2026-03-27T09:50', 'Linnet', 'Hurley 22', 'Sam Oyelaran', 'Antifoul, two coats', 6.7, 1.1, 402.3, 'booked'),
  lift('2026-03-27T21:10', 'Marguerite', 'Sadler 34', 'Eilidh Strachan', 'Osmosis check, port side', 10.6, 1.8, 618.7, 'to confirm'),
  lift('2026-03-28T09:40', 'Curlew', 'Vancouver 27', 'Gareth Pugh', 'Lift, wash, relaunch', 8.2, 1.3, 426.4, 'booked'),
  lift('2026-03-28T10:25', 'Sea Pink', 'Macwester 27', 'Ines and Duarte Figueiredo', 'Skin fittings, all six', 8.1, 0.85, 1288.6, 'to confirm'),
  lift('2026-03-28T22:00', 'Noust', 'Shetland yoal', 'Unst Rowing Club', 'Stern post repair', 6.9, 0.35, 755.5, 'booked'),
];
