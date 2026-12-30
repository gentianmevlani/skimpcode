/**
 * The comms makers' rules, without their look (owner, 2026-11-15): the Newsletter's, and the Announcement's and the
 * Campaign's emails, which go the same way.
 *
 * - Who it goes to: the business's customers with an email address (the records' `clients`, or Morf's own records),
 *   minus anyone on this business's opt-out list. The owner sees the list and the count, and can untick anyone.
 * - The email: one personal email per customer ("Hi Dana,"), sent through the Mac's Mail from the owner's own address,
 *   with the footer every marketing email ends with (shared/comms-mail.ts: reply "unsubscribe", name and mailing address).
 * - Sending: one press on "Send to N customers" after the owner saw it, then one email at a time, with a Stop. A sample
 *   business never sends, and a made-up address is never mailed.
 * - Morf's documents: what Morf drafted on the maker's tab (the Canvas's cards), read for their words and exported.
 */
import type { CanvasBridge } from '../../../shared/desktop-canvas';
import { COMMS_EMAIL, footerProblem, MADE_UP_ADDRESS, withFooter, type CommsMail, type CommsMailResult } from '../../../shared/comms-mail';
import type { CanvasArtifact, CanvasExportFormat, HubBridge } from '../../../shared/hub-api';
import { sampleBusiness } from '../../answers/sample/mode';
import { loadTabs } from '../../canvas/canvas-tabs';
import type { BillingStore } from '../../billing/unbilled';
import { SAMPLE_NOT_SENT } from '../../widget-runtime/invoices';
import { readCustomers, type MakerCustomer } from '../invoice/invoice-flow';

export { SAMPLE_NOT_SENT };

/** Where these lists are kept: the desktop's own storage, as the Workspace's boards are. */
export const commsStorage = (): Storage | null => { try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; } };

// ── Who it goes to ───────────────────────────────────────────────────────────────────────────────────────────────────

export interface Recipient {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  /** What the email calls them ("Dana"), or null for "Hello,". */
  readonly first: string | null;
}

export interface Audience {
  /** Customers with an email address who have not opted out, one per address, by name. */
  readonly reachable: readonly Recipient[];
  /** Customers on the opt-out list: never emailed. */
  readonly optedOut: readonly Recipient[];
  /** Customers with no email (or no real one) on file. */
  readonly noEmail: number;
}

