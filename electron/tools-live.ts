/** What Home › Tools shows live: pictures of pages, models with their prices, trending Spaces, and how the coding harnesses compare. */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AiStatsSnapshot } from '../shared/ai-stats.js';
import type { HarnessBoard, ModelInfo, SpaceInfo } from '../shared/tools.js';
import { createAiStatsLive } from './ai-stats.js';

const DAY = 86_400_000;
const jpeg = (data: Buffer) => `data:image/jpeg;base64,${data.toString('base64')}`;
const list = (v: unknown): Record<string, any>[] => (Array.isArray(v) ? v : []).filter((x) => x && typeof x === 'object');

export function readModels(raw: unknown): ModelInfo[] {
  return list((raw as { data?: unknown } | null)?.data).flatMap((m) => {
    const id = String(m.id), input = Number(m.pricing?.prompt) * 1e6, output = Number(m.pricing?.completion) * 1e6;
    // Aliases, batch and free copies repeat a model; a router has no price of its own.
    if (/[:~]/.test(id) || !(input > 0) || !(output > 0) || !(m.context_length > 0) || !m.architecture?.output_modalities?.includes('text')) return [];
    const [maker, name] = /^([^:]+): (.+)$/.exec(String(m.name))?.slice(1) ?? [id.split('/')[0]!, String(m.name)];
    return [{ id, name: name!, maker: maker!, at: Number(m.created) * 1000, input: +input.toFixed(4), output: +output.toFixed(4), context: Number(m.context_length), sees: Boolean(m.architecture.input_modalities?.includes('image')), tools: Boolean(m.supported_parameters?.includes('tools')) }];
  });
}

const COLORS = new Set(['red', 'yellow', 'green', 'blue', 'indigo', 'purple', 'pink', 'gray']);
/** Trending holds a few Spaces nobody wants on their front page. */
const NOT_AT_WORK = /uncensored|nsfw|xxx|undress|face[ _-]?swap/i;
export function readSpaces(raw: unknown, now = Date.now()): SpaceInfo[] {
  const color = (v: unknown) => (COLORS.has(v as string) ? v as string : 'gray');
  const cutoff = now - DAY;
  const parsed = list(raw)
    .filter((s) => /^[\w-][\w.-]*\/[\w.-]+$/.test(s.id) && !s.tags?.includes?.('not-for-all-audiences') && !NOT_AT_WORK.test(`${s.id} ${s.cardData?.title} ${s.cardData?.short_description}`))
    .map((s) => {
      const updatedRaw = Date.parse(String(s.lastModified ?? s.createdAt ?? ''));
      const updatedAt = Number.isFinite(updatedRaw) ? updatedRaw : undefined;
      const trendingScore = typeof s.trendingScore === 'number' && Number.isFinite(s.trendingScore) ? s.trendingScore : undefined;
      const info: SpaceInfo = {
        id: s.id,
        title: String(s.cardData?.title ?? s.id.split('/')[1]).slice(0, 80),
        about: String(s.cardData?.short_description ?? '').slice(0, 140),
        emoji: String(s.cardData?.emoji ?? '').slice(0, 8),
        from: color(s.cardData?.colorFrom),
        to: color(s.cardData?.colorTo),
        likes: Number(s.likes) || 0,
        ...(trendingScore !== undefined && { trendingScore }),
        ...(updatedAt !== undefined && { updatedAt }),
      };
      return { info, fresh24h: updatedAt !== undefined && updatedAt >= cutoff, score: trendingScore ?? info.likes };
    });
  parsed.sort((a, b) => (Number(b.fresh24h) - Number(a.fresh24h)) || (b.score - a.score) || (b.info.likes - a.info.likes));
  return parsed.slice(0, 8).map((p) => p.info);
}

