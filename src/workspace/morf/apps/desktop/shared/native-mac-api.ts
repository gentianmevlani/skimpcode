// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT); type-checked in Morf, not here.
import type { NativeMusicBridge } from './native-music.js';
import type { AppleFoundationPromptResult, MacLocalAiSnapshot } from './mac-local-ai.js';

/**
 * Native Mac bridge contract (electron/native-mac.ts). Exposed as `window.wholestackNativeMac`.
 *
 * The renderer can ask; it can never grant. Jargonaut reads the app it was summoned from and never types into it:
 * text Jargonaut writes is offered to copy instead.
 *
 * Reads go to the app Jargonaut was summoned from (main remembers it before Jargonaut takes the
 * front), never to Jargonaut itself. Opened inside Jargonaut, there is no such app.
 */
export const NATIVE_MAC_CHANNELS = {
  status: 'ws-native-mac:status',
  context: 'ws-native-mac:context',
  openAccessibilitySettings: 'ws-native-mac:open-accessibility-settings',
  browserContext: 'ws-native-mac:browser-context',
  selectedFiles: 'ws-native-mac:selected-files',
  mediaStatus: 'ws-native-mac:media-status',
  controlMedia: 'ws-native-mac:control-media',
  calendarEvents: 'ws-native-mac:calendar-events',
  createCalendarEvent: 'ws-native-mac:create-calendar-event',
  reminders: 'ws-native-mac:reminders',
  createReminder: 'ws-native-mac:create-reminder',
  unreadMail: 'ws-native-mac:unread-mail',
  selectedMail: 'ws-native-mac:mail-selected',
  readMailMessage: 'ws-native-mac:mail-read',
  searchNotes: 'ws-native-mac:notes-search',
  readNote: 'ws-native-mac:notes-read',
  createNote: 'ws-native-mac:create-note',
  keynoteContext: 'ws-native-mac:keynote-context',
  localAiStatus: 'ws-native-mac:local-ai-status',
  appleFoundationPrompt: 'ws-native-mac:apple-ai-prompt',
  location: 'ws-native-mac:location',
} as const;

export interface NativeMacStatusView {
  readonly supported: boolean;
  readonly accessibility: boolean;
  readonly screenRecording: string;
  readonly microphone: string;
  /** The app Jargonaut was summoned from, which reads and typing go to; null when Jargonaut was opened inside Jargonaut. */
  readonly targetApp: string | null;
  /** Text or files the owner sent from another app's Services menu, waiting to be read (electron/mac-services.ts). */
  readonly serviceShare?: 'text' | 'files' | null;
}

export interface NativeMacContextView {
  readonly appName: string | null;
  readonly bundleId: string | null;
  readonly windowTitle: string | null;
  readonly selectedText: string;
  readonly focusedRole: string | null;
  readonly canTypeHere: boolean;
  readonly visibleWindowText: string | null;
  readonly browserUrl?: string | null;
  readonly selectedFiles?: readonly SelectedFileView[];
  readonly privacyClassification?: 'public' | 'project' | 'confidential' | 'restricted';
  /** Set when the app or page is on the never-read list: nothing was read. */
  readonly redactedReason?: string;
}

export interface SelectedFileView {
  readonly path: string;
  readonly name: string;
}

export interface BrowserContextView {
  readonly browser: string;
  readonly bundleId: string;
  readonly url: string;
  readonly title: string;
}

export interface MediaStatusView {
  readonly player: 'Music' | 'Spotify' | null;
  readonly state: 'playing' | 'paused' | 'stopped';
  readonly track: string | null;
  readonly artist: string | null;
  readonly album: string | null;
}

export type MediaCommand = 'playPause' | 'next' | 'previous';

export interface CalendarEventView {
  readonly title: string;
  readonly startIso: string;
  readonly endIso: string;
  readonly calendar: string;
  readonly location?: string | null;
}

export interface ReminderItemView {
  readonly id: string;
  readonly name: string;
  readonly list: string;
  readonly completed: boolean;
  readonly dueDateIso?: string | null;
}

export interface UnreadMailView {
  readonly subject: string;
  readonly sender: string;
  readonly dateReceived: string;
}

export interface MailMessageDetailView {
  readonly id: number;
  readonly messageId: string;
  readonly subject: string;
  readonly sender: string;
  readonly dateReceived: string;
  readonly content: string;
  readonly attachments: readonly string[];
  readonly contentTruncated?: boolean;
}

export interface NoteSummaryView {
  readonly id: string;
  readonly name: string;
  readonly folder: string;
  readonly snippet: string;
  readonly modificationDate: string;
}

export interface NoteDetailView {
  readonly id: string;
  readonly name: string;
  readonly folder: string;
  readonly body: string;
  readonly creationDate: string;
  readonly modificationDate: string;
}

