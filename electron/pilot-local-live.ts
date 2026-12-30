/**
 * Models that see the screen through a subscription the user already has (Claude Code on a Claude plan, Antigravity on a
 * Google plan), and the speech on this Mac: Kokoro speaks, Apple's recogniser, whisper.cpp and Moonshine listen.
 */
import { execFile, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeBinary } from './creative-subscription.js';
import { spawnTree, stopTree } from '../shared/process-tree.mjs';

/** One model call: the newest frame (JPEG, base64 — empty string for AX-only text turns), prompt, abort signal, optional earlier frames, and optional partial-text callback. */
export type Brain = ((
  jpeg: string,
  prompt: string,
  signal: AbortSignal,
  recent?: readonly string[],
  onText?: (soFar: string) => void,
) => Promise<string>) & {
  /** Forget the conversation; called at the start of every request. */
  reset?: () => void;
  /** Stop any kept process; called when Live ends. */
  close?: () => void;
  /** Start the kept process now, before the first prompt, so that prompt skips the CLI's start-up. */
  warm?: () => void;
  /** Whose model answers, and which one. */
  by?: readonly [provider: string, model: string];
};

/* ---------- brains ---------- */

const allFrames = (jpeg: string, recent?: readonly string[]): string[] => {
  const list = recent?.length ? [...recent, jpeg] : [jpeg];
  return list.filter((frame) => typeof frame === 'string' && frame.length > 0);
};

const CLAUDE_ARGS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--include-partial-messages', '--verbose',
  '--no-session-persistence', '--tools', '', '--strict-mcp-config', '--setting-sources', 'project,local'];
const claudeMessage = (jpeg: string, prompt: string, recent?: readonly string[]) => JSON.stringify({ type: 'user', message: { role: 'user', content: [
  ...allFrames(jpeg, recent).map((data) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } })),
  { type: 'text', text: prompt },
] } }) + '\n';
type Spawn = (cmd: string, args: readonly string[], opts: { cwd: string; stdio: ['pipe', 'pipe', 'pipe']; env?: NodeJS.ProcessEnv }) => ChildProcessWithoutNullStreams;

export interface WarmClaudeBrainOptions {
  /** Optional model passed via `--model` (e.g. `haiku` or `sonnet` for low-latency UI stepping). */
  readonly model?: string;
  /** Keep a hot standby process ready so `reset()` swaps with 0ms cold-spawn delay. */
  readonly prewarmStandby?: boolean;
  /** Optional environment overrides (e.g. `CLAUDE_CONFIG_DIR` for an extra login profile). */
  readonly env?: NodeJS.ProcessEnv;
}

function extractClaudeStreamDelta(parsed: Record<string, unknown>): string {
  if (parsed.type === 'stream_event') {
    const ev = parsed.event as { type?: string; delta?: { type?: string; text?: string } } | undefined;
    if (ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && typeof ev.delta.text === 'string') {
      return ev.delta.text;
    }
  }
  return '';
}

