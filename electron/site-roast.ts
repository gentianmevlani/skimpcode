/**
 * Live website probe for Site Roast (shared/site-roast.ts): opens the URL in hidden desktop and phone
 * Electron views, captures screenshots + OG card, measures real Performance API timings, computed
 * typography/colors/contrast, AI-slop visual & copy fingerprints, SEO metadata, and mobile overflow.
 */
import { nativeImage, type NativeImage } from 'electron';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { RoastFacts } from '../shared/site-roast.js';
import { isPublicHost } from './calendar-feeds.js';
import { withPage } from './feeds/social-sites.js';
import { launchCheck } from './launch-check.js';

const MAX_OG_BYTES = 8 * 1024 * 1024;
const MAX_REDIRECTS = 3;

const sized = (picture: NativeImage, width: number) => picture.resize({ width, quality: 'best' }).toJPEG(82);
const dataUrl = (data: Buffer) => `data:image/jpeg;base64,${data.toString('base64')}`;

async function isSafePublicHttpsUrl(target: URL): Promise<boolean> {
  if (target.protocol !== 'https:' || target.username || target.password) return false;
  if (!isPublicHost(target.hostname)) return false;
  const bare = target.hostname.replace(/^\[|\]$/g, '');
  if (isIP(bare)) return true;
  const addrs = await lookup(bare, { all: true }).catch(() => []);
  return addrs.length > 0 && addrs.every((a) => isPublicHost(a.address));
}

async function fetchOgPicture(initial: URL): Promise<{ readonly loads: boolean; readonly picture: string | null }> {
  let current = initial;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!(await isSafePublicHttpsUrl(current))) return { loads: false, picture: null };
    const res = await fetch(current, { redirect: 'manual', signal: AbortSignal.timeout(10_000) }).catch(() => null);
    if (!res) return { loads: false, picture: null };
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => {});
      const loc = res.headers.get('location');
      if (!loc || !URL.canParse(loc, current.href)) return { loads: false, picture: null };
      current = new URL(loc, current.href);
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return { loads: false, picture: null };
    }
    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > MAX_OG_BYTES) {
      await res.body?.cancel().catch(() => {});
      return { loads: true, picture: null };
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > MAX_OG_BYTES) return { loads: buf.length > 0, picture: null };
    const img = nativeImage.createFromBuffer(buf);
    return { loads: !img.isEmpty(), picture: img.isEmpty() ? null : dataUrl(sized(img, 800)) };
  }
  return { loads: false, picture: null };
}

