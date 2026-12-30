// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT); type-checked in Morf, not here.
/**
 * Renderer settings state: one snapshot shared by every component (useSettings), with
 * optimistic, live-preview updates. A change repaints the tokens on <html> in the same
 * frame, then persists through the bridge; the main process echoes the saved snapshot
 * to every window.
 */
import { useSyncExternalStore } from 'react';

import { applySnapshot } from '../../shared/appearance';
import { applySettingsPatch, resetSettings, type ResetScope, type SettingsBridge, type SettingsPatch, type SettingsSnapshot } from '../../shared/settings';
import { getSettingsBridge } from './bridge';

type Listener = () => void;

export interface SettingsController {
  getSnapshot(): SettingsSnapshot;
  subscribe(listener: Listener): () => void;
  update(patch: SettingsPatch): Promise<SettingsSnapshot>;
  /** Paint a draft without saving it (e.g. while dragging a color picker). Pass null to revert to the saved state. */
  preview(patch: SettingsPatch | null): void;
  reset(scope: ResetScope): Promise<SettingsSnapshot>;
}

/**
 * Light or dark held for the business open (lib/business-look.ts): a sample business looks the same on any Mac. The
 * owner's own setting is never written; while a sample is open it is only shown in that sample's mode.
 */
export const PINNED_MODE_KEY = 'morf.look.mode.v1';
export const PINNED_MODE_EVENT = 'morf:look-mode';
const pinnedMode = (): 'light' | 'dark' | null => {
  try { const v = typeof window === 'undefined' ? null : window.localStorage.getItem(PINNED_MODE_KEY); return v === 'light' || v === 'dark' ? v : null; } catch { return null; }
};
const pinned = (s: SettingsSnapshot): SettingsSnapshot => {
  const mode = pinnedMode();
  return mode && s.settings.appearance.mode !== mode ? { ...s, settings: { ...s.settings, appearance: { ...s.settings.appearance, mode } } } : s;
};

export function createSettingsController(bridge: SettingsBridge, root: (() => Parameters<typeof applySnapshot>[0] | null) | null): SettingsController {
  let snap = bridge.initial;
  let shown = pinned(snap);
  const listeners = new Set<Listener>();
  const paint = (s: SettingsSnapshot) => {
    const el = root?.();
    if (el) applySnapshot(el, pinned(s));
  };
  const set = (s: SettingsSnapshot) => {
    snap = s;
    shown = pinned(s);
    paint(s);
    for (const l of listeners) l();
  };
  bridge.onChanged((s) => set(s));
  // A business with its own light or dark opened or left (here, or in another window).
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    const again = () => { if (pinned(snap).settings.appearance.mode !== shown.settings.appearance.mode) set(snap); };
    window.addEventListener(PINNED_MODE_EVENT, again);
    window.addEventListener('storage', (e) => { if (e.key === PINNED_MODE_KEY) again(); });
  }
  return {
    getSnapshot: () => shown,
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    async update(patch) {
      set({ ...snap, settings: applySettingsPatch(snap.settings, patch) });
      try {
        const saved = await bridge.update(patch);
        set(saved);
        return saved;
      } catch (err) {
        // Roll back to what main actually holds.
        set(await bridge.get());
        throw err;
      }
    },
    preview(patch) {
      paint(patch ? { ...snap, settings: applySettingsPatch(snap.settings, patch) } : snap);
    },
    async reset(scope) {
      set({ ...snap, settings: resetSettings(snap.settings, scope) });
      const saved = await bridge.reset(scope);
      set(saved);
      return saved;
    },
  };
}

let controller: SettingsController | null = null;

export function settingsController(): SettingsController {
  controller ??= createSettingsController(getSettingsBridge(), () => (typeof document !== 'undefined' ? document.documentElement : null));
  return controller;
}

export function useSettingsSnapshot(): SettingsSnapshot {
  const c = settingsController();
  return useSyncExternalStore(c.subscribe, c.getSnapshot, c.getSnapshot);
}

export function useSettings() {
  const snap = useSettingsSnapshot();
  const c = settingsController();
  return { ...snap, update: c.update, preview: c.preview, reset: c.reset };
}