/** One Claude Code process per call (the fallback when the warm process cannot start). */
export const claudeBrain = (dir: string, spawnFn: Spawn = spawnTree as Spawn): Brain => (jpeg, prompt, signal, recent) => new Promise((done, fail) => {
  const bin = claudeBinary();
  if (!bin) return fail(new Error('Claude Code is not installed.'));
  mkdirSync(dir, { recursive: true });
  const child = spawnFn(bin, CLAUDE_ARGS, { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (b: Buffer) => { out += b.toString(); });
  const stop = () => void stopTree(child);
  signal.addEventListener('abort', stop, { once: true });
  child.on('error', fail);
  child.on('close', () => {
    signal.removeEventListener('abort', stop);
    if (signal.aborted) return fail(new Error('Cancelled.'));
    const line = out.split('\n').find((l) => l.includes('"type":"result"'));
    const result = line ? JSON.parse(line) as { result?: string; is_error?: boolean } : null;
    if (!result || result.is_error) return fail(new Error(`Claude: ${result?.result ?? 'no answer'}`.slice(0, 280)));
    done(result.result ?? '');
  });
  child.stdin.end(claudeMessage(jpeg, prompt, recent));
});

/**
 * One Claude Code process kept for a whole request: each step is one more stream-json message on its stdin.
 * Streams token deltas via `--include-partial-messages` into `onText` so actions start firing before the reply finishes.
 * When `prewarmStandby` is enabled, keeps a hot standby process so `reset()` swaps cleanly with zero cold-spawn stall.
 */
export function warmClaudeBrain(
  dir: string,
  spawnFn: Spawn = spawnTree as Spawn,
  bin: string | null = claudeBinary(),
  opts: WarmClaudeBrainOptions = {},
): Brain {
  const useStandby = opts.prewarmStandby ?? (spawnFn === (spawnTree as Spawn) && !process.env.VITEST);
  const spawnArgs = opts.model?.trim() ? [...CLAUDE_ARGS, '--model', opts.model.trim()] : CLAUDE_ARGS;
  let child: ChildProcessWithoutNullStreams | null = null;
  let standby: ChildProcessWithoutNullStreams | null = null;
  let closed = false;
  let buffer = '';
  let waiting: {
    done: (text: string) => void;
    fail: (err: Error) => void;
    deltas: string;
    onText?: (soFar: string) => void;
  } | null = null;

  const killProc = (proc: ChildProcessWithoutNullStreams | null) => {
    if (proc && proc.exitCode === null) {
      void stopTree(proc);
    }
  };

  const spawnFresh = (): ChildProcessWithoutNullStreams => {
    if (!bin) throw new Error('Claude Code is not installed.');
    mkdirSync(dir, { recursive: true });
    const c = spawnFn(bin, spawnArgs, {
      cwd: dir,
      stdio: ['pipe', 'pipe', 'pipe'],
      ...(opts.env ? { env: { ...process.env, ...opts.env } } : {}),
    });
    c.stdin.on('error', () => {});
    c.stderr?.resume?.();
    return c;
  };

  const warmStandby = () => {
    if (!useStandby || closed || standby || !bin) return;
    try {
      const s = spawnFresh();
      const dropStandby = () => { if (standby === s) standby = null; };
      s.on('close', dropStandby);
      s.on('error', dropStandby);
      standby = s;
    } catch {
      standby = null;
    }
  };

  const attachActive = (c: ChildProcessWithoutNullStreams) => {
    buffer = '';
    c.stdout.on('data', (b: Buffer) => {
      if (child !== c) return;
      buffer += b.toString();
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        if (line.includes('"type":"stream_event"') && waiting) {
          try {
            const parsed = JSON.parse(line) as Record<string, unknown>;
            const delta = extractClaudeStreamDelta(parsed);
            if (delta) {
              waiting.deltas += delta;
              waiting.onText?.(waiting.deltas);
            }
          } catch { /* ignore malformed partial event */ }
          continue;
        }
        if (!line.includes('"type":"result"')) continue;
        const w = waiting;
        waiting = null;
        try {
          const r = JSON.parse(line) as { result?: string; is_error?: boolean };
          if (r.is_error) w?.fail(new Error(`Claude: ${r.result ?? 'error'}`.slice(0, 280)));
          else w?.done(r.result || w.deltas || '');
        } catch { w?.fail(new Error('Claude sent an unreadable answer.')); }
      }
    });
    const gone = () => {
      if (child !== c) return;
      child = null;
      const w = waiting;
      waiting = null;
      w?.fail(new Error('Claude Code stopped.'));
    };
    c.on('close', gone);
    c.on('error', gone);
    child = c;
    return c;
  };

  const start = () => {
    if (standby && standby.exitCode === null) {
      const promoted = standby;
      standby = null;
      attachActive(promoted);
      warmStandby();
      return promoted;
    }
    const fresh = spawnFresh();
    attachActive(fresh);
    warmStandby();
    return fresh;
  };

  const killActive = () => {
    const c = child;
    child = null;
    buffer = '';
    killProc(c);
  };

  const reset = () => {
    killActive();
    if (useStandby && !closed && standby && standby.exitCode === null) {
      const promoted = standby;
      standby = null;
      attachActive(promoted);
    }
    warmStandby();
  };

  const closeAll = () => {
    closed = true;
    killActive();
    const s = standby;
    standby = null;
    killProc(s);
  };

  const brain: Brain = (jpeg, prompt, signal, recent, onText) => new Promise<string>((done, fail) => {
    if (signal.aborted) return fail(new Error('Cancelled.'));
    let c: ChildProcessWithoutNullStreams;
    try { c = child && child.exitCode === null ? child : start(); } catch (err) { return fail(err as Error); }
    const onAbort = () => { waiting = null; killActive(); fail(new Error('Cancelled.')); };
    signal.addEventListener('abort', onAbort, { once: true });
    waiting = {
      done: (t) => { signal.removeEventListener('abort', onAbort); done(t); },
      fail: (e) => { signal.removeEventListener('abort', onAbort); fail(e); },
      deltas: '',
      onText,
    };
    c.stdin.write(claudeMessage(jpeg, prompt, recent));
  });
  brain.reset = reset;
  brain.close = closeAll;
  brain.by = ['claude-code', opts.model?.trim() || 'default'];
  return brain;
}

