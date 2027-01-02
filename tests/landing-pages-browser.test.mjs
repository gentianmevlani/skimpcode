// Every landing page and dashboard Tools offers, in a real browser: it fits a phone, a tablet and a computer, its words can be read, and no headline runs into itself.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { chromium } from 'playwright-core';

const LANDINGS = resolve(import.meta.dirname, '../electron/workspace-landings');
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json', '.mp4': 'video/mp4', '.glb': 'model/gltf-binary' };
const WIDTHS = [390, 820, 1440];
const only = process.env.LANDINGS?.split(',');
const pages = readdirSync(LANDINGS, { withFileTypes: true }).filter((d) => d.isDirectory() && (!only || only.includes(d.name))).flatMap(({ name }) => [
  ...(existsSync(join(LANDINGS, name, 'site/index.html')) || existsSync(join(LANDINGS, name, 'index.html.gz')) ? [[name, 'index']] : []),
  ...(existsSync(join(LANDINGS, name, 'site/dashboard.html')) ? [[name, 'dashboard']] : []),
]);

/** Runs in the page. What a reader would trip over, each as one line. */
function measure(W) {
  // W is the screen's own width: a phone's browser widens its window to hold a page that is too wide.
  const problems = [], once = new Set();
  const say = (kind, e, more = '') => { const line = `${kind}: ${e.tagName.toLowerCase()}${typeof e.className === 'string' && e.className ? `.${e.className.trim().split(/\s+/).join('.')}` : ''} “${(e.innerText ?? '').trim().replace(/\s+/g, ' ').slice(0, 40)}”${more}`; if (!once.has(line)) { once.add(line); problems.push(line); } };
  const shown = (e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2 && e.checkVisibility({ opacityProperty: true, visibilityProperty: true }); };
  const ancestors = (e) => { const all = []; for (let n = e; n && n !== document.documentElement; n = n.parentElement) all.push(n); return all; };
  // Read aloud only, drawn on purpose, or moving past.
  const aside = (e) => e.closest('[aria-hidden="true"], svg, canvas, [inert]') || ancestors(e).some((n) => { const c = getComputedStyle(n); return c.clipPath !== 'none' || (c.clip !== 'auto' && c.position === 'absolute') || c.animationIterationCount === 'infinite' || (c.willChange === 'transform' && n.scrollWidth > W) || c.writingMode !== 'horizontal-tb'; });
  const scrolls = (e) => ancestors(e).slice(1).some((n) => n !== document.body && /auto|scroll/.test(getComputedStyle(n).overflowX) && n.scrollWidth > n.clientWidth && n.getBoundingClientRect().right <= W + 2);
  const words = [...document.body.querySelectorAll('*')].filter((e) => !/^(SCRIPT|STYLE|NOSCRIPT|OPTION)$/.test(e.tagName) && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && shown(e) && !aside(e));
  const rgb = (v) => { const m = /^rgba?\(([^)]+)\)$/.exec(v); if (!m) return null; const [r, g, b, a = 1] = m[1].split(/[ ,/]+/).map(Number); return [r, g, b, a]; };
  const over = (top, under) => top.slice(0, 3).map((v, i) => v * top[3] + under[i] * (1 - top[3]));
  const light = (c) => c.slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a, b) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  // A film or a drawing behind the whole page is its real ground.
  const film = [...document.querySelectorAll('canvas, video')].some((e) => shown(e) && e.getBoundingClientRect().width > W * 0.6 && /fixed|sticky|absolute/.test(getComputedStyle(e).position + getComputedStyle(e.parentElement).position));
  /** The plain color behind a word, or null where a picture, a gradient or something layered is. */
  const ground = (e) => { const layers = []; for (const n of ancestors(e).concat(document.documentElement)) { const c = getComputedStyle(n); if (c.backgroundImage !== 'none' || c.backdropFilter !== 'none' || c.mixBlendMode !== 'normal' || c.filter !== 'none') return null; const bg = rgb(c.backgroundColor); if (!bg) return null; if (bg[3] > 0) layers.push(bg); if (bg[3] === 1) { if (film && (n === document.body || n === document.documentElement)) return null; break; } } if (layers.at(-1)?.[3] !== 1) return null; return layers.reverse().reduce((under, top) => over(top, under), [255, 255, 255]); };
  for (const e of words) {
    const c = getComputedStyle(e), size = parseFloat(c.fontSize), range = document.createRange();
    const lines = [...e.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim()).flatMap((n) => { range.selectNodeContents(n); return [...range.getClientRects()]; }).filter((r) => r.width > 2), right = Math.max(...lines.map((r) => r.right));
    if (right > W + 2 && lines.some((r) => r.left < W) && !scrolls(e)) say('cut off', e, ` ends at ${Math.round(right)} of ${W}`);
    if (size < 11) say('too small', e, ` ${size}px`);
    const at = ground(e), ink = rgb(c.color), faint = ancestors(e).reduce((o, n) => o * Number(getComputedStyle(n).opacity), 1);
    if (at && ink && c.webkitTextFillColor === c.color && !e.closest(':disabled, [aria-disabled="true"]')) { const need = size >= 24 || (size >= 18.6 && Number(c.fontWeight) >= 700) ? 3 : 4.5, got = ratio(over([...ink.slice(0, 3), ink[3] * faint], at), at); /* Under 1.25 nobody drew it so: something the styles do not tell is behind it. */ if (ink[3] > 0 && got > 1.25 && got < need - 0.05) say('too faint', e, ` ${got.toFixed(2)} of ${need}, ${c.color} on rgb(${at.map(Math.round).join(', ')})`); }
  }
  // Draw each line of a headline alone, then see whether ink from two lines lands on the same spot.
  const pen = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  for (const h of document.querySelectorAll('h1, h2')) {
    if (!shown(h) || aside(h)) continue;
    const box = h.getBoundingClientRect(), size = parseFloat(getComputedStyle(h).fontSize), lines = new Map(), walk = document.createTreeWalker(h, NodeFilter.SHOW_TEXT);
    // Letters placed one by one sit where the page put them on purpose.
    if (size < 28 || [...h.querySelectorAll('*')].some((e) => e.textContent.length === 1)) continue;
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (!n.textContent.trim() || !n.parentElement.checkVisibility()) continue;
      const c = getComputedStyle(n.parentElement), upper = c.textTransform === 'uppercase', range = document.createRange();
      pen.font = `${c.fontStyle} ${c.fontWeight} ${c.fontSize} ${c.fontFamily}`; pen.letterSpacing = '0px';
      const gap = pen.measureText('x x').width - 2 * pen.measureText('x').width + 2 * (parseFloat(c.letterSpacing) || 0) + (parseFloat(c.wordSpacing) || 0);
      if (/\S\s+\S/.test(n.textContent) && gap < parseFloat(c.fontSize) * 0.1) say('words run together', h, ` ${(gap / parseFloat(c.fontSize)).toFixed(3)}em between words`);
      [...n.textContent].forEach((ch, i) => { if (!ch.trim()) return; range.setStart(n, i); range.setEnd(n, i + ch.length); const r = range.getBoundingClientRect(); if (!r.width) return; const at = Math.round((r.top + r.bottom) / 2 / (size * 0.3)); const key = [...lines.keys()].find((k) => Math.abs(k - at) < 2) ?? at; lines.set(key, [...(lines.get(key) ?? []), { ch: upper ? ch.toUpperCase() : ch, x: r.left - box.left, y: r.top - box.top, font: pen.font }]); });
    }
    const inks = [...lines].sort(([p], [q]) => p - q).map(([, letters]) => { pen.canvas.width = Math.ceil(box.width) + 40; pen.canvas.height = Math.ceil(box.height) + 200; for (const l of letters) { pen.font = l.font; pen.fillText(l.ch, l.x + 20, l.y + 100 + pen.measureText('x').fontBoundingBoxAscent); } return pen.getImageData(0, 0, pen.canvas.width, pen.canvas.height).data; });
    inks.slice(1).forEach((ink, i) => { let both = 0; for (let p = 3; p < ink.length; p += 4) if (ink[p] > 128 && inks[i][p] > 128) both++; if (both > size / 4) say('lines touch', h, ` lines ${i + 1} and ${i + 2} share ${both} dots`); });
  }
  return problems;
}

