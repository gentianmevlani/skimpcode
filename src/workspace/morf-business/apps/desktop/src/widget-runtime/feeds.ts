/**
 * The connected tools' widgets (PostHog, Stripe, Twilio, Slack channels, …) as capabilities (owner, 2026-11-11: "Open or
 * update the analytics widget with actual connected project data. Show the selected project, metrics, and date range. Use
 * saved context where available. Follow-up requests should modify the same widget.").
 *
 * The widget's own settings and Morf write the same saved options (lib/feed-widget-options), and the result Morf reports
 * is read from the provider through the same bridge the widget reads: "connected" is never assumed.
 */
import { FEED_FILTERS, FEED_RANGES, WIDGET_FEED_IDS, type FeedId, type FeedRange, type FeedResult } from '../../shared/integration-feeds';
import { getIntegration } from '../../shared/integrations';
import { baseWidgetId, FEED_INSTANCE, feedInstanceId, feedWidgetId } from '../desktop-canvas/home-widget-ids';
import { feedsBridge } from '../lib/feeds-client';
import { loadWidgetOptions, saveWidgetOptions, type FeedWidgetOptions } from '../lib/feed-widget-options';
import { catalogEntry } from './catalog';
import { noteSelection } from './context';
import { fields, oneOf, register, type ActionResult, type Operation, type WidgetCapability } from './registry';
import { setContext } from './runtime';

const RANGE_WORDS: Readonly<Record<FeedRange, string>> = { '24h': 'the last 24 hours', '7d': 'the last 7 days', '30d': 'the last 30 days' };

/** A date range said in words, or null. */
export function rangeOf(text: string): FeedRange | null {
  const t = text.toLowerCase();
  if (/\b(?:today|24 ?h(?:ours?)?|last day|past day|yesterday)\b/.test(t)) return '24h';
  if (/\b(?:month|30 ?d(?:ays?)?|four weeks)\b/.test(t)) return '30d';
  if (/\b(?:week|7 ?d(?:ays?)?|seven days)\b/.test(t)) return '7d';
  return null;
}

/** Other words people use for a tool's numbers. */
const ALSO: Partial<Record<FeedId, RegExp>> = {
  posthog: /\b(?:post ?hog|(?:website|site|web) (?:traffic|visitors|numbers|analytics)|page ?views|unique visitors|analytics)\b/i,
  stripe: /\b(?:stripe|mrr|online payments)\b/i,
  twilio: /\b(?:twilio|text messages|sms)\b/i,
};

const figure = (value: number | null, format: string, currency?: string): string => {
  if (value === null) return '—';
  if (format === 'money') return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency ?? 'USD', maximumFractionDigits: 0 }).format(value);
  if (format === 'percent') return `${Math.round(value)}%`;
  return new Intl.NumberFormat('en-US').format(value);
};

/** What a tool's numbers are, in the owner's words: "your analytics", "your payments". */
const FEED_WHAT: Partial<Record<FeedId, string>> = {
  posthog: 'analytics', google: 'analytics', stripe: 'payments', twilio: 'text messages', sentry: 'errors', resend: 'emails',
  vercel: 'deployments', github: 'repositories', linear: 'issues', slack: 'channels', supabase: 'projects', neon: 'databases', cloudflare: 'domains',
};
export const feedWhat = (id: FeedId): string => FEED_WHAT[id] ?? `${getIntegration(id).name.replace(/\s*\(.*\)$/, '')} numbers`;

/**
 * What the provider answered, said plainly: the account, the range, and the first figures; or why not, in words that
 * fit wherever it is said (the place to connect opens by itself when a connection is what's missing). The provider's own
 * text is used only when it is the only explanation there is.
 */
