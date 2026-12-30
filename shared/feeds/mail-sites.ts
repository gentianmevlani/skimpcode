/**
 * Standalone persistent sandboxed webmail partitions for Gmail and Outlook Web
 * (`shared/feeds/mail-sites.ts`).
 *
 * Pure module (zero Node or DOM imports), mirroring `shared/feeds/social-sites.ts`:
 *   - Zero OAuth client setup, zero API keys, zero IMAP passwords.
 *   - Each webmail site keeps its own isolated Electron partition (`persist:skimpcode-mail-gmail`,
 *     `persist:skimpcode-mail-outlook`), starting signed out at the provider's normal sign-in URL
 *     and requiring only a one-time normal owner sign-in inside SkimpCode.
 *   - Strict host pinning prevents credential/settings phishing or stray navigation inside the guest.
 *
 * Main-process host: `electron/feeds/mail-sites.ts`.
 */
export const MAIL_WEB_PROVIDERS = ['gmail', 'outlook'] as const;
export type MailWebProvider = (typeof MAIL_WEB_PROVIDERS)[number];

export interface MailWebSite {
  readonly name: string;
  readonly home: string;
  readonly login: string;
  /** Cookies indicating an authenticated webmail session (any match = signed in). */
  readonly cookies: readonly string[];
  /** Hostnames allowed to stay inside the sandboxed mail webview (and their subdomains). */
  readonly hosts: readonly string[];
}

export const MAIL_WEB_SITES: Readonly<Record<MailWebProvider, MailWebSite>> = {
  gmail: {
    name: 'Gmail',
    home: 'https://mail.google.com/mail/u/0/#inbox',
    login: 'https://accounts.google.com/ServiceLogin?service=mail&continue=https%3A%2F%2Fmail.google.com%2Fmail%2F',
    cookies: ['SID', 'HSID', 'SSID', '__Secure-1PSID', '__Secure-3PSID'],
    hosts: ['mail.google.com'],
  },
  outlook: {
    name: 'Outlook Web',
    home: 'https://outlook.office.com/mail/',
    login: 'https://outlook.office.com/mail/',
    cookies: ['OIDCAuth', 'OpenIdConnect.token.v1', 'RPSSecAuth', 'MSPAuth', 'OAuthToken'],
    hosts: ['outlook.office.com', 'outlook.office365.com', 'outlook.live.com'],
  },
};

export const mailPartition = (provider: MailWebProvider): string => `persist:skimpcode-mail-${provider}`;

export const isMailPartition = (partition?: string): boolean =>
  typeof partition === 'string' && MAIL_WEB_PROVIDERS.some((p) => mailPartition(p) === partition);

/** Allowed SSO identity providers for one-time owner sign-in inside SkimpCode. */
const MAIL_SIGN_IN_HOSTS = [
  'accounts.google.com',
  'accounts.youtube.com',
  'login.live.com',
  'login.microsoftonline.com',
  'login.microsoft.com',
  'appleid.apple.com',
];

/** Sensitive account/security/billing paths never touched by automated DOM extraction. */
const MAIL_SENSITIVE_PATH_RE =
  /\/(?:security|password|signin|sign-in|login|oauth|billing|payment|account-recovery|2fa|mfa|myaccount|settings\/accounts)\b/i;

/**
 * Classifies where a navigation target inside a mail webview belongs:
 *   - `'widget'`: stays inside the sandboxed mail webview
 *   - `'sign-in'`: allowed in a locked-down sign-in popup window
 *   - `'browser'`: external link opened safely in the owner's default browser
 *   - `'blocked'`: non-http(s) or invalid URL, denied fail-closed
 */
export function mailSiteDestination(
  provider: MailWebProvider,
  raw: string,
): 'widget' | 'sign-in' | 'browser' | 'blocked' {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'blocked';
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'blocked';
  if (url.protocol === 'https:') {
    if (MAIL_WEB_SITES[provider].hosts.some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`))) {
      return 'widget';
    }
    if (MAIL_SIGN_IN_HOSTS.includes(url.hostname)) return 'sign-in';
  }
  return 'browser';
}

/** True when a webmail URL is safe for read-only inbox/thread DOM inspection (never login/SSO/security). */
export function isSafeMailReadUrl(provider: MailWebProvider, raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  if (!MAIL_WEB_SITES[provider].hosts.some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`))) {
    return false;
  }
  if (MAIL_SENSITIVE_PATH_RE.test(url.pathname)) return false;
  return true;
}

/** Builds a zero-auth compose deeplink URL for Gmail or Outlook Web (draft only, never auto-sends). */
export function buildWebmailComposeUrl(
  provider: MailWebProvider,
  draft: { readonly to: string; readonly cc?: string; readonly subject?: string; readonly body?: string },
): string {
  if (provider === 'gmail') {
    const params = new URLSearchParams({ view: 'cm', fs: '1', to: draft.to.trim() });
    if (draft.cc?.trim()) params.set('cc', draft.cc.trim());
    if (draft.subject?.trim()) params.set('su', draft.subject.trim());
    if (draft.body?.trim()) params.set('body', draft.body.trim());
    return `https://mail.google.com/mail/?${params.toString()}`;
  }
  const params = new URLSearchParams({ to: draft.to.trim() });
  if (draft.cc?.trim()) params.set('cc', draft.cc.trim());
  if (draft.subject?.trim()) params.set('subject', draft.subject.trim());
  if (draft.body?.trim()) params.set('body', draft.body.trim());
  return `https://outlook.office.com/mail/deeplink/compose?${params.toString()}`;
}
