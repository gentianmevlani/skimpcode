/**
 * Parsing the browser's return to the app. Pure.
 *
 * Accepted:  morf://auth/callback?code=…&state=…
 *            morf://auth/callback?error=access_denied&state=…
 *            http://127.0.0.1:<port>/callback?… (the loopback fallback)
 * Anything else (another host or path, a duplicated param, no state) is null.
 */
export const PROTOCOL_SCHEME = 'morf';
export const PROTOCOL_CALLBACK = 'morf://auth/callback';

export type CallbackResult =
  | { readonly kind: 'code'; readonly code: string; readonly state: string }
  | { readonly kind: 'error'; readonly error: string; readonly state: string };

function single(q: URLSearchParams, key: string): string | null {
  const all = q.getAll(key);
  return all.length === 1 && all[0] ? all[0] : null;
}

export function isProtocolCallback(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === `${PROTOCOL_SCHEME}:` && u.host === 'auth' && u.pathname === '/callback';
  } catch {
    return false;
  }
}

export function parseCallbackUrl(raw: unknown, loopbackPort?: number): CallbackResult | null {
  if (typeof raw !== 'string' || raw.length > 4096) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const isProtocol = u.protocol === `${PROTOCOL_SCHEME}:` && u.host === 'auth' && u.pathname === '/callback';
  const isLoopback =
    loopbackPort !== undefined && u.protocol === 'http:' && u.hostname === '127.0.0.1' && Number(u.port) === loopbackPort && u.pathname === '/callback';
  if (!isProtocol && !isLoopback) return null;
  const state = single(u.searchParams, 'state');
  if (!state || !/^[A-Za-z0-9_-]{16,128}$/.test(state)) return null;
  const error = single(u.searchParams, 'error');
  if (error) return { kind: 'error', error: error.slice(0, 64), state };
  const code = single(u.searchParams, 'code');
  if (!code || !/^wsd_code_[A-Za-z0-9_-]{43}$/.test(code)) return null;
  return { kind: 'code', code, state };
}

/** Windows/Linux deliver the URL in argv (cold start and second-instance). */
export function findCallbackInArgv(argv: readonly string[]): string | null {
  for (const a of argv) if (typeof a === 'string' && a.startsWith(`${PROTOCOL_SCHEME}://`)) return a;
  return null;
}
