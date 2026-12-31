// Extra logins for agents that bill per account: each is a profile folder the agent CLI reads its sign-in from
// (Claude Code: CLAUDE_CONFIG_DIR, Codex: CODEX_HOME). Your normal login is always the first account.
// When a turn hits a usage limit, the next account takes the same turn before SkimpCode moves to another agent.
// Which login takes a turn, and what is known about each, is shared with the terminal: shared/agent-runtime/logins.mjs.
import { chmodSync, lstatSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { writeSaved } from '../shared/saved-data.mjs';
import {
  accountKey,
  accountsFile,
  DEFAULT_ACCOUNT,
  isSupportedAgent,
  listAccounts,
  normalizeEmail,
  readState,
  readStore,
  writeState,
  type AgentAccount,
  type StoredAccountsFile,
} from '../shared/agent-runtime/logins.mjs';

export {
  ACCOUNT_ENV,
  accountEnv,
  accountOrder,
  accountsFile,
  accountStatus,
  listAccounts,
  markGood,
  markOut,
  markSignedOut,
  normalizeEmail,
  threadFromOtherAccount,
} from '../shared/agent-runtime/logins.mjs';
export type { AccountStatus, AgentAccount, SupportedAgent } from '../shared/agent-runtime/logins.mjs';

/**
 * The last resort once every Claude login is out of usage: the user's own Anthropic API key, billed per token.
 * It gets its own profile folder with no login in it, because a signed-in Claude Code (2.1.353) ignores
 * ANTHROPIC_API_KEY and keeps billing the plan.
 */
export function apiKeyAccount(apiKey: string, file = accountsFile()): AgentAccount {
  const dir = join(dirname(file), 'accounts', 'claude-code-api');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return { id: 'api', label: 'Anthropic API key (pay per token)', dir, apiKey };
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function writeStore(file: string, store: StoredAccountsFile): void {
  const payload: Record<string, unknown> = { ...store.accounts };
  if (store.emails.length > 0) payload.emails = store.emails;
  writeSaved(file, payload);
}

export function listSavedEmails(file = accountsFile()): string[] {
  return readStore(file).emails;
}

export function addSavedEmail(rawEmail: string, file = accountsFile()): string[] {
  const email = normalizeEmail(rawEmail);
  if (!email) throw new Error('Enter a valid email address.');
  const store = readStore(file);
  if (!store.emails.includes(email)) {
    store.emails = [...store.emails, email];
    writeStore(file, store);
  }
  return store.emails;
}

export function removeSavedEmail(rawEmail: string, file = accountsFile()): string[] {
  const email = normalizeEmail(rawEmail);
  const store = readStore(file);
  if (!email) return store.emails;
  const next = store.emails.filter((e) => e !== email);
  if (next.length !== store.emails.length) {
    store.emails = next;
    writeStore(file, store);
  }
  return store.emails;
}

/** Makes a fresh profile folder for a new login and returns the command that signs it in. */
function isManagedProfileDir(file: string, dir: string): boolean {
  const accountsRoot = resolve(dirname(file), 'accounts');
  const candidate = resolve(dir);
  if (!candidate.startsWith(accountsRoot + sep)) return false;
  const stat = lstatSync(candidate, { throwIfNoEntry: false });
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) return false;
  try {
    const realRoot = realpathSync(accountsRoot);
    const realCandidate = realpathSync(candidate);
    return realCandidate.startsWith(realRoot + sep);
  } catch {
    return false;
  }
}

export function addAccount(
  agent: string,
  label: string,
  file = accountsFile(),
  opts?: { readonly email?: string | null; readonly bin?: string | null },
): { account: AgentAccount; signIn: string } {
  if (!isSupportedAgent(agent)) throw new Error(`${agent} has no separate accounts`);
  const store = readStore(file);
  const list = store.accounts[agent] ?? [];
  let id = `acct_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  while (list.some((a) => a.id === id)) {
    id = `acct_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  }
  const dir = join(dirname(file), 'accounts', `${agent}-${id}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const email = normalizeEmail(opts?.email) ?? normalizeEmail(label);

  const account: AgentAccount = {
    id,
    label: label.trim() || email || `Account ${list.length + 2}`,
    dir,
    ...(email ? { email } : {}),
  };
  store.accounts[agent] = [...list, account];
  if (email && !store.emails.includes(email)) store.emails = [...store.emails, email];
  writeStore(file, store);
  return { account, signIn: signInCommand(agent, dir, { bin: opts?.bin, email }) };
}

export function removeAccount(
  agent: string,
  id: string,
  file = accountsFile(),
  { deleteProfileDir = false }: { deleteProfileDir?: boolean } = {},
): void {
  if (id === DEFAULT_ACCOUNT.id) return;
  const store = readStore(file);
  const list = store.accounts[agent] ?? [];
  const target = list.find((a) => a.id === id);
  if (!target) return;

  store.accounts[agent] = list.filter((a) => a.id !== id);
  writeStore(file, store);

  // Purge associated runtime state so stale usage/threads don't linger.
  const state = readState(file);
  const k = accountKey(agent, id);
  delete state.out[k];
  delete state.signedOut[k];
  state.usage = state.usage.filter((u) => u.a !== k);
  for (const [tKey, owner] of Object.entries(state.threads)) {
    if (owner === k || (!tKey.includes(':') && owner === id)) delete state.threads[tKey];
  }
  writeState(file, state, Date.now());

  if (deleteProfileDir && target.dir && isManagedProfileDir(file, target.dir)) {
    rmSync(target.dir, { recursive: true, force: true });
  }
}

export function signInCommand(
  agent: string,
  dir: string,
  opts?: { readonly bin?: string | null; readonly email?: string | null },
): string {
  const quotedDir = shellQuote(dir);
  const email = normalizeEmail(opts?.email);
  if (agent === 'codex') {
    const cmd = opts?.bin ? shellQuote(opts.bin) : 'codex';
    return `CODEX_HOME=${quotedDir} ${cmd} login`;
  }
  if (agent === 'claude-code') {
    if (opts?.bin || email) {
      const cmd = opts?.bin ? shellQuote(opts.bin) : 'claude';
      return `CLAUDE_CONFIG_DIR=${quotedDir} ${cmd} auth login${email ? ` --email ${shellQuote(email)}` : ''}`;
    }
    return `CLAUDE_CONFIG_DIR=${quotedDir} claude /login`;
  }
  throw new Error(`${agent} has no separate accounts`);
}

/** Writes a Terminal script that signs this login in; opening it runs the agent's own login flow. */
export function signInScript(
  agent: string,
  id: string,
  file = accountsFile(),
  opts?: { readonly bin?: string | null; readonly email?: string | null },
): string {
  const account = listAccounts(agent, file).find((a) => a.id === id);
  if (!account?.dir) throw new Error('This login signs in from the agent itself.');
  mkdirSync(account.dir, { recursive: true, mode: 0o700 });

  const targetEmail = normalizeEmail(opts?.email) ?? account.email ?? normalizeEmail(account.label);
  const script = join(account.dir, 'sign-in.command');
  const message = targetEmail
    ? `Signing in ${targetEmail} for ${agent}. Select ${targetEmail} in your browser, then return to SkimpCode.`
    : `Signing in ${account.label} for ${agent}. Close this window when the agent says you are signed in.`;
  writeFileSync(
    script,
    `#!/bin/zsh -l\nprintf '%s\\n' ${shellQuote(message)}\n${signInCommand(agent, account.dir, { bin: opts?.bin, email: targetEmail })}\n`,
    { mode: 0o700 },
  );
  chmodSync(script, 0o700); // Ensure 0700 even if file already existed or umask masked writeFileSync
  return script;
}
