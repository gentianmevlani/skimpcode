/** Pictures of public pages, and Home › Tools › Launch's look at one page the way a stranger meets it. */
import { nativeImage, type NativeImage } from 'electron';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { LaunchReport } from '../shared/tools.js';
import { isPublicHost } from './calendar-feeds.js';
import { launchCheck } from './launch-check.js';
import { withPage } from './feeds/social-sites.js';

const MAX_OG_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_OG_REDIRECTS = 3;

/** One flat color means the page had not drawn, or stayed empty. */
export function isBlank(bitmap: Buffer): boolean {
  let low = 255, high = 0;
  for (let i = 0; i < bitmap.length; i += 4) { const v = (bitmap[i]! + bitmap[i + 1]! + bitmap[i + 2]!) / 3; low = Math.min(low, v); high = Math.max(high, v); }
  return high - low < 12;
}
const sized = (picture: NativeImage, width: number) => picture.resize({ width, quality: 'best' }).toJPEG(82);
const address = (data: Buffer) => `data:image/jpeg;base64,${data.toString('base64')}`;

async function isSafePublicHttpsUrl(target: URL): Promise<boolean> {
  if (target.protocol !== 'https:' || target.username || target.password) return false;
  if (!isPublicHost(target.hostname)) return false;
  const bare = target.hostname.replace(/^\[|\]$/g, '');
  if (isIP(bare)) return true;
  const addrs = await lookup(bare, { all: true }).catch(() => []);
  return addrs.length > 0 && addrs.every((a) => isPublicHost(a.address));
}

async function readStreamCapped(res: Response, limit: number): Promise<Buffer | null> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > limit) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
    }
    return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)), total);
  } catch {
    await reader.cancel().catch(() => {});
    return null;
  }
}

async function fetchSafeOgImage(initial: URL): Promise<string | null> {
  let current = initial;
  for (let hop = 0; hop <= MAX_OG_REDIRECTS; hop++) {
    if (!(await isSafePublicHttpsUrl(current))) return null;
    const res = await fetch(current, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => {});
      const loc = res.headers.get('location');
      if (!loc || !URL.canParse(loc, current.href)) return null;
      current = new URL(loc, current.href);
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const buf = await readStreamCapped(res, MAX_OG_IMAGE_BYTES);
    if (!buf || buf.length === 0) return null;
    const found = nativeImage.createFromBuffer(buf);
    return found.isEmpty() ? null : address(sized(found, 800));
  }
  return null;
}

export const takePicture = (url: string): Promise<Buffer> => withPage({ url }, async (page) => {
  if (/just a moment|attention required|access denied|verify you are human/i.test(page.getTitle())) throw new Error('The site wants a person.');
  // Closes the offer some sites open over themselves.
  for (const type of ['keyDown', 'keyUp'] as const) page.sendInputEvent({ type, keyCode: 'Escape' });
  await new Promise((done) => setTimeout(done, 500));
  const picture = await page.capturePage();
  if (picture.isEmpty() || isBlank(picture.resize({ width: 48, height: 30 }).toBitmap())) throw new Error('The page stayed empty.');
  return sized(picture, 720);
});

const READ = `(() => {
  const meta = (n) => document.querySelector('meta[name="' + n + '"], meta[property="' + n + '"]')?.content || '';
  const paint = performance.getEntriesByName('first-contentful-paint')[0], all = [...performance.getEntriesByType('navigation'), ...performance.getEntriesByType('resource')];
  return { title: meta('og:title') || document.title, description: meta('og:description') || meta('description'), image: meta('og:image'), firstMs: paint ? paint.startTime : 0, bytes: all.reduce((n, e) => n + (e.transferSize || 0), 0), requests: all.length };
})()`;

export async function launchReport(typed: string): Promise<LaunchReport> {
  const [seen, phone] = await Promise.all([
    withPage({ url: typed }, async (page) => ({ url: page.getURL(), read: await page.executeJavaScriptInIsolatedWorld(991, [{ code: READ }]) as Record<string, unknown>, picture: address(sized(await page.capturePage(), 1200)) })),
    withPage({ url: typed, phone: true }, async (page) => address(sized(await page.capturePage(), 500))),
  ]);
  const text = (v: unknown, most: number) => (typeof v === 'string' ? v.trim().slice(0, most) : '');
  const number = (v: unknown) => (Number.isFinite(v) ? Math.round(v as number) : 0);
  const image = text(seen.read.image, 2000);
  const card = image && URL.canParse(image, seen.url) ? new URL(image, seen.url) : null;
  const [problems, picture] = await Promise.all([
    launchCheck(seen.url).catch((e: Error) => [`The page could not be read: ${e.message}`]),
    card ? fetchSafeOgImage(card).catch(() => null) : null,
  ]);
  return { url: seen.url, host: new URL(seen.url).host.replace(/^www\./, ''), title: text(seen.read.title, 200), description: text(seen.read.description, 400), desktop: seen.picture, phone, picture, firstMs: number(seen.read.firstMs), bytes: number(seen.read.bytes), requests: number(seen.read.requests), problems };
}