export function agyBinary(): string | null {
  return [process.env.ISLX_AGY_BIN || '', join(homedir(), '.local/bin/agy'), '/opt/homebrew/bin/agy', '/usr/local/bin/agy']
    .find((p) => p && existsSync(p)) ?? null;
}

export interface AgyBrainOptions {
  readonly model?: string | null;
  readonly effort?: string | null;
  readonly spawnFn?: Spawn;
  readonly cleanupSession?: (sessionId: string) => void;
}

/** Resolves an Antigravity ACP model id (e.g. `gemini-4-neon` + `medium` → `gemini-4-neon-medium`). */
export function agyAcpModelId(model?: string | null, effort?: string | null): string {
  const raw = model?.trim() ?? '';
  const base = !raw || raw === 'auto' || raw === 'default' || raw === 'antigravity' ? 'gemini-4-neon' : raw;
  if (/-(?:low|medium|high|xhigh)$/i.test(base) || /orchestrator/i.test(base)) return base;
  const rawEffort = effort?.trim().toLowerCase() ?? 'medium';
  let mapped = rawEffort === 'minimal' ? 'low'
    : rawEffort === 'ultra' || rawEffort === 'max' ? 'xhigh'
    : ['low', 'medium', 'high', 'xhigh'].includes(rawEffort) ? rawEffort : 'medium';
  if (mapped === 'xhigh' && /(?:carbon|claude)/i.test(base)) mapped = 'high';
  return `${base}-${mapped}`;
}

/**
 * Antigravity (`agy acp`): one Agent Client Protocol process for the whole Live session, a new ACP session per request.
 * Pilot offers the agent no file system or terminal and declines every permission request, so it can only answer.
 */