test('every template page fits its screen and can be read', async (t) => {
  const executablePath = process.env.CHROMIUM_PATH || chromium.executablePath();
  if (!existsSync(executablePath) && !process.env.CHROMIUM_PATH && process.env.CI !== 'true') return t.skip('Install Playwright Chromium or set CHROMIUM_PATH');
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const found = [], queue = pages.flatMap((p) => WIDTHS.map((w) => [...p, w]));
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const [slug, file, width] = job, context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, reducedMotion: 'reduce', hasTouch: width === 390, isMobile: width === 390 }), page = await context.newPage();
      const site = join(LANDINGS, slug, 'site');
      await page.route('**/*', (r) => {
        const { protocol, host, pathname } = new URL(r.request().url());
        if (!/^https?:$/.test(protocol)) return r.continue();
        if (host !== 'page.test') { found.push(`${slug}/${file} ${width} asks the internet for ${host}`); return r.abort(); }
        const path = join(site, decodeURIComponent(pathname)), packed = join(LANDINGS, slug, 'index.html.gz');
        if (pathname === '/index.html' && existsSync(packed)) return r.fulfill({ contentType: 'text/html', body: gunzipSync(readFileSync(packed)) });
        return existsSync(path) ? r.fulfill({ contentType: TYPES[extname(path)] ?? 'application/octet-stream', body: readFileSync(path) }) : r.fulfill({ status: 404 });
      });
      await page.goto(`http://page.test/${file}.html`, { waitUntil: 'load' });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(500);
      found.push(...(await page.evaluate(measure, width)).map((line) => `${slug}/${file} ${width} ${line}`));
      await context.close();
    }
  };
  await Promise.all(Array.from({ length: 5 }, worker));
  if (process.env.LANDINGS_REPORT) (await import('node:fs')).writeFileSync(process.env.LANDINGS_REPORT, found.sort().join('\n'));
  assert.deepEqual(found.sort(), []);
});
