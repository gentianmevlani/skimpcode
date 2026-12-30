/**
 * The watcher a maker mounts: it records the owner's acts, offers once to keep a finished piece of work ("Keep doing it
 * this way"), and runs kept tools through the maker's own executor.
 *
 * Where a kept tool lives: in the living-software engine (src/data/kept-routines.ts: LivingTool + versioned source +
 * events, in the account's business store) when that store is open and bound to this business; otherwise (a sample
 * business, no store yet) on this Mac. Both hold the same routine data and run it the same way, with no model.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { bridgeAuthorizer } from '../data/bridge-authorizer';
import { createKeptRoutines, type KeptRoutines } from '../data/kept-routines';
import { financeScopeAuthorizer, useNativeFinanceScope } from '../data/native-finance-scope';
import { useLocalStore } from '../data/StoreProvider';
import {
  dropRoutine, keepRoutine, loadRoutines, ranOnce, record, renameRoutine, routineFrom, runRoutine, sameRoutine, saveRoutines, watch,
  type Act, type Executor, type Routine, type RoutineTool, type RunReport, type Session, type WatchContext,
} from './routines';
import { RULES } from './rules';

const storage = (): Storage | null => { try { return window.localStorage; } catch { return null; } };
const newId = () => `r${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
const DECLINED_KEY = (scope: string) => `morf.routines.declined.v1:${scope || 'own'}`;

/** Offers the owner said no to, by step shape: a no is final. */
function declined(scope: string): string[] {
  try { const raw: unknown = JSON.parse(storage()?.getItem(DECLINED_KEY(scope)) ?? '[]'); return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string').slice(-200) : []; } catch { return []; }
}
function decline(scope: string, shape: string): void {
  try { storage()?.setItem(DECLINED_KEY(scope), JSON.stringify([...declined(scope), shape].slice(-200))); } catch { /* the offer simply comes back */ }
}
const shapeOf = (r: Pick<Routine, 'tool' | 'steps'>) => `${r.tool}:${JSON.stringify(r.steps)}`;

/** Where kept tools are read and written. */
interface Keeper {
  list(): Promise<Routine[]>;
  keep(routine: Routine): Promise<void>;
  forget(routine: Routine): Promise<void>;
  ran(routine: Routine): Promise<void>;
  /** "engine": the business store. "mac": this Mac only. */
  readonly where: 'engine' | 'mac';
}

function macKeeper(scope: string, tool: RoutineTool): Keeper {
  const all = () => loadRoutines(storage(), scope);
  const put = (list: Routine[]) => { saveRoutines(storage(), scope, list); };
  return {
    where: 'mac',
    list: async () => all().filter((r) => r.tool === tool),
    keep: async (routine) => { const list = all(); put(list.some((r) => r.id === routine.id) ? renameRoutine(keepRoutine(list, routine), routine.id, routine.name) : keepRoutine(list, routine)); },
    forget: async (routine) => put(dropRoutine(all(), routine.id)),
    ran: async (routine) => put(all().map((r) => (r.id === routine.id ? ranOnce(r, Date.now()) : r))),
  };
}

function engineKeeper(kept: KeptRoutines, tool: RoutineTool): Keeper {
  return { where: 'engine', list: () => kept.list(tool), keep: (r) => kept.keep(r), forget: (r) => kept.forget(r), ran: (r) => kept.ran(r) };
}

export interface RoutinesApi {
  readonly routines: readonly Routine[];
  /** A routine Morf offers to keep, after watching once. */
  readonly offer: Routine | null;
  /** Where kept tools live for this business. */
  readonly where: 'engine' | 'mac';
  /** The maker says what changes this time (customer, week, period). Starts a new watch when the work changes. */
  begin(context: Omit<WatchContext, 'tool'>): void;
  /** Something the owner did in the maker. */
  saw(act: Act): void;
  keep(name?: string): void;
  dismiss(): void;
  remove(id: string): void;
  rename(id: string, name: string): void;
  run(routine: Routine, values: Readonly<Record<string, string>>): Promise<RunReport>;
  /** True while a routine is running: its own acts are not watched. */
  readonly running: boolean;
  /** The last problem keeping or reading tools, in plain words. */
  readonly problem: string | null;
}

export function useRoutines(scope: string, tool: RoutineTool, exec: Executor | null): RoutinesApi {
  const rules = RULES[tool];
  const store = useLocalStore();
  const finance = useNativeFinanceScope(store);
  const keeper = useMemo<Keeper>(() => (store && finance.nativeAllowed
    ? engineKeeper(createKeptRoutines(store, financeScopeAuthorizer(store, bridgeAuthorizer())), tool)
    : macKeeper(scope, tool)), [store, finance.nativeAllowed, scope, tool]);

  const [routines, setRoutines] = useState<Routine[]>([]);
  const [offer, setOffer] = useState<Routine | null>(null);
  const [running, setRunning] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const session = useRef<Session>(watch({ tool, inputs: {} }));
  const runningRef = useRef(false);
  const offerId = useRef<string | null>(null);
  const latest = useRef<Routine[]>([]);

  const reload = useCallback(async () => {
    try { const list = await keeper.list(); latest.current = list; setRoutines(list); setProblem(null); }
    catch (error) { setProblem(error instanceof Error ? error.message : String(error)); }
  }, [keeper]);
  useEffect(() => { setOffer(null); session.current = watch({ tool, inputs: {} }); offerId.current = null; void reload(); }, [reload, tool]);

  const change = useCallback((work: () => Promise<void>) => {
    void work().then(reload, (error: unknown) => setProblem(error instanceof Error ? error.message : String(error)));
  }, [reload]);

  const begin = useCallback((context: Omit<WatchContext, 'tool'>) => {
    session.current = watch({ tool, inputs: context.inputs });
    offerId.current = null;
  }, [tool]);

  const saw = useCallback((act: Act) => {
    if (runningRef.current) return;
    session.current = record(session.current, act, rules);
    if (!rules.finishes.includes(act.kind)) return;
    // The watch keeps going after a finish: "issue, then email it" or "approve, stubs, mark paid" is one piece of work,
    // and the offer grows to the whole of it. A new piece of work starts with the maker's next `begin`.
    const found = routineFrom(session.current, rules, Date.now(), offerId.current ??= newId());
    if (!found) return;
    if (latest.current.some((r) => sameRoutine(r, found)) || declined(scope).includes(shapeOf(found))) return;
    setOffer(found);
  }, [rules, scope]);

  const keep = useCallback((name?: string) => {
    if (!offer) return;
    const named = name?.trim() ? { ...offer, name: name.trim().slice(0, 120) } : offer;
    setOffer(null);
    change(() => keeper.keep(named));
  }, [offer, keeper, change]);

  const dismiss = useCallback(() => { if (offer) decline(scope, shapeOf(offer)); setOffer(null); }, [offer, scope]);
  const remove = useCallback((id: string) => {
    const routine = latest.current.find((r) => r.id === id);
    if (routine) change(() => keeper.forget(routine));
  }, [keeper, change]);
  const rename = useCallback((id: string, name: string) => {
    const routine = latest.current.find((r) => r.id === id);
    if (routine && name.trim()) change(() => keeper.keep({ ...routine, name: name.trim().slice(0, 120) }));
  }, [keeper, change]);

  const run = useCallback(async (routine: Routine, values: Readonly<Record<string, string>>): Promise<RunReport> => {
    if (!exec) return { ok: false, said: [], stopped: 'Open the maker first.' };
    if (runningRef.current) return { ok: false, said: [], stopped: 'A routine is already running.' };
    runningRef.current = true; setRunning(true);
    try {
      const report = await runRoutine(routine, values, rules, exec);
      if (report.ok) change(() => keeper.ran(routine));
      return report;
    } finally { runningRef.current = false; setRunning(false); }
  }, [exec, rules, keeper, change]);

  return { routines, offer, where: keeper.where, begin, saw, keep, dismiss, remove, rename, run, running, problem };
}
