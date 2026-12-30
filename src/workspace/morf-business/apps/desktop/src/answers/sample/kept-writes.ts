/**
 * What the owner adds to a sample business stays after Morf restarts. A sample's store is in memory and rebuilt around
 * today on every open, so each write the owner makes there (through the one write loop) is also kept here, on this Mac
 * only (localStorage `morf.sample-writes.v1:<sample>`), and put back after the sample is rebuilt. Each write keeps the
 * request id it was made under: the writer derives the row id from it, so putting it back lands on the same row and a
 * later correction still finds it. The owner's own business never comes through here; its store is on disk.
 */
import type { LocalStore } from '../../data/local-store';
import { createLocalWriter, type WriteDelta } from '../../data/local-writer';
import type { SampleBusiness } from './mode';

const KEY = (id: SampleBusiness): string => `morf.sample-writes.v1:${id}`;
/** Enough for a long try-out; the oldest go first. */
const MOST = 200;

export interface KeptWrite { readonly delta: WriteDelta; readonly requestId: string }

function storage(): Storage | null {
  try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; }
}

const isKept = (v: unknown): v is KeptWrite => {
  const w = v as KeptWrite | null;
  return Boolean(w && typeof w.requestId === 'string' && w.delta && typeof w.delta.entity === 'string' && (w.delta.op === 'insert' || w.delta.op === 'update') && w.delta.values && typeof w.delta.values === 'object');
};

export function keptWrites(id: SampleBusiness, from: Storage | null = storage()): KeptWrite[] {
  try {
    const parsed: unknown = JSON.parse(from?.getItem(KEY(id)) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter(isKept) : [];
  } catch { return []; }
}

export function keepWrite(id: SampleBusiness, write: KeptWrite, to: Storage | null = storage()): void {
  try { to?.setItem(KEY(id), JSON.stringify([...keptWrites(id, to), write].slice(-MOST))); } catch { /* full or private: the write still stands until SkimpCode closes */ }
}

/** Puts the owner's kept writes back into a freshly rebuilt sample, oldest first. One that no longer fits is skipped. */
export async function replayKeptWrites(store: LocalStore, id: SampleBusiness, from: Storage | null = storage()): Promise<number> {
  const writes = keptWrites(id, from);
  if (writes.length === 0) return 0;
  const { entitySchemaFromPlan, loadBundledPlan } = await import('../../data/store-plan');
  // Each of these was authorized when the owner made it; putting it back is not a new change.
  const write = createLocalWriter(store, entitySchemaFromPlan(await loadBundledPlan()), async () => ({ allowed: true }));
  let done = 0;
  for (const w of writes) {
    try { await write(w.delta, { requestId: w.requestId }); done += 1; } catch { /* skipped */ }
  }
  return done;
}