/** Runs in isolated world 991 on the desktop viewport. Every returned field is bounded and sanitized in main. */
export const READ_ROAST_DESKTOP = `(() => {
  const meta = (n) => document.querySelector('meta[name="' + n + '"], meta[property="' + n + '"]')?.content?.trim() || '';
  const parseRgb = (s) => {
    const m = /rgba?\\(\\s*(\\d+)[,\\s]+(\\d+)[,\\s]+(\\d+)(?:[,/\\s]+([\\d.]+))?/.exec(s || '');
    return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])] : null;
  };
  const lum = ([r, g, b]) => [r, g, b].map((c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (a, b) => {
    if (!a || !b) return null;
    const l1 = lum(a), l2 = lum(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };
  const effectiveBg = (el) => {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const c = parseRgb(getComputedStyle(cur).backgroundColor);
      if (c && c[3] > 0.15) return c;
      cur = cur.parentElement;
    }
    return [255, 255, 255, 1];
  };
  const isPurpleIndigo = (str) => {
    if (!str) return false;
    if (/#(?:6366f1|8b5cf6|a855f7|7c3aed|4f46e5|9333ea|c084fc|818cf8)/i.test(str)) return true;
    const matches = [...str.matchAll(/rgba?\\(\\s*(\\d+)[,\\s]+(\\d+)[,\\s]+(\\d+)/g)];
    return matches.some((m) => {
      const r = Number(m[1]), g = Number(m[2]), b = Number(m[3]);
      return b > 160 && b > g + 35 && r >= 65 && r <= 200 && g <= 145;
    });
  };
  const isSaturatedAccent = (c) => {
    if (!c || c[3] < 0.35) return false;
    const max = Math.max(c[0], c[1], c[2]), min = Math.min(c[0], c[1], c[2]);
    return max - min > 45;
  };
  const rgbHex = (c) => '#' + [c[0], c[1], c[2]].map((x) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, '0')).join('');

  const paint = performance.getEntriesByName('first-contentful-paint')[0];
  const nav = performance.getEntriesByType('navigation')[0];
  const resources = performance.getEntriesByType('resource');
  const allEntries = [...(nav ? [nav] : []), ...resources];
  const scripts = resources.filter((r) => r.initiatorType === 'script');
  const fonts = resources.filter((r) => r.initiatorType === 'font' || /\\.(?:woff2?|ttf|otf)(?:\\?|$)/i.test(r.name));

  const h1Els = [...document.querySelectorAll('h1')].filter((el) => (el.innerText || '').trim().length > 0);
  const firstH1 = h1Els[0] || null;
  const h1Rect = firstH1 ? firstH1.getBoundingClientRect() : null;
  const h1Style = firstH1 ? getComputedStyle(firstH1) : null;
  const bodyStyle = getComputedStyle(document.body);

  const headings = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')].map((h) => Number(h.tagName[1]));
  let headingSkips = 0;
  for (let i = 1; i < headings.length; i += 1) {
    if (headings[i] - headings[i - 1] > 1) headingSkips += 1;
  }

  const imgs = [...document.querySelectorAll('img')];
  let imgMissingAlt = 0, imgUnlazy = 0;
  for (const img of imgs) {
    const r = img.getBoundingClientRect();
    if (r.width >= 32 && r.height >= 32 && !img.getAttribute('alt')?.trim()) imgMissingAlt += 1;
    if (r.top > window.innerHeight * 1.4 && (img.getAttribute('loading') || '').toLowerCase() !== 'lazy') imgUnlazy += 1;
  }

  const hasAboveFoldVisual = [...document.querySelectorAll('img, video, canvas, svg, iframe')].some((el) => {
    const r = el.getBoundingClientRect();
    return r.top < 780 && r.width >= 180 && r.height >= 120;
  });

  const ctasAboveFold = [];
  const seenCta = new Set();
  for (const el of document.querySelectorAll('main a, main button, section a, section button, [role="button"]')) {
    if (el.closest('nav, header')) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 48 || r.height < 26 || r.top < 40 || r.top > 760) continue;
    const text = (el.innerText || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim();
    if (!text || text.length > 48 || seenCta.has(text.toLowerCase())) continue;
    const st = getComputedStyle(el);
    const bg = parseRgb(st.backgroundColor);
    const hasBtnStyle = el.tagName === 'BUTTON' || (bg && bg[3] > 0.2) || parseFloat(st.borderWidth) >= 1;
    if (hasBtnStyle) {
      seenCta.add(text.toLowerCase());
      ctasAboveFold.push(text);
    }
  }

  // Visual & typography sampling across up to 180 visible elements
  const fontSet = new Set();
  const accentSet = new Set();
  const radiusSet = new Set();
  let gradientTextCount = 0;
  let purpleIndigoGlowCount = 0;
  let glassCardCount = 0;
  let threeColIconGridCount = 0;

  const sampleEls = [...document.querySelectorAll('h1,h2,h3,p,a,button,section,article,div,header,nav')].slice(0, 180);
  for (const el of sampleEls) {
    const st = getComputedStyle(el);
    const f0 = (st.fontFamily || '').split(',')[0]?.replace(/["']/g, '').trim();
    if (f0) fontSet.add(f0);
    if (st.webkitBackgroundClip === 'text' || st.backgroundClip === 'text') {
      if (/gradient/i.test(st.backgroundImage || '')) gradientTextCount += 1;
    }
    if (isPurpleIndigo(st.backgroundImage) || (isPurpleIndigo(st.boxShadow) && /[2-9]\\dpx/.test(st.boxShadow))) {
      purpleIndigoGlowCount += 1;
    }
    if (/blur\\(/i.test(st.backdropFilter || st.webkitBackdropFilter || '') && el.getBoundingClientRect().height > 80) {
      glassCardCount += 1;
    }
    const r = parseFloat(st.borderRadius);
    if (r > 0 && r < 200) radiusSet.add(Math.round(r) + 'px');
    const bg = parseRgb(st.backgroundColor);
    if (isSaturatedAccent(bg)) accentSet.add(rgbHex(bg));
    if (st.display === 'grid') {
      const cols = (st.gridTemplateColumns || '').trim().split(/\\s+/).filter((c) => c && c !== 'none');
      if (cols.length === 3 && el.children.length >= 3 && el.children.length <= 6) {
        const iconCards = [...el.children].filter((ch) => ch.querySelector('svg') && (ch.innerText || '').trim().length < 240).length;
        if (iconCards >= 3) threeColIconGridCount += 1;
      }
    }
  }

  let eyebrowPillCount = 0;
  if (firstH1 && h1Rect) {
    const parent = firstH1.parentElement;
    if (parent) {
      for (const sib of parent.children) {
        if (sib === firstH1) break;
        const sr = sib.getBoundingClientRect();
        const st = getComputedStyle(sib);
        const rad = parseFloat(st.borderRadius);
        const txt = (sib.innerText || '').trim();
        if (txt.length > 0 && txt.length <= 60 && sr.height > 14 && sr.height <= 40 && rad >= 12 && sr.bottom <= h1Rect.top + 8) {
          eyebrowPillCount += 1;
        }
      }
    }
  }

  const host = location.hostname.replace(/^www\\./, '');
  const links = [...document.querySelectorAll('a[href]')];
  let internalLinkCount = 0, externalLinkCount = 0, hasPricingLink = false, hasContactOrEmail = false;
  const socials = [];
  const seenSocial = new Set();
  const SOCIAL_HOSTS = [
    ['x', /(?:^|\\.)(?:x\\.com|twitter\\.com)$/i],
    ['github', /(?:^|\\.)github\\.com$/i],
    ['linkedin', /(?:^|\\.)linkedin\\.com$/i],
    ['youtube', /(?:^|\\.)youtube\\.com$/i],
    ['discord', /(?:^|\\.)(?:discord\\.gg|discord\\.com)$/i],
    ['instagram', /(?:^|\\.)instagram\\.com$/i],
  ];
  for (const a of links) {
    const rawHref = a.getAttribute('href') || '';
    const txt = (a.innerText || '').trim().toLowerCase();
    if (/^mailto:/i.test(rawHref) || /contact|support|email/i.test(txt)) hasContactOrEmail = true;
    if (/pricing|plans/i.test(txt) || /\\/pricing\\b/i.test(rawHref)) hasPricingLink = true;
    try {
      const u = new URL(rawHref, location.href);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
      const h = u.hostname.replace(/^www\\./, '');
      if (h === host) internalLinkCount += 1;
      else {
        externalLinkCount += 1;
        const matched = SOCIAL_HOSTS.find(([, re]) => re.test(h));
        if (matched && !seenSocial.has(matched[0])) {
          seenSocial.add(matched[0]);
          socials.push({ network: matched[0], url: u.href.slice(0, 200) });
        }
      }
    } catch {}
  }

  const jsonLdTypes = [];
  for (const s of [...document.querySelectorAll('script[type="application/ld+json"]')].slice(0, 12)) {
    try {
      const parsed = JSON.parse(s.textContent || '');
      const list = Array.isArray(parsed) ? parsed : parsed['@graph'] && Array.isArray(parsed['@graph']) ? parsed['@graph'] : [parsed];
      for (const item of list) {
        const t = item && item['@type'];
        if (typeof t === 'string') jsonLdTypes.push(t);
        else if (Array.isArray(t)) for (const x of t) if (typeof x === 'string') jsonLdTypes.push(x);
      }
    } catch {}
  }

  const rawText = (document.body?.innerText || '').replace(/\\s+/g, ' ').trim();
  const heroContainer = firstH1?.closest('section, header, main') || document.body;
  const heroText = (heroContainer?.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 1200);
  const words = rawText ? rawText.split(/\\s+/).length : 0;
  const emDashCount = (rawText.match(/—/g) || []).length;
  const sparkleEmojiCount = (rawText.match(/[✨🚀⚡🔥💡🎯🌟]/gu) || []).length;

  const headerEl = document.querySelector('header, nav');
  const hasLogoMark = Boolean(headerEl?.querySelector('svg, img'));
  const bgRgb = effectiveBg(document.body);
  const fgRgb = parseRgb(bodyStyle.color);

  return {
    title: document.title.trim().slice(0, 200),
    description: meta('description').slice(0, 400),
    siteName: (meta('og:site_name') || meta('application-name')).slice(0, 120),
    ogTitle: meta('og:title').slice(0, 200),
    ogDescription: meta('og:description').slice(0, 400),
    ogImage: meta('og:image').slice(0, 2000),
    twitterCard: meta('twitter:card').slice(0, 60),
    canonical: (document.querySelector('link[rel="canonical"]')?.getAttribute('href') || '').trim().slice(0, 400),
    lang: (document.documentElement.getAttribute('lang') || '').trim().slice(0, 24),
    robots: meta('robots').slice(0, 100),
    viewport: meta('viewport').slice(0, 160),
    hasFavicon: Boolean(document.querySelector('link[rel*="icon"]')),
    jsonLdTypes: [...new Set(jsonLdTypes)].slice(0, 8),
    firstMs: paint ? Math.round(paint.startTime) : 0,
    domInteractiveMs: nav ? Math.round(nav.domInteractive || 0) : 0,
    loadMs: nav ? Math.round(nav.loadEventEnd || 0) : 0,
    bytes: Math.round(allEntries.reduce((n, e) => n + (e.transferSize || 0), 0)),
    requests: allEntries.length,
    domNodes: document.getElementsByTagName('*').length,
    scriptCount: scripts.length,
    scriptBytes: Math.round(scripts.reduce((n, e) => n + (e.transferSize || 0), 0)),
    fontCount: fonts.length,
    imgTotal: imgs.length,
    imgMissingAlt,
    imgUnlazy,
    h1s: h1Els.slice(0, 5).map((h) => (h.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 160)),
    h2Count: document.querySelectorAll('h2').length,
    headingSkips,
    h1TopPx: h1Rect ? Math.round(h1Rect.top) : null,
    h1FontSizePx: h1Style ? Math.round(parseFloat(h1Style.fontSize) || 0) : 0,
    bodyFontSizePx: Math.round(parseFloat(bodyStyle.fontSize) || 16),
    hasNav: Boolean(document.querySelector('nav')),
    hasMain: Boolean(document.querySelector('main')),
    hasFooter: Boolean(document.querySelector('footer')),
    hasLogoMark,
    hasAboveFoldVisual,
    ctasAboveFold: ctasAboveFold.slice(0, 8),
    internalLinkCount,
    externalLinkCount,
    socials: socials.slice(0, 8),
    hasPricingLink,
    hasContactOrEmail,
    headingFont: (h1Style?.fontFamily || bodyStyle.fontFamily || '').slice(0, 120),
    bodyFont: (bodyStyle.fontFamily || '').slice(0, 120),
    fontFamilies: [...fontSet].slice(0, 10),
    bgColor: bgRgb ? rgbHex(bgRgb) : '',
    textColor: fgRgb ? rgbHex(fgRgb) : '',
    contrastRatio: contrast(bgRgb, fgRgb),
    accentColors: [...accentSet].slice(0, 8),
    gradientTextCount,
    purpleIndigoGlowCount,
    glassCardCount,
    threeColIconGridCount,
    eyebrowPillCount,
    radiusValues: [...radiusSet].slice(0, 12),
    wordCount: words,
    emDashCount,
    sparkleEmojiCount,
    textSample: rawText.slice(0, 12000),
    heroText,
  };
})()`;

