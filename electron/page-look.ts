/**
 * "Match this page": measures how a page looks (colors, type, corners, shadows, spacing), takes a picture of it, and
 * leaves both in the project for its agent. The page's words and code are not kept.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WebContents } from 'electron';
import type { PageLook } from '../shared/tools.js';

const IN_PROJECT = '.skimpcode/look';

/** Runs in the page, in a world of its own that the page's scripts cannot reach. */
const MEASURE = `(() => {
  const tally = () => { const m = new Map(); return { add: (k, n = 1) => { if (k) m.set(k, (m.get(k) || 0) + n); }, top: (n) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => k) }; };
  const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const hex = (color) => { c.clearRect(0, 0, 1, 1); c.fillStyle = '#000'; c.fillStyle = color; c.fillRect(0, 0, 1, 1); const [r, g, b, a] = c.getImageData(0, 0, 1, 1).data; return a < 200 ? '' : '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join(''); };
  const bright = (h) => { const v = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)); return Math.max(...v) - Math.min(...v) > 60; };
  const grounds = tally(), words = tally(), accents = tally(), corners = tally(), shadows = tally(), spacing = tally(), body = tally(), heads = tally(), widths = tally(), sizes = {};
  for (const root of [document.documentElement, document.body]) grounds.add(hex(getComputedStyle(root).backgroundColor), innerWidth * innerHeight);
  for (const el of [...document.body.querySelectorAll('*')].slice(0, 6000)) {
    const box = el.getBoundingClientRect();
    if (box.width < 4 || box.height < 4) continue;
    const s = getComputedStyle(el), area = Math.min(box.width, innerWidth) * Math.min(box.height, innerHeight), tag = el.tagName.toLowerCase();
    if (s.visibility === 'hidden' || s.opacity === '0') continue;
    const ground = hex(s.backgroundColor), said = [...el.childNodes].filter((n) => n.nodeType === 3).reduce((n, t) => n + t.data.trim().length, 0);
    grounds.add(ground, area);
    if (said) {
      const ink = hex(s.color), type = s.fontFamily + ', weight ' + s.fontWeight;
      words.add(ink, said);
      if (ink && bright(ink)) accents.add(ink, said * 20);
      if (/^h[1-3]$/.test(tag)) { heads.add(type, said); sizes[tag] ??= s.fontSize + ' / ' + s.lineHeight + ', letter-spacing ' + s.letterSpacing; } else body.add(type, said);
      if (tag === 'p') sizes.p ??= s.fontSize + ' / ' + s.lineHeight;
    }
    if (tag === 'button' || el.getAttribute('role') === 'button' || (tag === 'a' && ground)) { if (ground && bright(ground)) accents.add(ground, 400); sizes.button ??= s.fontSize + ', padding ' + s.padding + ', corners ' + s.borderRadius; }
    if (s.borderRadius !== '0px' && (ground || s.borderWidth !== '0px')) corners.add(s.borderRadius);
    if (s.boxShadow !== 'none') shadows.add(s.boxShadow);
    for (const gap of [s.gap, s.paddingTop, s.marginBottom]) if (/^[1-9][\\d.]*px$/.test(gap)) spacing.add(gap);
    if (/^\\d+px$/.test(s.maxWidth) && parseInt(s.maxWidth) > 600) widths.add(s.maxWidth, area);
  }
  return { colors: { backgrounds: grounds.top(5), text: words.top(4), accents: accents.top(4) }, fonts: { body: body.top(1)[0] || '', headings: heads.top(1)[0] || body.top(1)[0] || '' }, sizes, corners: corners.top(4), shadows: shadows.top(3), spacing: spacing.top(8), width: widths.top(1)[0] || '' };
})()`;

/** Keeps values that are plainly CSS: a page decides what it answers, and an agent will read this. */
export function cleanLook(url: string, raw: unknown): PageLook {
  const o = (v: unknown) => (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const css = (v: unknown) => (typeof v === 'string' && v.length <= 200 && /^[\w\s#%.,()/'"+-]*$/.test(v) ? v.trim() : '');
  const some = (v: unknown, ok = /./) => (Array.isArray(v) ? v : []).map(css).filter((s) => s && ok.test(s)).slice(0, 8);
  const color = /^#[0-9a-f]{6}$/, length = /^[\d.]/;
  const r = o(raw), c = o(r.colors), f = o(r.fonts), at = new URL(url);
  return {
    url: at.origin + at.pathname,
    colors: { backgrounds: some(c.backgrounds, color), text: some(c.text, color), accents: some(c.accents, color) },
    fonts: { body: css(f.body), headings: css(f.headings) },
    sizes: Object.fromEntries(['h1', 'h2', 'h3', 'p', 'button'].map((k) => [k, css(o(r.sizes)[k])] as const).filter(([, v]) => length.test(v))),
    corners: some(r.corners, length), shadows: some(r.shadows, /px/), spacing: some(r.spacing, length), width: length.test(css(r.width)) ? css(r.width) : '',
  };
}

export async function matchPage(contents: WebContents, root: string): Promise<{ readonly at: string; readonly look: PageLook }> {
  const [raw, picture] = await Promise.all([contents.executeJavaScriptInIsolatedWorld(991, [{ code: MEASURE }]), contents.capturePage()]);
  const look = cleanLook(contents.getURL(), raw);
  if (!look.colors.backgrounds.length && !look.fonts.body) throw new Error('There is nothing to measure on that page yet. Try again once it has loaded.');
  const into = join(root, IN_PROJECT);
  mkdirSync(into, { recursive: true });
  writeFileSync(join(into, '.gitignore'), '*\n');
  writeFileSync(join(into, 'look.json'), `${JSON.stringify(look, null, 2)}\n`);
  if (!picture.isEmpty()) writeFileSync(join(into, 'page.png'), picture.toPNG());
  return { at: IN_PROJECT, look };
}
