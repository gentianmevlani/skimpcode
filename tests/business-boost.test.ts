import { describe, expect, it } from 'vitest';
import { boostOf, looksLocal, type BoostFacts } from '../shared/business-boost';
import { readBusiness } from '../electron/business-boost';

const EMPTY: BoostFacts = { url: 'https://acme.com/', host: 'acme.com', name: 'Acme', description: null, phone: null, email: null, address: null, hours: [], offerings: [], socials: [], pages: 1 };
const FULL: BoostFacts = {
  ...EMPTY, name: 'Spoke & Chain', description: 'Bike repair in Austin', phone: '(512) 555-0100', address: '12 Main St, Austin, TX 78701', hours: ['Mon–Fri 9am–5pm'],
  offerings: [{ name: 'Tune-up', priceCents: 8500 }, { name: 'Flat fix', priceCents: 2000 }, { name: 'Wheel truing', priceCents: null }],
  socials: [{ network: 'google', url: 'https://g.page/x' }, { network: 'instagram', url: 'https://instagram.com/x' }, { network: 'facebook', url: 'https://facebook.com/x' }], pages: 4,
};
/** The words a person sees. */
const said = (facts: BoostFacts, kind: 'local' | 'online') => { const { checks, ...rest } = boostOf(facts, kind, []); return JSON.stringify([checks.map((c) => c.fix ?? ''), rest]); };

describe('Business Boost', () => {
  it('rates a complete site 10 and an empty one 1, with the biggest gap first', () => {
    expect(boostOf(FULL, 'local', []).score).toBe(10);
    const empty = boostOf(EMPTY, 'local', ['There is no title.']);
    expect(empty.score).toBe(1);
    const gaps = empty.checks.map((c) => c.max - c.points);
    expect(gaps).toEqual([...gaps].sort((a, b) => b - a));
    for (const kind of ['local', 'online'] as const) expect(boostOf(FULL, kind, []).checks.reduce((n, c) => n + c.max, 0)).toBe(10);
  });

  it('does not ask an online product for opening hours or a map listing', () => {
    expect(looksLocal(FULL)).toBe(true);
    expect(looksLocal(EMPTY)).toBe(false);
    expect(said(EMPTY, 'online')).not.toMatch(/hours|Google Business|Nextdoor/);
  });

  it('writes ads and search words only from what the site says', () => {
    const boost = boostOf(FULL, 'local', []);
    expect(boost.ads).toHaveLength(3);
    expect(boost.search.title).toBe('Tune-up in Austin | Spoke & Chain');
    expect(JSON.stringify(boost.ads)).toContain('$85');
    expect(JSON.parse(boost.search.details)).toMatchObject({ '@type': 'LocalBusiness', telephone: '(512) 555-0100' });
    expect(boost.plan.map((w) => w.week)).toEqual([1, 2, 3, 4]);
    for (const kind of ['local', 'online'] as const) {
      expect(said(EMPTY, kind)).not.toMatch(/null|undefined|\$\d/);
      // Nothing the site does not say may be claimed for it.
      expect(JSON.stringify(boostOf(EMPTY, kind, []).ads)).not.toMatch(/come back|fair price|guarantee|fast|best/i);
    }
  });

  it('cannot close the script it is pasted into', () => {
    expect(boostOf({ ...FULL, name: '</script><script>alert(1)</script>' }, 'local', []).search.details).not.toContain('</script');
  });
});

describe('reading the business from its pages', () => {
  const scan = (url: string, more: object = {}) => ({ url, title: 'Acme', text: 'Acme fixes bikes', links: [], ...more });
  it('reads the pages the home page links to on the same site, and leaves out one that fails or leads away', async () => {
    const opened: string[] = [];
    const pages: Record<string, object> = {
      'https://acme.com/': scan('https://acme.com/', { links: [{ href: 'https://acme.com/services', text: 'Services' }, { href: 'https://acme.com/prices', text: 'Prices' }, { href: 'https://acme.com/contact', text: 'Contact' }, { href: 'https://other.com/services', text: 'Services' }] }),
      'https://acme.com/services': scan('https://acme.com/services', { links: [{ href: 'tel:+15125550100', text: '(512) 555-0100' }] }),
      'https://acme.com/contact': scan('https://elsewhere.com/', { links: [{ href: 'mailto:not@ours.com', text: 'mail' }] }),
    };
    const facts = await readBusiness('acme.com', async (url) => { opened.push(url); const p = pages[url === 'acme.com' ? 'https://acme.com/' : url]; if (!p) throw new Error('did not open'); return p; });
    expect(opened).not.toContain('https://other.com/services');
    expect(facts).toMatchObject({ host: 'acme.com', phone: '(512) 555-0100', email: null, pages: 2 });
  });
  it('says so when the home page cannot be read', async () => {
    await expect(readBusiness('acme.com', async () => null)).rejects.toThrow('could not be read');
  });

  it('shortens long words from the site between words, never inside one', () => {
    for (let pad = 0; pad < 8; pad++) {
      const long = `${'x'.repeat(pad)} ${'Pots made slowly for people who like mornings and '.repeat(12)}end`.trim();
      const text = boostOf({ ...EMPTY, description: long }, 'online', []).search.description;
      expect(text.endsWith('…')).toBe(true);
      expect(long.split(' ')).toContain(text.slice(0, -1).split(' ').at(-1));
    }
  });
});