export function sayFeed(name: string, range: FeedRange, result: FeedResult, project?: string): ActionResult {
  if (!result.ok) {
    const what = feedWhat(result.id);
    if (result.reason === 'disconnected') return { ok: false, needs: 'connection', say: `${name} isn't connected yet. Connect it to see your ${what}.` };
    if (result.reason === 'auth') return { ok: false, needs: 'connection', say: `${name} turned down the saved key. Reconnect it to see your ${what}.` };
    if (result.reason === 'scope') return { ok: false, needs: 'connection', say: `${name}'s key can't read this. Reconnect it with read access to see your ${what}.` };
    if (result.reason === 'rate') return { ok: false, say: `${name} is busy right now. Try again in a minute.` };
    if (result.reason === 'network') return { ok: false, say: `I couldn't reach ${name}. Check your internet connection and try again.` };
    return { ok: false, say: `${name} didn't answer: ${result.message}` };
  }
  const figures = result.metrics.slice(0, 2).map((m) => `${m.label} ${figure(m.value, m.format, m.currency)}`).join(', ');
  const account = result.account ? ` (${result.account})` : '';
  return { ok: true, say: `${name}${account}${project ? `, ${project}` : ''}, ${RANGE_WORDS[range]}${figures ? `: ${figures}` : ''}.` };
}

/** "for the marketing site", "project Acme Web": the project asked for, in the owner's words. */
export function projectOf(text: string): string | null {
  const m = /\b(?:for|on|in)\s+(?:the\s+|my\s+)?(?:project\s+)?["“]?([A-Za-z0-9][\w .'-]{1,40}?)["”]?(?:\s+(?:project|site|app|dashboard))?\s*(?:$|[,.?!]|\b(?:for|over|in|this|last|today)\b)/i.exec(text)
    ?? /\bproject\s+["“]?([A-Za-z0-9][\w .'-]{1,40}?)["”]?\s*(?:$|[,.?!])/i.exec(text);
  const name = m?.[1]?.trim();
  if (!name || /^(?:posthog|stripe|twilio|slack|the|my|it|that|today|this week|the week|the month|week|month|analytics)$/i.test(name)) return null;
  return name;
}

/** Asked for another card next to the one there (not instead of it). */
const SEPARATE = /\b(?:another|a second|second|separate|new|also|side by side|next to|compare)\b/i;

/** The views (PostHog's `Project · Dashboard`) whose project matches what was said. */
export function viewsFor(project: string, views: readonly { value: string; label: string }[]): { value: string; label: string }[] {
  const want = project.toLowerCase();
  const exact = views.filter((v) => v.label.split(' · ')[0]!.toLowerCase() === want);
  return exact.length ? exact : views.filter((v) => v.value !== 'events' && v.label.toLowerCase().includes(want));
}

type FeedInput = { readonly range: FeedRange | null; readonly project: string | null; readonly instance: string | null };

