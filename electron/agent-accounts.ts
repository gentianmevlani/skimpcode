/* Who the agent CLIs are signed in as, which models are downloaded on this Mac, and the sign-in hand-off to Terminal.
 * Read-only except agentSignIn, which only opens Terminal with the CLI's own login command for the user to finish. */
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { lstat as lstatAsync, readdir as readdirAsync, readFile as readFileAsync, stat as statAsync } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { claudeBinary, codexBinary, findCli } from './creative-subscription.js';
import {
  accountEnv,
  accountsFile,
  accountStatus as loginStatuses,
  addAccount,
  addSavedEmail,
  listAccounts,
  markGood,
  normalizeEmail,
  signInCommand,
} from './agent-logins.js';
import { latestCodexPlanAsync, type PlanLimit, type PlanUsage } from './codex-usage.js';
import { spawnTree, stopTree } from '../shared/process-tree.mjs';

export type AgentId = 'claude-code' | 'codex' | 'gemini-cli' | 'cursor' | 'opencode';
export interface AgentAccount {
  readonly id: AgentId;
  readonly label: string;
  readonly installed: boolean;
  readonly signedIn: boolean;
  readonly email: string | null;
  readonly plan: string | null;
  readonly method: string | null;
  readonly extraUsage?: boolean | null;
  readonly overageModels?: readonly string[];
  /** Models this account can pick, read live from the CLI (agy models, Codex's model cache). */
  readonly models?: readonly { readonly id: string; readonly label: string }[];
}

export interface LocalModel { readonly name: string; readonly bytes: number }
export interface LocalRuntime { readonly id: 'ollama' | 'lmstudio' | 'huggingface' | 'gguf' | 'mlx' | 'gpt4all'; readonly label: string; readonly models: readonly LocalModel[] }

const run = (
  bin: string,
  args: readonly string[],
  profile: Record<string, string> = {},
  opts?: { readonly timeoutMs?: number; readonly combine?: boolean },
): Promise<string> =>
  new Promise((resolve) => {
    // A CLI from npm under a Node version manager is a node script: its own node sits beside it, off the app's PATH.
    const env = { ...process.env, ...profile, PATH: `${dirname(bin)}:${process.env.PATH ?? ''}` };
    const child = spawnTree(bin, args, { cwd: homedir(), env, stdio: ['ignore', 'pipe', 'pipe'] });
    const stop = () => void stopTree(child);
    const timer = setTimeout(stop, opts?.timeoutMs ?? 8_000);
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { if ((out += chunk).length > 256 * 1024) stop(); });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { err = (err + chunk).slice(-256 * 1024); });
    const end = () => {
      clearTimeout(timer);
      resolve(opts?.combine ? [out.trim(), err.trim()].filter(Boolean).join('\n') : out.trim() || err);
    };
    child.once('error', end);
    child.once('close', end);
  });

function validEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().replace(/[.,;:]+$/, '');
  return clean.length > 0 && clean.length < 180 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean) && !/^(?:sk-|Bearer)/i.test(clean)
    ? clean
    : null;
}

export async function readClaudePlanExtras(
  configPath = process.env.ISLX_CLAUDE_CONFIG || join(homedir(), '.claude.json'),
): Promise<{ readonly extraUsage: boolean | null; readonly overageModels: readonly string[] }> {
  try {
    const info = await statAsync(configPath);
    if (!info.isFile() || info.size > 10 * 1024 * 1024) return { extraUsage: null, overageModels: [] };
    const parsed = JSON.parse(await readFileAsync(configPath, 'utf8')) as {
      oauthAccount?: { hasExtraUsageEnabled?: unknown };
      cachedGrowthBookFeatures?: { tengu_usage_overage_included_models?: unknown };
    };
    const rawExtra = parsed.oauthAccount?.hasExtraUsageEnabled;
    const extraUsage = typeof rawExtra === 'boolean' ? rawExtra : null;
    const rawModels = parsed.cachedGrowthBookFeatures?.tengu_usage_overage_included_models;
    const overageModels = Array.isArray(rawModels)
      ? rawModels.filter((m): m is string => typeof m === 'string' && m.trim().length > 0 && m.length < 120).slice(0, 32)
      : [];
    return { extraUsage, overageModels };
  } catch {
    return { extraUsage: null, overageModels: [] };
  }
}

async function claudeAccount(): Promise<AgentAccount> {
  const base = { id: 'claude-code' as const, label: 'Claude Code' };
  const bin = claudeBinary();
  if (!bin) return { ...base, installed: false, signedIn: false, email: null, plan: null, method: null };
  try {
    const [rawStatus, extras] = await Promise.all([run(bin, ['auth', 'status', '--json']), readClaudePlanExtras()]);
    const s = JSON.parse(rawStatus) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === 'string' && v && v.length < 180 && !/^(?:sk-|Bearer )/i.test(v) ? v : null);
    return {
      ...base,
      installed: true,
      signedIn: s.loggedIn === true,
      email: str(s.email),
      plan: str(s.subscriptionType) ?? str(s.planTier),
      method: str(s.authMethod),
      ...(extras.extraUsage !== null ? { extraUsage: extras.extraUsage } : {}),
      ...(extras.overageModels.length ? { overageModels: extras.overageModels } : {}),
    };
  } catch {
    return { ...base, installed: true, signedIn: false, email: null, plan: null, method: null };
  }
}

