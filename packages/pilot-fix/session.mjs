import { randomUUID } from 'node:crypto';
import { dirname, basename, extname, join, resolve } from 'node:path';
import { lstatSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { digest, pick, render, stage, verify } from './geometry.mjs';
import { capture } from './provider.mjs';

const media = new Map(Object.entries({ '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }));

function read(path) {
  const st = lstatSync(path);
  if (st.nlink !== 1 || !st.isFile() || st.size > 8 * 1024 * 1024 || realpathSync(path) !== path) {
    throw Error('Choose a regular, unlinked file under 8 MB.');
  }
  return readFileSync(path);
}

function card(v) {
  const { width, height, issues, image, z3, cvc5, checks, queryHash } = v;
  const marks = issues.flatMap(issue => issue.indices.map(index => {
    const { id, x, y, r, b } = v.boxes[index];
    return { id, kind: issue.kind, x: x / 1000, y: y / 1000, w: (r - x) / 1000, h: (b - y) / 1000 };
  }));
  const visible = marks.filter(m => m.x < width && m.y < height && m.x + m.w > 0 && m.y + m.h > 0);
  return { width, height, marks: visible, image, z3, cvc5, checks, queryHash, failures: issues.length };
}

export async function launchChrome(headless = true) {
  const { chromium } = await import('playwright-core');
  const executablePath = process.env.ISLX_CHROMIUM_EXECUTABLE || process.env.CHROMIUM_PATH;
  try {
    return await chromium.launch({ headless, ...(executablePath ? { executablePath } : { channel: 'chrome' }) });
  } catch {
    throw Error('Install Google Chrome (or set ISLX_CHROMIUM_EXECUTABLE) to measure pages in Point to Fix.');
  }
}

// Only the native file picker or CLI can bind the path. The renderer can pass coordinates
// and an opaque review ID, never a file, patch, URL, key, solver result or shell command.
export function createSession(filename, { provider = 'ollama', getKey, claudeBin, propose = capture } = {}) {
  const path = join(realpathSync(dirname(resolve(filename))), basename(filename));
  if (!/\.html?$/i.test(path)) throw Error('Choose a local HTML file.');
  const assets = new Map(), controller = new AbortController();
  const { signal } = controller;
  let busy = false, source, before, review, browser, assetBytes = 0;
  function asset(name) {
    const contentType = media.get(extname(name).toLowerCase());
    if (!contentType || !/^[\w-][\w. -]*(\/[\w-][\w. -]*)*$/.test(name)) return;
    if (!assets.has(name)) {
      try {
        const body = read(join(dirname(path), name));
        if (assetBytes + body.length > 32 * 1024 * 1024) return;
        assets.set(name, { body, contentType });
        assetBytes += body.length;
      } catch { return; }
    }
    return assets.get(name);
  }
  function unchanged(expected) {
    signal.throwIfAborted();
    if (!read(path).equals(Buffer.from(expected)) ||
        [...assets].some(([name, v]) => !read(join(dirname(path), name)).equals(v.body))) {
      throw Error('Source or assets changed. Reopen the page to measure again.');
    }
  }
  function save(expected, next) {
    unchanged(expected);
    const temp = join(dirname(path), '.pilot-' + randomUUID());
    writeFileSync(temp, next, { flag: 'wx', mode: lstatSync(path).mode & 0o777 });
    try {
      unchanged(expected);
      renameSync(temp, path);
    } catch (error) { unlinkSync(temp); throw error; }
  }
  async function scan(html) {
    browser ??= await launchChrome();
    if (signal.aborted) { await browser.close(); signal.throwIfAborted(); }
    return render(browser, html, asset, AbortSignal.any([signal, AbortSignal.timeout(30000)]));
  }
  async function act(req) {
    if (req.action === 'open' && !before) {
      source = read(path).toString('utf8');
      before = await scan(source);
      unchanged(source);
      return { file: basename(path), provider, views: before.map(card), hash: digest(source) };
    }
    if (!before) throw Error('Measure the page first.');
    if (req.action === 'fix' && !review) {
      unchanged(source);
      const selection = pick(before, req);
      const { proposal, usage, model } = await propose(provider, selection.body, signal, getKey, { claudeBin });
      signal.throwIfAborted();
      const staged = stage(source, before, selection, proposal);
      const after = await scan(staged.html);
      verify(before, after);
      unchanged(source);
      review = { id: randomUUID(), html: staged.html, applied: false };
      return { id: review.id, op: proposal.op, css: staged.css, views: after.map(card), model, usage,
        hash: digest(staged.html), witness: selection.body };
    }
    if (!review || review.id !== req.id) throw Error('Select a current review.');
    if (req.action === 'apply' && !review.applied) {
      save(source, review.html);
      review.applied = true;
      return { saved: true, hash: digest(review.html) };
    }
    if (req.action === 'undo' && review.applied) {
      save(review.html, source);
      review = null;
      return { restored: true };
    }
    if (req.action === 'discard' && !review.applied) {
      review = null;
      return { discarded: true };
    }
    throw Error('Review state changed. Reopen the page.');
  }
  return {
    async request(req) {
      signal.throwIfAborted();
      if (busy) throw Error('A layout check is already running.');
      busy = true;
      try { return await act(req); } finally { busy = false; }
    },
    close() { controller.abort(); void browser?.close().catch(() => {}); },
  };
}
