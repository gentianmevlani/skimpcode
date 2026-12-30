/**
 * Which login an agent runs on in the terminal. Extra Claude Code and Codex logins are added in SkimpCode for Mac
 * (Settings, Providers & keys). The record of what each login can still do is shared with the app: shared/agent-runtime/logins.mjs.
 */
import { ACCOUNT_ENV, accountEnv, accountOrder, accountStatus, listAccounts, markGood, markOut, markSignedOut } from '../../shared/agent-runtime/logins.mjs';
import { resetTime } from '../../shared/agent-runtime/limits.mjs';

const AGENT = { claude: 'claude-code', agy: 'gemini-cli' };
const PLANS = ['claude', 'codex', 'agy'];
const agentOf = (provider) => AGENT[provider] ?? provider;
// A folder chosen in the environment is the only login to use.
const allowed = (provider, logins) => (process.env[ACCOUNT_ENV[agentOf(provider)] ?? ''] ? logins.filter(({ id }) => id === 'default') : logins);

export const countLogins = (provider) => allowed(provider, listAccounts(agentOf(provider))).length;
/** Logins to try, in order: the one that has the conversation `threadId`, then the least used. */
export const orderLogins = (provider, threadId) => allowed(provider, accountOrder(agentOf(provider), threadId));
export const loginEnv = (provider, login) => (login ? accountEnv(agentOf(provider), login) : {});

/** Each login's limit, `{ resetAt, retryAt }`, by login id. Logins that may be used are left out. */
export const loginLimits = (provider) =>
  new Map(accountStatus(agentOf(provider)).filter(({ retryAt }) => retryAt).map(({ id, resetAt, retryAt }) => [id, { resetAt, retryAt }]));

/** Saves a limit and returns it. An API key without a stated reset is tried again soon, since its limits are short. */
export const saveLimit = (provider, id, message, now = Date.now()) =>
  markOut(agentOf(provider), id, now, undefined, resetTime(message, now), PLANS.includes(provider) ? undefined : 5 * 60_000);
export const saveSignedOut = (provider, id) => markSignedOut(agentOf(provider), id);

/** Saves a turn that worked. Agents with one login that was not out have nothing to save. */
export function saveGood(provider, id, run) {
  const status = accountStatus(agentOf(provider));
  if (status.length > 1 || status[0].status !== 'ready') markGood(agentOf(provider), id, run);
}