// Request account metadata from the local CLI without refreshing credentials or starting a turn.
function codexAccountInfo(
  bin: string,
  profile: Record<string, string> = {},
): Promise<{ readonly plan: string | null; readonly email: string | null }> {
  return new Promise(resolve => {
    const env = { ...process.env, ...profile, PATH: `${dirname(bin)}:${process.env.PATH ?? ''}` };
    const child = spawnTree(bin, ['app-server'], { cwd: homedir(), env, stdio: ['pipe', 'pipe', 'ignore'] });
    const timer = setTimeout(() => finish({ plan: null, email: null }), 5000);
    let done = false;
    function finish(info: { readonly plan: string | null; readonly email: string | null }) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      void stopTree(child);
      resolve(info);
    }
    const send = (msg: object) => child.stdin.write(JSON.stringify(msg) + '\n');
    child.stdin.on('error', () => finish({ plan: null, email: null }));
    child.on('error', () => finish({ plan: null, email: null }));
    child.on('close', () => finish({ plan: null, email: null }));
    let pending = '';
    child.stdout.setEncoding('utf8').on('data', chunk => {
      pending += chunk;
      if (pending.length > 262144) return finish({ plan: null, email: null });
      const lines = pending.split('\n');
      pending = lines.pop()!;
      for (const line of lines) {
        try {
          const msg = JSON.parse(line);
          if (msg.id === 1 && msg.result) {
            send({ method: 'initialized' });
            send({ id: 2, method: 'account/read', params: { refreshToken: false } });
          } else if (msg.id === 2) {
            const acct = msg.result?.account;
            const tier = acct?.planType;
            const plan = typeof tier === 'string' && /^(free|plus|pro|go|team|business|enterprise|edu|prolite)$/i.test(tier) ? tier : null;
            const email = validEmail(acct?.email);
            finish({ plan, email });
          }
        } catch { /* Non-protocol output is never forwarded. */ }
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'skimpcode', version: '1' } } });
  });
}

export const binaries = {
  codex: codexBinary,
  'claude-code': claudeBinary,
  'gemini-cli': () => findCli('agy', process.env.ISLX_AGY_BIN || process.env.ISLX_GEMINI_BIN),
  cursor: () => findCli('cursor-agent'),
  opencode: () => findCli('opencode', join(homedir(), '.opencode/bin/opencode')),
};

function classifyAgyMethod(rawMethod: string): string {
  if (!rawMethod) return 'Antigravity login';
  if (/google oauth/i.test(rawMethod)) return 'Google OAuth';
  if (/google workspace/i.test(rawMethod)) return 'Google Workspace';
  if (/enterprise sso|workforce/i.test(rawMethod)) return 'Enterprise SSO';
  if (/gemini enterprise/i.test(rawMethod)) return 'Gemini Enterprise';
  if (/google cloud|vertex|gcp|pay[- ]?as[- ]?you[- ]?go|application default|adc/i.test(rawMethod)) return 'Google Cloud';
  if (/api[- ]?key|gemini_api_key/i.test(rawMethod)) return 'API key';
  return 'Antigravity login';
}

/** Parses `agy login --status` output (e.g. `Signed in as user@gmail.com (Google OAuth).`). Never echoes credentials. */
export function agyLoginInfo(output: string): { readonly method: string | null; readonly email: string | null } {
  const text = output.replace(/\x1b\[[0-9;]*m/g, '').trim();
  const asMatch = /^(?:[✓✔•*]\s*)?(?:Signed|Logged|Authenticated)\s+in\s+as\s+([^\s()]+)(?:\s*\(([^)]+)\))?/im.exec(text)
    ?? /^(?:[✓✔•*]\s*)?Authenticated\s+as\s+([^\s()]+)(?:\s*\(([^)]+)\))?/im.exec(text);
  if (asMatch) {
    const email = validEmail(asMatch[1]);
    const rawMethod = (asMatch[2] ?? '').trim();
    return { method: classifyAgyMethod(rawMethod), email };
  }
  const modeMatch = /^(?:[✓✔•*]\s*)?(?:Signed|Logged)\s+in\s*(?:\(([^)]+)\)|(?:with|via|using)\s+(.+))/im.exec(text);
  if (modeMatch) {
    const rawMethod = (modeMatch[1] ?? modeMatch[2] ?? '').trim();
    return { method: classifyAgyMethod(rawMethod), email: null };
  }
  return { method: null, email: null };
}

