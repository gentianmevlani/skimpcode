/** Plays a short score (chords, melody, light drums) on simple additive synths and writes a 16-bit stereo WAV. */
export interface Score {
  readonly bpm: number;
  /** One chord per bar, as MIDI note numbers. */
  readonly chords: readonly (readonly number[])[];
  /** Melody notes: start and length in beats, MIDI note. */
  readonly melody: readonly { readonly t: number; readonly d: number; readonly n: number }[];
  readonly drums?: boolean;
}

const hz = (n: number) => 440 * 2 ** ((n - 69) / 12);

/** Renders a score to a 16-bit stereo WAV, `seconds` long, with a short fade at the end. */
export function synthWav(score: Score, seconds: number, rate = 44_100): Buffer {
  const len = Math.round(seconds * rate);
  const L = new Float32Array(len); const R = new Float32Array(len);
  const beat = 60 / score.bpm;
  const add = (start: number, dur: number, f: (t: number) => number, pan = 0, gain = 1) => {
    const s0 = Math.max(0, Math.round(start * rate));
    const s1 = Math.min(len, Math.round((start + dur) * rate));
    for (let s = s0; s < s1; s++) { const v = f((s - s0) / rate) * gain; L[s]! += v * (1 - pan) ; R[s]! += v * (1 + pan); }
  };
  const env = (t: number, dur: number, a: number, r: number) => Math.min(1, t / a) * Math.min(1, Math.max(0, (dur - t) / r));
  const bars = Math.ceil(seconds / (beat * 4));
  for (let b = 0; b < bars; b++) {
    const chord = score.chords.length ? score.chords[b % score.chords.length]! : [];
    const t0 = b * beat * 4; const dur = beat * 4;
    // Pad: detuned triangle-ish voices, slow attack.
    chord.forEach((n, i) => add(t0, dur + 0.3, (t) => {
      const f = hz(n);
      return env(t, dur + 0.3, 0.35, 0.6) * 0.06 * (Math.sin(2 * Math.PI * f * t) + 0.5 * Math.sin(2 * Math.PI * f * 1.003 * t) + 0.25 * Math.sin(4 * Math.PI * f * t));
    }, (i - 1) * 0.3));
    // Bass: chord root an octave down, plucked on beats 1 and 3.
    if (chord.length) for (const k of [0, 2]) add(t0 + k * beat, beat * 1.6, (t) => Math.exp(-t * 3) * 0.22 * Math.sin(2 * Math.PI * hz(Math.min(...chord) - 12) * t));
    if (score.drums) for (let k = 0; k < 4; k++) {
      const at = t0 + k * beat;
      if (k % 2 === 0) add(at, 0.35, (t) => Math.exp(-t * 12) * 0.5 * Math.sin(2 * Math.PI * (45 + 80 * Math.exp(-t * 30)) * t));
      else add(at, 0.2, (t) => Math.exp(-t * 25) * 0.12 * (Math.random() * 2 - 1));
      add(at + beat / 2, 0.06, (t) => Math.exp(-t * 60) * 0.05 * (Math.random() * 2 - 1), 0.4);
    }
  }
  // Lead: bell-like (sine + soft 3rd harmonic), loops the written melody to fill the length.
  const span = Math.max(4, ...score.melody.map((m) => m.t + m.d));
  for (let off = 0; off * beat < seconds; off += Math.ceil(span / 4) * 4) {
    for (const m of score.melody) add((off + m.t) * beat, m.d * beat + 0.4, (t) => {
      const f = hz(m.n);
      return Math.exp(-t * 2.2) * 0.16 * (Math.sin(2 * Math.PI * f * t) + 0.3 * Math.sin(6 * Math.PI * f * t) * Math.exp(-t * 6));
    }, 0.15);
  }
  // Normalise, fade out, write PCM16.
  let peak = 0.0001;
  for (let s = 0; s < len; s++) peak = Math.max(peak, Math.abs(L[s]!), Math.abs(R[s]!));
  const fade = Math.round(rate * 0.8);
  const data = Buffer.alloc(len * 4);
  for (let s = 0; s < len; s++) {
    const g = (0.89 / peak) * Math.min(1, (len - s) / fade);
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[s]! * g)) * 32767), s * 4);
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[s]! * g)) * 32767), s * 4 + 2);
  }
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVE', 8);
  head.write('fmt ', 12); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(2, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 4, 28); head.writeUInt16LE(4, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

