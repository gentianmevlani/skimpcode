/**
 * What runs inside a site's own page for Pulse and the Drop Zone. Each function is sent to the page as text, so it can
 * use nothing from outside itself. They read, open a reply box and focus it. None of them presses a send button.
 */
import type { PulseSource } from '../../shared/social-pulse.js';

export interface PageRead { readonly state: 'ok' | 'loading' | 'signed-out'; readonly items: unknown[] }
export interface BoxAsk {
  readonly source: PulseSource; readonly mode: 'post' | 'title' | 'reply'; readonly act: 'open' | 'focus' | 'read';
  /** The Reddit comment being answered. */
  readonly comment?: string;
}
export interface BoxRead { readonly found: boolean; readonly opened: boolean; readonly text: string }

export const pageCode = <A>(fn: (arg: A) => unknown, arg: A): string => `(${fn.toString()})(${JSON.stringify(arg)})`;

/** The unread items on the page. `loading` until the part that lists them is there, so a changed page is never "nothing new". */
export function readPage(source: PulseSource): PageRead {
  const all = (sel: string, root: ParentNode = document): HTMLElement[] => {
    const out = [...root.querySelectorAll<HTMLElement>(sel)];
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) out.push(...all(sel, el.shadowRoot));
    return out;
  };
  const words = (el: Element | null | undefined) => ((el as HTMLElement | null | undefined)?.innerText || el?.textContent || '').replace(/\s+/g, ' ').trim();
  const items: Record<string, unknown>[] = [];
  /** A site that shows only how many chats are unread: one item for all of them. */
  const chats = (sel: string, url: string) => {
    for (const el of all(sel)) {
      const n = Number(/\d+/.exec(el.getAttribute('aria-label') ?? '')?.[0] ?? 0);
      if (n) { items.push({ key: `chats:${n}`, kind: 'dm', who: '', text: n === 1 ? '1 unread chat' : `${n} unread chats`, url, live: true }); return; }
    }
  };
  let ready = false;
  const path = location.pathname;
  if (/^\/(login|i\/flow\/login|accounts\/login|checkpoint)/.test(path) || /^(accounts\.google|login\.)/.test(location.hostname)) return { state: 'signed-out', items };

  if (source === 'x') {
    ready = all('[data-testid="primaryColumn"] :is([data-testid="cellInnerDiv"], [data-testid="emptyState"])').length > 0;
    for (const post of all('article[data-testid="tweet"]')) {
      const time = post.querySelector('a[href*="/status/"] time'), link = time?.closest('a');
      if (!link) continue;
      items.push({ key: link.pathname, kind: 'mention', who: words(post.querySelector('[data-testid="User-Name"] a')), text: words(post.querySelector('[data-testid="tweetText"]')), url: link.href, when: time!.getAttribute('datetime'), canReply: true });
    }
    chats('[data-testid="AppTabBar_DirectMessage_Link"]', 'https://x.com/messages');
  }

  if (source === 'reddit') {
    const links = all('a[href*="/comments/"]');
    ready = links.length > 0 || all('main a[href^="/r/"]').length > 0;
    for (const a of links as HTMLAnchorElement[]) {
      // A reply or a mention points at a comment. Suggested posts point at a post, and are left out.
      const comment = /\/comments\/\w+\/(?:[^/]+|comment)\/(\w+)/.exec(a.pathname)?.[1];
      if (!comment) continue;
      const row = (a.closest('li, article, [role="listitem"], notification-item') ?? a) as HTMLElement;
      const when = row.querySelector('time, faceplate-timeago');
      const text = words(row);
      items.push({ key: comment, kind: 'mention', who: /\bu\/[\w-]+/.exec(text)?.[0] ?? '', text, url: a.href, when: when?.getAttribute('datetime') ?? when?.getAttribute('ts') ?? text, canReply: true });
    }
    chats(':is(a, button)[aria-label*="chat" i], :is(a, button)[aria-label*="message" i]', 'https://www.reddit.com/chat');
  }

  if (source === 'facebook') {
    const links = all('a[href*="notif_id="]') as HTMLAnchorElement[];
    ready = links.length > 0;
    for (const a of links) {
      const q = new URL(a.href).searchParams;
      if (!/mention|comment|reply|tag/.test(q.get('notif_t') ?? '')) continue;
      const text = words(a);
      items.push({ key: q.get('notif_id'), kind: 'mention', who: words(a.querySelector('strong, b')), text, url: a.href, when: words(a.querySelector('abbr')) || text });
    }
    chats('[role="banner"] [aria-label^="Messenger" i]', 'https://www.facebook.com/messages/');
  }

  if (source === 'discord') {
    const nav = all('[data-list-item-id^="guildsnav___"]');
    ready = nav.length > 0;
    for (const el of nav) {
      const id = /(\d{15,22})$/.exec(el.dataset.listItemId ?? '')?.[1];
      if (!id) continue;
      const box = el.closest('[class*="listItem"]') ?? el;
      const count = Number(/\d+/.exec(words(box.querySelector('[class*="numberBadge"]')))?.[0] ?? /^\s*(\d+)\s/.exec(el.getAttribute('aria-label') ?? '')?.[1] ?? 0);
      if (!count) continue;
      // A chat sits in the server list only while it is unread, and has its own row beside it.
      const dm = all(`a[href="/channels/@me/${id}"]`)[0];
      const who = ((dm ?? el).getAttribute('aria-label') || words(dm ?? el)).replace(/\([^)]*\)/g, '').replace(/\b(\d+\s+)?(unread|new)?\s*(mentions?|messages?)\b,?/gi, '').replace(/\bunread\b,?/gi, '').replace(/^[\s,]+|[\s,]+$/g, '');
      items.push(dm
        ? { key: `${id}:${count}`, kind: 'dm', who, text: count === 1 ? 'Sent you a message' : `Sent you ${count} messages`, url: dm.getAttribute('href') && `https://discord.com/channels/@me/${id}`, live: true, canReply: true }
        : { key: `${id}:${count}`, kind: 'mention', who, text: count === 1 ? '1 mention' : `${count} mentions`, url: `https://discord.com/channels/${id}`, live: true });
    }
  }

  if (source === 'gmail') {
    ready = all('[role="main"] :is(tr.zA, td.TC)').length > 0;
    for (const row of all('[role="main"] tr.zA.zE')) {
      const thread = row.querySelector<HTMLElement>('[data-legacy-thread-id]'), id = thread?.dataset.legacyThreadId;
      if (!id) continue;
      const from = row.querySelector('.yW [email]');
      items.push({
        key: thread!.dataset.legacyLastMessageId || id, who: from?.getAttribute('name') || words(from), text: [words(row.querySelector('.bog')), words(row.querySelector('.y2')).replace(/^[-–—\s]+/, '')].filter(Boolean).join(' · '),
        url: `https://mail.google.com/mail/u/0/#inbox/${id}`, when: row.querySelector('.xW [title]')?.getAttribute('title'), live: true, canReply: true,
        important: Boolean(row.querySelector('.pG .a9q, .pG[aria-label^="Important" i], [role="img"][aria-label^="Important" i]')),
      });
    }
  }

  if (source === 'outlook') {
    const rows = all('[role="option"][data-convid]');
    ready = rows.length > 0 || all('[data-app-section="MessageList"]').length > 0;
    for (const row of rows) {
      const label = row.getAttribute('aria-label') ?? '', id = row.dataset.convid;
      if (!id || !/\bunread\b/i.test(label)) continue;
      const titled = [...row.querySelectorAll('[title]')].map((e) => e.getAttribute('title') ?? '');
      items.push({
        key: `${id}:${titled.find((t) => /\d{4}/.test(t)) ?? ''}`, who: words(row.querySelector('[title*="@"]')), text: label.replace(/\b(unread|collapsed|expanded|has attachments|flagged|important|high importance)\b,?\s*/gi, ''),
        url: `https://${location.hostname}/mail/inbox/id/${encodeURIComponent(id)}`, when: titled.find((t) => /\d{4}/.test(t)), live: true, canReply: true,
        important: /\b(high importance|important|flagged)\b/i.test(label),
      });
    }
  }
  return { state: ready ? 'ok' : 'loading', items };
}

