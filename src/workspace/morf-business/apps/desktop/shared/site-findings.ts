/**
 * What Morf learns from the owner's own website (owner, 2026-11-15: "have them add their website url if they have one,
 * and morf does a full on investigation to learn everything about their business and we can have the dashboard match
 * their look they already have with logos and everything").
 *
 * Main reads up to eight pages of the site in a hidden window (electron/site-investigate.ts). Each page is read by the
 * COLLECT script (shared/site-collect.ts) into a PageScan; this file turns the scans into facts with no guessing
 * (structured data, tel: and mailto: links, the colours the site paints with), and checks what Morf's model read
 * against the pages' own words: a name, price, hour or number the pages do not say is dropped, never kept.
 *
 * Pure: imported by main, the preload and the renderer.
 */

// ── IPC ─────────────────────────────────────────────────────────────────────

export const SITE_CHANNELS = {
  /** invoke(url, runId) → SiteInvestigation */
  investigate: 'site:investigate',
  /** invoke() → void: stops this window's run */
  cancel: 'site:investigate-cancel',
  /** main → renderer: SiteProgress, while a run is going */
  progress: 'site:investigate-progress',
} as const;

export const SITE_RUN_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** What Morf has just learned, for the "Morf is learning" list. */
export type SiteStep = 'opened' | 'page' | 'logo' | 'colors' | 'contact' | 'hours' | 'offerings' | 'reading' | 'done';
export interface SiteProgress {
  readonly runId: string;
  readonly step: SiteStep;
  /** Plain words for the owner, e.g. "Found your logo". */
  readonly text: string;
}

export type SiteInvestigation = { readonly ok: true; readonly findings: SiteFindings } | { readonly ok: false; readonly message: string };

export interface SiteBridge {
  investigate(url: string, runId: string): Promise<SiteInvestigation>;
  cancel(): Promise<void>;
  onProgress(listener: (progress: SiteProgress) => void): () => void;
}

declare global {
  interface Window {
    /** Reads the owner's website (electron/site-preload.ts). Absent in the browser preview. */
    morfSite?: SiteBridge;
  }
}

// ── What Morf found ─────────────────────────────────────────────────────────

export const FONT_MOODS = ['modern', 'classic', 'friendly', 'bold', 'elegant', 'technical'] as const;
export type FontMood = (typeof FONT_MOODS)[number];
export const SOCIAL_NETWORKS = ['facebook', 'instagram', 'x', 'tiktok', 'youtube', 'linkedin', 'yelp', 'pinterest', 'threads', 'google'] as const;
export type SocialNetwork = (typeof SOCIAL_NETWORKS)[number];

export interface SiteOffering {
  readonly name: string;
  /** Only when the site states it. */
  readonly priceCents: number | null;
  /** How long a booked service takes, only when the site states it. */
  readonly minutes: number | null;
  /** The heading it sits under on the site ("Haircuts", "Breakfast"). */
  readonly group: string | null;
}

export interface SiteFindings {
  /** The home page as it finally loaded. */
  readonly url: string;
  readonly host: string;
  readonly name: string | null;
  /** What the business is, in a few plain words ("a family bakery in Austin"). */
  readonly kind: string | null;
  readonly tagline: string | null;
  /** A PNG, JPEG, WebP or SVG data URL (SVG only when it is safe in an <img>), or null. */
  readonly logo: string | null;
  /** The brand's colours, each one the site really paints with (#rrggbb). */
  readonly colors: { readonly primary: string | null; readonly secondary: string | null; readonly accent: string | null };
  /** Every brand colour found, most used first. */
  readonly palette: readonly string[];
  /** What the home page is painted on: the colour behind most of it (#rrggbb). White, cream, black, or a colour of its own. */
  readonly paper: string | null;
  readonly fonts: { readonly heading: string | null; readonly body: string | null; readonly mood: FontMood | null };
  readonly phone: string | null;
  readonly email: string | null;
  readonly address: string | null;
  /** One line per day or range, as the site says it ("Mon–Fri 9am–5pm"). */
  readonly hours: readonly string[];
  readonly offerings: readonly SiteOffering[];
  readonly staff: readonly string[];
  readonly socials: readonly { readonly network: SocialNetwork; readonly url: string }[];
  /** The pages read, home first. */
  readonly pages: readonly { readonly url: string; readonly title: string }[];
  /** 'full' when Morf's model read the pages too; 'basic' when only what the pages state outright was kept. */
  readonly read: 'full' | 'basic';
  /** Why the read was basic, in plain words, or null. */
  readonly note: string | null;
}

export const MAX_OFFERINGS = 30;
export const MAX_HOURS = 10;
export const MAX_STAFF = 12;
export const MAX_LOGO_CHARS = 280_000;

// ── The page, as COLLECT reads it ───────────────────────────────────────────

export interface LogoCandidate {
  readonly src: string | null;
  /** An inline <svg> logo, serialized with its painted fills. */
  readonly svg: string | null;
  readonly alt: string;
  readonly w: number;
  readonly h: number;
  readonly score: number;
}
export interface IconLink { readonly href: string; readonly rel: string; readonly sizes: string; readonly type: string }
export interface PageScan {
  readonly url: string;
  readonly title: string;
  readonly description: string;
  readonly siteName: string;
  readonly ogTitle: string;
  readonly ogDescription: string;
  readonly ogImage: string | null;
  readonly themeColor: string;
  readonly appName: string;
  readonly manifestName: string;
  readonly icons: readonly IconLink[];
  readonly manifest: readonly IconLink[];
  readonly logos: readonly LogoCandidate[];
  readonly jsonLd: readonly string[];
  readonly links: readonly { readonly href: string; readonly text: string }[];
  readonly headings: readonly string[];
  readonly nav: readonly string[];
  /** [css colour, weight, role] — role: bg, page, button, button-text, border, link, heading, theme, var. */
  readonly colors: readonly (readonly [string, number, string])[];
  readonly fonts: { readonly heading: string; readonly body: string };
  readonly text: string;
}

const obj = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\u0000/g, '').slice(0, max) : '');
const one = (v: unknown, max: number): string => str(v, max * 2).replace(/\s+/g, ' ').trim().slice(0, max);
const list = <T>(v: unknown, max: number, each: (x: unknown) => T | null): T[] => (Array.isArray(v) ? v.slice(0, max).map(each).filter((x): x is T => x !== null) : []);
const httpUrl = (v: unknown): string | null => {
  if (typeof v !== 'string' || v.length > 2048) return null;
  try { const u = new URL(v); return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null; } catch { return null; }
};
const num = (v: unknown, max: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(Math.max(v, 0), max) : 0);

