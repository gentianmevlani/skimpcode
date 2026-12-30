export type DesktopAuthStatus = 'signed-out' | 'pending' | 'signed-in';

export interface DesktopAccount {
  readonly plan?: { name: string; status: string; entitled: boolean; until: string | null };
  readonly id: string;
  readonly email: string;
  readonly name: string | null;
  readonly image: string | null;
  readonly workspace: { readonly id: string; readonly slug: string; readonly name: string | null; readonly role: string | null } | null;
  /** This desktop install's server-side session (shown as "Signed in on <device> since <date>"). */
  readonly session: { readonly id: string; readonly deviceName: string; readonly createdAt: string };
}

export interface DesktopAuthPending {
  /** The code the browser page shows too: ABCD-1234. */
  readonly userCode: string;
  /** How the browser returns: the morf:// scheme or a 127.0.0.1 listener. */
  readonly via: 'protocol' | 'loopback';
  /** The page we opened, in case the owner needs to reopen it by hand. */
  readonly url: string;
  readonly expiresAt: string;
}

export interface DesktopAuthSnapshot {
  readonly status: DesktopAuthStatus;
  readonly account: DesktopAccount | null;
  /** The web origin accounts live on (https://trymorf.com unless WHOLESTACK_ORIGIN is set). */
  readonly origin: string;
  readonly pending: DesktopAuthPending | null;
  /** The last thing that went wrong, in words (denied, expired, offline, keychain locked). */
  readonly error: string | null;
  /** False when the OS keychain is unavailable: the sign-in lasts only until quit. */
  readonly keychain: boolean;
}

/** Identity providers the Morf sign-in page can start directly (Auth.js provider ids). */
export const SIGN_IN_PROVIDERS = ['apple', 'google', 'github'] as const;
export type SignInProvider = (typeof SIGN_IN_PROVIDERS)[number];

export function isSignInProvider(value: unknown): value is SignInProvider {
  return typeof value === 'string' && (SIGN_IN_PROVIDERS as readonly string[]).includes(value);
}

export interface DesktopSignInOptions {
  /**
   * Go straight to this provider's sign-in. The web app starts it only when that provider is
   * configured there; otherwise the usual sign-in page shows. Absent: the usual page.
   */
  readonly provider?: SignInProvider;
  /**
   * Open the site's sign-up page instead of sign-in (`intent=signup`, as the iPhone app's Create account). The first screen
   * offers both: Morf signs people in before anything else (owner, 2026-11-15).
   */
  readonly signUp?: boolean;
}