export function cursorEmail(output: string): string | null {
  const text = output.replace(/\x1b\[[0-9;]*m/g, '');
  const m = /^(?:[✓✔]\s*)?Logged in as\s+([^\s()]+)/im.exec(text);
  return validEmail(m?.[1]);
}

export function accountStatus(id: Exclude<AgentId, 'claude-code'>, output: string) {
  const text = output.replace(/\x1b\[[0-9;]*m/g, '');
  if (id === 'codex') return /^Logged in using ChatGPT\b/im.test(text) ? 'ChatGPT'
    : /^Logged in using (?:an? )?API key/i.test(text.trim()) ? 'API key' : null;
  if (id === 'cursor') return /^(?:✓\s*)?Logged in as \S+/im.test(text) ? 'Cursor login' : null;
  if (id === 'opencode') return /\bOpenCode Go\s+(?:api|oauth)\b/i.test(text) ? 'Go credential' : null;
  return agyLoginInfo(text).method;
}

/** `agy models` lines (`gemini-helium-high\tGemini Helium (High)`) → one row per model, effort left to the effort picker. */
export function parseAgyModels(output: string): { id: string; label: string }[] {
  const seen = new Map<string, string>();
  for (const line of output.replace(/\x1b\[[0-9;]*m/g, '').split('\n')) {
    const m = /^([a-z0-9][a-z0-9.-]*)\t+(.+)$/i.exec(line.trim());
    if (!m) continue;
    const id = m[1]!.replace(/-(?:low|medium|high|xhigh)$/i, '');
    const label = m[2]!.replace(/\s*\((?:low|medium|high|xhigh)\)\s*$/i, '').trim();
    if (!seen.has(id)) seen.set(id, label);
  }
  return [...seen].map(([id, label]) => ({ id, label }));
}

/** The models the signed-in Codex account lists, from the cache the Codex CLI keeps. */
export function codexModels(path = join(homedir(), '.codex', 'models_cache.json')): { id: string; label: string }[] {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as { models?: unknown } | unknown[];
    const list = Array.isArray(raw) ? raw : Array.isArray((raw as { models?: unknown }).models) ? (raw as { models: unknown[] }).models : [];
    return list.flatMap((m) => {
      const r = m as { slug?: unknown; display_name?: unknown; visibility?: unknown };
      return typeof r.slug === 'string' && r.visibility === 'list'
        ? [{ id: r.slug, label: typeof r.display_name === 'string' ? r.display_name : r.slug }] : [];
    });
  } catch {
    return [];
  }
}

async function cliAccount(id: Exclude<AgentId, 'claude-code'>, label: string): Promise<AgentAccount> {
  const bin = binaries[id]();
  let method: string | null = null;
  let email: string | null = null;
  let models: { id: string; label: string }[] = [];
  if (bin && id === 'gemini-cli') {
    const status = await run(bin, ['login', '--status'], {}, { combine: true });
    const info = agyLoginInfo(status);
    method = info.method;
    email = info.email;
    if (method) {
      models = parseAgyModels(await run(bin, ['models'], {}, { timeoutMs: 12_000 }));
    }
  } else if (bin) {
    const out = await run(
      bin,
      id === 'codex' ? ['login', 'status'] : id === 'cursor' ? ['status'] : ['auth', 'list'],
      {},
      { combine: true },
    );
    method = accountStatus(id, out);
    if (id === 'cursor' && method) email = cursorEmail(out);
  }
  const codexInfo = bin && id === 'codex' && method === 'ChatGPT' ? await cachedCodexAccount(bin) : null;
  const plan = codexInfo?.plan ?? null;
  if (codexInfo?.email) email = codexInfo.email;
  if (id === 'codex' && method) models = codexModels();
  return { id, label, installed: !!bin, signedIn: !!method, email, plan, method, ...(models.length ? { models } : {}) };
}

/** Probe only allowed CLIs. No plan-tier lookup or model call on the critical handoff path. */
export async function signedInPlans(allowed: readonly string[]): Promise<string[]> {
  const agents = allowed.filter((id): id is 'codex' | 'claude-code' | 'gemini-cli' =>
    id === 'codex' || id === 'claude-code' || id === 'gemini-cli');
  const ready = await Promise.all(agents.map(async id => {
    const bin = binaries[id]();
    if (!bin) return false;
    if (id === 'gemini-cli') return !!accountStatus(id, await run(bin, ['login', '--status'], {}, { combine: true }));
    for (const profile of listAccounts(id)) {
      const env = accountEnv(id, profile);
      if (id === 'codex') {
        if (accountStatus(id, await run(bin, ['login', 'status'], env, { combine: true }))) return true;
      } else {
        const status = await run(bin, ['auth', 'status', '--json'], env);
        try { if (JSON.parse(status)?.loggedIn === true) return true; } catch { /* unreadable status */ }
      }
    }
    return false;
  }));
  return agents.filter((_, i) => ready[i]);
}

const ACCOUNTS_TTL_MS = 45_000;
const ACCOUNTS_FORCE_COALESCE_MS = 500;
const CODEX_PLAN_TTL_MS = 60_000;
let accountsCache: { value: AgentAccount[]; at: number } | null = null;
let accountsInFlight: { promise: Promise<AgentAccount[]>; forcedAt: number } | null = null;
let accountsGeneration = 0;
const codexAccountCache = new Map<string, { value: { readonly plan: string | null; readonly email: string | null }; at: number }>();

export interface ProbedAgentLogin {
  readonly id: string;
  readonly label: string;
  readonly dir?: string;
  readonly signIn: string | null;
  readonly status: 'ready' | 'out' | 'signed-out';
  readonly outUntil: number | null;
  readonly recentTokens: number;
  readonly signedIn: boolean;
  readonly email: string | null;
  readonly targetEmail?: string | null;
  readonly plan: string | null;
}

const loginsCache = new Map<string, { value: ProbedAgentLogin[]; at: number }>();
const accountInvalidationListeners = new Set<() => void>();

export function onAgentAccountsInvalidated(listener: () => void): () => void {
  accountInvalidationListeners.add(listener);
  return () => { accountInvalidationListeners.delete(listener); };
}

function notifyAccountsInvalidated(): void {
  for (const fn of accountInvalidationListeners) {
    try { fn(); } catch { /* listener errors never break account checks */ }
  }
}

async function cachedCodexAccount(
  bin: string,
  force = false,
  profile: Record<string, string> = {},
): Promise<{ readonly plan: string | null; readonly email: string | null }> {
  const key = `${bin}\0${profile.CODEX_HOME ?? ''}`;
  const hit = codexAccountCache.get(key);
  if (!force && hit && Date.now() - hit.at < CODEX_PLAN_TTL_MS) {
    return hit.value;
  }
  const value = await codexAccountInfo(bin, profile);
  codexAccountCache.set(key, { value, at: Date.now() });
  return value;
}

export function invalidateAgentAccountsCache(): void {
  accountsGeneration += 1;
  accountsCache = null;
  accountsInFlight = null;
  codexAccountCache.clear();
  loginsCache.clear();
  agyUsageCache = null;
  agyUsageFailedAt = 0;
  notifyAccountsInvalidated();
}

export function agentAccounts(opts?: { readonly force?: boolean }): Promise<AgentAccount[]> {
  const force = opts?.force === true;
  const now = Date.now();
  if (!force && accountsCache && now - accountsCache.at < ACCOUNTS_TTL_MS) {
    return Promise.resolve(accountsCache.value);
  }
  if (accountsInFlight && (!force || (accountsInFlight.forcedAt > 0 && now - accountsInFlight.forcedAt < ACCOUNTS_FORCE_COALESCE_MS))) {
    return accountsInFlight.promise;
  }
  const prevSnapshot = accountsCache?.value;
  const prevAgy = prevSnapshot?.find((a) => a.id === 'gemini-cli');
  if (force) {
    codexAccountCache.clear();
    loginsCache.clear();
    agyUsageCache = null;
    agyUsageFailedAt = 0;
  }
  const gen = ++accountsGeneration;
  const entry = { promise: null as unknown as Promise<AgentAccount[]>, forcedAt: force ? now : 0 };
  const runAll = Promise.all([
    claudeAccount(), cliAccount('codex', 'Codex'), cliAccount('gemini-cli', 'Antigravity'),
    cliAccount('cursor', 'Cursor'), cliAccount('opencode', 'OpenCode'),
  ]).then((value) => {
    const nextAgy = value.find((a) => a.id === 'gemini-cli');
    if (prevAgy && (prevAgy.signedIn !== nextAgy?.signedIn || prevAgy.email !== nextAgy?.email)) {
      agyUsageCache = null;
      agyUsageFailedAt = 0;
    }
    const authChanged = Boolean(
      prevSnapshot &&
        value.some((next) => {
          const prev = prevSnapshot.find((p) => p.id === next.id);
          return prev && (prev.signedIn !== next.signedIn || prev.email !== next.email);
        }),
    );
    if (gen === accountsGeneration) accountsCache = { value, at: Date.now() };
    if (authChanged) notifyAccountsInvalidated();
    return value;
  }).finally(() => {
    if (accountsInFlight === entry) accountsInFlight = null;
  });
  entry.promise = runAll;
  accountsInFlight = entry;
  return runAll;
}

async function probeExtraProfile(
  agent: 'claude-code' | 'codex',
  bin: string | null,
  dir: string,
  force: boolean,
): Promise<{ readonly signedIn: boolean; readonly email: string | null; readonly plan: string | null }> {
  if (!bin) return { signedIn: false, email: null, plan: null };
  if (agent === 'claude-code') {
    try {
      const raw = await run(bin, ['auth', 'status', '--json'], { CLAUDE_CONFIG_DIR: dir });
      const s = JSON.parse(raw) as Record<string, unknown>;
      const str = (v: unknown) => (typeof v === 'string' && v && v.length < 180 && !/^(?:sk-|Bearer )/i.test(v) ? v : null);
      return {
        signedIn: s.loggedIn === true,
        email: validEmail(s.email),
        plan: str(s.subscriptionType) ?? str(s.planTier),
      };
    } catch {
      return { signedIn: false, email: null, plan: null };
    }
  }
  const env = { CODEX_HOME: dir };
  const method = accountStatus('codex', await run(bin, ['login', 'status'], env, { combine: true }));
  if (!method) return { signedIn: false, email: null, plan: null };
  const info = method === 'ChatGPT' ? await cachedCodexAccount(bin, force, env) : null;
  return { signedIn: true, email: info?.email ?? null, plan: info?.plan ?? null };
}

/** Live-probed logins for an agent (primary + extra profile folders), with each profile's actual signed-in email and plan. */
export async function probeAgentLogins(
  agent: string,
  opts?: { readonly force?: boolean; readonly file?: string },
): Promise<ProbedAgentLogin[]> {
  const file = opts?.file ?? accountsFile();
  const force = opts?.force === true;
  const cacheKey = `${agent}\0${file}`;
  const cached = loginsCache.get(cacheKey);
  if (!force && cached && Date.now() - cached.at < ACCOUNTS_TTL_MS) {
    return cached.value;
  }
  const accounts = listAccounts(agent, file);
  const statuses = new Map(loginStatuses(agent, Date.now(), file).map((s) => [s.id, s]));
  const isMulti = agent === 'claude-code' || agent === 'codex';
  const bin = isMulti ? binaries[agent]() : null;
  const primaries = isMulti ? await agentAccounts({ force }) : [];
  const primary = primaries.find((a) => a.id === agent);

  const rows = await Promise.all(
    accounts.map(async (a): Promise<ProbedAgentLogin> => {
      const st = statuses.get(a.id);
      const live = !isMulti
        ? { signedIn: false, email: null, plan: null }
        : !a.dir
          ? { signedIn: Boolean(primary?.signedIn), email: primary?.email ?? null, plan: primary?.plan ?? null }
          : await probeExtraProfile(agent, bin, a.dir, force);
      let status: 'ready' | 'out' | 'signed-out' = st?.status ?? 'ready';
      if (isMulti && bin) {
        if (!live.signedIn) {
          status = 'signed-out';
        } else if (st?.status === 'signed-out') {
          try { markGood(agent, a.id, {}, Date.now(), file); } catch { /* ignore read-only test paths */ }
          status = 'ready';
        }
      }
      return {
        id: a.id,
        label: a.label,
        ...(a.dir ? { dir: a.dir } : {}),
        signIn: a.dir && isMulti ? signInCommand(agent, a.dir, { bin, email: a.email }) : null,
        status,
        outUntil: status === 'out' ? (st?.retryAt ?? null) : null, // shown as "tries again"
        recentTokens: st?.recentTokens ?? 0,
        signedIn: live.signedIn,
        email: live.email,
        ...(a.email ? { targetEmail: a.email } : {}),
        plan: live.plan,
      };
    }),
  );
  loginsCache.set(cacheKey, { value: rows, at: Date.now() });
  return rows;
}

/* ---------- live provider quota (0-token CLI / local log lookups) ---------- */

interface AgyUsageBucket {
  readonly id?: string;
  readonly name?: string;
  readonly window?: string;
  readonly remaining_fraction?: number;
  readonly reset_time?: string;
}

interface AgyUsageGroup {
  readonly name?: string;
  readonly description?: string;
  readonly buckets?: readonly AgyUsageBucket[];
}

/** Parses `agy usage --json` into a normalized PlanUsage for the selected model family (Gemini vs Claude/GPT). */
export function parseAgyUsage(
  output: string,
  modelId?: string | null,
  observedAt = new Date().toISOString(),
  providerId = 'gemini-cli',
): PlanUsage | null {
  const start = output.indexOf('{');
  if (start < 0) return null;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(output.slice(start)) as Record<string, unknown>;
  } catch {
    return null;
  }
  const cmd = parsed.command && typeof parsed.command === 'object' ? (parsed.command as Record<string, unknown>) : null;
  const data = (cmd?.data && typeof cmd.data === 'object' ? cmd.data : parsed) as { groups?: readonly AgyUsageGroup[] };
  const groups = Array.isArray(data.groups) ? data.groups : [];
  if (!groups.length) return null;

  const model = modelId?.trim() ?? '';
  const wantThirdParty = /(?:claude|opus|sonnet|haiku|gpt)/i.test(model);
  const group = groups.find((g) => {
    const label = `${g.name ?? ''} ${g.description ?? ''}`;
    return wantThirdParty ? /claude|gpt/i.test(label) : /gemini/i.test(label);
  }) ?? groups[0]!;

  const limits: PlanLimit[] = [];
  for (const b of group.buckets ?? []) {
    if (typeof b.remaining_fraction !== 'number' || !Number.isFinite(b.remaining_fraction)) continue;
    const isWeekly = b.window === 'weekly' || /weekly/i.test(`${b.id ?? ''} ${b.name ?? ''}`);
    const is5h = b.window === '5h' || /5h|five.?hour/i.test(`${b.id ?? ''} ${b.name ?? ''}`);
    const id: 'primary' | 'secondary' = isWeekly ? 'secondary' : 'primary';
    const windowMinutes = isWeekly ? 10080 : is5h ? 300 : 300;
    const usedPercent = Math.max(0, Math.min(100, Math.round((1 - Math.max(0, Math.min(1, b.remaining_fraction))) * 100)));
    const resetsAt = typeof b.reset_time === 'string' && b.reset_time.trim() ? b.reset_time.trim() : null;
    if (!limits.some((l) => l.id === id)) limits.push({ id, usedPercent, windowMinutes, resetsAt });
  }
  if (!limits.length) return null;
  limits.sort((a, b) => (a.id === 'primary' ? -1 : b.id === 'primary' ? 1 : 0));
  return { providerId, plan: null, limits, observedAt };
}

let agyUsageCache: { raw: string; at: number } | null = null;
let agyUsageFailedAt = 0;
let agyUsageInFlight: Promise<string | null> | null = null;
const AGY_USAGE_TTL_MS = 45_000;
const AGY_USAGE_FAIL_TTL_MS = 15_000;
/** For a gauge on screen. Every `agy` run also starts the owner's MCP servers, so Home must not cause one a minute. */
export const AGY_USAGE_DISPLAY_MS = 10 * 60_000;

export function cachedAgyUsage(modelId?: string | null, providerId = 'gemini-cli'): PlanUsage | null {
  if (!agyUsageCache || Date.now() - agyUsageCache.at > AGY_USAGE_TTL_MS) return null;
  return parseAgyUsage(agyUsageCache.raw, modelId, new Date(agyUsageCache.at).toISOString(), providerId);
}

export async function readAgyUsage(
  modelId?: string | null,
  opts?: { readonly force?: boolean; readonly providerId?: string; readonly maxAgeMs?: number },
): Promise<PlanUsage | null> {
  const bin = binaries['gemini-cli']();
  if (!bin) return null;
  const now = Date.now();
  const force = opts?.force === true;
  // A reading under way, such as the one after a turn, is newer than the cached one.
  if (!force && !agyUsageInFlight && agyUsageCache && now - agyUsageCache.at <= (opts?.maxAgeMs ?? AGY_USAGE_TTL_MS)) {
    return parseAgyUsage(agyUsageCache.raw, modelId, new Date(agyUsageCache.at).toISOString(), opts?.providerId ?? 'gemini-cli');
  }
  if (!force && agyUsageFailedAt && now - agyUsageFailedAt < (opts?.maxAgeMs ?? AGY_USAGE_FAIL_TTL_MS)) return null;
  if (!agyUsageInFlight || force) {
    const req = run(bin, ['usage', '--json']).then((raw) => {
      if (!raw || !raw.includes('{')) {
        agyUsageFailedAt = Date.now();
        return null;
      }
      agyUsageFailedAt = 0;
      agyUsageCache = { raw, at: Date.now() };
      return raw;
    }).finally(() => {
      if (agyUsageInFlight === req) agyUsageInFlight = null;
    });
    agyUsageInFlight = req;
  }
  const raw = await agyUsageInFlight;
  if (!raw || !agyUsageCache) return null;
  return parseAgyUsage(agyUsageCache.raw, modelId, new Date(agyUsageCache.at).toISOString(), opts?.providerId ?? 'gemini-cli');
}

/** 0-token read-only provider quota snapshot for the conversation bottom-right usage donut. */
export async function providerPlanUsage(
  providerId: string,
  modelId?: string | null,
  opts?: { readonly force?: boolean; readonly maxAgeMs?: number },
): Promise<PlanUsage | null> {
  if (providerId === 'gemini-cli' || providerId === 'gemini') {
    return readAgyUsage(modelId, { ...opts, providerId: 'gemini-cli' });
  }
  if (providerId === 'codex') {
    try {
      if (modelId?.startsWith('login:')) {
        const account = listAccounts('codex').find(a => 'login:' + a.id === modelId);
        if (!account) return null;
        const plan = await latestCodexPlanAsync(account.dir ? join(account.dir, 'sessions') : undefined);
        return plan && { ...plan, accountId: account.id };
      }
      return await latestCodexPlanAsync();
    } catch {
      return null;
    }
  }
  return null;
}

/* ---------- models on disk ---------- */

const entries = (dir: string) => {
  try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; }
};