const READ_MOBILE_OVERFLOW = `(() => Math.max(0, Math.round(document.documentElement.scrollWidth - window.innerWidth)))()`;

const str = (v: unknown, max = 300) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : 0);
const strArr = (v: unknown, maxItems = 12, maxLen = 160): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, maxItems).map((s) => s.trim().slice(0, maxLen)) : [];

export async function roastSite(typed: string): Promise<RoastFacts> {
  const [desktopRun, phoneRun] = await Promise.all([
    withPage({ url: typed }, async (page) => ({
      url: page.getURL(),
      raw: (await page.executeJavaScriptInIsolatedWorld(991, [{ code: READ_ROAST_DESKTOP }])) as Record<string, unknown>,
      picture: dataUrl(sized(await page.capturePage(), 1200)),
    })),
    withPage({ url: typed, phone: true }, async (page) => ({
      overflow: Number(await page.executeJavaScriptInIsolatedWorld(991, [{ code: READ_MOBILE_OVERFLOW }])) || 0,
      picture: dataUrl(sized(await page.capturePage(), 500)),
    })),
  ]);

  const raw = desktopRun.raw ?? {};
  const urlObj = new URL(desktopRun.url);
  const ogImage = str(raw.ogImage, 2000);
  const ogUrl = ogImage && URL.canParse(ogImage, desktopRun.url) ? new URL(ogImage, desktopRun.url) : null;

  const [problems, og] = await Promise.all([
    launchCheck(desktopRun.url).catch((e: Error) => [`The page could not be read: ${e.message}`]),
    ogUrl ? fetchOgPicture(ogUrl).catch(() => ({ loads: false, picture: null })) : Promise.resolve({ loads: false, picture: null }),
  ]);

  const socials = Array.isArray(raw.socials)
    ? (raw.socials as { network?: unknown; url?: unknown }[])
        .filter((s) => typeof s?.network === 'string' && typeof s?.url === 'string')
        .slice(0, 8)
        .map((s) => ({ network: String(s.network), url: String(s.url) }))
    : [];

  return {
    url: desktopRun.url,
    host: urlObj.host.replace(/^www\./, ''),
    https: urlObj.protocol === 'https:',
    title: str(raw.title, 200),
    description: str(raw.description, 400),
    siteName: str(raw.siteName, 120),
    ogTitle: str(raw.ogTitle, 200),
    ogDescription: str(raw.ogDescription, 400),
    ogImage,
    ogImageLoads: og.loads,
    twitterCard: str(raw.twitterCard, 60),
    canonical: str(raw.canonical, 400),
    lang: str(raw.lang, 24),
    robots: str(raw.robots, 100),
    viewport: str(raw.viewport, 160),
    hasFavicon: raw.hasFavicon === true,
    jsonLdTypes: strArr(raw.jsonLdTypes, 8, 60),
    desktop: desktopRun.picture,
    phone: phoneRun.picture,
    sharePicture: og.picture,
    firstMs: Math.round(num(raw.firstMs)),
    domInteractiveMs: Math.round(num(raw.domInteractiveMs)),
    loadMs: Math.round(num(raw.loadMs)),
    bytes: Math.round(num(raw.bytes)),
    requests: Math.round(num(raw.requests)),
    domNodes: Math.round(num(raw.domNodes)),
    scriptCount: Math.round(num(raw.scriptCount)),
    scriptBytes: Math.round(num(raw.scriptBytes)),
    fontCount: Math.round(num(raw.fontCount)),
    imgTotal: Math.round(num(raw.imgTotal)),
    imgMissingAlt: Math.round(num(raw.imgMissingAlt)),
    imgUnlazy: Math.round(num(raw.imgUnlazy)),
    mobileOverflowPx: Math.max(0, Math.round(phoneRun.overflow)),
    h1s: strArr(raw.h1s, 5, 160),
    h2Count: Math.round(num(raw.h2Count)),
    headingSkips: Math.round(num(raw.headingSkips)),
    h1TopPx: typeof raw.h1TopPx === 'number' && Number.isFinite(raw.h1TopPx) ? Math.round(raw.h1TopPx) : null,
    h1FontSizePx: Math.round(num(raw.h1FontSizePx)),
    bodyFontSizePx: Math.round(num(raw.bodyFontSizePx)) || 16,
    hasNav: raw.hasNav === true,
    hasMain: raw.hasMain === true,
    hasFooter: raw.hasFooter === true,
    hasLogoMark: raw.hasLogoMark === true,
    hasAboveFoldVisual: raw.hasAboveFoldVisual === true,
    ctasAboveFold: strArr(raw.ctasAboveFold, 8, 60),
    internalLinkCount: Math.round(num(raw.internalLinkCount)),
    externalLinkCount: Math.round(num(raw.externalLinkCount)),
    socials,
    hasPricingLink: raw.hasPricingLink === true,
    hasContactOrEmail: raw.hasContactOrEmail === true,
    headingFont: str(raw.headingFont, 120),
    bodyFont: str(raw.bodyFont, 120),
    fontFamilies: strArr(raw.fontFamilies, 10, 60),
    bgColor: str(raw.bgColor, 32),
    textColor: str(raw.textColor, 32),
    contrastRatio: typeof raw.contrastRatio === 'number' && Number.isFinite(raw.contrastRatio) ? Math.round(raw.contrastRatio * 10) / 10 : null,
    accentColors: strArr(raw.accentColors, 8, 32),
    gradientTextCount: Math.round(num(raw.gradientTextCount)),
    purpleIndigoGlowCount: Math.round(num(raw.purpleIndigoGlowCount)),
    glassCardCount: Math.round(num(raw.glassCardCount)),
    threeColIconGridCount: Math.round(num(raw.threeColIconGridCount)),
    eyebrowPillCount: Math.round(num(raw.eyebrowPillCount)),
    radiusValues: strArr(raw.radiusValues, 12, 24),
    wordCount: Math.round(num(raw.wordCount)),
    emDashCount: Math.round(num(raw.emDashCount)),
    sparkleEmojiCount: Math.round(num(raw.sparkleEmojiCount)),
    textSample: str(raw.textSample, 12000),
    heroText: str(raw.heroText, 1200),
    problems,
  };
}
