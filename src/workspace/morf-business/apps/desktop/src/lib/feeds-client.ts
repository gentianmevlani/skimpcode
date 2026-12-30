/**
 * Renderer access to Home's integration feeds: the preload bridge in Electron, a preview stand-in
 * in the plain browser. The stand-in only answers for integrations the preview's integrations
 * mock has connected, and labels its account "Preview data", so nothing passes for a real read.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { FEED_FILTERS, RANGE_DAYS, isSnapshotFeed, type FeedData, type FeedId, type FeedItem, type FeedOptions, type FeedResult, type FeedTone } from '../../shared/integration-feeds';
import { integrationsBridge } from '../settings/integrations/client';

let fallback: import('../../shared/integration-feeds').FeedsBridge | null = null;

export function feedsBridge(): import('../../shared/integration-feeds').FeedsBridge | null {
  if (typeof window === 'undefined') return null;
  if (window.wholestackFeeds) return window.wholestackFeeds;
  if (window.__volitionMock || !/\bElectron\//.test(navigator.userAgent)) {
    fallback ??= {
      read: async (id, options) => {
        const overview = await integrationsBridge()?.overview();
        const connected = overview?.integrations.some((i) => i.id === id && i.status !== 'disconnected');
        if (!connected) return { ok: false, id, reason: 'disconnected', message: 'Connect it in Settings › Integrations.' };
        return previewFeed(id, options, Date.now());
      },
      open: async (_id, url) => {
        window.open(url, '_blank', 'noopener');
      },
    };
    window.wholestackFeeds = fallback;
    return fallback;
  }
  return null;
}

export type FeedState = { readonly state: 'loading' } | { readonly state: 'ready'; readonly result: FeedResult; readonly refreshing: boolean };

/** Reads a feed now, again every `refreshSec` (0 = never), and again when integrations change. */
export function useFeed(id: FeedId, options: FeedOptions, refreshSec: number): { feed: FeedState; refresh: () => void } {
  const bridge = feedsBridge();
  const [feed, setFeed] = useState<FeedState>({ state: 'loading' });
  const seq = useRef(0);
  const load = useCallback(
    (force: boolean) => {
      if (!bridge) {
        setFeed({ state: 'ready', result: { ok: false, id, reason: 'error', message: 'Feeds are unavailable: the app bridge did not load.' }, refreshing: false });
        return;
      }
      const mine = ++seq.current;
      setFeed((f) => (f.state === 'ready' ? { ...f, refreshing: true } : f));
      bridge.read(id, options, force).then(
        (result) => mine === seq.current && setFeed({ state: 'ready', result, refreshing: false }),
        (e: unknown) => mine === seq.current && setFeed({ state: 'ready', result: { ok: false, id, reason: 'error', message: e instanceof Error ? e.message : String(e) }, refreshing: false }),
      );
    },
    [bridge, id, options.range, options.filter, options.view], // eslint-disable-line react-hooks/exhaustive-deps
  );
  useEffect(() => {
    load(false);
    if (!refreshSec) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') load(false);
    }, refreshSec * 1000);
    return () => window.clearInterval(timer);
  }, [load, refreshSec]);
  useEffect(() => integrationsBridge()?.onChanged(() => load(true)), [load]);
  return { feed, refresh: () => load(true) };
}

// ── Preview data (browser preview only) ───────────────────────────────────

function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