/** Bytes under `dir`, following no symlinks; stops after `budget` files so a huge tree cannot stall the scan. */
function dirBytes(dir: string, budget = { files: 5_000 }, depth = 0): number {
  if (depth > 8 || budget.files <= 0) return 0;
  let total = 0;
  for (const e of entries(dir)) {
    if (budget.files-- <= 0) break;
    const p = join(dir, e.name);
    if (e.isDirectory()) total += dirBytes(p, budget, depth + 1);
    else if (e.isFile() && !/\.(?:incomplete|partial|part|tmp)$/i.test(e.name)) try { total += statSync(p).size; } catch { /* vanished */ }
  }
  return total;
}

/** Ollama: manifests/<registry>/<namespace>/<model>/<tag>, each a JSON manifest listing its layer sizes. */
function ollamaModels(home: string): LocalModel[] {
  const base = join(process.env.OLLAMA_MODELS || join(home, '.ollama', 'models'), 'manifests');
  const out: LocalModel[] = [];
  for (const reg of folders(base)) for (const ns of folders(join(base, reg.name))) for (const model of folders(join(base, reg.name, ns.name))) {
    for (const tag of entries(join(base, reg.name, ns.name, model.name))) {
      if (!tag.isFile()) continue;
      try {
        const file = join(base, reg.name, ns.name, model.name, tag.name);
        if (tag.name.endsWith('.partial') || lstatSync(file).size > 1048576) continue;
        const m = JSON.parse(readFileSync(file, 'utf8')) as { layers?: { size?: number }[] };
        const bytes = (m.layers ?? []).reduce((s, l) => s + (Number(l.size) || 0), 0);
        out.push({ name: `${ns.name === 'library' ? '' : `${ns.name}/`}${model.name}:${tag.name}`, bytes });
      } catch { /* not a manifest */ }
    }
  }
  return out;
}

