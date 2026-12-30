/**
 * The click and typing sounds SkimpCode lays under a demo. They are the owner's recorded sounds (owner, 2026-11-09: "add the
 * keyboard typing and mouse clicking in the recording feature"): eight taps cut from an iPhone keyboard recording and one
 * mouse click, in sound-files.ts. The bigger keys (space, return, delete) are the same taps played lower. Where the
 * files cannot load, the synthesised set below stands in. Each sound has variants, so a burst of typing does not ring like
 * one repeated sample. Deterministic: the same take always gets the same sounds.
 */
import type { SoundCue } from './production';

export type SoundBank = Readonly<Record<SoundCue['sound'], readonly AudioBuffer[]>> & {
  /** Playback rate for each sound, where it is not 1: the bigger keys sound lower. */
  readonly rate?: Readonly<Partial<Record<SoundCue['sound'], number>>>;
};

export const KEY_SAMPLES = 8;
const SAMPLED_RATE: Readonly<Partial<Record<SoundCue['sound'], number>>> = { space: 0.84, return: 0.78, delete: 0.92 };

const decode = (ctx: BaseAudioContext, wav: string): Promise<AudioBuffer> => ctx.decodeAudioData(Uint8Array.from(atob(wav), (c) => c.charCodeAt(0)).buffer);

/** The recorded sounds, or the synthesised set when they cannot be loaded. */
export async function loadSoundBank(ctx: BaseAudioContext): Promise<SoundBank> {
  try {
    const { SOUND_FILES } = await import('./sound-files');
    const [click, ...keys] = await Promise.all([decode(ctx, SOUND_FILES.click!), ...Array.from({ length: KEY_SAMPLES }, (_, i) => decode(ctx, SOUND_FILES[`key-${i + 1}`]!))]);
    return { click: [click!], key: keys, space: keys, return: keys, delete: keys, rate: SAMPLED_RATE };
  } catch {
    return makeSoundBank(ctx);
  }
}

/** Small fast PRNG (mulberry32): noise that is the same every run. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Voice {
  readonly length: number;
  /** Noise burst: decay time constant (s), one-pole low-pass amount (0 = none, near 1 = dark), level. */
  readonly noise: { readonly decay: number; readonly smooth: number; readonly level: number };
  /** Body: a short sine "thump" at `hz`. */
  readonly body: { readonly hz: number; readonly decay: number; readonly level: number };
}

function synth(ctx: BaseAudioContext, voice: Voice, seed: number): AudioBuffer {
  const rate = ctx.sampleRate;
  const n = Math.max(1, Math.round(voice.length * rate));
  const buffer = ctx.createBuffer(1, n, rate);
  const data = buffer.getChannelData(0);
  const rnd = random(seed);
  let lp = 0;
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    lp = lp * voice.noise.smooth + (rnd() * 2 - 1) * (1 - voice.noise.smooth);
    const noise = lp * Math.exp(-t / voice.noise.decay) * voice.noise.level;
    const body = Math.sin(2 * Math.PI * voice.body.hz * t) * Math.exp(-t / voice.body.decay) * voice.body.level;
    // A 1 ms fade-in keeps the attack from clicking on its own.
    data[i] = (noise + body) * Math.min(1, t / 0.001);
  }
  return buffer;
}

const VOICES: Record<SoundCue['sound'], (variant: number) => Voice> = {
  // A trackpad/mouse click: bright and very short.
  click: (v) => ({ length: 0.05, noise: { decay: 0.004, smooth: 0.15, level: 0.55 }, body: { hz: 1700 + v * 140, decay: 0.008, level: 0.22 } }),
  // Keys: a soft tick with a little body; each variant a touch higher or lower.
  key: (v) => ({ length: 0.07, noise: { decay: 0.007, smooth: 0.55, level: 0.38 }, body: { hz: 210 + v * 35, decay: 0.018, level: 0.2 } }),
  space: (v) => ({ length: 0.1, noise: { decay: 0.011, smooth: 0.7, level: 0.42 }, body: { hz: 130 + v * 10, decay: 0.03, level: 0.28 } }),
  return: (v) => ({ length: 0.11, noise: { decay: 0.012, smooth: 0.68, level: 0.45 }, body: { hz: 120 + v * 10, decay: 0.035, level: 0.3 } }),
  delete: (v) => ({ length: 0.07, noise: { decay: 0.008, smooth: 0.6, level: 0.36 }, body: { hz: 180 + v * 20, decay: 0.02, level: 0.2 } }),
};

const VARIANTS = 4;

export function makeSoundBank(ctx: BaseAudioContext): SoundBank {
  const bank = {} as Record<SoundCue['sound'], AudioBuffer[]>;
  let seed = 7;
  for (const sound of Object.keys(VOICES) as SoundCue['sound'][]) {
    bank[sound] = Array.from({ length: VARIANTS }, (_, v) => synth(ctx, VOICES[sound](v), seed++));
  }
  return bank;
}

/** Which of `count` variants plays for the cue at `index`: a fixed walk, so neighbours never repeat. */
export function variantFor(index: number, count = VARIANTS): number {
  return count <= 1 ? 0 : (index * 3 + (index >> 2)) % count;
}

/**
 * Schedules every cue on `ctx` into `into`, with `zero` the context time at which the take's t = 0 plays. Cues already in
 * the past are skipped. Returns a cancel that stops whatever has not played yet.
 */
export function scheduleCues(ctx: AudioContext, bank: SoundBank, cues: readonly SoundCue[], zero: number, into: AudioNode, volume = 0.9): () => void {
  const gain = ctx.createGain();
  gain.gain.value = volume;
  gain.connect(into);
  const sources: AudioBufferSourceNode[] = [];
  cues.forEach((cue, i) => {
    const at = zero + cue.t;
    if (at < ctx.currentTime) return;
    const source = ctx.createBufferSource();
    const variants = bank[cue.sound];
    source.buffer = variants[variantFor(i, variants.length)]!;
    // A little pitch drift between keys reads as a real keyboard.
    source.playbackRate.value = (bank.rate?.[cue.sound] ?? 1) * (cue.sound === 'click' ? 1 : 0.96 + ((i * 37) % 9) / 100);
    source.connect(gain);
    source.start(at);
    sources.push(source);
  });
  return () => { for (const s of sources) { try { s.stop(); } catch { /* already played */ } } gain.disconnect(); };
}