function previewFeed(id: FeedId, options: FeedOptions, now: number): FeedData {
  if (isSnapshotFeed(id)) return { ok: true, id, fetchedAt: new Date(now).toISOString(), account: 'Preview data', metrics: [], series: null, items: [], itemsLabel: 'Connected service', dashboardUrl: '', partial: 'Open the desktop app to read this service. No live provider data is shown in this preview.' };
  const r = rng(id.length * 7919 + RANGE_DAYS[options.range]);
  const hourly = options.range === '24h';
  const n = hourly ? 24 : RANGE_DAYS[options.range];
  const step = hourly ? 3_600_000 : 86_400_000;
  const end = Math.floor(now / step) * step;
  const points = Array.from({ length: n }, (_, i) => ({ t: end - (n - 1 - i) * step, v: Math.round((0.5 + r()) * (hourly ? 20 : 140) * (1 + i / n)) }));
  const sum = points.reduce((s, p) => s + p.v, 0);
  const ago = (m: number) => new Date(now - m * 60_000).toISOString();
  const item = (i: number, title: string, subtitle: string, badge: string, tone: FeedTone, value?: string): FeedItem => ({ id: `${id}-${i}`, title, subtitle, badge, tone, at: ago(i * 37 + 4), ...(value ? { value } : {}) });
  const common = { ok: true as const, id, fetchedAt: new Date(now).toISOString(), account: 'Preview data' };
  switch (id) {
    case 'stripe':
      return {
        ...common, itemsLabel: 'Recent payments', dashboardUrl: 'https://dashboard.stripe.com/test/payments',
        metrics: [
          { key: 'revenue', label: 'Revenue', value: sum * 3.1, format: 'money', currency: 'USD' },
          { key: 'payments', label: 'Payments', value: Math.round(sum / 9), format: 'count', note: '2 failed', tone: 'warn' },
          { key: 'mrr', label: 'MRR', value: 4290, format: 'money', currency: 'USD', note: '61 active subs' },
          { key: 'balance', label: 'Available', value: 1834.2, format: 'money', currency: 'USD' },
        ],
        series: { label: 'Revenue', format: 'money', currency: 'USD', bucket: hourly ? 'hour' : 'day', points: points.map((p) => ({ ...p, v: p.v * 3.1 })) },
        items: ['maya@northwind.io', 'ops@harborlane.co', 'j.ortiz@gmail.com', 'billing@quillstack.dev', 'sam@fernhill.app', 'li@corvid.studio'].map((e, i) =>
          item(i, e, i % 3 ? 'Pro plan · monthly' : 'Starter plan', i === 2 ? 'failed' : 'succeeded', i === 2 ? 'bad' : 'good', `$${[99, 49, 229, 99, 49, 99][i]}.00`)),
      };
    case 'posthog':
      return {
        ...common, itemsLabel: 'Top pages', dashboardUrl: 'https://us.posthog.com/project/1',
        metrics: [
          { key: 'events', label: options.filter || 'Pageviews', value: sum * 12, format: 'count' },
          { key: 'users', label: 'Unique users', value: sum * 3, format: 'count' },
          { key: 'per-user', label: 'Per user', value: 4, format: 'count' },
        ],
        series: { label: 'Pageviews', format: 'count', bucket: hourly ? 'hour' : 'day', points: points.map((p) => ({ ...p, v: p.v * 12 })) },
        items: ['/', '/pricing', '/docs/getting-started', '/blog/launch', '/login', '/dashboard'].map((p, i) => ({ id: p, title: p, value: String(Math.round(sum * 6 / (i + 1))) })),
      };
    case 'sentry':
      return {
        ...common, itemsLabel: 'Top unresolved issues', dashboardUrl: 'https://sentry.io/issues/',
        metrics: [
          { key: 'unresolved', label: 'Unresolved', value: 7, format: 'count', tone: 'bad' },
          { key: 'events', label: 'Events', value: sum, format: 'count' },
          { key: 'users', label: 'Users hit', value: Math.round(sum / 6), format: 'count' },
          { key: 'new', label: 'New', value: 2, format: 'count', tone: 'warn' },
        ],
        series: { label: 'Events', format: 'count', bucket: hourly ? 'hour' : 'day', points },
        items: [
          ["TypeError: Cannot read properties of undefined (reading 'id')", 'web · app/checkout/page.tsx', 'error', 'bad'],
          ['Error: Stripe webhook signature mismatch', 'api · routes/webhooks/stripe.ts', 'error', 'bad'],
          ['ChunkLoadError: Loading chunk 412 failed', 'web · _next/static', 'warning', 'warn'],
          ['PrismaClientKnownRequestError: P2002', 'api · services/users.ts', 'error', 'bad'],
          ['ResizeObserver loop limit exceeded', 'web', 'info', 'neutral'],
        ].map(([t, s, b, tone], i) => item(i, t!, s!, b!, tone as FeedTone, `${Math.round(sum / (i + 2))}×`)),
      };
    case 'resend':
      return {
        ...common, itemsLabel: 'Recent emails', dashboardUrl: 'https://resend.com/emails',
        metrics: [
          { key: 'sent', label: 'Sent', value: sum, format: 'count' },
          { key: 'delivered', label: 'Delivered', value: 98.6, format: 'percent', tone: 'good' },
          { key: 'opened', label: 'Opened', value: 41.2, format: 'percent' },
          { key: 'bounced', label: 'Bounced', value: 3, format: 'count', tone: 'bad' },
          { key: 'domains', label: 'Domains', value: 2, format: 'count' },
        ],
        series: { label: 'Emails', format: 'count', bucket: hourly ? 'hour' : 'day', points },
        items: ['Your receipt from Northwind', 'Reset your password', 'Welcome to Harbor Lane', 'Your weekly summary', 'Verify your email'].map((s, i) =>
          item(i, s, `to ${['maya@northwind.io', 'j.ortiz@gmail.com', 'sam@fernhill.app', 'team@quillstack.dev', 'li@corvid.studio'][i]}`, ['delivered', 'opened', 'bounced', 'clicked', 'delivered'][i]!, i === 2 ? 'bad' : 'good')),
      };
    case 'twilio':
      return {
        ...common, itemsLabel: 'Recent messages', dashboardUrl: 'https://console.twilio.com/us1/monitor/logs/sms',
        metrics: [
          { key: 'sent', label: 'Sent', value: Math.round(sum * 0.8), format: 'count' },
          { key: 'received', label: 'Received', value: Math.round(sum * 0.2), format: 'count' },
          { key: 'failed', label: 'Failed', value: 1, format: 'count', tone: 'bad' },
          { key: 'spend', label: 'Spend', value: sum * 0.0079, format: 'money', currency: 'USD' },
          { key: 'balance', label: 'Balance', value: 42.17, format: 'money', currency: 'USD' },
        ],
        series: { label: 'Messages', format: 'count', bucket: hourly ? 'hour' : 'day', points },
        items: [
          ['→ +1 415 555 0142', 'Your code is 482913', 'delivered', 'good'],
          ['← +1 646 555 0199', 'Can I move my appointment to Friday?', 'received', 'good'],
          ['→ +44 7700 900123', 'Your order has shipped', 'undelivered', 'bad'],
          ['→ +1 312 555 0187', 'Reminder: your visit is tomorrow at 10am', 'delivered', 'good'],
        ].filter(([t]) => !options.filter || (options.filter === 'inbound') === t!.startsWith('←')).map(([t, s, b, tone], i) => item(i, t!, s!, b!, tone as FeedTone)),
      };
    case 'vercel':
      return {
        ...common, itemsLabel: 'Recent deployments', dashboardUrl: 'https://vercel.com/dashboard',
        metrics: [
          { key: 'deploys', label: 'Deploys', value: Math.round(sum / 20), format: 'count' },
          { key: 'success', label: 'Succeeded', value: 94.4, format: 'percent', tone: 'warn' },
          { key: 'errors', label: 'Failed', value: 1, format: 'count', tone: 'bad' },
          { key: 'building', label: 'Building', value: 1, format: 'count' },
        ],
        series: { label: 'Deploys', format: 'count', bucket: hourly ? 'hour' : 'day', points: points.map((p) => ({ ...p, v: Math.round(p.v / 30) })) },
        items: [
          ['web · production', 'feat: new pricing table', 'ready', 'good'],
          ['web', 'fix: checkout redirect', 'building', 'neutral'],
          ['api · production', 'chore: bump deps', 'error', 'bad'],
          ['docs', 'docs: getting started', 'ready', 'good'],
        ].filter(([t]) => !options.filter || t!.startsWith(options.filter)).map(([t, s, b, tone], i) => item(i, t!, s!, b!, tone as FeedTone)),
      };
  }
  return { ...common, metrics: [], series: null, items: [], itemsLabel: 'Connected service', dashboardUrl: '', partial: 'Open the desktop app to read this service.' };
}

/** Placeholder text for a feed's filter, for the settings form. */
export const filterSpec = (id: FeedId) => FEED_FILTERS[id] ?? null;
