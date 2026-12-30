import { describe, expect, it } from 'vitest';
import { AD_NETWORKS, adLink, daysTo, kitText, launchKitPrompt, parseLaunchKit, riskyWords } from '../shared/launch-kit';

const RAW = {
  headline: 'Fix your bike today', tagline: 'Bikes back on the road',
  posts: { x: 'We opened a bike shop.', linkedin: 'A longer note.', nonsense: 'dropped' },
  emails: [{ when: 'Launch day', subject: 'We are open', body: 'Come by.' }, { subject: '', body: 'no subject' }],
  ads: { meta: { headline: 'H'.repeat(90), text: 'Word '.repeat(80), description: 'ok' }, google: { headline: 'Bike repair', text: 'Guaranteed results', description: 'Open now' }, unknown: { headline: 'x', text: 'y' } },
  checklist: ['Test the signup form', 5],
};

describe('Launch kit', () => {
  it('keeps what is usable, inside what each network takes', () => {
    const kit = parseLaunchKit(`Here you go:\n\`\`\`json\n${JSON.stringify(RAW)}\n\`\`\``)!;
    expect(Object.keys(kit.posts)).toEqual(['x', 'linkedin']);
    expect(kit.emails).toEqual([{ when: 'Launch day', subject: 'We are open', body: 'Come by.' }]);
    expect(kit.checklist).toEqual(['Test the signup form']);
    expect(Object.keys(kit.ads).sort()).toEqual(['google', 'meta']);
    for (const [id, ad] of Object.entries(kit.ads)) {
      const { limits } = AD_NETWORKS[id as keyof typeof AD_NETWORKS];
      expect(ad.headline.length).toBeLessThanOrEqual(limits.headline);
      expect(ad.text.length).toBeLessThanOrEqual(limits.text);
    }
    expect(kit.ads.meta!.text).not.toMatch(/Wor$|Wo$|W$/); // cut between words
  });

  it('is null for an answer with nothing to use', () => {
    for (const bad of ['', 'Sorry, no.', '{}', '[1]', 'null', '{"posts":[]}']) expect(parseLaunchKit(bad)).toBeNull();
  });

  it('flags words that get ads refused or promise too much', () => {
    expect(riskyWords('Guaranteed results, free forever, SOC 2 certified')).toEqual(['Guaranteed', 'free forever', 'SOC 2 certified']);
    expect(riskyWords('A clear, honest sentence about bikes.')).toEqual([]);
    expect(riskyWords('No guarantee is given')).toEqual(['guarantee']);
  });

  it('makes tracking links that keep the address and its own parameters', () => {
    expect(adLink('acme.com/buy?plan=pro#top', 'google', 'Spring Launch!')).toBe('https://acme.com/buy?plan=pro&utm_source=google&utm_medium=cpc&utm_campaign=spring-launch#top');
    expect(adLink('', 'meta', 'x')).toBeNull();
    expect(adLink('javascript:alert(1)', 'meta', 'x')).toBeNull();
  });

  it('counts the days to the launch by the calendar, not by hours', () => {
    const late = new Date(2026, 11, 25, 23, 50);
    expect(daysTo('2026-12-25', late)).toBe(0);
    expect(daysTo('2026-12-26', late)).toBe(1);
    expect(daysTo('2027-01-01', late)).toBe(7);
    expect(daysTo('2026-12-24', late)).toBe(-1);
    for (const bad of ['', 'soon', '2026-13-45']) expect(daysTo(bad, late)).toBeNull();
  });

  it('asks for facts only and puts everything in one text to copy', () => {
    const prompt = launchKitPrompt({ about: 'A bike shop', url: 'acme.com' }, 'README words');
    expect(prompt).toContain('Never invent');
    expect(prompt).toContain('README words');
    const text = kitText(parseLaunchKit(JSON.stringify(RAW))!, 'acme.com');
    for (const part of ['We opened a bike shop.', 'We are open', 'utm_source=meta', 'Test the signup form']) expect(text).toContain(part);
  });
});
