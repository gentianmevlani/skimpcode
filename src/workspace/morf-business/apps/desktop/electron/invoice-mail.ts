/**
 * Sending an invoice through the Mac's Mail (owner, 2026-11-11: "okay let's send it to the email we have on file"): the
 * invoice is printed to a PDF and Mail sends it, attached, to the customer's address. "Sent" is said only when Mail
 * answers that it sent the message; anything else is reported as not sent, with why.
 *
 * Pure: main hands in the PDF printer, the folder, the file writer and the AppleScript runner, so
 * tests/invoice-mail.test.ts drives it all. The script takes the address, subject, body and file as arguments, so
 * nothing the page sends is ever spliced into the script.
 */
import type { InvoiceMail, InvoiceMailResult } from '../shared/desktop-canvas.js';

export interface InvoiceMailDeps {
  /** The page printed to PDF bytes (a hidden window, no script). */
  printPdf(html: string): Promise<Uint8Array>;
  /** Where the PDF is kept: Morf's own folder, never somewhere the page chose. */
  folder(): string;
  write(path: string, bytes: Uint8Array): void;
  /** Runs an AppleScript with arguments; resolves to its output, or rejects with the error text. */
  osascript(lines: readonly string[], argv: readonly string[]): Promise<string>;
  now(): Date;
  mac: boolean;
}

const EMAIL = /^[^\s@<>"'`,;]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,24}$/i;
const FILE = /^[A-Za-z0-9 ._-]{1,100}\.pdf$/;

/** The script: a new message, the address, the PDF attached after the words, then send (Mail answers true when sent). */
export const MAIL_SCRIPT: readonly string[] = [
  'on run argv',
  'set theTo to item 1 of argv',
  'set theSubject to item 2 of argv',
  'set theBody to item 3 of argv',
  'set thePdf to POSIX file (item 4 of argv)',
  'tell application "Mail"',
  'set m to make new outgoing message with properties {subject:theSubject, content:theBody & return & return, visible:false}',
  'tell m',
  'make new to recipient at end of to recipients with properties {address:theTo}',
  'tell content to make new attachment with properties {file name:thePdf} at after last paragraph',
  'end tell',
  // Mail drops an attachment it has not finished reading when send comes at once.
  'delay 1.5',
  'set sentIt to send m',
  'return sentIt as string',
  'end tell',
  'end run',
];

export function checkMail(raw: unknown): InvoiceMail | null {
  const m = raw as Partial<InvoiceMail> | null;
  if (!m || typeof m !== 'object') return null;
  const { to, subject, body, html, fileName } = m;
  if (typeof to !== 'string' || !EMAIL.test(to.trim())) return null;
  if (typeof subject !== 'string' || !subject.trim() || subject.length > 300 || /[\r\n]/.test(subject)) return null;
  if (typeof body !== 'string' || body.length > 8_000) return null;
  if (typeof html !== 'string' || !html.trim() || html.length > 400_000) return null;
  if (typeof fileName !== 'string' || !FILE.test(fileName)) return null;
  return { to: to.trim(), subject: subject.trim(), body, html, fileName };
}

export async function sendInvoiceByMail(deps: InvoiceMailDeps, raw: unknown): Promise<InvoiceMailResult> {
  if (!deps.mac) return { ok: false, reason: 'unsupported', message: 'Sending through Mail works on a Mac.' };
  const mail = checkMail(raw);
  if (!mail) return { ok: false, reason: 'invalid', message: "That email address or invoice can't be sent as it is." };
  let pdf: string;
  try {
    const bytes = await deps.printPdf(mail.html);
    pdf = `${deps.folder().replace(/\/+$/, '')}/${mail.fileName}`;
    deps.write(pdf, bytes);
  } catch {
    return { ok: false, reason: 'failed', message: "The invoice PDF couldn't be made, so nothing was sent." };
  }
  let out: string;
  try {
    out = await deps.osascript(MAIL_SCRIPT, [mail.to, mail.subject, mail.body, pdf]);
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    // -1743: the owner has not let Morf use Mail (System Settings › Privacy & Security › Automation).
    if (/-1743|not authori[sz]ed|not allowed/i.test(text)) return { ok: false, reason: 'permission', message: 'SkimpCode needs your OK to use Mail: allow it in System Settings › Privacy & Security › Automation, then send again.' };
    if (/account/i.test(text)) return { ok: false, reason: 'no-account', message: 'Mail has no account to send from. Add one in Mail, then send again.' };
    return { ok: false, reason: 'failed', message: "Mail didn't send it. Nothing went out; try again." };
  }
  if (out.trim().toLowerCase() !== 'true') return { ok: false, reason: 'failed', message: "Mail didn't confirm it sent the message, so it isn't marked sent. Check Mail's Outbox." };
  return { ok: true, sentAt: deps.now().toISOString() };
}
