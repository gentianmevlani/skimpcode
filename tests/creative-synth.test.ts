import { describe, expect, it } from 'vitest';
import { synthWav } from '../electron/creative-synth';

describe('SkimpCode synth', () => {
  it('writes a stereo 16-bit WAV of the asked length with sound in it', () => {
    const wav = synthWav({ bpm: 94, chords: [[57, 60, 64], [53, 57, 60]], melody: [{ t: 0, d: 1, n: 72 }, { t: 1, d: 1, n: 76 }], drums: true }, 3, 8000);
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.readUInt16LE(22)).toBe(2);
    expect(wav.readUInt32LE(40)).toBe(3 * 8000 * 4);
    let peak = 0;
    for (let o = 44; o < wav.length; o += 2) peak = Math.max(peak, Math.abs(wav.readInt16LE(o)));
    expect(peak).toBeGreaterThan(20000);
    // Fades out to silence at the end.
    expect(Math.abs(wav.readInt16LE(wav.length - 4))).toBeLessThan(200);
  });
});
