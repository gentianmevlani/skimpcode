/** Captions for a demo take: the narration, transcribed on this Mac by macOS (native/speech-to-text.swift --timed). Never sent anywhere. */
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEMO_MAX_TRANSCRIBE_BYTES, type DemoTranscript, type DemoWord } from '../shared/demo-recorder.js';

/** Only what the page makes: mono 16 kHz PCM16 WAV, up to twenty minutes. */
export function isNarrationWav(wav: unknown): wav is Uint8Array {
  if (!(wav instanceof Uint8Array) || wav.length <= 44 || wav.length > DEMO_MAX_TRANSCRIBE_BYTES) return false;
  const v = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  return v.getUint32(0) === 0x52494646 && v.getUint32(8) === 0x57415645 && v.getUint16(20, true) === 1 && v.getUint16(22, true) === 1 && v.getUint32(24, true) === 16_000 && v.getUint16(34, true) === 16;
}

export function timedWords(json: string): DemoWord[] {
  const rows: unknown = JSON.parse(json);
  return (Array.isArray(rows) ? rows : []).flatMap((r: Record<string, unknown> | null) =>
    typeof r?.startSec === 'number' && typeof r.endSec === 'number' && typeof r.text === 'string' && r.text.trim() ? [{ text: r.text.trim(), start: r.startSec, end: r.endSec }] : []);
}

export async function transcribeNarration(wav: unknown, helper: string): Promise<DemoTranscript> {
  if (!isNarrationWav(wav)) return { ok: false, message: 'This take has no narration to read.' };
  const dir = await mkdtemp(join(tmpdir(), 'islx-demo-'));
  try {
    const clip = join(dir, 'take.wav');
    await writeFile(clip, wav, { mode: 0o600 });
    const out = await new Promise<{ code: number; stdout: string }>((done) =>
      execFile(helper, ['--timed', clip], { timeout: 180_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => done({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout })));
    if (out.code === 2) return { ok: false, message: 'Captions need macOS 26 or later, with its speech recognition for your language.' };
    if (out.code) return { ok: false, message: 'This Mac could not read the narration.' };
    const words = timedWords(out.stdout);
    return words.length ? { ok: true, value: { words } } : { ok: false, message: 'No words were heard in the narration.' };
  } catch { return { ok: false, message: 'This Mac could not read the narration.' }; }
  finally { await rm(dir, { recursive: true, force: true }); }
}
