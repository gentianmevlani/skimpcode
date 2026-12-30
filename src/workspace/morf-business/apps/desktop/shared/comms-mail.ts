/**
 * The comms makers' email (owner, 2026-11-15: newsletters, announcements and campaigns in the business's Workspace): one
 * marketing email to one customer, sent through the Mac's Mail from the owner's own address, one personal email each.
 *
 * Every one ends with the same footer (US CAN-SPAM): why they got it, how to stop (reply "unsubscribe"), and the
 * business's name and postal address. Main appends it itself (electron/comms-mail.ts), so no email can go without it; the
 * Workspace shows the same footer, from this same function, before the owner presses Send. Pure: both sides import it.
 */

/** The same strict address check as an invoice through Mail (electron/invoice-mail.ts). */
export const COMMS_EMAIL = /^[^\s@<>"'`,;]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,24}$/i;
/** Addresses nobody can own (RFC 2606 and 6761): every sample customer has one, and none is ever mailed. */
export const MADE_UP_ADDRESS = /@(?:[a-z0-9-]+\.)*(?:example\.(?:com|net|org)|example|test|invalid|localhost)$/i;
/** A document Morf drafted on the board (electron/canvas-service.ts ids). */
export const MADE_DOCUMENT_ID = /^[a-z0-9-]{8,64}$/i;

export const COMMS_SUBJECT_MAX = 200;
export const COMMS_BODY_MAX = 20_000;
export const COMMS_BUSINESS_MAX = 120;
export const COMMS_ADDRESS_MAX = 300;
/** The most of a drafted document's page handed back to read its words from (the canvas keeps documents far smaller). */
export const MADE_DOCUMENT_MAX = 2_000_000;

/** One email to one customer. `attach`: a document Morf drafted on the board, attached as a PDF; null sends words only. */
export interface CommsMail {
  readonly to: string;
  readonly subject: string;
  /** The words, personal to this customer. The footer is not in them: main adds it. */
  readonly body: string;
  /** The footer's business name and postal address. */
  readonly business: string;
  readonly address: string;
  readonly attach: string | null;
}

export type CommsMailResult =
  | { readonly ok: true; readonly sentAt: string }
  | { readonly ok: false; readonly reason: 'invalid' | 'no-document' | 'permission' | 'no-account' | 'failed' | 'unsupported'; readonly message: string };

/** A document Morf drafted on the board, as its page, so the Workspace can read its words into an email. */
export type MadeDocumentResult =
  | { readonly ok: true; readonly title: string; readonly html: string }
  | { readonly ok: false; readonly message: string };

/** What a customer replies with to stop these emails. */
export const UNSUBSCRIBE_REPLY = 'unsubscribe';

const oneLine = (s: string, max: number): string => s.replace(/\s+/g, ' ').trim().slice(0, max);

/** The postal address as the footer prints it: its own lines, tidied, at most three (the rest joins the third). */
export function addressLines(address: string): string[] {
  const lines = address.slice(0, COMMS_ADDRESS_MAX).split(/\r?\n/).map((l) => oneLine(l, COMMS_ADDRESS_MAX)).filter(Boolean);
  return lines.length > 3 ? [...lines.slice(0, 2), lines.slice(2).join(', ')] : lines;
}

/** The footer every marketing email ends with. */
export function commsFooter(business: string, address: string): string {
  const name = oneLine(business, COMMS_BUSINESS_MAX);
  return [
    '—',
    `You're getting this because you're a customer of ${name}.`,
    `Don't want these emails? Reply "${UNSUBSCRIBE_REPLY}" and you won't get another.`,
    '',
    name,
    ...addressLines(address),
  ].join('\n');
}

/** The words with the footer under them: exactly what Mail sends. */
export const withFooter = (body: string, business: string, address: string): string => `${body.trimEnd()}\n\n${commsFooter(business, address)}`;

/** Why a footer can't be printed (no name, or no postal address), or null when it can. */
export function footerProblem(business: string, address: string): string | null {
  if (!oneLine(business, COMMS_BUSINESS_MAX)) return 'Your business needs a name to sign these emails with.';
  const lines = addressLines(address);
  if (!lines.length || lines.join(' ').length < 8) return 'Add your business’s mailing address. The law asks for one at the bottom of every marketing email.';
  return null;
}
