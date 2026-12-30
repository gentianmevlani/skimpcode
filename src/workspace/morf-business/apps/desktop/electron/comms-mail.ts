/**
 * comms makers (owner, 2026-11-15): a newsletter, announcement or campaign email to one customer, sent through the Mac's
 * Mail from the owner's own address, the way an invoice goes (electron/invoice-mail.ts). The Workspace sends to each
 * customer one at a time, after the owner pressed Send once on what they were shown.
 *
 * Main adds the footer itself (shared/comms-mail.ts `withFooter`: why they got it, reply "unsubscribe", the business's
 * name and postal address), so no marketing email leaves without it. A document Morf drafted on the board can go along
 * as a PDF: main reads it from the Canvas's own store by id (the page never hands in a file), prints it once with no
 * script and no network, and reuses that PDF for every customer. "Sent" is said only when Mail answers that it sent it.
 *
 * Pure: main hands in the reader, the printer, the folder, the file calls and the AppleScript runner, so
 * tests/comms-mail.test.ts drives it all. The script takes the address, subject, body and file as arguments, so nothing
 * the page sends is ever spliced into the script.
 */
import { createHash } from 'node:crypto';

import {
  COMMS_ADDRESS_MAX, COMMS_BODY_MAX, COMMS_BUSINESS_MAX, COMMS_EMAIL, COMMS_SUBJECT_MAX, footerProblem, MADE_DOCUMENT_ID, MADE_DOCUMENT_MAX, withFooter,
  type CommsMail, type CommsMailResult, type MadeDocumentResult,
} from '../shared/comms-mail.js';
import { MAIL_SCRIPT } from './invoice-mail.js';

/** A document Morf drafted (electron/canvas-service.ts `readForShare`): finished ones only. */
export interface MadeDocument { readonly html: string; readonly kind: string; readonly title: string }

export interface CommsMailDeps {
  /** A finished document from the Canvas's own store, or null. */
  document(id: string): MadeDocument | null;
  /** A page printed to PDF bytes (a hidden window, no script). */
  printPdf(html: string): Promise<Uint8Array>;
  /** Where the PDFs are kept: Morf's own folder, never somewhere the page chose. */
  folder(): string;
  exists(path: string): boolean;
  /** Writes the file, making its folder. */
  write(path: string, bytes: Uint8Array): void;
  /** Runs an AppleScript with arguments; resolves to its output, or rejects with the error text. */
  osascript(lines: readonly string[], argv: readonly string[]): Promise<string>;
  now(): Date;
  mac: boolean;
}

/** Words only: a new message to the address, then send (Mail answers true when it sent it). */
export const TEXT_SCRIPT: readonly string[] = [
  'on run argv',
  'set theTo to item 1 of argv',
  'set theSubject to item 2 of argv',
  'set theBody to item 3 of argv',
  'tell application "Mail"',
  'set m to make new outgoing message with properties {subject:theSubject, content:theBody & return & return, visible:false}',
  'tell m',
  'make new to recipient at end of to recipients with properties {address:theTo}',
  'end tell',
  'set sentIt to send m',
  'return sentIt as string',
  'end tell',
  'end run',
];

/** The documents an email can carry: a page or a document, never a video, deck, logo or picture. */
const ATTACHABLE: ReadonlySet<string> = new Set(['document', 'page']);

export function checkCommsMail(raw: unknown): CommsMail | null {
  const m = raw as Partial<CommsMail> | null;
  if (!m || typeof m !== 'object') return null;
  const { to, subject, body, business, address, attach } = m;
  if (typeof to !== 'string' || !COMMS_EMAIL.test(to.trim())) return null;
  if (typeof subject !== 'string' || !subject.trim() || subject.length > COMMS_SUBJECT_MAX || /[\r\n]/.test(subject)) return null;
  if (typeof body !== 'string' || !body.trim() || body.length > COMMS_BODY_MAX) return null;
  if (typeof business !== 'string' || business.length > COMMS_BUSINESS_MAX) return null;
  if (typeof address !== 'string' || address.length > COMMS_ADDRESS_MAX) return null;
  if (footerProblem(business, address)) return null;
  if (attach !== null && attach !== undefined && (typeof attach !== 'string' || !MADE_DOCUMENT_ID.test(attach))) return null;
  return { to: to.trim(), subject: subject.trim(), body, business, address, attach: attach ?? null };
}

