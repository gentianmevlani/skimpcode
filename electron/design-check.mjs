#!/usr/bin/env node
/**
 * Opens a page of the user's project in headless Chrome and measures what a reader would trip over, also with no data,
 * very long words, 1,200 rows and failing requests. Prints one JSON proof bundle.
 *
 *   node design-check.mjs <http://localhost:5173 | page.html> [--root DIR] [--out DIR] [--changed FILE] [--routes /,/pricing] [--budget-ms 60000]
 *
 * Exit 0: ship. 1: do not ship. 2: could not run.
 *
 * The page belongs to the user and may talk to a real backend, so nothing is written, submitted or signed in to.
 * Functions handed to page.evaluate must stand alone: the app bundles and minifies this file.
 */
import { createReadStream, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { SourceMap } from 'node:module';
import { extname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSourceFinder, extractAstSliceFromLoc, readChanged } from './design-source.mjs';

const VIEWPORTS = {
  desktop: { name: 'desktop-1440', width: 1440, height: 900 },
  tablet: { name: 'tablet-split-820', width: 820, height: 1080 },
  mobile: { name: 'mobile-390', width: 390, height: 844, phone: true },
};
const SWEEP = [320, 360, 768, 1024, 1280, 1920, 2560];
const MODE_WORDS = {
  baseline: 'as it is', zero_items: 'with no data', extreme_strings: 'with very long words', high_cardinality: 'with 1,200 rows', network_jitter_500: 'with failing requests',
};
const MAX_SHOT = 6000;
const HARD_EXTRA_MS = 10_000;

/** What to do about each rule, true for any framework. */
const FIX = {
  PAGE_DID_NOT_LOAD: 'Make this address answer with a page that shows something.',
  BUILD_ERROR_OVERLAY: 'Fix the error in the named file so the page builds again.',
  HORIZONTAL_OVERFLOW: 'Let this element shrink or wrap: use max-width: 100%, min-width: 0 on flex and grid children, and overflow-wrap: anywhere for long words.',
  TEXT_CLIP_OVERFLOW: 'Let the text wrap or the box grow, or shorten it on purpose with an ellipsis.',
  LOW_CONTRAST: 'Make the text darker on a light ground, or lighter on a dark one, until it reaches the needed contrast.',
  TEXT_COLLISION: 'Give each text its own space: put both in the normal flow or in separate grid cells, and drop the offset or negative margin that pushes them together.',
  CONTROL_COVERED: 'Take the layer off the control, put the control above it with z-index, or set pointer-events: none on a layer that is only decoration.',
  AX_MISSING_NAME: 'Give it visible text, a label, or an aria-label that says what it does.',
  FOCUS_TRAP: 'Let Tab move on to the next control; hold focus only inside an open dialog.',
  FOCUS_INVISIBLE: 'Give it a clear :focus-visible style, such as a 2px outline with a small offset.',
  DIALOG_ESCAPE_TRAP: 'Close the dialog when Escape is pressed.',
  CLS_BUDGET_EXCEEDED: 'Reserve the space before the content arrives: set sizes on pictures, and give loading states the shape of what they load.',
  CONTENT_STAYS_HIDDEN: 'Show the text by default and only animate it when the script runs and motion is allowed.',
  CHAOS_ERROR_UNHANDLED: 'Handle this case: say what went wrong or that there is nothing yet, offer a next step, and end the loading state.',
  CHAOS_DOM_STALL_UNVIRTUALIZED: 'Show long lists in pages, or draw only the rows in view.',
  CONSOLE_OR_ASSET_ERROR: 'Fix the error, or correct the path of the missing file.',
  TOUCH_TARGET_TOO_SMALL: 'Give it at least 44 by 44 pixels to touch; padding counts.',
  FOCUS_NOT_RESTORED: 'Move focus back to the control that opened it when it closes.',
  FOCUS_ORDER_INVERSION: 'Put the elements in the source in the order they are read, and avoid positive tabindex.',
  NON_CONCENTRIC_RADIUS: 'Make the inner radius the outer radius minus the space between the two edges.',
  MISSING_TABULAR_NUMS: 'Set font-variant-numeric: tabular-nums on these numbers so their digits line up.',
  CARDS_UNEVEN: 'Stretch the cards to one height and start their text on the same line.',
  LAYOUT_TRANSITION: 'Animate transform or opacity instead: they do not move the rest of the page.',
  REDUCED_MOTION_IGNORED: 'Turn this movement off inside @media (prefers-reduced-motion: reduce).',
  LANDMARKS: 'Use one main element, one h1, and headings that go down one level at a time.',
};

/* ================ functions that run in the page ================ */

/** Before the page's own scripts: the data switch, layout shifts, and movement while less motion is asked for. */
function watchPage({ mode, motion }) {
  const seen = { fixtures: false, cls: 0, worst: null, moved: [] };
  Object.defineProperty(window, '__skimpSeen', { value: seen });
  Object.defineProperty(window, '__SKIMP_CHAOS_MODE__', { configurable: true, get() { seen.fixtures = true; return mode; }, set() {} });
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.hadRecentInput) continue;
        seen.cls += e.value;
        for (const s of e.sources ?? []) {
          const px = Math.round(Math.hypot(s.currentRect.x - s.previousRect.x, s.currentRect.y - s.previousRect.y));
          if (s.node && px > (seen.worst?.px ?? 0)) seen.worst = { node: s.node.nodeType === 1 ? s.node : s.node.parentElement, px };
        }
      }
    }).observe({ type: 'layout-shift', buffered: true });
  } catch { /* an older browser */ }
  if (!motion) return;
  const known = new Set();
  setInterval(() => {
    for (const a of document.getAnimations?.() ?? []) {
      const el = a.effect?.target;
      if (!el || known.has(el) || a.playState !== 'running' || a.timeline !== document.timeline) continue;
      const t = a.effect.getComputedTiming();
      if (Number(t.endTime) <= 200) continue;
      const keys = a.effect.getKeyframes();
      const moving = ['transform', 'translate', 'scale', 'rotate', 'top', 'left', 'right', 'bottom', 'offsetDistance', 'marginLeft', 'marginTop'].find((p) => new Set(keys.map((k) => k[p]).filter((v) => v !== undefined)).size > 1);
      if (moving && el.getClientRects().length) { known.add(el); seen.moved.push({ el, ms: t.endTime, name: a.animationName ?? a.transitionProperty ?? moving }); }
    }
  }, 60);
}