const HARNESS_HUB = 'https://harness-hub-harness-leaderboard.hf.space';
/** The Harness Leaderboard on Hugging Face: every harness runs the same open models at the same effort. `logo` is a file name until it is read. */
export function readHarnesses(raw: unknown): HarnessBoard | null {
  const { leaderboard, config } = (raw ?? {}) as { leaderboard?: any; config?: any };
  const all = leaderboard?._all?.stages?.full?.efforts?._all;
  const items = (Array.isArray(all?.ranking) ? all.ranking as unknown[] : []).flatMap((key) => {
    const id = String(key), h = all.harnesses?.[id], about = config?.harnesses?.[id];
    if (!about || typeof h?.macro !== 'number' || typeof h.rank !== 'number') return [];
    const [low, high] = Array.isArray(h.ci) ? h.ci.map(Number) : [h.macro, h.macro];
    return [{ id, name: String(about.display ?? id).slice(0, 60), maker: String(about.vendor ?? '').slice(0, 60), rank: h.rank, solved: h.macro, low, high, cost: Number(h.cost_per_trial) || 0, minutes: (Number(h.agent_s_per_trial) || 0) / 60,
      ...(/^[\w-]+\.(?:svg|png)$/.test(about.logo) && { logo: String(about.logo) }) }];
  });
  if (!items.length) return null;
  return { url: 'https://huggingface.co/spaces/harness-hub/harness-leaderboard', models: (all.models ?? []).map((m: unknown) => String(config?.models?.[String(m)]?.short ?? String(m).split('/').pop())), items };
}
const withLogos = async (board: HarnessBoard): Promise<HarnessBoard> => ({ ...board, items: await Promise.all(board.items.map(async ({ logo, ...h }) => {
  const res = logo ? await fetch(`${HARNESS_HUB}/static/logos/${logo}`, { signal: AbortSignal.timeout(8_000) }).catch(() => null) : null;
  const data = res?.ok ? Buffer.from(await res.arrayBuffer().catch(() => new ArrayBuffer(0))) : null;
  return data?.length && data.length < 100_000 ? { ...h, logo: `data:image/${logo!.endsWith('.svg') ? 'svg+xml' : 'png'};base64,${data.toString('base64')}` } : h;
})) });

export function createToolsLive({ dir, take }: { readonly dir: string; /** Opens a page out of sight and takes its picture. */ readonly take: (url: string) => Promise<Buffer> }) {
  const asked = new Map<string, Promise<string | null>>();
  const waiting: (() => void)[] = [];
  let open = 0;
  const turn = async <T>(work: () => Promise<T>): Promise<T> => {
    if (open >= 3) await new Promise<void>((go) => waiting.push(go)); else open += 1;
    // A finished picture hands its place straight to the next.
    try { return await work(); } finally { const next = waiting.shift(); if (next) next(); else open -= 1; }
  };
  const shoot = async (url: string): Promise<string | null> => {
    if (!URL.canParse(url) || new URL(url).protocol !== 'https:') return null;
    const file = join(dir, `${createHash('sha256').update(url).digest('hex').slice(0, 24)}.jpg`);
    const old = existsSync(file) ? readFileSync(file) : null;
    if (old && Date.now() - statSync(file).mtimeMs < 14 * DAY) return jpeg(old);
    try {
      const picture = await turn(() => take(url));
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, picture);
      return jpeg(picture);
    } catch { return old && jpeg(old); }
  };

  /** Asked for again after `ttlMs` (default 2 hours), or immediately when `force` is true. */
  const feed = <T>(url: string, read: (raw: unknown) => T[] | Promise<T[]>, ttlMs = DAY / 12) => {
    let kept: { at: number; items: T[] } | null = null;
    return async (force = false): Promise<T[]> => {
      if (!force && kept && Date.now() - kept.at < ttlMs) return kept.items;
      const res = await fetch(url, { signal: AbortSignal.timeout(20_000) }).catch(() => null);
      const items = res?.ok ? await read(await res.json()) : [];
      if (!items.length) { if (kept) return kept.items; throw new Error(`${new URL(url).hostname} did not answer. Check your internet connection.`); }
      kept = { at: Date.now(), items };
      return items;
    };
  };

  const board = feed(`${HARNESS_HUB}/api/index`, async (raw) => { const read = readHarnesses(raw); return read ? [await withLogos(read)] : []; });
  const aiStats = createAiStatsLive({ dir });

  return {
    /** A page refused once is not asked again until the app restarts. */
    shot: (url: string) => { let p = asked.get(url); if (!p) asked.set(url, p = shoot(url)); return p; },
    models: feed('https://openrouter.ai/api/v1/models', readModels),
    spaces: feed('https://huggingface.co/api/spaces?sort=trendingScore&limit=50&full=true', readSpaces, 15 * 60_000),
    harnesses: async (force = false): Promise<HarnessBoard> => (await board(force))[0]!,
    stats: (force = false): Promise<AiStatsSnapshot> => aiStats.read(force),
  };
}
