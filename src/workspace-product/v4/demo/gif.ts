/**
 * GIF export: the edited take, frame by frame (12 fps, up to 800 px wide), drawn with the same drawScene as the video and
 * encoded here as an animated GIF89a. No library and nothing leaves the page. GIFs have no sound, so narration, clicks and
 * typing are left out.
 *
 * Colour: one fixed 6×7×6 palette with ordered (Bayer) dithering, so every frame shares a palette, gradients stay smooth and
 * encoding is fast enough to run in the page.
 */
import { keptSpans, outputDuration } from './edit';
import { layoutFor } from './production';
import { drawScene, loadMedia, prepareScene, seekTo, type ProduceOptions, type Produced } from './render';

export const GIF_FPS = 12;
const GIF_MAX_WIDTH = 800;
/** Longest GIF: a minute. Longer takes are better as video. */
export const GIF_MAX_SECONDS = 60;

export async function produceGif(o: ProduceOptions): Promise<Produced> {
  const abort = () => { if (o.signal?.aborted) throw new DOMException('Producing was cancelled.', 'AbortError'); };
  abort();
  const url = URL.createObjectURL(o.take);
  const camUrl = o.camera && o.settings.camera !== 'off' ? URL.createObjectURL(o.camera.blob) : null;
  const video = document.createElement('video');
  video.src = url; video.muted = true; video.playsInline = true; video.preload = 'auto';
  const cam = camUrl ? document.createElement('video') : null;
  if (cam && camUrl) { cam.src = camUrl; cam.muted = true; cam.preload = 'auto'; }
  try {
    await loadMedia(video);
    if (cam) await loadMedia(cam).catch(() => undefined);
    abort();
    const edit = o.edit;
    const scene = prepareScene(o.events, o.duration, o.settings, edit);
    const total = outputDuration(scene.edit);
    if (total > GIF_MAX_SECONDS) throw new Error(`A GIF can be at most ${GIF_MAX_SECONDS} seconds. Trim the take, or export a video.`);
    const full = layoutFor(video.videoWidth, video.videoHeight, o.settings.frame, o.settings);
    const big = document.createElement('canvas');
    big.width = full.width; big.height = full.height;
    const bg = big.getContext('2d', { alpha: false });
    const k = Math.min(1, GIF_MAX_WIDTH / full.width);
    const w = Math.max(2, Math.round(full.width * k)), h = Math.max(2, Math.round(full.height * k));
    const small = document.createElement('canvas');
    small.width = w; small.height = h;
    const sg = small.getContext('2d', { alpha: false, willReadFrequently: true });
    if (!bg || !sg) throw new Error('This Mac could not draw the GIF.');

    const times: number[] = [];
    for (const span of keptSpans(scene.edit)) for (let t = span.start; t < span.end; t += 1 / GIF_FPS) times.push(t);
    const gif = new GifWriter(w, h);
    for (let i = 0; i < times.length; i++) {
      abort();
      const t = times[i]!;
      await seekTo(video, t);
      if (cam) await seekTo(cam, Math.max(0, t - (o.camera?.offset ?? 0)));
      drawScene(bg, video, full, scene, t, cam);
      sg.drawImage(big, 0, 0, w, h);
      gif.frame(sg.getImageData(0, 0, w, h).data, Math.round(100 / GIF_FPS));
      o.onProgress?.((i + 1) / times.length);
      // Let the page paint the progress bar.
      if (i % 4 === 3) await new Promise(r => setTimeout(r, 0));
    }
    const bytes = gif.finish();
    return { blob: new Blob([bytes.buffer as ArrayBuffer], { type: 'image/gif' }), extension: 'gif', width: w, height: h };
  } finally {
    for (const el of cam ? [video, cam] : [video]) { el.pause(); el.removeAttribute('src'); el.load(); }
    URL.revokeObjectURL(url);
    if (camUrl) URL.revokeObjectURL(camUrl);
  }
}

const LEVELS = [6, 7, 6] as const;
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(v => (v + 0.5) / 16 - 0.5);

/** The fixed palette as RGB triples, padded to 256 entries. */
export function gifPalette(): Uint8Array {
  const p = new Uint8Array(256 * 3);
  let i = 0;
  for (let r = 0; r < LEVELS[0]; r++) for (let g = 0; g < LEVELS[1]; g++) for (let b = 0; b < LEVELS[2]; b++) {
    p[i++] = Math.round((r * 255) / (LEVELS[0] - 1));
    p[i++] = Math.round((g * 255) / (LEVELS[1] - 1));
    p[i++] = Math.round((b * 255) / (LEVELS[2] - 1));
  }
  return p;
}

