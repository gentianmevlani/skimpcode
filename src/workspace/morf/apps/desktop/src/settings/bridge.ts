// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT); type-checked in Morf, not here.
/**
 * The settings bridge for this page: the preload's `window.wholestackSettings` inside
 * Electron, or a localStorage stand-in in a plain browser (vite dev / preview), so the
 * Settings UI and theming work the same in both.
 */
import { applySnapshot } from '../../shared/appearance';
import {
  applySettingsPatch,
  normalizeSettings,
  resetSettings,
  type AboutInfo,
  type AppSettings,
  type SettingsBridge,
  type SettingsSnapshot,
} from '../../shared/settings';

export const PREVIEW_STORAGE_KEY = 'wholestack.settings.v1';

interface KV {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}

function systemEnv(): { systemDark: boolean; systemReducedMotion: boolean } {
  const mm = typeof matchMedia === 'function' ? matchMedia : null;
  return {
    systemDark: mm ? mm('(prefers-color-scheme: dark)').matches : true,
    systemReducedMotion: mm ? mm('(prefers-reduced-motion: reduce)').matches : false,
  };
}

/** A SettingsBridge backed by a key-value store (localStorage in the browser preview; a Map in tests). */
export function createLocalSettingsBridge(kv: KV | null, env: () => { systemDark: boolean; systemReducedMotion: boolean } = systemEnv): SettingsBridge {
  const listeners = new Set<(s: SettingsSnapshot) => void>();
  const read = (): AppSettings => {
    try {
      const raw = kv?.getItem(PREVIEW_STORAGE_KEY);
      return normalizeSettings(raw ? JSON.parse(raw) : undefined);
    } catch {
      return normalizeSettings(undefined);
    }
  };
  let current = read();
  const snap = (): SettingsSnapshot => ({ settings: current, ...env() });
  const write = (next: AppSettings): SettingsSnapshot => {
    current = next;
    try {
      kv?.setItem(PREVIEW_STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* storage full or blocked: keep in memory */
    }
    const s = snap();
    for (const l of listeners) l(s);
    return s;
  };
  const about: AboutInfo = {
    name: 'Jargonaut (browser preview)',
    version: 'preview',
    electron: '',
    chrome: typeof navigator !== 'undefined' ? (/Chrome\/([\d.]+)/.exec(navigator.userAgent)?.[1] ?? '') : '',
    node: '',
    platform: typeof navigator !== 'undefined' ? navigator.platform : '',
    arch: '',
    packaged: false,
    settingsFile: null,
  };
  return {
    initial: snap(),
    get: async () => snap(),
    update: async (patch) => write(applySettingsPatch(current, patch)),
    reset: async (scope) => write(resetSettings(current, scope)),
    about: async () => about,
    openSettingsFile: async () => undefined,
    onChanged: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}

let cached: SettingsBridge | null = null;

export function getSettingsBridge(): SettingsBridge {
  if (cached) return cached;
  if (typeof window !== 'undefined' && window.wholestackSettings) {
    cached = window.wholestackSettings;
  } else {
    let kv: KV | null = null;
    try {
      kv = typeof localStorage !== 'undefined' ? localStorage : null;
    } catch {
      kv = null;
    }
    cached = createLocalSettingsBridge(kv);
    if (typeof window !== 'undefined') window.wholestackSettings = cached;
  }
  return cached;
}

/**
 * Called by main.tsx before React renders. Inside Electron the preload already painted
 * the tokens; in the browser preview this is what keeps the first frame on-theme.
 */
export function applyInitialAppearance(): void {
  if (typeof document === 'undefined' || !document.documentElement) return;
  applySnapshot(document.documentElement, getSettingsBridge().initial);
}

/** For tests. */
export function __resetSettingsBridgeForTests(): void {
  cached = null;
}
