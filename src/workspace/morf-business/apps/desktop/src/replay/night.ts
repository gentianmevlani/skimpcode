/**
 * The overnight run: Morf tries many replays on the owner's last year, unasked, and keeps what it found (the last 14 nights).
 * `run` is a seam: by default it loads runNight from the replay engine on first use (so this compiles before the engine has it).
 */
import { ensureReplayTables, NIGHTS_KEPT, REPLAY_NIGHTS_TABLE } from '../data/replay-tables';
import type { LocalStore } from '../data/local-store';
import { uuidFrom } from '../data/record-log';
import { ruleAction } from './followed';
import type { NightRun, VariantResult } from './types';

type Store = Pick<LocalStore, 'query' | 'tenantId'>;
export type NightRunner = (store: Store, now: Date) => Promise<NightRun>;

export const defaultNightRunner: NightRunner = async (store, now) => {
  const engine: Record<string, unknown> = await import('./engine');
  const runNight = engine.runNight;
  if (typeof runNight !== 'function') throw new Error('runNight is not in the replay engine yet');
  return (runNight as NightRunner)(store, now);
};

/** The ones that held up, best net gain first. */
export const heldUp = (night: NightRun): VariantResult[] => night.results.filter((r) => r.heldUp).sort((a, b) => b.netGain - a.netGain || b.lowestGain - a.lowestGain);

/** "Tried 10 changes on your last year. 3 held up. Best: take 30% deposits." */
export function nightLine(night: NightRun): string {
  // Nothing to replay (no sales or records yet): every try scored zero, so don't claim a result on "your last year" (real app, 2026-11-17).
  if (night.results.every((r) => !r.heldUp && r.netGain === 0 && r.lowestGain === 0)) return 'Not enough history yet to try changes.';
  const tried = `Tried ${night.tried} ${night.tried === 1 ? 'change' : 'changes'} on your last year.`;
  const held = heldUp(night);
  if (held.length === 0) return `${tried} None held up.`;
  return `${tried} ${held.length} held up. Best: ${ruleAction(held[0]!.rule)}.`;
}

/** The question to ask Morf about the best change, or null when nothing held up. */
export function nightQuestion(night: NightRun): string | null {
  const best = heldUp(night)[0];
  return best ? `what if i had to ${ruleAction(best.rule)} last year` : null;
}

/** Runs the night replay, keeps it (newest 14), and returns it. Throws if the run does; nothing is stored then. */
export async function runNightAndKeep(store: Store, now: Date = new Date(), run: NightRunner = defaultNightRunner): Promise<NightRun> {
  const night = await run(store, now);
  await ensureReplayTables(store);
  const id = await uuidFrom(store.tenantId, 'replay-night', night.ranAt);
  await store.query(
    `INSERT INTO ${REPLAY_NIGHTS_TABLE} (id, organization_id, ran_at, run) VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT (id) DO UPDATE SET run = EXCLUDED.run`,
    [id, store.tenantId, night.ranAt, JSON.stringify(night)]);
  await store.query(
    `DELETE FROM ${REPLAY_NIGHTS_TABLE} WHERE organization_id = $1 AND id NOT IN (SELECT id FROM ${REPLAY_NIGHTS_TABLE} WHERE organization_id = $1 ORDER BY ran_at DESC, id LIMIT ${NIGHTS_KEPT})`,
    [store.tenantId]);
  return night;
}

const parse = (run: unknown): NightRun => (typeof run === 'string' ? JSON.parse(run) : run) as NightRun;

/** The newest kept night, or null. */
export async function latestNight(store: Store): Promise<NightRun | null> {
  await ensureReplayTables(store);
  const [r] = await store.query<{ run: unknown }>(`SELECT run FROM ${REPLAY_NIGHTS_TABLE} WHERE organization_id = $1 ORDER BY ran_at DESC, id LIMIT 1`, [store.tenantId]);
  return r ? parse(r.run) : null;
}

/** The kept nights, newest first. */
export async function readNights(store: Store): Promise<NightRun[]> {
  await ensureReplayTables(store);
  const rows = await store.query<{ run: unknown }>(`SELECT run FROM ${REPLAY_NIGHTS_TABLE} WHERE organization_id = $1 ORDER BY ran_at DESC, id`, [store.tenantId]);
  return rows.map((r) => parse(r.run));
}
