/**
 * Square through Composio, main side (shared/square.ts): connect once through Composio's hosted sign-in, then read the
 * seller's locations, catalog, customers, orders and stock, page by page, and map them onto Morf's business model.
 *
 * With the owner's own Composio key saved in Settings › Integrations, every call goes to Composio with it (the same key
 * and the same Composio user the social widgets and Morf's app actions use). Without one, every call goes through Morf's
 * server and its one Composio key, signed in with the owner's Morf account (electron/composio-proxy.ts). Either way only
 * the read-only tools in SQUARE_READ_TOOLS can run, checked here before anything is sent; nothing here writes to Square. The key and anything Composio says about the connection's tokens never leave this file: a result
 * carries Square's business data and plain words, nothing else.
 *
 * Composio, as documented (checked 2026-11-12):
 *  - execute: POST /api/v3.1/tools/execute/{slug} { user_id, connected_account_id, arguments } → { data, error, successful }
 *    (docs.composio.dev/reference/api-reference/tools/postToolsExecuteByToolSlug; v3.1 runs the latest tool version)
 *  - auth configs: GET/POST /api/v3.1/auth_configs; a Composio-managed one with `credentials.scopes` limits the scopes
 *    (docs.composio.dev/docs/authentication/controlling-scopes)
 *  - sign-in: POST /api/v3.1/connected_accounts/link { auth_config_id, user_id } → { redirect_url, connected_account_id }
 *    (docs.composio.dev/reference/api-reference/connected-accounts/postConnectedAccountsLink)
 *  - status: GET /api/v3.1/connected_accounts/{id} → status INITIALIZING | INITIATED | ACTIVE | FAILED | EXPIRED | INACTIVE | REVOKED
 */
import { COMPOSIO_USER_ID } from '../shared/social-feeds.js';
import { proxyState, proxyWhy, type ComposioProxy } from './composio-proxy.js';
import {
  CONNECT_SQUARE,
  FIRST_SYNC_DAYS,
  NEEDS_COMPOSIO,
  SQUARE_CHANNELS,
  SQUARE_READ_TOOLS,
  SQUARE_SCOPES,
  SQUARE_TOOLKIT,
  SQUARE_TOOLS,
  SYNC_OVERLAP_MS,
  bodyOf,
  cursorIn,
  listIn,
  mapSquare,
  pullRequestFrom,
  type SquareConnectResult,
  type SquarePull,
  type SquarePullRequest,
  type SquareState,
  type SquareStatus,
} from '../shared/square.js';

export type SquareFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal }) => Promise<{
  ok: boolean; status: number; text(): Promise<string>; headers?: { get(name: string): string | null };
}>;

export interface SquareDeps {
  readonly fetch: SquareFetch;
  /** The Composio project key saved in Settings › Integrations; null when none is. */
  readonly key: () => string | null;
  /** Morf's own Composio through the Morf sign-in, used when no key is saved. Absent: the key is the only way. */
  readonly proxy?: ComposioProxy | null;
  readonly openExternal: (url: string) => Promise<void> | void;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => Date;
  /** How long a sign-in may take before Morf stops waiting (default five minutes). */
  readonly signInMs?: number;
}

const V31 = 'https://backend.composio.dev/api/v3.1';
/** The name Morf gives the auth config it makes, so it finds its own again. */
export const MORF_AUTH_CONFIG = 'SkimpCode Square (read only)';
const TRIES = 5;
const MAX_PAGES = 250;
const POLL_MS = 2_000;
const RETRY = new Set([408, 425, 429, 500, 502, 503, 504]);

class NoKey extends Error {}
export class ComposioRefused extends Error {
  constructor(readonly status: number, message: string, readonly retryAfterMs: number | null = null) { super(message); }
}
class ToolFailed extends Error {
  constructor(message: string, readonly retryable: boolean) { super(message); }
}

const clip = (s: string, n = 200) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const errorText = (v: unknown): string => {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object') {
    const o = v as { message?: unknown; error?: unknown };
    if (typeof o.message === 'string') return o.message;
    if (typeof o.error === 'string') return o.error;
    if (o.error && typeof o.error === 'object' && typeof (o.error as { message?: unknown }).message === 'string') return (o.error as { message: string }).message;
  }
  return '';
};
const retryAfter = (h: string | null | undefined): number | null => {
  if (!h) return null;
  const s = Number(h);
  if (Number.isFinite(s)) return Math.min(60_000, Math.max(0, s * 1000));
  const at = Date.parse(h);
  return Number.isNaN(at) ? null : Math.min(60_000, Math.max(0, at - Date.now()));
};