/** Finds the box a post or reply is written in. `open` may press the control that shows it, never one that sends. */
export function pageBox(ask: BoxAsk): BoxRead {
  const all = (sel: string, root: ParentNode = document): HTMLElement[] => {
    const out = [...root.querySelectorAll<HTMLElement>(sel)];
    const self = (root as Element).shadowRoot;
    if (self) out.push(...all(sel, self));
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) out.push(...all(sel, el.shadowRoot));
    return out;
  };
  const { source, mode } = ask;
  const label = (el: Element) => `${el.getAttribute('aria-label') ?? ''} ${el.textContent ?? ''}`.trim();
  const edit = '[contenteditable="true"]';
  let root: ParentNode | undefined = document, sel = `${edit}[role="textbox"]`, opener: HTMLElement | undefined;
  if (source === 'x') sel = `[data-testid="tweetTextarea_0"]${edit}, [data-testid="tweetTextarea_0"] ${edit}`;
  if (source === 'discord') sel = `${edit}[role="textbox"][data-slate-editor="true"]`;
  if (source === 'facebook') {
    sel = `[role="dialog"] ${edit}[role="textbox"]`;
    opener = all('[aria-label="Create a post"] [role="button"], [role="main"] [role="button"]').find((b) => /what.s on your mind/i.test(label(b)));
  }
  if (source === 'reddit') {
    if (mode === 'title') sel = 'textarea[name="title"], input[name="title"]';
    else sel = `shreddit-composer ${edit}, [slot="rte"]${edit}, [slot="rte"] ${edit}, textarea[name="text"]`;
    if (mode === 'reply') {
      // Only inside the comment being answered: the page's own box would answer the post instead.
      root = all(`shreddit-comment[thingid="t1_${ask.comment ?? ''}"]`)[0];
      const inner = root ? all(`button, ${edit}, textarea`, root).filter((el) => { const c = el.closest('shreddit-comment'); return !c || c === root; }) : [];
      opener = inner.find((b) => b.tagName === 'BUTTON' && /^reply$/i.test((b.textContent ?? '').trim()));
      sel = `${edit}, textarea`;
    }
  }
  if (source === 'gmail') {
    sel = `[role="main"] ${edit}[role="textbox"], [role="main"] ${edit}.editable`;
    opener = all('[role="main"] .ams.bkH, [role="main"] [role="button"][aria-label^="Reply" i]').filter((b) => !/reply (to )?all/i.test(label(b))).at(-1);
  }
  if (source === 'outlook') opener = all('button[aria-label^="Reply" i], [role="button"][aria-label^="Reply" i]').find((b) => !/reply all/i.test(label(b)));
  const nested = (el: HTMLElement) => source === 'reddit' && mode === 'reply' && el.closest('shreddit-comment') !== root && el.closest('shreddit-comment') !== null;
  const box = root && all(sel, root).find((el) => !nested(el));
  if (!box) {
    if (ask.act === 'open') opener?.click();
    return { found: false, opened: ask.act === 'open' && Boolean(opener), text: '' };
  }
  if (ask.act === 'focus') {
    box.scrollIntoView({ block: 'center' });
    box.focus();
  }
  // An empty editor shows its hint as its text; the words really typed sit in its own spans, without the hint.
  let text = 'value' in box ? String((box as HTMLTextAreaElement).value) : '';
  if (!('value' in box)) {
    const copy = box.cloneNode(true) as HTMLElement;
    for (const hint of copy.querySelectorAll('[data-slate-placeholder], [class*="placeholder" i], [aria-hidden="true"]')) hint.remove();
    text = copy.textContent ?? '';
  }
  return { found: true, opened: false, text: text.replace(/[\s\u200b\ufeff]+/g, '') };
}

/** Hands the page's own picture field a file, as choosing one would. */
export function attachPicture(p: { readonly name: string; readonly type: string; readonly data: string }): boolean {
  const all = (sel: string, root: ParentNode = document): HTMLInputElement[] => {
    const out = [...root.querySelectorAll<HTMLInputElement>(sel)];
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) out.push(...all(sel, el.shadowRoot));
    return out;
  };
  const fields = all('input[type="file"]').filter((f) => !f.accept || /image|\*\/\*|\.(png|jpe?g|gif|webp)/i.test(f.accept));
  // A post being written in a dialog has its own field; the page behind it may have another.
  const field = fields.find((f) => f.closest('[role="dialog"]')) ?? fields[0];
  if (!field) return false;
  const bytes = Uint8Array.from(atob(p.data), (c) => c.charCodeAt(0));
  const files = new DataTransfer();
  files.items.add(new File([bytes], p.name, { type: p.type }));
  field.files = files.files;
  field.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  field.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  return true;
}
