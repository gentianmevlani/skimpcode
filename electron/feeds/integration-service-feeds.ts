/** Current-resource widgets. Read-only provider calls; only selected summary fields leave main. */
import {
  feedLinkAllowed,
  type FeedData,
  type FeedId,
  type FeedItem,
  type FeedMetric,
} from "../../shared/feeds/integration-feeds.js";
import { getIntegration } from "../../shared/feeds/integrations.js";
import { buildTestRequest } from "./integration-test.js";
import { cloudflareTraffic } from "./growth-feeds.js";
import type { FeedContext } from "./integration-feeds.js";

export const SERVICE_FEED_IDS = [
  "github",
  "linear",
  "slack",
  "supabase",
  "neon",
  "google",
  "cloudflare",
  "composio",
  "e2b",
  "deepgram",
  "elevenlabs",
  "openrouter",
  "openai",
  "anthropic",
  "cerebras",
  "gemini",
  "together",
] as const satisfies readonly FeedId[];
export type ServiceFeedId = (typeof SERVICE_FEED_IDS)[number];
export const isServiceFeedId = (id: FeedId): id is ServiceFeedId =>
  (SERVICE_FEED_IDS as readonly string[]).includes(id);

export class ServiceFeedError extends Error {
  constructor(
    readonly status: number,
    readonly host: string,
  ) {
    super(`HTTP ${status}`);
  }
}

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
const str = (v: unknown): string =>
  typeof v === "string" ? v.slice(0, 240) : "";
const number = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;
const list = (v: unknown): Record<string, unknown>[] => {
  if (!Array.isArray(v)) throw new ServiceFeedError(502, "provider");
  return v.map(obj);
};
const count = (
  key: string,
  label: string,
  value: number | null,
  note?: string,
): FeedMetric => ({
  key,
  label,
  value,
  format: "count",
  ...(note ? { note } : {}),
});
const money = (
  key: string,
  label: string,
  value: number | null,
): FeedMetric => ({ key, label, value, format: "money", currency: "USD" });
const iso = (v: unknown): string | undefined =>
  typeof v === "string" && Number.isFinite(Date.parse(v))
    ? new Date(v).toISOString()
    : undefined;
const path = (v: unknown): string => encodeURIComponent(str(v));