export function acpBrain(
  bin: string | null,
  args: readonly string[],
  dir: string,
  label: string,
  spawnFn: Spawn = spawnTree as Spawn,
  modelId?: string | null,
  cleanupSession?: (sessionId: string) => void,
): Brain {
  let child: ChildProcessWithoutNullStreams | null = null;
  let ready: Promise<{ image: boolean }> | null = null;
  let session: string | null = null;
  const ephemeralSessions = new Set<string>();
  let nextId = 1;
  let buffer = '';
  const pending = new Map<number, { done: (v: unknown) => void; fail: (e: Error) => void }>();
  let text = '';
  let activeOnText: ((soFar: string) => void) | undefined;
  const flushSessions = (ids?: readonly string[]) => {
    if (!cleanupSession) {
      if (!ids) ephemeralSessions.clear();
      return;
    }
    const list = ids ? [...ids] : [...ephemeralSessions];
    for (const id of list) {
      ephemeralSessions.delete(id);
      try { cleanupSession(id); } catch { /* best-effort cleanup */ }
    }
  };
  const send = (msg: Record<string, unknown>) => child?.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  const call = (method: string, params: unknown) => new Promise<unknown>((done, fail) => {
    const id = nextId++;
    pending.set(id, { done, fail });
    send({ id, method, params });
  });
  const kill = () => {
    const c = child;
    const toClean = [...ephemeralSessions];
    ephemeralSessions.clear();
    child = null; ready = null; session = null; buffer = '';
    for (const p of pending.values()) p.fail(new Error(`${label} stopped.`));
    pending.clear();
    if (c && c.exitCode === null) {
      if (toClean.length && cleanupSession) {
        c.once('close', () => flushSessions(toClean));
      }
      void stopTree(c);
    } else if (toClean.length) {
      flushSessions(toClean);
    }
  };
  const start = () => {
    if (!bin) throw new Error(`${label} is not installed.`);
    mkdirSync(dir, { recursive: true });
    const c = spawnFn(bin, args, { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'] });
    child = c;
    c.stdin.on('error', () => {});
    c.stderr?.resume?.();
    c.on('close', () => { if (child === c) kill(); });
    c.on('error', () => { if (child === c) kill(); });
    c.stdout.on('data', (b: Buffer) => {
      if (child !== c) return;
      buffer += b.toString();
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let msg: { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { message?: string } };
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.method === 'session/update') {
          const u = msg.params?.update as { sessionUpdate?: string; content?: { type?: string; text?: string } } | undefined;
          if (u?.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') {
            text += u.content.text ?? '';
            activeOnText?.(text);
          }
        } else if (msg.method && msg.id !== undefined) {
          // The agent asked for something: no permissions, no files, no terminal.
          send(msg.method === 'session/request_permission'
            ? { id: msg.id, result: { outcome: { outcome: 'cancelled' } } }
            : { id: msg.id, error: { code: -32601, message: 'Pilot offers no tools.' } });
        } else if (msg.id !== undefined && pending.has(msg.id)) {
          const p = pending.get(msg.id)!;
          pending.delete(msg.id);
          if (msg.error) p.fail(new Error(msg.error.message ?? 'error'));
          else p.done(msg.result);
        }
      }
    });
    ready = call('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } })
      .then((r) => ({ image: Boolean((r as { agentCapabilities?: { promptCapabilities?: { image?: boolean } } })?.agentCapabilities?.promptCapabilities?.image) }));
  };
  const brain: Brain = async (jpeg, prompt, signal, recent, onText) => {
    if (signal.aborted) throw new Error('Cancelled.');
    if (!child) start();
    const caps = await ready!;
    if (!caps.image) throw new Error(`${label} does not accept images.`);
    activeOnText = onText;
    if (!session) {
      const created = (await call('session/new', { cwd: dir, mcpServers: [] })) as {
        sessionId: string;
        models?: { currentModelId?: string; availableModels?: readonly { modelId?: string }[] };
      };
      session = created.sessionId;
      if (session) ephemeralSessions.add(session);
      const desired = modelId?.trim();
      if (desired) {
        const available = created.models?.availableModels?.map((m) => m.modelId).filter((id): id is string => Boolean(id)) ?? [];
        const chosen = available.length
          ? (available.find((id) => id === desired) ?? available.find((id) => id.startsWith(`${desired}-`)) ?? desired)
          : desired;
        if (chosen && created.models?.currentModelId !== chosen) {
          try {
            await call('session/set_model', { sessionId: session, modelId: chosen });
          } catch (err) {
            if (!/method not found|-32601/i.test(err instanceof Error ? err.message : String(err))) throw err;
          }
        }
      }
    }
    const id = session;
    text = '';
    const onAbort = () => send({ method: 'session/cancel', params: { sessionId: id } });
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      await call('session/prompt', {
        sessionId: id,
        prompt: [
          ...allFrames(jpeg, recent).map((data) => ({ type: 'image', mimeType: 'image/jpeg', data })),
          { type: 'text', text: prompt },
        ],
      });
    } finally {
      activeOnText = undefined;
      signal.removeEventListener('abort', onAbort);
    }
    if (signal.aborted) throw new Error('Cancelled.');
    // ACP can finish normally with a credit warning split across message chunks.
    // Match only the entire warning so a screen report quoting it stays intact.
    if (/^(?:⚠\uFE0F?\s*)?Your AI credits balance is too low to continue\.?$/i.test(text.trim())) {
      throw new Error(`${label}: Your AI credits balance is too low to continue.`);
    }
    // The spent plan is told the same way, as an ordinary reply that no step can be read from.
    if (/^(?:⚠\uFE0F?\s*)?Individual quota reached\.[^\n{}]{0,240}$/i.test(text.trim())) {
      throw new Error(`${label}: ${text.trim()}`);
    }
    return text;
  };
  brain.reset = () => {
    const prev = session;
    session = null;
    if (prev) flushSessions([prev]);
  };
  brain.close = kill;
  brain.warm = () => {
    if (!bin || child) return;
    try {
      start();
      void ready?.catch(() => undefined); // a failed start shows on the first prompt
    } catch {
      /* not installed: the first prompt says so */
    }
  };
  return brain;
}

