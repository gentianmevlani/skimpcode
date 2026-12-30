import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, type Browser } from 'playwright-core';
import { afterAll, beforeAll, expect, it } from 'vitest';

const chrome = [process.env.CHROMIUM_PATH, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((path) => path && existsSync(path));

let browser: Browser;
let script: string;
const origin = 'http://127.0.0.1:12345';

beforeAll(async () => {
  if (!chrome) return;
  const bundle = await build({
    stdin: {
      contents: `
        import { createElement } from 'react';
        import { createRoot } from 'react-dom/client';
        import { useDemoRecorder } from './src/workspace-product/v4/demo/use-demo-recorder';
        import { RecordToolbar } from './src/workspace-product/v4/demo/RecordToolbar';
        const listeners = new Set();
        let denied = false;
        window.denyCapture = () => { denied = true; };
        window.summon = () => { for (const listener of listeners) listener(); };
        Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { value: async () => {
          if (denied) throw new DOMException('Denied by the test host', 'NotAllowedError');
          const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180;
          const g = canvas.getContext('2d');
          let tick = 0;
          const paint = () => { g.fillStyle = '#143050'; g.fillRect(0, 0, 320, 180); g.fillStyle = '#ffffff'; g.fillRect((tick++ * 3) % 250, 70, 50, 40); };
          paint();
          const timer = setInterval(paint, 30);
          const stream = canvas.captureStream(30);
          const track = stream.getVideoTracks()[0];
          const stop = track.stop.bind(track);
          track.stop = () => { clearInterval(timer); stop(); };
          return stream;
        } });
        const bridge = {
          onSummon: listener => { listeners.add(listener); return () => listeners.delete(listener); },
          demo: {
            start: async () => ({ ok: true, value: { width: 320, height: 180, inputs: false, inputsProblem: null } }),
            rolling: async () => undefined,
            stop: async () => ({ ok: true, value: { events: [], dropped: 0 } }),
            produced: async () => undefined,
            save: async (bytes, extension) => {
              window.savedVideo = { size: bytes.length, extension, header: Array.from(bytes.slice(0, 16)) };
              return { ok: true, value: '/test/demo.' + extension };
            },
          },
        };
        function Fixture() {
          const recorder = useDemoRecorder(bridge);
          return createElement(RecordToolbar, { recorder, stopKeys: 'Option Space', onClose() {}, onOpenScreenSettings() {}, onOpenInputSettings() {} });
        }
        createRoot(document.getElementById('root')).render(createElement(Fixture));
      `,
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      sourcefile: 'demo-recorder-browser-fixture.tsx', loader: 'tsx',
    },
    bundle: true, write: false, platform: 'browser', format: 'iife',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  script = bundle.outputFiles![0]!.text;
  browser = await chromium.launch({ headless: true, executablePath: chrome, args: ['--autoplay-policy=no-user-gesture-required'] });
}, 60000);

afterAll(async () => { await browser?.close(); }, 60000);

it.skipIf(!chrome)('records a generated take, stops through summon, produces playable video and saves its bytes', async () => {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.route(`${origin}/**`, route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }));
    await page.goto(origin);
    await page.addScriptTag({ content: script });
    await page.getByRole('button', { name: 'Record', exact: true }).click();
    await page.getByRole('group', { name: 'Recording a demo', exact: true }).waitFor();
    // Capture actual frames for long enough to exceed the recorder's minimum take duration.
    await page.waitForTimeout(1200);
    await page.evaluate('window.summon()');
    // Stop opens the editor: a live preview, the timeline, and every effect before anything is produced.
    const editor = page.getByRole('group', { name: 'Edit your demo', exact: true });
    await editor.waitFor({ timeout: 15000 });
    await expect.poll(() => page.locator('canvas.aw-ed__preview').evaluate((c: HTMLCanvasElement) => c.width)).toBeGreaterThan(0);
    await page.getByRole('radio', { name: '9:16', exact: true }).click();
    await expect.poll(() => page.locator('canvas.aw-ed__preview').evaluate((c: HTMLCanvasElement) => `${c.width}x${c.height}`)).toBe('1080x1920');
    await page.getByRole('button', { name: 'Zoom here', exact: true }).click();
    await expect.poll(() => page.locator('.aw-ed__shot').count()).toBe(1);
    await page.getByRole('button', { name: 'Export video', exact: true }).click();
    await page.getByRole('group', { name: 'Your demo', exact: true }).waitFor({ timeout: 15000 });
    await expect.poll(() => page.locator('video').evaluate((video: HTMLVideoElement) => video.videoWidth)).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'Save video', exact: true }).click();
    await page.getByRole('status').filter({ hasText: 'Saved to /test/demo.' }).waitFor();
    const saved = await page.evaluate<{ size: number; extension: string; header: number[] }>('window.savedVideo');
    expect(saved.size).toBeGreaterThan(1000);
    if (saved.extension === 'mp4') expect(String.fromCharCode(...saved.header.slice(4, 8))).toBe('ftyp');
    else expect(saved.header.slice(0, 4)).toEqual([0x1a, 0x45, 0xdf, 0xa3]);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 30000);

it.skipIf(!chrome)('exports the edited take as a looping GIF, and goes back to the editor with the edit kept', async () => {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.route(`${origin}/**`, route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }));
    await page.goto(origin);
    await page.addScriptTag({ content: script });
    await page.getByRole('button', { name: 'Record', exact: true }).click();
    await page.getByRole('group', { name: 'Recording a demo', exact: true }).waitFor();
    await page.waitForTimeout(1500);
    await page.evaluate('window.summon()');
    await page.getByRole('group', { name: 'Edit your demo', exact: true }).waitFor({ timeout: 15000 });
    // The playhead moves from the keyboard too: Shift+→ is one second.
    await page.getByRole('slider', { name: 'Playhead' }).focus();
    await page.keyboard.press('Shift+ArrowRight');
    await page.getByRole('button', { name: 'Cut here', exact: true }).click();
    await expect.poll(() => page.locator('.aw-ed__cut').count()).toBe(1);
    await page.getByRole('button', { name: 'Export GIF', exact: true }).click();
    await page.getByRole('group', { name: 'Your demo', exact: true }).waitFor({ timeout: 20000 });
    await expect.poll(() => page.locator('img.aw-rec__video').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'Save GIF', exact: true }).click();
    await page.getByRole('status').filter({ hasText: 'Saved to /test/demo.gif' }).waitFor();
    const saved = await page.evaluate<{ size: number; extension: string; header: number[] }>('window.savedVideo');
    expect(saved.extension).toBe('gif');
    expect(String.fromCharCode(...saved.header.slice(0, 6))).toBe('GIF89a');
    await page.getByRole('button', { name: 'Back to editing', exact: true }).click();
    await page.getByRole('group', { name: 'Edit your demo', exact: true }).waitFor();
    expect(await page.locator('.aw-ed__cut').count()).toBe(1);
    expect(errors).toEqual([]);
  } finally { await page.close(); }
}, 40000);