/** A page's scan from an untrusted page, every field checked and bounded. Null when it is not one. */
export function cleanScan(raw: unknown, fallbackUrl: string): PageScan | null {
  const r = obj(raw);
  if (!r) return null;
  const icon = (x: unknown): IconLink | null => {
    const o = obj(x);
    const href = httpUrl(o?.href);
    return o && href ? { href, rel: one(o.rel, 60), sizes: one(o.sizes, 40), type: one(o.type, 40) } : null;
  };
  const fonts = obj(r.fonts);
  return {
    url: httpUrl(r.url) ?? fallbackUrl,
    title: one(r.title, 200),
    description: one(r.description, 400),
    siteName: one(r.siteName, 120),
    ogTitle: one(r.ogTitle, 200),
    ogDescription: one(r.ogDescription, 400),
    ogImage: httpUrl(r.ogImage),
    themeColor: one(r.themeColor, 64),
    appName: one(r.appName, 120),
    manifestName: one(r.manifestName, 120),
    icons: list(r.icons, 16, icon),
    manifest: list(r.manifest, 16, icon),
    logos: list(r.logos, 12, (x) => {
      const o = obj(x);
      if (!o) return null;
      const src = typeof o.src === 'string' && o.src.startsWith('data:image/') && o.src.length <= MAX_LOGO_CHARS ? o.src : httpUrl(o.src);
      const svg = typeof o.svg === 'string' && o.svg.length <= 80_000 ? o.svg : null;
      return src || svg ? { src: svg ? null : src, svg, alt: one(o.alt, 120), w: num(o.w, 10_000), h: num(o.h, 10_000), score: num(o.score, 100) } : null;
    }),
    jsonLd: list(r.jsonLd, 12, (x) => (typeof x === 'string' && x.trim() ? x.slice(0, 60_000) : null)),
    links: list(r.links, 400, (x) => {
      const o = obj(x);
      const href = typeof o?.href === 'string' && /^(https?:|tel:|mailto:)/i.test(o.href) && o.href.length <= 600 ? o.href : null;
      return o && href ? { href, text: one(o.text, 80) } : null;
    }),
    headings: list(r.headings, 60, (x) => one(x, 140) || null),
    nav: list(r.nav, 60, (x) => one(x, 60) || null),
    colors: list(r.colors, 600, (x) => (Array.isArray(x) && typeof x[0] === 'string' && typeof x[2] === 'string' ? ([x[0].slice(0, 64), num(x[1], 1_000_000), x[2].slice(0, 16)] as const) : null)),
    fonts: { heading: one(fonts?.heading, 60), body: one(fonts?.body, 60) },
    text: str(r.text, 24_000),
  };
}

// ── Addresses ───────────────────────────────────────────────────────────────

/** The address the owner typed, as a web address: https:// added, no spaces, a real host with a dot. Null when it is not one. */
export function normalizeSiteUrl(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const raw = input.trim();
  if (!raw || raw.length > 2048 || /\s/.test(raw)) return null;
  let u: URL;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!host.includes('.') || host.startsWith('.') || host.endsWith('.')) return null;
  u.hash = '';
  return u.href;
}

const bareHost = (host: string): string => host.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
export const hostOf = (url: string): string => { try { return bareHost(new URL(url).hostname); } catch { return ''; } };
export const sameSite = (url: string, host: string): boolean => hostOf(url) === bareHost(host);

const PAGE_WORDS: readonly (readonly [RegExp, number])[] = [
  [/\b(menus?|food|drinks)\b/, 10],
  [/\b(services?|treatments?|what we do|our work)\b/, 10],
  [/\b(pric(e|es|ing)|rates?|fees?|packages?)\b/, 10],
  [/\b(book|booking|appointments?|schedule|reserve|reservations?)\b/, 8],
  [/\b(shop|store|products?|catalog|order online|order)\b/, 7],
  [/\b(about|about us|our story|who we are)\b/, 6],
  [/\b(team|staff|stylists|barbers|our people|meet us|meet the team)\b/, 6],
  [/\b(contact|contact us|hours|locations?|visit|find us)\b/, 5],
];
const SKIP_PAGE = /\b(log ?in|sign ?in|sign ?up|register|account|cart|basket|checkout|privacy|terms|cookies?|policy|careers|jobs|blog|news|press|faq|wp admin|wp login|feed|tag|category|search|gift ?cards?)\b/;
const FILE = /\.(pdf|jpe?g|png|gif|webp|svg|zip|docx?|xlsx?|mp4|mov|mp3|ics)$/i;

/** The same-site pages worth reading after the home page: menus, services and prices first, then booking, shop, about, team, contact. */
export function pickPages(home: PageScan, host: string, max: number): string[] {
  const homeKey = pageKey(home.url);
  const scored = new Map<string, { url: string; score: number; at: number }>();
  home.links.forEach((link, at) => {
    let u: URL;
    try { u = new URL(link.href); } catch { return; }
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || !sameSite(u.href, host) || FILE.test(u.pathname)) return;
    u.hash = '';
    const key = pageKey(u.href);
    if (key === homeKey || scored.has(key)) return;
    let path = u.pathname;
    try { path = decodeURIComponent(path); } catch { /* as written */ }
    const words = `${link.text} ${path.replace(/[-_/.]+/g, ' ')}`.toLowerCase();
    if (SKIP_PAGE.test(words)) return;
    const score = PAGE_WORDS.reduce((s, [re, w]) => (re.test(words) ? Math.max(s, w) : s), 0);
    if (score > 0) scored.set(key, { url: u.href, score, at });
  });
  return [...scored.values()].sort((a, b) => b.score - a.score || a.at - b.at).slice(0, Math.max(0, max)).map((p) => p.url);
}
const pageKey = (url: string): string => { try { const u = new URL(url); return `${bareHost(u.hostname)}${u.pathname.replace(/\/+$/, '') || '/'}${u.search}`; } catch { return url; } };

// ── Colours ─────────────────────────────────────────────────────────────────

type Rgb = readonly [number, number, number];