export class SquareSync {
  private connecting: Promise<SquareConnectResult> | null = null;
  constructor(private readonly deps: SquareDeps) {}

  private now(): Date { return this.deps.now?.() ?? new Date(); }
  private sleep(ms: number): Promise<void> { return this.deps.sleep ? this.deps.sleep(ms) : new Promise((r) => setTimeout(r, ms)); }

  /** The owner's own key when one is saved (today's path, unchanged), else Morf's server when it is wired, else neither. */
  private via(): 'key' | 'proxy' | 'none' {
    return this.deps.key()?.trim() ? 'key' : this.deps.proxy ? 'proxy' : 'none';
  }
  private get proxy(): ComposioProxy { return this.deps.proxy!; }

  /** One call to Composio with the owner's key, retried with backoff while Composio or Square asks to slow down. */
  private async call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
    const key = this.deps.key()?.trim();
    if (!key) throw new NoKey();
    for (let attempt = 1; ; attempt++) {
      let res: Awaited<ReturnType<SquareFetch>>;
      try {
        res = await this.deps.fetch(`${V31}${path}`, {
          method, headers: { 'x-api-key': key, 'content-type': 'application/json' },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(60_000),
        });
      } catch (e) {
        if (attempt >= TRIES) throw e;
        await this.sleep(this.backoff(attempt, null));
        continue;
      }
      const text = await res.text();
      if (text.length > 40_000_000) throw new Error('response too large');
      let json: unknown = null;
      try { json = JSON.parse(text); } catch { /* not JSON */ }
      if (res.ok) return json;
      const wait = retryAfter(res.headers?.get('retry-after'));
      if (RETRY.has(res.status) && attempt < TRIES) { await this.sleep(this.backoff(attempt, wait)); continue; }
      throw new ComposioRefused(res.status, errorText(json), wait);
    }
  }

  private backoff(attempt: number, hinted: number | null): number {
    return hinted ?? Math.min(16_000, 1_000 * 2 ** (attempt - 1));
  }

  /** Runs one Square tool. Refuses anything that is not one of Morf's read-only tools. */
  async execute(tool: string, args: Record<string, unknown>, account: string): Promise<unknown> {
    if (!SQUARE_READ_TOOLS.has(tool)) throw new Error(`SkimpCode only reads Square: ${tool} is not allowed`);
    for (let attempt = 1; ; attempt++) {
      const r = (this.via() === 'proxy'
        ? await this.proxy.execute(SQUARE_TOOLKIT, tool, args, account)
        : await this.call('POST', `/tools/execute/${tool}`, { user_id: COMPOSIO_USER_ID, connected_account_id: account, arguments: args })) as { successful?: unknown; error?: unknown; data?: unknown } | null;
      if (!r || r.successful !== false) return r && 'data' in r ? r.data : r;
      const why = errorText(r.error) || 'Square refused the request.';
      // Square's own rate limit comes back inside a 200 from Composio.
      const retryable = /\b(?:429|rate.?limit|too many requests|timed? ?out|temporar)/i.test(why);
      if (retryable && attempt < TRIES) { await this.sleep(this.backoff(attempt, null)); continue; }
      throw new ToolFailed(why, retryable);
    }
  }

  /** The owner's active Square account in Composio, if there is one. */
  async account(): Promise<string | null> {
    if (this.via() === 'proxy') return this.proxy.active(SQUARE_TOOLKIT);
    const r = (await this.call('GET', `/connected_accounts?user_ids=${COMPOSIO_USER_ID}&toolkit_slugs=${SQUARE_TOOLKIT}&statuses=ACTIVE&limit=5`)) as { items?: { id?: unknown; status?: unknown }[] } | null;
    const item = (r?.items ?? []).find((i) => typeof i.id === 'string' && (i.status === undefined || i.status === 'ACTIVE'));
    return item ? String(item.id) : null;
  }

  /**
   * The auth config Square signs in through: one the owner made themselves (their own Square app, a sandbox app)
   * first, then the read-only one Morf made before, else a new Composio-managed one asking only for read scopes.
   */
  private async authConfig(): Promise<string> {
    const r = (await this.call('GET', `/auth_configs?toolkit_slug=${SQUARE_TOOLKIT}&limit=50`)) as { items?: { id?: unknown; name?: unknown; status?: unknown; is_composio_managed?: unknown }[] } | null;
    const usable = (r?.items ?? []).filter((i) => typeof i.id === 'string' && i.status !== 'DISABLED');
    const own = usable.find((i) => i.is_composio_managed === false) ?? usable.find((i) => i.name === MORF_AUTH_CONFIG);
    if (own) return String(own.id);
    const made = (await this.call('POST', '/auth_configs', {
      toolkit: { slug: SQUARE_TOOLKIT },
      auth_config: { type: 'use_composio_managed_auth', name: MORF_AUTH_CONFIG, credentials: { scopes: SQUARE_SCOPES.join(',') } },
    })) as { auth_config?: { id?: unknown } } | null;
    const id = made?.auth_config?.id;
    if (typeof id !== 'string') throw new Error('Composio did not make a Square sign-in.');
    return id;
  }

  /** Plain words for what went wrong; never the key, never a token, never a stack. */
  private why(e: unknown): string {
    if (e instanceof NoKey) return NEEDS_COMPOSIO;
    const proxied = proxyWhy(e, 'Square');
    if (proxied) return proxied;
    if (e instanceof ComposioRefused) {
      if (e.status === 401 || e.status === 403) return 'Composio refused the key. It needs tool execution allowed.';
      return clip(e.message ? `Composio: ${e.message}` : `Composio answered ${e.status}.`);
    }
    if (e instanceof ToolFailed) return clip(e.retryable ? 'Square is busy right now. Try again in a minute.' : `Square: ${e.message}`);
    if (e instanceof Error && /^SkimpCode only reads Square/.test(e.message)) return e.message;
    return 'Composio could not be reached. Try again in a moment.';
  }

  async status(): Promise<SquareStatus> {
    if (this.via() === 'none') return { state: 'needs-key', message: NEEDS_COMPOSIO };
    try {
      return (await this.account()) ? { state: 'connected' } : { state: 'not-connected' };
    } catch (e) {
      return { state: proxyState(e) === 'signed-out' ? 'signed-out' : 'unavailable', message: this.why(e) };
    }
  }

  /** Opens Square's sign-in and waits for the account to become active. A second call joins the first. */
  connect(): Promise<SquareConnectResult> {
    this.connecting ??= this.runConnect().finally(() => { this.connecting = null; });
    return this.connecting;
  }

  /** Today's sign-in with the owner's key: their auth config, then Composio's link. */
  private async directLink(): Promise<{ url: string; id: string }> {
    const authConfigId = await this.authConfig();
    const link = (await this.call('POST', '/connected_accounts/link', { auth_config_id: authConfigId, user_id: COMPOSIO_USER_ID })) as { redirect_url?: unknown; connected_account_id?: unknown } | null;
    return { url: typeof link?.redirect_url === 'string' ? link.redirect_url : '', id: typeof link?.connected_account_id === 'string' ? link.connected_account_id : '' };
  }

  /** Where a sign-in stands. Only the status is read; the rest of the account (which can hold its tokens) is dropped. */
  private async signInStatus(id: string, via: 'key' | 'proxy'): Promise<string> {
    if (via === 'proxy') return this.proxy.accountStatus(SQUARE_TOOLKIT, id);
    const acct = (await this.call('GET', `/connected_accounts/${id}`)) as { status?: unknown } | null;
    return typeof acct?.status === 'string' ? acct.status : '';
  }

  private stateOf(e: unknown): Extract<SquareState, 'needs-key' | 'signed-out' | 'unavailable'> {
    return e instanceof NoKey ? 'needs-key' : proxyState(e) === 'signed-out' ? 'signed-out' : 'unavailable';
  }

  private async runConnect(): Promise<SquareConnectResult> {
    const via = this.via();
    if (via === 'none') return { ok: false, state: 'needs-key', message: NEEDS_COMPOSIO };
    try {
      if (await this.account()) return { ok: true };
      const { url, id } = via === 'proxy' ? await this.proxy.link(SQUARE_TOOLKIT) : await this.directLink();
      if (!/^https:\/\//.test(url) || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) return { ok: false, state: 'not-connected', message: via === 'proxy' ? 'SkimpCode did not get a Square sign-in page. Try Connect again.' : 'Composio did not return a Square sign-in link.' };
      await this.deps.openExternal(url);
      const until = this.now().getTime() + (this.deps.signInMs ?? 5 * 60_000);
      while (this.now().getTime() < until) {
        await this.sleep(POLL_MS);
        const status = await this.signInStatus(id, via);
        if (status === 'ACTIVE') return { ok: true };
        if (['FAILED', 'EXPIRED', 'INACTIVE', 'REVOKED'].includes(status)) return { ok: false, state: 'not-connected', message: 'Square sign-in did not finish. Try Connect again.' };
      }
      return { ok: false, state: 'not-connected', message: 'Square sign-in is still waiting in your browser. Finish it there, then press Connect again.' };
    } catch (e) {
      return { ok: false, state: this.stateOf(e), message: this.why(e) };
    }
  }

  /** Every page of one tool: `list` keys are read off each page, until Square stops giving a cursor (or `stop` says so). */
  private async pages(tool: string, args: Record<string, unknown>, account: string, keys: readonly string[], stop?: (page: readonly unknown[]) => boolean): Promise<unknown[][]> {
    const out: unknown[][] = keys.map(() => []);
    let cursor: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const body = bodyOf(await this.execute(tool, cursor ? { ...args, cursor } : args, account));
      keys.forEach((k, i) => out[i]!.push(...listIn(body, k)));
      cursor = cursorIn(body);
      if (!cursor || (stop && stop(listIn(body, keys[0]!)))) break;
    }
    return out;
  }

  /**
   * Reads the seller's Square: everything from FIRST_SYNC_DAYS back on the first sync (`since` null), else only what
   * changed since then. Orders are read newest change first and stop at `since`, so the time filter does not depend
   * on which date field the tool's own filter applies to.
   */
  async pull(request: SquarePullRequest): Promise<SquarePull> {
    if (this.via() === 'none') return { ok: false, reason: 'needs-key', message: NEEDS_COMPOSIO };
    const started = this.now();
    const full = !request.since;
    const from = full ? new Date(started.getTime() - FIRST_SYNC_DAYS * 86_400_000) : new Date(Date.parse(request.since!) - SYNC_OVERLAP_MS);
    const since = from.toISOString();
    try {
      const account = await this.account();
      if (!account) return { ok: false, reason: 'not-connected', message: CONNECT_SQUARE };
      const [locations] = await this.pages(SQUARE_TOOLS.locations, {}, account, ['locations']);
      const merchant = (locations!.find((l) => l && typeof l === 'object' && typeof (l as { merchant_id?: unknown }).merchant_id === 'string') as { merchant_id?: string } | undefined)?.merchant_id ?? null;
      if (request.merchant && merchant && request.merchant !== merchant) {
        return { ok: false, reason: 'other-merchant', message: 'This Square account is a different business from the one SkimpCode already holds. Nothing was changed.' };
      }
      const ids = (locations as { id?: unknown }[]).map((l) => l?.id).filter((id): id is string => typeof id === 'string');
      const [objects, related] = await this.pages(SQUARE_TOOLS.catalog, {
        object_types: ['ITEM', 'ITEM_VARIATION', 'CATEGORY'], include_related_objects: true, limit: 1000, ...(full ? {} : { begin_time: since }),
      }, account, ['objects', 'related_objects']);
      const [customers] = await this.pages(SQUARE_TOOLS.customers, {
        limit: 100, query: { sort: { field: 'UPDATED_AT', order: 'ASC' }, ...(full ? {} : { filter: { updated_at: { start_at: since } } }) },
      }, account, ['customers']);
      const orders: unknown[] = [];
      const older = (o: unknown) => { const at = Date.parse(String((o as { updated_at?: unknown })?.updated_at ?? '')); return !Number.isNaN(at) && at < from.getTime(); };
      for (let i = 0; i < ids.length; i += 10) {
        const [page] = await this.pages(SQUARE_TOOLS.orders, {
          location_ids: ids.slice(i, i + 10), limit: 500,
          query: { filter: { state_filter: { states: ['OPEN', 'COMPLETED', 'CANCELED'] } }, sort: { sort_field: 'UPDATED_AT', sort_order: 'DESC' } },
        }, account, ['orders'], (list) => list.length > 0 && older(list[list.length - 1]));
        orders.push(...page!.filter((o) => !older(o)));
      }
      const [counts] = ids.length ? await this.pages(SQUARE_TOOLS.inventory, {
        location_ids: ids, states: ['IN_STOCK'], limit: 1000, ...(full ? {} : { updated_after: since }),
      }, account, ['counts']) : [[]];
      const batch = mapSquare({ locations: locations!, catalog: [...objects!, ...related!], customers: customers!, orders, counts: counts! }, { full, syncedAt: started.toISOString() });
      return { ok: true, batch };
    } catch (e) {
      const state = this.stateOf(e);
      return { ok: false, reason: state === 'unavailable' ? 'failed' : state, message: this.why(e) };
    }
  }
}

type Handle = (channel: string, fn: (...args: unknown[]) => unknown) => void;

export function registerSquareIpc(handle: Handle, square: SquareSync): void {
  handle(SQUARE_CHANNELS.status, () => square.status());
  handle(SQUARE_CHANNELS.connect, () => square.connect());
  handle(SQUARE_CHANNELS.pull, (raw) => square.pull(pullRequestFrom(raw)));
}