/** LM Studio: models/<publisher>/<model>/ in either of its two homes. */
function lmStudioModels(home: string): LocalModel[] {
  const out: LocalModel[] = [];
  for (const base of [process.env.LM_STUDIO_MODELS || join(home, '.lmstudio', 'models'), join(home, '.cache', 'lm-studio', 'models')]) {
    for (const pub of folders(base)) for (const model of entries(join(base, pub.name))) {
      if (model.isDirectory()) out.push({ name: `${pub.name}/${model.name}`, bytes: dirBytes(join(base, pub.name, model.name)) });
    }
  }
  return out;
}

/** Hugging Face cache: hub/models--<org>--<name>/blobs holds the bytes (snapshots are links into it). */
function huggingFaceModels(home: string): LocalModel[] {
  const hub = process.env.HF_HUB_CACHE || join(process.env.HF_HOME || join(home, '.cache', 'huggingface'), 'hub');
  return entries(hub)
    .filter((e) => e.isDirectory() && e.name.startsWith('models--'))
    .map((e) => ({ name: e.name.slice('models--'.length).replace('--', '/'), bytes: dirBytes(join(hub, e.name, 'blobs')) }));
}

const folders = (dir: string) => entries(dir).filter(e => e.isDirectory());

// Only scan model-specific directories. Never search projects or general downloads.
function looseModels(root: string, kind: 'gguf' | 'mlx'): LocalModel[] {
  const models: LocalModel[] = [];
  let budget = 3000;
  function scan(dir: string, prefix: string, depth: number) {
    if (depth > 4 || budget <= 0) return;
    const files = entries(dir);
    let bytes = 0;
    for (const e of files) {
      if (--budget < 0) return;
      if (e.name.startsWith('.')) continue;
      const file = join(dir, e.name);
      if (e.isDirectory()) scan(file, prefix + e.name + '/', depth + 1);
      if (!e.isFile()) continue;
      try {
        if (kind === 'gguf' && /\.gguf$/i.test(e.name)) models.push({ name: prefix + e.name, bytes: statSync(file).size });
        if (kind === 'mlx' && /\.safetensors$/i.test(e.name)) bytes += statSync(file).size;
      } catch { /* Download moved during discovery. */ }
    }
    if (bytes && files.some(e => e.isFile() && e.name === 'config.json')) models.push({ name: prefix.slice(0, -1) || 'Weights', bytes });
  }
  scan(root, '', 0);
  return models;
}

