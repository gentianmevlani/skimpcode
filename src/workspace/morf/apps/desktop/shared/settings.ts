// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT); type-checked in Morf, not here.
/**
 * App settings: one JSON document owned by the main process (userData/app-settings.json),
 * mirrored to every window over IPC. Everything here is plain data so main, preload,
 * renderer and tests share one validator. Secrets never live here: API keys and tokens
 * go through the OS keychain (safeStorage) in their own stores.
 */

/**
 * 2 (2026-10-13): the Paper & Ink redesign re-baselined appearance. Documents written before it
 * carry version 1 and their appearance block is reset to the new defaults once; everything
 * else (general, privacy, updates, extras) is kept.
 * 3 (2026-10-13): the Obsidian redesign (dark by default, Geist and Geist Mono, pill controls)
 * re-baselines appearance once more, the same way.
 * 4 (2026-10-29): macOS defaults. Only the stock v3 appearance migrates; customized v3 settings stay intact.
 */
import {
  CONTINUOUS_BUILD_FLAG,
  isContinuousBuildEnabled,
} from '../../../packages/contracts/src/continuous-build/flag';
import { isAgentCompressionMode, type AgentCompressionMode } from './agent-compression';

export { CONTINUOUS_BUILD_FLAG, isContinuousBuildEnabled };

/** 5: the stock dark Mac look moved to light once (owner, 2026-11-06). */
export const SETTINGS_SCHEMA_VERSION = 5 as const;
/** Appearance blocks saved under an older version are discarded (see SETTINGS_SCHEMA_VERSION). */
export const APPEARANCE_RESET_BELOW_VERSION = 3;

export type ColorMode = 'system' | 'light' | 'dark';
export type Density = 'compact' | 'comfortable' | 'spacious';
export type LineHeight = 'tight' | 'normal' | 'relaxed';
export type RadiusStyle = 'sharp' | 'subtle' | 'default' | 'round';
export type MotionPref = 'system' | 'reduce' | 'full';
export type UpdateChannel = 'stable' | 'beta' | 'nightly';
export type StartView = 'home' | 'wholestack';
/** Who answers when the owner talks with Jargonaut: the usual order, their own plan, Jargonaut's AI, or the model on this Mac. */
export type TalkAi = 'auto' | 'plan' | 'morf' | 'mac';
export const TALK_AIS: readonly TalkAi[] = ['auto', 'plan', 'morf', 'mac'];

export interface AppearanceSettings {
  mode: ColorMode;
  /** One of THEMES (shared/appearance.ts). Unknown ids fall back to the default theme. */
  theme: string;
  /** Custom accent as #rrggbb, or null to use the theme's own accent. */
  accent: string | null;
  /** One of UI_FONTS. */
  uiFont: string;
  /** One of MONO_FONTS. */
  monoFont: string;
  /** Base text size in px (the whole UI's type scales from it). */
  fontSize: number;
  lineHeight: LineHeight;
  density: Density;
  radius: RadiusStyle;
  motion: MotionPref;
  /** Frosted glass on chrome and floating layers; off = solid surfaces. */
  translucency: boolean;
}

export interface GeneralSettings {
  startView: StartView;
  /** Play the intro animation at launch. */
  showIntro: boolean;
  /** Launch Jargonaut when you log in to the Mac. */
  openAtLogin: boolean;
  /** Show desktop notifications when an approval is waiting. */
  approvalNotifications: boolean;
  /** Opt-in flag for the Unified Continuous Build Workspace (`WHOLESTACK_CONTINUOUS_BUILD`). */
  continuousBuild: boolean;
  /** Show software shipping tools and use the Agent Workspace as the developer landing. */
  developerMode: boolean;
  /** Who answers live talk (electron/composer-model.ts `talkTransport`). This Mac still takes over a failed turn. */
  talkAi: TalkAi;
}

export interface PrivacySettings {
  /** Anonymous usage analytics (shared/telemetry-events.ts). On by default; nothing is sent while off. */
  telemetry: boolean;
  /** Send crash reports. Off by default. */
  crashReports: boolean;
  /**
   * Save redacted Reflex instructions on this device only (electron/utterance-log.ts), to build a labeled set.
   * Off by default. Never sent anywhere.
   */
  utteranceLog: boolean;
}

