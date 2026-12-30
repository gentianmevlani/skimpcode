/**
 * Whether the Grow panel is up and which campaign it shows. Its own file, so the desktop's talk routing can open it
 * without loading the panel. Opening it with words does what they ask to the saved campaigns first, and gives Morf's
 * one sentence back.
 */
import { scope as ledgerScope } from '../plumbline/source';
import { createStore } from '../widget-runtime/registry';
import { loadGrow, saveGrow, type CampaignKind } from './grow-model';
import { applyGrowTalk, readGrowTalk } from './grow-talk';

export interface GrowPanelState { readonly open: boolean; readonly focus: CampaignKind | null; readonly seq: number }
export const growPanel = createStore<GrowPanelState>({ open: false, focus: null, seq: 0 });

const storage = (): Storage | null => { try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; } };

export interface OpenDeps { readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null; readonly scope?: string; readonly now?: number }

/** Opens Grow on what the words are about, after doing what they ask. Returns Morf's one sentence. */
export function openGrowPanel(words: string, deps: OpenDeps = {}): string {
  const store = deps.storage === undefined ? storage() : deps.storage;
  const scope = deps.scope ?? ledgerScope();
  const ask = readGrowTalk(words) ?? { do: 'open' as const };
  const before = loadGrow(store, scope);
  const done = applyGrowTalk(before, ask, deps.now ?? Date.now(), growPanel.get().focus);
  if (done.state !== before) saveGrow(store, scope, done.state);
  const prev = growPanel.get();
  growPanel.set({ open: true, focus: done.focus ?? prev.focus, seq: prev.seq + 1 });
  return done.say;
}

export const closeGrowPanel = (): void => growPanel.set({ ...growPanel.get(), open: false });
export const focusGrow = (focus: CampaignKind | null): void => growPanel.set({ ...growPanel.get(), focus });