/** A CSS colour (#rgb, #rrggbb, #rrggbbaa, rgb(), rgba(), space syntax) as an opaque #rrggbb; null for anything else or mostly see-through. */
export function cssHex(value: string): string | null {
  const v = value.trim().toLowerCase();
  let m = /^#([0-9a-f]{3,8})$/.exec(v);
  if (m) {
    const h = m[1]!;
    if (h.length === 3 || h.length === 4) {
      if (h.length === 4 && parseInt(h[3]! + h[3]!, 16) < 128) return null;
      return `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`;
    }
    if (h.length === 6) return `#${h}`;
    if (h.length === 8) return parseInt(h.slice(6), 16) < 128 ? null : `#${h.slice(0, 6)}`;
    return null;
  }
  m = /^rgba?\(\s*([\d.]+%?)[\s,]+([\d.]+%?)[\s,]+([\d.]+%?)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(v);
  if (!m) return null;
  const channel = (s: string) => Math.round(Math.min(255, Math.max(0, s.endsWith('%') ? (parseFloat(s) / 100) * 255 : parseFloat(s))));
  if (m[4] !== undefined) {
    const a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    if (!(a >= 0.5)) return null;
  }
  return toHex([channel(m[1]!), channel(m[2]!), channel(m[3]!)]);
}
export const rgbOf = (hex: string): Rgb => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
const toHex = (c: Rgb): string => `#${c.map((n) => n.toString(16).padStart(2, '0')).join('')}`;

/** How far apart two colours look: a weighted RGB distance ("redmean"), 0 to about 765. */
export function colorDistance(a: string, b: string): number {
  const [r1, g1, b1] = rgbOf(a);
  const [r2, g2, b2] = rgbOf(b);
  const rm = (r1 + r2) / 2;
  const dr = r1 - r2, dg = g1 - g2, db = b1 - b2;
  return Math.sqrt((2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db);
}

/** Near white, near black and grey: the paper and ink every site has, never its brand. */
export function isNeutral(hex: string): boolean {
  const [r255, g255, b255] = rgbOf(hex);
  const r = r255 / 255, g = g255 / 255, b = b255 / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const s = max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
  return l > 0.94 || l < 0.08 || s < 0.16 || max - min < 0.09;
}

export interface RankedColor { readonly hex: string; readonly weight: number; readonly roles: readonly string[] }

/** The site's own colours, most used first: near-alike shades merged, paper, ink and grey left out. */
export function rankColors(scans: readonly PageScan[]): RankedColor[] {
  const buckets: { hex: string; weight: number; top: number; roles: Set<string> }[] = [];
  scans.forEach((scan, page) => {
    // The home page says the most about the brand.
    const scale = page === 0 ? 1 : 0.5;
    for (const [css, weight, role] of scan.colors) {
      const hex = cssHex(css);
      if (!hex || isNeutral(hex) || weight <= 0) continue;
      const w = weight * scale;
      const near = buckets.find((b) => colorDistance(b.hex, hex) < 36);
      if (near) {
        near.weight += w;
        near.roles.add(role);
        if (w > near.top) { near.top = w; near.hex = hex; }
      } else buckets.push({ hex, weight: w, top: w, roles: new Set([role]) });
    }
  });
  return buckets.sort((a, b) => b.weight - a.weight).slice(0, 8).map((b) => ({ hex: b.hex, weight: Math.round(b.weight * 10) / 10, roles: [...b.roles] }));
}

/** How much of a page its body counts for, in the weights sections carry (one full window of a section is about 600). */
const BODY_WEIGHT = 600;

/**
 * What the home page is painted on: the colour behind most of it. Sections, the header and the footer count by their
 * size; the body counts for a full window, and a body that paints nothing is the browser's own white. So a white page
 * with a coloured band stays white, and a site drawn on black is black. Null only when the page gave no colours at all.
 */
export function pagePaper(scan: PageScan | undefined): string | null {
  if (!scan || !scan.colors.length) return null;
  const buckets: { hex: string; weight: number; top: number }[] = [];
  const add = (hex: string, w: number) => {
    const near = buckets.find((b) => colorDistance(b.hex, hex) < 24);
    if (near) { near.weight += w; if (w > near.top) { near.top = w; near.hex = hex; } } else buckets.push({ hex, weight: w, top: w });
  };
  let body = false;
  for (const [css, weight, role] of scan.colors) {
    if (role !== 'bg' && role !== 'page') continue;
    const hex = cssHex(css);
    if (!hex) continue;
    if (role === 'page') body = true;
    add(hex, role === 'page' ? BODY_WEIGHT : weight);
  }
  if (!body) add('#ffffff', BODY_WEIGHT);
  return buckets.sort((a, b) => b.weight - a.weight)[0]!.hex;
}

/** Primary (most used), secondary (the next clearly different one) and accent (what the buttons are painted in). */
export function brandColors(palette: readonly RankedColor[]): SiteFindings['colors'] {
  const primary = palette[0]?.hex ?? null;
  const secondary = palette.find((c) => primary && colorDistance(c.hex, primary) >= 80)?.hex ?? null;
  const button = palette.find((c) => c.roles.includes('button') || c.roles.includes('theme'))?.hex ?? null;
  return { primary, secondary, accent: button ?? secondary ?? primary };
}

// ── Structured data (schema.org JSON-LD) ────────────────────────────────────

export interface LdBusiness {
  readonly name: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  readonly address: string | null;
  readonly hours: string[];
  readonly offerings: SiteOffering[];
  readonly staff: string[];
  readonly sameAs: string[];
  readonly logo: string | null;
  readonly description: string | null;
}

const NOT_BUSINESS = /^(WebSite|WebPage|BreadcrumbList|ListItem|ImageObject|Article|BlogPosting|NewsArticle|Person|Offer|AggregateOffer|SearchAction|ReadAction|SiteNavigationElement|FAQPage|Question|Answer|VideoObject|CollectionPage|ItemList|Review|AggregateRating|Rating|Event|PostalAddress|GeoCoordinates|OpeningHoursSpecification|ContactPoint|Menu|MenuSection|MenuItem|OfferCatalog|Product|Service|Brand|Thing)$/;
const typesOf = (node: Record<string, unknown>): string[] => (Array.isArray(node['@type']) ? node['@type'] : [node['@type']]).filter((t): t is string => typeof t === 'string').map((t) => t.replace(/^https?:\/\/schema\.org\//, ''));
const textOf = (v: unknown, max: number): string | null => {
  if (typeof v === 'string' || typeof v === 'number') return one(String(v), max) || null;
  if (Array.isArray(v)) return textOf(v[0], max);
  return null;
};

function ldNodes(blocks: readonly string[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const visit = (v: unknown, depth: number) => {
    if (depth > 3 || out.length > 200) return;
    if (Array.isArray(v)) { for (const x of v.slice(0, 100)) visit(x, depth + 1); return; }
    const o = obj(v);
    if (!o) return;
    out.push(o);
    if (o['@graph']) visit(o['@graph'], depth + 1);
  };
  for (const block of blocks) {
    try { visit(JSON.parse(block), 0); } catch { /* a broken block says nothing */ }
  }
  return out;
}

/** Cents from a schema.org price ("45", "45.00", "$45", 45). Null for anything else. */
export function priceCents(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1_000_000) return Math.round(v * 100);
  if (typeof v !== 'string') return null;
  const m = /^\s*[$€£]?\s*(\d{1,6}(?:,\d{3})*)(?:\.(\d{1,2}))?\s*$/.exec(v);
  if (!m) return null;
  return parseInt(m[1]!.replace(/,/g, ''), 10) * 100 + (m[2] ? parseInt(m[2].padEnd(2, '0'), 10) : 0);
}

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
const DAY_OF: Record<string, number> = { mo: 0, tu: 1, we: 2, th: 3, fr: 4, sa: 5, su: 6 };
const dayIndex = (v: string): number | null => {
  const d = DAY_OF[v.replace(/^https?:\/\/schema\.org\//i, '').slice(0, 2).toLowerCase()];
  return d === undefined ? null : d;
};
/** "09:00" → "9am", "17:30" → "5:30pm". */
export function clockWords(time: string): string | null {
  const m = /^(\d{1,2}):?(\d{2})?/.exec(time.trim());
  if (!m) return null;
  const h = parseInt(m[1]!, 10), min = m[2] ? parseInt(m[2], 10) : 0;
  if (h > 24 || min > 59) return null;
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return `${hour12}${min ? `:${String(min).padStart(2, '0')}` : ''}${h % 24 < 12 ? 'am' : 'pm'}`;
}
const dayRange = (days: number[]): string => {
  const sorted = [...new Set(days)].sort((a, b) => a - b);
  const run = sorted.length > 2 && sorted.every((d, i) => i === 0 || d === sorted[i - 1]! + 1);
  return run ? `${DAYS[sorted[0]!]}–${DAYS[sorted[sorted.length - 1]!]}` : sorted.map((d) => DAYS[d]).join(', ');
};
const span = (opens: string, closes: string): string | null => {
  if (/^00:00/.test(opens) && /^(23:59|24:00)/.test(closes)) return 'open 24 hours';
  const a = clockWords(opens), b = clockWords(closes);
  return a && b ? `${a}–${b}` : null;
};

/** schema.org openingHours ("Mo-Fr 09:00-17:00") and openingHoursSpecification, as plain lines. */
export function ldHours(node: Record<string, unknown>): string[] {
  const lines: string[] = [];
  const strings = (Array.isArray(node.openingHours) ? node.openingHours : [node.openingHours]).filter((s): s is string => typeof s === 'string');
  for (const s of strings.slice(0, 14)) {
    for (const part of s.split(/\s*[,;]\s*(?=[A-Za-z]{2})/)) {
      const m = /^([A-Za-z]{2})(?:\s*-\s*([A-Za-z]{2}))?\s+(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/.exec(part.trim());
      if (!m) continue;
      const from = dayIndex(m[1]!), to = m[2] ? dayIndex(m[2]) : from;
      const times = span(m[3]!, m[4]!);
      if (from === null || to === null || !times) continue;
      const days: number[] = [];
      for (let d = from; days.length < 7; d = (d + 1) % 7) { days.push(d); if (d === to) break; }
      lines.push(`${dayRange(days)} ${times}`);
    }
  }
  const specs = (Array.isArray(node.openingHoursSpecification) ? node.openingHoursSpecification : [node.openingHoursSpecification]).map(obj).filter((o): o is Record<string, unknown> => o !== null);
  const byTimes = new Map<string, number[]>();
  for (const spec of specs.slice(0, 21)) {
    const days = (Array.isArray(spec.dayOfWeek) ? spec.dayOfWeek : [spec.dayOfWeek]).filter((d): d is string => typeof d === 'string').map(dayIndex).filter((d): d is number => d !== null);
    const times = typeof spec.opens === 'string' && typeof spec.closes === 'string' ? span(spec.opens, spec.closes) : null;
    if (!days.length || !times) continue;
    byTimes.set(times, [...(byTimes.get(times) ?? []), ...days]);
  }
  for (const [times, days] of [...byTimes].sort((a, b) => Math.min(...a[1]) - Math.min(...b[1]))) lines.push(`${dayRange(days)} ${times}`);
  return [...new Set(lines)].slice(0, MAX_HOURS);
}

const minutesOf = (v: unknown): number | null => {
  if (typeof v !== 'string') return null;
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?$/i.exec(v.trim());
  if (!m || (!m[1] && !m[2])) return null;
  const total = (m[1] ? parseInt(m[1], 10) * 60 : 0) + (m[2] ? parseInt(m[2], 10) : 0);
  return total > 0 && total <= 24 * 60 ? total : null;
};

function ldOfferings(node: Record<string, unknown>): SiteOffering[] {
  const out: SiteOffering[] = [];
  const add = (name: unknown, price: unknown, group: string | null, minutes: unknown) => {
    const n = textOf(name, 60);
    if (n && out.length < MAX_OFFERINGS) out.push({ name: n, priceCents: priceCents(price), minutes: minutesOf(minutes), group });
  };
  const priceIn = (offers: unknown): unknown => {
    const o = obj(Array.isArray(offers) ? offers[0] : offers);
    return o ? (o.price ?? obj(o.priceSpecification)?.price ?? o.lowPrice) : undefined;
  };
  const offer = (v: unknown, group: string | null, depth: number) => {
    if (depth > 4) return;
    if (Array.isArray(v)) { for (const x of v.slice(0, 60)) offer(x, group, depth); return; }
    const o = obj(v);
    if (!o) return;
    const types = typesOf(o);
    if (types.includes('OfferCatalog')) { offer(o.itemListElement, textOf(o.name, 40) ?? group, depth + 1); return; }
    if (types.includes('ListItem')) { offer(o.item, group, depth + 1); return; }
    const item = obj(o.itemOffered);
    if (item) { add(item.name, o.price ?? obj(o.priceSpecification)?.price ?? priceIn(item.offers), group, item.duration ?? o.duration); return; }
    add(o.name, o.price ?? obj(o.priceSpecification)?.price ?? priceIn(o.offers), group, o.duration);
  };
  offer(node.makesOffer, null, 0);
  offer(node.hasOfferCatalog, null, 0);
  // A restaurant's menu: sections of items, each with its price.
  const menus = (Array.isArray(node.hasMenu) ? node.hasMenu : [node.hasMenu]).map(obj).filter((m): m is Record<string, unknown> => m !== null);
  for (const menu of menus.slice(0, 3)) {
    const sections = (Array.isArray(menu.hasMenuSection) ? menu.hasMenuSection : [menu.hasMenuSection]).map(obj).filter((s): s is Record<string, unknown> => s !== null);
    for (const section of sections.slice(0, 20)) {
      const items = (Array.isArray(section.hasMenuItem) ? section.hasMenuItem : [section.hasMenuItem]).map(obj).filter((i): i is Record<string, unknown> => i !== null);
      for (const item of items.slice(0, 60)) add(item.name, priceIn(item.offers), textOf(section.name, 40), undefined);
    }
  }
  return out;
}

const personNames = (v: unknown): string[] =>
  (Array.isArray(v) ? v : [v]).map((p) => (typeof p === 'string' ? p : textOf(obj(p)?.name, 40))).filter((n): n is string => Boolean(n && n.length >= 2));

const addressText = (v: unknown): string | null => {
  if (typeof v === 'string') return one(v, 160) || null;
  const a = obj(Array.isArray(v) ? v[0] : v);
  if (!a) return null;
  const region = [textOf(a.addressRegion, 40), textOf(a.postalCode, 20)].filter(Boolean).join(' ');
  const parts = [textOf(a.streetAddress, 100), textOf(a.addressLocality, 60), region].filter((p): p is string => Boolean(p));
  return parts.length ? parts.join(', ') : null;
};

/** The business the pages describe in their structured data, or null when none does. */
export function ldBusiness(blocks: readonly string[]): LdBusiness | null {
  const nodes = ldNodes(blocks);
  const fields = (n: Record<string, unknown>) => ['name', 'telephone', 'address', 'openingHours', 'openingHoursSpecification', 'makesOffer', 'hasOfferCatalog', 'hasMenu', 'logo', 'email'].filter((k) => n[k] !== undefined).length;
  const businesses = nodes.filter((n) => {
    const types = typesOf(n);
    if (types.length && types.every((t) => NOT_BUSINESS.test(t))) return false;
    return types.length > 0 || n.telephone !== undefined || n.address !== undefined;
  }).sort((a, b) => fields(b) - fields(a));
  const node = businesses[0];
  const products = nodes.filter((n) => typesOf(n).some((t) => t === 'Product' || t === 'Service'));
  if (!node && !products.length) return null;
  const offerings = node ? ldOfferings(node) : [];
  for (const p of products.slice(0, MAX_OFFERINGS)) {
    const name = textOf(p.name, 60);
    const offers = obj(Array.isArray(p.offers) ? p.offers[0] : p.offers);
    if (name && offerings.length < MAX_OFFERINGS) offerings.push({ name, priceCents: priceCents(offers?.price ?? offers?.lowPrice), minutes: minutesOf(p.duration), group: null });
  }
  const logo = node ? (typeof node.logo === 'string' ? node.logo : textOf(obj(node.logo)?.url ?? obj(node.logo)?.contentUrl, 2048)) : null;
  const email = node ? textOf(node.email, 120)?.replace(/^mailto:/i, '') ?? null : null;
  return {
    name: node ? textOf(node.name, 80) : null,
    phone: node ? textOf(node.telephone, 40) : null,
    email: email && EMAIL.test(email) ? email.toLowerCase() : null,
    address: node ? addressText(node.address) : null,
    hours: node ? ldHours(node) : [],
    offerings,
    staff: node ? [...personNames(node.employee), ...personNames(node.founder)].slice(0, MAX_STAFF) : [],
    sameAs: node ? (Array.isArray(node.sameAs) ? node.sameAs : [node.sameAs]).filter((s): s is string => typeof s === 'string').slice(0, 20) : [],
    logo: logo ? httpUrl(logo) : null,
    description: node ? textOf(node.description, 300) : null,
  };
}

// ── What the pages state outright ───────────────────────────────────────────

const EMAIL = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const SOCIAL_HOSTS: readonly (readonly [RegExp, SocialNetwork])[] = [
  [/(^|\.)facebook\.com$/, 'facebook'], [/(^|\.)instagram\.com$/, 'instagram'], [/(^|\.)(twitter|x)\.com$/, 'x'], [/(^|\.)tiktok\.com$/, 'tiktok'],
  [/(^|\.)youtube\.com$|^youtu\.be$/, 'youtube'], [/(^|\.)linkedin\.com$/, 'linkedin'], [/(^|\.)yelp\.[a-z.]+$/, 'yelp'], [/(^|\.)pinterest\.[a-z.]+$/, 'pinterest'],
  [/(^|\.)threads\.net$/, 'threads'], [/^(g\.page|maps\.app\.goo\.gl)$/, 'google'],
];
/** The social network a link is a profile on, or null (share buttons and plain home pages are not profiles). */
export function socialOf(href: string): SocialNetwork | null {
  let u: URL;
  try { u = new URL(href); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = bareHost(u.hostname);
  const hit = SOCIAL_HOSTS.find(([re]) => re.test(host));
  if (!hit) return null;
  if (/\/(sharer|share|intent|dialog|plugins)\b|\/share\.php/i.test(u.pathname) || u.pathname.replace(/\/+$/, '') === '') return hit[1] === 'google' ? hit[1] : null;
  return hit[1];
}

/** A phone number's digits, the US country code dropped, or null when it is too short or too long to be one. */
export function phoneDigits(value: string): string | null {
  let d = value.replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('1')) d = d.slice(1);
  return d.length >= 7 && d.length <= 15 ? d : null;
}
const phoneWords = (digits: string, said: string): string => {
  const shown = one(said, 40);
  if (shown && phoneDigits(shown) === digits) return shown;
  return digits.length === 10 ? `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}` : `+${digits}`;
};

const GENERIC_TITLE = /^(home|homepage|home page|welcome|official site|official website|index|main)$/i;
/** The business's name from a page title ("Home | Joe's Bakery" → "Joe's Bakery"), preferring the part that matches the address. */
export function nameFromTitle(title: string, host: string): string | null {
  const parts = title.split(/\s+[|–—·•:~-]\s+|\s*\|\s*/).map((p) => p.trim()).filter((p) => p && !GENERIC_TITLE.test(p) && p.length <= 60);
  if (!parts.length) return null;
  const label = bareHost(host).split('.')[0]!.replace(/[^a-z0-9]/g, '');
  const squash = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');
  return parts.find((p) => { const s = squash(p); return s.length >= 3 && (label.includes(s) || s.includes(label)); }) ?? parts[0]!;
}

export interface SiteFacts {
  readonly url: string;
  readonly host: string;
  readonly name: string | null;
  readonly description: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  readonly address: string | null;
  readonly hours: readonly string[];
  readonly offerings: readonly SiteOffering[];
  readonly staff: readonly string[];
  readonly socials: readonly { readonly network: SocialNetwork; readonly url: string }[];
  /** Logos to try, best first: an inline SVG or an image address. */
  readonly logos: readonly ({ readonly svg: string } | { readonly src: string })[];
  readonly palette: readonly RankedColor[];
  readonly colors: SiteFindings['colors'];
  readonly paper: string | null;
  readonly fonts: { readonly heading: string | null; readonly body: string | null };
  readonly pages: readonly { readonly url: string; readonly title: string }[];
}

const GENERIC_FONT = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-sans-serif|ui-serif|ui-monospace|ui-rounded|-apple-system|blinkmacsystemfont|inherit|initial|times new roman|times|arial|helvetica|helvetica neue|segoe ui)$/i;
const fontName = (f: string): string | null => (f && !GENERIC_FONT.test(f.trim()) ? f.trim() : null);
const iconSize = (sizes: string): number => Math.max(0, ...sizes.split(/\s+/).map((s) => parseInt(s.split('x')[0] ?? '', 10)).filter(Number.isFinite));

/** Everything the pages state outright, no model involved: the home page is scans[0]. */
export function readSite(scans: readonly PageScan[]): SiteFacts {
  const home = scans[0]!;
  const host = hostOf(home.url);
  const ld = ldBusiness(scans.flatMap((s) => s.jsonLd));
  const links = scans.flatMap((s) => s.links);
  const tel = links.find((l) => /^tel:/i.test(l.href) && phoneDigits(decodeSafe(l.href.slice(4))));
  const mail = links.map((l) => (/^mailto:/i.test(l.href) ? decodeSafe(l.href.slice(7)).split('?')[0]!.trim().toLowerCase() : '')).find((e) => EMAIL.test(e)) ?? null;
  const ldPhone = ld?.phone ? phoneDigits(ld.phone) : null;
  const telDigits = tel ? phoneDigits(decodeSafe(tel.href.slice(4))) : null;
  const phone = ldPhone ? phoneWords(ldPhone, ld!.phone!) : telDigits ? phoneWords(telDigits, tel!.text) : null;

  const socials = new Map<SocialNetwork, string>();
  for (const href of [...(ld?.sameAs ?? []), ...links.map((l) => l.href)]) {
    const network = socialOf(href);
    if (network && !socials.has(network)) socials.set(network, href.split('#')[0]!);
  }

  const logos: ({ svg: string } | { src: string })[] = [];
  const seen = new Set<string>();
  const push = (l: { svg: string } | { src: string }) => {
    const key = 'svg' in l ? l.svg.slice(0, 400) : l.src;
    if (!seen.has(key)) { seen.add(key); logos.push(l); }
  };
  if (ld?.logo) push({ src: ld.logo });
  for (const c of [...home.logos].sort((a, b) => b.score - a.score)) {
    if (c.w && c.h && Math.max(c.w, c.h) < 20) continue;
    if (c.svg) push({ svg: c.svg });
    else if (c.src) push({ src: c.src });
  }
  // Then the site's app icons, biggest first: an apple-touch-icon is a square logo on most sites.
  const icons = [...home.manifest, ...home.icons].filter((i) => !/mask-icon/.test(i.rel) && !/\.ico(\?|$)/i.test(i.href));
  for (const i of icons.sort((a, b) => (iconSize(b.sizes) || (/apple-touch/.test(b.rel) ? 180 : 0)) - (iconSize(a.sizes) || (/apple-touch/.test(a.rel) ? 180 : 0)))) {
    if ((iconSize(i.sizes) || (/apple-touch/.test(i.rel) ? 180 : 64)) >= 64) push({ src: i.href });
  }
  if (home.ogImage && /logo/i.test(home.ogImage)) push({ src: home.ogImage });

  const palette = rankColors(scans);
  const description = ld?.description || home.description || home.ogDescription || null;
  return {
    url: home.url,
    host,
    name: ld?.name || home.siteName || home.manifestName || home.appName || nameFromTitle(home.ogTitle || home.title, host),
    description: description ? one(description, 300) : null,
    phone,
    email: ld?.email ?? mail,
    address: ld?.address ?? null,
    hours: ld?.hours ?? [],
    offerings: ld?.offerings ?? [],
    staff: ld?.staff ?? [],
    socials: [...socials].map(([network, url]) => ({ network, url })),
    logos: logos.slice(0, 8),
    palette,
    colors: brandColors(palette),
    paper: pagePaper(home),
    fonts: { heading: fontName(home.fonts.heading), body: fontName(home.fonts.body) },
    pages: scans.map((s) => ({ url: s.url, title: s.title })),
  };
}
const decodeSafe = (s: string): string => { try { return decodeURIComponent(s); } catch { return s; } };

// ── Checking what the model read against the pages ──────────────────────────

const normalize = (s: string): string =>
  s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[’‘`´]/g, "'").replace(/&amp;/g, '&').replace(/[^a-z0-9$@.'&+:\s-]/g, ' ').replace(/\s+/g, ' ').trim();
const tokensOf = (s: string): string[] => normalize(s).split(/[\s.,;:!?()[\]{}"/|–—-]+/).map((t) => t.replace(/^'+|'+$/g, '')).filter((t) => t.length >= 2 || /^\d$/.test(t));
const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'our', 'your', 'you', 'are', 'that', 'this', 'into', 'its', 'of', 'in', 'on', 'at', 'to', 'an', 'by', 'we', 'is', 'or']);

/** Everything the pages say, ready to check claims against. */
export interface Corpus {
  readonly text: string;
  readonly tokens: ReadonlySet<string>;
  /** Amounts written with a currency sign ($45, €12.50), in cents. */
  readonly prices: ReadonlySet<number>;
  /** Every amount written at all, in cents (used only when the site writes no currency sign anywhere). */
  readonly amounts: ReadonlySet<number>;
  readonly minutes: ReadonlySet<number>;
  /** Clock times ("9", "9:30") as written. */
  readonly times: ReadonlySet<string>;
  readonly phones: ReadonlySet<string>;
  readonly emails: ReadonlySet<string>;
  readonly links: ReadonlySet<string>;
}

const linkKey = (href: string): string => { try { const u = new URL(href); return `${bareHost(u.hostname)}${u.pathname.replace(/\/+$/, '').toLowerCase()}`; } catch { return ''; } };

export function corpusOf(scans: readonly PageScan[], extra: readonly string[] = []): Corpus {
  const raw = [
    ...scans.flatMap((s) => [s.title, s.description, s.ogTitle, s.ogDescription, s.siteName, s.manifestName, ...s.headings, ...s.nav, s.text, ...s.jsonLd, ...s.links.map((l) => `${l.text} ${l.href}`)]),
    ...extra,
  ].join('\n');
  const prices = new Set<number>(), amounts = new Set<number>(), minutes = new Set<number>(), times = new Set<string>(), phones = new Set<string>(), emails = new Set<string>();
  for (const m of raw.matchAll(/([$€£]\s?)?(\d{1,3}(?:,\d{3})+|\d{1,6})(?:\.(\d{1,2}))?(?!\d)/g)) {
    const cents = parseInt(m[2]!.replace(/,/g, ''), 10) * 100 + (m[3] ? parseInt(m[3].padEnd(2, '0'), 10) : 0);
    amounts.add(cents);
    if (m[1]) prices.add(cents);
  }
  // Prices in structured data ("price": "45.00") are the site's own too.
  for (const m of raw.matchAll(/"(?:price|lowPrice|highPrice)"\s*:\s*"?(\d{1,6}(?:\.\d{1,2})?)"?/g)) { const c = priceCents(m[1]!); if (c !== null) prices.add(c); }
  for (const m of raw.matchAll(/(\d{1,3})\s?-?\s?(?:min|mins|minutes)\b/gi)) minutes.add(parseInt(m[1]!, 10));
  for (const m of raw.matchAll(/(\d{1,2}(?:\.\d)?)\s?-?\s?(?:h|hr|hrs|hour|hours)\b/gi)) minutes.add(Math.round(parseFloat(m[1]!) * 60));
  for (const m of raw.matchAll(/PT(?:(\d+)H)?(?:(\d+)M)?/g)) { const t = (m[1] ? parseInt(m[1], 10) * 60 : 0) + (m[2] ? parseInt(m[2], 10) : 0); if (t) minutes.add(t); }
  for (const m of raw.matchAll(/\b(\d{1,2})(?::(\d{2}))?\s?(?:am|pm|a\.m\.|p\.m\.)?/gi)) {
    const h = parseInt(m[1]!, 10);
    times.add(String(h));
    if (m[2]) times.add(`${h}:${m[2]}`);
    if (h > 12) times.add(String(h - 12));
  }
  // Phone numbers as people write them: North American (303) 555-0199 / 303.555.0199, or international +44 20 7946 0958.
  for (const m of raw.matchAll(/(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]\d{4}\b|\+\d{1,3}[\s.-]?\(?\d{1,4}\)?(?:[\s.-]?\d{2,4}){2,4}\b/g)) {
    const d = phoneDigits(m[0]);
    if (d) phones.add(d);
  }
  for (const m of raw.matchAll(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi)) emails.add(m[0].toLowerCase());
  const links = new Set(scans.flatMap((s) => s.links.map((l) => linkKey(l.href))).filter(Boolean));
  return { text: normalize(raw), tokens: new Set(tokensOf(raw)), prices, amounts, minutes, times, phones, emails, links };
}

/** True when the pages say this: word for word, or nearly every word of it (and every number in it). */
export function saysWords(value: string, corpus: Corpus, share = 0.8): boolean {
  const n = normalize(value);
  if (!n) return false;
  if (n.length >= 3 && corpus.text.includes(n)) return true;
  const words = tokensOf(value);
  if (!words.length) return false;
  if (words.some((w) => /\d/.test(w) && !corpus.tokens.has(w))) return false;
  const found = words.filter((w) => corpus.tokens.has(w)).length;
  return found >= Math.ceil(words.length * share);
}
export function saysPrice(cents: number, corpus: Corpus): boolean {
  return corpus.prices.has(cents) || (corpus.prices.size === 0 && corpus.amounts.has(cents));
}
const DAY_WORD = /\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*|\b(daily|every ?day|weekdays|weekends)\b/gi;
/** An hours line is kept only when its days are named on the pages and every time in it is written there. */
export function saysHours(line: string, corpus: Corpus): boolean {
  const days = [...line.matchAll(DAY_WORD)].map((m) => m[0].toLowerCase().slice(0, 3));
  if (!days.length || !days.every((d) => [...corpus.tokens].some((t) => t.startsWith(d)) || corpus.text.includes(d))) return false;
  const times = [...line.matchAll(/(\d{1,2})(?::(\d{2}))?/g)].map((m) => (m[2] && m[2] !== '00' ? `${parseInt(m[1]!, 10)}:${m[2]}` : String(parseInt(m[1]!, 10))));
  if (!times.length) return /closed/i.test(line) && corpus.tokens.has('closed');
  return times.every((t) => corpus.times.has(t));
}

// ── Merging ─────────────────────────────────────────────────────────────────

const hexOrNull = (v: unknown): string | null => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v.trim()) ? v.trim().toLowerCase() : null);
/** A colour the model chose, kept only when the site paints with it (snapped to the site's own shade). */
const snapColor = (v: unknown, palette: readonly RankedColor[]): string | null => {
  const hex = hexOrNull(v);
  if (!hex) return null;
  let best: RankedColor | null = null;
  for (const c of palette) if (colorDistance(c.hex, hex) <= 60 && (!best || colorDistance(c.hex, hex) < colorDistance(best.hex, hex))) best = c;
  return best?.hex ?? null;
};
const strings = (v: unknown, max: number): string[] => (Array.isArray(v) ? v.slice(0, max * 2).filter((x): x is string => typeof x === 'string').map((s) => one(s, 200)).filter(Boolean) : []);

/**
 * The findings: what the pages state outright first, then what the model read, each claim kept only when the pages
 * back it. `model` is the model's JSON object, or null when it did not read the site (signed out, out of allowance).
 */
export function mergeFindings(facts: SiteFacts, model: Record<string, unknown> | null, corpus: Corpus, extra: { logo: string | null; note: string | null }): SiteFindings {
  const m = model ?? {};
  const said = (v: unknown, max: number, share = 0.8): string | null => {
    const s = typeof v === 'string' ? one(v, max) : '';
    return s && saysWords(s, corpus, share) ? s : null;
  };

  const name = facts.name ?? said(m.name, 80, 1);
  const kindRaw = typeof m.kind === 'string' ? one(m.kind, 80) : '';
  // What the business is, in Morf's words: kept when it names something the pages talk about.
  const kind = kindRaw && tokensOf(kindRaw).some((t) => t.length >= 4 && !STOP.has(t) && corpus.tokens.has(t)) ? kindRaw : null;
  const firstSentence = facts.description ? (/^(.{20,140}?[.!?])(\s|$)/.exec(facts.description)?.[1] ?? (facts.description.length <= 140 ? facts.description : null)) : null;
  const tagline = said(m.tagline, 140, 0.85) ?? firstSentence;

  const aiPhone = typeof m.phone === 'string' ? phoneDigits(m.phone) : null;
  const phone = facts.phone ?? (aiPhone && corpus.phones.has(aiPhone) ? one(m.phone, 40) : null);
  const aiEmail = typeof m.email === 'string' ? m.email.trim().toLowerCase().replace(/^mailto:/, '') : '';
  const email = facts.email ?? (EMAIL.test(aiEmail) && corpus.emails.has(aiEmail) ? aiEmail : null);
  const aiAddress = typeof m.address === 'string' ? one(m.address, 160) : '';
  const address = facts.address ?? (aiAddress && saysWords(aiAddress, corpus, 0.8) ? aiAddress : null);
  const hours = facts.hours.length ? [...facts.hours] : strings(m.hours, MAX_HOURS).map((h) => one(h, 80)).filter((h) => saysHours(h, corpus)).slice(0, MAX_HOURS);

  const offerings: SiteOffering[] = [];
  const seen = new Set<string>();
  const keep = (o: SiteOffering) => {
    const key = normalize(o.name);
    if (!key || seen.has(key) || offerings.length >= MAX_OFFERINGS) return;
    seen.add(key);
    offerings.push(o);
  };
  for (const o of facts.offerings) keep(o);
  for (const raw of Array.isArray(m.offerings) ? m.offerings.slice(0, MAX_OFFERINGS * 2) : []) {
    const o = obj(raw);
    const offeringName = o ? said(o.name, 60, 0.75) : null;
    if (!o || !offeringName) continue;
    const cents = typeof o.priceCents === 'number' && Number.isInteger(o.priceCents) && o.priceCents >= 0 && o.priceCents < 100_000_000 ? o.priceCents : null;
    const minutes = typeof o.minutes === 'number' && Number.isInteger(o.minutes) && o.minutes > 0 && o.minutes <= 24 * 60 ? o.minutes : null;
    keep({
      name: offeringName,
      priceCents: cents !== null && saysPrice(cents, corpus) ? cents : null,
      minutes: minutes !== null && corpus.minutes.has(minutes) ? minutes : null,
      group: said(o.group, 40, 1),
    });
  }

  const staff = [...new Set([...facts.staff, ...strings(m.staff, MAX_STAFF).map((s) => one(s, 40)).filter((s) => s.length >= 2 && s.split(' ').length <= 4 && corpus.text.includes(normalize(s)))])].slice(0, MAX_STAFF);

  const socials = new Map(facts.socials.map((s) => [s.network, s.url] as const));
  for (const url of strings(m.socials, 12)) {
    const network = socialOf(url);
    if (network && !socials.has(network) && corpus.links.has(linkKey(url))) socials.set(network, url);
  }

  const ai = obj(m.colors);
  const colors = {
    primary: snapColor(ai?.primary, facts.palette) ?? facts.colors.primary,
    secondary: snapColor(ai?.secondary, facts.palette) ?? facts.colors.secondary,
    accent: snapColor(ai?.accent, facts.palette) ?? facts.colors.accent,
  };
  const mood = typeof m.fontMood === 'string' && (FONT_MOODS as readonly string[]).includes(m.fontMood) ? (m.fontMood as FontMood) : null;

  return {
    url: facts.url,
    host: facts.host,
    name,
    kind,
    tagline,
    logo: extra.logo,
    colors,
    palette: facts.palette.map((c) => c.hex),
    paper: facts.paper,
    fonts: { heading: facts.fonts.heading, body: facts.fonts.body, mood },
    phone,
    email,
    address,
    hours,
    offerings,
    staff,
    socials: [...socials].map(([network, url]) => ({ network, url })),
    pages: facts.pages.map((p) => ({ url: p.url, title: one(p.title, 120) })),
    read: model ? 'full' : 'basic',
    note: extra.note,
  };
}

// ── Checking findings that crossed IPC ──────────────────────────────────────

const LOGO_DATA = /^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/;
export const isLogoDataUrl = (v: unknown): v is string => typeof v === 'string' && v.length <= MAX_LOGO_CHARS && LOGO_DATA.test(v);

/** Findings as the renderer receives them, every field checked; null when it is not findings at all. */
export function parseSiteFindings(raw: unknown): SiteFindings | null {
  const r = obj(raw);
  const url = httpUrl(r?.url);
  if (!r || !url) return null;
  const maybe = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? one(v, max) : null);
  const colors = obj(r.colors);
  const fonts = obj(r.fonts);
  return {
    url,
    host: hostOf(url),
    name: maybe(r.name, 80),
    kind: maybe(r.kind, 80),
    tagline: maybe(r.tagline, 140),
    logo: isLogoDataUrl(r.logo) ? r.logo : null,
    colors: { primary: hexOrNull(colors?.primary), secondary: hexOrNull(colors?.secondary), accent: hexOrNull(colors?.accent) },
    palette: list(r.palette, 8, hexOrNull),
    paper: hexOrNull(r.paper),
    fonts: { heading: maybe(fonts?.heading, 60), body: maybe(fonts?.body, 60), mood: typeof fonts?.mood === 'string' && (FONT_MOODS as readonly string[]).includes(fonts.mood) ? (fonts.mood as FontMood) : null },
    phone: maybe(r.phone, 40),
    email: typeof r.email === 'string' && EMAIL.test(r.email) ? r.email.toLowerCase() : null,
    address: maybe(r.address, 160),
    hours: list(r.hours, MAX_HOURS, (h) => maybe(h, 80)),
    offerings: list(r.offerings, MAX_OFFERINGS, (x) => {
      const o = obj(x);
      const n = maybe(o?.name, 60);
      if (!o || !n) return null;
      const int = (v: unknown, max: number) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max ? v : null);
      return { name: n, priceCents: int(o.priceCents, 99_999_999), minutes: int(o.minutes, 24 * 60), group: maybe(o.group, 40) };
    }),
    staff: list(r.staff, MAX_STAFF, (s) => maybe(s, 40)),
    socials: list(r.socials, SOCIAL_NETWORKS.length, (x) => {
      const o = obj(x);
      const u = httpUrl(o?.url);
      return o && u && (SOCIAL_NETWORKS as readonly unknown[]).includes(o.network) ? { network: o.network as SocialNetwork, url: u } : null;
    }),
    pages: list(r.pages, 8, (x) => { const o = obj(x); const u = httpUrl(o?.url); return o && u ? { url: u, title: one(o.title, 120) } : null; }),
    read: r.read === 'full' ? 'full' : 'basic',
    note: maybe(r.note, 200),
  };
}

/** What a business's own site (the instant lane, shared/desktop-canvas.ts) can show from the findings. */
export function siteFactsOf(findings: SiteFindings): { tagline?: string; hours?: string; offerings?: { name: string; price: number; group?: string; minutes?: number }[]; staff?: string[] } {
  const offerings = findings.offerings
    .filter((o): o is SiteOffering & { priceCents: number } => o.priceCents !== null)
    .slice(0, 40)
    .map((o) => ({ name: o.name.slice(0, 60), price: o.priceCents / 100, ...(o.group ? { group: o.group.slice(0, 40) } : {}), ...(o.minutes ? { minutes: o.minutes } : {}) }));
  const hours = findings.hours.join('; ').slice(0, 80);
  return {
    ...(findings.tagline ? { tagline: findings.tagline.slice(0, 140) } : {}),
    ...(hours ? { hours } : {}),
    ...(offerings.length ? { offerings } : {}),
    ...(findings.staff.length ? { staff: findings.staff.map((s) => s.slice(0, 40)).slice(0, 12) } : {}),
  };
}

/** "$45" or "$12.50". */
export const priceWords = (cents: number): string => `$${(cents / 100).toLocaleString('en-US', cents % 100 ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : {})}`;
