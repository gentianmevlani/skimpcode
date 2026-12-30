/**
 * DesktopAuthService — Morf account sign-in for the desktop app, the
 * VS Code / GitHub CLI way. No Electron import: main.ts injects the browser
 * opener, fetch, keychain vault and loopback starter, so tests run in Node.
 *
 *   signIn()        PKCE verifier + state + user code → system browser at
 *                   <origin>/desktop/authorize (the web app auto-approves when
 *                   the browser is already signed in to trymorf.com)
 *   handleCallback  morf://auth/callback (open-url / second-instance /
 *                   argv) or the 127.0.0.1 loopback → state check → token
 *                   exchange → keychain → GET /api/desktop/me → 'signed-in'
 *   getAccessToken  refreshes (rotating) a minute before expiry; single-flight
 *   signOut         revokes server-side, deletes the keychain entry
 *
 * Every state change is pushed to `onAuthChanged` listeners as a snapshot that
 * carries no token.
 */
import type { DesktopAccount, DesktopAuthSnapshot, DesktopSignInOptions, SignInProvider } from '../../shared/morf-auth.js';
import {
  authorizeUrl,
  DesktopAuthHttpError,
  exchangeCode,
  fetchAccount,
  refreshTokens,
  revokeToken,
  type AuthFetch,
  type TokenResponse,
} from './auth-client.js';
import { parseCallbackUrl, PROTOCOL_CALLBACK } from './callback-url.js';
import type { LoopbackListener } from './loopback.js';
import { challengeS256, createState, createUserCode, createVerifier, sameSecret } from './pkce.js';
import type { StoredTokens, TokenVault } from './token-vault.js';

/** How long a started sign-in waits for the browser (the web code itself lives 5 minutes after approval). */
export const PENDING_TTL_MS = 10 * 60_000;
/** Refresh this long before the access token expires. */
export const REFRESH_SKEW_MS = 60_000;

export interface DesktopAuthDeps {
  readonly origin: string;
  readonly fetch: AuthFetch;
  readonly vault: Pick<TokenVault, 'available' | 'load' | 'save' | 'clear'>;
  readonly openExternal: (url: string) => Promise<void>;
  /** True when morf:// is registered to this app; otherwise the loopback is used. */
  readonly protocolRegistered: () => boolean;
  readonly startLoopback: (onCallback: (url: string) => Promise<boolean>) => Promise<LoopbackListener>;
  readonly deviceName: string;
  readonly now?: () => number;
  /** Waits between tries at loading the account after a sign-in. Tests pass an instant one. */
  readonly wait?: (ms: number) => Promise<void>;
  /** Called after a sign-in completes or is restored (main bridges the web view's session here). */
  readonly onSignedIn?: (accessToken: string, account: DesktopAccount) => Promise<void> | void;
}

interface Pending {
  verifier: string;
  state: string;
  userCode: string;
  redirectUri: string;
  via: 'protocol' | 'loopback';
  url: string;
  expiresAt: number;
  loopback: LoopbackListener | null;
  provider: SignInProvider | null;
  signUp: boolean;
}

export class DesktopAuthService {
  private tokens: StoredTokens | null = null;
  private account: DesktopAccount | null = null;
  private pending: Pending | null = null;
  private error: string | null = null;
  private refreshing: Promise<string | null> | null = null;
  private sessionRevision = 0;
  private authenticatingRevision: number | null = null;
  private pendingRevision = 0;
  private disposed = false;
  private readonly listeners = new Set<(s: DesktopAuthSnapshot) => void>();
  private readonly now: () => number;

  constructor(private readonly deps: DesktopAuthDeps) {
    this.now = deps.now ?? Date.now;
  }

  // ── Public interface (what the IPC exposes) ─────────────────────────────

  getAccount(): DesktopAuthSnapshot {
    const pending = this.pending && this.pending.expiresAt > this.now() ? this.pending : null;
    return {
      status: this.account && this.tokens ? 'signed-in' : pending || this.authenticatingRevision === this.sessionRevision ? 'pending' : 'signed-out',
      account: this.tokens ? this.account : null,
      origin: this.deps.origin,
      pending: pending ? { userCode: pending.userCode, via: pending.via, url: pending.url, expiresAt: new Date(pending.expiresAt).toISOString() } : null,
      error: this.error,
      keychain: this.deps.vault.available(),
    };
  }