export function localModels(home = homedir()): LocalRuntime[] {
  const runtimes: LocalRuntime[] = [
    { id: 'ollama', label: 'Ollama', models: ollamaModels(home) },
    { id: 'lmstudio', label: 'LM Studio', models: lmStudioModels(home) },
    { id: 'huggingface', label: 'Hugging Face', models: huggingFaceModels(home) },
    { id: 'gguf', label: 'GGUF', models: looseModels(join(home, 'Models'), 'gguf') },
    { id: 'mlx', label: 'Safetensors', models: looseModels(join(home, 'Models'), 'mlx') },
    { id: 'gpt4all', label: 'GPT4All', models: looseModels(join(home, 'Library/Application Support/nomic.ai/GPT4All'), 'gguf') },
  ];
  return runtimes.map(r => ({ ...r, models: [...new Map(r.models.filter(m => m.bytes > 0 && Number.isSafeInteger(m.bytes))
    .map(m => [m.name, m])).values()] })).filter((r) => r.models.length > 0);
}

const entriesAsync = async (dir: string) => {
  try { return await readdirAsync(dir, { withFileTypes: true }); } catch { return []; }
};

async function dirBytesAsync(dir: string, budget = { files: 5_000 }, depth = 0): Promise<number> {
  if (depth > 8 || budget.files <= 0) return 0;
  let total = 0;
  for (const e of await entriesAsync(dir)) {
    if (budget.files-- <= 0) break;
    const p = join(dir, e.name);
    if (e.isDirectory()) total += await dirBytesAsync(p, budget, depth + 1);
    else if (e.isFile() && !/\.(?:incomplete|partial|part|tmp)$/i.test(e.name)) {
      try { total += (await statAsync(p)).size; } catch { /* vanished */ }
    }
  }
  return total;
}

async function ollamaModelsAsync(home: string): Promise<LocalModel[]> {
  const base = join(process.env.OLLAMA_MODELS || join(home, '.ollama', 'models'), 'manifests');
  const out: LocalModel[] = [];
  for (const reg of (await entriesAsync(base)).filter(e => e.isDirectory())) {
    for (const ns of (await entriesAsync(join(base, reg.name))).filter(e => e.isDirectory())) {
      for (const model of (await entriesAsync(join(base, reg.name, ns.name))).filter(e => e.isDirectory())) {
        for (const tag of await entriesAsync(join(base, reg.name, ns.name, model.name))) {
          if (!tag.isFile()) continue;
          try {
            const file = join(base, reg.name, ns.name, model.name, tag.name);
            if (tag.name.endsWith('.partial') || (await lstatAsync(file)).size > 1048576) continue;
            const m = JSON.parse(await readFileAsync(file, 'utf8')) as { layers?: { size?: number }[] };
            const bytes = (m.layers ?? []).reduce((s, l) => s + (Number(l.size) || 0), 0);
            out.push({ name: `${ns.name === 'library' ? '' : `${ns.name}/`}${model.name}:${tag.name}`, bytes });
          } catch { /* not a manifest */ }
        }
      }
    }
  }
  return out;
}

async function lmStudioModelsAsync(home: string): Promise<LocalModel[]> {
  const out: LocalModel[] = [];
  for (const base of [process.env.LM_STUDIO_MODELS || join(home, '.lmstudio', 'models'), join(home, '.cache', 'lm-studio', 'models')]) {
    for (const pub of (await entriesAsync(base)).filter(e => e.isDirectory())) {
      for (const model of await entriesAsync(join(base, pub.name))) {
        if (model.isDirectory()) out.push({ name: `${pub.name}/${model.name}`, bytes: await dirBytesAsync(join(base, pub.name, model.name)) });
      }
    }
  }
  return out;
}

