/**
 * The business apps Morf reads sales from beside Square (shared/connected-apps.ts), main side.
 *
 *  - QuickBooks and Shopify through Composio, the way electron/square-sync.ts reads Square: the owner's Composio key
 *    from Settings › Integrations when one is saved, else Morf's server and its one Composio key through the Morf
 *    sign-in (electron/composio-proxy.ts); sign-in on Composio's hosted page, and only the read-only tools in
 *    CONNECTED_READ_TOOLS, checked here before anything is sent. QuickBooks is queried with SELECT on four entities and
 *    nothing else.
 *  - Stripe directly, with the restricted key saved in Connections: GET /v1/charges, /v1/refunds and /v1/customers.
 *
 * Nothing here writes to any of them. The keys and anything Composio says about a connection's tokens never leave this
 * file: a result carries the business's own records and plain words.
 */
import { COMPOSIO_USER_ID } from '../shared/social-feeds.js';
import { proxyState, proxyWhy, type ComposioProxy } from './composio-proxy.js';
import {
  CONNECTED_CHANNELS,
  CONNECTED_READ_TOOLS,
  CONNECTED_SPECS,
  FIRST_SYNC_DAYS,
  QUICKBOOKS_ENTITIES,
  QUICKBOOKS_TOOLKIT,
  QUICKBOOKS_TOOLS,
  SHOPIFY_OWN_APP,
  SHOPIFY_TOOLKIT,
  SHOPIFY_TOOLS,
  STRIPE_KEY_NEEDED,
  STRIPE_CHARGE_ID,
  SYNC_OVERLAP_MS,
  connectFirst,
  connectedPullFrom,
  isConnectedSource,
  listOf,
  mapQuickBooks,
  mapShopify,
  mapStripe,
  needsComposio,
  nextPageInfo,
  quickbooksQuery,
  reviewStripeCharge,
  type ConnectedConnectResult,
  type ConnectedPull,
  type ConnectedPullRequest,
  type ConnectedSource,
  type ConnectedState,
  type ConnectedStatus,
  type StripeChargeReview,
} from '../shared/connected-apps.js';

export type ConnectedFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal }) => Promise<{
  ok: boolean; status: number; text(): Promise<string>; headers?: { get(name: string): string | null };
}>;

export interface ConnectedDeps {
  readonly fetch: ConnectedFetch;
  /** The Composio key saved in Settings › Integrations; null when none is. */
  readonly composioKey: () => string | null;
  /** Morf's own Composio through the Morf sign-in, used for QuickBooks and Shopify when no key is saved. */
  readonly proxy?: ComposioProxy | null;
  /** The Stripe key saved in Connections; null when none is. */
  readonly stripeKey: () => string | null;
  readonly openExternal: (url: string) => Promise<void> | void;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => Date;
  readonly signInMs?: number;
}

type ComposioApp = 'quickbooks' | 'shopify';
const TOOLKIT: Record<ComposioApp, string> = { quickbooks: QUICKBOOKS_TOOLKIT, shopify: SHOPIFY_TOOLKIT };
const V31 = 'https://backend.composio.dev/api/v3.1';
const MORF_AUTH = (name: string) => `SkimpCode ${name} (read only)`;
const TRIES = 5;
const MAX_PAGES = 200;
const POLL_MS = 2_000;
const RETRY = new Set([408, 425, 429, 500, 502, 503, 504]);

class NoKey extends Error {}
class NeedsApp extends Error {}
class Refused extends Error { constructor(readonly status: number, message: string) { super(message); } }
class ToolFailed extends Error { constructor(message: string, readonly retryable: boolean) { super(message); } }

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

export class ConnectedApps {
  private connecting = new Map<ConnectedSource, Promise<ConnectedConnectResult>>();
  constructor(private readonly deps: ConnectedDeps) {}

  private now(): Date { return this.deps.now?.() ?? new Date(); }
  private sleep(ms: number): Promise<void> { return this.deps.sleep ? this.deps.sleep(ms) : new Promise((r) => setTimeout(r, ms)); }

  /** The owner's own Composio key when one is saved (today's path, unchanged), else Morf's server when wired, else neither. */
  private via(): 'key' | 'proxy' | 'none' {
    return this.deps.composioKey()?.trim() ? 'key' : this.deps.proxy ? 'proxy' : 'none';
  }
  private get proxy(): ComposioProxy { return this.deps.proxy!; }