/** The measuring tools, once per page, as window.__skimp. */
function pageTools({ selectors, page }) {
  if (window.__skimp) return;
  const D = document.documentElement;
  const OURS = 'nextjs-portal, vite-error-overlay, script, style, noscript, template, head, head *, svg *';
  const all = (sel = 'body *') => [...document.querySelectorAll(sel)].filter((el) => !el.matches(OURS));
  const css = (el, pseudo) => getComputedStyle(el, pseudo);
  const num = (v) => parseFloat(v) || 0;
  const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
  const quote = (s) => { const t = squash(s).replace(/"/g, "'"); return `"${t.length > 60 ? `${t.slice(0, 57)}...` : t}"`; };
  const ownText = (el) => squash([...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue).join(' '));

  const shown = (el) => {
    if (!el.checkVisibility?.({ opacityProperty: true, visibilityProperty: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  // Text only a screen reader gets: a 1px box or a clip that leaves nothing.
  const readerOnly = (el) => {
    for (let p = el, i = 0; p && p !== document.body && i < 4; p = p.parentElement, i++) {
      const c = css(p); const r = p.getBoundingClientRect();
      if (c.clip === 'rect(0px, 0px, 0px, 0px)' || c.clip === 'rect(1px, 1px, 1px, 1px)' || /inset\((?:50|100)%/.test(c.clipPath) || (r.width <= 2 && r.height <= 2 && c.overflow !== 'visible')) return true;
    }
    return false;
  };

  // oklch(), color() and names all become numbers on a canvas.
  const ink = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const colours = new Map();
  const rgba = (c) => {
    if (!colours.has(c)) {
      ink.clearRect(0, 0, 1, 1); ink.fillStyle = 'rgba(0,0,0,0)'; ink.fillStyle = c; ink.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ink.getImageData(0, 0, 1, 1).data;
      colours.set(c, [r, g, b, a / 255]);
    }
    return colours.get(c);
  };
  const over = ([r, g, b, a], [R, G, B]) => [r * a + R * (1 - a), g * a + G * (1 - a), b * a + B * (1 - a), 1];
  const lum = (c) => { const f = (x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

  const name = (el) => {
    const cls = [...el.classList].slice(0, 2).map((c) => `.${CSS.escape(c)}`).join('');
    return el.tagName.toLowerCase() + (el.id ? `#${CSS.escape(el.id)}` : cls);
  };
  const path = (el) => {
    const parts = [];
    for (let p = el; p && p !== document.body && p.nodeType === 1 && parts.length < 4; p = p.parentElement) {
      const twins = p.parentElement ? [...p.parentElement.children].filter((s) => s.tagName === p.tagName) : [];
      parts.unshift(name(p) + (!p.id && twins.length > 1 ? `:nth-of-type(${twins.indexOf(p) + 1})` : ''));
      if (p.id) break;
    }
    return parts.join(' > ') || el.tagName.toLowerCase();
  };

  /* what may say where an element was written; the checker decides whether to believe it */
  const frames = (error) => {
    const out = [];
    for (const line of String(error?.stack ?? error ?? '').split('\n').slice(1)) {
      if (line.includes('react_stack_bottom_frame') || line.includes('react-stack-bottom-frame')) break;
      const m = /(?:\(|at )((?:https?|webpack-internal|webpack|about|file|turbopack|rsc):.+:\d+:\d+)\)?$/.exec(line);
      if (m && !/node_modules|\/deps\//.test(m[1])) out.push(m[1]);
    }
    return out.slice(0, 6);
  };
  const marks = (el) => {
    const tag = el.tagName.toLowerCase();
    const cls = typeof el.className === 'string' ? el.className : '';
    const twins = [...document.getElementsByTagName(tag)];
    const same = cls ? twins.length > 3000 ? [] : [...document.querySelectorAll(`[class="${CSS.escape(cls)}"]`)] : [];
    return { tag, id: el.id || '', cls, text: ownText(el).slice(0, 80), tagN: twins.indexOf(el), tagOf: twins.length, clsN: same.indexOf(el), clsOf: same.length };
  };
  const debugOf = (el) => {
    const debug = [];
    const stacks = [];
    for (let p = el, i = 0; p && i < 8 && !debug.length && !stacks.length; p = p.parentElement, i++) {
      if (p.dataset?.astroSourceFile) debug.push({ file: p.dataset.astroSourceFile, line: parseInt(p.dataset.astroSourceLoc) || 0, col: Number(p.dataset.astroSourceLoc?.split(':')[1]) || 1 });
      const svelte = p.__svelte_meta?.loc;
      if (svelte?.file) debug.push({ file: svelte.file, line: (svelte.line ?? 0) + (p.__svelte_meta.parent === undefined ? 1 : 0), col: (svelte.column ?? 0) + 1 });
      const vue = p.__vueParentComponent;
      for (let v = vue; v && !debug.length; v = v.parent) if (v.type?.__file) debug.push({ file: v.type.__file });
      const key = Object.keys(p).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
      for (let f = key && p[key], n = 0; f && n < 4; f = f._debugOwner ?? f.owner, n++) {
        const s = f._debugSource;
        if (s?.fileName) debug.push({ file: s.fileName, line: s.lineNumber, col: s.columnNumber });
        const stack = frames(f._debugStack ?? f.debugStack);
        if (stack.length) stacks.push(stack);
      }
    }
    return { debug, stacks };
  };
  const tried = selectors.filter((s) => { try { document.body.matches(s); return true; } catch { return false; } });
  const hint = (el) => {
    const up = [];
    for (let p = el.parentElement; p && p !== document.body && up.length < 3; p = p.parentElement) up.push(marks(p));
    return { ...marks(el), up, page, loc: el.closest('[data-source-loc]')?.getAttribute('data-source-loc') ?? '', ...debugOf(el), css: tried.some((s) => el.closest(s)) };
  };

  const kept = [];
  const box = (r) => ({ x: Math.round(r.x), y: Math.round(r.y + scrollY), width: Math.round(r.width), height: Math.round(r.height) });
  const sig = (el) => `${el.parentElement?.tagName}.${el.parentElement?.className}>${el.tagName}.${el.className}`;
  /** One finding about one element, in a form that survives leaving the page. */
  const about = (ruleId, severity, el, message, styles = [], extra = {}) => {
    const c = css(el);
    kept.push(el);
    return {
      ruleId, severity, message, selector: path(el), bbox: box(el.getBoundingClientRect()),
      ...(styles.length ? { computedStyles: Object.fromEntries(styles.map((k) => [k, c.getPropertyValue(k)])) } : {}),
      _sig: sig(el), _hint: hint(el), _el: kept.length - 1, ...extra,
    };
  };

  const running = () => new Set((document.getAnimations?.() ?? []).filter((a) => a.playState === 'running' && a.effect?.target && a.effect.getComputedTiming().endTime === Infinity).map((a) => a.effect.target));
  const lines = (el) => {
    const range = document.createRange();
    return [...el.childNodes].filter((n) => n.nodeType === 3 && n.nodeValue.trim()).flatMap((n) => { range.selectNodeContents(n); return [...range.getClientRects()]; }).filter((r) => r.width > 1 && r.height > 1);
  };

  /** The deepest element that makes the page scroll sideways. */
  const overflow = () => {
    const wide = D.clientWidth;
    const root = css(D).overflowX !== 'visible' ? css(D) : css(document.body);
    if (D.scrollWidth <= wide + 1 || /hidden|clip/.test(root.overflowX)) return null;
    const held = new Map();
    // A box that scrolls or cuts keeps what is inside it off the page's own width.
    const inside = (el) => {
      if (!el || el === document.body || el === D) return false;
      if (!held.has(el)) held.set(el, css(el).overflowX !== 'visible' || css(el).position === 'fixed' || inside(el.parentElement));
      return held.get(el);
    };
    const out = [];
    for (const el of all()) {
      if (css(el).position === 'fixed' || inside(el.parentElement)) continue;
      const right = Math.max(el.getBoundingClientRect().right, ...(css(el).overflowX === 'visible' ? lines(el).map((r) => r.right) : []));
      if (right > wide + 1 && el.getClientRects().length) out.push({ el, right });
    }
    const deepest = out.filter((o) => !out.some((x) => x !== o && o.el.contains(x.el))).sort((a, b) => b.right - a.right)[0];
    const el = deepest?.el ?? document.body;
    const by = Math.round((deepest?.right ?? D.scrollWidth) - wide);
    return about('HORIZONTAL_OVERFLOW', 'blocker', el, `${name(el)}${ownText(el) ? ` ${quote(ownText(el))}` : ''}`, ['display', 'width', 'min-width', 'white-space', 'overflow-wrap'], { _width: wide, _by: by });
  };

  const cutText = (texts) => {
    const moving = running();
    const found = [];
    const pageCuts = /hidden|clip/.test((css(D).overflowX !== 'visible' ? css(D) : css(document.body)).overflowX) && D.scrollWidth > D.clientWidth + 1;
    text: for (const el of texts) {
      if (el.closest('[aria-hidden="true"], input, textarea, select, option') || readerOnly(el)) continue;
      const size = num(css(el).fontSize);
      if (size > innerWidth * 0.22) continue; // display type that bleeds off on purpose
      let clip = null;
      for (let p = el; p && p !== document.body; p = p.parentElement) {
        const c = css(p);
        if (moving.has(p) || /marquee|ticker/i.test(String(p.className)) || c.position === 'fixed') continue text;
        if (c.textOverflow === 'ellipsis' || c.webkitLineClamp !== 'none' || c.maskImage !== 'none') continue text;
        if (/auto|scroll/.test(c.overflowX + c.overflowY)) continue text;
        if (/hidden|clip/.test(c.overflowX + c.overflowY)) { clip = p; break; }
      }
      if (!clip && !pageCuts) continue;
      const rows = lines(el);
      if (!rows.length) continue;
      const c = clip && css(clip);
      const r = clip?.getBoundingClientRect();
      const b = clip ? { left: r.left + num(c.borderLeftWidth), right: r.right - num(c.borderRightWidth), top: r.top, bottom: r.bottom - num(c.borderBottomWidth) } : { left: 0, right: D.clientWidth };
      const holder = clip ?? document.body;
      if (!clip || /hidden|clip/.test(c.overflowX)) {
        const row = rows.find((l) => l.left < b.right - 4 && l.left >= b.left - 2 && l.right > b.right + 2);
        if (row) {
          // One of several same-sized neighbours in a row is a slide that peeks in, not a sentence cut short.
          let slide = false;
          for (let p = el; p && p !== holder; p = p.parentElement) {
            const q = p.getBoundingClientRect();
            if (q.right > b.right + 2 && [...p.parentElement.children].some((s) => { const t = s.getBoundingClientRect(); return s !== p && Math.abs(t.top - q.top) < 4 && t.width > 0 && Math.abs(t.width - q.width) < q.width * 0.25; })) slide = true;
          }
          if (!slide) found.push(about('TEXT_CLIP_OVERFLOW', 'blocker', el, `${quote(ownText(el))} is cut off: ${Math.round(row.right - b.right)}px of it are hidden behind the ${clip ? `edge of ${name(clip)}` : 'edge of the screen'}.`, ['width', 'white-space', 'overflow-x', 'font-size']));
          continue;
        }
      }
      if (clip && /hidden|clip/.test(c.overflowY)) {
        const tall = rows[0].height;
        const lost = rows.filter((l) => l.top + l.height * 0.75 > b.bottom + 1);
        const opens = clip.parentElement?.querySelector('button, summary, [aria-expanded]') || (/height/.test(c.transitionProperty) && num(c.transitionDuration) > 0);
        if (lost.length && !lost.includes(rows[0]) && !opens && b.bottom - b.top > tall) {
          found.push(about('TEXT_CLIP_OVERFLOW', 'blocker', el, `${quote(ownText(el))} is cut off at the bottom: ${lost.length} of its ${rows.length} lines are hidden by ${name(clip)}, which is ${Math.round(b.bottom - b.top)}px high.`, ['height', 'line-height', 'font-size']));
        }
      }
    }
    return found;
  };

  const grounds = new Map();
  /** The colour behind an element, null when a picture or gradient makes it unknowable. */
  const ground = (el) => {
    if (!el) return over(rgba(css(D).backgroundColor), [255, 255, 255, 1]);
    if (!grounds.has(el)) {
      const c = css(el);
      const own = rgba(c.backgroundColor);
      const below = own[3] === 1 ? [0, 0, 0, 1] : ground(el === D ? null : el.parentElement);
      grounds.set(el, c.backgroundImage !== 'none' || c.backdropFilter !== 'none' && own[3] < 1 || !below ? null : over(own, below));
    }
    return grounds.get(el);
  };
  /** Texts with a picture, video, drawing or gradient somewhere behind or in front of them, which only pixels can judge. */
  const pictured = (texts) => {
    const media = all().filter((el) => (el.matches('img, video, canvas, svg') || css(el).backgroundImage !== 'none') && shown(el)).map((el) => ({ el, r: el.getBoundingClientRect() }));
    return new Set(texts.filter((el) => { const t = el.getBoundingClientRect(); return media.some(({ el: m, r }) => !el.contains(m) && !m.contains(el) && Math.min(t.right, r.right) - Math.max(t.left, r.left) > 4 && Math.min(t.bottom, r.bottom) - Math.max(t.top, r.top) > 4); }));
  };
  /** The colour of a text as it is right now, faded by everything around it. */
  const inkOf = (el) => {
    const c = css(el);
    const fill = rgba(c.webkitTextFillColor || c.color);
    let solid = fill[3];
    for (let p = el; p; p = p.parentElement) solid *= Number(css(p).opacity);
    return [...fill.slice(0, 3), solid];
  };
  const faintText = (texts) => {
    const found = [];
    const onPicture = pictured(texts);
    for (const el of texts) {
      const c = css(el);
      if (ownText(el).length < 2 || el.closest('[aria-hidden="true"], :disabled, [aria-disabled="true"], [inert], option') || readerOnly(el)) continue;
      const label = el.closest('label');
      if (label?.control?.disabled || label?.querySelector(':disabled')) continue;
      const fill = inkOf(el);
      const solid = fill[3];
      let odd = num(c.webkitTextStrokeWidth) > 0 || /text/.test(c.backgroundClip);
      for (let p = el; p; p = p.parentElement) { const q = css(p); odd ||= q.mixBlendMode !== 'normal' || q.filter !== 'none'; }
      const back = ground(el);
      // Fully clear text is drawn some other way, or not meant to be read.
      if (odd || solid < 0.05) continue;
      const size = num(c.fontSize);
      const need = size >= 24 || (size >= 18.66 && Number(c.fontWeight) >= 700) ? 3 : 4.5;
      const has = back && !onPicture.has(el) ? ratio(over(fill, back), back) : 0;
      if (has < need) found.push(about('LOW_CONTRAST', 'blocker', el, quote(ownText(el)), ['color', 'font-size', 'font-weight'], { _ink: fill, _back: has ? back : null, _need: need }));
    }
    return found;
  };

  const floats = (el) => { for (let p = el; p; p = p.parentElement) if (/fixed|sticky/.test(css(p).position)) return true; return false; };
  /** Two texts drawn over each other with nothing solid between them. */
  const collisions = (texts) => {
    const moving = running();
    const rows = [];
    for (const el of texts.slice(0, 1500)) {
      if (el.closest('[aria-hidden="true"], [inert], option') || readerOnly(el) || floats(el)) continue;
      let clear = 1;
      let moves = false;
      for (let p = el; p; p = p.parentElement) { clear *= Number(css(p).opacity); moves ||= moving.has(p); }
      if (moves || clear < 0.2) continue;
      const c = css(el);
      const size = num(c.fontSize);
      ink.font = `${c.fontStyle} ${c.fontWeight} ${c.fontSize} ${c.fontFamily}`;
      const m = ink.measureText(ownText(el));
      // A line's box is taller than its letters, so tight headings touch without colliding: only from the top of the letters to their baseline counts.
      for (const l of lines(el)) { const foot = l.top + scrollY + m.fontBoundingBoxAscent; rows.push({ el, size, left: l.left, right: l.right, top: foot - m.actualBoundingBoxAscent, bottom: foot }); }
    }
    rows.sort((a, b) => a.top - b.top);
    const solid = (el) => rgba(css(el).backgroundColor)[3] > 0.5 || css(el).backgroundImage !== 'none' || el.matches('img, video, canvas');
    const found = new Map();
    for (let i = 0; i < rows.length; i++) {
      for (let j = i + 1; j < rows.length && rows[j].top < rows[i].bottom; j++) {
        const [a, b] = [rows[i], rows[j]];
        const [left, right] = [Math.max(a.left, b.left), Math.min(a.right, b.right)];
        const [top, bottom] = [Math.max(a.top, b.top), Math.min(a.bottom, b.bottom)];
        // The same words twice are an outline or shadow effect.
        if (a.el === b.el || right - left < 6 || bottom - top < Math.max(2, Math.min(a.size, b.size) * 0.12) || ownText(a.el) === ownText(b.el)) continue;
        jump((top + bottom) / 2 - innerHeight / 2);
        const stack = document.elementsFromPoint((left + right) / 2, (top + bottom) / 2 - scrollY);
        const [x, y] = [stack.indexOf(a.el), stack.indexOf(b.el)];
        if (x < 0 || y < 0 || stack.slice(0, Math.max(x, y)).some(solid)) continue;
        const [upper, lower] = x < y ? [a, b] : [b, a];
        if (found.has(upper.el)) continue;
        // Display type that small words cross is a choice more often than an accident.
        const display = Math.max(a.size, b.size) > innerWidth * 0.11;
        found.set(upper.el, about('TEXT_COLLISION', display ? 'warning' : 'blocker', upper.el, `${quote(ownText(upper.el))} is drawn over ${quote(ownText(lower.el))}, so neither can be read there.`, ['position', 'margin-top', 'line-height', 'z-index', 'transform']));
      }
    }
    jump(0);
    return [...found.values()];
  };

  const TARGET = 'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="link"], [role="checkbox"], [role="switch"], [role="tab"], [role="menuitem"]';
  const smallTargets = () => {
    const targets = all(TARGET).filter((el) => shown(el) && !readerOnly(el) && !el.matches(':disabled') && css(el).pointerEvents !== 'none').map((el) => {
      let { left, top, right, bottom } = el.getBoundingClientRect();
      const grow = (r) => { left = Math.min(left, r.left); top = Math.min(top, r.top); right = Math.max(right, r.right); bottom = Math.max(bottom, r.bottom); };
      const label = el.matches('input') ? el.labels?.[0] : null;
      if (label) grow(label.getBoundingClientRect());
      if (css(el).display === 'inline') for (const kid of el.children) grow(kid.getBoundingClientRect());
      // An invisible ::before or ::after often makes the touch area bigger than the drawing.
      let w = right - left; let h = bottom - top;
      for (const pseudo of ['::before', '::after']) { const c = css(el, pseudo); if (c.content !== 'none' && c.position === 'absolute' && css(el).position !== 'static') { w = Math.max(w, num(c.width)); h = Math.max(h, num(c.height)); } }
      return { el, left, top, right, bottom, w, h };
    });
    const found = [];
    for (const t of targets) {
      if (t.w >= 43.5 && t.h >= 43.5) continue;
      const parent = t.el.parentElement;
      if (t.el.matches('a') && css(t.el).display.startsWith('inline') && parent && squash(parent.textContent).length > squash(t.el.textContent).length + 8 && ownText(parent)) continue;
      const near = t.w < 24 && t.h < 24 ? targets.find((o) => o !== t && !o.el.contains(t.el) && !t.el.contains(o.el) && Math.max(o.left - t.right, t.left - o.right, 0) < 24 && Math.max(o.top - t.bottom, t.top - o.bottom, 0) < 24) : null;
      const what = `${name(t.el)}${squash(t.el.innerText) ? ` ${quote(t.el.innerText)}` : ''} is ${Math.round(t.w)} by ${Math.round(t.h)}px`;
      found.push(about('TOUCH_TARGET_TOO_SMALL', near ? 'blocker' : 'warning', t.el, near ? `${what}, with ${name(near.el)} less than 24px away: a thumb hits the wrong one.` : `${what}; a thumb needs about 44 by 44px.`, ['padding', 'display']));
    }
    return found;
  };

  /** Controls that look ready but something else gets the click. */
  const coveredControls = () => {
    const found = [];
    const seen = new Map();
    for (const el of all(TARGET)) {
      const kind = sig(el);
      if ((seen.get(kind) ?? 0) >= 4 || seen.size > 60 || !shown(el) || readerOnly(el) || el.closest('[inert], [aria-hidden="true"]') || el.matches(':disabled, [aria-disabled="true"]') || css(el).pointerEvents === 'none' || floats(el)) continue;
      seen.set(kind, (seen.get(kind) ?? 0) + 1);
      // Only the page itself is moved: scrollIntoView would also push carousels out of their first position.
      jump(el.getBoundingClientRect().top + scrollY - innerHeight / 2);
      const r = [...el.getClientRects()].find((q) => q.width > 1 && q.height > 1);
      if (!r) continue;
      const label = el.closest('label') ?? el.labels?.[0];
      const covers = [0.5, 0.25, 0.75].map((part) => {
        const [x, y] = [r.left + r.width * part, r.top + r.height / 2];
        // Part of a carousel or list that is scrolled out of its box is not covered, only out of view.
        for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { const q = p.getBoundingClientRect(); if (css(p).overflow !== 'visible' && (x < q.left || x > q.right || y < q.top || y > q.bottom)) return null; }
        const top = document.elementFromPoint(x, y);
        return !top || el.contains(top) || top.contains(el) || label?.contains(top) || floats(top) || top.closest('dialog, [role="dialog"], [aria-modal="true"]') || top.matches(OURS) ? null : top;
      });
      if (covers.every(Boolean)) found.push(about('CONTROL_COVERED', 'blocker', el, `${name(el)}${squash(el.innerText) ? ` ${quote(el.innerText)}` : ''} cannot be clicked: ${name(covers[0])} lies over it and gets the click.`, ['position', 'z-index', 'pointer-events']));
    }
    jump(0);
    return found;
  };

  const boxed = (el) => { const c = css(el); return rgba(c.backgroundColor)[3] > 0.04 || c.backgroundImage !== 'none' || c.boxShadow !== 'none' || (num(c.borderTopWidth) > 0 && num(c.borderLeftWidth) > 0 && rgba(c.borderTopColor)[3] > 0.04); };
  const finish = (texts) => {
    const found = [];
    const visible = all().filter(shown);

    const corners = new Set();
    for (const el of visible) {
      const parent = el.parentElement;
      const inner = num(css(el).borderTopLeftRadius);
      if (inner < 8 || !parent || corners.has(parent) || !boxed(el)) continue;
      const r = el.getBoundingClientRect(); const p = parent.getBoundingClientRect();
      const outer = num(css(parent).borderTopLeftRadius);
      const [top, left] = [r.top - p.top, r.left - p.left];
      if (inner >= r.height / 2 - 1 || outer < 12 || outer >= p.height / 2 - 1 || top < 4 || top > 32 || Math.abs(top - left) > 8 || !boxed(parent)) continue;
      const fits = Math.max(0, outer - Math.min(top, left));
      if (Math.abs(inner - fits) <= 4) continue;
      corners.add(parent);
      found.push(about('NON_CONCENTRIC_RADIUS', 'warning', el, `The corners do not run parallel: ${Math.round(inner)}px inside a ${Math.round(outer)}px corner with ${Math.round(Math.min(top, left))}px between them; about ${Math.round(fits)}px would fit.`, ['border-radius']));
    }

    const figures = new Map();
    for (const el of texts) {
      const t = ownText(el);
      if (el.children.length || !/^[+-]?[$€£¥]?\s?\d[\d,.]*\s?[%$€£¥]?$|^\d{1,2}:\d{2}(?::\d{2})?$/.test(t) || !/\d{2}/.test(t.replace(/\D/g, '')) || /^(?:19|20)\d\d$/.test(t)) continue;
      const c = css(el);
      if (/tabular-nums/.test(c.fontVariantNumeric) || /tnum/.test(c.fontFeatureSettings)) continue;
      ink.font = `${c.fontStyle} ${c.fontWeight} ${c.fontSize} ${c.fontFamily}`;
      // Many typefaces already draw every digit equally wide.
      if (Math.abs(ink.measureText('1111111111').width - ink.measureText('0000000000').width) < 0.5) continue;
      const home = el.closest('table, ul, ol, dl') ?? el.closest('section, article, main') ?? el.parentElement;
      figures.set(home, [...(figures.get(home) ?? []), el]);
    }
    for (const [, els] of figures) if (els.length > 1) found.push(about('MISSING_TABULAR_NUMS', 'warning', els[0], `${els.length} numbers here, such as ${quote(ownText(els[0]))}, have digits of different widths, so they do not line up.`, ['font-family', 'font-variant-numeric']));

    for (const parent of new Set(visible.map((el) => el.parentElement))) {
      if (!parent || parent.children.length < 3 || css(parent).columnCount !== 'auto') continue;
      const cards = [...parent.children].map((el) => ({ el, r: el.getBoundingClientRect() })).filter(({ el, r }) => r.width >= 120 && r.height >= 70 && squash(el.innerText).length >= 12 && boxed(el));
      const row = cards.filter(({ r }) => Math.abs(r.top - cards[0].r.top) <= 2 && Math.abs(r.width - cards[0].r.width) <= 3);
      if (row.length < 3) continue;
      const below = cards.filter(({ r }) => r.top > cards[0].r.top + 2).slice(0, row.length);
      if (below.length > 1 && below.some(({ r }) => Math.abs(r.top - below[0].r.top) > 2)) continue; // masonry
      const heights = row.map(({ r }) => r.height);
      const first = row.map(({ el, r }) => { const t = all('*').length && texts.find((x) => el.contains(x)); const l = t && lines(t)[0]; return l ? { at: l.bottom - r.top, size: css(t).fontSize } : null; });
      const starts = first.every((f) => f && f.size === first[0].size) ? first.map((f) => f.at) : [0];
      const spread = (list) => Math.round(Math.max(...list) - Math.min(...list));
      if (spread(heights) <= 2 && spread(starts) <= 2) continue;
      found.push(about('CARDS_UNEVEN', 'warning', parent, spread(heights) > 2 ? `${row.length} cards in one row differ in height by ${spread(heights)}px (${Math.round(Math.min(...heights))} to ${Math.round(Math.max(...heights))}px).` : `The text of ${row.length} cards in one row starts at different heights, up to ${spread(starts)}px apart.`, ['display', 'align-items']));
    }

    const LAYOUT = /^(?:top|left|right|bottom|width|height|max-height|max-width|margin|padding)(?:-|$)/;
    const active = new Map();
    for (const a of document.getAnimations?.() ?? []) {
      const key = a.effect?.target && a.effect.getKeyframes().flatMap(Object.keys).map((k) => k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)).find((k) => LAYOUT.test(k));
      if (key && !(a.effect.target.closest?.(OURS))) active.set(a.effect.target, key);
    }
    for (const el of visible) {
      const c = css(el);
      const times = c.transitionDuration.split(', ');
      const prop = active.get(el) ?? c.transitionProperty.split(', ').find((p, i) => LAYOUT.test(p) && num(times[i % times.length]) > 0);
      if (prop) found.push(about('LAYOUT_TRANSITION', 'warning', el, `${name(el)} animates ${prop}, which moves everything around it on each frame.`, ['transition-property', 'transition-duration']));
    }

    const heads = all('h1, h2, h3, h4, h5, h6').filter((el) => el.checkVisibility?.());
    const wrong = [];
    if (!all('main, [role="main"]').length) wrong.push('there is no main element');
    if (!heads.some((h) => h.tagName === 'H1')) wrong.push('there is no h1');
    const skip = heads.findIndex((h, i) => i && Number(h.tagName[1]) > Number(heads[i - 1].tagName[1]) + 1);
    if (skip > 0) wrong.push(`${heads[skip].tagName.toLowerCase()} ${quote(heads[skip].innerText)} follows ${heads[skip - 1].tagName.toLowerCase()}`);
    if (wrong.length) found.push(about('LANDMARKS', 'warning', (skip > 0 && heads[skip]) || heads[0] || document.querySelector('main') || document.body, `A screen reader cannot jump around well: ${wrong.join('; ')}.`));
    return found;
  };

  const LOADING = '[aria-busy="true"], [role="progressbar"]:not([aria-valuenow]), [class*="skeleton" i], [class*="spinner" i], [class*="shimmer" i], [class*="animate-pulse"], [class*="animate-spin"]';
  const loading = () => [...all(LOADING), ...all().filter((el) => { const t = ownText(el); return t.length < 50 && /^(?:loading|fetching|please wait|one moment)\b/i.test(t); })].filter(shown);
  const mainPart = () => document.querySelector('main, [role="main"]') ?? document.querySelector('#root, #app, #__next') ?? document.body;
  const filled = (el) => squash(el.innerText).length > 0 || [...el.querySelectorAll('img, svg, canvas, video, iframe, input')].some(shown);

  const hovers = () => {
    const out = [];
    const walk = (rules, above) => {
      for (const rule of rules) {
        const sel = rule.selectorText ? rule.selectorText.replaceAll('&', above ? `:is(${above})` : '*') : above;
        if (rule.style && sel && (rule.style.opacity || rule.style.visibility) && /:(?:hover|focus|checked|target|open|active)|\[(?:open|aria-|data-)/.test(sel)) {
          out.push(sel.replace(/:(?:hover|focus-within|focus-visible|focus|checked|target|open|active)(?![\w-])/g, '').replace(/\[(?:open|aria-|data-)[^\]]*\]/g, ''));
        }
        if (rule.cssRules) walk(rule.cssRules, sel);
      }
    };
    for (const sheet of document.styleSheets) { try { walk(sheet.cssRules, ''); } catch { /* another site's file */ } }
    return out;
  };
  /** Boxes that keep their text at opacity 0 although it sits in the normal flow of the page. */
  const hiddenBoxes = () => {
    const reveal = hovers();
    const found = new Set();
    for (const el of all()) {
      if (ownText(el).length < 3 || !el.checkVisibility?.() || el.closest('[aria-hidden="true"], [inert], [hidden], dialog, [role="dialog"], [role="menu"], [role="tooltip"], [role="listbox"], [role="status"], [role="alert"], [aria-live], [popover]') || readerOnly(el)) continue;
      let hider = null;
      let placed = false;
      for (let p = el; p && p !== D; p = p.parentElement) {
        const c = css(p);
        if (Number(c.opacity) < 0.05) hider = p;
        placed ||= /absolute|fixed|sticky/.test(c.position) || (c.pointerEvents === 'none' && c.opacity === '0');
      }
      const r = el.getBoundingClientRect();
      if (!hider || placed || r.width < 2 || r.height < 2 || hider.parentElement?.closest('a, button, label, summary')) continue;
      if (reveal.some((s) => { try { return hider.matches(s); } catch { return false; } })) continue;
      // Slides stacked in one grid cell wait for their turn.
      const h = hider.getBoundingClientRect();
      if ([...(hider.parentElement?.children ?? [])].some((s) => { const q = s.getBoundingClientRect(); return s !== hider && Math.min(q.right, h.right) - Math.max(q.left, h.left) > h.width / 2 && Math.min(q.bottom, h.bottom) - Math.max(q.top, h.top) > h.height / 2; })) continue;
      found.add(hider);
    }
    return found;
  };
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const jump = (y) => scrollTo({ top: y, behavior: 'instant' });
  /** Entrance animations have ended, or three seconds have passed. */
  const still = () => Promise.race([wait(3000), Promise.allSettled((document.getAnimations?.() ?? []).filter((a) => a.playState === 'running' && a.timeline === document.timeline && Number.isFinite(Number(a.effect?.getComputedTiming().endTime))).map((a) => a.finished))]);
  const clearOf = (el) => { let o = 1; for (let p = el; p; p = p.parentElement) o *= Number(css(p).opacity); return o >= 0.05; };

  window.__skimp = {
    kept, about, inkOf, path, name, quote, shown, all, still, jump, wait, overflow, mainPart, filled, loading, css, ownText, squash,
    nodes: () => document.querySelectorAll('body *').length,
    texts: () => all().filter((el) => ownText(el) && !el.matches('option, br') && shown(el)),
    audit: (phone) => {
      const texts = window.__skimp.texts();
      return [...cutText(texts), ...faintText(texts), ...collisions(texts), ...coveredControls(), ...(phone ? smallTargets() : []), ...finish(texts)];
    },
    cut: () => { const texts = window.__skimp.texts(); return [...cutText(texts), ...collisions(texts)]; },
    faint: () => faintText(window.__skimp.texts()),
    /** How light the words and the ground behind them are on average: two themes differ in at least one. */
    paint: () => {
      const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0);
      const texts = window.__skimp.texts().slice(0, 400);
      return { ink: mean(texts.map((el) => lum(rgba(css(el).color)))), ground: mean(texts.map(ground).filter(Boolean).map(lum)) };
    },
    freshGrounds: () => grounds.clear(),
    async scrollThrough(calm) {
      const waiting = hiddenBoxes();
      const drop = () => { for (const el of waiting) if (!el.isConnected || clearOf(el)) waiting.delete(el); };
      const inner = D.scrollHeight > innerHeight + 50 ? null : all().filter((el) => el.scrollHeight > el.clientHeight + 100 && el.clientHeight > innerHeight / 2 && /auto|scroll/.test(css(el).overflowY))[0];
      const to = (y) => (inner ? inner.scrollTo({ top: y, behavior: 'instant' }) : jump(y));
      const end = () => Math.min((inner ?? D).scrollHeight, innerHeight * 40);
      for (let y = 0; y < end(); y += innerHeight * 0.6) { to(y); await wait(50); drop(); }
      await still();
      const found = [];
      // Go to each one that is left and give it time: only text that never comes counts.
      for (const el of [...waiting].slice(0, 6)) {
        drop();
        if (!waiting.has(el)) continue;
        el.scrollIntoView({ block: 'center', behavior: 'instant' });
        await wait(900);
        if (clearOf(el) || !el.isConnected) continue;
        found.push(about('CONTENT_STAYS_HIDDEN', 'blocker', el, `${quote(el.innerText || el.textContent)} never becomes visible, even after scrolling to it${calm ? ', when the reader asks for less motion' : ''}.`, ['opacity', 'transform', 'transition-duration']));
      }
      to(0);
      await still();
      return found;
    },
    /** What the page is made of, for finding out whether the changed files are on it. */
    census: () => {
      const stamps = new Set(); const stacks = new Set(); const files = new Set();
      for (const el of all().slice(0, 4000)) {
        const loc = el.getAttribute('data-source-loc');
        if (loc) { stamps.add(loc.replace(/(?::\d+){1,2}$/, '')); continue; }
        const { debug, stacks: list } = debugOf(el);
        for (const d of debug) files.add(d.file);
        for (const s of list) if (stacks.size < 300) stacks.add(s.join('\n'));
      }
      return { files: [...stamps, ...files].slice(0, 200), stacks: [...stacks].map((s) => s.split('\n')), css: tried.some((s) => { try { return s !== '*' && document.querySelector(s); } catch { return false; } }) || tried.includes('*') };
    },
    outline: () => {
      const inner = (el) => { let p = el; while (p.children.length === 1 && !/^(?:SECTION|ARTICLE|NAV|HEADER|FOOTER|MAIN|H1|FORM)$/.test(p.children[0].tagName)) p = p.children[0]; return [...p.children].filter((c) => !c.matches(OURS) && c.getBoundingClientRect().height > 20); };
      const shape = (el) => {
        let row = 0;
        for (const p of [el, ...el.querySelectorAll('*')].slice(0, 200)) {
          const kids = [...p.children].map((c) => c.getBoundingClientRect()).filter((r) => r.width > innerWidth * 0.12 && r.height > 60);
          const same = kids.filter((r) => Math.abs(r.top - kids[0].top) < 8);
          if (same.length >= 2) { row = same.length; break; }
        }
        const title = el.querySelector('h1, h2, h3') ?? el;
        return row >= 3 ? `:grid-${row}` : row === 2 ? ':split' : css(title).textAlign === 'center' ? ':center' : '';
      };
      const describe = (el) => {
        const tag = el.tagName.toLowerCase();
        if (tag === 'main') return `main>${inner(el).slice(0, 12).map((c) => c.tagName.toLowerCase() + shape(c)).join('+')}`;
        return tag + (/header|footer|aside/.test(tag) && el.querySelector('nav') ? '>nav' : '') + (/section|div|article/.test(tag) ? shape(el) : '');
      };
      const marksAll = all('header, nav, main, footer, aside').filter((el) => shown(el) && !el.parentElement.closest('header, nav, main, footer, aside, section, article'));
      return (marksAll.some((el) => el.tagName === 'MAIN') ? marksAll : inner(document.body)).slice(0, 14).map(describe).join(' | ');
    },
  };
}

/* ================ data that is hostile but keeps its shape ================ */

const LONG = ' Donaudampfschifffahrtsgesellschaftskapitaensmuetze_0x9F8E7D6C5B4A3210';
const MISSING_PICTURE = '/__skimp_missing_picture__.png';
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const COUNT_KEY = /^(?:total|count|size|length|num)$|(?:_|^)(?:total|count)(?:_|$)|(?:Total|Count)$|^total(?:Count|Items|Results|Elements|Rows|Pages|_)/;
const ID_KEY = /^(?:id|_id|uuid|guid|key|slug|sku)$/i;
const PAGED_KEY = /^(?:next|cursor|nextCursor|next_cursor|nextPage|next_page|hasMore|has_more|hasNextPage|pageInfo|per_page|perPage|pageSize|page_size|limit|totalPages|total_pages)$/;
const FIXED_KEY = /(?:^|_|-)(?:id|uuid|key|slug|status|type|kind|role|currency|locale|lang|language|code|colou?r|icon|variant|state|level|priority|unit|symbol|timezone|tz|theme|href|url|uri|email|token|hash|date|time)s?$|(?:Id|Ids|Key|Slug|Status|Type|Kind|Role|Currency|Locale|Code|Colou?r|Url|At|Date|Time)$/i;
const FIXED_VALUE = /^(?:https?:|data:|blob:|mailto:|tel:|\/|\.\.?\/|#[\da-f]{3,8}$|(?:rgb|hsl|oklch|oklab|lab|lch|color|var)a?\()|^[\d\s.,:%$€£¥+/-]+[a-zA-Z]{0,3}$|^\d{4}-\d{2}-\d{2}|^[^\s@]+@[^\s@]+$/i;
const PICTURE_KEY = /avatar|image|img|photo|picture|thumb|logo|cover|poster/i;
const PICTURE_URL = /^(?:https?:\/\/|\/)[^\s]*\.(?:png|jpe?g|webp|avif|gif|svg)(?:\?.*)?$/i;

/** The same JSON with none, too long, or too many; ids, kinds, dates, numbers and addresses stay true. */
export function mutateJson(data, mode, { limit = 1200 } = {}) {
  const rows = (v) => Array.isArray(v) && v.length > 0 && v.every(isObject);
  const known = (v) => rows(v) && Object.keys(v[0]).some((k) => ID_KEY.test(k));
  // With real records in the answer, only those are multiplied: a menu with 1,200 entries is not a test.
  const has = (v, test) => test(v) || (Array.isArray(v) ? v.some((x) => has(x, test)) : isObject(v) && Object.values(v).some((x) => has(x, test)));
  const grows = has(data, known) ? known : rows;
  const words = (v, key, listed) => {
    if (PICTURE_URL.test(v) || (PICTURE_KEY.test(key) && /^(?:https?:|\/)/.test(v))) return MISSING_PICTURE;
    if (!v.trim() || FIXED_KEY.test(key) || FIXED_VALUE.test(v)) return v;
    // One lower or upper case word in a field is most likely a value the code compares with.
    return !listed && /^(?:[a-z][a-z0-9_-]*|[A-Z][A-Z0-9_]+)$/.test(v) ? v : v + LONG;
  };
  const walk = (v, key, listed) => {
    if (typeof v === 'string') return mode === 'extreme_strings' ? words(v, key, listed) : v;
    if (Array.isArray(v)) {
      if (mode === 'zero_items' && rows(v)) return [];
      if (mode === 'high_cardinality' && grows(v)) {
        return Array.from({ length: Math.max(v.length, limit) }, (_, i) => {
          const row = structuredClone(v[i % v.length]);
          if (i >= v.length) for (const k of Object.keys(row)) if (ID_KEY.test(k)) row[k] = typeof row[k] === 'number' ? 1_000_000 + i : `chaos_${i}`;
          return row;
        });
      }
      return v.map((x) => walk(x, key, true));
    }
    if (!isObject(v)) return v;
    const paged = mode === 'high_cardinality' && Object.keys(v).some((k) => PAGED_KEY.test(k));
    const lists = Object.values(v).some(rows);
    return Object.fromEntries(Object.entries(v).map(([k, x]) => {
      if (typeof x === 'number' && COUNT_KEY.test(k)) {
        if (mode === 'zero_items') return [k, 0];
        if (mode === 'high_cardinality' && lists && !paged) return [k, limit];
      }
      // A server that hands out pages never sends 1,200 rows at once.
      return [k, paged && rows(x) ? x : walk(x, k, false)];
    }));
  };
  return walk(data, '', false);
}

const DEV_TRAFFIC = /\/@(?:vite|id|fs|react-refresh)|\/__(?:vite|webpack|next|nuxt|data\.json|turbopack)|hot-update|\/_(?:next|nuxt|vercel|payload\.json|astro)\b|\/node_modules\/|[?&]_rsc=|\/\.(?:vite|well-known)\//;
const isData = (req) => /^(?:fetch|xhr)$/.test(req.resourceType()) && !DEV_TRAFFIC.test(req.url());
/** Reading through GraphQL is a POST; anything else that is not a plain read could change the user's data. */
export function mayGo(method, body) {
  if (/^(?:GET|HEAD|OPTIONS)$/.test(method)) return true;
  if (method !== 'POST' || !body) return false;
  try {
    const parsed = JSON.parse(body);
    const all = Array.isArray(parsed) ? parsed : [parsed];
    return all.length > 0 && all.every((q) => {
      const text = String(q?.query ?? '').replace(/#[^\n]*/g, '').trim();
      return /^(?:query\b|fragment\b|\{)/.test(text) && !/(?:^|\})\s*(?:mutation|subscription)\b/.test(text);
    });
  } catch { return false; }
}

/* ================ where the page is ================ */

class CannotRun extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const isLocalHost = (host) => /^(?:localhost|127\.0\.0\.1|\[::1\]|(?:[a-z0-9-]+\.)+localhost)$/i.test(host);
const samePlace = (a, b) => a.origin === b.origin || (isLocalHost(a.hostname) && isLocalHost(b.hostname) && a.port === b.port && a.protocol === b.protocol);

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg',
  '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml', '.webmanifest': 'application/manifest+json',
};

/** Reads files of `root` out loud on 127.0.0.1, so absolute paths and fetch work as they will online. */
async function serveFolder(root) {
  const server = createServer((req, res) => {
    const refuse = (status) => { res.writeHead(status, { 'content-type': 'text/plain' }); res.end(); };
    if (req.method !== 'GET' && req.method !== 'HEAD') return refuse(405);
    try {
      const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (path.split('/').some((part) => part.startsWith('.')) || path.includes('\0')) return refuse(404);
      let file = realpathSync(join(root, path));
      if (statSync(file).isDirectory()) file = realpathSync(join(file, 'index.html'));
      const inside = relative(root, file);
      if (inside.startsWith('..') || inside.split(sep).some((part) => part.startsWith('.'))) return refuse(404);
      const { size } = statSync(file);
      const type = MIME[extname(file).toLowerCase()] ?? 'application/octet-stream';
      // Chrome only moves within a video when it can ask for a part of it.
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
      const from = range ? Number(range[1]) : 0;
      const to = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      if (range && from > to) return refuse(416);
      res.writeHead(range ? 206 : 200, { 'content-type': type, 'content-length': to - from + 1, 'accept-ranges': 'bytes', 'cache-control': 'no-store', ...(range ? { 'content-range': `bytes ${from}-${to}/${size}` } : {}) });
      if (req.method === 'HEAD' || !size) return res.end();
      createReadStream(file, { start: from, end: to }).on('error', () => res.destroy()).pipe(res);
    } catch { refuse(404); }
  });
  await new Promise((done, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', done); });
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } };
}

async function findPages({ target, root, routes }) {
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(target)) {
    let base;
    try { base = new URL(target); } catch { throw new CannotRun('NOT_LOCAL', 'That is not an address.'); }
    if (!/^https?:$/.test(base.protocol) || !isLocalHost(base.hostname)) throw new CannotRun('NOT_LOCAL', `Only pages on this computer are opened, not ${base.hostname || base.protocol}.`);
    const paths = routes?.length ? routes : [base.pathname + base.search];
    const urls = paths.map((r) => new URL(r, base));
    if (urls.some((u) => u.origin !== base.origin)) throw new CannotRun('NOT_LOCAL', 'A route has to be a path on the same address, such as /pricing.');
    return { urls, paths, close() {} };
  }
  let file;
  try { file = realpathSync(resolve(root, target)); } catch { throw new CannotRun('LOAD_FAILED', `There is no file ${target}.`); }
  const path = relative(root, file).split(sep).join('/');
  if (path.startsWith('..') || !/\.html?$/i.test(path)) throw new CannotRun('NOT_LOCAL', 'The page has to be an .html file inside the project folder.');
  const site = await serveFolder(root);
  const route = `/${path.split('/').map(encodeURIComponent).join('/')}`;
  return { urls: [new URL(route, site.origin)], paths: [route], close: site.close };
}

/** Asks once without a browser: is anyone there, and does the page send its readers to another site? */
async function knock(url, ms) {
  let at = url;
  for (let i = 0; i < 6; i++) {
    let res;
    try {
      res = await fetch(at, { redirect: 'manual', headers: { accept: 'text/html' }, signal: AbortSignal.timeout(ms) });
    } catch (err) {
      if (err.name === 'TimeoutError') throw new CannotRun('TIMEOUT', `${at.origin} did not answer within ${Math.round(ms / 1000)} seconds.`);
      if (/ECONNREFUSED|ECONNRESET/.test(`${err.cause?.code} ${err.cause?.errors?.map((e) => e.code)}`)) throw new CannotRun('LOAD_FAILED', `Nothing answers at ${at.origin}. Is the project running?`);
      return; // a local certificate or name only the browser knows
    }
    await res.body?.cancel();
    const next = res.status >= 300 && res.status < 400 && res.headers.get('location');
    if (!next) return;
    at = new URL(next, at);
    if (!samePlace(at, url)) throw new CannotRun('LOAD_FAILED', `${url.pathname} sends its readers to ${at.host}, which is not opened.`);
  }
}

async function openChrome() {
  let chromium;
  try { ({ chromium } = await import('playwright-core')); } catch { throw new CannotRun('NO_BROWSER', 'The part that drives Chrome is not installed.'); }
  const ways = [
    process.env.CHROMIUM_PATH && { executablePath: process.env.CHROMIUM_PATH }, { channel: 'chrome' }, { channel: 'msedge' },
    ...['/Applications/Chromium.app/Contents/MacOS/Chromium', '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', '/usr/bin/chromium', '/usr/bin/chromium-browser', chromium.executablePath()]
      .filter((p) => p && existsSync(p)).map((executablePath) => ({ executablePath })),
  ].filter(Boolean);
  let last;
  for (const way of ways) {
    // Signals are handled below, so one Ctrl-C does not leave half a proof.
    try { return await chromium.launch({ ...way, headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false }); } catch (err) { last = err; }
  }
  throw new CannotRun('NO_BROWSER', `Google Chrome could not be started: ${String(last?.message ?? 'it is not installed').split('\n')[0]}`);
}

/* ================ one visit ================ */

const inPage = (page, fn, arg) => page.evaluate(fn, arg);

/** The page has loaded, its first requests are answered and nothing has changed for half a second. */
async function settle(page, net) {
  const until = Date.now() + 5000;
  do {
    await inPage(page, (cap) => new Promise((done) => {
      const begun = performance.now();
      let last = begun;
      const see = new MutationObserver((list) => {
        // Something that animates by itself forever must not hold up the check.
        if (list.some((m) => m.type !== 'attributes') || performance.now() - begun < 2500) last = performance.now();
      });
      see.observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'style', 'src', 'hidden'] });
      const look = setInterval(() => {
        const now = performance.now();
        if (now - last < 500 && now - begun < cap) return;
        clearInterval(look); see.disconnect(); done();
      }, 50);
    }), Math.max(500, until - Date.now()));
  } while (net.open.size && Date.now() < until);
}

/** A page in its own clean browser context that cannot write anywhere. */
async function visit(job, { viewport, mode = 'baseline', calm = false, scheme = 'light' }) {
  const { browser, url, finder, pageFile } = job;
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height }, deviceScaleFactor: viewport.phone ? 2 : 1, isMobile: Boolean(viewport.phone), hasTouch: Boolean(viewport.phone),
    serviceWorkers: 'block', acceptDownloads: false, ignoreHTTPSErrors: true, reducedMotion: calm ? 'reduce' : 'no-preference', colorScheme: scheme,
  });
  try {
    const net = { open: new Set(), blocked: 0, json: new Set(), bad: [], thrown: [], logged: [], locked: false };
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    context.on('page', (other) => { if (other !== page) void other.close().catch(() => {}); });
    page.on('dialog', (d) => void d.dismiss().catch(() => {}));
    page.on('request', (r) => { if (isData(r)) net.open.add(r); });
    const over = (r) => net.open.delete(r);
    page.on('requestfinished', over);
    page.on('requestfailed', (r) => {
      over(r);
      const why = r.failure()?.errorText ?? '';
      if (!/BLOCKED_BY_CLIENT|ERR_ABORTED/.test(why)) net.bad.push({ url: r.url(), type: r.resourceType(), why });
    });
    page.on('response', (r) => {
      const req = r.request();
      if (isData(req) && /\bjson\b/.test(r.headers()['content-type'] ?? '') && r.status() < 400) net.json.add(new URL(r.url()).pathname);
      if (r.status() >= 400 && !(req.isNavigationRequest() && req.frame() === page.mainFrame())) net.bad.push({ url: r.url(), type: req.resourceType(), why: String(r.status()) });
    });
    page.on('pageerror', (e) => net.thrown.push({ message: String(e?.message ?? e), stack: String(e?.stack ?? '') }));
    page.on('console', (m) => { if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) net.logged.push({ message: m.text(), at: m.location() }); });

    await context.route('**/*', async (route) => {
      const req = route.request();
      try {
        const at = new URL(req.url());
        if (!mayGo(req.method(), req.postData())) { net.blocked++; return await route.abort('blockedbyclient'); }
        if (req.isNavigationRequest() && req.frame() === page.mainFrame() && (net.locked || !samePlace(at, url))) return await route.abort('blockedbyclient');
        if (at.pathname === MISSING_PICTURE) return await route.fulfill({ status: 404, body: '' });
        if (mode === 'baseline' || !isData(req)) return await route.continue();
        if (mode === 'network_jitter_500') {
          if (!job.json.has(at.pathname)) return await route.continue();
          await new Promise((done) => setTimeout(done, 250));
          return await route.fulfill({
            status: 500, contentType: 'application/json', body: '{"error":"Internal Server Error"}',
            headers: { 'access-control-allow-origin': (await req.headerValue('origin')) ?? '*', 'access-control-allow-credentials': 'true' },
          });
        }
        const response = await route.fetch();
        if (!/\bjson\b/.test(response.headers()['content-type'] ?? '')) return await route.fulfill({ response });
        const asked = [...at.searchParams].find(([k]) => /^(?:limit|per_?page|page_?size|first|take|count)$/i.test(k))?.[1];
        return await route.fulfill({ response, json: mutateJson(await response.json(), mode, Number(asked) > 0 ? { limit: Number(asked) } : {}) });
      } catch { await route.abort().catch(() => {}); }
    });
    await page.addInitScript(watchPage, { mode, motion: calm });

    let status = 0;
    try {
      status = (await page.goto(url.href, { waitUntil: 'load', timeout: Math.max(1000, Math.min(30_000, job.left())) }))?.status() ?? 0;
    } catch (err) {
      // A picture that never arrives keeps the load event away, but the page itself is there.
      if (!/Timeout/.test(err.message) || !(await inPage(page, () => document.body?.children.length ?? 0).catch(() => 0))) throw err;
    }
    await settle(page, net);
    await inPage(page, pageTools, { selectors: finder.selectors, page: pageFile });
    return { page, context, net, status, viewport, mode };
  } catch (err) {
    await context.close().catch(() => {});
    throw err;
  }
}

/** The error in Vite's answer for a script it cannot build. Its error screen goes only to the first browser that connects, so it is not enough. */
async function buildError(net, url) {
  const script = net.bad.find((b) => b.type === 'script' && b.why === '500' && new URL(b.url).origin === url.origin);
  if (!script) return null;
  try {
    const body = await (await fetch(script.url, { signal: AbortSignal.timeout(5000) })).text();
    const { message, id, loc } = JSON.parse(/^\s*const error = (\{.*\});?\s*$/m.exec(body)[1]);
    return { what: message, file: loc?.file ? `${loc.file}:${loc.line}:${loc.column + 1}` : id ?? '' };
  } catch { return null; }
}

/** The error screen of Vite or Next, or a page with nothing on it. */
async function brokenPage({ page, net, status, viewport, mode }, url) {
  const seen = await inPage(page, () => {
    const vite = document.querySelector('vite-error-overlay')?.shadowRoot;
    const next = document.querySelector('nextjs-portal')?.shadowRoot;
    const text = (root, sel) => [...(root?.querySelectorAll(sel) ?? [])].map((e) => e.textContent.trim()).find(Boolean) ?? '';
    const dialog = next?.querySelector('[data-nextjs-dialog]');
    const build = vite ? { what: text(vite, '.message-body') || text(vite, '.message'), file: text(vite, '.file') }
      : dialog ? { what: text(next, '#nextjs__container_errors_desc, [data-nextjs-dialog-header] p') || text(next, '[data-nextjs-dialog-header]'), file: text(next, '[data-nextjs-codeframe]') } : null;
    return { build, filled: window.__skimp.filled(document.body), said: window.__skimp.quote(document.body.innerText) };
  });
  const at = { viewport: viewport.name, chaosMode: mode };
  const build = await buildError(net, url) ?? seen.build;
  if (build) {
    // esbuild opens with "Transform failed with 1 error:" and says what is wrong on the next line, after the path.
    const what = build.what.split('\n').map((l) => l.trim().replace(/^.*:\d+:\d+: (?:ERROR: )?/, '')).find((l) => l && !/^(?:Transform|Build) failed with/.test(l)) ?? 'an error';
    const place = /^(.+\.\w+):(\d+):(\d+)$/.exec(build.file) ?? /((?:[\w@.()[\]-]*\/)*[\w@.()[\]-]+\.(?:[jt]sx?|mjs|vue|svelte|astro|s?css|html))(?::(\d+)(?::(\d+))?|\s*\((\d+):(\d+)\))?/.exec(build.file);
    return { ...at, ruleId: 'BUILD_ERROR_OVERLAY', severity: 'blocker', message: `The page shows a build error instead of its content: "${what.replace(/"/g, "'").slice(0, 160)}"${place ? ` in ${place[1].split('/').slice(-3).join('/')}` : ''}.`, _file: place && [place[1], Number(place[2] ?? place[4] ?? 1), Number(place[3] ?? place[5] ?? 1)] };
  }
  if (status >= 400) return { ...at, ruleId: 'PAGE_DID_NOT_LOAD', severity: 'blocker', message: `The page answered with error ${status}; the reader sees ${seen.said === '""' ? 'nothing' : seen.said}.` };
  if (!seen.filled) return { ...at, ruleId: 'PAGE_DID_NOT_LOAD', severity: 'blocker', message: 'The page loaded but shows nothing: no text and no picture.' };
  return null;
}

/** What went wrong while loading, without what this check itself blocked. */
function loadProblems({ net }, url) {
  const found = [];
  const add = (severity, message, evidence, frames = []) => found.push({ ruleId: 'CONSOLE_OR_ASSET_ERROR', severity, message, _evidence: evidence, _frames: frames, _sig: message });
  const cut = (s) => { const t = String(s).replace(/\s+/g, ' ').trim().replace(/"/g, "'"); return `"${t.length > 160 ? `${t.slice(0, 157)}...` : t}"`; };
  const ours = (s) => net.blocked > 0 && /failed to fetch|networkerror|network error|load failed|axioserror|ERR_BLOCKED/i.test(s);
  const frames = (stack) => [...stack.matchAll(/((?:https?|webpack-internal|file|about):[^\s]+:\d+:\d+)/g)].map((m) => m[1]);
  for (const e of net.thrown) if (!ours(e.message)) add('blocker', `The page's script stops with an error: ${cut(e.message)}.`, `${e.message}\n${e.stack}`, frames(e.stack));
  for (const e of net.logged) if (!ours(e.message) && !net.thrown.some((t) => e.message.includes(t.message))) add('warning', `The page logs an error: ${cut(e.message)}.`, `${e.message}\n${e.at?.url}`, e.at?.url ? [`${e.at.url}:${(e.at.lineNumber ?? 0) + 1}:${(e.at.columnNumber ?? 0) + 1}`] : []);
  for (const b of net.bad) {
    if (/favicon|apple-touch-icon|\.map$/.test(b.url) || DEV_TRAFFIC.test(b.url) && !/\/_next\/static/.test(b.url)) continue;
    const at = new URL(b.url);
    const what = { script: 'script', stylesheet: 'style file', font: 'font', image: 'picture', media: 'video or sound' }[b.type];
    const why = /^\d+$/.test(b.why) ? `error ${b.why}` : b.why.replace(/^net::/, '');
    const local = at.origin === url.origin;
    if (what && local) add('blocker', `The ${what} ${cut(at.pathname)} is missing (${why}).`, b.url);
    else if (/fetch|xhr/.test(b.type)) add('warning', `A request to ${cut(local ? at.pathname : at.host + at.pathname)} failed (${why}).`, b.url);
  }
  return found;
}

/** Interactive elements a screen reader has no name for, traced back to the element. */
async function namelessControls(page, cdp) {
  const ROLES = new Set(['button', 'link', 'textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'switch', 'slider', 'tab', 'menuitem']);
  const { nodes } = await cdp.send('Accessibility.getFullAXTree');
  const found = [];
  for (const node of nodes) {
    const role = String(node.role?.value ?? '');
    if (node.ignored || !ROLES.has(role) || String(node.name?.value ?? '').trim() || !node.backendDOMNodeId || found.length >= 24) continue;
    try {
      const { object } = await cdp.send('DOM.resolveNode', { backendNodeId: node.backendDOMNodeId });
      const { result } = await cdp.send('Runtime.callFunctionOn', {
        objectId: object.objectId, returnByValue: true, arguments: [{ value: role }],
        functionDeclaration: `function (role) {
          if (this.nodeType !== 1 || this.getRootNode() !== document) return null;
          const t = window.__skimp;
          return t.about('AX_MISSING_NAME', 'blocker', this, t.name(this) + ' is announced only as "' + role + '": it has no name a screen reader could say.');
        }`,
      });
      if (result.value) found.push(result.value);
    } catch { /* the element is gone */ }
  }
  return found;
}

/** As far down as the page is scrolled through; if the time ends first, the pass is named as unfinished. */
const MAX_SCREENS = 40;

/**
 * Texts on pictures and gradients. All that are on the screen are painted in one loud colour, then in another, then not at all:
 * where the first two shots differ are the letters, and the third shows exactly what lies behind them.
 */
async function judgePictures(job, page, suspects) {
  const look = (list) => inPage(page, (items) => {
    const t = window.__skimp;
    const v = window.visualViewport;
    return items.map(([i, ink]) => {
      const el = t.kept[i];
      const text = [...el.childNodes].find((n) => n.nodeType === 3 && n.nodeValue.trim());
      // Some pages change colour as they scroll: a colour from before says nothing about the pixels of now.
      if (!el.isConnected || !text || !t.inkOf(el).every((c, k) => Math.abs(c - ink[k]) < (k === 3 ? 0.03 : 4))) return null;
      const range = document.createRange();
      range.selectNodeContents(text);
      const r = range.getClientRects()[0];
      const box = r && { x: (r.left - v.offsetLeft) / v.width, y: (r.top - v.offsetTop) / v.height, w: r.width / v.width, h: r.height / v.height };
      return box && box.x < 1 && box.x + box.w > 0 && box.y >= 0 && box.y + box.h <= 1 ? box : null;
    });
  }, list.map((s) => [s._el, s._ink]));
  /** For each text the share of its letters that is too faint and a typical bad spot; null when it cannot be seen. */
  const measure = async (list) => {
    const boxes = await look(list);
    const shots = [];
    try {
      for (const fill of ['#ff00ff', '#00ff00', 'transparent']) {
        await inPage(page, ([ids, c]) => {
          window.__skimpWas ??= ids.map((i) => [window.__skimp.kept[i], window.__skimp.kept[i].getAttribute('style')]);
          for (const [{ style }] of window.__skimpWas) { style.setProperty('transition', 'none', 'important'); style.setProperty('-webkit-text-fill-color', c, 'important'); }
        }, [list.map((s) => s._el), fill]);
        shots.push(`data:image/png;base64,${(await page.screenshot()).toString('base64')}`);
      }
    } finally {
      await inPage(page, () => { for (const [el, was] of window.__skimpWas ?? []) if (was === null) el.removeAttribute('style'); else el.setAttribute('style', was); delete window.__skimpWas; });
    }
    return job.helper.evaluate(async ({ shots, texts }) => {
      const [loud, other, bare] = await Promise.all(shots.map(async (data) => {
        const img = await createImageBitmap(await (await fetch(data)).blob());
        const ctx = new OffscreenCanvas(img.width, img.height).getContext('2d');
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, img.width, img.height);
      }));
      const f = (x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
      const lum = (c) => 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
      return texts.map(({ box, ink, need }) => {
        if (!box) return null;
        const behind = [];
        const clamp = (n, max) => Math.min(max, Math.max(0, Math.round(n)));
        for (let y = clamp(box.y * bare.height, bare.height); y < clamp((box.y + box.h) * bare.height, bare.height); y++) {
          for (let x = clamp(box.x * bare.width, bare.width); x < clamp((box.x + box.w) * bare.width, bare.width); x++) {
            const i = (y * bare.width + x) * 4;
            // Only the letters change from magenta to green; a film running behind them does not.
            if (loud.data[i] - other.data[i] < 90 || other.data[i + 1] - loud.data[i + 1] < 90) continue;
            const back = [bare.data[i], bare.data[i + 1], bare.data[i + 2]];
            const [a, b] = [lum(back.map((v, k) => ink[k] * ink[3] + v * (1 - ink[3]))), lum(back)];
            behind.push({ back, has: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) });
          }
        }
        if (behind.length < 12) return null;
        behind.sort((a, b) => a.has - b.has);
        return { share: behind.filter((p) => p.has < need).length / behind.length, worst: behind[Math.floor(behind.length / 10)] };
      });
    }, { shots, texts: list.map((s, i) => ({ box: boxes[i], ink: s._ink, need: s._need })) });
  };

  const hex = (c) => `#${c.slice(0, 3).map((n) => Math.round(n).toString(16).padStart(2, '0')).join('')}`;
  const bad = (m) => m && m.share >= 1 / 3;
  const found = new Map();
  let left = suspects;
  for (let screen = 0; left.length && screen < MAX_SCREENS; screen++) {
    await inPage(page, async (i) => { const t = window.__skimp; t.kept[i].scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); await t.wait(60); await t.still(); }, left[0]._el);
    const boxes = await look(left);
    const here = left.filter((_, i) => boxes[i]);
    left = left.filter((_, i) => i && !boxes[i]);
    if (!here.length) continue;
    const first = await measure(here);
    const faint = here.filter((_, i) => bad(first[i]));
    if (!faint.length) continue;
    // Something may be moving behind them: only what is still unreadable a moment later counts.
    await page.waitForTimeout(300);
    for (const [i, m] of (await measure(faint)).entries()) {
      if (!bad(m)) continue;
      const s = faint[i];
      const kind = `${s._sig}|${s._ink}`;
      if (found.has(kind)) { const same = found.get(kind); same._more = (same._more ?? 0) + 1; continue; }
      found.set(kind, { ...s, message: `${s.message} is hard to read on the picture or gradient behind it: ${hex(s._ink)} on ${hex(m.worst.back)} has a contrast of ${(Math.floor(m.worst.has * 100) / 100).toFixed(2)}, and ${Math.round(m.share * 100)}% of its letters are below the ${s._need} that text this size needs.` });
    }
  }
  return [...found.values()];
}

/** Looks at the real pixels behind each suspect; the computed colour alone is never enough to report one. */
async function confirmContrast(job, page, suspects) {
  const lum = (c) => { const f = (x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const hex = (c) => `#${c.slice(0, 3).map((n) => Math.round(n).toString(16).padStart(2, '0')).join('')}`;
  const found = [];
  const looks = new Map();
  const pictures = [];
  for (const s of suspects) {
    if (!s._back) { pictures.push(s); continue; }
    const look = `${s._sig}|${s._ink}|${s._back.map(Math.round)}`;
    if (looks.has(look)) { const first = looks.get(look); if (first) first._more = (first._more ?? 0) + 1; continue; }
    if (looks.size >= 16) continue;
    looks.set(look, null);
    const clip = await inPage(page, async ([i, wide]) => {
      const t = window.__skimp;
      const el = t.kept[i];
      el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      await t.wait(60);
      await t.still();
      const range = document.createRange();
      range.selectNodeContents([...el.childNodes].find((n) => n.nodeType === 3 && n.nodeValue.trim()) ?? el);
      const r = range.getClientRects()[0];
      if (!r) return null;
      const x = Math.max(0, r.left - 3); const y = Math.max(0, r.top - 1);
      const [width, height] = [Math.min(innerWidth, wide, r.right + 3) - x, Math.min(innerHeight, r.bottom + 1) - y];
      return width > 3 && height > 3 ? { x, y, width, height } : null;
    }, [s._el, page.viewportSize().width]);
    if (!clip) continue;
    const shot = await page.screenshot({ clip }).catch(() => null);
    // On a phone that zoomed out to a wide page the spot can lie outside; the whole screen always works.
    if (!shot) { pictures.push(s); continue; }
    const back = await job.helper.evaluate(async (data) => {
      const img = await createImageBitmap(await (await fetch(data)).blob());
      const ctx = new OffscreenCanvas(img.width, img.height).getContext('2d');
      ctx.drawImage(img, 0, 0);
      const px = ctx.getImageData(0, 0, img.width, img.height).data;
      const seen = new Map();
      for (let i = 0; i < px.length; i += 4) { const k = (px[i] << 16) | (px[i + 1] << 8) | px[i + 2]; seen.set(k, (seen.get(k) ?? 0) + 1); }
      const [k, n] = [...seen].sort((a, b) => b[1] - a[1])[0];
      return { rgb: [k >> 16, (k >> 8) & 255, k & 255], share: n / (px.length / 4) };
    }, `data:image/png;base64,${shot.toString('base64')}`);
    if (back.share < 0.3 || back.rgb.some((v, i) => Math.abs(v - s._back[i]) > 6)) { pictures.push(s); continue; }
    const ink = back.rgb.map((v, i) => s._ink[i] * s._ink[3] + v * (1 - s._ink[3]));
    const [a, b] = [lum(ink), lum(back.rgb)];
    const has = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    if (has >= s._need) continue;
    const finding = { ...s, message: `${s.message} is hard to read: ${hex(ink)} on ${hex(back.rgb)} has a contrast of ${(Math.floor(has * 100) / 100).toFixed(2)}, and text this size needs ${s._need}.` };
    looks.set(look, finding);
    found.push(finding);
  }
  found.push(...await judgePictures(job, page, pictures));
  await inPage(page, () => window.__skimp.jump(0));
  return found;
}

const jpeg = (page, options = {}) => page.screenshot({ type: 'jpeg', quality: 85, ...options });
async function photograph(page, viewport, file) {
  const height = await inPage(page, () => Math.max(document.documentElement.scrollHeight, innerHeight));
  const clip = { x: 0, y: 0, width: viewport.width, height: Math.min(height, MAX_SHOT) };
  // Two pixels per point keep phone text readable, unless that makes the picture too tall.
  await jpeg(page, { path: file, fullPage: true, clip, scale: clip.height * 2 > MAX_SHOT ? 'css' : 'device', timeout: 20_000 });
  return file;
}

/* ================ keyboard, dialogs and the sheet of states ================ */

async function tryKeyboard(page, frame) {
  const found = [];
  const where = () => inPage(page, () => {
    const t = window.__skimp;
    const el = document.activeElement;
    if (!el || el === document.body || el === document.documentElement) return null;
    const last = window.__skimpFocus ?? {};
    const r = el.getBoundingClientRect();
    const label = el.matches('input') && el.labels?.[0]?.getBoundingClientRect();
    const b = label ? { left: Math.min(r.left, label.left), top: Math.min(r.top, label.top), right: Math.max(r.right, label.right), bottom: Math.max(r.bottom, label.bottom) } : r;
    let pinned = false;
    for (let p = el; p; p = p.parentElement) pinned ||= /fixed|sticky/.test(getComputedStyle(p).position);
    const now = { el, left: r.left + scrollX, top: r.top + scrollY, pinned, loc: el.closest('[data-source-loc]')?.getAttribute('data-source-loc') };
    window.__skimpFocus = now;
    window.__skimpStops ??= [];
    const again = window.__skimpStops.includes(el);
    window.__skimpStops.push(el);
    const x = Math.max(0, b.left - 16); const y = Math.max(0, b.top - 16);
    const clip = { x, y, width: Math.min(innerWidth, b.right + 16) - x, height: Math.min(innerHeight, b.bottom + 16) - y };
    return {
      same: last.el === el, again, clip: r.width > 1 && r.height > 1 && clip.width > 1 && clip.height > 1 ? clip : null,
      // The caret already shows where typing goes, and some elements have stops of their own inside.
      typing: el.matches('textarea, select, [contenteditable]:not([contenteditable="false"]), input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="range"])'),
      nested: Boolean(el.shadowRoot) || el.tagName.includes('-') || el.matches('iframe, video, audio, embed, object, input[type="date"], input[type="time"], input[type="datetime-local"], input[type="month"], input[type="week"]'),
      dialog: Boolean(el.closest('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]')) || t.all('dialog[open], [aria-modal="true"]').some(t.shown),
      up: last.el && !last.pinned && !pinned && now.top < last.top - 96 && now.left <= last.left + 8 && !again ? Math.round(last.top - now.top) : 0,
      others: t.all('a[href], button, input, select, textarea, [tabindex]').filter((o) => o !== el && o.tabIndex >= 0 && !o.disabled && t.shown(o)).length,
      sig: `${el.tagName}.${el.className}`,
    };
  });
  const about = (rule, severity, message, styles = []) => inPage(page, ([r, s, m, c]) => window.__skimp.about(r, s, document.activeElement, m.replace('{it}', `${window.__skimp.name(document.activeElement)}${document.activeElement.innerText ? ` ${window.__skimp.quote(document.activeElement.innerText)}` : ''}`), c), [rule, severity, message, styles]);

  let stuck = 0;
  let checked = 0;
  let framed = false;
  let turned = false;
  const looks = new Set();
  for (let step = 0; step < 30; step++) {
    await page.keyboard.press('Tab');
    const at = await where();
    if (!at) break;
    stuck = at.same ? stuck + 1 : 0;
    if (stuck >= 2) {
      if (at.others && !at.dialog && !at.nested && !at.typing) found.push(await about('FOCUS_TRAP', 'blocker', `Tab does not get past {it}: focus stays there, and the other controls (${at.others}) cannot be reached.`));
      break;
    }
    if (at.again && !at.same) break;
    if (at.up && !turned) {
      turned = true;
      found.push(await about('FOCUS_ORDER_INVERSION', 'warning', `Tab jumps ${at.up}px back up to {it}, against the reading order.`));
    }
    if (!at.clip || at.nested) continue;
    if (!framed && !at.typing) { framed = true; await frame('Keyboard focus'); }
    if (at.typing || looks.has(at.sig) || checked >= 8) continue;
    looks.add(at.sig);
    checked++;
    const shot = (clip) => page.screenshot({ ...(clip ? { clip } : {}), animations: 'disabled', caret: 'initial' });
    const differs = async (clip) => {
      await inPage(page, () => window.__skimpFocus.el.focus({ preventScroll: true, focusVisible: true }));
      const on = await shot(clip);
      await inPage(page, () => document.activeElement?.blur());
      return !on.equals(await shot(clip));
    };
    // The mark may sit further out, on the card around a link, so the whole screen decides.
    if (!(await differs(at.clip)) && !(await differs(null))) {
      await inPage(page, () => window.__skimpFocus.el.focus({ preventScroll: true, focusVisible: true }));
      found.push(await about('FOCUS_INVISIBLE', 'blocker', '{it} looks exactly the same with and without keyboard focus, so a keyboard user cannot see where they are.', ['outline-style', 'outline-width', 'box-shadow']));
    }
    await inPage(page, () => window.__skimpFocus.el.focus({ preventScroll: true }));
  }
  await inPage(page, () => { document.activeElement?.blur?.(); window.__skimp.jump(0); });
  return found;
}

async function tryDialogs(page, frame) {
  const found = [];
  const open = () => inPage(page, () => {
    const t = window.__skimp;
    const OPEN = 'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"], [role="menu"], [role="listbox"], [popover]:popover-open';
    const now = t.all(OPEN).filter((el) => t.shown(el) && el.getAttribute('aria-hidden') !== 'true');
    const fresh = now.filter((el) => !(window.__skimpOpen ?? []).includes(el));
    const top = fresh.find((el) => el.matches('dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"]')) ?? fresh[0];
    window.__skimpTop = top ?? window.__skimpTop;
    return top ? { dialog: top.matches('dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"]') } : null;
  });
  const count = await inPage(page, () => {
    const t = window.__skimp;
    window.__skimpOpen = t.all('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"], [role="menu"], [role="listbox"]').filter(t.shown);
    const rank = (el) => (el.getAttribute('aria-haspopup') === 'dialog' ? 0 : el.hasAttribute('aria-haspopup') ? 1 : el.matches('summary') ? 3 : 2);
    const seen = new Set();
    window.__skimpDoors = t.all('[aria-haspopup]:not([aria-haspopup="false"]), [aria-expanded="false"], summary')
      // Nothing that could send a form or leave the page.
      .filter((el) => t.shown(el) && !el.matches('a[href]:not([href^="#"]), :disabled, [aria-disabled="true"], input, [type="submit"][form]') && !(el.type === 'submit' && el.form) && !(el.type === 'reset' && el.form))
      .sort((a, b) => rank(a) - rank(b)).filter((el) => { const k = `${el.tagName}.${el.className}`; return !seen.has(k) && seen.add(k); }).slice(0, 2);
    return window.__skimpDoors.length;
  });
  let framed = false;
  for (let i = 0; i < count; i++) {
    const before = await inPage(page, (n) => {
      const el = window.__skimpDoors[n];
      if (!el.isConnected || !window.__skimp.shown(el)) return false;
      el.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      el.focus({ preventScroll: true });
      if (document.activeElement !== el) el.click();
      return document.activeElement === el ? 'key' : 'click';
    }, i);
    if (!before) continue;
    if (before === 'key') await page.keyboard.press('Enter');
    await page.waitForTimeout(450);
    const top = await open();
    if (!framed && (top || i === count - 1)) { framed = true; await frame(top?.dialog ? 'Dialog open' : 'Menu open'); }
    if (!top) continue;
    await page.keyboard.press('Escape');
    // Closing may be animated.
    const closed = await page.waitForFunction(() => !window.__skimpTop.isConnected || !window.__skimp.shown(window.__skimpTop) || window.__skimpTop.getAttribute('aria-hidden') === 'true' || window.__skimpTop.closest('[inert]'), null, { timeout: 1500, polling: 100 }).then(() => true, () => false);
    if (!closed) {
      if (top.dialog) found.push(await inPage(page, () => { const t = window.__skimp; const el = window.__skimpTop; return t.about('DIALOG_ESCAPE_TRAP', 'blocker', el, `The dialog ${t.quote(el.getAttribute('aria-label') || el.querySelector('h1, h2, h3')?.innerText || el.innerText)} stays open when Escape is pressed.`); }));
      break; // whatever is behind it cannot be tried
    }
    const lost = await inPage(page, (n) => {
      const t = window.__skimp; const el = window.__skimpDoors[n]; const at = document.activeElement;
      return el.isConnected && at !== el && !el.contains(at) ? t.about('FOCUS_NOT_RESTORED', 'warning', el, `After closing what ${t.name(el)}${el.innerText ? ` ${t.quote(el.innerText)}` : ''} opened, focus is on ${at && at !== document.body ? t.name(at) : 'nothing'} and not back on it.`) : null;
    }, i);
    if (lost) found.push(lost);
  }
  return found;
}

async function interact(job, page) {
  const frames = [];
  const frame = async (label) => { frames.push({ label, src: `data:image/jpeg;base64,${(await jpeg(page, { quality: 80 })).toString('base64')}` }); };
  const button = await inPage(page, () => {
    const t = window.__skimp;
    t.jump(0);
    const area = (r) => r.width * r.height;
    const el = t.all('button, a[href], [role="button"]').filter((b) => { const r = b.getBoundingClientRect(); const c = getComputedStyle(b); return t.shown(b) && r.top >= 0 && r.bottom < innerHeight && r.width < 480 && (c.backgroundImage !== 'none' || !/, 0\)$|transparent/.test(c.backgroundColor)); }).sort((a, b) => area(b.getBoundingClientRect()) - area(a.getBoundingClientRect()))[0];
    const r = el?.getBoundingClientRect();
    return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
  });
  if (button) {
    await page.mouse.move(button.x, button.y);
    await page.waitForTimeout(250);
    await frame('Pointer on the main button');
    await page.mouse.move(0, 0);
  }
  const found = [...await tryKeyboard(page, frame), ...await tryDialogs(page, frame)];
  for (const [part, label] of [[0.5, 'Scrolled halfway'], [1, 'Scrolled to the end']]) {
    await inPage(page, async (p) => { window.__skimp.jump((document.documentElement.scrollHeight - innerHeight) * p); await window.__skimp.wait(250); await window.__skimp.still(); }, part);
    await frame(label);
  }
  await job.helper.evaluate(async (list) => {
    document.body.innerHTML = '';
    document.body.style.cssText = 'margin:0;padding:16px;background:#222;display:grid;grid-template-columns:repeat(2,720px);gap:16px;width:max-content;font:16px system-ui;color:#fff';
    for (const f of list) {
      const box = document.createElement('figure');
      box.style.margin = '0';
      const img = new Image(720);
      img.src = f.src;
      box.append(Object.assign(document.createElement('figcaption'), { textContent: f.label, style: 'padding:0 0 6px' }), img);
      document.body.append(box);
      await img.decode();
    }
  }, frames);
  const file = join(job.out, 'states.jpg');
  await jpeg(job.helper.locator('body'), { path: file });
  job.shots.states ??= file;
  return found;
}

/* ================ the passes ================ */

/** Fills in where each finding was written and whether this turn wrote it, while the page can still be asked. */
async function trace(job, findings) {
  for (const f of findings) {
    if ('mine' in f) continue;
    const { finder } = job;
    const at = f._file ? await finder.locate({ debug: [{ file: f._file[0], line: f._file[1], col: f._file[2] }] })
      : f._hint ? await finder.locate(f._hint) : f._frames?.length ? await finder.firstFrame(f._frames) : null;
    if (at) f.sourceLoc = `${at.file}:${at.line}:${at.col}`;
    f.mine = /^(?:PAGE_DID_NOT_LOAD|BUILD_ERROR_OVERLAY)$/.test(f.ruleId) ? true
      : f._hint ? await finder.mine(f._hint, at)
        : f._evidence !== undefined ? finder.names(f._evidence) || Boolean(at && finder.isChanged(at.file)) : await finder.mine(null, null);
  }
  return findings;
}

/** Layout shift of a second, quiet visit: a busy machine can shift a page once, a broken page shifts every time. */
async function shiftAgain(job, viewport) {
  const v = await visit(job, { viewport });
  try { return await inPage(v.page, () => window.__skimpSeen.cls); } finally { await v.context.close().catch(() => {}); }
}

async function baseline(job, key) {
  const viewport = VIEWPORTS[key];
  const found = [];
  // Kept before the visit, so the large screen comes first however fast the others are.
  job.found.push(found);
  const v = await visit(job, { viewport });
  const { page, net } = v;
  const desk = key === 'desktop';
  const add = async (list) => { found.push(...await trace(job, list.filter(Boolean).map((f) => ({ viewport: viewport.name, chaosMode: 'baseline', ...f })))); };
  try {
    const cdp = await job.watchScripts(v);
    const broken = await brokenPage(v, job.url);
    for (const path of net.json) job.json.add(path);
    if (await inPage(page, () => window.__skimpSeen.fixtures)) job.fixtures = true;
    if (broken) {
      job.broken = true;
      await add([broken, ...(broken.ruleId === 'BUILD_ERROR_OVERLAY' ? [] : loadProblems(v, job.url).filter((f) => f.severity === 'blocker'))]);
      return;
    }
    const shift = await inPage(page, () => {
      const { cls, worst } = window.__skimpSeen;
      const t = window.__skimp;
      const el = worst?.node?.isConnected ? worst.node : t.mainPart();
      return { cls, finding: cls > 0.01 ? t.about('CLS_BUDGET_EXCEEDED', 'blocker', el, worst ? `${t.name(el)}${t.ownText(el) ? ` ${t.quote(t.ownText(el))}` : ''} jumps by ${worst.px}px` : 'The page jumps') : null };
    });
    let { cls } = shift;
    if (shift.finding) {
      cls = Math.min(cls, await shiftAgain(job, viewport).catch(() => cls));
      if (cls > 0.01) await add([{ ...shift.finding, message: `${shift.finding.message} while the page loads. The layout shift is ${cls.toFixed(3)}; 0.01 is the limit.` }]);
    }
    job.maxCls = Math.max(job.maxCls, cls);

    // Before any scrolling: some pages change colour with it, and that is not a theme.
    const paint = await inPage(page, async () => { await window.__skimp.still(); return window.__skimp.paint(); });
    await add(await inPage(page, () => window.__skimp.scrollThrough(false)));
    await settle(page, net);
    const state = await inPage(page, () => { const t = window.__skimp; return { nodes: t.nodes(), loading: t.loading().length, filled: t.filled(t.mainPart()), main: t.about('', 'blocker', t.mainPart(), '')._hint }; });
    job.base[key] = { ...state, paint };
    if (desk) job.nodes = Math.max(job.nodes, state.nodes);

    const measured = await inPage(page, (phone) => { const t = window.__skimp; return [t.overflow(), ...t.audit(phone)].filter(Boolean); }, Boolean(viewport.phone));
    await add(measured.filter((f) => f.ruleId !== 'LOW_CONTRAST'));
    await add(await namelessControls(page, cdp));
    const pictures = await inPage(page, () => {
      const t = window.__skimp;
      return [...document.images].filter((i) => i.complete && !i.naturalWidth && i.getAttribute('src') && t.shown(i)).slice(0, 12).map((i) => t.about('CONSOLE_OR_ASSET_ERROR', 'blocker', i, `The picture ${t.quote(i.currentSrc.startsWith('data:') ? 'in the page' : i.getAttribute('src'))} does not show: the reader sees a broken image.`, [], { _src: i.currentSrc }));
    });
    // No connection to the outside is this computer's problem, not the page's.
    const offline = new Set(net.bad.filter((b) => /INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|NETWORK_CHANGED|TIMED_OUT|PROXY/.test(b.why)).map((b) => b.url));
    const broke = pictures.filter((p) => !offline.has(p._src));
    await add([...broke, ...loadProblems(v, job.url).filter((f) => !broke.some((p) => f._evidence === p._src))]);
    await add(await confirmContrast(job, page, measured.filter((f) => f.ruleId === 'LOW_CONTRAST')));

    if (key !== 'tablet' && !job.shots[key]) job.shots[key] = await photograph(page, viewport, join(job.out, `${key}.jpg`));
    if (!desk) return;

    const { census, outline } = await inPage(page, () => ({ census: window.__skimp.census(), outline: window.__skimp.outline() }));
    job.fingerprint ||= outline;
    await job.countSources(census);
    for (const width of SWEEP) {
      await page.setViewportSize({ width, height: viewport.height });
      await page.waitForTimeout(140);
      await add([await inPage(page, () => window.__skimp.overflow())].filter(Boolean).map((f) => ({ ...f, viewport: `width-${width}` })));
    }
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.waitForTimeout(150);
    net.locked = true;
    await add(await interact(job, page));
  } finally {
    await v.context.close().catch(() => {});
  }
}

async function chaos(job, key, mode) {
  const viewport = VIEWPORTS[key];
  const base = job.base[key];
  const found = [];
  job.found.push(found);
  const v = await visit(job, { viewport, mode });
  const { page } = v;
  try {
    await job.watchScripts(v);
    // Many data libraries try a failed request three times over about seven seconds before they give up.
    if (mode === 'network_jitter_500' && !base?.loading) await page.waitForFunction(() => !window.__skimp.loading().length, null, { timeout: 9000, polling: 200 }).catch(() => {});
    const list = await inPage(page, ({ mode, base, words }) => {
      const t = window.__skimp;
      const out = [];
      const main = t.mainPart();
      if (base?.filled && !t.filled(main)) out.push(t.about('CHAOS_ERROR_UNHANDLED', 'blocker', main, `The page goes blank ${words}: its main part shows no text and no picture.`));
      else if (mode === 'network_jitter_500' && !base?.loading) {
        const el = t.loading()[0];
        if (el) out.push(t.about('CHAOS_ERROR_UNHANDLED', 'blocker', el, `When its request fails, ${t.name(el)}${t.ownText(el) ? ` ${t.quote(t.ownText(el))}` : ''} keeps loading forever and the reader is not told.`));
      }
      const nodes = t.nodes();
      if (mode === 'high_cardinality' && nodes > 4500 && nodes >= 2 * (base?.nodes ?? 0)) {
        const list = t.all().reduce((a, b) => (b.children.length > a.children.length ? b : a), document.body);
        out.push(t.about('CHAOS_DOM_STALL_UNVIRTUALIZED', 'blocker', list, `With 1,200 rows the page holds ${nodes.toLocaleString('en-US')} elements at once (${(base?.nodes ?? 0).toLocaleString('en-US')} before): scrolling and typing get slow.`));
      }
      out.push(t.overflow(), ...(mode === 'extreme_strings' ? t.cut() : []));
      return out.filter(Boolean);
    }, { mode, base, words: MODE_WORDS[mode] });
    // A blank page has lost its elements; the filled one knew where its main part was written.
    for (const f of list) if (/goes blank/.test(f.message) && base) f._hint = { ...base.main, css: f._hint.css };
    found.push(...await trace(job, list.map((f) => ({ viewport: viewport.name, chaosMode: mode, ...f }))));
  } finally {
    await v.context.close().catch(() => {});
  }
}

async function calmPass(job) {
  const viewport = VIEWPORTS.desktop;
  const found = [];
  job.found.push(found);
  const v = await visit(job, { viewport, calm: true });
  try {
    await job.watchScripts(v);
    if (await brokenPage(v, job.url)) return;
    const list = await inPage(v.page, async () => {
      const t = window.__skimp;
      const styled = () => t.all('[style*="transform"], [style*="translate"]').map((el) => [el, el.style.cssText]);
      const before = new Map(styled());
      await t.wait(400);
      const scripted = styled().filter(([el, now]) => before.has(el) && before.get(el) !== now && t.shown(el)).map(([el]) => ({ el, ms: Infinity, name: 'a script' }));
      const hidden = await t.scrollThrough(true);
      const moved = [...window.__skimpSeen.moved, ...scripted].filter(({ el }) => el.isConnected && el.nodeType === 1 && !el.closest('nextjs-portal'));
      return [...hidden, ...moved.map(({ el, ms, name }) => t.about('REDUCED_MOTION_IGNORED', 'warning', el, `${t.name(el)} still moves ${Number.isFinite(ms) ? `for ${Math.round(ms)}ms` : 'without end'} (${name}) when the reader asks for less motion.`, ['animation-name', 'animation-duration', 'transition-property']))];
    });
    found.push(...await trace(job, list.map((f) => ({ viewport: viewport.name, chaosMode: 'baseline', ...f }))));
  } finally {
    await v.context.close().catch(() => {});
  }
}

/** The other theme, when the page has one a reader can get to: it follows the system, or has a button for it. */
async function themePass(job) {
  const base = job.base.desktop;
  if (!base) return; // the large screen could not be opened, and is named as unfinished already
  const viewport = VIEWPORTS.desktop;
  const found = [];
  job.found.push(found);
  const v = await visit(job, { viewport, scheme: 'dark' });
  const { page, net } = v;
  try {
    await job.watchScripts(v);
    if (await brokenPage(v, job.url)) return;
    net.locked = true;
    const paint = () => inPage(page, async () => { const t = window.__skimp; await t.still(); t.freshGrounds(); return t.paint(); });
    const other = (now) => Math.abs(now.ink - base.paint.ink) > 0.12 || Math.abs(now.ground - base.paint.ground) > 0.12;
    const press = async (kind) => {
      const at = await inPage(page, (menu) => {
        const t = window.__skimp;
        const says = (el) => t.squash(el.getAttribute('aria-label') || el.innerText || el.title || el.labels?.[0]?.innerText);
        const el = t.all(menu ? '[role^="menuitem"], [role="option"], [role="radio"]' : 'button, [role="button"], [role="switch"], input[type="checkbox"]').find((b) => t.shown(b) && !(b.type === 'submit' && b.form) && says(b).length < 40
          && (menu ? /^dark\b/i : /\btheme\b|\bappearance\b|\b(?:dark|light|night|colou?r)[ -]?(?:mode|scheme)\b|^(?:dark|light)$/i).test(says(b)));
        if (!el) return null;
        el.scrollIntoView({ block: 'center', behavior: 'instant' });
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }, kind === 'menu');
      if (!at) return false;
      await page.mouse.click(at.x, at.y);
      await page.mouse.move(0, 0);
      await page.waitForTimeout(400);
      return true;
    };
    let now = await paint();
    if (!other(now) && await press('button')) {
      now = await paint();
      if (!other(now) && await press('menu')) now = await paint();
    }
    if (!other(now)) return;
    job.themes = 2;
    await inPage(page, () => window.__skimp.scrollThrough(false));
    await inPage(page, () => window.__skimp.freshGrounds());
    const name = now.ground < base.paint.ground || now.ink > base.paint.ink ? 'dark' : 'light';
    // What is as faint in the first theme is told once.
    const told = new Set(job.found.flat().map((f) => f.message));
    const faint = (await confirmContrast(job, page, await inPage(page, () => window.__skimp.faint()))).filter((f) => !told.has(f.message));
    found.push(...await trace(job, faint.map((f) => ({ ...f, message: `In the ${name} theme, ${f.message}`, viewport: `${viewport.name}-${name}`, chaosMode: 'baseline', _theme: name }))));
  } finally {
    await v.context.close().catch(() => {});
  }
}

/* ================ the bundle ================ */

const joined = (list) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}` : String(list[0]));

function mergeFindings(findings, manyRoutes) {
  const merged = new Map();
  const plain = findings.sort((a, b) => (a.chaosMode === 'baseline' ? 0 : 1) - (b.chaosMode === 'baseline' ? 0 : 1));
  for (const f of plain) {
    // The same line of code, or without one the same kind of element, is one problem however often it shows.
    const key = `${f.ruleId}|${f.severity}|${f._theme ?? ''}|${f.sourceLoc ?? f._sig ?? f.message}`;
    const first = merged.get(key);
    if (!first) {
      merged.set(key, { ...f, _els: new Set([f.selector]), _at: new Set([f.viewport]), _routes: new Set([f._route]), _widths: new Map(f._width ? [[f._width, f._by]] : []) });
      continue;
    }
    first._at.add(f.viewport);
    first._routes.add(f._route);
    if (f.viewport === first.viewport) first._els.add(f.selector);
    first.mine ||= f.mine;
    if (f._width && (f.chaosMode === first.chaosMode)) first._widths.set(f._width, f._by);
  }
  return [...merged.values()].map((f) => {
    const more = f._els.size - 1 + (f._more ?? 0);
    let { message } = f;
    if (f._widths.size) {
      const widths = [...f._widths].sort((a, b) => a[0] - b[0]);
      const [worst, by] = widths.reduce((a, b) => (b[1] > a[1] ? b : a));
      message = `${message} sticks out of the page ${f.chaosMode !== 'baseline' ? `${MODE_WORDS[f.chaosMode]} ` : ''}at ${joined(widths.map(([w]) => w))}px wide, by up to ${by}px (at ${worst}px), so the whole page scrolls sideways.`;
    } else if (more > 0) message = `${message} ${more} more like it.`;
    if (manyRoutes && f._routes.size === 1) message += ` Seen on ${f._route}.`;
    const alsoAt = [...f._at].filter((v) => v !== f.viewport);
    return Object.fromEntries(Object.entries({ ...f, message, fix: FIX[f.ruleId], ...(alsoAt.length ? { alsoAt } : {}) }).filter(([k]) => !k.startsWith('_')));
  });
}

const rank = (f) => (f.severity === 'blocker' ? 0 : 2) + (f.mine ? 0 : 1);

async function assemble(run) {
  const all = mergeFindings(run.jobs.flatMap((j) => j.found.flat().map((f) => ({ ...f, _route: j.path }))), run.jobs.length > 1).sort((a, b) => rank(a) - rank(b));
  const perRule = new Map();
  const violations = all.filter((f) => { const n = (perRule.get(f.ruleId) ?? 0) + 1; perRule.set(f.ruleId, n); return n <= 6; }).slice(0, 40);
  for (const f of violations) {
    const slice = f.sourceLoc ? await extractAstSliceFromLoc(f.sourceLoc, run.root) : null;
    if (slice) Object.assign(f, { astSlice: slice, ...(slice.ownerComponent ? { ownerComponent: slice.ownerComponent } : {}) });
  }
  const blockers = all.filter((f) => f.severity === 'blocker').length;
  const seen = [...run.sources].slice(0, 50);
  return {
    verdict: blockers || run.incomplete.length ? 'NO_SHIP' : 'SHIP',
    url: run.url, routes: run.routes, timestamp: new Date().toISOString(),
    metrics: {
      maxCls: Number(Math.max(0, ...run.jobs.map((j) => j.maxCls)).toFixed(4)), passesRun: run.passesRun, passesSkipped: run.passesSkipped,
      blockerCount: blockers, warningCount: all.length - blockers, nodes: Math.max(0, ...run.jobs.map((j) => j.nodes)), durationMs: Date.now() - run.started,
    },
    chaos: { dataSource: run.jobs.some((j) => j.json.size) ? 'network' : run.jobs.some((j) => j.fixtures) ? 'fixtures' : 'none' },
    themes: Math.max(1, ...run.jobs.map((j) => j.themes)),
    sourcesSeen: seen,
    changedSeen: run.changed ? (run.styled || seen.some(run.finder.isChanged) || [...run.sources].some(run.finder.isChanged) ? true : seen.length ? false : null) : null,
    fingerprint: run.jobs.find((j) => j.fingerprint)?.fingerprint ?? '',
    screenshots: run.shots, incomplete: run.incomplete, violations,
  };
}

/** A bundle for a check that could not run at all. */
const failed = (target, code, error, started = Date.now()) => ({
  verdict: 'NO_SHIP', url: String(target ?? ''), routes: [], timestamp: new Date().toISOString(),
  metrics: { maxCls: 0, passesRun: 0, passesSkipped: 0, blockerCount: 0, warningCount: 0, nodes: 0, durationMs: Date.now() - started },
  chaos: { dataSource: 'none' }, sourcesSeen: [], changedSeen: null, fingerprint: '', screenshots: {}, incomplete: [], violations: [], error, code,
});

/** Opens the page in every size and mood and returns what is wrong with it. Never throws. */
export async function runDesignCheck({ target, root = process.cwd(), out, changed, routes, budgetMs = 60_000 }) {
  const started = Date.now();
  const deadline = started + budgetMs;
  const left = () => deadline - Date.now();
  let site;
  let browser;
  let bundle;
  const folder = resolve(out ?? join(process.cwd(), 'design-check'));
  try {
    if (!target) throw new CannotRun('LOAD_FAILED', 'Name a page to open.');
    mkdirSync(folder, { recursive: true });
    const realRoot = realpathSync(root);
    const written = readChanged(typeof changed === 'string' ? JSON.parse(readFileSync(changed, 'utf8')) : changed);
    site = await findPages({ target, root: realRoot, routes });
    for (const url of site.urls) await knock(url, Math.min(30_000, Math.max(1000, left())));
    browser = await openChrome();

    // Source maps come from the scripts Chrome really loaded, whatever tool built them.
    const scripts = new Map();
    const maps = new Map();
    const mapOf = (url) => {
      const script = scripts.get(url);
      if (!script?.map) return Promise.resolve(null);
      if (!maps.has(url)) {
        maps.set(url, (async () => {
          const at = script.map;
          if (at.startsWith('data:')) { const comma = at.indexOf(','); return new SourceMap(JSON.parse(/;base64/.test(at.slice(0, comma)) ? Buffer.from(at.slice(comma + 1), 'base64').toString() : decodeURIComponent(at.slice(comma + 1)))); }
          const where = new URL(at, url);
          if (!isLocalHost(where.hostname)) return null;
          return new SourceMap(await (await fetch(where, { signal: AbortSignal.timeout(5000) })).json());
        })().catch(() => null));
      }
      return maps.get(url);
    };
    const finder = createSourceFinder({ root: realRoot, changed: written, mapOf });
    const helper = await browser.newPage({ viewport: { width: 1488, height: 900 } });

    const run = { root: realRoot, url: site.urls[0].href, routes: site.paths, started, changed: written, finder, jobs: [], passesRun: 0, passesSkipped: 0, incomplete: [], sources: new Set(), styled: false, shots: {} };
    let cause = null;
    let active = 0;
    const queue = [];
    /** Four at a time; one that fails is named and the others go on. */
    const pass = async (label, work) => {
      if (active >= 4) await new Promise((go) => queue.push(go)); else active++;
      let timer;
      try {
        if (left() < 1500) throw new Error('the time was up');
        await Promise.race([work(), new Promise((_, no) => { timer = setTimeout(() => no(new Error('the time was up')), left()); })]);
        run.passesRun++;
      } catch (err) {
        cause ??= err;
        run.incomplete.push(`${label} (${String(err.message).split('\n')[0].slice(0, 120)})`);
      } finally {
        clearTimeout(timer);
        if (queue.length) queue.shift()(); else active--;
      }
    };

    for (const [i, url] of site.urls.entries()) {
      const where = site.urls.length > 1 ? `${site.paths[i]}, ` : '';
      const pageFile = finder.pageFile(url.pathname.endsWith('/') ? `${url.pathname}index.html` : url.pathname) ?? '';
      const job = {
        browser, url, path: site.paths[i], finder, helper, left, out: folder, shots: run.shots, pageFile, json: new Set(), fixtures: false, broken: false, found: [], base: {}, maxCls: 0, nodes: 0, themes: 1, fingerprint: '',
        async watchScripts({ context, page }) {
          const cdp = await context.newCDPSession(page);
          cdp.on('Debugger.scriptParsed', (s) => { if (s.url && !scripts.get(s.url)?.map) scripts.set(s.url, { map: s.sourceMapURL }); });
          await cdp.send('Debugger.enable', { maxScriptsCacheSize: 0 });
          // A debugger statement in the page must not stop it.
          await cdp.send('Debugger.setSkipAllPauses', { skip: true });
          return cdp;
        },
        async countSources({ files, stacks, css }) {
          run.styled ||= Boolean(written && css);
          for (const f of files) { const file = finder.pageFile(f); if (file) run.sources.add(file); }
          for (const s of stacks) { const at = await finder.firstFrame(s); if (at) run.sources.add(at.file); }
          if (pageFile) run.sources.add(pageFile);
        },
      };
      run.jobs.push(job);
      const sizes = { desktop: 'the large screen', tablet: 'the tablet', mobile: 'the phone' };
      await Promise.all([
        ...['desktop', 'tablet', 'mobile'].map((key) => pass(`${where}${sizes[key]}`, () => baseline(job, key))),
        pass(`${where}less motion`, () => calmPass(job)),
      ]);
      const hostile = [...['zero_items', 'extreme_strings', 'high_cardinality', 'network_jitter_500'].map((m) => ['desktop', m]), ['tablet', 'extreme_strings'], ['mobile', 'extreme_strings']];
      if (job.broken) { run.passesSkipped += hostile.length; continue; }
      const theme = pass(`${where}the other theme`, () => themePass(job));
      if (!job.json.size && !job.fixtures) { run.passesSkipped += hostile.length; await theme; continue; }
      await Promise.all([theme, ...hostile.map(([key, mode]) => pass(`${where}${sizes[key]} ${MODE_WORDS[mode]}`, () => chaos(job, key, mode)))]);
    }
    if (!run.passesRun) throw left() < 1500 ? new CannotRun('TIMEOUT', 'The page was not ready in time.') : new CannotRun('LOAD_FAILED', `The page could not be opened: ${String(cause?.message).split('\n')[0]}`);
    bundle = await assemble(run);
  } catch (err) {
    bundle = failed(target, err instanceof CannotRun ? err.code : 'CRASHED', String(err?.message ?? err).split('\n')[0], started);
  } finally {
    // Chrome can take seconds to say goodbye; the answer does not wait for it, and leaving this process ends it at once.
    if (browser) void browser.close().catch(() => {});
    site?.close();
  }
  try { writeFileSync(join(folder, 'ui-proof-bundle.json'), JSON.stringify(bundle, null, 1)); } catch { /* the answer below still counts */ }
  return bundle;
}

/* ================ the command ================ */

async function main(argv) {
  const given = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) given[argv[i].slice(2)] = argv[++i];
    else rest.push(argv[i]);
  }
  const budgetMs = Number(given['budget-ms']) > 0 ? Number(given['budget-ms']) : 60_000;
  const started = Date.now();
  const say = (bundle, code) => process.stdout.write(`${JSON.stringify(bundle)}\n`, () => process.exit(code));
  // The app may be gone by now, so nothing here waits for it.
  setTimeout(() => { say(failed(rest[0], 'TIMEOUT', `The check took longer than ${Math.round((budgetMs + HARD_EXTRA_MS) / 1000)} seconds.`, started), 2); setTimeout(() => process.exit(2), 500); }, budgetMs + HARD_EXTRA_MS).unref();
  // Playwright ends Chrome and removes its folder when this process exits.
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.once(signal, () => process.exit(2));
  const bundle = await runDesignCheck({
    target: rest[0], root: given.root ?? process.cwd(), out: given.out, changed: given.changed, budgetMs,
    routes: given.routes?.split(',').map((r) => r.trim()).filter(Boolean),
  });
  console.error(`[design-check] ${bundle.verdict}: ${bundle.metrics.blockerCount} blockers, ${bundle.metrics.warningCount} warnings, ${bundle.metrics.durationMs}ms${bundle.error ? `, ${bundle.error}` : ''}`);
  say(bundle, bundle.code ? 2 : bundle.verdict === 'SHIP' ? 0 : 1);
}

// Real file addresses on both sides: a path can hold spaces, and node_modules is full of links.
const entry = process.argv[1] && existsSync(process.argv[1]) ? pathToFileURL(realpathSync(process.argv[1])).href : '';
if (entry && import.meta.url === entry) void main(process.argv.slice(2));
