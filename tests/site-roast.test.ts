// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { roastFixPrompt, roastOf, roastShareText, type RoastFacts } from '../shared/site-roast';
import { Tools } from '../src/workspace-product/v4/modes/Tools';
import type { V4Ctx } from '../src/workspace-product/v4/model';

const CLEAN_SITE: RoastFacts = {
  url: 'https://foundry.dev/',
  host: 'foundry.dev',
  https: true,
  title: 'Foundry — Fast local Rust compiler for web teams',
  description: 'Compile TypeScript and Rust monorepos in under 400ms locally with deterministic caching and zero cloud lock-in.',
  siteName: 'Foundry',
  ogTitle: 'Foundry — Fast local Rust compiler',
  ogDescription: 'Compile monorepos in under 400ms locally.',
  ogImage: 'https://foundry.dev/og.png',
  ogImageLoads: true,
  twitterCard: 'summary_large_image',
  canonical: 'https://foundry.dev/',
  lang: 'en',
  robots: 'index, follow',
  viewport: 'width=device-width, initial-scale=1',
  hasFavicon: true,
  jsonLdTypes: ['SoftwareApplication', 'Organization'],
  desktop: 'data:image/jpeg;base64,AA',
  phone: 'data:image/jpeg;base64,BB',
  sharePicture: 'data:image/jpeg;base64,CC',
  firstMs: 420,
  domInteractiveMs: 510,
  loadMs: 790,
  bytes: 680_000,
  requests: 19,
  domNodes: 420,
  scriptCount: 5,
  scriptBytes: 145_000,
  fontCount: 2,
  imgTotal: 6,
  imgMissingAlt: 0,
  imgUnlazy: 1,
  mobileOverflowPx: 0,
  h1s: ['Compile large monorepos in 400ms flat'],
  h2Count: 5,
  headingSkips: 0,
  h1TopPx: 148,
  h1FontSizePx: 54,
  bodyFontSizePx: 16,
  hasNav: true,
  hasMain: true,
  hasFooter: true,
  hasLogoMark: true,
  hasAboveFoldVisual: true,
  ctasAboveFold: ['Download for Mac', 'Read benchmarks'],
  internalLinkCount: 18,
  externalLinkCount: 6,
  socials: [
    { network: 'github', url: 'https://github.com/foundry/foundry' },
    { network: 'x', url: 'https://x.com/foundrydev' },
  ],
  hasPricingLink: true,
  hasContactOrEmail: true,
  headingFont: '"Instrument Serif", Georgia, serif',
  bodyFont: '"Satoshi", sans-serif',
  fontFamilies: ['Instrument Serif', 'Satoshi', 'JetBrains Mono'],
  bgColor: '#0e0f11',
  textColor: '#f3f4f6',
  contrastRatio: 15.8,
  accentColors: ['#d95d39'],
  gradientTextCount: 0,
  purpleIndigoGlowCount: 0,
  glassCardCount: 0,
  threeColIconGridCount: 0,
  eyebrowPillCount: 0,
  radiusValues: ['8px', '12px', '16px'],
  wordCount: 540,
  emDashCount: 1,
  sparkleEmojiCount: 0,
  textSample: 'Foundry compiles TypeScript and Rust workspaces locally in 400ms. Inspect exact build graphs, cache hit rates, and run deterministic tests.',
  heroText: 'Compile large monorepos in 400ms flat. Zero config incremental builds for Mac and Linux.',
  problems: [],
};

const SLOP_SITE: RoastFacts = {
  ...CLEAN_SITE,
  url: 'http://synergy-ai.example/',
  host: 'synergy-ai.example',
  https: false,
  title: 'Next-Gen AI-Powered All-in-One Platform to Supercharge and Revolutionize Your Workflow Forever',
  description: '',
  siteName: '',
  ogTitle: '',
  ogDescription: '',
  ogImage: '',
  ogImageLoads: false,
  twitterCard: '',
  canonical: '',
  lang: '',
  robots: 'noindex',
  viewport: '',
  hasFavicon: false,
  jsonLdTypes: [],
  sharePicture: null,
  firstMs: 3800,
  bytes: 6_200_000,
  requests: 94,
  domNodes: 3100,
  scriptCount: 38,
  scriptBytes: 1_900_000,
  fontCount: 8,
  imgTotal: 14,
  imgMissingAlt: 10,
  imgUnlazy: 12,
  mobileOverflowPx: 64,
  h1s: ['Supercharge and Revolutionize Your Entire Workflow With Our Seamless Cutting-Edge Next-Gen AI Platform Today', 'Second H1'],
  headingSkips: 3,
  h1TopPx: 620,
  h1FontSizePx: 28,
  bodyFontSizePx: 16,
  hasNav: false,
  hasMain: false,
  hasFooter: false,
  hasLogoMark: false,
  hasAboveFoldVisual: false,
  ctasAboveFold: ['Get Started', 'Learn More'],
  socials: [],
  hasPricingLink: false,
  hasContactOrEmail: false,
  headingFont: 'Inter, sans-serif',
  bodyFont: 'Inter, sans-serif',
  fontFamilies: ['Inter', 'Roboto', 'Poppins', 'Arial', 'Georgia'],
  contrastRatio: 2.6,
  accentColors: ['#6366f1', '#8b5cf6', '#a855f7', '#06b6d4', '#ec4899'],
  gradientTextCount: 3,
  purpleIndigoGlowCount: 5,
  glassCardCount: 6,
  threeColIconGridCount: 2,
  eyebrowPillCount: 1,
  radiusValues: ['4px', '6px', '8px', '10px', '12px', '16px', '20px', '24px', '32px'],
  wordCount: 320,
  emDashCount: 9,
  sparkleEmojiCount: 7,
  textSample: '✨ Supercharge and revolutionize your workflow! 🚀 Unlock the power of our seamless, cutting-edge, all-in-one platform built for modern teams to streamline your work 10x faster. "Best tool ever" — Sarah Chen, Acme Corp.',
  heroText: '✨ Supercharge your workflow with our seamless next-gen AI platform.',
  problems: ['The address is not https.', 'There is no description for search results.'],
};

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  delete (window as unknown as { islx?: unknown }).islx;
});

