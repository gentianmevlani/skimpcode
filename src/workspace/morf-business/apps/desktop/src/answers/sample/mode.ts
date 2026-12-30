/**
 * The sample business switch. When it is on, the desktop opens a sample business in a store of its own, in memory,
 * rebuilt around today on every open; the owner's own store is not opened, read or written. It is remembered on this Mac
 * only (localStorage `morf.sample-business`): `plumbline` (the general contractor), or one of the four shops of the
 * montage (owner, 2026-11-12): `rosas-cocina`, `kiln-and-wick`, `dantes-auto`, `main-street-goods`.
 */
import { useSyncExternalStore } from 'react';

import type { LocalStore } from '../../data/local-store';
import { GENERAL_SAMPLES, seedGeneral, type GeneralSampleId, type SampleInfo } from './general';
import { PLUMBLINE, seedPlumbline } from './plumbline';

const KEY = 'morf.sample-business';
const EVENT = 'morf:sample-business';

export type SampleBusiness = 'plumbline' | GeneralSampleId;

export const SAMPLE_INFO: Readonly<Record<SampleBusiness, SampleInfo>> = { plumbline: PLUMBLINE, ...GENERAL_SAMPLES };
export const SAMPLE_IDS = Object.keys(SAMPLE_INFO) as SampleBusiness[];
export const isSampleId = (v: unknown): v is SampleBusiness => typeof v === 'string' && (SAMPLE_IDS as string[]).includes(v);

function storage(): Storage | null {
  try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; }
}

export function sampleBusiness(): SampleBusiness | null {
  try { const v = storage()?.getItem(KEY); return isSampleId(v) ? v : null; } catch { return null; }
}

/** The open sample's name ("Rosa's Cocina"), or null when the owner's own business is open. */
export const sampleName = (): string | null => { const id = sampleBusiness(); return id ? SAMPLE_INFO[id].name : null; };

export function setSampleBusiness(next: SampleBusiness | null): void {
  try {
    if (next) storage()?.setItem(KEY, next);
    else storage()?.removeItem(KEY);
  } catch { /* private window: the switch lasts until reload */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(EVENT));
}

function subscribe(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const onStorage = (e: StorageEvent) => { if (e.key === KEY) listener(); };
  window.addEventListener(EVENT, listener);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(EVENT, listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function useSampleBusiness(): SampleBusiness | null {
  return useSyncExternalStore(subscribe, sampleBusiness, () => null);
}

/** The stores holding a sample, and which: a page can tell them from an owner's own store whatever the switch says now. */
const sampleStores = new WeakMap<LocalStore, SampleBusiness>();
export const isSampleStore = (store: LocalStore): boolean => sampleStores.has(store);
export const sampleOf = (store: LocalStore): SampleBusiness | null => sampleStores.get(store) ?? null;

/** The ledger scope a sample's own kept things (invoices, leads, supply order) live under. Plumbline keeps its old one. */
export const sampleScope = (id: SampleBusiness): string => (id === 'plumbline' ? 'demo:plumbline' : `demo:${id}`);
/** The sample a ledger scope belongs to, if any. */
export const sampleOfScope = (scope: string): SampleBusiness | null => SAMPLE_IDS.find((id) => sampleScope(id) === scope) ?? null;

/** A sample business in a fresh in-memory store, its dates placed around `now`. */
export async function openSampleStore(now: Date = new Date(), which: SampleBusiness = 'plumbline'): Promise<LocalStore> {
  const { loadBundledPlan, openStoreFromPlan } = await import('../../data/store-plan');
  const store = await openStoreFromPlan(await loadBundledPlan());
  try {
    if (which === 'plumbline') await seedPlumbline(store, now);
    else await seedGeneral(store, which, now);
  } catch (error) {
    await store.close().catch(() => undefined);
    throw error;
  }
  sampleStores.set(store, which);
  return store;
}
