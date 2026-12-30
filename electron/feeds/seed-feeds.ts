/**
 * Sample data for every Home service widget, shaped like each reader's output (integration-feeds.ts,
 * integration-service-feeds.ts). Shown only when the app starts with SKIMPCODE_SEED_FEEDS=1 (pnpm desktop:seed), for
 * screenshots and demos: every widget then reads this instead of an account, and says "Sample data" where it would say
 * when it was updated. Names, numbers and posts are made up and make no claims about the product.
 */
import type { FeedData, FeedId, FeedItem, FeedMetric, FeedOptions, FeedSeries } from '../../shared/feeds/integration-feeds.js';

const NOW = Date.now();
const H = 3600_000, D = 24 * H;
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const days = (n: number, f: (i: number) => number): FeedSeries['points'] => Array.from({ length: n }, (_, i) => ({ t: NOW - (n - 1 - i) * D, v: Math.max(0, Math.round(f(i))) }));
const c = (key: string, label: string, value: number | null, extra: Partial<FeedMetric> = {}): FeedMetric => ({ key, label, value, format: 'count', ...extra });
const m = (key: string, label: string, value: number | null, extra: Partial<FeedMetric> = {}): FeedMetric => ({ key, label, value, format: 'money', currency: 'USD', ...extra });
const p = (key: string, label: string, value: number | null, extra: Partial<FeedMetric> = {}): FeedMetric => ({ key, label, value, format: 'percent', ...extra });
const base = (id: FeedId, account: string | null, itemsLabel: string, dashboardUrl: string, metrics: FeedMetric[], items: FeedItem[], extra: Partial<FeedData> = {}): FeedData => ({
  ok: true, id, fetchedAt: new Date(NOW).toISOString(), account, metrics, series: null, items, itemsLabel, dashboardUrl, ...extra,
});

const calendar = days(371, (i) => {
  const recent = i > 300 ? 3 : 0.4;
  return rnd() < 0.55 * Math.min(1, recent) ? rnd() * (i > 330 ? 22 : 7) : 0;
});

const repos: FeedItem[] = [
  ['acme-labs/atlas-core', 'Private compiler, CLI, MCP server and editor extension', 'TypeScript', true, 0.4 * H],
  ['acme-labs/desk', 'Desktop app for the Acme agent workspace', 'TypeScript', true, 5 * H],
  ['octo-dev/worktree-cli', 'Governed multi-agent git worktree orchestrator with rescue capsules', 'Rust', false, 18 * H],
  ['octo-dev/reflexes', 'Deterministic BM25 skill router and pre-commit gate for agents', 'Python', false, 19 * H],
  ['octo-dev/exoskill', 'Reusable abilities for terminal agents', 'Go', false, 2 * D],
  ['acme-labs/landing', 'Marketing site and docs', 'MDX', true, 3 * D],
  ['octo-dev/dotfiles', '', 'Shell', false, 6 * D],
  ['acme-labs/infra', 'Terraform for the hosted router', 'HCL', true, 9 * D],
  ['octo-dev/sol-audit-kit', 'Halmos specs for common vault patterns', 'Solidity', false, 14 * D],
  ['octo-dev/notebook', 'Experiments', 'Jupyter Notebook', false, 30 * D],
].map(([t, s, l, priv, ago]) => ({ id: t as string, title: t as string, subtitle: s as string, value: l as string, badge: priv ? 'private' : 'public', at: iso(ago as number), url: `https://github.com/${t}` }));

const spark = (n: number, start: number, drift: number) => { let v = start; return Array.from({ length: n }, () => (v = Math.max(0, v + (rnd() - 0.45) * drift))).map(Math.round); };