export interface UpdateSettings {
  channel: UpdateChannel;
  autoCheck: boolean;
}

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export interface AppSettings {
  version: typeof SETTINGS_SCHEMA_VERSION;
  appearance: AppearanceSettings;
  general: GeneralSettings;
  privacy: PrivacySettings;
  updates: UpdateSettings;
  /**
   * Free-form, non-secret preferences owned by sections registered from other modules
   * (e.g. Integrations, Models). Keyed by section id. Never put secrets here.
   */
  extras: Record<string, JsonValue>;
  /** Context compression for agent turns (shared/agent-compression.ts). Absent means 'morf' (DEFAULT_AGENT_COMPRESSION). */
  agentCompression?: AgentCompressionMode;
}

export type SettingsPatch = {
  appearance?: Partial<AppearanceSettings>;
  general?: Partial<GeneralSettings>;
  privacy?: Partial<PrivacySettings>;
  updates?: Partial<UpdateSettings>;
  /** Shallow per-key replace; a key set to null is removed. */
  extras?: Record<string, JsonValue | null>;
  agentCompression?: AgentCompressionMode;
};

export type ResetScope = 'all' | 'appearance' | 'general' | 'privacy' | 'updates';

export const DEFAULT_APPEARANCE: AppearanceSettings = Object.freeze({
  mode: 'light',
  theme: 'macos',
  accent: null,
  uiFont: 'system',
  monoFont: 'sf-mono',
  fontSize: 13,
  lineHeight: 'normal',
  density: 'comfortable',
  radius: 'default',
  motion: 'system',
  translucency: true,
}) as AppearanceSettings;

export const DEFAULT_SETTINGS: AppSettings = Object.freeze({
  version: SETTINGS_SCHEMA_VERSION,
  appearance: DEFAULT_APPEARANCE,
  general: Object.freeze({
    startView: 'home',
    showIntro: true,
    openAtLogin: false,
    approvalNotifications: true,
    continuousBuild: false,
    developerMode: false,
    talkAi: 'auto',
  }) as GeneralSettings,
  privacy: Object.freeze({ telemetry: true, crashReports: false, utteranceLog: false }) as PrivacySettings,
  updates: Object.freeze({ channel: 'stable', autoCheck: true }) as UpdateSettings,
  extras: Object.freeze({}) as Record<string, JsonValue>,
}) as AppSettings;

export const FONT_SIZE_MIN = 11;
export const FONT_SIZE_MAX = 18;

const MODES: readonly ColorMode[] = ['system', 'light', 'dark'];
const DENSITIES: readonly Density[] = ['compact', 'comfortable', 'spacious'];
const LINE_HEIGHTS: readonly LineHeight[] = ['tight', 'normal', 'relaxed'];
const RADII: readonly RadiusStyle[] = ['sharp', 'subtle', 'default', 'round'];
const MOTIONS: readonly MotionPref[] = ['system', 'reduce', 'full'];
const CHANNELS: readonly UpdateChannel[] = ['stable', 'beta', 'nightly'];
const START_VIEWS: readonly StartView[] = ['home', 'wholestack'];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function oneOf<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
}
function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback;
}
function id(v: unknown, fallback: string): string {
  return typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,40}$/.test(v) ? v : fallback;
}

/** #rgb / #rrggbb (any case) → #rrggbb lowercase; anything else → null. */
export function normalizeHexColor(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  return null;
}

function isJson(v: unknown, depth = 0): v is JsonValue {
  if (depth > 8) return false;
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return true;
  if (typeof v === 'number') return Number.isFinite(v);
  if (Array.isArray(v)) return v.every((x) => isJson(x, depth + 1));
  if (isRecord(v)) return Object.values(v).every((x) => isJson(x, depth + 1));
  return false;
}