  /** One HTTP call, retried with backoff while the other side asks to slow down. */
  private async http(url: string, method: 'GET' | 'POST', headers: Record<string, string>, body?: unknown): Promise<unknown> {
    for (let attempt = 1; ; attempt++) {
      let res: Awaited<ReturnType<ConnectedFetch>>;
      try {
        res = await this.deps.fetch(url, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(60_000) });
      } catch (e) {
        if (attempt >= TRIES) throw e;
        await this.sleep(1_000 * 2 ** (attempt - 1));
        continue;
      }
      const text = await res.text();
      if (text.length > 40_000_000) throw new Error('response too large');
      let json: unknown = null;
      try { json = JSON.parse(text); } catch { /* not JSON */ }
      if (res.ok) return json;
      if (RETRY.has(res.status) && attempt < TRIES) { await this.sleep(Math.min(16_000, 1_000 * 2 ** (attempt - 1))); continue; }
      throw new Refused(res.status, errorText(json));
    }
  }

  private composio(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
    const key = this.deps.composioKey()?.trim();
    if (!key) return Promise.reject(new NoKey());
    return this.http(`${V31}${path}`, method, { 'x-api-key': key, 'content-type': 'application/json' }, body);
  }

  /** Runs one of Morf's read-only tools for `app`. Anything else is refused before it is sent. */
  async execute(app: ComposioApp, tool: string, args: Record<string, unknown>, account: string): Promise<unknown> {
    if (!CONNECTED_READ_TOOLS[app].has(tool)) throw new Error(`SkimpCode only reads ${CONNECTED_SPECS[app].name}: ${tool} is not allowed`);
    if (app === 'quickbooks' && tool === QUICKBOOKS_TOOLS.query && !/^SELECT \* FROM (Customer|Item|Invoice|SalesReceipt|Bill|Purchase)\b[^;]*$/.test(String(args.query ?? ''))) {
      throw new Error('SkimpCode only reads QuickBooks: that query is not allowed');
    }
    for (let attempt = 1; ; attempt++) {
      const r = (this.via() === 'proxy'
        ? await this.proxy.execute(app, tool, args, account)
        : await this.composio('POST', `/tools/execute/${tool}`, { user_id: COMPOSIO_USER_ID, connected_account_id: account, arguments: args })) as { successful?: unknown; error?: unknown; data?: unknown } | null;
      if (!r || r.successful !== false) return r && 'data' in r ? r.data : r;
      const why = errorText(r.error) || `${CONNECTED_SPECS[app].name} refused the request.`;
      const retryable = /\b(?:429|rate.?limit|too many requests|timed? ?out|temporar|throttl)/i.test(why);
      if (retryable && attempt < TRIES) { await this.sleep(1_000 * 2 ** (attempt - 1)); continue; }
      throw new ToolFailed(why, retryable);
    }
  }

  async account(app: ComposioApp): Promise<string | null> {
    if (this.via() === 'proxy') return this.proxy.active(app);
    const r = (await this.composio('GET', `/connected_accounts?user_ids=${COMPOSIO_USER_ID}&toolkit_slugs=${TOOLKIT[app]}&statuses=ACTIVE&limit=5`)) as { items?: { id?: unknown; status?: unknown }[] } | null;
    const item = (r?.items ?? []).find((i) => typeof i.id === 'string' && (i.status === undefined || i.status === 'ACTIVE'));
    return item ? String(item.id) : null;
  }

  /** The sign-in to use: the owner's own first, then Morf's read-only one. Shopify has no Composio-managed sign-in. */
  private async authConfig(app: ComposioApp): Promise<string> {
    const r = (await this.composio('GET', `/auth_configs?toolkit_slug=${TOOLKIT[app]}&limit=50`)) as { items?: { id?: unknown; name?: unknown; status?: unknown; is_composio_managed?: unknown }[] } | null;
    const usable = (r?.items ?? []).filter((i) => typeof i.id === 'string' && i.status !== 'DISABLED');
    const own = usable.find((i) => i.is_composio_managed === false) ?? usable.find((i) => i.name === MORF_AUTH(CONNECTED_SPECS[app].name));
    if (own) return String(own.id);
    if (app === 'shopify') throw new NeedsApp();
    const made = (await this.composio('POST', '/auth_configs', {
      toolkit: { slug: TOOLKIT[app] },
      auth_config: { type: 'use_composio_managed_auth', name: MORF_AUTH(CONNECTED_SPECS[app].name) },
    })) as { auth_config?: { id?: unknown } } | null;
    const id = made?.auth_config?.id;
    if (typeof id !== 'string') throw new Error(`Composio did not make a ${CONNECTED_SPECS[app].name} sign-in.`);
    return id;
  }

  private why(source: ConnectedSource, e: unknown): string {
    const name = CONNECTED_SPECS[source].name;
    if (e instanceof NoKey) return source === 'stripe' ? STRIPE_KEY_NEEDED : needsComposio(name);
    if (e instanceof NeedsApp) return SHOPIFY_OWN_APP;
    const proxied = source === 'stripe' ? null : proxyWhy(e, name);
    if (proxied) return proxied;
    if (e instanceof Refused) {
      if (source === 'stripe' && (e.status === 401 || e.status === 403)) return 'Stripe refused the key. It needs Read on Charges (refunds come with it) and Customers.';
      if (e.status === 401 || e.status === 403) return 'Composio refused the key. It needs tool execution allowed.';
      return clip(e.message ? `${source === 'stripe' ? 'Stripe' : 'Composio'}: ${e.message}` : `${source === 'stripe' ? 'Stripe' : 'Composio'} answered ${e.status}.`);
    }
    if (e instanceof ToolFailed) return clip(e.retryable ? `${name} is busy right now. Try again in a minute.` : `${name}: ${e.message}`);
    if (e instanceof Error && /^SkimpCode only reads/.test(e.message)) return e.message;
    return `${source === 'stripe' ? 'Stripe' : 'Composio'} could not be reached. Try again in a moment.`;
  }

  async status(source: ConnectedSource): Promise<ConnectedStatus> {
    if (source === 'stripe') return this.deps.stripeKey()?.trim() ? { state: 'connected' } : { state: 'needs-key', message: STRIPE_KEY_NEEDED };
    if (this.via() === 'none') return { state: 'needs-key', message: needsComposio(CONNECTED_SPECS[source].name) };
    try {
      return (await this.account(source)) ? { state: 'connected' } : { state: 'not-connected' };
    } catch (e) {
      return { state: proxyState(e) === 'signed-out' ? 'signed-out' : 'unavailable', message: this.why(source, e) };
    }
  }

  connect(source: ConnectedSource): Promise<ConnectedConnectResult> {
    if (source === 'stripe') {
      return Promise.resolve(this.deps.stripeKey()?.trim() ? { ok: true } : { ok: false, state: 'needs-key', message: STRIPE_KEY_NEEDED });
    }
    let going = this.connecting.get(source);
    if (!going) {
      going = this.runConnect(source).finally(() => this.connecting.delete(source));
      this.connecting.set(source, going);
    }
    return going;
  }

  /** Today's sign-in with the owner's key: their auth config, then Composio's link. */
  private async directLink(app: ComposioApp): Promise<{ url: string; id: string }> {
    const authConfigId = await this.authConfig(app);
    const link = (await this.composio('POST', '/connected_accounts/link', { auth_config_id: authConfigId, user_id: COMPOSIO_USER_ID })) as { redirect_url?: unknown; connected_account_id?: unknown } | null;
    return { url: typeof link?.redirect_url === 'string' ? link.redirect_url : '', id: typeof link?.connected_account_id === 'string' ? link.connected_account_id : '' };
  }

  /** Where a sign-in stands. Only the status is read; the rest of the account (which can hold its tokens) is dropped. */
  private async signInStatus(app: ComposioApp, id: string, via: 'key' | 'proxy'): Promise<string> {
    if (via === 'proxy') return this.proxy.accountStatus(app, id);
    const acct = (await this.composio('GET', `/connected_accounts/${id}`)) as { status?: unknown } | null;
    return typeof acct?.status === 'string' ? acct.status : '';
  }

  private stateOf(e: unknown): Extract<ConnectedState, 'needs-key' | 'needs-app' | 'signed-out' | 'unavailable'> {
    return e instanceof NoKey ? 'needs-key' : e instanceof NeedsApp ? 'needs-app' : proxyState(e) ?? 'unavailable';
  }

  private async runConnect(app: ComposioApp): Promise<ConnectedConnectResult> {
    const name = CONNECTED_SPECS[app].name;
    const via = this.via();
    if (via === 'none') return { ok: false, state: 'needs-key', message: needsComposio(name) };
    try {
      if (await this.account(app)) return { ok: true };
      const { url, id } = via === 'proxy' ? await this.proxy.link(app) : await this.directLink(app);
      if (!/^https:\/\//.test(url) || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) return { ok: false, state: 'not-connected', message: via === 'proxy' ? `SkimpCode did not get a ${name} sign-in page. Try Connect again.` : `Composio did not return a ${name} sign-in link.` };
      await this.deps.openExternal(url);
      const until = this.now().getTime() + (this.deps.signInMs ?? 5 * 60_000);
      while (this.now().getTime() < until) {
        await this.sleep(POLL_MS);
        const status = await this.signInStatus(app, id, via);
        if (status === 'ACTIVE') return { ok: true };
        if (['FAILED', 'EXPIRED', 'INACTIVE', 'REVOKED'].includes(status)) return { ok: false, state: 'not-connected', message: `${name} sign-in did not finish. Try Connect again.` };
      }
      return { ok: false, state: 'not-connected', message: `${name} sign-in is still waiting in your browser. Finish it there, then press Connect again.` };
    } catch (e) {
      return { ok: false, state: this.stateOf(e), message: this.why(app, e) };
    }
  }

  async pull(source: ConnectedSource, request: ConnectedPullRequest): Promise<ConnectedPull> {
    const started = this.now();
    const full = !request.since;
    const from = full ? new Date(started.getTime() - FIRST_SYNC_DAYS * 86_400_000) : new Date(Date.parse(request.since!) - SYNC_OVERLAP_MS);
    const opts = { full, syncedAt: started.toISOString() };
    try {
      if (source === 'stripe') return { ok: true, batch: mapStripe(await this.stripeRaw(from), opts) };
      if (this.via() === 'none') return { ok: false, reason: 'needs-key', message: needsComposio(CONNECTED_SPECS[source].name) };
      const account = await this.account(source);
      if (!account) return { ok: false, reason: 'not-connected', message: connectFirst(CONNECTED_SPECS[source].name) };
      if (source === 'quickbooks') {
        const company = await this.execute('quickbooks', QUICKBOOKS_TOOLS.company, {}, account);
        const batch = mapQuickBooks({
          company,
          customers: await this.qb(account, 'Customer', full ? null : from.toISOString(), 'MetaData.LastUpdatedTime'),
          items: await this.qb(account, 'Item', full ? null : from.toISOString(), 'MetaData.LastUpdatedTime'),
          invoices: await this.qb(account, 'Invoice', from.toISOString(), full ? 'TxnDate' : 'MetaData.LastUpdatedTime'),
          receipts: await this.qb(account, 'SalesReceipt', from.toISOString(), full ? 'TxnDate' : 'MetaData.LastUpdatedTime'),
          // Costs are extra: if QuickBooks or the connector will not hand over bills or purchases, the sales still sync.
          bills: await this.qb(account, 'Bill', from.toISOString(), full ? 'TxnDate' : 'MetaData.LastUpdatedTime').catch(() => []),
          purchases: await this.qb(account, 'Purchase', from.toISOString(), full ? 'TxnDate' : 'MetaData.LastUpdatedTime').catch(() => []),
        }, opts);
        if (request.merchant && batch.merchant && request.merchant !== batch.merchant) {
          return { ok: false, reason: 'other-merchant', message: 'This QuickBooks company is a different business from the one SkimpCode already holds. Nothing was changed.' };
        }
        return { ok: true, batch };
      }
      const since = from.toISOString();
      return {
        ok: true,
        batch: mapShopify({
          orders: await this.shopify(account, SHOPIFY_TOOLS.orders, { status: 'any', limit: 250, updated_at_min: since }, 'orders'),
          customers: await this.shopify(account, SHOPIFY_TOOLS.customers, { limit: 250, updated_at_min: since }, 'customers'),
          products: await this.shopify(account, SHOPIFY_TOOLS.products, { limit: 250 }, 'products'),
        }, opts),
      };
    } catch (e) {
      const state = this.stateOf(e);
      return { ok: false, reason: state === 'unavailable' ? 'failed' : state, message: this.why(source, e) };
    }
  }

  /** Every row of one QuickBooks entity, a thousand at a time. */
  private async qb(account: string, entity: (typeof QUICKBOOKS_ENTITIES)[number], since: string | null, field: 'MetaData.LastUpdatedTime' | 'TxnDate'): Promise<unknown[]> {
    const out: unknown[] = [];
    for (let page = 0, start = 1; page < MAX_PAGES; page++, start += 1000) {
      const rows = listOf(await this.execute('quickbooks', QUICKBOOKS_TOOLS.query, { query: quickbooksQuery(entity, since, field, start) }, account), entity);
      out.push(...rows);
      if (rows.length < 1000) break;
    }
    return out;
  }

  /** Every page of one Shopify list: the filters on the first page, only `page_info` and `limit` after (Shopify's rule). */
  private async shopify(account: string, tool: string, first: Record<string, unknown>, key: string): Promise<unknown[]> {
    const out: unknown[] = [];
    let args: Record<string, unknown> = first;
    for (let page = 0; page < MAX_PAGES; page++) {
      const data = await this.execute('shopify', tool, args, account);
      out.push(...listOf(data, key));
      const next = nextPageInfo(data);
      if (!next) break;
      args = { limit: first.limit ?? 250, page_info: next };
    }
    return out;
  }

  /** Stripe's charges and refunds since `from`, and its customers, page by page. */
  private async stripeRaw(from: Date): Promise<{ account: string | null; charges: unknown[]; refunds: unknown[]; customers: unknown[] }> {
    const key = this.deps.stripeKey()?.trim();
    if (!key) throw new NoKey();
    const headers = { authorization: `Bearer ${key}` };
    const created = Math.floor(from.getTime() / 1000);
    const list = async (path: string, filter: string): Promise<unknown[]> => {
      const out: unknown[] = [];
      let after: string | null = null;
      for (let page = 0; page < MAX_PAGES; page++) {
        const r = (await this.http(`https://api.stripe.com/v1/${path}?limit=100${filter}${after ? `&starting_after=${encodeURIComponent(after)}` : ''}`, 'GET', headers)) as { data?: unknown[]; has_more?: unknown } | null;
        const data = Array.isArray(r?.data) ? r!.data : [];
        out.push(...data);
        const last = data[data.length - 1] as { id?: unknown } | undefined;
        if (r?.has_more !== true || typeof last?.id !== 'string') break;
        after = last.id;
      }
      return out;
    };
    const since = `&created%5Bgte%5D=${created}`;
    const [charges, refunds, customers] = await Promise.all([list('charges', since), list('refunds', since), list('customers', since)]);
    const live = (charges[0] as { livemode?: unknown } | undefined)?.livemode;
    return { account: live === false ? 'test' : live === true ? 'live' : null, charges, refunds, customers };
  }

  async stripeCharge(id: unknown): Promise<StripeChargeReview> {
    if (typeof id !== 'string' || !STRIPE_CHARGE_ID.test(id)) return { ok: false, message: 'Choose a valid Stripe charge.' };
    const key = this.deps.stripeKey()?.trim();
    if (!key) return { ok: false, message: STRIPE_KEY_NEEDED };
    try {
      return reviewStripeCharge(await this.http(`https://api.stripe.com/v1/charges/${id}`, 'GET', { authorization: `Bearer ${key}` }), id);
    } catch (error) {
      return { ok: false, message: error instanceof Refused && error.status === 404 ? 'This charge is unavailable in your current Stripe account.' : this.why('stripe', error) };
    }
  }
}

type Handle = (channel: string, fn: (...args: unknown[]) => unknown) => void;

export function registerConnectedAppsIpc(handle: Handle, apps: ConnectedApps): void {
  handle(CONNECTED_CHANNELS.status, (source) => (isConnectedSource(source) ? apps.status(source) : { state: 'unavailable' }));
  handle(CONNECTED_CHANNELS.connect, (source) => (isConnectedSource(source) ? apps.connect(source) : { ok: false, state: 'unavailable', message: 'Unknown app.' }));
  handle(CONNECTED_CHANNELS.pull, (source, raw) => (isConnectedSource(source) ? apps.pull(source, connectedPullFrom(raw)) : { ok: false, reason: 'failed', message: 'Unknown app.' }));
  handle(CONNECTED_CHANNELS.stripeCharge, (id) => apps.stripeCharge(id));
}
