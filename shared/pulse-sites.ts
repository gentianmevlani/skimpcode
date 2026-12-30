/** Pulse for every account: what the app asks the gateway about a person's sites, and what comes back. */
import { z } from 'zod';

export const PULSE_MAX_SITES = 50;
const siteId = z.string().regex(/^[a-f0-9]{32}$/);

export const pulseRequest = z.discriminatedUnion('op', [
  z.object({ op: z.literal('list'), site: siteId.optional(), days: z.number().int().min(1).max(90).optional() }).strict(),
  z.object({ op: z.literal('add'), domain: z.string().max(500) }).strict(),
  z.object({ op: z.literal('check'), site: siteId }).strict(),
  z.object({ op: z.literal('remove'), site: siteId }).strict(),
]);
export type PulseRequest = z.infer<typeof pulseRequest>;

const count = z.number().int().nonnegative();
const named = z.array(z.object({ name: z.string(), views: count }));
export const pulseView = z.object({
  sites: z.array(z.object({
    id: siteId, domain: z.string(),
    /** The DNS record was found, so visits count. */
    connected: z.boolean(),
    /** When the last visit came, or null before the first. */
    lastSeen: count.nullable(),
    dns: z.string().nullable(), hosting: z.string().nullable(),
    /** The DNS provider's own approval page. Only Cloudflare's address is accepted. */
    connectUrl: z.string().startsWith('https://dash.cloudflare.com/domainconnect/').nullable(),
    record: z.object({ type: z.literal('TXT'), name: z.string(), value: z.string() }),
    snippet: z.string(), views: count, visitors: count,
  })),
  days: z.array(z.object({ day: z.string(), views: count, visitors: count })),
  pages: named, referrers: named,
});
export type PulseView = z.infer<typeof pulseView>;
export type PulseSite = PulseView['sites'][number];

/** What every request hears from a server that does not count visits yet. */
export const PULSE_OFF = 'Pulse is not switched on yet.';

/** What the app's window hears: null when nobody is signed in. */
export type PulseAnswer = { readonly view: PulseView | null; readonly error?: string };

/** What "Add it for me" puts in the project's chat. */
export const scriptRequest = (site: Pick<PulseSite, 'domain' | 'snippet'>): string =>
  `Add this script to the <head> of every page of ${site.domain}, once, in the shared layout or template if there is one. Change nothing else. If the site sets a Content-Security-Policy, allow this address in script-src and connect-src.\n\n${site.snippet}`;