/** Anything (a parsed file, an IPC payload) → a complete, valid AppSettings. Never throws. */
export function normalizeSettings(raw: unknown): AppSettings {
  const r = isRecord(raw) ? raw : {};
  const storedVersion = typeof r.version === 'number' && Number.isFinite(r.version) ? r.version : 0;
  let a = storedVersion >= APPEARANCE_RESET_BELOW_VERSION && isRecord(r.appearance) ? r.appearance : {};
  // Migrate the previous stock appearance once, preserving custom themes, fonts and accessibility settings.
  if (storedVersion === 3 && a.theme === 'obsidian' && a.mode === 'dark' && a.uiFont === 'geist' && a.monoFont === 'geist-mono' && a.accent == null) {
    a = { ...a, theme: 'macos', mode: 'dark', uiFont: 'system', monoFont: 'sf-mono' };
  }
  // Jargonaut is light now, like a Mac app (owner, 2026-11-06: "not dark like we have now"): the stock dark Mac look moves
  // to light once. Other themes, System, and a dark choice saved from here on are kept.
  if (storedVersion < 5 && a.theme === 'macos' && a.mode === 'dark') a = { ...a, mode: 'light' };
  const g = isRecord(r.general) ? r.general : {};
  const p = isRecord(r.privacy) ? r.privacy : {};
  const u = isRecord(r.updates) ? r.updates : {};
  const d = DEFAULT_SETTINGS;
  const size = typeof a.fontSize === 'number' && Number.isFinite(a.fontSize) ? Math.round(a.fontSize) : d.appearance.fontSize;
  const extras: Record<string, JsonValue> = {};
  if (isRecord(r.extras)) {
    for (const [k, v] of Object.entries(r.extras)) if (/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(k) && v !== null && isJson(v)) extras[k] = v;
  }
  return {
    version: SETTINGS_SCHEMA_VERSION,
    appearance: {
      mode: oneOf(a.mode, MODES, d.appearance.mode),
      theme: id(a.theme, d.appearance.theme),
      accent: normalizeHexColor(a.accent),
      uiFont: id(a.uiFont, d.appearance.uiFont),
      monoFont: id(a.monoFont, d.appearance.monoFont),
      fontSize: Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, size)),
      lineHeight: oneOf(a.lineHeight, LINE_HEIGHTS, d.appearance.lineHeight),
      density: oneOf(a.density, DENSITIES, d.appearance.density),
      radius: oneOf(a.radius, RADII, d.appearance.radius),
      motion: oneOf(a.motion, MOTIONS, d.appearance.motion),
      translucency: bool(a.translucency, d.appearance.translucency),
    },
    general: {
      startView: oneOf(g.startView, START_VIEWS, d.general.startView),
      showIntro: bool(g.showIntro, d.general.showIntro),
      openAtLogin: bool(g.openAtLogin, d.general.openAtLogin),
      approvalNotifications: bool(g.approvalNotifications, d.general.approvalNotifications),
      continuousBuild: bool(g.continuousBuild, d.general.continuousBuild),
      developerMode: bool(g.developerMode, d.general.developerMode),
      talkAi: oneOf(g.talkAi, TALK_AIS, d.general.talkAi),
    },
    privacy: {
      telemetry: bool(p.telemetry, d.privacy.telemetry),
      crashReports: bool(p.crashReports, d.privacy.crashReports),
      utteranceLog: bool(p.utteranceLog, d.privacy.utteranceLog),
    },
    updates: {
      channel: oneOf(u.channel, CHANNELS, d.updates.channel),
      autoCheck: bool(u.autoCheck, d.updates.autoCheck),
    },
    extras,
    // Kept only when valid; anything else reads as the default ('morf'), so stored documents keep their shape.
    ...(isAgentCompressionMode(r.agentCompression) ? { agentCompression: r.agentCompression } : {}),
  };
}

/** Apply a patch and re-validate. Unknown keys are dropped; invalid values fall back to defaults. */
export function applySettingsPatch(current: AppSettings, patch: unknown): AppSettings {
  if (!isRecord(patch)) return normalizeSettings(current);
  const pick = (k: string) => (isRecord(patch[k]) ? (patch[k] as Record<string, unknown>) : {});
  const extras: Record<string, unknown> = { ...current.extras };
  for (const [k, v] of Object.entries(pick('extras'))) {
    if (v === null) delete extras[k];
    else extras[k] = v;
  }
  return normalizeSettings({
    version: SETTINGS_SCHEMA_VERSION,
    appearance: { ...current.appearance, ...pick('appearance') },
    general: { ...current.general, ...pick('general') },
    privacy: { ...current.privacy, ...pick('privacy') },
    updates: { ...current.updates, ...pick('updates') },
    extras,
    agentCompression: 'agentCompression' in patch ? patch.agentCompression : current.agentCompression,
  });
}