export interface KeynoteSlideView {
  readonly slideNumber: number;
  readonly layout: string;
  readonly title: string;
  readonly body: string;
  readonly presenterNotes: string;
  readonly skipped: boolean;
}

export interface KeynoteContextView {
  readonly documentName: string;
  readonly theme: string;
  readonly slideCount: number;
  readonly currentSlide: KeynoteSlideView | null;
  readonly slides: readonly KeynoteSlideView[];
}

export interface LocationView {
  readonly latitude: number;
  readonly longitude: number;
  readonly accuracyMeters: number;
  readonly cachedAt: number;
}


export interface NativeMacBridge {
  /** Opt-in native Apple Music and Spotify setup and playback. */
  music?: NativeMusicBridge;
  status(): Promise<NativeMacStatusView>;
  /** The summoned-from app's context. null when unsupported, Accessibility is off, or there is no such app. */
  context(options?: { readWindowText?: boolean }): Promise<NativeMacContextView | null>;
  /** System Settings › Privacy & Security › Accessibility. */
  openAccessibilitySettings(): Promise<void>;
  /** Active browser URL and tab title across 14 macOS browsers (Safari, Orion, Chrome, Arc, Brave, Edge, Vivaldi, Helium, Comet, Thorium, Wavebox, Opera, Chromium). */
  browserContext?(bundleId?: string): Promise<BrowserContextView | null>;
  /** Selected files/folders in Finder, Path Finder, or Bloom. */
  selectedFiles?(bundleId?: string): Promise<readonly SelectedFileView[]>;
  /** Currently playing Apple Music or Spotify track. */
  mediaStatus?(): Promise<MediaStatusView>;
  /** Control Apple Music or Spotify playback. */
  controlMedia?(command: MediaCommand): Promise<{ readonly ok: boolean; readonly error?: string }>;
  /** Upcoming Apple Calendar events. */
  calendarEvents?(daysAhead?: number): Promise<readonly CalendarEventView[]>;
  /** Create a new Apple Calendar event (requires Volition confirmation). */
  createCalendarEvent?(input: { title: string; startIso: string; endIso: string; notes?: string }): Promise<{ readonly ok: boolean; readonly error?: string }>;
  /** Incomplete Apple Reminders items. */
  reminders?(listName?: string): Promise<readonly ReminderItemView[]>;
  /** Create a new Apple Reminder (requires Volition confirmation). */
  createReminder?(input: { title: string; listName?: string; body?: string }): Promise<{ readonly ok: boolean; readonly error?: string }>;
  /** Summary of unread Apple Mail messages. */
  unreadMail?(limit?: number): Promise<readonly UnreadMailView[]>;
  /** Currently selected messages in Apple Mail (deduplicated by messageId). */
  selectedMail?(): Promise<readonly MailMessageDetailView[]>;
  /** Read bounded message content from Apple Mail by messageId. */
  readMailMessage?(input: { messageId: string; mailId?: number; maxChars?: number }): Promise<MailMessageDetailView | null>;
  /** Search Apple Notes by keyword and optional folder. */
  searchNotes?(input?: { query?: string; folder?: string; limit?: number }): Promise<readonly NoteSummaryView[]>;
  /** Read an Apple Note by its identifier. */
  readNote?(id: string): Promise<NoteDetailView | null>;
  /** Create an Apple Note (requires Volition confirmation). */
  createNote?(input: { title: string; body: string; folder?: string }): Promise<{ readonly ok: boolean; readonly error?: string }>;
  /** Read front Apple Keynote presentation slides, notes, and theme. */
  keynoteContext?(): Promise<KeynoteContextView | null>;
  /** Apple Silicon unified memory, FoundationModels.framework readiness, and local GGUF/MLX/Ollama cache. */
  localAiStatus?(): Promise<MacLocalAiSnapshot>;
  /** Run an on-device prompt against Apple's FoundationModels.framework (macOS 26+ on Apple Silicon). */
  appleFoundationPrompt?(input: { system?: string; prompt: string }): Promise<AppleFoundationPromptResult>;
  /** Current CoreLocation coordinates (cached 15 minutes). */
  location?(): Promise<LocationView | null>;
}

/** Why the summoned-from app cannot be read or typed into right now, in the owner's words; null when it can. */
export function nativeMacBlocked(s: NativeMacStatusView | null): string | null {
  if (!s?.supported) return 'Reading other apps needs macOS.';
  // A Services share is what the owner handed over themselves: no other app is read for it.
  if (s.serviceShare) return null;
  if (!s.accessibility) return 'Jargonaut needs Accessibility permission (System Settings, Privacy & Security, Accessibility) to read other apps.';
  if (!s.targetApp) return 'Jargonaut was opened inside Jargonaut. Press the Jargonaut shortcut from the app you want it to see.';
  return null;
}

declare global {
  interface Window {
    wholestackNativeMac?: NativeMacBridge;
  }
}