const PERSON = /^[A-Z][a-z'’-]+(?:\s+[A-Z][a-z'’.-]+){1,2}$/;
/** The person's first name: the contact's, or the customer's own name when it is a person's ("Dana Rivera"). */
export function firstName(c: Pick<MakerCustomer, 'name' | 'contact'>): string | null {
  const from = c.contact?.trim() || (PERSON.test(c.name.trim()) ? c.name.trim() : '');
  const first = from.split(/\s+/)[0] ?? '';
  return /^[A-Za-z][A-Za-z'’-]{0,30}$/.test(first) ? first : null;
}

export const emailKey = (email: string): string => email.trim().toLowerCase();

export function audienceOf(customers: readonly MakerCustomer[], optOuts: ReadonlySet<string>): Audience {
  const reachable: Recipient[] = [];
  const optedOut: Recipient[] = [];
  const seen = new Set<string>();
  let noEmail = 0;
  for (const c of customers) {
    const email = c.email?.trim() ?? '';
    if (!email || !COMMS_EMAIL.test(email)) { noEmail += 1; continue; }
    const key = emailKey(email);
    if (seen.has(key)) continue;
    seen.add(key);
    const r: Recipient = { id: c.id, name: c.name, email, first: firstName(c) };
    (optOuts.has(key) ? optedOut : reachable).push(r);
  }
  return { reachable, optedOut, noEmail };
}

/** The business's customers, as the Invoice maker reads them (its records store's `clients`, or Morf's own records). */
export const readAudience = async (store: BillingStore | null, optOuts: ReadonlySet<string>): Promise<Audience> => audienceOf(await readCustomers(store), optOuts);

// ── The opt-out list and the mailing address, per business ───────────────────────────────────────────────────────────

const OPT_OUTS_KEY = 'morf.comms.opt-outs.v1';
const ADDRESS_KEY = 'morf.comms.mailing-address.v1';
const SENT_KEY = 'morf.comms.sent.v1';
type Store = Pick<Storage, 'getItem' | 'setItem'> | null;

const readList = (storage: Store, key: string): string[] => {
  try {
    const raw: unknown = JSON.parse(storage?.getItem(key) ?? '[]');
    return Array.isArray(raw) ? raw.filter((e): e is string => typeof e === 'string' && COMMS_EMAIL.test(e)) : [];
  } catch { return []; }
};
const writeList = (storage: Store, key: string, list: Iterable<string>): boolean => {
  try { storage?.setItem(key, JSON.stringify([...new Set(list)].sort())); return Boolean(storage); } catch { return false; }
};

/** Everyone who asked to stop getting this business's emails, by address. */
export const loadOptOuts = (storage: Store, scope: string): Set<string> => new Set(readList(storage, `${OPT_OUTS_KEY}:${scope}`).map(emailKey));

/** Takes an address off this business's emails for good. False when it isn't an address, or can't be kept. */
export function optOut(storage: Store, scope: string, email: string): boolean {
  const key = emailKey(email);
  if (!COMMS_EMAIL.test(key)) return false;
  return writeList(storage, `${OPT_OUTS_KEY}:${scope}`, [...loadOptOuts(storage, scope), key]);
}

/** Puts an address back (the owner marked the wrong person). */
export function optBackIn(storage: Store, scope: string, email: string): boolean {
  const key = emailKey(email);
  return writeList(storage, `${OPT_OUTS_KEY}:${scope}`, [...loadOptOuts(storage, scope)].filter((e) => e !== key));
}

/** The business's postal address for the footer, as the owner typed it. */
export function loadMailingAddress(storage: Store, scope: string): string {
  try { return storage?.getItem(`${ADDRESS_KEY}:${scope}`) ?? ''; } catch { return ''; }
}
export function saveMailingAddress(storage: Store, scope: string, address: string): void {
  try { storage?.setItem(`${ADDRESS_KEY}:${scope}`, address.slice(0, 300)); } catch { /* typed again next time */ }
}

/** Who this email (by subject) already went to, so a second press after a Stop never sends anyone the same one twice. */
const sentKey = (scope: string, subject: string) => `${SENT_KEY}:${scope}:${subject.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 200)}`;
export const loadSent = (storage: Store, scope: string, subject: string): Set<string> => new Set(readList(storage, sentKey(scope, subject)).map(emailKey));
export function markSent(storage: Store, scope: string, subject: string, email: string): void {
  writeList(storage, sentKey(scope, subject), [...loadSent(storage, scope, subject), emailKey(email)]);
}

// ── The email ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What the owner wrote: one subject and one body for everyone; each email opens with the customer's own name. */
export interface EmailDraft {
  readonly subject: string;
  readonly body: string;
  /** A document Morf drafted, attached as a PDF; null for words only. */
  readonly attach: string | null;
}

export interface Sender {
  readonly business: string;
  readonly address: string;
}

export const greeting = (r: Pick<Recipient, 'first'> | null): string => (r?.first ? `Hi ${r.first},` : 'Hello,');

/** The words one customer gets, before main adds the footer. */
export const personalBody = (r: Pick<Recipient, 'first'> | null, body: string): string => `${greeting(r)}\n\n${body.trim()}`;

export const emailFor = (r: Recipient, draft: EmailDraft, sender: Sender): CommsMail => ({
  to: r.email,
  subject: draft.subject.replace(/\s+/g, ' ').trim(),
  body: personalBody(r, draft.body),
  business: sender.business,
  address: sender.address,
  attach: draft.attach,
});

/** Exactly what the customer reads, footer and all: what the owner is shown before pressing Send. */
export const shownEmail = (r: Pick<Recipient, 'first'> | null, body: string, sender: Sender): string => withFooter(personalBody(r, body), sender.business, sender.address);

// ── Sending: one press, then one email at a time ─────────────────────────────────────────────────────────────────────

export type SendCheck = { readonly ok: true } | { readonly ok: false; readonly say: string };

/** Whether the owner's press can send, or the one thing in the way. A sample business never sends. */
export function canSend(o: { readonly sample: boolean; readonly canvas: Pick<CanvasBridge, 'sendCommsMail'> | undefined; readonly recipients: readonly Recipient[]; readonly draft: EmailDraft; readonly sender: Sender }): SendCheck {
  if (o.sample || sampleBusiness() !== null) return { ok: false, say: SAMPLE_NOT_SENT };
  if (!o.canvas?.sendCommsMail) return { ok: false, say: "Sending goes through Mail, from SkimpCode's desktop app." };
  if (!o.recipients.length) return { ok: false, say: 'Tick who it goes to first.' };
  if (!o.draft.subject.trim()) return { ok: false, say: 'Write a subject first.' };
  if (/[\r\n]/.test(o.draft.subject.trim())) return { ok: false, say: 'Keep the subject to one line.' };
  if (!o.draft.body.trim()) return { ok: false, say: 'Write the email first.' };
  const footer = footerProblem(o.sender.business, o.sender.address);
  return footer ? { ok: false, say: footer } : { ok: true };
}

export interface SendRun {
  readonly sent: readonly string[];
  readonly failed: readonly { readonly email: string; readonly why: string }[];
  /** The owner pressed Stop: the rest were not sent. */
  readonly stopped: boolean;
  /** Something every email after this one would hit too (Mail not allowed, no account): the run stopped there. */
  readonly halted: string | null;
  /** Not one was sent, and why (a sample business). */
  readonly refused: string | null;
}

/** Mail answers that stop a whole run: the next email would hit the same thing. */
const HALTS: ReadonlySet<string> = new Set(['permission', 'no-account', 'unsupported', 'no-document']);

/**
 * Sends to each customer in turn, waiting for Mail to answer one before the next goes, and checking Stop before each.
 * Called only after the owner's one press on "Send to N customers" (the panel's confirm). A sample never reaches `send`.
 */
export async function sendToEach(
  recipients: readonly Recipient[],
  make: (r: Recipient) => CommsMail,
  send: (mail: CommsMail) => Promise<CommsMailResult>,
  o: { readonly sample: boolean; stop(): boolean; onEach?(r: Recipient, result: CommsMailResult, at: number): void },
): Promise<SendRun> {
  if (o.sample || sampleBusiness() !== null) return { sent: [], failed: [], stopped: false, halted: null, refused: SAMPLE_NOT_SENT };
  const sent: string[] = [];
  const failed: { email: string; why: string }[] = [];
  let at = 0;
  for (const r of recipients) {
    if (o.stop()) return { sent, failed, stopped: true, halted: null, refused: null };
    at += 1;
    let result: CommsMailResult;
    if (MADE_UP_ADDRESS.test(r.email)) result = { ok: false, reason: 'invalid', message: 'A made-up address: not sent.' };
    else {
      try { result = await send(make(r)); } catch { result = { ok: false, reason: 'failed', message: "Mail didn't send it." }; }
    }
    o.onEach?.(r, result, at);
    if (result.ok) sent.push(r.email);
    else {
      failed.push({ email: r.email, why: result.message });
      if (HALTS.has(result.reason)) return { sent, failed, stopped: false, halted: result.message, refused: null };
    }
  }
  return { sent, failed, stopped: false, halted: null, refused: null };
}

// ── Morf's documents on the maker's tab ──────────────────────────────────────────────────────────────────────────────

/** The Canvas's calls the makers use: what Morf made, export, and news of a card finishing. */
export type DocsHub = Pick<HubBridge, 'canvasList' | 'canvasExport' | 'onCanvasEvent'> & Partial<Pick<HubBridge, 'canvasStatus'>>;
export const docsHub = (): DocsHub | null => (globalThis as { morfDocs?: DocsHub }).morfDocs ?? null;

const READABLE: ReadonlySet<string> = new Set(['document', 'page']);

/** The finished documents Morf made on this maker's tab in this business's Workspace, newest first. */
export function documentsOn(storage: Pick<Storage, 'getItem'> | null, scope: string, tab: string, made: readonly CanvasArtifact[]): CanvasArtifact[] {
  const owner = loadTabs(storage, scope).owner;
  return made
    .filter((a) => owner[a.id] === tab && a.status === 'ready' && READABLE.has(a.kind))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** Morf is still writing one on this tab. */
export const writingOn = (storage: Pick<Storage, 'getItem'> | null, scope: string, tab: string, made: readonly CanvasArtifact[]): boolean => {
  const owner = loadTabs(storage, scope).owner;
  return made.some((a) => owner[a.id] === tab && a.status === 'writing');
};

/** Saves a document out through the Canvas's own export (the owner picks where). The line to say, or '' when cancelled. */
export async function exportDocument(hub: Pick<DocsHub, 'canvasExport'> | null, id: string, format: CanvasExportFormat): Promise<string> {
  if (!hub) return "Saving needs SkimpCode's desktop app.";
  const res = await hub.canvasExport(id, format).catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) }));
  if (res.ok) return 'path' in res && res.path ? `Saved ${res.path.split('/').pop()}.` : 'Saved.';
  return 'error' in res && res.error ? res.error : '';
}

