/** HTTP calls to the web app's /api/desktop/* routes. Pure over an injected fetch. Never logs a token. */
import type { DesktopAccount, SignInProvider } from '../../shared/morf-auth.js';

export type AuthFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export const DESKTOP_CLIENT_ID = 'morf-desktop';

export interface TokenResponse {
  readonly accessToken: string;
  readonly expiresIn: number;
  readonly refreshToken: string;
  readonly refreshExpiresIn: number;
}

export class DesktopAuthHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** The OAuth error code (invalid_grant means: sign in again). */
    readonly code: string | null,
  ) {
    super(message);
    this.name = 'DesktopAuthHttpError';
  }
}

export function authorizeUrl(origin: string, p: { redirectUri: string; codeChallenge: string; state: string; userCode: string; deviceName: string; provider?: SignInProvider; signUp?: boolean }): string {
  const u = new URL('/desktop/authorize', origin);
  u.searchParams.set('client_id', DESKTOP_CLIENT_ID);
  u.searchParams.set('redirect_uri', p.redirectUri);
  u.searchParams.set('code_challenge', p.codeChallenge);
  u.searchParams.set('code_challenge_method', 'S256');
  u.searchParams.set('state', p.state);
  u.searchParams.set('user_code', p.userCode);
  u.searchParams.set('device_name', p.deviceName);
  // The authorize page hands it to /sign-in, which starts that provider (GitHub, Google) directly.
  if (p.provider) u.searchParams.set('provider', p.provider);
  // A new owner: the authorize page sends a signed-out visitor to sign-up instead of sign-in (apps/site desktop/authorize).
  if (p.signUp) u.searchParams.set('intent', 'signup');
  return u.toString();
}

async function post(fetchImpl: AuthFetch, url: string, body: Record<string, string>, bearer?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  return fetchImpl(url, { method: 'POST', headers, body: new URLSearchParams(body).toString() });
}

function asTokens(body: unknown): TokenResponse {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.access_token !== 'string' || typeof b.refresh_token !== 'string' || typeof b.expires_in !== 'number') {
    throw new DesktopAuthHttpError('The token endpoint answered without tokens.', 200, null);
  }
  return {
    accessToken: b.access_token,
    refreshToken: b.refresh_token,
    expiresIn: b.expires_in,
    refreshExpiresIn: typeof b.refresh_expires_in === 'number' ? b.refresh_expires_in : 30 * 24 * 3600,
  };
}

async function failure(res: { status: number; json(): Promise<unknown> }, what: string): Promise<never> {
  let code: string | null = null;
  let detail = '';
  try {
    const b = (await res.json()) as Record<string, unknown>;
    code = typeof b.error === 'string' ? b.error : null;
    detail = typeof b.error_description === 'string' ? `: ${b.error_description}` : code ? `: ${code}` : '';
  } catch {
    /* no body */
  }
  throw new DesktopAuthHttpError(`${what} failed (HTTP ${res.status})${detail}`, res.status, code);
}

export async function exchangeCode(fetchImpl: AuthFetch, origin: string, p: { code: string; verifier: string; redirectUri: string }): Promise<TokenResponse> {
  const res = await post(fetchImpl, new URL('/api/desktop/token', origin).toString(), {
    grant_type: 'authorization_code',
    client_id: DESKTOP_CLIENT_ID,
    code: p.code,
    code_verifier: p.verifier,
    redirect_uri: p.redirectUri,
  });
  if (!res.ok) return failure(res, 'Sign-in');
  return asTokens(await res.json());
}

export async function refreshTokens(fetchImpl: AuthFetch, origin: string, refreshToken: string): Promise<TokenResponse> {
  const res = await post(fetchImpl, new URL('/api/desktop/token', origin).toString(), {
    grant_type: 'refresh_token',
    client_id: DESKTOP_CLIENT_ID,
    refresh_token: refreshToken,
  });
  if (!res.ok) return failure(res, 'Refreshing the sign-in');
  return asTokens(await res.json());
}

export async function revokeToken(fetchImpl: AuthFetch, origin: string, token: string): Promise<void> {
  await post(fetchImpl, new URL('/api/desktop/revoke', origin).toString(), { token });
}

export function parseAccount(body: unknown): DesktopAccount | null {
  const b = (body ?? {}) as Record<string, any>;
  const u = b.user;
  const s = b.session;
  if (!u || typeof u.id !== 'string' || typeof u.email !== 'string' || !s || typeof s.id !== 'string') return null;
  const w = b.workspace;
  return {
    id: u.id,
    plan: typeof b.plan?.status === "string" ? { name: typeof b.plan.tierName === "string" ? b.plan.tierName : "Morf", status: b.plan.status, entitled: b.plan.entitled === true, until: typeof b.plan.currentPeriodEnd === "string" ? b.plan.currentPeriodEnd : null } : undefined,
    email: u.email,
    name: typeof u.name === 'string' ? u.name : null,
    image: typeof u.image === 'string' ? u.image : null,
    workspace:
      w && typeof w.id === 'string' && typeof w.slug === 'string'
        ? { id: w.id, slug: w.slug, name: typeof w.name === 'string' ? w.name : null, role: typeof w.role === 'string' ? w.role : null }
        : null,
    session: { id: s.id, deviceName: String(s.deviceName ?? ''), createdAt: String(s.createdAt ?? '') },
  };
}

export async function fetchAccount(fetchImpl: AuthFetch, origin: string, accessToken: string): Promise<DesktopAccount> {
  const res = await fetchImpl(new URL('/api/desktop/me', origin).toString(), {
    method: 'GET',
    headers: { accept: 'application/json', authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) return failure(res, 'Reading the account');
  const account = parseAccount(await res.json());
  if (!account) throw new DesktopAuthHttpError('The account endpoint answered without an account.', res.status, null);
  return account;
}
