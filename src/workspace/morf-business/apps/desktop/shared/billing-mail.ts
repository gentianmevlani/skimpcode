/**
 * The owner's own Mail sends the invoice. Morf only opens a prepared message (to, subject and body filled in), and the owner reads it and presses Send.
 * Morf never sends anything itself. The page asks main to open it, because the page never opens links on its own; main re-checks the address is a plain mailto first.
 */

export const BILLING_MAIL_CHANNELS = {
  /** invoke(url): true when Mail was asked to open this prepared message, false when the address was not a plain mailto or Mail would not open it. */
  open: 'billing-mail:open',
} as const;

/** Long enough for an invoice with a few lines, short enough that Mail never gets a wall of text. */
export const MAX_MAILTO_CHARS = 8000;

/** One raw address: no spaces and none of the characters that would start a second recipient, a parameter or an escape. */
export const MAIL_ADDRESS = /^[^\s@?&,;:%<>"]+@[^\s@?&,;:%<>"]+$/;

/** True only for `mailto:<one address or nothing>?subject=<encoded>&body=<encoded>`. No cc, bcc or other parameters, and nothing that is not plain text once decoded. */
export function isMailtoUrl(url: unknown): url is string {
  if (typeof url !== 'string' || url.length > MAX_MAILTO_CHARS || !url.startsWith('mailto:')) return false;
  if (/[\s\u0000-\u001f\u007f]/.test(url)) return false;
  const rest = url.slice('mailto:'.length);
  const q = rest.indexOf('?');
  if (q < 0) return false;
  const to = rest.slice(0, q);
  if (to !== '' && !MAIL_ADDRESS.test(to)) return false;
  const m = /^subject=([^&]*)&body=([^&]*)$/.exec(rest.slice(q + 1));
  if (!m) return false;
  try {
    decodeURIComponent(m[1]);
    decodeURIComponent(m[2]);
  } catch {
    return false;
  }
  return true;
}

export interface BillingMailBridge {
  /** Opens the prepared message in the owner's Mail. true when Mail was asked to open it. */
  open(url: string): Promise<boolean>;
}

declare global {
  interface Window {
    morfBillingMail?: BillingMailBridge;
  }
}
