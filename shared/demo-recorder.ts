/**
 * SkimpCode's demo recorder: a screen recording the owner starts from the prompt box's + menu, produced into a finished demo video by SkimpCode
 * (zoom on click, cursor, spotlight, frame, click and typing sounds). Main owns the screen source and the input log; the
 * renderer records and produces. Nothing is uploaded: the raw take and the produced video stay in the renderer until the
 * owner presses Save, which writes one file where they choose.
 *
 * The input log never holds what was typed. A key press is a time and a sound class, nothing else (electron/native/demo-input.swift).
 */

/** What the take shows: the display under the cursor (SkimpCode steps aside), or SkimpCode's own window. */
export type DemoTarget = 'screen' | 'window';

/** One thing that happened during the take. `t` is milliseconds since the epoch (main's clock); x and y are 0..1 of the recorded area. */
export type DemoEvent =
  | { readonly kind: 'move'; readonly t: number; readonly x: number; readonly y: number }
  | { readonly kind: 'click'; readonly t: number; readonly x: number; readonly y: number; readonly button: 'left' | 'right' }
  /**
   * A key went down. `sound` picks the sample (space and return sound deeper). The key itself is never recorded, except a
   * shortcut: with ⌘, ⌃ or ⌥ held, `combo` names it ("⌘⇧K") so the video can show it. Plain typing, shifted or not, has no combo.
   */
  | { readonly kind: 'key'; readonly t: number; readonly sound: KeySound; readonly combo?: string };

export type KeySound = 'key' | 'space' | 'return' | 'delete';

export interface DemoStartRequest { readonly target: DemoTarget }

export interface DemoStarted {
  /** Recorded area in screen points; events are already normalised to it. */
  readonly width: number;
  readonly height: number;
  /**
   * Whether clicks and keys are being logged system-wide. False when macOS has not granted Input Monitoring (or the helper is
   * missing): the take still records, and only clicks inside SkimpCode's own window drive zoom and sounds.
   */
  readonly inputs: boolean;
  /** Why `inputs` is false, in words for the owner. */
  readonly inputsProblem: string | null;
}

export interface DemoLog {
  readonly events: readonly DemoEvent[];
  /** Events dropped after the cap (a very long take); the video is still whole. */
  readonly dropped: number;
}

export type DemoResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly message: string };

/** Largest produced video main will write (2 GB). */
export const DEMO_MAX_SAVE_BYTES = 2 * 1024 * 1024 * 1024;
/** Most narration main will transcribe for captions: 20 minutes of mono 16 kHz PCM16, plus the WAV header. */
export const DEMO_MAX_TRANSCRIBE_BYTES = 20 * 60 * 16_000 * 2 + 44;

export interface DemoWord { readonly text: string; readonly start: number; readonly end: number }
export type DemoTranscript = DemoResult<{ readonly words: readonly DemoWord[] }>;

/** Longest take: 20 minutes. Main stops the input log at the cap; the renderer stops recording. */
export const DEMO_MAX_TAKE_MS = 20 * 60_000;

/** Stops the take from any app. Held only while one is recording. */
export const DEMO_STOP_SHORTCUT = { keys: 'Control+Alt+S', label: '⌃⌥S' } as const;

export interface DemoBridge {
  start(request: DemoStartRequest): Promise<DemoResult<DemoStarted>>;
  rolling(): Promise<void>;
  stop(): Promise<DemoResult<DemoLog>>;
  produced(): Promise<void>;
  /** Null when the owner cancelled the dialog. */
  save(bytes: Uint8Array, extension: 'mp4' | 'webm' | 'gif'): Promise<DemoResult<string | null>>;
  /** Opens the Mac's privacy page for what is missing. */
  openSettings(kind: 'screen' | 'input'): Promise<void>;
  /** Local transcription for captions; absent in builds without it. */
  transcribe?(wav: Uint8Array): Promise<DemoTranscript>;
}
