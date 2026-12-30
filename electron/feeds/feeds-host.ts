/**
 * Studio Home's service widgets, main side: a credential store for the integrations Morf's feed readers know
 * (shared/feeds/integrations.ts), and the IPC the Home widgets call. Secret fields are Keychain-encrypted with the same
 * protector as every other ISLX key and never cross to the renderer; only names, field specs and "connected" do.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { readSaved, writeSaved } from '../../shared/saved-data.mjs';
import { FeedService, type FeedFetch } from './integration-feeds.js';
import { accountPulse } from './pulse-feed.js';
import { seedFeed } from './seed-feeds.js';
import { pulseRequest, type PulseAnswer, type PulseRequest, type PulseView } from '../../shared/pulse-sites.js';
import { FEED_DESCRIPTIONS, feedLinkAllowed, isFeedId, normalizeFeedOptions, RANGE_DAYS, WIDGET_FEED_IDS, type FeedId } from '../../shared/feeds/integration-feeds.js';
import { getIntegration } from '../../shared/feeds/integrations.js';

export interface FeedCatalogEntry {
  readonly id: FeedId;
  readonly name: string;
  readonly description: string;
  readonly category: string;
  readonly connected: boolean;
  /** Connected through the SkimpCode account, so there is no key here to change or remove. */
  readonly account?: true;
  readonly connectUrl: string | null;
  readonly fields: readonly { readonly key: string; readonly label: string; readonly secret: boolean; readonly placeholder?: string; readonly defaultValue?: string; readonly pattern?: string; readonly help?: string; readonly optional?: boolean }[];
}

export interface FeedsHostDeps {
  readonly stateDir: string;
  readonly protector: { wrap(plain: string): string; unwrap(cipher: string): string } | null;
  /** Disposable test state: plain base64 instead of the Keychain. */
  readonly disposable: boolean;
  /** ISLX's own GitHub sign-in (saved token or gh CLI), used when no GitHub token was given here. */
  readonly githubToken: () => Promise<string | null>;
  readonly openExternal: (url: string) => Promise<void> | void;
  /** Pulse on the SkimpCode account. Null when nobody is signed in. */
  readonly pulse?: (request: PulseRequest) => Promise<PulseView | null>;
  readonly fetch?: FeedFetch;
  /** Every widget shows sample data instead of an account (screenshots, demos): SKIMPCODE_SEED_FEEDS=1. */
  readonly seed?: boolean;
}