const SEEDS: Partial<Record<FeedId, (view: string) => FeedData>> = {
  github: () => base('github', 'octo-dev', 'Recently pushed', 'https://github.com', [c('repos', 'Repositories', 46), c('issues', 'Open issues & PRs', 41), c('private', 'Private', 31)], repos,
    { series: { label: 'Contributions', format: 'count', bucket: 'day', points: calendar } }),

  posthog: (view) => {
    const views = [{ value: '1:7', label: 'Acme site · Growth' }, { value: '1:9', label: 'Acme site · Product analytics' }, { value: '2:4', label: 'Desktop app · Activation' }, { value: 'events', label: 'Events (no dashboard)' }];
    if (view.startsWith('events')) {
      return base('posthog', 'Acme site', 'Top pages', 'https://us.posthog.com/project/1', [c('events', 'Pageviews', 48213), c('users', 'Unique users', 9312), c('per-user', 'Per user', 5.2)],
        ['/', '/pricing', '/docs/getting-started', '/blog/launch-week', '/download', '/docs/agents', '/changelog'].map((t, i) => ({ id: t, title: t, value: [18420, 7210, 5132, 4011, 3220, 2101, 1350][i]!.toLocaleString('en-US'), url: 'https://us.posthog.com/project/1' })),
        { views, view: 'events', series: { label: 'Pageviews', format: 'count', bucket: 'day', points: days(7, (i) => 5200 + i * 600 + rnd() * 1400) } });
    }
    const tiles: [string, FeedMetric][] = [
      ['Daily active users', c('i1', 'Daily active users', 1284, { spark: spark(30, 900, 160) })],
      ['Signups', c('i2', 'Signups', 342, { spark: spark(30, 10, 6) })],
      ['Signup → first run', p('i3', 'Signup → first run', 61.4, { note: 'signed up → ran agent' })],
      ['Weekly retention', p('i4', 'Weekly retention', 38.2, { note: 'week 1' })],
      ['Pageviews', c('i5', 'Pageviews', 48213, { spark: spark(30, 4000, 900) })],
      ['Download clicks', c('i6', 'Download clicks', 2104, { spark: spark(30, 50, 20) })],
      ['Pro checkouts', c('i7', 'Pro checkouts', 57, { spark: spark(30, 1, 2) })],
      ['Top referrer', c('i8', 'Top referrer', 3110, { note: '12 rows' })],
    ];
    return base('posthog', 'Acme site', 'Insights', 'https://us.posthog.com/project/1/dashboard/7', tiles.map((t) => t[1]),
      tiles.map(([n, mm], i) => ({ id: `${i}`, title: n, value: mm.value?.toLocaleString('en-US'), url: `https://us.posthog.com/project/1/insights/${i}` })), { views, view: view || '1:7' });
  },

  stripe: () => base('stripe', 'Acme Labs', 'Recent payments', 'https://dashboard.stripe.com/payments',
    [m('revenue', 'Revenue', 18432.5), c('payments', 'Payments', 214, { note: '3 failed', tone: 'warn' }), m('mrr', 'MRR', 6012, { note: '502 active subs' }), m('balance', 'Available', 4210.33)],
    [
      ['Dana Whitfield', 'Acme Pro', '$12.00', 'succeeded', 0.3 * H],
      ['marta@example.com', 'Acme Pro', '$12.00', 'succeeded', 1.2 * H],
      ['Lio Park', 'Acme Pro', '$12.00', 'failed', 2 * H],
      ['Northwind Labs', 'Acme Pro', '$12.00', 'succeeded', 5 * H],
      ['jo@example.org', 'Acme Pro', '$12.00', 'refunded', 9 * H],
      ['Ari Okafor', 'Acme Pro', '$12.00', 'succeeded', 26 * H],
      ['Bright Path LLC', 'Acme Pro', '$12.00', 'succeeded', 30 * H],
    ].map(([t, s, v, b, ago], i) => ({ id: `ch_${i}`, title: t as string, subtitle: s as string, value: v as string, badge: b as string, tone: b === 'failed' ? 'bad' : b === 'succeeded' ? 'good' : 'neutral', at: iso(ago as number), url: 'https://dashboard.stripe.com/payments' })),
    { series: { label: 'Revenue', format: 'money', currency: 'USD', bucket: 'day', points: days(7, (i) => 1800 + i * 210 + rnd() * 900) } }),

  sentry: () => base('sentry', 'acme', 'Top unresolved issues', 'https://sentry.io/issues/',
    [c('unresolved', 'Unresolved', 12, { tone: 'warn' }), c('events', 'Events', 3841), c('users', 'Users hit', 219), c('new', 'New', 3, { tone: 'warn' })],
    [
      ["TypeError: Cannot read properties of undefined (reading 'sizes')", 'desktop · addWidget(home-layout)', 1204, 'error', 2 * H],
      ['Error: No handler registered for workspace:repositoryRules', 'desktop · ipcRenderer.invoke', 902, 'error', 20 * 60_000],
      ['ChunkLoadError: Loading chunk 412 failed', 'site · __webpack_require__.f.j', 388, 'warning', 6 * H],
      ['UnhandledRejection: fetch failed (ECONNRESET)', 'router · upstream/openrouter', 211, 'error', 9 * H],
      ['SIGSEGV in better-sqlite3 binding', 'desktop · native', 14, 'fatal', 30 * H],
      ['Slow DB query: SELECT * FROM receipts', 'router · db.query', 96, 'info', 3 * D],
    ].map(([t, s, n, lvl, ago], i) => ({ id: `${i}`, title: t as string, subtitle: s as string, value: `${(n as number).toLocaleString('en-US')}×`, badge: lvl as string, tone: lvl === 'fatal' ? 'bad' : 'warn', at: iso(ago as number), url: 'https://sentry.io/issues/' })),
    { series: { label: 'Events', format: 'count', bucket: 'day', points: days(7, () => 300 + rnd() * 500) } }),

  vercel: () => base('vercel', 'acme', 'Recent deployments', 'https://vercel.com/dashboard',
    [c('deploys', 'Deploys', 38), p('success', 'Succeeded', 94.7, { tone: 'warn' }), c('errors', 'Failed', 2, { tone: 'bad' }), c('building', 'Building', 1)],
    [
      ['acme-site · production', 'Fix pricing toggle on mobile', 'ready', 4 * 60_000],
      ['acme-site', 'Hero copy: one line, not three', 'building', 60_000],
      ['docs', 'Add agents page', 'ready', 2 * H],
      ['acme-site', 'Try new evidence chart', 'error', 3 * H],
      ['router-dashboard · production', 'Bump node to 26', 'ready', 1 * D],
      ['docs', 'Typo in install command', 'canceled', 2 * D],
    ].map(([t, s, b, ago], i) => ({ id: `${i}`, title: t as string, subtitle: s as string, badge: b as string, at: iso(ago as number), url: 'https://vercel.com/dashboard' })),
    { series: { label: 'Deploys', format: 'count', bucket: 'day', points: days(7, () => 2 + rnd() * 8) } }),

  linear: () => base('linear', 'Dana Whitfield', 'Your assigned issues', 'https://linear.app',
    [c('active', 'Open assigned', 9), c('progress', 'In progress', 3), c('urgent', 'Urgent', 1)],
    [
      ['ACM-412', 'Widget grid overlaps after resize on small windows', 'In Progress', 1, 2 * H],
      ['ACM-398', 'PostHog dashboard picker', 'In Review', 2, 5 * H],
      ['ACM-377', 'Contribution calendar month labels', 'In Progress', 3, 9 * H],
      ['ACM-371', 'Native Stripe widget', 'Todo', 2, 1 * D],
      ['ACM-350', 'E2B has no logo', 'Backlog', 4, 3 * D],
      ['ACM-341', 'Sign-in gate before app opens', 'Todo', 0, 4 * D],
      ['ACM-330', 'Dark skins on light Home looks', 'In Progress', 3, 6 * D],
    ].map(([idf, t, st, pri, ago]) => ({ id: idf as string, title: `${idf} ${t}`, badge: st as string, value: ['No priority', 'Urgent', 'High', 'Medium', 'Low'][pri as number], at: iso(ago as number), url: 'https://linear.app', tone: pri === 1 ? 'warn' : 'neutral' })),
  ),

  slack: () => base('slack', 'Acme HQ', 'Public channels', 'https://app.slack.com',
    [c('channels', 'Channels', 14), c('joined', 'Joined', 9)],
    [['general', 'Company-wide announcements and work-based matters', 48], ['releases', 'Every desktop build, notarized and not', 22], ['support', 'Customer questions from the site widget', 31], ['eng', 'Engineering', 17], ['design', 'Widgets, landing, logo', 9], ['random', '', 47], ['growth', 'PostHog digests and launch planning', 12]]
      .map(([n, t, k]) => ({ id: n as string, title: `#${n}`, subtitle: t as string, value: `${k} members`, url: 'https://app.slack.com' }))),

  supabase: () => base('supabase', null, 'Database projects', 'https://supabase.com/dashboard',
    [c('projects', 'Projects', 4), c('healthy', 'Healthy', 3), c('paused', 'Inactive', 1)],
    [['acme-prod', 'us-east-1', 'ACTIVE_HEALTHY'], ['acme-staging', 'us-east-1', 'ACTIVE_HEALTHY'], ['router-replay-cache', 'eu-central-1', 'ACTIVE_HEALTHY'], ['old-waitlist', 'us-west-1', 'INACTIVE']]
      .map(([n, r, s]) => ({ id: n!, title: n!, subtitle: r!, badge: s!.toLowerCase().replaceAll('_', ' '), tone: s === 'ACTIVE_HEALTHY' ? 'good' : 'warn', url: 'https://supabase.com/dashboard' }))),

  neon: () => base('neon', null, 'Postgres projects', 'https://console.neon.tech', [c('projects', 'Projects', 3, { note: 'Up to 100 projects' })],
    [['receipts', 'aws-us-east-2', 3 * H], ['evidence-archive', 'aws-eu-central-1', 2 * D], ['scratch', 'aws-us-west-2', 20 * D]].map(([n, r, a]) => ({ id: n as string, title: n as string, subtitle: r as string, at: iso(a as number), url: 'https://console.neon.tech' }))),

  google: () => base('google', null, 'Analytics properties', 'https://analytics.google.com', [c('accounts', 'Accounts', 2), c('properties', 'Properties', 5)],
    [['acme-labs.dev', 'Acme Labs'], ['docs.acme-labs.dev', 'Acme Labs'], ['Desktop app', 'Acme Labs'], ['octo.dev', 'Personal'], ['old blog', 'Personal']].map(([t, s], i) => ({ id: `${i}`, title: t!, subtitle: s!, url: 'https://analytics.google.com' }))),

  cloudflare: () => base('cloudflare', null, 'Domains & protection', 'https://dash.cloudflare.com', [c('zones', 'Domains shown', 5), c('active', 'Active', 4), c('paused', 'Paused', 1)],
    [['acme-labs.dev', 'active'], ['acme.app', 'active'], ['acme-status.io', 'active'], ['octo.dev', 'active'], ['old-waitlist.app', 'paused']].map(([t, s], i) => ({ id: `${i}`, title: t!, subtitle: 'Acme Labs', badge: s!, tone: s === 'paused' ? 'warn' : 'good', url: 'https://dash.cloudflare.com' })),
  ),

  twilio: () => base('twilio', 'Acme support', 'Recent messages', 'https://console.twilio.com',
    [c('sent', 'Sent', 812), c('received', 'Received', 233), c('failed', 'Failed', 4, { tone: 'bad' }), m('spend', 'Spend', 6.41), m('balance', 'Balance', 41.2)],
    [['→ +1 415 555 0142', 'Your Acme sign-in code is 482 019', 'delivered', 0.2 * H], ['← +1 312 555 0188', 'How do I add the GitHub widget?', 'received', 1 * H], ['→ +1 312 555 0188', 'Open Customize on Home, add GitHub, then connect it.', 'delivered', 0.9 * H], ['→ +44 20 7946 0958', 'Your Acme sign-in code is 771 302', 'undelivered', 3 * H], ['→ +1 646 555 0110', 'Your build is ready to download.', 'sent', 5 * H]]
      .map(([t, s, b, a], i) => ({ id: `${i}`, title: t as string, subtitle: s as string, badge: b as string, tone: b === 'undelivered' ? 'bad' : 'neutral', at: iso(a as number), url: 'https://console.twilio.com' })),
    { series: { label: 'Messages', format: 'count', bucket: 'day', points: days(7, () => 80 + rnd() * 120) } }),

  composio: () => base('composio', null, 'Tool catalogue', 'https://platform.composio.dev', [c('tools', 'Tools available', 11872, { note: 'Catalogue returned by the provider' })], []),
  e2b: () => base('e2b', null, 'Running sandboxes', 'https://e2b.dev/dashboard', [c('running', 'Running sandboxes', 2, { note: 'Sandboxes cost money while they run' })],
    [['code-interpreter-v1', 'i8x2k1p0', 12 * 60_000], ['acme-eval', 'q71mzz0a', 2 * H]].map(([t, s, a]) => ({ id: s as string, title: t as string, subtitle: s as string, at: iso(a as number), badge: 'running', tone: 'warn', url: 'https://e2b.dev/dashboard' }))),
  deepgram: () => base('deepgram', null, 'Speech projects', 'https://console.deepgram.com', [c('projects', 'Projects', 2)], [['Voice notes', 'a1b2c3d4'], ['Support calls', 'e5f6a7b8']].map(([t, s]) => ({ id: s!, title: t!, subtitle: s!, url: 'https://console.deepgram.com' }))),
  elevenlabs: () => base('elevenlabs', 'creator', 'Voice subscription', 'https://elevenlabs.io/app/subscription',
    [c('used', 'Credits used', 71320, { note: 'Current provider billing period' }), c('limit', 'Allowance', 100000), c('remaining', 'Remaining', 28680), c('voices', 'Voice slots used', 3)],
    [{ id: 'subscription', title: 'creator', badge: 'active', url: 'https://elevenlabs.io/app/subscription' }]),

  x: () => base('x', '@acmelabs', 'Recent posts', 'https://x.com/acmelabs',
    [c('followers', 'Followers', 4821, { note: '312 following' }), c('posts', 'Posts', 23), c('likes', 'Likes', 3904), c('views', 'Views', 412_300)],
    [
      ['Acme Desk is open source under Apache-2.0.', 812, 141, 66, 98_200, 6 * H],
      ['The new Home board: your GitHub, PostHog and Sentry in the same window as your agents.', 233, 31, 12, 21_400, 1.2 * D],
      ['Run history now keeps every agent run, with its diff and checks.', 1290, 288, 104, 187_000, 3 * D],
      ['Small thing we like: VibeCheck scans whatever the agent just changed before you ship it.', 98, 9, 7, 8_800, 5 * D],
    ].map(([t, l, r, rp, v, a], i) => ({ id: `${i}`, title: t as string, subtitle: `${l} likes · ${r} reposts · ${rp} replies`, value: `${((v as number) / 1000).toFixed(1)}K views`, at: iso(a as number), url: 'https://x.com/acmelabs' })),
    { series: { label: 'Engagement', format: 'count', bucket: 'day', points: days(7, () => 200 + rnd() * 900) } }),

  youtube: () => base('youtube', 'Acme Labs', 'Latest videos', 'https://studio.youtube.com',
    [c('subscribers', 'Subscribers', 2310), c('views', 'Total views', 188_400), c('videos', 'Videos', 31), c('new', 'New videos', 2, { note: '14K views so far' })],
    [
      ['Acme Desk in 4 minutes', 9812, 612, 88, 2 * D],
      ['Building a widget board with Claude Code (full session)', 4210, 301, 41, 6 * D],
      ['Why we open-sourced the desktop app', 12_840, 940, 152, 12 * D],
      ['Cheap-first routing, explained', 3105, 190, 22, 20 * D],
    ].map(([t, v, l, cm, a], i) => ({ id: `${i}`, title: t as string, subtitle: `${l} likes · ${cm} comments`, value: `${((v as number) / 1000).toFixed(1)}K views`, at: iso(a as number), url: 'https://youtube.com' })),
    { series: { label: 'Views of new videos', format: 'count', bucket: 'day', points: days(7, () => 800 + rnd() * 2000) } }),

  linkedin: () => base('linkedin', 'Acme Labs', 'Recent posts', 'https://www.linkedin.com/company/acme-labs',
    [c('followers', 'Followers', 1904), c('impressions', 'Impressions', 48_210), p('engagement', 'Engagement', 4.7), c('reactions', 'Reactions', 1340, { note: '212 comments · 88 reposts' })],
    [['The Home board: your services beside your agents.', 3 * D], ['Acme Desk is open source under Apache-2.0.', 8 * D], ['How VibeCheck reviews what an agent changed.', 15 * D]]
      .map(([t, a], i) => ({ id: `${i}`, title: t as string, at: iso(a as number), url: 'https://www.linkedin.com' })),
    { series: { label: 'Impressions', format: 'count', bucket: 'day', points: days(7, () => 3000 + rnd() * 6000) } }),

  npm: (view) => base('npm', '@acme', 'Packages', 'https://www.npmjs.com/org/acme', [c('downloads', 'Downloads', view ? 9120 : 41_830), c('packages', 'Packages', view ? 1 : 3)],
    [['@acme/desk', '28,410'], ['@acme/cli', '9,120'], ['@acme/themes', '4,300']].filter(([t]) => !view || t === view).map(([t, v]) => ({ id: t!, title: t!, value: v!, url: `https://www.npmjs.com/package/${t}` })),
    { views: ['@acme/desk', '@acme/cli', '@acme/themes'].map((v) => ({ value: v, label: v })), view, series: { label: 'Downloads', format: 'count', bucket: 'day', points: days(30, (i) => 900 + i * 24 + rnd() * 500) } }),
  pypi: () => base('pypi', null, 'Packages', 'https://pypi.org/manage/projects/', [c('downloads', 'Downloads', 6240), c('packages', 'Packages', 1)], [{ id: 'acme-sdk', title: 'acme-sdk', value: '6,240' }],
    { views: [{ value: 'acme-sdk', label: 'acme-sdk' }], series: { label: 'Downloads', format: 'count', bucket: 'day', points: days(30, () => 150 + rnd() * 120) } }),
  openvsx: () => base('openvsx', 'acme', 'Extensions', 'https://open-vsx.org/namespace/acme', [c('total', 'Downloads', 12_480, { note: 'since launch' }), c('extensions', 'Extensions', 1), c('rating', 'Rating', 4.8)], [{ id: 'acme-desk', title: 'Acme Desk', value: '12,480' }],
    { views: [{ value: 'acme-desk', label: 'Acme Desk' }] }),
  vsmarketplace: () => base('vsmarketplace', 'acme', 'Extensions', 'https://marketplace.visualstudio.com/manage/publishers/acme', [c('total', 'Installs', 38_910, { note: 'since launch' }), c('extensions', 'Extensions', 1), c('rating', 'Rating', 4.6)], [{ id: 'acme-desk', title: 'Acme Desk', value: '38,910' }],
    { views: [{ value: 'acme-desk', label: 'Acme Desk' }] }),
  gsc: () => base('gsc', 'acme.app', 'Top searches', 'https://search.google.com/search-console', [c('clicks', 'Clicks', 3120), c('impressions', 'Impressions', 88_400), p('ctr', 'Click rate', 3.5), c('position', 'Average place', 11.2)],
    [['acme desk', '1,204'], ['agent workspace mac', '388'], ['run coding agents locally', '201']].map(([t, v]) => ({ id: t!, title: t!, value: v! })),
    { views: [{ value: 'sc-domain:acme.app', label: 'acme.app' }], view: 'sc-domain:acme.app', series: { label: 'Clicks', format: 'count', bucket: 'day', points: days(30, (i) => 70 + i + rnd() * 40) } }),
  pulse: (view) => {
    const line = (label: string, format: 'count' | 'money', top: number): FeedSeries => ({ label, format, bucket: 'day', ...(format === 'money' ? { currency: 'USD' } : {}), points: days(30, (i) => top * (0.5 + i / 60 + rnd() * 0.3)) });
    const app = (id: string, name: string, views: number, cli: number, desktop: number, subscriptions: number, revenue: number) => ({ id, name, site: `${id}.example.com`, views, visitors: Math.round(views / 3), cli, mcp: Math.round(cli / 4), desktop, subscriptions, mrr: subscriptions * 20, revenue });
    const all = [app('desk', 'Acme Desk', 18_420, 9120, 1204, 42, 1260), app('atlas', 'Atlas', 7210, 4300, 0, 11, 340), app('docs', 'Docs', 5132, 0, 0, 0, 0)];
    const views = line('Page views', 'count', 1400);
    return base('pulse', 'pulse.acme.app', 'Apps', 'https://pulse.acme.app/', [m('revenue', 'Revenue', 1600), m('mrr', 'Monthly recurring', 1060), c('views', 'Page views', 30_762), c('visitors', 'Visitors', 10_254), c('downloads', 'Downloads', 17_979), c('subscriptions', 'Subscribers', 53)], [], {
      series: views, views: all.map((a) => ({ value: a.id, label: a.name })), view,
      pulse: {
        series: { views, downloads: line('Downloads', 'count', 800), revenue: line('Revenue', 'money', 90) }, apps: all,
        sales: [['Desk Pro', 'Acme Desk', '$20.00', 2 * H], ['Atlas Team', 'Atlas', '$60.00', 9 * H], ['Desk Pro', 'Acme Desk', '$20.00', D]].map(([t, s, v, ago], i) => ({ id: `s${i}`, title: t as string, subtitle: s as string, value: v as string, at: iso(ago as number) })),
        downloads: [['Desk-2.1.0-arm64.dmg', 'Acme Desk · macOS', H], ['Desk-2.1.0-setup.exe', 'Acme Desk · Windows', 3 * H]].map(([t, s, ago], i) => ({ id: `d${i}`, title: t as string, subtitle: s as string, at: iso(ago as number) })),
        detail: view ? [{ title: 'Top pages', items: [{ id: '/', title: '/', value: '9,204' }, { id: '/pricing', title: '/pricing', value: '2,110' }] }, { title: 'Came from', items: [{ id: 'g', title: 'google.com', value: '1,840' }] }] : [],
      },
    });
  },
  bing: () => base('bing', 'acme.app', 'Top searches', 'https://www.bing.com/webmasters/home', [c('clicks', 'Clicks', 240), c('impressions', 'Impressions', 9_100), p('ctr', 'Click rate', 2.6), c('indexed', 'Pages indexed', 64)],
    [['acme desk', '88'], ['coding agent app', '31']].map(([t, v]) => ({ id: t!, title: t!, value: v! })),
    { views: [{ value: 'https://acme.app/', label: 'acme.app' }], view: 'https://acme.app/', series: { label: 'Clicks', format: 'count', bucket: 'day', points: days(30, () => 5 + rnd() * 8) } }),
};

/** A widget's sample read, or null for a feed without a widget (it reads its account as usual). */
export function seedFeed(id: FeedId, options: FeedOptions): FeedData | null {
  const make = SEEDS[id];
  return make ? { ...make(options.view), sample: true } : null;
}
