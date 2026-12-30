// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { pageBox, pageCode, readPage } from '../electron/feeds/social-page';
import { cleanItems, INBOX, mergeRead, parseWhen, plainDrafts, postLength, pulseDestination, PULSE_SOURCES, stageProblem, stageUrl, type PulseSource } from '../shared/social-pulse';
import { socialPrompt } from '../shared/social-write';

const NOW = Date.parse('2026-12-25T12:00:00Z');
const at = (url: string, html: string) => { (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(url); document.body.innerHTML = html; };
const read = (s: PulseSource) => { const r = readPage(s); return { state: r.state, items: cleanItems(s, r.items, NOW) }; };
afterEach(() => { document.body.innerHTML = ''; });

describe('Pulse items', () => {
  it('reads times the way sites write them', () => {
    expect(parseWhen('5m', NOW)).toBe(NOW - 300_000);
    expect(parseWhen('Ana replied to you · 3 hours ago', NOW)).toBe(NOW - 3 * 3_600_000);
    expect(parseWhen('2026-12-25T11:00:00Z', NOW)).toBe(NOW - 3_600_000);
    expect(parseWhen('Dec 30, 2026, 9:00 AM', NOW)).toBe(NOW);
    expect(parseWhen('hello', NOW)).toBeNull();
  });
  it('never links outside the site, and drops junk and old items', () => {
    const r = cleanItems('x', [null, 7, { key: 'a', who: 'Ana', url: 'https://evil.example/x', canReply: true }, { key: 'b', who: 'Bo', url: 'https://x.com/bo/status/1', when: '2026-12-01T00:00:00Z' }, { key: 'c' }], NOW);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ id: 'x:a', url: INBOX.x, canReply: false });
    for (const s of PULSE_SOURCES) expect(pulseDestination(s, INBOX[s]), s).toBe('widget');
  });
  it('drops an unread item once the site no longer lists it, keeps mentions, and hides handled ones', () => {
    const live = cleanItems('gmail', [{ key: 'm1', who: 'A', live: true }, { key: 'm2', who: 'B', live: true, important: true, when: '2h' }], NOW);
    const x = cleanItems('x', [{ key: '/a/status/1', who: 'C', when: '1m' }], NOW);
    const held = mergeRead(mergeRead([], 'gmail', live, new Set(), NOW), 'x', x, new Set(), NOW);
    expect(held.map((i) => i.id)).toEqual(['gmail:m2', 'gmail:m1', 'x:/a/status/1']);
    expect(mergeRead(mergeRead(held, 'gmail', [], new Set(), NOW), 'x', [], new Set(), NOW).map((i) => i.id)).toEqual(['x:/a/status/1']);
    expect(mergeRead(held, 'x', x, new Set(['x:/a/status/1']), NOW).some((i) => i.source === 'x')).toBe(false);
  });
});