// ── A document's words ───────────────────────────────────────────────────────────────────────────────────────────────

const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'HEAD', 'TITLE', 'META', 'LINK', 'IFRAME', 'CANVAS', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'OBJECT', 'EMBED', 'VIDEO', 'AUDIO', 'IMG', 'PICTURE', 'MAP']);
const BLOCK = /^(?:P|DIV|SECTION|ARTICLE|HEADER|FOOTER|MAIN|ASIDE|NAV|H[1-6]|UL|OL|LI|BLOCKQUOTE|TABLE|TR|FIGURE|FIGCAPTION|HR|ADDRESS|PRE|DL|DT|DD)$/;
/** Blocks that end a paragraph (a blank line after); list items and rows only end a line. */
const PARAGRAPH = /^(?:P|H[1-6]|UL|OL|BLOCKQUOTE|TABLE|SECTION|ARTICLE|HEADER|FOOTER|FIGURE|ADDRESS|PRE|DL|HR)$/;

/** The words of part of a page, as an email reads them: paragraphs, headings and "• " list items. */
export function wordsOf(root: Node): string {
  const out: string[] = [];
  let line = '';
  const flush = () => { const t = line.replace(/\s+/g, ' ').trim(); if (t) out.push(t); line = ''; };
  const walk = (node: Node) => {
    if (node.nodeType === 3) { line += node.textContent ?? ''; return; }
    if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) return;
    const el = node as Element;
    const tag = el.tagName?.toUpperCase() ?? '';
    if (SKIP.has(tag) || el.hasAttribute?.('hidden') || el.getAttribute?.('aria-hidden') === 'true') return;
    if (tag === 'BR') { flush(); return; }
    const block = BLOCK.test(tag);
    if (block) flush();
    if (tag === 'LI') line += '• ';
    if (tag === 'TD' || tag === 'TH') line += ' ';
    node.childNodes.forEach(walk);
    if (block) { flush(); if (PARAGRAPH.test(tag)) out.push(''); }
  };
  walk(root);
  flush();
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const parse = (html: string): Document => new DOMParser().parseFromString(html, 'text/html');

