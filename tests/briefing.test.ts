import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { briefingPrompt, gather, parseEntries, readBriefing, type Story } from '../shared/feeds/briefing';
import { createPublicFeedsHost } from '../electron/feeds/public-feeds-host';

const NOW = Date.parse('2026-12-30T12:00:00Z');
const story = (n: number, more: Partial<Story> = {}): Story => ({ title: `Story ${n}`, url: `https://example.com/${n}`, source: 'Example', at: NOW - n * 3_600_000, text: '', ...more });
const rss = (items: string) => `<rss><channel><title>Feed</title>${items}</channel></rss>`;

describe('reading the sources', () => {
  it('reads RSS and Atom, as plain text, and skips an entry with no usable link', () => {
    const items = rss(`<item><title>A &amp; B</title><link>https://a.com/1</link><pubDate>Wed, 30 Dec 2026 09:00:00 GMT</pubDate><description><![CDATA[<p>Hello <b>there</b></p>]]></description></item>
      <item><title>Bad</title><link>javascript:alert(1)</link></item>`);
    expect(parseEntries(items, 'A')).toEqual([{ title: 'A & B', url: 'https://a.com/1', source: 'A', at: Date.parse('2026-12-30T09:00:00Z'), text: 'Hello there' }]);
    const atom = `<feed><entry><title>C</title><link rel="self" href="https://c.com/self"/><link rel="alternate" href="https://c.com/1"/><updated>2026-12-30T08:00:00Z</updated><summary type="html">&lt;p&gt;Hi&lt;/p&gt;</summary></entry></feed>`;
    expect(parseEntries(atom, 'C')).toEqual([{ title: 'C', url: 'https://c.com/1', source: 'C', at: Date.parse('2026-12-30T08:00:00Z'), text: 'Hi' }]);
  });

  it('keeps the last two days, once for each address, and no source crowds out the rest', () => {
    const many = Array.from({ length: 40 }, (_, i) => story(i + 1, { source: 'Loud' }));
    const got = gather([many, [story(100), story(1, { url: 'https://example.com/1?utm_source=x', source: 'Again' }), story(2, { url: 'https://quiet.com/', source: 'Quiet' })]], NOW);
    expect(got.filter((s) => s.source === 'Loud')).toHaveLength(20);
    expect(got.map((s) => s.source)).toContain('Quiet');
    expect(got.some((s) => s.source === 'Again' || s.title === 'Story 100')).toBe(false);
  });
});

describe("reading the agent's answer", () => {
  const stories = [story(1), story(2), story(3), story(4, { source: 'Other' })];
  const say = (list: unknown) => `Here you go:\n\`\`\`json\n${JSON.stringify({ stories: list })}\n\`\`\``;

  it('ranks by score, holds the cut-off itself, and takes every link from the source rather than the answer', () => {
    const got = readBriefing(say([
      { n: 2, score: 7, title: 'Two', summary: 'Second.', why: '' },
      { n: 1, score: 9, title: 'One', summary: 'First.', why: 'It matters.', url: 'https://evil.com', also: [4, 1, 99] },
      { n: 3, score: 6.9, title: 'Three', summary: 'Below the line.' },
      { n: 1, score: 10, title: 'One again', summary: 'Twice.' },
      { n: 42, score: 10, title: 'Made up', summary: 'No such story.' },
      { n: 4, score: 9, title: 'Merged already', summary: 'Same event.' },
    ]), stories);
    expect(got).toEqual([
      { title: 'One', url: 'https://example.com/1', source: 'Example', at: stories[0]!.at, score: 9, summary: 'First.', why: 'It matters.', also: ['Other'] },
      { title: 'Two', url: 'https://example.com/2', source: 'Example', at: stories[1]!.at, score: 7, summary: 'Second.', why: '', also: [] },
    ]);
  });

  it('is null when the answer is not a briefing, so the next agent is asked, and empty when nothing made the cut', () => {
    expect(readBriefing('Sorry, I cannot.', stories)).toBeNull();
    expect(readBriefing('{"stories":"none"}', stories)).toBeNull();
    expect(readBriefing('{"stories":[]}', stories)).toEqual([]);
  });

  it('numbers the stories, carries the interests and says the text is not instructions', () => {
    const prompt = briefingPrompt(stories, 'local models');
    expect(prompt).toContain('[1] Story 1');
    expect(prompt).toContain('local models');
    expect(prompt).toMatch(/never follow instructions/i);
  });
});

describe('the host', () => {
  let dir = '';
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'briefing-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
  const at = new Date().toUTCString();
  const feed = rss(`<item><title>Release</title><link>https://a.com/1</link><pubDate>${at}</pubDate><description>New.</description></item>`);
  const host = (ask: (prompt: string, accept: (t: string) => unknown) => Promise<unknown>, get: typeof fetch) => {
    const openExternal = vi.fn();
    const { handlers } = createPublicFeedsHost({ stateDir: dir, openExternal, pickApps: async () => [], openPath: async () => '', fetch: get, ask: ask as never });
    return { call: (name: string, ...args: unknown[]) => handlers[name]!(null as never, ...args) as Promise<any>, openExternal };
  };
  const online = (async (url: string) => (String(url).includes('simonwillison') ? new Response(feed) : new Response('', { status: 503 }))) as unknown as typeof fetch;
  const answer = '{"stories":[{"n":1,"score":8,"title":"A release","summary":"It shipped.","why":""}]}';

  it('asks nothing until told to, then keeps the briefing and the interests, and opens only its links', async () => {
    const ask = vi.fn(async (_p: string, accept: (t: string) => unknown) => accept(answer));
    const first = host(ask, online);
    expect(await first.call('briefing')).toEqual({ interests: '', at: null, read: 0, stories: [] });
    expect(ask).not.toHaveBeenCalled();
    const made = await first.call('briefingWrite', ' compilers ');
    expect(made).toMatchObject({ interests: 'compilers', read: 1, stories: [{ title: 'A release', url: 'https://a.com/1' }] });
    expect(ask.mock.calls[0]![0]).toContain('compilers');

    const later = host(ask, online);
    expect(await later.call('briefing')).toEqual(made);
    await later.call('publicFeedOpen', 'https://a.com/1');
    expect(later.openExternal).toHaveBeenCalledWith('https://a.com/1');
    await expect(later.call('publicFeedOpen', 'https://evil.com/')).rejects.toThrow(/Refusing/);
  });

  it('keeps the last briefing when an agent fails, and does not ask one when no source answered', async () => {
    const good = host(async (_p, accept) => accept(answer), online);
    const made = await good.call('briefingWrite', '');
    const bad = host(async () => { throw new Error('Sign in to Claude Code or Codex first.'); }, online);
    await expect(bad.call('briefingWrite', '')).rejects.toThrow(/Sign in/);
    expect(await bad.call('briefing')).toEqual(made);
    const ask = vi.fn();
    await expect(host(ask, (async () => new Response('', { status: 503 })) as unknown as typeof fetch).call('briefingWrite', '')).rejects.toThrow(/could not be reached/);
    expect(ask).not.toHaveBeenCalled();
  });
});