/** RGBA pixels → palette indices, with a 4×4 ordered dither. */
export function quantise(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number): Uint8Array {
  const out = new Uint8Array(width * height);
  const [lr, lg, lb] = [LEVELS[0] - 1, LEVELS[1] - 1, LEVELS[2] - 1];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x, j = i * 4;
      const d = BAYER[(y & 3) * 4 + (x & 3)]!;
      const r = Math.min(lr, Math.max(0, Math.round((rgba[j]! / 255) * lr + d)));
      const g = Math.min(lg, Math.max(0, Math.round((rgba[j + 1]! / 255) * lg + d)));
      const b = Math.min(lb, Math.max(0, Math.round((rgba[j + 2]! / 255) * lb + d)));
      out[i] = (r * LEVELS[1] + g) * LEVELS[2] + b;
    }
  }
  return out;
}

/** A minimal animated GIF89a writer: one global palette, looping forever, LZW-compressed frames. */
export class GifWriter {
  private readonly parts: Uint8Array[] = [];
  private size = 0;
  constructor(private readonly width: number, private readonly height: number) {
    const head = new ByteSink();
    head.text('GIF89a'); head.u16(width); head.u16(height);
    head.byte(0xf7); head.byte(0); head.byte(0); // global table, 8 bits, 256 colours
    head.bytes(gifPalette());
    // NETSCAPE2.0: loop forever.
    head.bytes([0x21, 0xff, 0x0b]); head.text('NETSCAPE2.0'); head.bytes([0x03, 0x01, 0x00, 0x00, 0x00]);
    this.push(head.done());
  }

  /** Adds one frame of RGBA pixels shown for `delay` hundredths of a second. */
  frame(rgba: Uint8ClampedArray | Uint8Array, delay: number): void {
    const s = new ByteSink();
    s.bytes([0x21, 0xf9, 0x04, 0x00]); s.u16(Math.max(2, delay)); s.bytes([0x00, 0x00]);
    s.byte(0x2c); s.u16(0); s.u16(0); s.u16(this.width); s.u16(this.height); s.byte(0);
    s.byte(8);
    const data = lzw(quantise(rgba, this.width, this.height), 8);
    for (let i = 0; i < data.length; i += 255) {
      const n = Math.min(255, data.length - i);
      s.byte(n); s.bytes(data.subarray(i, i + n));
    }
    s.byte(0);
    this.push(s.done());
  }

  finish(): Uint8Array {
    this.push(Uint8Array.of(0x3b));
    const out = new Uint8Array(this.size);
    let at = 0;
    for (const p of this.parts) { out.set(p, at); at += p.length; }
    return out;
  }

  private push(p: Uint8Array): void { this.parts.push(p); this.size += p.length; }
}

/** GIF's variable-width LZW over palette indices (codes up to 12 bits, cleared when the table fills). */
export function lzw(indices: Uint8Array, minCodeSize: number): Uint8Array {
  const clear = 1 << minCodeSize, eoi = clear + 1;
  const out: number[] = [];
  let cur = 0, bits = 0;
  let codeSize = minCodeSize + 1;
  const emit = (code: number) => {
    cur |= code << bits; bits += codeSize;
    while (bits >= 8) { out.push(cur & 0xff); cur >>>= 8; bits -= 8; }
  };
  let table = new Map<number, number>();
  let next = eoi + 1;
  emit(clear);
  if (!indices.length) { emit(eoi); if (bits) out.push(cur & 0xff); return Uint8Array.from(out); }
  let prefix = indices[0]!;
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i]!;
    const key = prefix * 256 + k;
    const found = table.get(key);
    if (found !== undefined) { prefix = found; continue; }
    emit(prefix);
    if (next < 4096) {
      table.set(key, next++);
      if (next > 1 << codeSize && codeSize < 12) codeSize++;
    } else {
      emit(clear);
      table = new Map(); next = eoi + 1; codeSize = minCodeSize + 1;
    }
    prefix = k;
  }
  emit(prefix);
  emit(eoi);
  if (bits) out.push(cur & 0xff);
  return Uint8Array.from(out);
}

class ByteSink {
  private readonly a: number[] = [];
  byte(n: number) { this.a.push(n & 0xff); }
  u16(n: number) { this.a.push(n & 0xff, (n >> 8) & 0xff); }
  bytes(b: ArrayLike<number>) { for (let i = 0; i < b.length; i++) this.a.push(b[i]! & 0xff); }
  text(t: string) { for (let i = 0; i < t.length; i++) this.a.push(t.charCodeAt(i)); }
  done() { return Uint8Array.from(this.a); }
}