const cleanAgyConversation = (bin: string) => (sessionId: string) => {
  if (!/^[0-9a-f-]{8,64}$/i.test(sessionId)) return;
  execFile(bin, ['conversations', 'clean', '--yes', sessionId], { timeout: 10_000 }, () => {});
};

export const agyBrain = (dir: string, optsOrSpawn?: Spawn | AgyBrainOptions): Brain => {
  const opts = typeof optsOrSpawn === 'function' ? { spawnFn: optsOrSpawn } : (optsOrSpawn ?? {});
  const bin = agyBinary();
  const cleanup = opts.cleanupSession ?? (bin && !opts.spawnFn ? cleanAgyConversation(bin) : undefined);
  const model = agyAcpModelId(opts.model, opts.effort);
  const by = ['antigravity', model ?? 'default'] as const;
  return Object.assign(acpBrain(bin, ['acp'], dir, 'Antigravity', opts.spawnFn, model, cleanup), { by });
};

/* ---------- speech ---------- */
/*
 * Voice: Kokoro (Apache-2.0) runs inside SkimpCode through kokoro-js + onnxruntime, nothing leaves the Mac. The packaged app
 * ships the models in Resources/voices; a dev build downloads them once into ~/.islx-commercial/voices. If Kokoro cannot load,
 * Pilot speaks with the best installed macOS voice. Listening: Apple's on-device engine (macOS 26+), then Moonshine (MIT) on
 * the same runtime, then whisper.cpp.
 */

const whisperBin = ['/opt/homebrew/bin/whisper-cli', '/usr/local/bin/whisper-cli'].find((p) => existsSync(p));
const whisperModels = ['ggml-large-v3-turbo.bin', 'ggml-medium.en.bin', 'ggml-small.en.bin', 'ggml-base.en.bin']
  .map((f) => join(homedir(), '.cache/whisper-cpp', f));
export const KOKORO_MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
export const MOONSHINE_MODEL = 'onnx-community/moonshine-base-ONNX';
/** Kokoro's top female voice (af = American female). */
export const KOKORO_VOICE = (process.env.SKIMPCODE_VOICE ?? 'af_heart') as 'af_heart';

/** Point the model runtime at the app's bundled models, else a per-user download folder. */
async function voiceRuntime() {
  const t = await import('@huggingface/transformers');
  const bundled = join(process.resourcesPath ?? '', 'voices');
  if (existsSync(join(bundled, KOKORO_MODEL))) t.env.localModelPath = bundled;
  t.env.cacheDir = process.env.SKIMPCODE_VOICE_MODELS ?? join(homedir(), '.islx-commercial', 'voices');
  return t;
}

type Listener = (audio: Float32Array) => Promise<{ text: string } | { text: string }[]>;
let moonshine: Promise<Listener | null> | null = null;
export function loadMoonshine(): Promise<Listener | null> {
  return moonshine ??= voiceRuntime()
    .then((t) => t.pipeline('automatic-speech-recognition', MOONSHINE_MODEL, { dtype: 'q8', device: 'cpu' }) as unknown as Promise<Listener>)
    .catch((err: Error) => { console.warn('[pilot] Moonshine unavailable, using whisper.cpp:', err.message); return null; });
}

type Kokoro = { generate(text: string, o: { voice: typeof KOKORO_VOICE; speed?: number }): Promise<{ audio: Float32Array; sampling_rate: number }> };
let kokoro: Promise<Kokoro | null> | null = null;
/** Kokoro, loaded once per app run; null (Mac voice) when it cannot load. */
export function loadKokoro(): Promise<Kokoro | null> {
  return kokoro ??= (async () => {
    try {
      await voiceRuntime();
      const { KokoroTTS } = await import('kokoro-js');
      return await KokoroTTS.from_pretrained(KOKORO_MODEL, { dtype: 'q8', device: 'cpu' }) as unknown as Kokoro;
    } catch (err) {
      console.warn('[pilot] Kokoro voice unavailable, using the Mac voice:', (err as Error).message);
      return null;
    }
  })();
}

