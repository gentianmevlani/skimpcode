export const REFLEX_SAMPLE_RATE = 16_000;
export const REFLEX_MAX_AUDIO_SECONDS = 20;
export const REFLEX_MAX_WAV_BASE64 = 4 * Math.ceil((44 + 2 * REFLEX_SAMPLE_RATE * REFLEX_MAX_AUDIO_SECONDS) / 3);

/** Mono capture -> bounded PCM WAV. No codec, network service or generated executable is involved. */
export function encodePcmWav(samples: Float32Array, sampleRate: number): Uint8Array {
  if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 192000 || samples.length / sampleRate > REFLEX_MAX_AUDIO_SECONDS) throw new Error('Audio must be at most 20 seconds at a supported sample rate.');
  const count = Math.floor(samples.length * REFLEX_SAMPLE_RATE / sampleRate);
  const bytes = new Uint8Array(44 + count * 2); const view = new DataView(bytes.buffer);
  const word = (offset: number, value: string) => { for (let i = 0; i < value.length; i++) bytes[offset + i] = value.charCodeAt(i); };
  word(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); word(8, 'WAVE'); word(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, REFLEX_SAMPLE_RATE, true); view.setUint32(28, REFLEX_SAMPLE_RATE * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  word(36, 'data'); view.setUint32(40, count * 2, true);
  for (let i = 0; i < count; i++) {
    const start = Math.floor(i * sampleRate / REFLEX_SAMPLE_RATE);
    const end = Math.max(start + 1, Math.floor((i + 1) * sampleRate / REFLEX_SAMPLE_RATE));
    let value = 0; for (let j = start; j < Math.min(end, samples.length); j++) value += samples[j] ?? 0;
    value = Math.max(-1, Math.min(1, value / (Math.min(end, samples.length) - start)));
    view.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
  }
  return bytes;
}

export function validatePcmWav(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 44 + REFLEX_SAMPLE_RATE / 5 * 2 || bytes.byteLength > 44 + REFLEX_SAMPLE_RATE * REFLEX_MAX_AUDIO_SECONDS * 2 || bytes.byteLength % 2 !== 0) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const word = (offset: number, expected: string) => [...expected].every((c, i) => bytes[offset + i] === c.charCodeAt(0));
  return word(0, 'RIFF') && word(8, 'WAVE') && word(12, 'fmt ') && word(36, 'data')
    && view.getUint32(4, true) === bytes.byteLength - 8 && view.getUint32(16, true) === 16 && view.getUint16(20, true) === 1
    && view.getUint16(22, true) === 1 && view.getUint32(24, true) === REFLEX_SAMPLE_RATE && view.getUint32(28, true) === REFLEX_SAMPLE_RATE * 2
    && view.getUint16(32, true) === 2 && view.getUint16(34, true) === 16 && view.getUint32(40, true) === bytes.byteLength - 44;
}