/** Auth comes from the existing provider contract. Overrides below are constant, read-only endpoints. */
async function request(
  id: ServiceFeedId,
  ctx: FeedContext,
  url?: string,
  query?: string,
): Promise<unknown> {
  let req: ReturnType<typeof buildTestRequest>;
  try {
    req = buildTestRequest(getIntegration(id), ctx.values);
  } catch {
    throw new ServiceFeedError(401, "vault");
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await ctx.fetch(url ?? req.url, {
      method: query ? "POST" : req.method,
      headers: {
        ...req.headers,
        ...(query ? { "content-type": "application/json" } : {}),
      },
      ...(query
        ? { body: JSON.stringify({ query }) }
        : req.body
          ? { body: req.body }
          : {}),
      signal: controller.signal,
    });
    if (!res.ok) throw new ServiceFeedError(res.status, "provider");
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function snapshot(
  id: ServiceFeedId,
  ctx: FeedContext,
  dashboardUrl: string,
  itemsLabel: string,
  metrics: readonly FeedMetric[],
  items: readonly FeedItem[],
  extra: Partial<Pick<FeedData, "account" | "partial" | "series">> = {},
): FeedData {
  return {
    ok: true,
    id,
    fetchedAt: new Date(ctx.now).toISOString(),
    account: null,
    dashboardUrl,
    itemsLabel,
    metrics,
    series: null,
    items: items
      .slice(0, 25)
      .map((item) => ({
        ...item,
        url: item.url && feedLinkAllowed(id, item.url) ? item.url : undefined,
      })),
    ...extra,
  };
}

/** The viewer's contribution calendar (the last year, one point a day), or nothing when the token cannot read it. */
async function githubCalendar(
  ctx: FeedContext,
): Promise<Partial<Pick<FeedData, "account" | "series">>> {
  try {
    const viewer = obj(
      obj(
        obj(
          await request(
            "github",
            ctx,
            "https://api.github.com/graphql",
            "{ viewer { login contributionsCollection { contributionCalendar { weeks { contributionDays { date contributionCount } } } } } }",
          ),
        ).data,
      ).viewer,
    );
    const days = list(
      obj(obj(viewer.contributionsCollection).contributionCalendar).weeks,
    ).flatMap((w) => list(w.contributionDays));
    const points = days
      .map((d) => ({
        t: Date.parse(`${str(d.date)}T00:00:00Z`),
        v: number(d.contributionCount) ?? 0,
      }))
      .filter((p) => Number.isFinite(p.t));
    return {
      ...(str(viewer.login) ? { account: str(viewer.login) } : {}),
      ...(points.length
        ? {
            series: {
              label: "Contributions",
              format: "count" as const,
              bucket: "day" as const,
              points,
            },
          }
        : {}),
    };
  } catch {
    return {};
  }
}

export async function readServiceFeed(
  id: ServiceFeedId,
  ctx: FeedContext,
): Promise<FeedData> {
  switch (id) {
    case "github": {
      const [reposBody, calendar] = await Promise.all([
        request(
          id,
          ctx,
          "https://api.github.com/user/repos?sort=pushed&per_page=100",
        ),
        githubCalendar(ctx),
      ]);
      const repos = list(reposBody);
      return snapshot(
        id,
        ctx,
        "https://github.com/dashboard",
        "Recently pushed repositories",
        [
          count(
            "repos",
            "Repositories",
            repos.length,
            "Up to 100 recently pushed",
          ),
          count(
            "issues",
            "Open issues & PRs",
            repos.every((r) => number(r.open_issues_count) !== null)
              ? repos.reduce(
                  (n, r) => n + (number(r.open_issues_count) ?? 0),
                  0,
                )
              : null,
          ),
          count(
            "private",
            "Private",
            repos.filter((r) => r.private === true).length,
          ),
        ],
        repos.map((r) => ({
          id: str(r.full_name),
          title: str(r.full_name),
          subtitle: str(r.description),
          badge: r.private === true ? "private" : "public",
          value: str(r.language),
          at: iso(r.pushed_at),
          url: str(r.html_url),
        })),
        {
          ...calendar,
          ...(repos.length === 100
            ? {
                partial:
                  "Showing the 100 most recently pushed repositories; counts apply to those repositories.",
              }
            : {}),
        },
      );
    }
    case "linear": {
      const body = obj(
        await request(
          id,
          ctx,
          undefined,
          "{ viewer { name assignedIssues(first: 50, orderBy: updatedAt) { nodes { id identifier title url priority updatedAt state { name type } } pageInfo { hasNextPage } } } }",
        ),
      );
      if (body.errors) throw new ServiceFeedError(403, "provider");
      const viewer = obj(obj(body.data).viewer);
      const connection = obj(viewer.assignedIssues);
      const issues = list(connection.nodes);
      const active = issues.filter(
        (i) => !["completed", "canceled"].includes(str(obj(i.state).type)),
      );
      return snapshot(
        id,
        ctx,
        "https://linear.app",
        "Your assigned issues",
        [
          count(
            "active",
            "Open assigned",
            active.length,
            "Within the latest 50 assigned issues",
          ),
          count(
            "progress",
            "In progress",
            active.filter((i) => obj(i.state).type === "started").length,
          ),
          count(
            "urgent",
            "Urgent",
            active.filter((i) => i.priority === 1).length,
          ),
        ],
        active.map((i) => ({
          id: str(i.id),
          title: `${str(i.identifier)} ${str(i.title)}`,
          badge: str(obj(i.state).name),
          at: iso(i.updatedAt),
          url: str(i.url),
          tone: i.priority === 1 ? "warn" : "neutral",
        })),
        {
          account: str(viewer.name) || null,
          ...(obj(connection.pageInfo).hasNextPage
            ? { partial: "Only the latest 50 assigned issues are included." }
            : {}),
        },
      );
    }
    case "slack": {
      const [auth, channelsBody] = await Promise.all([
        request(id, ctx),
        request(
          id,
          ctx,
          "https://slack.com/api/conversations.list?exclude_archived=true&types=public_channel&limit=100",
        ),
      ]);
      const identity = obj(auth),
        body = obj(channelsBody);
      if (identity.ok !== true || body.ok !== true) {
        const error = identity.ok !== true ? identity.error : body.error;
        const status =
          error === "ratelimited"
            ? 429
            : ["invalid_auth", "token_revoked", "account_inactive"].includes(
                  str(error),
                )
              ? 401
              : 403;
        throw new ServiceFeedError(status, "provider");
      }
      const channels = list(body.channels);
      return snapshot(
        id,
        ctx,
        "https://app.slack.com",
        "Public channels",
        [
          count(
            "channels",
            "Channels",
            channels.length,
            "First page of public channels",
          ),
          count(
            "joined",
            "Joined",
            channels.filter((c) => c.is_member === true).length,
          ),
        ],
        channels.map((c) => ({
          id: str(c.id),
          title: `#${str(c.name)}`,
          subtitle: str(obj(c.topic).value) || str(obj(c.purpose).value),
          value:
            number(c.num_members) === null
              ? undefined
              : `${c.num_members} members`,
          url: str(identity.team_id)
            ? `https://app.slack.com/client/${path(identity.team_id)}/${path(c.id)}`
            : undefined,
        })),
        {
          account: str(identity.team) || null,
          ...(str(obj(body.response_metadata).next_cursor)
            ? {
                partial:
                  "Showing the first page of public channels. Private channels and messages are not read.",
              }
            : {}),
        },
      );
    }
    case "supabase": {
      const projects = list(await request(id, ctx));
      return snapshot(
        id,
        ctx,
        "https://supabase.com/dashboard",
        "Database projects",
        [
          count("projects", "Projects", projects.length),
          count(
            "healthy",
            "Healthy",
            projects.filter((p) => p.status === "ACTIVE_HEALTHY").length,
          ),
          count(
            "paused",
            "Inactive",
            projects.filter((p) => p.status === "INACTIVE").length,
          ),
        ],
        projects.map((p) => ({
          id: str(p.id),
          title: str(p.name),
          subtitle: str(p.region),
          badge: str(p.status).toLowerCase().replaceAll("_", " "),
          tone: p.status === "ACTIVE_HEALTHY" ? "good" : "warn",
          url: `https://supabase.com/dashboard/project/${path(p.ref || p.id)}`,
        })),
      );
    }
    case "neon": {
      const body = obj(
        await request(
          id,
          ctx,
          "https://console.neon.tech/api/v2/projects?limit=100",
        ),
      );
      const projects = list(body.projects);
      return snapshot(
        id,
        ctx,
        "https://console.neon.tech",
        "Postgres projects",
        [count("projects", "Projects", projects.length, "Up to 100 projects")],
        projects.map((p) => ({
          id: str(p.id),
          title: str(p.name),
          subtitle: str(p.region_id),
          at: iso(p.updated_at),
          url: `https://console.neon.tech/app/projects/${path(p.id)}`,
        })),
        {
          ...(obj(body.pagination).cursor ||
          (Array.isArray(body.unavailable) && body.unavailable.length)
            ? {
                partial:
                  "This response is incomplete; counts apply only to returned projects.",
              }
            : {}),
        },
      );
    }
    case "google": {
      const body = obj(
        await request(
          id,
          ctx,
          "https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=200",
        ),
      );
      // Google omits repeated fields for an empty collection.
      const accounts = list(body.accountSummaries ?? []);
      const properties: Record<string, unknown>[] = accounts.flatMap((a) =>
        list(a.propertySummaries ?? []).map((p) => ({
          ...p,
          accountName: str(a.displayName),
        })),
      );
      return snapshot(
        id,
        ctx,
        "https://analytics.google.com",
        "Analytics properties",
        [
          count("accounts", "Accounts", accounts.length),
          count("properties", "Properties", properties.length),
        ],
        properties.map((p) => ({
          id: str(p.property),
          title: str(p.displayName),
          subtitle: str(p.accountName),
          url: `https://analytics.google.com/analytics/web/#/p${str(p.property).replace(/^properties\//, "")}`,
        })),
        {
          ...(body.nextPageToken
            ? {
                partial:
                  "Showing the first 200 account summaries. Counts apply to this page.",
              }
            : {}),
        },
      );
    }
    case "cloudflare": {
      const body = obj(
        await request(
          id,
          ctx,
          "https://api.cloudflare.com/client/v4/zones?per_page=50",
        ),
      );
      if (body.success !== true) throw new ServiceFeedError(403, "provider");
      const zones = list(body.result);
      const shown = zones.filter((z) => !ctx.options.view || z.id === ctx.options.view);
      const traffic = await cloudflareTraffic(ctx, shown.filter((z) => z.status === "active").map((z) => str(z.id)));
      return {
        ...snapshot(
          id,
          ctx,
          "https://dash.cloudflare.com",
          "Domains",
          traffic
            ? [
                count("visitors", "Visitors", traffic.visitors.reduce((a, p) => a + p.v, 0), "each day’s, added up"),
                count("pageviews", "Page views", traffic.pageViews),
                count("requests", "Requests", traffic.requests),
                count("threats", "Threats blocked", traffic.threats),
              ]
            : [
                count("zones", "Domains", shown.length),
                count("active", "Active", shown.filter((z) => z.status === "active").length),
                count("paused", "Paused", shown.filter((z) => z.paused === true).length),
              ],
          shown.map((z) => ({
            id: str(z.id),
            title: str(z.name),
            subtitle: str(obj(z.account).name),
            badge: z.paused === true ? "paused" : str(z.status),
            tone: z.paused === true ? "warn" : z.status === "active" ? "good" : "neutral",
            url: `https://dash.cloudflare.com/${path(obj(z.account).id)}/${path(z.name)}`,
          })),
          {
            ...(traffic
              ? {}
              : { partial: "Add Analytics:Read to the token to see visitors and requests." }),
          },
        ),
        series: traffic ? { label: "Visitors", format: "count", bucket: "day", points: traffic.visitors } : null,
        views: zones.map((z) => ({ value: str(z.id), label: str(z.name) })),
        view: ctx.options.view,
      };
    }
    case "composio": {
      const body = obj(await request(id, ctx));
      const total = number(body.total_items);
      return snapshot(
        id,
        ctx,
        "https://platform.composio.dev",
        "Tool catalogue",
        [count("tools", "Tools available", total, "Catalogue returned by the provider")],
        [],
        { partial: "Tool catalogue only. Connected accounts are not read here." },
      );
    }
    case "e2b": {
      const sandboxes = list(await request(id, ctx));
      return snapshot(
        id,
        ctx,
        "https://e2b.dev/dashboard",
        "Running sandboxes",
        [count("running", "Running sandboxes", sandboxes.length, "Sandboxes cost money while they run")],
        sandboxes.map((b) => ({
          id: str(b.sandboxID),
          title: str(b.alias) || str(b.templateID) || str(b.sandboxID),
          subtitle: str(b.sandboxID),
          ...(iso(b.startedAt) ? { at: iso(b.startedAt) } : {}),
          badge: "running",
          tone: "warn" as const,
          url: "https://e2b.dev/dashboard",
        })),
      );
    }
    case "deepgram": {
      const body = obj(await request(id, ctx));
      const projects = list(body.projects ?? []);
      return snapshot(
        id,
        ctx,
        "https://console.deepgram.com",
        "Speech projects",
        [count("projects", "Projects", projects.length)],
        projects.map((p) => ({
          id: str(p.project_id),
          title: str(p.name),
          subtitle: str(p.project_id),
          url: "https://console.deepgram.com",
        })),
      );
    }
    case "elevenlabs": {
      const body = obj(await request(id, ctx));
      const sub = obj(body.subscription);
      if (!body.subscription) throw new ServiceFeedError(502, "provider");
      const used = number(sub.character_count),
        limit = number(sub.character_limit);
      return snapshot(
        id,
        ctx,
        "https://elevenlabs.io/app/subscription",
        "Voice subscription",
        [
          count(
            "used",
            "Credits used",
            used,
            "Current provider billing period",
          ),
          count("limit", "Allowance", limit),
          count(
            "remaining",
            "Remaining",
            used !== null && limit !== null ? Math.max(0, limit - used) : null,
          ),
          count("voices", "Voice slots used", number(sub.voice_slots_used)),
        ],
        [
          {
            id: "subscription",
            title: str(sub.tier) || "Voice plan",
            badge: str(sub.status),
            url: "https://elevenlabs.io/app/subscription",
          },
        ],
        { account: str(sub.tier) || null },
      );
    }
    case "openrouter": {
      const body = obj(await request(id, ctx));
      if (!body.data) throw new ServiceFeedError(502, "provider");
      const data = obj(body.data);
      return snapshot(
        id,
        ctx,
        "https://openrouter.ai/activity",
        "API key allowance",
        [
          money("usage", "Key spend", number(data.usage)),
          money(
            "remaining",
            "Key allowance left",
            number(data.limit_remaining),
          ),
          money("daily", "Today", number(data.usage_daily)),
          money("monthly", "This month", number(data.usage_monthly)),
        ],
        [],
        {
          partial:
            data.limit === null
              ? "This key has no spending limit. Account credit balance is not included here."
              : "Allowance is the key’s spending limit, not the account’s credit balance.",
        },
      );
    }
    default: {
      const body = await request(id, ctx);
      const raw = Array.isArray(body)
        ? body
        : id === "gemini"
          ? obj(body).models
          : obj(body).data;
      const models = list(raw ?? (id === "gemini" ? [] : undefined));
      const dashboardUrl = {
        openai: "https://platform.openai.com",
        anthropic: "https://console.anthropic.com",
        cerebras: "https://cloud.cerebras.ai",
        gemini: "https://aistudio.google.com",
        together: "https://api.together.ai",
      }[id];
      return snapshot(
        id,
        ctx,
        dashboardUrl,
        "Available models",
        [
          count(
            "models",
            "Models listed",
            models.length,
            "Catalogue returned by the provider",
          ),
        ],
        models.map((m) => ({
          id: str(m.id) || str(m.name),
          title:
            str(m.display_name) ||
            str(m.displayName) ||
            str(m.id) ||
            str(m.name),
          subtitle: str(m.type) || str(m.owned_by) || str(m.description),
          value:
            number(m.context_length ?? m.inputTokenLimit) === null
              ? undefined
              : `${Number(m.context_length ?? m.inputTokenLimit).toLocaleString()} context`,
          url: dashboardUrl,
        })),
        {
          partial:
            "API model catalogue only. Subscription allowance and API spend are not reported by this endpoint.",
        },
      );
    }
  }
}
