/** Business Boost's reading of a site: the home page and up to four pages it links to, each opened out of sight. No model, and only what the pages state. */
import type { BoostFacts } from '../shared/business-boost.js';
import { cleanScan, hostOf, pickPages, readSite, type PageScan } from '../src/workspace/morf-business/apps/desktop/shared/site-findings.js';

/** Runs in the page. What it returns is checked and bounded again by cleanScan. */
export const READ_PAGE = `(() => {
  const at = (u) => { try { return new URL(u, location.href).href; } catch { return ''; } };
  const meta = (n) => document.querySelector('meta[name="' + n + '"], meta[property="' + n + '"]')?.content || '';
  return {
    url: location.href, title: document.title, description: meta('description'), siteName: meta('og:site_name'), ogTitle: meta('og:title'), ogDescription: meta('og:description'), appName: meta('application-name'),
    jsonLd: [...document.querySelectorAll('script[type="application/ld+json"]')].slice(0, 12).map((s) => (s.textContent || '').slice(0, 60000)),
    links: [...document.querySelectorAll('a[href]')].slice(0, 400).map((a) => ({ href: at(a.getAttribute('href')), text: (a.innerText || a.getAttribute('aria-label') || '').trim().slice(0, 80) })),
    text: (document.body?.innerText || '').slice(0, 24000),
  };
})()`;

export async function readBusiness(typed: string, read: (url: string) => Promise<unknown>): Promise<BoostFacts> {
  const home = cleanScan(await read(typed), typed);
  if (!home || (!home.title && !home.text)) throw new Error('That page could not be read.');
  const host = hostOf(home.url);
  const more = await Promise.all(pickPages(home, host, 4).map((url) => read(url).then((raw) => cleanScan(raw, url), () => null)));
  // A page that led away is another site's.
  const scans = [home, ...more.filter((s): s is PageScan => s !== null && hostOf(s.url) === host)];
  const f = readSite(scans);
  return {
    url: f.url, host: f.host, name: f.name, description: f.description, phone: f.phone, email: f.email, address: f.address, hours: f.hours,
    offerings: f.offerings.map(({ name, priceCents }) => ({ name, priceCents })), socials: f.socials, pages: scans.length,
  };
}