/** A drafted page printed with nothing reaching out: no script runs (the printer has none) and nothing loads from the web. */
export function offline(html: string): string {
  const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; style-src 'unsafe-inline' data:; font-src data:">`;
  const head = /<head[^>]*>/i.exec(html);
  return head ? `${html.slice(0, head.index + head[0].length)}${csp}${html.slice(head.index + head[0].length)}` : `${csp}${html}`;
}

/** The attachment's name as the customer sees it: the document's title, tidied. */
export const attachmentName = (title: string): string => `${title.replace(/[^A-Za-z0-9 ._-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Newsletter'}.pdf`;

/** The words of a finished document Morf drafted on the board, or why not. */
export function readMadeDocument(deps: Pick<CommsMailDeps, 'document'>, raw: unknown): MadeDocumentResult {
  if (typeof raw !== 'string' || !MADE_DOCUMENT_ID.test(raw)) return { ok: false, message: 'That isn’t one of SkimpCode’s documents.' };
  const doc = deps.document(raw);
  if (!doc || !ATTACHABLE.has(doc.kind)) return { ok: false, message: 'That document isn’t finished yet, or is gone.' };
  if (doc.html.length > MADE_DOCUMENT_MAX) return { ok: false, message: 'That document is too big to read into an email.' };
  return { ok: true, title: doc.title, html: doc.html };
}

/** The PDF for a document, printed the first time and kept by its content, so N customers share one print. */
async function pdfOf(deps: CommsMailDeps, html: string, title: string): Promise<string> {
  const key = createHash('sha256').update(html).digest('hex').slice(0, 24);
  const path = `${deps.folder().replace(/\/+$/, '')}/${key}/${attachmentName(title)}`;
  if (!deps.exists(path)) deps.write(path, await deps.printPdf(offline(html)));
  return path;
}

function mailProblem(text: string): CommsMailResult {
  // -1743: the owner has not let Morf use Mail (System Settings › Privacy & Security › Automation).
  if (/-1743|not authori[sz]ed|not allowed/i.test(text)) return { ok: false, reason: 'permission', message: 'SkimpCode needs your OK to use Mail: allow it in System Settings › Privacy & Security › Automation, then send again.' };
  if (/account/i.test(text)) return { ok: false, reason: 'no-account', message: 'Mail has no account to send from. Add one in Mail, then send again.' };
  return { ok: false, reason: 'failed', message: "Mail didn't send it. Nothing went out; try again." };
}

export async function sendCommsMail(deps: CommsMailDeps, raw: unknown): Promise<CommsMailResult> {
  if (!deps.mac) return { ok: false, reason: 'unsupported', message: 'Sending through Mail works on a Mac.' };
  const mail = checkCommsMail(raw);
  if (!mail) return { ok: false, reason: 'invalid', message: "That email can't be sent as it is: check the address, the subject, and your business's name and mailing address." };
  let pdf: string | null = null;
  if (mail.attach) {
    const doc = readMadeDocument(deps, mail.attach);
    if (!doc.ok) return { ok: false, reason: 'no-document', message: `${doc.message} Nothing was sent.` };
    try {
      pdf = await pdfOf(deps, doc.html, doc.title);
    } catch {
      // Every customer's email would hit the same thing: the Workspace stops the run on this reason.
      return { ok: false, reason: 'no-document', message: "The PDF to attach couldn't be made, so nothing was sent." };
    }
  }
  const body = withFooter(mail.body, mail.business, mail.address);
  let out: string;
  try {
    out = pdf
      ? await deps.osascript(MAIL_SCRIPT, [mail.to, mail.subject, body, pdf])
      : await deps.osascript(TEXT_SCRIPT, [mail.to, mail.subject, body]);
  } catch (error) {
    return mailProblem(error instanceof Error ? error.message : String(error));
  }
  if (out.trim().toLowerCase() !== 'true') return { ok: false, reason: 'failed', message: "Mail didn't confirm it sent the message, so it isn't marked sent. Check Mail's Outbox." };
  return { ok: true, sentAt: deps.now().toISOString() };
}
