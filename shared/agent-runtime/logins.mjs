/**
 * The logins of each agent, and what is known about them: which are out of usage or signed out, how much each used
 * lately, and which login made each agent conversation. The terminal, the desktop app and background agents all read
 * and write this one record, so a limit that one of them hits is not hit again by the others.
 *
 * A login is a profile folder the agent CLI reads its sign-in from. Your normal login is always the first.
 * Agents go by the desktop app's names here: `claude-code`, `codex`, `gemini-cli`. API keys use their provider's name.
 */
import { readFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join } from 'node:path';
import { readSaved, writeSaved } from '../saved-data.mjs';

export const ACCOUNT_ENV = { 'claude-code': 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME' };
export const DEFAULT_ACCOUNT = { id: 'default', label: 'Your login' };

const MINUTE = 60_000;
const WINDOW_MS = 5 * 60 * MINUTE; // the agents' usage windows are 5 hours
const COOLDOWN_MS = 30 * MINUTE;
const RETRY_MS = 6 * 60 * MINUTE;
const MAX_THREADS = 500;

export const isSupportedAgent = (agent) => Object.hasOwn(ACCOUNT_ENV, agent);
const isPlainObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

export function normalizeEmail(raw) {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().replace(/[.,;:]+$/, '');
  if (!clean || clean.length >= 180 || /^(?:sk-|Bearer)/i.test(clean)) return null;
  return /^[^\s@'"\\`]+@[^\s@'"\\`]+\.[^\s@'"\\`]+$/.test(clean) ? clean.toLowerCase() : null;
}

export function accountsFile(home = os.homedir()) {
  return process.env.ISLX_ACCOUNTS_FILE || join(home, '.islx-commercial', 'agent-accounts.json');
}

/** The saved logins and email addresses. */
export function readStore(file) {
  const raw = readSaved(file, 'agent logins') ?? {};
  const accounts = {};
  for (const [agent, list] of Object.entries(raw)) {
    if (!isSupportedAgent(agent) || !Array.isArray(list)) continue;
    accounts[agent] = list
      .filter((a) => isPlainObject(a) && typeof a.id === 'string' && a.id !== DEFAULT_ACCOUNT.id && typeof a.dir === 'string' && a.dir)
      .map((a) => {
        const email = normalizeEmail(a.email);
        return { id: a.id, label: typeof a.label === 'string' && a.label.trim() ? a.label.trim() : a.id, dir: a.dir, ...(email ? { email } : {}) };
      });
  }
  const emails = [];
  for (const item of Array.isArray(raw.emails) ? raw.emails : []) {
    const clean = normalizeEmail(item);
    if (clean && !emails.includes(clean)) emails.push(clean);
  }
  return { accounts, emails };
}

export function listAccounts(agent, file = accountsFile()) {
  return [DEFAULT_ACCOUNT, ...(isSupportedAgent(agent) ? (readStore(file).accounts[agent] ?? []) : [])];
}

/** What the agent CLI needs in its environment to run on this login. */
export function accountEnv(agent, account) {
  if (!isSupportedAgent(agent) || !account.dir) return {};
  return { [ACCOUNT_ENV[agent]]: account.dir, ...(account.apiKey ? { ANTHROPIC_API_KEY: account.apiKey } : {}) };
}

const stateFile = (file) => join(dirname(file), 'agent-accounts-state.json');

const mapOf = (v, valid) => Object.fromEntries(Object.entries(isPlainObject(v) ? v : {}).filter(([, value]) => valid(value)));

/**
 * `out` says when to try a login again and `resets` when its limit ends, if the agent said so. `threads` says which
 * login made an agent's conversation, since only that login can resume it.
 */
export function readState(file) {
  let raw = {};
  try {
    raw = JSON.parse(readFileSync(stateFile(file), 'utf8'));
  } catch {
    /* Nothing known yet. */
  }
  const saved = isPlainObject(raw) ? raw : {};
  return {
    threads: mapOf(saved.threads, (v) => typeof v === 'string'),
    usage: (Array.isArray(saved.usage) ? saved.usage : []).filter((u) => isPlainObject(u) && typeof u.a === 'string' && Number.isFinite(u.t) && Number.isFinite(u.n)),
    out: mapOf(saved.out, Number.isFinite),
    resets: mapOf(saved.resets, Number.isFinite),
    signedOut: mapOf(saved.signedOut, Number.isFinite),
  };
}

export function writeState(file, state, now) {
  state.usage = state.usage.filter((u) => now - u.t < WINDOW_MS);
  for (const [key, until] of Object.entries(state.out)) if (until <= now) delete state.out[key];
  for (const key of Object.keys(state.resets)) if (!state.out[key]) delete state.resets[key];
  const threads = Object.entries(state.threads);
  if (threads.length > MAX_THREADS) state.threads = Object.fromEntries(threads.slice(-MAX_THREADS));
  writeSaved(stateFile(file), state);
}

/**
 * Changes the record.
 * ponytail: no lock between the app and the terminal. When both write at the same moment one change is lost, and the
 * next turn on that login finds it out again. Use a lock file if that turns out to matter.
 */
function update(file, now, change) {
  const state = readState(file);
  change(state);
  try {
    writeState(file, state, now);
  } catch {
    /* Not saved, for example on a read-only disk. It costs one more try, never the turn. */
  }
}

/** A folder chosen in the environment is another login than your normal one, with its own quota. */
export const accountKey = (agent, id) => {
  const chosen = id === DEFAULT_ACCOUNT.id && process.env[ACCOUNT_ENV[agent] ?? ''];
  return chosen ? `${agent}:${id}@${chosen}` : `${agent}:${id}`;
};
const threadKey = (agent, thread) => `${agent}:${thread}`;

/** The login that made this conversation. Older records have no agent in the key. */
function getThreadOwner(state, agent, thread) {
  if (!thread) return undefined;
  const scoped = state.threads[threadKey(agent, thread)];
  if (scoped) return scoped.startsWith(`${agent}:`) ? scoped.slice(agent.length + 1) : scoped;
  return state.threads[thread];
}

/** Tokens spent per login in the last 5 hours. Cached input counts a tenth. */
function recentByKey(state, now) {
  const totals = new Map();
  for (const u of state.usage) if (now - u.t < WINDOW_MS) totals.set(u.a, (totals.get(u.a) ?? 0) + u.n);
  return totals;
}

/**
 * Logins in the order to try. A conversation stays on the login that started its agent thread (so the thread
 * resumes and its prompt cache holds); a new one goes to the login that used the least in the last 5 hours,
 * which spreads work across logins. Out-of-usage logins sort behind ready ones; signed-out logins sort last.
 */
export function accountOrder(agent, thread, now = Date.now(), file = accountsFile()) {
  const state = readState(file);
  const owner = getThreadOwner(state, agent, thread);
  const totals = recentByKey(state, now);
  const penalty = (a) => {
    const key = accountKey(agent, a.id);
    return ((state.out[key] ?? 0) > now ? 1 : 0) + (state.signedOut[key] ? 2 : 0);
  };
  return listAccounts(agent, file).sort(
    (a, b) =>
      penalty(a) - penalty(b) ||
      Number(b.id === owner) - Number(a.id === owner) ||
      (totals.get(accountKey(agent, a.id)) ?? 0) - (totals.get(accountKey(agent, b.id)) ?? 0),
  );
}

/**
 * Remembers that a login is out of usage. It is tried again at the reset, or after 6 hours at most: a limit can end
 * early when the user upgrades or buys credits. Without a stated reset it waits for `wait`.
 */
export function markOut(agent, id, now = Date.now(), file = accountsFile(), resetAt = null, wait = COOLDOWN_MS) {
  const known = resetAt && resetAt > now ? resetAt : null;
  const limit = { resetAt: known, retryAt: Math.min(known ?? now + wait, now + RETRY_MS) };
  update(file, now, (state) => {
    const key = accountKey(agent, id);
    state.out[key] = limit.retryAt;
    if (known) state.resets[key] = known;
    else delete state.resets[key];
  });
  return limit;
}

export function markSignedOut(agent, id, now = Date.now(), file = accountsFile()) {
  update(file, now, (state) => { state.signedOut[accountKey(agent, id)] = now; });
}

/** Remembers a turn that worked: the login is fine, it owns this conversation, and it used this much. */
export function markGood(agent, id, run = {}, now = Date.now(), file = accountsFile()) {
  update(file, now, (state) => {
    const key = accountKey(agent, id);
    delete state.out[key];
    delete state.signedOut[key];
    if (run.thread) {
      // Delete first, so that adding it again makes it the newest and it is dropped last.
      delete state.threads[threadKey(agent, run.thread)];
      delete state.threads[run.thread];
      state.threads[threadKey(agent, run.thread)] = `${agent}:${id}`;
    }
    const tokens = Math.max(0, Number(run.tokens) || 0);
    const cached = Math.min(tokens, Math.max(0, Number(run.cached) || 0));
    const weighted = Math.round(tokens - cached + cached / 10);
    if (weighted > 0) state.usage.push({ a: key, t: now, n: weighted });
  });
}

/**
 * True when this thread was made under another login (so it cannot be resumed under this one).
 * Pass `agent` when available so scoped thread keys match; falls back to scanning legacy/scoped entries.
 */
export function threadFromOtherAccount(thread, id, file = accountsFile(), agent) {
  if (!thread) return false;
  const state = readState(file);
  // Single-login threads predate ownership tracking. Never pass them to an alternate profile.
  if (agent) return (getThreadOwner(state, agent, thread) ?? DEFAULT_ACCOUNT.id) !== id;
  for (const [key, owner] of Object.entries(state.threads)) {
    if (key === thread || key.endsWith(`:${thread}`)) return owner.slice(owner.indexOf(':') + 1) !== id;
  }
  return false;
}

/** Per login: whether it can take work now, when a limit ends and when it is tried again, and its use in the last 5 hours. */
export function accountStatus(agent, now = Date.now(), file = accountsFile()) {
  const state = readState(file);
  const totals = recentByKey(state, now);
  return listAccounts(agent, file).map((a) => {
    const key = accountKey(agent, a.id);
    const retryAt = (state.out[key] ?? 0) > now ? state.out[key] : null;
    return {
      id: a.id,
      status: state.signedOut[key] ? 'signed-out' : retryAt ? 'out' : 'ready',
      outUntil: retryAt && (state.resets[key] ?? retryAt),
      resetAt: retryAt && (state.resets[key] ?? null),
      retryAt,
      recentTokens: totals.get(key) ?? 0,
    };
  });
}