function wavPcm(pcm: ArrayBufferView, sampleRate: number): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF'); h.writeUInt32LE(36 + pcm.byteLength, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(sampleRate, 24); h.writeUInt32LE(sampleRate * 2, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.byteLength, 40);
  return Buffer.concat([h, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)]);
}

const wav16k = (pcm: Int16Array): Buffer => wavPcm(pcm, 16000);

/** Decode a RIFF/WAVE buffer (PCM16 or float32, any channel count/rate) into 16 kHz mono PCM16. */
export function extractWav16kPcm(bytes: Uint8Array): Int16Array | null {
  if (bytes.byteLength < 44) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(bytes[at]!, bytes[at + 1]!, bytes[at + 2]!, bytes[at + 3]!);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;

  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataStart = -1;
  let dataLen = 0;

  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const id = tag(offset);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (body > bytes.byteLength) break;
    const avail = Math.min(size, bytes.byteLength - body);
    if (id === 'fmt ' && avail >= 16) {
      audioFormat = view.getUint16(body, true);
      channels = view.getUint16(body + 2, true);
      sampleRate = view.getUint32(body + 4, true);
      bitsPerSample = view.getUint16(body + 14, true);
    } else if (id === 'data') {
      dataStart = body;
      dataLen = avail;
      break;
    }
    offset = body + size + (size & 1);
  }

  if (dataStart < 0 || dataLen < 2 || channels < 1 || channels > 8 || sampleRate < 8000 || sampleRate > 192_000) return null;
  if (!((audioFormat === 1 && bitsPerSample === 16) || (audioFormat === 3 && bitsPerSample === 32))) return null;

  const bytesPerSample = bitsPerSample / 8;
  const frameSize = bytesPerSample * channels;
  const frameCount = Math.floor(dataLen / frameSize);
  if (frameCount <= 0) return null;

  // Fast path: already 16 kHz mono PCM16.
  if (audioFormat === 1 && bitsPerSample === 16 && channels === 1 && sampleRate === 16_000) {
    const out = new Int16Array(frameCount);
    for (let i = 0; i < frameCount; i += 1) out[i] = view.getInt16(dataStart + i * 2, true);
    return out;
  }

  const mono = new Float32Array(frameCount);
  const invCh = 1 / channels;
  for (let i = 0; i < frameCount; i += 1) {
    let sum = 0;
    for (let c = 0; c < channels; c += 1) {
      const pos = dataStart + i * frameSize + c * bytesPerSample;
      sum += audioFormat === 3 ? view.getFloat32(pos, true) : view.getInt16(pos, true) / 32768;
    }
    mono[i] = sum * invCh;
  }

  const outLen = Math.max(1, Math.round((frameCount * 16_000) / sampleRate));
  const out = new Int16Array(outLen);
  const ratio = sampleRate / 16_000;
  for (let i = 0; i < outLen; i += 1) {
    const pos = i * ratio;
    const lo = Math.min(frameCount - 1, Math.floor(pos));
    const hi = Math.min(frameCount - 1, lo + 1);
    const frac = pos - lo;
    const v = Math.max(-1, Math.min(1, mono[lo]! * (1 - frac) + mono[hi]! * frac));
    out[i] = v < 0 ? Math.round(v * 32768) : Math.round(v * 32767);
  }
  return out;
}

const runText = (bin: string, args: string[], input: Buffer | string, signal: AbortSignal) => new Promise<string>((resolve, reject) => {
  const child = execFile(bin, args, { signal, timeout: 30_000, maxBuffer: 1 << 20 }, (err, text) => err ? reject(err) : resolve(String(text).trim()));
  child.stdin?.on('error', () => {}).end(input);
});

const cleanTranscript = (text: string) => text.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();