export function resetSettings(current: AppSettings, scope: ResetScope): AppSettings {
  if (scope === 'all') return normalizeSettings(DEFAULT_SETTINGS);
  return normalizeSettings({ ...current, version: SETTINGS_SCHEMA_VERSION, [scope]: DEFAULT_SETTINGS[scope] });
}

/** What the main process knows that the renderer needs at first paint. */
export interface SettingsSnapshot {
  settings: AppSettings;
  /** The OS appearance right now (nativeTheme.shouldUseDarkColors). */
  systemDark: boolean;
  /** The OS "reduce motion" accessibility setting. */
  systemReducedMotion: boolean;
  systemReducedTransparency?: boolean;
}

export interface AboutInfo {
  name: string;
  version: string;
  electron: string;
  chrome: string;
  node: string;
  platform: string;
  arch: string;
  packaged: boolean;
  settingsFile: string | null;
}

export const SETTINGS_CHANNELS = {
  /** sendSync: SettingsSnapshot. Used by the preload before first paint. */
  getSync: 'settings:get-sync',
  get: 'settings:get',
  update: 'settings:update',
  reset: 'settings:reset',
  about: 'settings:about',
  openFile: 'settings:open-file',
  /** main → renderer: SettingsSnapshot after any change (this window's or another's, or the OS's). */
  changed: 'settings:changed',
} as const;

/** `window.wholestackSettings`, exposed by the preload. */
export interface SettingsBridge {
  /** The snapshot the preload read synchronously before first paint. */
  initial: SettingsSnapshot;
  get(): Promise<SettingsSnapshot>;
  update(patch: SettingsPatch): Promise<SettingsSnapshot>;
  reset(scope: ResetScope): Promise<SettingsSnapshot>;
  about(): Promise<AboutInfo>;
  /** Reveal app-settings.json in Finder. */
  openSettingsFile(): Promise<void>;
  onChanged(listener: (snapshot: SettingsSnapshot) => void): () => void;
}

/**
 * Resolves whether the Unified Continuous Build Workspace is active from either
 * `WHOLESTACK_CONTINUOUS_BUILD` environment override or `settings.general.continuousBuild`.
 */
export function resolveContinuousBuildSetting(
  settings?:
    | Partial<AppSettings>
    | { continuousBuild?: boolean | null; general?: { continuousBuild?: boolean | null } | null }
    | null,
  env?: Readonly<Record<string, string | undefined>>,
): boolean {
  // Renderer (contextIsolation): process.env lacks the flag, so read the CB-06 preload bridge.
  const bridged = (globalThis as { wholestackContinuousBuildEnv?: { flag?: string | null } })
    .wholestackContinuousBuildEnv?.flag;
  const processEnv =
    typeof process !== 'undefined' && typeof process.env === 'object'
      ? (process.env as Record<string, string | undefined>)
      : undefined;
  const effectiveEnv =
    env ??
    (typeof bridged === 'string'
      ? { ...processEnv, [CONTINUOUS_BUILD_FLAG.env]: bridged }
      : processEnv);
  const rawEnv = effectiveEnv?.[CONTINUOUS_BUILD_FLAG.env];
  if (rawEnv === '0' || rawEnv === 'false') {
    return false;
  }
  const topLevel =
    settings && 'continuousBuild' in settings && typeof settings.continuousBuild === 'boolean'
      ? settings.continuousBuild
      : undefined;
  const generalFlag =
    settings &&
    'general' in settings &&
    settings.general &&
    typeof settings.general.continuousBuild === 'boolean'
      ? settings.general.continuousBuild
      : undefined;
  const flag = generalFlag ?? topLevel ?? false;
  return isContinuousBuildEnabled({
    setting: flag,
    env: rawEnv === 'true' ? { ...effectiveEnv, [CONTINUOUS_BUILD_FLAG.env]: '1' } : effectiveEnv,
  });
}