describe('reading a page', () => {
  it('never says a page it does not recognise is empty', () => {
    for (const s of PULSE_SOURCES) { at(INBOX[s], '<main><p>A new design</p></main>'); expect(read(s).state, s).toBe('loading'); }
    at('https://x.com/i/flow/login', ''); expect(read('x').state).toBe('signed-out');
    at('https://accounts.google.com/v3/signin', ''); expect(read('gmail').state).toBe('signed-out');
  });
  it('X: mentions and the count of unread chats', () => {
    at('https://x.com/notifications/mentions', `<a data-testid="AppTabBar_DirectMessage_Link" aria-label="Direct Messages (2 unread conversations)"></a>
      <div data-testid="primaryColumn"><div data-testid="cellInnerDiv"><article data-testid="tweet"><div data-testid="User-Name"><a href="/ana">Ana</a></div>
      <a href="/ana/status/9"><time datetime="2026-12-25T11:00:00Z">1h</time></a><div data-testid="tweetText">nice work</div></article></div></div>`);
    const r = read('x');
    expect(r.items).toMatchObject([{ kind: 'mention', who: 'Ana', text: 'nice work', url: 'https://x.com/ana/status/9', canReply: true }, { kind: 'dm', text: '2 unread chats', live: true, canReply: false }]);
  });
  it('Reddit: replies, not suggested posts', () => {
    at('https://www.reddit.com/notifications', `<main><li><a href="/r/a/comments/p1/title/c1/?context=3">u/bo replied to your comment <time datetime="2026-12-25T10:00:00Z">2h</time></a></li>
      <li><a href="/r/a/comments/p2/hot_post/">Trending</a></li></main>`);
    expect(read('reddit').items).toMatchObject([{ id: 'reddit:c1', who: 'u/bo' }]);
  });
  it('Facebook: comments and mentions only', () => {
    at('https://www.facebook.com/notifications', '<a href="https://www.facebook.com/p/1?notif_id=11&notif_t=feed_comment"><strong>Cy</strong> commented on your post <abbr>4h</abbr></a><a href="https://www.facebook.com/x?notif_id=12&notif_t=birthday_reminder">Birthday</a>');
    expect(read('facebook').items).toMatchObject([{ id: 'facebook:11', who: 'Cy', at: NOW - 4 * 3_600_000 }]);
  });
  it('Discord: unread chats by name, and server mentions', () => {
    const dm = '123456789012345678', server = '223456789012345678';
    at('https://discord.com/channels/@me', `<a href="/channels/@me/${dm}" aria-label="unread, Dee (direct message)"></a>
      <div class="listItem_a"><div data-list-item-id="guildsnav___${dm}"></div><div class="numberBadge_b">3</div></div>
      <div class="listItem_a"><div data-list-item-id="guildsnav___${server}" aria-label="2 mentions, Makers"></div></div>
      <div class="listItem_a"><div data-list-item-id="guildsnav___323456789012345678" aria-label="Quiet"></div></div>`);
    expect(read('discord').items).toMatchObject([{ kind: 'dm', who: 'Dee', text: 'Sent you 3 messages', canReply: true }, { kind: 'mention', who: 'Makers', text: '2 mentions' }]);
  });
  it('Gmail and Outlook: unread mail, important marked', () => {
    at('https://mail.google.com/mail/u/0/#inbox', `<div role="main"><table><tr class="zA zE"><td class="pG"><div class="a9q"></div></td><td class="yW"><span email="e@b.co" name="Eve">Eve</span></td>
      <td><span class="bog"><span data-legacy-thread-id="t1" data-legacy-last-message-id="m1">Invoice</span></span><span class="y2"> - due Friday</span></td><td class="xW"><span title="Fri, Dec 25, 2026, 9:00 AM">9:00</span></td></tr>
      <tr class="zA yO"><td><span data-legacy-thread-id="t2">Read</span></td></tr></table></div>`);
    expect(read('gmail').items).toMatchObject([{ id: 'gmail:m1', who: 'Eve', text: 'Invoice · due Friday', important: true, url: 'https://mail.google.com/mail/u/0/#inbox/t1' }]);
    at('https://outlook.live.com/mail/0/', '<div role="option" data-convid="A/b=" aria-label="Unread High importance Fay Contract"><span title="fay@b.co">Fay</span></div><div role="option" data-convid="B" aria-label="Old"></div>');
    expect(read('outlook').items).toMatchObject([{ who: 'Fay', text: 'Fay Contract', important: true, url: 'https://outlook.live.com/mail/inbox/id/A%2Fb%3D' }]);
  });
});

describe('the reply box', () => {
  it('answers the comment on Reddit, never a nested one or the post', () => {
    at('https://www.reddit.com/r/a/comments/p1/t/c1/', '<div contenteditable="true" id="post"></div><shreddit-comment thingid="t1_c1"><button>Reply</button><button>Share</button><shreddit-comment thingid="t1_c2"><div contenteditable="true">other</div></shreddit-comment></shreddit-comment>');
    const pressed: string[] = [];
    document.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => pressed.push(b.textContent!)));
    expect(pageBox({ source: 'reddit', mode: 'reply', act: 'open', comment: 'c1' })).toEqual({ found: false, opened: true, text: '' });
    expect(pressed).toEqual(['Reply']);
    expect(pageBox({ source: 'reddit', mode: 'reply', act: 'open', comment: 'gone' }).opened).toBe(false);
  });
  it('does not take a box’s hint for words the owner typed', () => {
    at('https://discord.com/channels/@me/1', '<div role="textbox" contenteditable="true" data-slate-editor="true"><span data-slate-placeholder="true">Message Dee</span></div>');
    expect(pageBox({ source: 'discord', mode: 'reply', act: 'read' })).toMatchObject({ found: true, text: '' });
  });
  it('is sent to the page whole', () => expect(pageCode(readPage, 'x')).not.toMatch(/__name|import_/));
});

describe('Drop Zone cards', () => {
  it('counts the way X counts', () => {
    expect(postLength('x', `hi https://example.com/${'a'.repeat(200)}`)).toBe(26);
    expect(postLength('x', '👍🏽日本')).toBe(6);
    expect(stageProblem('x', { text: 'a'.repeat(281) }, false)).toBe("1 over X's limit.");
  });
  it('asks for a Reddit title and stages on the site’s own page', () => {
    expect(stageProblem('reddit', { text: 'hi' }, false)).toContain('title');
    expect(stageProblem('discord', { text: '' }, false)).not.toBeNull();
    expect(stageProblem('discord', { text: '' }, true)).toBeNull();
    expect(stageUrl('discord', { text: 'hi' }, false)).toBeNull();
    expect(stageUrl('reddit', { text: 'hi', title: 'T' }, true)).toContain('type=IMAGE');
    expect(plainDrafts('```ts\nlet a\n```\nLook').reddit.title).toBe('let a');
  });
  it('adapts the message without the project’s notes', () => {
    const p = socialPrompt('adapt', 'my cat', ['x', 'reddit'], 'README');
    expect(p).toContain('my cat'); expect(p).not.toContain('README'); expect(p).toContain('"title"');
  });
});