function feedCapability(id: FeedId): WidgetCapability {
  const name = getIntegration(id).name;
  const named = new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, ' ?')}\\b`, 'i');
  const capId = `feed:${id}`;
  const base = feedWidgetId(id);
  const cardOf = (instance: string | null) => (instance ? feedInstanceId(id, instance) : base);
  const instanceOf = (widgetId: string) => FEED_INSTANCE.exec(widgetId)?.[2] ?? null;
  const owns = (widgetId: string) => baseWidgetId(widgetId) === base;
  /**
   * What a read for this card is for: the project (view), the filter and the range. A change to any of them by hand
   * means a read already on its way for the old one is not applied (runtime.ts `setContext`); the account is added on
   * a change of account (connections/manager.ts).
   */
  const contextOf = (widgetId: string) => {
    const o = loadWidgetOptions(id, instanceOf(widgetId));
    return { view: o.view, filter: o.filter, range: o.range };
  };
  const input = fields<FeedInput>({
    range: oneOf('date range', FEED_RANGES, { optional: true }),
    project: (v) => (v === undefined || v === null ? { ok: true, value: null } : typeof v === 'string' && v.length <= 60 ? { ok: true, value: v } : { ok: false, say: "That isn't a project name." }),
    instance: (v) => (v === undefined || v === null ? { ok: true, value: null } : typeof v === 'string' && /^[a-z0-9-]{1,24}$/.test(v) ? { ok: true, value: v } : { ok: false, say: "That isn't a card." }),
  });

  /** Reads the provider for one card, with its options, as the card itself reads it. */
  async function read(instance: string | null, op: Operation, change: Partial<FeedWidgetOptions>, project: string | null): Promise<ActionResult> {
    const bridge = feedsBridge();
    if (!bridge) return { ok: false, needs: 'connection', say: `${name} can't be read here.` };
    const widgetId = cardOf(instance);
    let options = loadWidgetOptions(id, instance);
    const set = (next: FeedWidgetOptions) => {
      if (!op.alive()) return false;
      // The same saved options the widget's own settings write: the card follows, and its context is now this one.
      saveWidgetOptions(id, next, instance);
      // Morf's own switch: this operation stays the card's (only a switch by someone else leaves it stale).
      setContext(widgetId, { view: next.view, filter: next.filter, range: next.range }, op);
      options = next;
      return true;
    };
    if (Object.keys(change).some((k) => options[k as keyof FeedWidgetOptions] !== change[k as keyof FeedWidgetOptions])) set({ ...options, ...change });
    try {
      op.progress(`Reading ${name}…`);
      let result = await bridge.read(id, { range: options.range, filter: options.filter, view: options.view }, false);
      if (!op.alive()) return { ok: false, status: op.cancelled ? 'cancelled' : 'stale', say: op.cancelled ? 'Stopped.' : `The ${name} card changed or was closed before ${name} answered, so I left it as you have it.` };
      // A project asked for by name is found among the ones the account really has, never guessed.
      if (project && result.ok) {
        const views = result.views ?? [];
        const found = viewsFor(project, views);
        const projects = [...new Set(views.filter((v) => v.value !== 'events').map((v) => v.label.split(' · ')[0]!))];
        if (found.length === 0) return { ok: false, needs: 'answer', say: projects.length ? `${name} has no project called ${project}. It has ${list(projects)}. Which one?` : `${name} has no projects to choose from on this account.` };
        const distinct = [...new Set(found.map((v) => v.label.split(' · ')[0]!))];
        if (distinct.length > 1) return { ok: false, needs: 'answer', say: `Which ${name} project: ${list(distinct)}?` };
        const view = found[0]!.value;
        if (view !== options.view) {
          if (!set({ ...options, view })) return { ok: false, status: 'stale', say: `The ${name} card changed or was closed, so I left it as you have it.` };
          result = await bridge.read(id, { range: options.range, filter: options.filter, view }, false);
          if (!op.alive()) return { ok: false, status: op.cancelled ? 'cancelled' : 'stale', say: `The ${name} card changed or was closed before ${name} answered, so I left it as you have it.` };
        }
      }
      const label = result.ok ? result.views?.find((v) => v.value === result.view)?.label.split(' · ')[0] : undefined;
      if (label) {
        seenProject.set(widgetId, label);
        // The project on the card is what "this project" means next.
        noteSelection(widgetId, { kind: 'project', id: options.view, label });
      }
      // The figures go with the line, so "that summary" later is these figures and where they came from.
      return { ...sayFeed(name, options.range, result, label), data: result };
    } catch {
      return { ok: false, say: `${name} didn't answer. Try again in a moment.` };
    }
  }

  return {
    id: capId,
    title: name,
    shows: `Live ${name} figures for a date range${id === 'posthog' ? ' and project' : ''}, read with the account you connected.`,
    actions: {
      open: { describe: 'Show the widget with its saved range and project.', input },
      setRange: { describe: `Change the date range (${FEED_RANGES.join(', ')}).`, input },
      ...(id === 'posthog' ? { setProject: { describe: 'Switch to one of the account\'s projects, by name.', input } } : {}),
      refresh: { describe: 'Read the provider again.', input },
    },
    editable: ['range', 'filter', 'view', 'shown parts', 'refresh interval'],
    needs: [id],
    succeeds: 'The provider answered for the account, project and range shown.',
    lifecycle: {
      opens: 'Its card reads the provider with the saved options; a second card can show another project.',
      updates: 'Range and project changes, by hand in its settings or by SkimpCode, save the same options and the card reads again.',
      resumes: 'Options are kept on this Mac per card; after a relaunch each card reads its own again.',
      closes: 'Closing a card keeps its options; a read still on its way is not applied to it.',
    },
    coverage: id === 'posthog' ? 'full' : 'partial',
    missing: id === 'posthog' ? [] : ['Hide or show single metrics, rows and chart style by voice (the card settings do it)', ...(FEED_FILTERS[id] ? [`Set the ${FEED_FILTERS[id]!.label.toLowerCase()} filter by voice`] : [])],
    owns,
    contextOf,
    state: () => loadWidgetOptions(id),
    hear(said, ctx) {
      // "Open my analytics workspace" names a workspace, not this tool's numbers (widget-runtime/workspace.ts takes it).
      if (/\bworkspaces?\b/i.test(said)) return null;
      const range = rangeOf(said);
      // Its name, its other words, or the words the picker's catalog gives it (catalog.ts: one list for both).
      const asked = named.test(said) || Boolean(ALSO[id]?.test(said)) || Boolean(catalogEntry(base)?.words?.test(said.toLowerCase()));
      // "the X website" is the site's own card, not this tool's numbers.
      if (asked && !ALSO[id]?.test(said) && /\b(?:website|site|web page|issues page|trending page)\b/i.test(said)) return null;
      const project = id === 'posthog' ? projectOf(said) : null;
      const open = ctx.open.filter(owns);
      // The card of this tool the owner is on (clicked last, or worked last by Morf): "this" and "it" are on it.
      const focused = ctx.focused && open.includes(ctx.focused) ? ctx.focused : null;
      const pointed = focused !== null && /\b(?:this|it|that|these)\b/i.test(said);
      // "make it the last month", "switch it to the marketing site" right after, or about the card in focus: the same widget.
      const followUp = (ctx.last === capId || pointed) && (range !== null || project !== null || /\b(?:refresh|reload|again|update it)\b/i.test(said)) && !/\b(?:invoice|message)\b/i.test(said);
      if (!asked && !followUp) return null;
      // Slack by name with a message to send belongs to the composer, not the channel list.
      if (id === 'slack' && /\b(?:message|tell|dm|send|ping)\b/i.test(said)) return null;
      // Two cards of this tool, neither in focus, and the words name no project: which one is a question, not a guess.
      if (!focused && !project && open.length > 1 && (range !== null || followUp)) {
        const choices = open.map((w, i) => ({ widgetId: w, label: ctx.context?.selections[w]?.label ?? seenProject.get(w) ?? `card ${i + 1}` }));
        if (new Set(choices.map((c) => c.label.toLowerCase())).size === choices.length) return { question: `Which ${name}: ${list(choices.map((c) => c.label))}?`, choices };
      }
      // Which card: one showing that project already; a new one when asked for alongside; else the one in hand.
      let instance: string | null = focused ? instanceOf(focused) : open.length ? instanceOf(open[open.length - 1]!) : null;
      if (project) {
        const showing = open.find((w) => contextOf(w).view && viewsLabelHas(w, project));
        if (showing) instance = instanceOf(showing);
        else if (open.length && SEPARATE.test(said)) instance = nextInstance(open.map(instanceOf));
      }
      const action = project ? 'setProject' : range ? 'setRange' : followUp ? 'refresh' : 'open';
      return { widgetId: cardOf(instance), say: `${name}.`, action, input: { range, project, instance } };
    },
    perform(action, raw, op) {
      const { range, project, instance } = raw as FeedInput;
      return read(instance, op, range ? { range } : {}, action === 'setProject' ? project : null);
    },
  };

  /** The project last seen on a card, remembered from the reads it made. */
  function viewsLabelHas(widgetId: string, project: string): boolean {
    return (seenProject.get(widgetId) ?? '').toLowerCase() === project.toLowerCase();
  }
}

/** The project each feed card last showed, so a request for it reuses that card. */
export const seenProject = new Map<string, string>();
const nextInstance = (taken: readonly (string | null)[]): string => { let n = 2; while (taken.includes(String(n))) n += 1; return String(n); };
const list = (names: readonly string[]): string => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`);

export const feedCapabilities: readonly WidgetCapability[] = WIDGET_FEED_IDS.map(feedCapability);
for (const capability of feedCapabilities) register(capability);
