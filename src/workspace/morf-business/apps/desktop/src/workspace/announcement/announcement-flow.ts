/**
 * The Announcement maker's rules, without its look (owner, 2026-11-15, wave 1): a short notice (closed, new hours, a new
 * service, a price change), drafted by Morf as a printable sign on the board, and said three ways, each on the owner's
 * press: the sign saved as a PDF or PNG; an email to the customers through the Newsletter's send (the same list, footer
 * and rules); and a post through the Campaign's posting path (main asks before anything is published). Pure, apart from
 * the notice kept per business so it is there when the Workspace opens again.
 */
import type { SocialDraft, SocialNetwork } from '../../../shared/social-feeds';
import { exportDocument, factLines, type DocsHub } from '../newsletter/comms-flow';
import { fitTo, postLimit } from '../campaign/posting';

export const ANNOUNCEMENT_KINDS = [
  { id: 'closed', label: 'Closed', example: 'Closed Thursday, Nov 27 for Thanksgiving. Back Friday at 8.' },
  { id: 'hours', label: 'New hours', example: 'New hours from Dec 1: Monday to Saturday, 8 to 6. Closed Sundays.' },
  { id: 'new', label: 'Something new', example: 'Now doing gutter cleaning. Book it with your next visit.' },
  { id: 'price', label: 'Price change', example: 'From Jan 1, a standard visit is $95.' },
  { id: 'other', label: 'Something else', example: 'Tell your customers what’s happening.' },
] as const;
export type AnnouncementKind = (typeof ANNOUNCEMENT_KINDS)[number]['id'];
export const isAnnouncementKind = (v: unknown): v is AnnouncementKind => ANNOUNCEMENT_KINDS.some((k) => k.id === v);
export const kindOf = (id: AnnouncementKind) => ANNOUNCEMENT_KINDS.find((k) => k.id === id)!;

/** The notice as the owner wrote it, kept per business. */
export interface Notice {
  readonly kind: AnnouncementKind;
  readonly words: string;
}

const KEY = 'morf.workspace.announcement.v1';
export function loadNotice(storage: Pick<Storage, 'getItem'> | null, scope: string): Notice {
  try {
    const raw = JSON.parse(storage?.getItem(`${KEY}:${scope}`) ?? 'null') as Partial<Notice> | null;
    if (raw && isAnnouncementKind(raw.kind) && typeof raw.words === 'string') return { kind: raw.kind, words: raw.words.slice(0, 1_200) };
  } catch { /* a fresh notice */ }
  return { kind: 'closed', words: '' };
}
export function saveNotice(storage: Pick<Storage, 'setItem'> | null, scope: string, notice: Notice): void {
  try { storage?.setItem(`${KEY}:${scope}`, JSON.stringify({ kind: notice.kind, words: notice.words.slice(0, 1_200) })); } catch { /* typed again next time */ }
}

const HEX = /^#[0-9a-f]{6}$/i;

/** What Morf is asked to draft: one printable sign, from the owner's words alone. */
export function signPrompt(a: { readonly businessName: string; readonly kind: string | null; readonly accent: string | null; readonly notice: Notice }): string {
  const name = a.businessName.trim() || 'the business';
  return [
    `A printable sign from ${name}${a.kind ? ` (${a.kind.trim()})` : ''} to put up for customers and share: ${kindOf(a.notice.kind).label.toLowerCase()}.`,
    `It says, in the owner's words (use these facts and no others: no made-up dates, times or prices):\n${factLines(a.notice.words, 1_200)}`,
    `A big, clear headline, the details under it in a few short lines, and ${name} at the bottom. Readable from across a room.`,
    `Letter size, portrait, on white${a.accent && HEX.test(a.accent) ? `, with ${a.accent} as the brand colour` : ''}. No photos, image links or icons from the web.`,
  ].join('\n\n');
}

/** The email's subject: the notice's first line, short. */
export function noticeSubject(words: string, fallback: string): string {
  const first = words.split(/\r?\n|(?<=[.!?])\s/)[0]?.trim().replace(/[.!]+$/, '') ?? '';
  return fitTo(first || fallback, 90);
}

/** The post for one network, from the notice, fitted to its limit. Reddit also needs a community and a title. */
export function noticePost(network: SocialNetwork, words: string, reddit: { readonly subreddit: string; readonly title: string } = { subreddit: '', title: '' }): SocialDraft {
  const text = fitTo(words, postLimit(network));
  return network === 'reddit' ? { network, subreddit: reddit.subreddit.trim().replace(/^r\//i, ''), title: reddit.title.trim(), text } : { network, text };
}

/** The sign, saved through the Canvas's own export (the owner picks where). */
export const saveSign = (hub: Pick<DocsHub, 'canvasExport'> | null, id: string, format: 'pdf' | 'png'): Promise<string> => exportDocument(hub, id, format);
