/* What Codex itself logs about a run (~/.codex/sessions rollouts): each model call's context size
 * and the account's plan limits. `codex exec --json` streams neither. */
import { closeSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs';
import { open as openAsync, readdir as readdirAsync, readFile as readFileAsync, stat as statAsync } from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';

export interface PlanLimit {
  /** 'primary' is the short window (5 hours on ChatGPT plans), 'secondary' the weekly one. */
  readonly id: 'primary' | 'secondary';
  readonly usedPercent: number;
  readonly windowMinutes: number;
  readonly resetsAt: string | null;
}

export interface PlanUsage {
  readonly accountId?: string;
  readonly providerId: string;
  readonly plan: string | null;
  readonly limits: readonly PlanLimit[];
  readonly observedAt: string;
}

export interface CodexTurnUsage {
  /** Context (input tokens) each model call of the turn sent, in order. */
  readonly calls: readonly number[];
  readonly plan: PlanUsage | null;
  /** The turn's tokens summed over its calls: input includes cached input, as Codex counts it. */
  readonly tokens: { readonly input: number; readonly cached: number; readonly output: number };
  readonly contextWindow: number | null;
  /** The model that took the turn, as Codex logged it; null when the log doesn't say. */
  readonly model: string | null;
}

export function codexSessionsDir(): string {
  return join(process.env.CODEX_HOME || join(os.homedir(), '.codex'), 'sessions');
}

function rollouts(dir: string): string[] {
  try {
    return (readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith('.jsonl')).map((f) => join(dir, f));
  } catch {
    return [];
  }
}

async function rolloutsAsync(dir: string): Promise<string[]> {
  try {
    return ((await readdirAsync(dir, { recursive: true })) as string[]).filter((f) => f.endsWith('.jsonl')).map((f) => join(dir, f));
  } catch {
    return [];
  }
}

export function findCodexRollout(threadId: string, dir = codexSessionsDir()): string | null {
  return rollouts(dir).find((f) => f.endsWith(`-${threadId}.jsonl`)) ?? null;
}

export async function findCodexRolloutAsync(threadId: string, dir = codexSessionsDir()): Promise<string | null> {
  return (await rolloutsAsync(dir)).find((f) => f.endsWith(`-${threadId}.jsonl`)) ?? null;
}

function toPlan(rl: Record<string, any>, at: string): PlanUsage | null {
  const limits: PlanLimit[] = (['primary', 'secondary'] as const)
    .filter((id) => rl[id] && typeof rl[id].used_percent === 'number')
    .map((id) => ({
      id,
      usedPercent: rl[id].used_percent,
      windowMinutes: Number(rl[id].window_minutes || 0),
      resetsAt: typeof rl[id].resets_at === 'number' ? new Date(rl[id].resets_at * 1000).toISOString() : null,
    }));
  return limits.length ? { providerId: 'codex', plan: typeof rl.plan_type === 'string' ? rl.plan_type : null, limits, observedAt: at } : null;
}

function parseCodexLines(text: string, sinceIso: string | null): CodexTurnUsage {
  const calls: number[] = [];
  const tokens = { input: 0, cached: 0, output: 0 };
  let contextWindow: number | null = null;
  let plan: PlanUsage | null = null;
  let model: string | null = null;
  for (const line of text.split('\n')) {
    if (!line.includes('"token_count"') && !line.includes('"turn_context"')) continue;
    try {
      const r = JSON.parse(line) as { timestamp?: string; type?: string; payload?: Record<string, any> };
      const p = r.payload;
      const at = String(r.timestamp ?? '');
      if (r.type === 'turn_context' && sinceIso !== null && at >= sinceIso && typeof p?.model === 'string') model ??= p.model;
      if (p?.type !== 'token_count') continue;
      if (p.rate_limits) plan = toPlan(p.rate_limits, at) ?? plan;
      const last = p.info?.last_token_usage;
      if (typeof p.info?.model_context_window === 'number') contextWindow = p.info.model_context_window;
      if (sinceIso !== null && at >= sinceIso && typeof last?.input_tokens === 'number') {
        calls.push(last.input_tokens);
        tokens.input += last.input_tokens;
        tokens.cached += Number(last.cached_input_tokens || 0);
        tokens.output += Number(last.output_tokens || 0);
      }
    } catch {
      // a line still being written
    }
  }
  return { calls, plan, tokens, contextWindow, model };
}

const TAIL_INITIAL_BYTES = 128 * 1024;
const planFileCache = new Map<string, { size: number; mtimeMs: number; usage: CodexTurnUsage }>();

function readTailSync(file: string, size: number, bytes: number): string {
  const start = Math.max(0, size - bytes);
  const len = size - start;
  const buf = Buffer.allocUnsafe(len);
  const fd = openSync(file, 'r');
  try {
    const got = readSync(fd, buf, 0, len, start);
    const text = buf.toString('utf8', 0, got);
    return start > 0 ? text.slice(text.indexOf('\n') + 1) : text;
  } finally {
    closeSync(fd);
  }
}

async function readTailAsync(file: string, size: number, bytes: number): Promise<string> {
  const start = Math.max(0, size - bytes);
  const len = size - start;
  const buf = Buffer.allocUnsafe(len);
  const fh = await openAsync(file, 'r');
  try {
    const { bytesRead } = await fh.read(buf, 0, len, start);
    const text = buf.toString('utf8', 0, bytesRead);
    return start > 0 ? text.slice(text.indexOf('\n') + 1) : text;
  } finally {
    await fh.close();
  }
}

/** Calls made since `sinceIso` (none when null) and the latest plan limits in one rollout. */
export function readCodexTurnUsage(file: string, sinceIso: string | null): CodexTurnUsage {
  if (sinceIso === null) {
    const { size, mtimeMs } = statSync(file);
    const hit = planFileCache.get(file);
    if (hit && hit.size === size && hit.mtimeMs === mtimeMs) return hit.usage;
    let window = TAIL_INITIAL_BYTES;
    while (true) {
      const text = size <= window ? readFileSync(file, 'utf8') : readTailSync(file, size, window);
      const usage = parseCodexLines(text, null);
      if (usage.plan || size <= window) {
        if (planFileCache.size > 32) planFileCache.clear();
        planFileCache.set(file, { size, mtimeMs, usage });
        return usage;
      }
      window *= 4;
    }
  }
  return parseCodexLines(readFileSync(file, 'utf8'), sinceIso);
}

export async function readCodexTurnUsageAsync(file: string, sinceIso: string | null): Promise<CodexTurnUsage> {
  if (sinceIso === null) {
    const { size, mtimeMs } = await statAsync(file);
    const hit = planFileCache.get(file);
    if (hit && hit.size === size && hit.mtimeMs === mtimeMs) return hit.usage;
    let window = TAIL_INITIAL_BYTES;
    while (true) {
      const text = size <= window ? await readFileAsync(file, 'utf8') : await readTailAsync(file, size, window);
      const usage = parseCodexLines(text, null);
      if (usage.plan || size <= window) {
        if (planFileCache.size > 32) planFileCache.clear();
        planFileCache.set(file, { size, mtimeMs, usage });
        return usage;
      }
      window *= 4;
    }
  }
  return parseCodexLines(await readFileAsync(file, 'utf8'), sinceIso);
}

/** The plan limits as of the newest Codex run on this machine, from any thread. */
export function latestCodexPlan(dir = codexSessionsDir()): PlanUsage | null {
  let newest: { f: string; t: number } | null = null;
  for (const f of rollouts(dir)) {
    try {
      const t = statSync(f).mtimeMs;
      if (!newest || t > newest.t) newest = { f, t };
    } catch { /* vanished */ }
  }
  return newest ? readCodexTurnUsage(newest.f, null).plan : null;
}

export async function latestCodexPlanAsync(dir = codexSessionsDir()): Promise<PlanUsage | null> {
  const files = await rolloutsAsync(dir);
  if (!files.length) return null;
  const stats = await Promise.all(files.map(async (f) => {
    try { return { f, t: (await statAsync(f)).mtimeMs }; } catch { return null; }
  }));
  let newest: { f: string; t: number } | null = null;
  for (const item of stats) {
    if (item && (!newest || item.t > newest.t)) newest = item;
  }
  return newest ? (await readCodexTurnUsageAsync(newest.f, null)).plan : null;
}
