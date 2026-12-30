/**
 * A spoken line in Morf's voice (main's zetaLocalSpeak → morfVoice: Onyx, made on this Mac by Kokoro, and nothing else;
 * owner 2026-11-10). Sentences play back to back; a new line cuts off the one before. When his voice is unavailable (the
 * model is still installing, or outside the desktop) the line stays unspoken: no platform voice ever stands in.
 */
import type { HubBridge, ZetaLocalVoiceMessage } from '../../shared/hub-api';

export type KokoroBridge = Pick<HubBridge, 'zetaLocalSpeak' | 'onZetaLocalVoice'>;

let ctx: AudioContext | null = null;
/** Every line plays through this, so the pearl can move with Morf's own voice (kokoroLevel). */
let meter: AnalyserNode | null = null;
const wave = new Uint8Array(512);
let current = 0;
let generation = 0;
/** The current line's last chunk has arrived (main sent its end). */
let finished = true;
let playhead = 0;
let sources: AudioBufferSourceNode[] = [];
/** Chunks that came in before their line's id was known. */
const early = new Map<number, ZetaLocalVoiceMessage[]>();
let subscribed: KokoroBridge | null = null;
let unsubscribeVoice: (() => void) | null = null;

function play(message: ZetaLocalVoiceMessage): void {
  if ('end' in message) { finished = true; return; }
  if (!ctx) return;
  const buffer = ctx.createBuffer(1, message.pcm.length, message.sampleRate);
  buffer.copyToChannel(message.pcm as Float32Array<ArrayBuffer>, 0);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(meter ?? ctx.destination);
  const start = Math.max(ctx.currentTime, playhead);
  source.start(start);
  playhead = start + buffer.duration;
  sources.push(source);
  source.onended = () => { sources = sources.filter((s) => s !== source); };
}

/** Stop whatever Morf is saying (and any platform speech another page left playing). */
export function stopKokoro(): void {
  generation++;
  current = 0;
  finished = true;
  early.clear();
  for (const source of sources) {
    try { source.stop(); } catch { /* already ended */ }
  }
  sources = [];
  try { window.speechSynthesis?.cancel(); } catch { /* no platform voice */ }
}

/** How loud Morf's Kokoro voice is right now, 0–1 (0 when nothing is playing): what the pearl moves with. */
export function kokoroLevel(): number {
  if (!meter || sources.length === 0) return 0;
  meter.getByteTimeDomainData(wave);
  let sum = 0;
  for (const v of wave) sum += ((v - 128) / 128) ** 2;
  return Math.min(1, Math.sqrt(sum / wave.length) * 4);
}

/** Fill `out` with the frequency bins (0–255) of Morf's Kokoro voice; false when nothing is playing. */
export function kokoroSpectrum(out: Uint8Array): boolean {
  if (!meter || sources.length === 0) return false;
  meter.getByteFrequencyData(out as Uint8Array<ArrayBuffer>);
  return true;
}

/** Whether a line from this Mac's voice (VoiceStudio or Kokoro) is still coming in or playing. */
export function localSpeaking(): boolean {
  return current !== 0 && (!finished || sources.length > 0);
}

/** Say `line` in Morf's voice. Resolves 'kokoro' when his voice took it, or 'none' when it could not speak. */
export async function speakKokoro(bridge: KokoroBridge | null | undefined, line: string): Promise<'kokoro' | 'none'> {
  stopKokoro();
  const activeGeneration = generation;
  const text = line.trim().slice(0, 600);
  if (!text) return 'none';
  if (!bridge) return 'none';
  if (subscribed !== bridge) {
    unsubscribeVoice?.();
    subscribed = bridge;
    unsubscribeVoice = bridge.onZetaLocalVoice((message) => {
      if (message.id === current) play(message);
      else if (message.id > current) early.set(message.id, [...(early.get(message.id) ?? []), message]);
    });
  }
  let answer: Awaited<ReturnType<KokoroBridge['zetaLocalSpeak']>>;
  try { answer = await bridge.zetaLocalSpeak(text); } catch { answer = { ok: false }; }
  if (!answer.ok || activeGeneration !== generation) return 'none';
  ctx ??= new AudioContext();
  if (!meter) {
    meter = ctx.createAnalyser();
    meter.fftSize = wave.length;
    meter.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') void ctx.resume();
  current = answer.id;
  finished = false;
  playhead = ctx.currentTime;
  for (const message of early.get(answer.id) ?? []) play(message);
  early.clear();
  return 'kokoro';
}