/** The words of a document Morf drafted, for the body of an email. */
export function documentWords(html: string): string { const doc = parse(html); return wordsOf(doc.body ?? doc); }

/**
 * The parts Morf wrote for a plan (`<section data-post="x-start">`, its title in `[data-title]`, its words in `<p>`s), by
 * id. A part with no words is left out, so the maker keeps what it had.
 */
export function documentParts(html: string): Map<string, { readonly title: string | null; readonly text: string }> {
  const parts = new Map<string, { title: string | null; text: string }>();
  for (const el of Array.from(parse(html).querySelectorAll('[data-post]'))) {
    const id = el.getAttribute('data-post')?.trim().toLowerCase() ?? '';
    if (!/^[a-z0-9-]{1,40}$/.test(id) || parts.has(id)) continue;
    const titleEl = el.querySelector('[data-title]');
    const title = titleEl ? wordsOf(titleEl) || null : null;
    titleEl?.remove();
    const paras = Array.from(el.querySelectorAll('p, li'));
    const text = (paras.length ? paras.map((p) => (p.tagName === 'LI' ? `• ${wordsOf(p)}` : wordsOf(p))).filter(Boolean).join('\n\n') : wordsOf(el)).trim();
    if (text) parts.set(id, { title, text });
  }
  return parts;
}

/** Reads a document Morf drafted (through main, from the Canvas's own store) into its title and words. */
export async function readDocument(canvas: Pick<CanvasBridge, 'readMadeDocument'> | undefined, id: string): Promise<{ readonly ok: true; readonly title: string; readonly html: string; readonly words: string } | { readonly ok: false; readonly say: string }> {
  if (!canvas?.readMadeDocument) return { ok: false, say: "Reading SkimpCode's documents needs SkimpCode's desktop app." };
  const res = await canvas.readMadeDocument(id).catch(() => ({ ok: false as const, message: 'That document couldn’t be read. Try again.' }));
  if (!res.ok) return { ok: false, say: res.message };
  return { ok: true, title: res.title, html: res.html, words: documentWords(res.html) };
}

/** A prompt's facts, one per line, cut to what the Canvas reads (it takes 4,000 characters in all). */
export const factLines = (text: string, max = 1_600): string => text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).join('\n').slice(0, max);