const pickWhisperModel = (lang?: string | null) => {
  const installed = whisperModels.filter((m) => existsSync(m));
  if (installed.length === 0) return undefined;
  if (lang && lang !== 'en') return installed.find((m) => !m.endsWith('.en.bin')) ?? installed[0];
  return installed[0];
};

export const hasLocalWhisper = (): boolean => Boolean(whisperBin && pickWhisperModel());

/** Writes the clip to a private temp WAV for `use`, then deletes it (neither command-line engine can read stdin). */
async function withClip<T>(pcm16k: Int16Array, use: (file: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'skimp-speech-'));
  try {
    const file = join(dir, 'clip.wav');
    await writeFile(file, wav16k(pcm16k));
    return await use(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const appleBin = () => join(dirname(fileURLToPath(import.meta.url)), 'native', 'islx-speech-to-text');
const appleUnsupported = new Set<string>();

/** Apple's on-device engine (native/speech-to-text.swift, English only); null when this Mac cannot run it. */
export async function transcribeApple(pcm16k: Int16Array, signal: AbortSignal, bin = appleBin()): Promise<string | null> {
  if (appleUnsupported.has(bin) || !existsSync(bin)) return null;
  try {
    return await withClip(pcm16k, (file) => runText(bin, [file], '', signal));
  } catch (err) {
    if (signal.aborted) throw err;
    if ((err as { code?: unknown }).code === 2) appleUnsupported.add(bin);
    else console.warn('[voice] Apple speech failed, using the next engine:', (err as Error).message);
    return null;
  }
}

/** Transcribe 16 kHz mono PCM16 using local whisper-cli. */
export async function transcribeWhisper(pcm16k: Int16Array, signal: AbortSignal, lang?: string | null): Promise<string | null> {
  const model = pickWhisperModel(lang);
  if (!whisperBin || !model) return null;
  const language = lang && /^[a-z]{2}$/.test(lang) ? lang : 'en';
  // whisper marks non-speech as [BLANK_AUDIO], (music) and similar.
  return withClip(pcm16k, async (file) =>
    cleanTranscript(await runText(whisperBin, ['-m', model, '-l', language, '-nt', '-np', '-f', file], '', signal)));
}

/** Local free on-device STT for dictation: prefers whisper-cli (fast Metal, supports long takes), then Apple's engine, then Moonshine ONNX. */
export async function transcribeLocalPcm(
  pcm16k: Int16Array,
  signal: AbortSignal,
  lang?: string | null,
): Promise<{ readonly text: string; readonly engine: string } | null> {
  if (hasLocalWhisper()) {
    try {
      const text = await transcribeWhisper(pcm16k, signal, lang);
      if (text !== null) return { text, engine: 'Whisper (local)' };
    } catch (err) {
      if (signal.aborted) throw err;
      console.warn('[voice] local whisper-cli failed, falling back to Moonshine:', (err as Error).message);
    }
  }
  if (!lang || lang === 'en') {
    const text = await transcribeApple(pcm16k, signal);
    if (text !== null) return { text, engine: 'Apple (on this Mac)' };
  }
  const listen = await loadMoonshine();
  if (!listen) return null;
  const audio = Float32Array.from(pcm16k, (v) => v / 32768);
  const out = await listen(audio);
  signal.throwIfAborted();
  const text = cleanTranscript((Array.isArray(out) ? out.map((o) => o.text).join(' ') : out.text) ?? '');
  return { text, engine: 'Moonshine (local)' };
}

/** Live speech. Apple's engine first: Moonshine is as fast but often drops the last word of a sentence. */
export async function transcribe(pcm16k: Int16Array, signal: AbortSignal): Promise<string> {
  const apple = await transcribeApple(pcm16k, signal);
  if (apple !== null) return apple;
  const listen = await loadMoonshine();
  if (listen) {
    const audio = Float32Array.from(pcm16k, (v) => v / 32768);
    const out = await listen(audio);
    signal.throwIfAborted();
    return cleanTranscript((Array.isArray(out) ? out.map((o) => o.text).join(' ') : out.text) ?? '');
  }
  const whisper = await transcribeWhisper(pcm16k, signal);
  if (whisper === null) throw new Error('Local speech needs whisper-cli and a model in ~/.cache/whisper-cpp.');
  return whisper;
}