async function huggingFaceModelsAsync(home: string): Promise<LocalModel[]> {
  const hub = process.env.HF_HUB_CACHE || join(process.env.HF_HOME || join(home, '.cache', 'huggingface'), 'hub');
  const dirs = (await entriesAsync(hub)).filter((e) => e.isDirectory() && e.name.startsWith('models--'));
  return Promise.all(dirs.map(async (e) => ({
    name: e.name.slice('models--'.length).replace('--', '/'),
    bytes: await dirBytesAsync(join(hub, e.name, 'blobs')),
  })));
}

async function looseModelsBothAsync(root: string): Promise<{ gguf: LocalModel[]; mlx: LocalModel[] }> {
  const gguf: LocalModel[] = [];
  const mlx: LocalModel[] = [];
  let budget = 3000;
  async function scan(dir: string, prefix: string, depth: number) {
    if (depth > 4 || budget <= 0) return;
    const files = await entriesAsync(dir);
    let mlxBytes = 0;
    let hasConfig = false;
    for (const e of files) {
      if (--budget < 0) return;
      if (e.name.startsWith('.')) continue;
      const file = join(dir, e.name);
      if (e.isDirectory()) await scan(file, prefix + e.name + '/', depth + 1);
      if (!e.isFile()) continue;
      if (e.name === 'config.json') hasConfig = true;
      try {
        if (/\.gguf$/i.test(e.name)) gguf.push({ name: prefix + e.name, bytes: (await statAsync(file)).size });
        else if (/\.safetensors$/i.test(e.name)) mlxBytes += (await statAsync(file)).size;
      } catch { /* Download moved during discovery. */ }
    }
    if (mlxBytes && hasConfig) mlx.push({ name: prefix.slice(0, -1) || 'Weights', bytes: mlxBytes });
  }
  await scan(root, '', 0);
  return { gguf, mlx };
}

const LOCAL_MODELS_TTL_MS = 45_000;
const localModelsCache = new Map<string, { value: LocalRuntime[]; at: number }>();
const localModelsInFlight = new Map<string, Promise<LocalRuntime[]>>();

export function localModelsAsync(home = homedir(), opts?: { readonly force?: boolean }): Promise<LocalRuntime[]> {
  const force = opts?.force === true;
  const cached = localModelsCache.get(home);
  if (!force && cached && Date.now() - cached.at < LOCAL_MODELS_TTL_MS) return Promise.resolve(cached.value);
  const pending = localModelsInFlight.get(home);
  if (!force && pending) return pending;
  const task = Promise.all([
    ollamaModelsAsync(home),
    lmStudioModelsAsync(home),
    huggingFaceModelsAsync(home),
    looseModelsBothAsync(join(home, 'Models')),
    looseModelsBothAsync(join(home, 'Library/Application Support/nomic.ai/GPT4All')),
  ]).then(([ollama, lmstudio, huggingface, loose, gpt4all]) => {
    const runtimes: LocalRuntime[] = [
      { id: 'ollama', label: 'Ollama', models: ollama },
      { id: 'lmstudio', label: 'LM Studio', models: lmstudio },
      { id: 'huggingface', label: 'Hugging Face', models: huggingface },
      { id: 'gguf', label: 'GGUF', models: loose.gguf },
      { id: 'mlx', label: 'Safetensors', models: loose.mlx },
      { id: 'gpt4all', label: 'GPT4All', models: gpt4all.gguf },
    ];
    const value = runtimes
      .map(r => ({ ...r, models: [...new Map(r.models.filter(m => m.bytes > 0 && Number.isSafeInteger(m.bytes)).map(m => [m.name, m])).values()] }))
      .filter((r) => r.models.length > 0);
    localModelsCache.set(home, { value, at: Date.now() });
    return value;
  }).finally(() => {
    if (localModelsInFlight.get(home) === task) localModelsInFlight.delete(home);
  });
  localModelsInFlight.set(home, task);
  return task;
}

/** Fast Ollama-only tag list (reuses the async inventory cache when fresh, otherwise reads only Ollama manifests). */
export function cachedOllamaModels(home = homedir()): string[] {
  const cached = localModelsCache.get(home);
  if (cached && Date.now() - cached.at < LOCAL_MODELS_TTL_MS) {
    return cached.value.find((r) => r.id === 'ollama')?.models.map((m) => m.name) ?? [];
  }
  return ollamaModels(home).filter(m => m.bytes > 0).map((m) => m.name);
}

/* ---------- sign in ---------- */

const appleScriptString = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** Builds the Terminal sign-in command for a CLI; Antigravity and Cursor log out first when switching accounts. */
export function signInCliCommand(
  agent: AgentId,
  bin: string,
  opts?: { readonly switchAccount?: boolean; readonly email?: string | null },
): string {
  const quoted = shellQuote(bin);
  const email = normalizeEmail(opts?.email);
  if (agent === 'gemini-cli' || agent === 'cursor') {
    return opts?.switchAccount ? `${quoted} logout; ${quoted} login` : `${quoted} login`;
  }
  if (agent === 'claude-code') {
    return `${quoted} auth login${email ? ` --email ${shellQuote(email)}` : ''}`;
  }
  const login: Record<'codex' | 'opencode', string> = {
    codex: 'login',
    opencode: 'auth login',
  };
  return `${quoted} ${login[agent]}`;
}

function openTerminalCommand(command: string): Promise<{ ok: boolean; reason?: string }> {
  const script = `tell application "Terminal"\n activate\n do script ${appleScriptString(command)}\nend tell`;
  invalidateAgentAccountsCache();
  return new Promise((resolve) => {
    execFile('osascript', ['-e', script], { timeout: 15_000 }, (err) =>
      resolve(err ? { ok: false, reason: 'Could not open Terminal.' } : { ok: true }),
    );
  });
}

