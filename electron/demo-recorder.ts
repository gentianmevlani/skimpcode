/**
 * SkimpCode's demo recorder, main side: which screen the next take shows, and the input log that drives zoom on click and the
 * click and typing sounds. The renderer records the pixels (getDisplayMedia, answered here only for an armed take from
 * SkimpCode's own page) and produces the video; nothing here sends anything anywhere.
 *
 * The cursor is sampled at 60 Hz with Electron's screen API. Clicks and keys come from native/demo-input.swift, a
 * listen-only tap that logs a key as a sound class, never as the key. Without Input Monitoring the take still records;
 * the page then adds the clicks it saw inside SkimpCode's own window (same wall clock) when it produces the video.
 */
import type { ChildProcessWithoutNullStreams } from 'node:child_process';

import { DEMO_MAX_TAKE_MS, type DemoEvent, type DemoLog, type DemoResult, type DemoStarted, type DemoTarget, type KeySound } from '../shared/demo-recorder.js';

export interface Rect { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

/** What getDisplayMedia is answered with: the Electron DesktopCapturerSource, kept opaque here. */
export type CaptureSource = { readonly id: string };

export interface DemoRecorderDeps {
  /** The display under the cursor (screen points) and its capturer source; null when the capturer has none for it. */
  readonly screenSource: () => Promise<{ bounds: Rect; source: CaptureSource } | null>;
  /** SkimpCode's own window: its content area in screen points and its capturer source. */
  readonly windowSource: () => Promise<{ bounds: Rect; source: CaptureSource } | null>;
  readonly cursor: () => { x: number; y: number };
  /** Starts native/islx-demo-input. Throws when the helper is missing (an unbuilt dev tree). */
  readonly launchInput: () => ChildProcessWithoutNullStreams;
  /** Steps SkimpCode out of a whole-screen take, and back. */
  readonly hide: (owner: number) => void;
  readonly show: (owner: number) => void;
  /** Route the stop shortcut back to the page whose MediaRecorder owns the take. */
  readonly summon: (owner: number) => void;
  readonly now?: () => number;
  /** How long the helper may take to report its tap is live before the take goes on without it (default 1.5 s). */
  readonly inputTimeoutMs?: number;
}

const MAX_EVENTS = 150_000;
const SAMPLE_MS = 1000 / 60;
const ARM_MS = 15_000;
/** A shortcut name from the helper: modifier glyphs (at least one of ⌃ ⌥ ⌘) then one key name. Anything else is dropped. */
const SHORTCUT = /^(?=[⌃⌥⇧⌘]*[⌃⌥⌘])[⌃⌥⇧⌘]{1,4}([A-Z0-9=\-\[\];',./`\\]|↩|⇥|Space|⌫|esc|⌦|[←→↓↑]|F(?:[1-9]|1[0-2]))$/u;
const KEY_SOUNDS: ReadonlySet<string> = new Set<KeySound>(['key', 'space', 'return', 'delete']);
const INPUT_DENIED = `Zoom on click and typing sounds need Input Monitoring for SkimpCode (Privacy & Security). Until then, only clicks inside SkimpCode count.`;
const INPUT_MISSING = 'The input helper is not built in this copy of SkimpCode, so only clicks inside SkimpCode count.';

interface Take {
  readonly owner: number;
  readonly target: DemoTarget;
  readonly bounds: Rect;
  source: CaptureSource | null;
  readonly armedAt: number;
  readonly events: DemoEvent[];
  dropped: number;
  helper: ChildProcessWithoutNullStreams | null;
  sampler: ReturnType<typeof setInterval> | null;
  cap: ReturnType<typeof setTimeout> | null;
  hidden: boolean;
  lastMove: { x: number; y: number } | null;
}

export class DemoRecorder {
  private take: Take | null = null;
  private readonly now: () => number;

  constructor(private readonly deps: DemoRecorderDeps) {
    this.now = deps.now ?? Date.now;
  }

  get recording(): boolean { return this.take !== null; }

  /** A hidden screen take must stop in its original page, rather than opening another SkimpCode window. */
  summon(): boolean {
    if (!this.take) return false;
    this.deps.summon(this.take.owner);
    return true;
  }

  /** Arms the source for one getDisplayMedia call from `owner` and starts the log. One take at a time. */
  async start(owner: number, target: unknown): Promise<DemoResult<DemoStarted>> {
    if (target !== 'screen' && target !== 'window') return { ok: false, message: 'Record the screen or the SkimpCode window.' };
    if (this.take) return { ok: false, message: 'A demo is already recording. Stop it first.' };
    let found: { bounds: Rect; source: CaptureSource } | null;
    try { found = await (target === 'screen' ? this.deps.screenSource() : this.deps.windowSource()); } catch { found = null; }
    if (!found || found.bounds.width <= 0 || found.bounds.height <= 0) {
      return { ok: false, message: `SkimpCode cannot see the screen. Turn on Screen Recording for SkimpCode, then try again.` };
    }
    if (this.take) return { ok: false, message: 'A demo is already recording. Stop it first.' };
    const take: Take = {
      owner, target, bounds: found.bounds, source: found.source, armedAt: this.now(), events: [], dropped: 0,
      helper: null, sampler: null, cap: null, hidden: false, lastMove: null,
    };
    this.take = take;
    take.sampler = setInterval(() => this.sample(take), SAMPLE_MS);
    take.cap = setTimeout(() => { if (this.take === take) this.endInputs(take); }, DEMO_MAX_TAKE_MS);
    const inputs = await this.startInputs(take);
    return { ok: true, value: { width: found.bounds.width, height: found.bounds.height, inputs: inputs === null, inputsProblem: inputs } };
  }

  /**
   * The getDisplayMedia answer: the armed source, once, for the page that armed it and only shortly after. Anything else is refused,
   * so no other page (and no later call from this one) gets the screen.
   */
  answer(requester: number): CaptureSource | null {
    const take = this.take;
    if (!take || !take.source || take.owner !== requester || this.now() - take.armedAt > ARM_MS) return null;
    const source = take.source;
    take.source = null;
    return source;
  }

  /** The recorder is rolling: a whole-screen take gets SkimpCode out of the shot. */
  rolling(owner: number): void {
    const take = this.take;
    if (!take || take.owner !== owner || take.target !== 'screen' || take.hidden) return;
    take.hidden = true;
    this.deps.hide(owner);
  }

  stop(owner: number): DemoResult<DemoLog> {
    const take = this.take;
    if (!take || take.owner !== owner) return { ok: false, message: 'No demo is recording.' };
    this.endInputs(take);
    this.take = null;
    if (take.hidden) this.deps.show(owner);
    return { ok: true, value: { events: take.events, dropped: take.dropped } };
  }

  /** The page that owns the take went away (reload, crash, window closed): stop logging and bring SkimpCode back. */
  abandon(owner: number): void {
    if (this.take?.owner === owner) this.stop(owner);
  }

  private endInputs(take: Take): void {
    if (take.sampler) clearInterval(take.sampler);
    if (take.cap) clearTimeout(take.cap);
    take.sampler = null; take.cap = null; take.source = null;
    const helper = take.helper;
    take.helper = null;
    if (helper) { try { helper.stdin.end(); } catch { /* already gone */ } try { helper.kill(); } catch { /* already gone */ } }
  }

  private push(take: Take, event: DemoEvent): void {
    if (take.events.length >= MAX_EVENTS) { take.dropped++; return; }
    take.events.push(event);
  }

  /** Screen point → 0..1 of the recorded area (may fall outside 0..1 when the cursor is on another display; production clamps). */
  private norm(take: Take, p: { x: number; y: number }): { x: number; y: number } {
    const r = (n: number) => Math.round(n * 10_000) / 10_000;
    return { x: r((p.x - take.bounds.x) / take.bounds.width), y: r((p.y - take.bounds.y) / take.bounds.height) };
  }

  private sample(take: Take): void {
    if (this.take !== take) return;
    let p: { x: number; y: number };
    try { p = this.norm(take, this.deps.cursor()); } catch { return; }
    if (take.lastMove && take.lastMove.x === p.x && take.lastMove.y === p.y) return;
    take.lastMove = p;
    this.push(take, { kind: 'move', t: this.now(), ...p });
  }

  /** Null when the system-wide log is live; otherwise why not, for the owner. */
  private startInputs(take: Take): Promise<string | null> {
    let helper: ChildProcessWithoutNullStreams;
    try { helper = this.deps.launchInput(); } catch { return Promise.resolve(INPUT_MISSING); }
    take.helper = helper;
    return new Promise((resolve) => {
      let settled = false;
      const settle = (problem: string | null) => { if (!settled) { settled = true; clearTimeout(timer); resolve(problem); } };
      const timer = setTimeout(() => settle(INPUT_DENIED), this.deps.inputTimeoutMs ?? 1500);
      let out = '';
      let err = '';
      helper.stdout.on('data', (chunk: Buffer) => {
        out += chunk.toString('utf8');
        if (out.length > 65_536) { out = ''; return; }
        const lines = out.split('\n');
        out = lines.pop()!;
        for (const line of lines) this.input(take, line);
      });
      helper.stderr.on('data', (chunk: Buffer) => {
        err += chunk.toString('utf8');
        if (err.includes('ready')) settle(null);
        else if (err.includes('error:')) settle(INPUT_DENIED);
        if (err.length > 4096) err = '';
      });
      helper.once('error', () => settle(INPUT_MISSING));
      helper.once('close', () => { if (take.helper === helper) take.helper = null; settle(INPUT_DENIED); });
    });
  }

  /** One line from the helper. The helper is ours, but its output is still checked field by field. */
  private input(take: Take, line: string): void {
    if (this.take !== take) return;
    let raw: unknown;
    try { raw = JSON.parse(line); } catch { return; }
    if (!raw || typeof raw !== 'object') return;
    const e = raw as Record<string, unknown>;
    if (typeof e.t !== 'number' || !Number.isFinite(e.t)) return;
    if (e.k === 'click' && typeof e.x === 'number' && typeof e.y === 'number' && Number.isFinite(e.x) && Number.isFinite(e.y)) {
      this.push(take, { kind: 'click', t: e.t, ...this.norm(take, { x: e.x, y: e.y }), button: e.b === 'right' ? 'right' : 'left' });
    } else if (e.k === 'key' && typeof e.s === 'string' && KEY_SOUNDS.has(e.s)) {
      const combo = typeof e.c === 'string' && SHORTCUT.test(e.c) ? e.c : null;
      this.push(take, { kind: 'key', t: e.t, sound: e.s as KeySound, ...(combo ? { combo } : {}) });
    }
  }
}
