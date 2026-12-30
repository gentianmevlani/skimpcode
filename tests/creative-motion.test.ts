import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderMotion } from '../electron/creative-subscription';

// The clip is drawn by a script inside a hidden window. Here that script runs against a canvas that writes down what it is asked to draw.
vi.mock('electron', () => ({
  BrowserWindow: class {
    webContents = { once() {}, removeListener() {}, executeJavaScript: async (code: string) => (0, eval)(code) };
    loadURL = async () => undefined;
    isDestroyed = () => false;
    destroy() {}
  },
}));

interface Draw { readonly fill?: string; readonly alpha: number; readonly image?: string; readonly x?: number; readonly y?: number; readonly w?: number }
let frames: Draw[][];
let root: string;
beforeEach(() => {
  frames = [];
  root = mkdtempSync(join(tmpdir(), 'motion-'));
  const g = {
    globalAlpha: 1, fillStyle: '' as unknown, font: '', textAlign: '',
    fillRect() {
      // Every frame starts by clearing to black.
      if (this.fillStyle === '#000' && this.globalAlpha === 1 && frames.at(-1)?.length !== 0) frames.push([]);
      if (typeof this.fillStyle === 'string') frames.at(-1)!.push({ fill: this.fillStyle, alpha: this.globalAlpha });
    },
    drawImage(img: { src: string }, x: number, y: number, w: number) { frames.at(-1)!.push({ image: img.src, alpha: this.globalAlpha, x, y, w }); },
    fillText() {}, createRadialGradient: () => ({ addColorStop() {} }),
  };
  vi.stubGlobal('document', { querySelector: () => ({ getContext: () => g, captureStream: () => ({ getTracks: () => [], addTrack() {} }) }) });
  vi.stubGlobal('Image', class { width = 1600; height = 900; onload?: () => void; #src = ''; get src() { return this.#src; } set src(v: string) { this.#src = v; queueMicrotask(() => this.onload?.()); } });
  vi.stubGlobal('MediaRecorder', class { static isTypeSupported = () => true; state = 'inactive'; onstop?: () => void; start() { this.state = 'recording'; } stop() { this.state = 'inactive'; queueMicrotask(() => this.onstop?.()); } });
});
afterEach(() => { vi.unstubAllGlobals(); rmSync(root, { recursive: true, force: true }); });

const clip = async (more: object = {}) => {
  frames = [];
  const picture = join(root, 'a.png');
  writeFileSync(picture, 'a');
  await renderMotion({ images: [picture], seconds: 1, aspect: '16:9', ...more } as never, new AbortController().signal);
  const pictures = frames.map((f) => f.find((d) => d.image)!);
  return { first: pictures[0]!, last: pictures.at(-1)!, end: frames.at(-1)! };
};

it('a clip without a name or a logo is its picture from the first frame to the last', async () => {
  const { first, last, end } = await clip();
  expect(first.alpha).toBe(1);
  expect(last.alpha).toBe(1);
  expect(end.filter((d) => d.fill)).toEqual([{ fill: '#000', alpha: 1 }]); // only the clear, no card and no fade
});
it('a teaser still ends on its name', async () => {
  await clip({ brand: 'Roast' });
  expect(frames.flat().some((d) => d.fill === '#e8e2d9')).toBe(true);
});
it('moves the way the shot was planned', async () => {
  const still = await clip({ camera: 'still' });
  expect(still.last).toEqual(still.first);
  const push = await clip({ camera: 'push-in' });
  expect(push.last.w!).toBeGreaterThan(push.first.w!);
  const back = await clip({ camera: 'pull-back' });
  expect(back.last.w!).toBeLessThan(back.first.w!);
  // A camera panning right shows more of the right side: the picture slides left.
  const right = await clip({ camera: 'pan-right' });
  expect(right.last.x!).toBeLessThan(right.first.x!);
  const up = await clip({ camera: 'tilt-up' });
  expect(up.last.y!).toBeGreaterThan(up.first.y!);
});