  onAuthChanged(listener: (s: DesktopAuthSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Restore a saved sign-in at launch. Offline keeps the cached account; a refused refresh signs out. */
  async init(): Promise<DesktopAuthSnapshot> {
    if (this.disposed) return this.getAccount();
    const saved = this.deps.vault.load();
    if (!saved) return this.getAccount();
    const revision = this.advanceSession();
    this.tokens = saved;
    this.account = saved.account;
    try {
      const token = await this.getAccessToken();
      if (token && await this.loadAccount(token, revision)) {
        await this.deps.onSignedIn?.(token, this.account!);
      }
    } catch (err) {
      if (this.isCurrent(revision)) this.error = `Could not reach ${this.deps.origin}; showing the saved account. (${(err as Error).message})`;
    }
    if (this.isCurrent(revision)) this.emit();
    return this.getAccount();
  }

  /**
   * Opens the browser. Re-opens the same request if one is already waiting for the same provider
   * (same code, same state); choosing another provider starts a new request.
   */
  async signIn(options: DesktopSignInOptions = {}): Promise<DesktopAuthSnapshot> {
    if (this.disposed) return this.getAccount();
    const provider = options.provider ?? null;
    const signUp = options.signUp === true;
    if (this.pending && this.pending.expiresAt > this.now() && this.pending.provider === provider && this.pending.signUp === signUp) {
      await this.deps.openExternal(this.pending.url);
      return this.getAccount();
    }
    this.cancelPending();
    const pendingRevision = this.pendingRevision;
    const verifier = createVerifier();
    const state = createState();
    const userCode = createUserCode();
    let via: Pending['via'] = 'protocol';
    let redirectUri = PROTOCOL_CALLBACK;
    let loopback: LoopbackListener | null = null;
    if (!this.deps.protocolRegistered()) {
      try {
        loopback = await this.deps.startLoopback((url) => this.handleCallback(url));
      } catch (err) {
        console.warn(`[Morf] sign-in could not start its local listener: ${(err as Error).message}`);
        this.error = 'Morf could not start sign-in on this Mac. Quit SkimpCode, open it again, and choose Sign in.';
        this.emit();
        return this.getAccount();
      }
      if (this.disposed || this.pendingRevision !== pendingRevision) {
        loopback.close();
        return this.getAccount();
      }
      via = 'loopback';
      redirectUri = loopback.redirectUri;
    }
    const url = authorizeUrl(this.deps.origin, { redirectUri, codeChallenge: challengeS256(verifier), state, userCode, deviceName: this.deps.deviceName, ...(provider ? { provider } : {}), ...(signUp ? { signUp } : {}) });
    this.pending = { verifier, state, userCode, redirectUri, via, url, expiresAt: this.now() + PENDING_TTL_MS, loopback, provider, signUp };
    this.error = null;
    this.emit();
    try {
      await this.deps.openExternal(url);
    } catch (err) {
      if (!this.disposed && this.pendingRevision === pendingRevision) {
        this.error = `Could not open the browser: ${(err as Error).message}`;
        this.emit();
      }
    }
    return this.getAccount();
  }

  cancelSignIn(): DesktopAuthSnapshot {
    this.cancelPending();
    if (this.authenticatingRevision === this.sessionRevision) {
      this.advanceSession();
      this.tokens = null;
      this.account = null;
      this.deps.vault.clear();
    }
    this.emit();
    return this.getAccount();
  }

  /**
   * The browser came back. True when this completed a sign-in. A URL that is
   * not ours, or whose state does not match the waiting request, changes nothing.
   */
  async handleCallback(rawUrl: string): Promise<boolean> {
    if (this.disposed) return false;
    const p = this.pending;
    if (!p) return false;
    const parsed = parseCallbackUrl(rawUrl, p.loopback?.port);
    if (!parsed || !sameSecret(parsed.state, p.state)) return false;
    if (p.expiresAt <= this.now()) {
      this.cancelPending();
      this.error = 'That sign-in took too long. Choose Sign in again.';
      this.emit();
      return false;
    }
    this.cancelPending(); // single use on our side too
    if (parsed.kind === 'error') {
      this.error = parsed.error === 'access_denied' ? 'Sign-in was cancelled in the browser.' : 'Sign-in did not finish in the browser. Choose Sign in again.';
      this.emit();
      return false;
    }
    // A new grant replaces local authority before any asynchronous exchange.
    const revision = this.advanceSession();
    this.authenticatingRevision = revision;
    this.tokens = null;
    this.account = null;
    this.error = null;
    this.deps.vault.clear();
    this.emit();
    try {
      const t = await exchangeCode(this.deps.fetch, this.deps.origin, { code: parsed.code, verifier: p.verifier, redirectUri: p.redirectUri });
      if (!this.isCurrent(revision)) return false;
      this.setTokens(t, null);
      // `error` was cleared when this sign-in started; persist() may have set the keychain notice since.
      if (!await this.loadAccountAfterSignIn(t.accessToken, revision)) return false;
      this.emit();
      if (!this.isAccessCurrent(revision, t.accessToken)) return false;
      await this.deps.onSignedIn?.(t.accessToken, this.account!);
      if (this.isCurrent(revision)) this.authenticatingRevision = null;
      return this.isAccessCurrent(revision, t.accessToken);
    } catch (err) {
      if (!this.isCurrent(revision)) return false;
      if (this.tokens && !refusedByServer(err)) {
        // The site granted this sign-in and only reading the account failed (offline, or the site was down): the grant
        // is kept, so the next account read (refreshAccount, or the next launch) finishes it without the browser.
        this.authenticatingRevision = null;
        this.error = 'Morf could not load your account just now. Check your connection, then choose Sign in again.';
        this.emit();
        return false;
      }
      this.advanceSession();
      this.tokens = null;
      this.account = null;
      this.deps.vault.clear();
      console.warn(`[Morf] sign-in did not finish: ${(err as Error).message}`);
      this.error = 'Sign-in did not finish. Choose Sign in again.';
      this.emit();
      return false;
    }
  }

  /** A live access token, refreshing first when it is about to expire. Null when signed out. */
  getAccessToken(): Promise<string | null> {
    const t = this.tokens;
    if (!t) return Promise.resolve(null);
    if (t.accessExpiresAt - REFRESH_SKEW_MS > this.now()) return Promise.resolve(t.accessToken);
    return this.startRefresh(t);
  }

  /** After a 401: refresh now even if the clock says the access token is still live. Null when signed out or refused. */
  forceRefresh(): Promise<string | null> {
    const t = this.tokens;
    if (!t) return Promise.resolve(null);
    return this.startRefresh(t);
  }

  async refreshAccount(): Promise<DesktopAuthSnapshot> {
    const revision = this.sessionRevision;
    const unfinished = this.tokens !== null && this.account === null;
    try {
      const token = await this.getAccessToken();
      if (token && !await this.loadAccount(token, revision)) return this.getAccount();
      // A sign-in whose account could not be read at the time is finished here.
      if (token && unfinished && this.isAccessCurrent(revision, token)) await this.deps.onSignedIn?.(token, this.account!);
      if (this.isCurrent(revision)) this.error = null;
    } catch (err) {
      if (this.isCurrent(revision)) this.error = (err as Error).message;
    }
    if (this.isCurrent(revision)) this.emit();
    return this.getAccount();
  }

  /** Forget and notify locally before waiting for the best-effort server revoke. */
  async signOut(): Promise<DesktopAuthSnapshot> {
    this.cancelPending();
    const t = this.tokens;
    this.advanceSession();
    this.tokens = null;
    this.account = null;
    this.error = null;
    this.deps.vault.clear();
    this.emit();
    if (t) {
      try {
        await revokeToken(this.deps.fetch, this.deps.origin, t.refreshToken);
      } catch {
        // Offline: the refresh token still expires on its own; the local copy is gone.
      }
    }
    return this.getAccount();
  }

  dispose(): void {
    this.cancelPending();
    this.advanceSession();
    this.disposed = true;
    this.tokens = null;
    this.account = null;
    this.emit();
    this.listeners.clear();
  }

  // ── Internals ───────────────────────────────────────────────────────────

  private advanceSession(): number {
    this.refreshing = null;
    this.authenticatingRevision = null;
    return ++this.sessionRevision;
  }

  private isCurrent(revision: number): boolean {
    return !this.disposed && this.sessionRevision === revision;
  }

  private isAccessCurrent(revision: number, accessToken: string): boolean {
    return this.isCurrent(revision) && this.tokens?.accessToken === accessToken;
  }

  private startRefresh(t: StoredTokens): Promise<string | null> {
    if (this.refreshing) return this.refreshing;
    const pending = this.doRefresh(t, this.sessionRevision).finally(() => {
      if (this.refreshing === pending) this.refreshing = null;
    });
    this.refreshing = pending;
    return pending;
  }

  private async doRefresh(t: StoredTokens, revision: number): Promise<string | null> {
    const current = () => this.isCurrent(revision) && this.tokens?.refreshToken === t.refreshToken;
    try {
      const next = await refreshTokens(this.deps.fetch, this.deps.origin, t.refreshToken);
      if (!current()) return null;
      this.setTokens(next, this.account);
      return next.accessToken;
    } catch (err) {
      if (!current()) return null;
      if (err instanceof DesktopAuthHttpError && (err.code === 'invalid_grant' || err.status === 400 || err.status === 401)) {
        // Revoked, expired or replayed: the server ended this session.
        this.advanceSession();
        this.tokens = null;
        this.account = null;
        this.deps.vault.clear();
        this.error = 'Your Morf sign-in ended. Sign in again.';
        this.emit();
        return null;
      }
      throw err;
    }
  }

  private async loadAccount(accessToken: string, revision: number): Promise<boolean> {
    let account: DesktopAccount;
    try {
      account = await fetchAccount(this.deps.fetch, this.deps.origin, accessToken);
    } catch (err) {
      if (!this.isAccessCurrent(revision, accessToken)) return false;
      if (!(err instanceof DesktopAuthHttpError) || err.status !== 401) throw err;
      // Never continue to show a cached business after the server refuses its session.
      this.advanceSession();
      this.tokens = null;
      this.account = null;
      this.deps.vault.clear();
      this.error = 'Your Morf sign-in ended. Sign in again.';
      this.emit();
      return false;
    }
    if (!this.isCurrent(revision) || this.tokens?.accessToken !== accessToken) return false;
    this.account = account;
    this.persist({ ...this.tokens, account });
    return true;
  }

  /** Right after the browser comes back: a dropped connection or a site error is tried again before giving up. */
  private async loadAccountAfterSignIn(accessToken: string, revision: number): Promise<boolean> {
    const wait = this.deps.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    for (const pause of [500, 1500]) {
      try {
        return await this.loadAccount(accessToken, revision);
      } catch (err) {
        if (refusedByServer(err)) throw err;
        await wait(pause);
        if (!this.isAccessCurrent(revision, accessToken)) return false;
      }
    }
    return this.loadAccount(accessToken, revision);
  }

  private setTokens(t: TokenResponse, account: DesktopAccount | null): void {
    const now = this.now();
    this.persist({
      accessToken: t.accessToken,
      accessExpiresAt: now + t.expiresIn * 1000,
      refreshToken: t.refreshToken,
      refreshExpiresAt: now + t.refreshExpiresIn * 1000,
      account,
    });
  }

  private persist(t: StoredTokens): void {
    this.tokens = t;
    if (!this.deps.vault.save(t)) {
      this.error = 'The OS keychain is unavailable, so this sign-in will last only until SkimpCode quits.';
    }
  }

  private cancelPending(): void {
    this.pendingRevision++;
    this.pending?.loopback?.close();
    this.pending = null;
  }

  private emit(): void {
    const snap = this.getAccount();
    for (const l of this.listeners) {
      try {
        l(snap);
      } catch {
        /* a listener's failure is its own */
      }
    }
  }
}

/** The site said no (4xx): trying again cannot help. Anything else is the connection or the site being down. */
function refusedByServer(err: unknown): boolean {
  return err instanceof DesktopAuthHttpError && err.status >= 400 && err.status < 500;
}
