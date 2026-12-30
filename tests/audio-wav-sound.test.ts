import { expect, it } from 'vitest';
import { hasSound } from '../src/workspace-product/v4/audio-wav';

const wav = (at: (i: number) => number, seconds = 2) => {
  const b = new Uint8Array(44 + seconds * 32_000), v = new DataView(b.buffer);
  for (let i = 0; i < seconds * 16_000; i++) v.setInt16(44 + i * 2, Math.round(at(i) * 32767), true);
  return b;
};
it('tells talking from an empty room, so that a speech engine cannot make words out of nothing', () => {
  expect(hasSound(wav(() => 0))).toBe(false);
  expect(hasSound(wav((i) => (i % 2 ? 0.002 : -0.002)))).toBe(false); // the hiss of a quiet room
  expect(hasSound(wav((i) => (i > 8_000 && i < 12_000 ? 0.05 * Math.sin(i / 6) : 0)))).toBe(true); // a quarter of a second of quiet talking
  expect(hasSound(new Uint8Array(44))).toBe(false);
});