export function createFeedsHost(deps: FeedsHostDeps) {
  const dir = join(deps.stateDir, 'integrations');
  const file = (id: FeedId) => join(dir, `${id}.json`);
  let githubFallback: string | null = null;
  /** Whether the account has a site whose visits count. A Pulse server saved here comes first. */
  let pulseSites = false;

  const load = (id: FeedId): Record<string, string> => {
    const raw = readSaved(file(id), `${getIntegration(id).name} connection`);
    if (!raw) return {};
    try {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(raw)) {
        if (typeof v !== 'string') continue;
        if (v.startsWith('enc:')) {
          if (deps.protector) out[k] = deps.protector.unwrap(v.slice(4));
        } else if (v.startsWith('disposable:')) out[k] = Buffer.from(v.slice(11), 'base64').toString('utf8');
        else out[k] = v;
      }
      return out;
    } catch {
      return {};
    }
  };

  const secretsPresent = (id: FeedId, values: Record<string, string>) =>
    // A service without a key (npm, Open VSX) is connected once its account name is saved.
    getIntegration(id).fields.filter((f) => !f.optional && !f.defaultValue).every((f) => Boolean(values[f.key]));

  const values = (id: FeedId): Record<string, string> => {
    const v = load(id);
    if (id === 'github' && !v.token && githubFallback) return { ...v, token: githubFallback };
    return v;
  };
  const connected = (id: FeedId) => secretsPresent(id, values(id));

  const accountOnly = (id: FeedId) => id === 'pulse' && pulseSites && !connected('pulse');
  const askPulse = async (request: PulseRequest): Promise<PulseView | null> => {
    const view = await deps.pulse?.(request) ?? null;
    pulseSites = Boolean(view?.sites.some((s) => s.connected));
    return view;
  };

  const service = new FeedService({
    values: (id) => values(id as FeedId),
    connected: (id) => connected(id as FeedId),
    fetch: deps.fetch ?? ((url, init) => fetch(url, init)),
  });

  const catalog = (): FeedCatalogEntry[] =>
    WIDGET_FEED_IDS.map((id) => {
      const def = getIntegration(id);
      return {
        id,
        name: def.name,
        description: FEED_DESCRIPTIONS[id],
        category: def.category,
        connected: deps.seed === true || connected(id) || accountOnly(id),
        ...(accountOnly(id) ? { account: true as const } : {}),
        connectUrl: def.connectUrl ?? def.keyUrl ?? null,
        fields: def.fields.map(({ key, label, secret, placeholder, defaultValue, pattern, help, optional }) => ({ key, label, secret, placeholder, defaultValue, pattern, help, optional })),
      };
    });

  const connect = (id: FeedId, raw: unknown) => {
    const given = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const out: Record<string, string> = {};
    for (const f of getIntegration(id).fields) {
      const v = typeof given[f.key] === 'string' ? (given[f.key] as string).trim() : '';
      const value = v || (f.secret ? '' : f.defaultValue ?? '');
      if (!value) {
        if (!f.optional) throw new Error(`${f.label} is required.`);
        continue;
      }
      if (value.length > 8192 || (f.pattern && !new RegExp(f.pattern).test(value))) throw new Error(`That does not look like a ${f.label}.`);
      if (!f.secret) out[f.key] = value;
      else if (deps.protector) out[f.key] = `enc:${deps.protector.wrap(value)}`;
      else if (deps.disposable) out[f.key] = `disposable:${Buffer.from(value, 'utf8').toString('base64')}`;
      else throw new Error('OS Keychain encryption is unavailable; refusing to store the key on disk.');
    }
    writeSaved(file(id), out, { indent: 0 });
    service.clear();
    return catalog();
  };

  const disconnect = (id: FeedId) => {
    rmSync(file(id), { force: true });
    service.clear();
    return catalog();
  };

  const asId = (raw: unknown): FeedId => {
    if (!isFeedId(raw)) throw new Error('Unknown service.');
    return raw;
  };

  /**
   * SkimpCode takes over from the Pulse desktop widget: its address and password move from the widget's own file into the
   * Keychain once. ponytail: for Macs that ran that widget; delete when none are left.
   */
  const adoptPulse = (config: string) => {
    if (connected('pulse') || !deps.protector || !existsSync(config)) return;
    try {
      const { baseURL, password } = JSON.parse(readFileSync(config, 'utf8')) as Record<string, unknown>;
      connect('pulse', { host: baseURL, password });
    } catch { /* An unreadable file: Pulse is connected by hand on Analytics. */ }
  };

  return {
    adoptPulse,
    /** A saved key, for the main process only: no handler returns one. */
    key: (id: FeedId, field = 'apiKey'): string | null => values(id)[field]?.trim() || null,
    handlers: {
      feedsCatalog: async () => {
        // Offline, Pulse keeps what it last knew.
        [githubFallback] = await Promise.all([deps.githubToken().catch(() => null), askPulse({ op: 'list' }).catch(() => null)]);
        return catalog();
      },
      feedsConnect: (_e: unknown, id: unknown, vals: unknown) => connect(asId(id), vals),
      feedsDisconnect: (_e: unknown, id: unknown) => disconnect(asId(id)),
      feedsRead: async (_e: unknown, id: unknown, options: unknown, force: unknown) => {
        const fid = asId(id);
        const sample = deps.seed ? seedFeed(fid, normalizeFeedOptions(fid, options)) : null;
        if (sample) return sample;
        if (accountOnly(fid)) {
          const { range, view } = normalizeFeedOptions(fid, options);
          try {
            const read = await askPulse({ op: 'list', days: RANGE_DAYS[range], ...(/^[a-f0-9]{32}$/.test(view) ? { site: view } : {}) });
            return read ? accountPulse(read, view) : { ok: false as const, id: fid, reason: 'disconnected' as const, message: 'Sign in to SkimpCode to see Pulse.' };
          } catch (e) {
            return { ok: false as const, id: fid, reason: 'network' as const, message: e instanceof Error ? e.message : 'Pulse did not answer.' };
          }
        }
        if (fid === 'github') githubFallback = await deps.githubToken().catch(() => null);
        return service.read(fid, normalizeFeedOptions(fid, options), force === true);
      },
      /** The person's own sites: add, check, remove. The page then asks for the catalog again. */
      pulseSites: async (_e: unknown, raw: unknown): Promise<PulseAnswer> => {
        try { return { view: await askPulse(pulseRequest.parse(raw)) }; }
        catch (e) { return { view: null, error: e instanceof Error && e.name === 'Error' ? e.message : 'Pulse did not answer. Try again.' }; }
      },
      /** Opens the DNS provider's approval page, asked for again here so the window cannot name an address. */
      pulseConnect: async (_e: unknown, id: unknown): Promise<void> => {
        const url = (await askPulse({ op: 'list' }))?.sites.find((s) => s.id === id)?.connectUrl;
        if (!url) throw new Error('One-click is not available for this domain. Copy the record instead.');
        await deps.openExternal(url);
      },
      feedsOpen: async (_e: unknown, id: unknown, url: unknown) => {
        const fid = asId(id);
        if (typeof url !== 'string' || !feedLinkAllowed(fid, url, service.savedHost(fid))) throw new Error('Refusing a link outside the provider.');
        await deps.openExternal(url);
      },
    },
  };
}
