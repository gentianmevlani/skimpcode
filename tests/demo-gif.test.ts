import { describe, expect, it } from 'vitest';
import { GifWriter, gifPalette, lzw, quantise } from '../src/workspace-product/v4/demo/gif';

/** A plain GIF LZW decoder, written from the spec, to check the encoder against. */
function unlzw(data: Uint8Array, minCodeSize: number, count: number): number[] {
  const clear = 1 << minCodeSize, eoi = clear + 1;
  let size = minCodeSize + 1, pos = 0;
  const read = () => { let code = 0; for (let i = 0; i < size; i++, pos++) code |= ((data[pos >> 3]! >> (pos & 7)) & 1) << i; return code; };
  let dict: number[][] = [];
  const reset = () => { dict = Array.from({ length: eoi + 1 }, (_, i) => [i]); size = minCodeSize + 1; };
  reset();
  const out: number[] = [];
  let prev: number[] | null = null;
  while (out.length < count && pos < data.length * 8) {
    const code = read();
    if (code === clear) { reset(); prev = null; continue; }
    if (code === eoi) break;
    const entry: number[] = code < dict.length ? dict[code]! : [...prev!, prev![0]!];
    out.push(...entry);
    if (prev) dict.push([...prev, entry[0]!]);
    prev = entry;
    if (dict.length === 1 << size && size < 12) size++;
  }
  return out;
}

describe('GIF export', () => {
  it('LZW round-trips long, repetitive and random runs (including a table reset)', () => {
    let seed = 1;
    const rand = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % 252;
    const runs = [new Uint8Array(5000).fill(7), Uint8Array.from({ length: 40_000 }, rand), Uint8Array.from({ length: 30_000 }, (_, i) => (i >> 6) % 40)];
    for (const input of runs) expect(unlzw(lzw(input, 8), 8, input.length)).toEqual(Array.from(input));
  });

  it('quantises to the fixed palette', () => {
    const p = gifPalette();
    const idx = quantise(Uint8Array.of(255, 255, 255, 255, 0, 0, 0, 255), 2, 1);
    expect([p[idx[0]! * 3], p[idx[0]! * 3 + 1], p[idx[0]! * 3 + 2]]).toEqual([255, 255, 255]);
    expect([p[idx[1]! * 3], p[idx[1]! * 3 + 1], p[idx[1]! * 3 + 2]]).toEqual([0, 0, 0]);
  });

  it('writes a looping GIF89a with one image block per frame', () => {
    const w = new GifWriter(4, 2);
    const frame = new Uint8Array(4 * 2 * 4).fill(128);
    w.frame(frame, 8); w.frame(frame, 8);
    const bytes = w.finish();
    expect(String.fromCharCode(...bytes.slice(0, 6))).toBe('GIF89a');
    expect(bytes[6]).toBe(4); expect(bytes[8]).toBe(2);
    expect(new TextDecoder().decode(bytes).includes('NETSCAPE2.0')).toBe(true);
    expect(bytes.filter(b => b === 0x2c).length).toBeGreaterThanOrEqual(2);
    expect(bytes[bytes.length - 1]).toBe(0x3b);
  });
});