/** Opens Terminal running the CLI's own login (a browser sign-in the user completes). */
export async function agentSignIn(
  id: unknown,
  opts?: { readonly switchAccount?: boolean; readonly email?: string | null },
): Promise<{ ok: boolean; reason?: string }> {
  if (typeof id !== 'string' || !Object.hasOwn(binaries, id)) return { ok: false, reason: 'Unknown agent.' };
  const agent = id as AgentId;
  const bin = binaries[agent]();
  if (!bin) return { ok: false, reason: 'CLI not installed.' };
  let switchAccount = opts?.switchAccount === true;
  if (opts?.switchAccount === undefined) {
    if (agent === 'gemini-cli') {
      const status = await run(bin, ['login', '--status'], {}, { combine: true });
      switchAccount = Boolean(agyLoginInfo(status).method);
    } else if (agent === 'cursor') {
      const status = await run(bin, ['status'], {}, { combine: true });
      switchAccount = Boolean(accountStatus('cursor', status));
    }
  }
  const email = normalizeEmail(opts?.email);
  const cliCmd = signInCliCommand(agent, bin, { switchAccount, email });
  const command = email
    ? `printf '%s\\n' ${shellQuote(`Sign in with ${email} in your browser, then return to SkimpCode.`)}; ${cliCmd}`
    : cliCmd;
  return openTerminalCommand(command);
}

const EMAIL_BUNDLE_AGENTS: readonly ('claude-code' | 'codex' | 'gemini-cli' | 'cursor')[] = [
  'claude-code',
  'codex',
  'gemini-cli',
  'cursor',
];

const EMAIL_AGENT_LABELS: Readonly<Record<(typeof EMAIL_BUNDLE_AGENTS)[number], string>> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  'gemini-cli': 'Antigravity',
  cursor: 'Cursor',
};

export interface EmailConnectPlan {
  readonly email: string;
  readonly steps: readonly { readonly agent: AgentId; readonly label: string; readonly command: string }[];
  readonly skippedActiveElsewhere: readonly AgentId[];
}

/** Plans the CLI login commands needed to connect `email` across installed agents without overwriting unrelated logins. */
export async function planEmailConnect(
  rawEmail: unknown,
  opts?: {
    readonly providers?: readonly AgentId[];
    readonly switchSingleSession?: boolean;
    readonly file?: string;
    readonly openTerminal?: boolean;
  },
): Promise<EmailConnectPlan> {
  const email = normalizeEmail(rawEmail);
  if (!email) throw new Error('Enter a valid email address.');
  const file = opts?.file ?? accountsFile();
  addSavedEmail(email, file);

  const wanted = opts?.providers?.length
    ? EMAIL_BUNDLE_AGENTS.filter((id) => opts.providers!.includes(id))
    : EMAIL_BUNDLE_AGENTS;

  const [accts, claudeLogins, codexLogins] = await Promise.all([
    agentAccounts({ force: true }),
    probeAgentLogins('claude-code', { force: true, file }),
    probeAgentLogins('codex', { force: true, file }),
  ]);

  const steps: { agent: AgentId; label: string; command: string }[] = [];
  const skippedActiveElsewhere: AgentId[] = [];

  for (const agent of wanted) {
    const bin = binaries[agent]();
    if (!bin) continue;
    const label = EMAIL_AGENT_LABELS[agent];

    if (agent === 'claude-code' || agent === 'codex') {
      const rows = agent === 'claude-code' ? claudeLogins : codexLogins;
      if (rows.some((r) => r.signedIn && r.email?.toLowerCase() === email)) continue;
      const primary = rows.find((r) => !r.dir);
      if (!primary?.signedIn) {
        steps.push({ agent, label, command: signInCliCommand(agent, bin, { email }) });
        continue;
      }
      // Primary is already signed in to another email — reuse an unsigned profile for this email or create a new one.
      const existing = rows.find(
        (r) =>
          Boolean(r.dir) &&
          !r.signedIn &&
          (r.targetEmail?.toLowerCase() === email || r.label.toLowerCase() === email),
      );
      const dir = existing?.dir ?? addAccount(agent, email, file, { email, bin }).account.dir!;
      steps.push({ agent, label, command: signInCommand(agent, dir, { bin, email }) });
      continue;
    }

    const current = accts.find((a) => a.id === agent);
    if (current?.signedIn && current.email?.toLowerCase() === email) continue;
    if (current?.signedIn && !opts?.switchSingleSession) {
      skippedActiveElsewhere.push(agent);
      continue;
    }
    steps.push({
      agent,
      label,
      command: signInCliCommand(agent, bin, { switchAccount: Boolean(current?.signedIn), email }),
    });
  }

  return { email, steps, skippedActiveElsewhere };
}

/** Saves `email` and opens one guided Terminal session to sign in any missing installed CLIs for that email. */
export async function connectEmailAccounts(
  rawEmail: unknown,
  opts?: {
    readonly providers?: readonly AgentId[];
    readonly switchSingleSession?: boolean;
    readonly file?: string;
  },
): Promise<{ ok: boolean; started: AgentId[]; skippedActiveElsewhere: AgentId[]; reason?: string }> {
  let plan: EmailConnectPlan;
  try {
    plan = await planEmailConnect(rawEmail, opts);
  } catch (err) {
    return { ok: false, started: [], skippedActiveElsewhere: [], reason: err instanceof Error ? err.message : 'Invalid email.' };
  }
  if (plan.steps.length === 0) {
    invalidateAgentAccountsCache();
    return { ok: true, started: [], skippedActiveElsewhere: [...plan.skippedActiveElsewhere] };
  }
  const file = opts?.file ?? accountsFile();
  const dir = join(dirname(file), 'accounts');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const scriptPath = join(dir, `connect-${Date.now().toString(36)}.command`);
  const lines = [
    '#!/bin/zsh -l',
    `printf '\\n=== Connecting %s in SkimpCode ===\\n' ${shellQuote(plan.email)}`,
    ...plan.steps.flatMap((s, idx) => [
      `printf '\\n[%d/%d] %s — sign in with %s in your browser:\\n' ${idx + 1} ${plan.steps.length} ${shellQuote(s.label)} ${shellQuote(plan.email)}`,
      s.command,
    ]),
    `printf '\\nFinished. Return to SkimpCode — accounts for %s will appear automatically.\\n' ${shellQuote(plan.email)}`,
    '',
  ];
  writeFileSync(scriptPath, lines.join('\n'), { mode: 0o700 });
  chmodSync(scriptPath, 0o700);
  const res = await openTerminalCommand(shellQuote(scriptPath));
  return {
    ok: res.ok,
    started: res.ok ? plan.steps.map((s) => s.agent) : [],
    skippedActiveElsewhere: [...plan.skippedActiveElsewhere],
    ...(res.reason ? { reason: res.reason } : {}),
  };
}