describe('Website Roast scoring engine', () => {
  it('gives a clean, fast, original landing page a high grade and near-zero AI Slop score', () => {
    const r = roastOf(CLEAN_SITE);
    expect(r.aiSlopScore).toBeLessThanOrEqual(10);
    expect(r.overall).toBeGreaterThanOrEqual(90);
    expect(['S', 'A']).toContain(r.grade);
    expect(r.categories.map((c) => c.id)).toEqual(['seo', 'performance', 'uniqueness', 'brand', 'landing']);
    for (const c of r.categories) expect(c.score, c.id).toBeGreaterThanOrEqual(85);
  });

  it('catches AI slop phrases, purple glow, Inter default, fake testimonials, and poor SEO/performance with zero local-business checks', () => {
    const r = roastOf(SLOP_SITE);
    expect(r.aiSlopScore).toBeGreaterThanOrEqual(70);
    expect(r.overall).toBeLessThan(45);
    expect(['D', 'F']).toContain(r.grade);
    const hitIds = r.slopCaught.map((h) => h.id);
    expect(hitIds).toEqual(expect.arrayContaining([
      'slop-phrases',
      'slop-emdash',
      'slop-emoji',
      'slop-cta',
      'slop-gradient-text',
      'slop-purple-glow',
      'slop-font',
      'slop-3col',
      'slop-eyebrow',
      'slop-fake-proof',
    ]));
    const fullDump = JSON.stringify(r) + roastFixPrompt(SLOP_SITE, r) + roastShareText(SLOP_SITE, r);
    expect(fullDump).not.toMatch(/LocalBusiness|Google Business Profile|opening hours|Nextdoor|phone number/i);
    expect(roastOf({ ...SLOP_SITE, siteName: '</script><script>alert(1)</script>' }).search.jsonLd).not.toContain('</script');
  });
});

describe('Website Roast UI inside Home › Tools', () => {
  it('opens the Roast tab, roasts a URL in one click, shows all scores without local business options, and sends fixes to the agent', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('React', React);
    const draft = vi.fn();
    const toast = vi.fn();
    const components = vi.fn(async (op: string) => (op === 'roast' ? SLOP_SITE : []));
    (window as unknown as { islx: unknown }).islx = {
      providerKeys: async () => ({}),
      components,
      listStarters: async () => [],
      cloudAccount: async () => ({ mode: 'live', signedIn: true, usage: { subscription: 'active' } }),
    };
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    try {
      await act(async () => {
        root.render(createElement(Tools, {
          ctx: { draft, toast, snap: { project: { name: 'site', repoPath: '/tmp/site' } } } as unknown as V4Ctx,
        }));
      });
      await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="tools-tab-roast"]')!.click(); });
      expect(host.querySelector('[data-testid="site-roast"]')).not.toBeNull();
      expect(host.textContent).not.toMatch(/Local business|Business Boost/i);

      const input = host.querySelector<HTMLInputElement>('input[aria-label="Website URL"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'synergy-ai.example');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="roast-go"]')!.click(); });

      expect(components).toHaveBeenCalledWith('roast', { url: 'synergy-ai.example' });
      expect(host.querySelector('[data-testid="roast-report"]')).not.toBeNull();
      expect(host.querySelector('[data-testid="roast-slop"]')!.textContent).toContain('AI Slop Index');
      for (const id of ['seo', 'performance', 'uniqueness', 'brand', 'landing']) {
        expect(host.querySelector(`[data-testid="roast-cat-${id}"]`), id).not.toBeNull();
      }
      expect(host.querySelector('[data-testid="roast-slop-hits"]')!.textContent).toContain('Sarah Chen');

      await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="roast-fix"]')!.click(); });
      expect(draft).toHaveBeenCalledWith(expect.stringContaining('Site Roast audited http://synergy-ai.example/'));
      expect(draft.mock.calls[0]![0]).toContain('AI Slop Index');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
});
