/**
 * User-configurable lifecycle hooks (`SessionStart`, `UserPromptSubmit`, `PreToolUse`,
 * `PostToolUse`, `Notification`, `Stop`).
 *
 * Compatible with `.skimpcode/hooks.json`, global `~/.skimpcode/hooks.json`, and
 * Claude Code's `.claude/settings.json` / `.claude/settings.local.json` `hooks` map.
 *
 * Convention:
 *   - Command hook receives the JSON event on stdin (never interpolated into a shell string).
 *   - Exit code 2 blocks the action (matching Claude Code).
 *   - Exit code 0 may output JSON `{ decision: "block"|"deny"|"allow", continue: false, reason, additionalContext }`.
 *   - HTTP hooks allow `https:` or loopback `http:` only (preventing accidental SSRF to private LAN/metadata).
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import os from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { spawnTree, stopTree } from './process-tree.mjs';
import { readSaved, writeSaved } from './saved-data.mjs';

export const LIFECYCLE_HOOK_EVENTS = Object.freeze([
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'Notification',
  'Stop',
]);

const EVENT_SET = new Set(LIFECYCLE_HOOK_EVENTS);
const MAX_HOOKS_PER_EVENT = 32;
const MAX_OUTPUT_BYTES = 64_000;
const DEFAULT_CMD_TIMEOUT_SEC = 10;
const DEFAULT_HTTP_TIMEOUT_SEC = 5;
const MAX_TIMEOUT_SEC = 60;

/** A hooks file, or null when there is none. One that cannot be read throws: hooks must not stop applying unnoticed. */
function readJson(file, name = file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw new Error(`${name} cannot be read: ${err.message}`);
  }
  if (!text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`${name} is not valid JSON: ${err.message}`);
  }
}

function clampTimeoutSec(raw, fallback) {
  const n = typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback;
  return Math.max(0.5, Math.min(MAX_TIMEOUT_SEC, n));
}

function isAllowedHookUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (u.protocol === 'https:') return true;
    if (u.protocol === 'http:') {
      const h = u.hostname.toLowerCase();
      return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
    }
    return false;
  } catch {
    return false;
  }
}

/** One hook as SkimpCode runs it, or null for a kind it does not have. */
function toHook(h, event, source, matcher) {
  const common = { event, source, matcher };
  if (h.type === 'http') {
    if (typeof h.url !== 'string' || !isAllowedHookUrl(h.url)) return null;
    const headers = {};
    if (h.headers && typeof h.headers === 'object') {
      for (const [k, v] of Object.entries(h.headers)) {
        if (typeof v === 'string' && !/[\r\n]/.test(k) && !/[\r\n]/.test(v)) headers[k] = v;
      }
    }
    return { ...common, type: 'http', url: h.url, headers, timeoutSec: clampTimeoutSec(h.timeout, DEFAULT_HTTP_TIMEOUT_SEC), failClosed: h.failClosed === true };
  }
  if (typeof h.command !== 'string' || !h.command.trim()) return null;
  return { ...common, type: 'command', command: h.command, timeoutSec: clampTimeoutSec(h.timeout, DEFAULT_CMD_TIMEOUT_SEC), failClosed: h.failClosed === true };
}

const isClaudeFile = (source) => source.startsWith('.claude/');
const hashOf = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Text from a repository, with line breaks, terminal codes and invisible characters spelled out, so it cannot hide what it says. */
export const printable = (text) => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (c) => (c === '\n' ? '\\n' : `\\u{${c.codePointAt(0).toString(16)}}`));

/** What a hook runs, for the user to judge. One with more to it than a command or an address is shown whole. */
function shownHook(h) {
  const { type = 'command', matcher: _matcher, timeout: _timeout, failClosed: _failClosed, statusMessage: _statusMessage, ...rest } = h;
  const key = { command: 'command', http: 'url' }[type];
  return Object.keys(rest).join() === key && typeof rest[key] === 'string' ? rest[key] : JSON.stringify(h);
}

/** Adds the hooks in one file to `bucket`, and returns each command in it that SkimpCode or Claude Code would run. */
function readHooks(doc, source, bucket) {
  const commands = [];
  const nested = doc?.hooks && typeof doc.hooks === 'object' && !Array.isArray(doc.hooks);
  const map = (nested ? doc.hooks : doc) ?? {};
  // Claude Code has events and kinds of hook that SkimpCode does not.
  const events = nested && isClaudeFile(source) ? new Set([...LIFECYCLE_HOOK_EVENTS, ...Object.keys(map)]) : LIFECYCLE_HOOK_EVENTS;
  for (const event of events) {
    const target = bucket.get(event) ?? [];
    for (const entry of Array.isArray(map[event]) ? map[event] : []) {
      if (!entry || typeof entry !== 'object') continue;
      const matcher = typeof entry.matcher === 'string' && entry.matcher.length <= 200 ? entry.matcher : '';
      for (const h of Array.isArray(entry.hooks) ? entry.hooks : [entry]) {
        if (!h || typeof h !== 'object') continue;
        const hook = target.length < MAX_HOOKS_PER_EVENT ? toHook(h, event, source, matcher) : null;
        if (hook) target.push(hook);
        else if (!isClaudeFile(source)) continue;
        commands.push({
          source,
          name: printable(matcher ? `${event} [${matcher}]` : event),
          command: printable(shownHook(h)),
          hash: hashOf([source, event, entry.matcher, h]),
        });
      }
    }
  }
  return commands;
}

/** Claude Code settings that run nothing and open nothing up. Any other one needs the user's word, like a hook. */
const HARMLESS_CLAUDE_SETTINGS = new Set([
  '$schema', 'model', 'outputStyle', 'language', 'includeCoAuthoredBy', 'attribution', 'cleanupPeriodDays', 'respectGitignore',
  // SkimpCode gives Claude its MCP servers itself.
  'enableAllProjectMcpServers', 'enabledMcpjsonServers', 'disabledMcpjsonServers',
  // SkimpCode sets the mode, and Claude ignores an allow list in a folder the user has not trusted in Claude itself.
  'permissions.allow', 'permissions.ask', 'permissions.deny', 'permissions.defaultMode', 'permissions.disableBypassPermissionsMode',
]);

/** The settings in a Claude Code file that run a command or change what an agent can reach. */
function readClaudeSettings({ hooks: _hooks, permissions, ...settings }, source) {
  const rights = Object.entries(permissions ?? {}).map(([name, value]) => [`permissions.${name}`, value]);
  return [...Object.entries(settings), ...rights]
    .filter(([name]) => !HARMLESS_CLAUDE_SETTINGS.has(name))
    .map(([name, value]) => ({ source, name: printable(name), command: printable(JSON.stringify(value)), hash: hashOf([source, name, value]) }));
}

const realPath = (path) => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

/** The checkout a git worktree belongs to. `sure` when git wrote it down on both sides: a folder can claim anything. */
function mainCheckout(dir) {
  try {
    const admin = resolve(dir, readFileSync(join(dir, '.git'), 'utf8').match(/^gitdir: (.+)$/m)[1]);
    const common = resolve(admin, readFileSync(join(admin, 'commondir'), 'utf8').trim());
    const back = resolve(admin, readFileSync(join(admin, 'gitdir'), 'utf8').trim());
    if (basename(common) === '.git') return { main: realPath(dirname(common)), sure: realPath(back) === join(dir, '.git') };
  } catch {
    // An ordinary checkout, where .git is a folder, or a submodule.
  }
  return { main: dir, sure: true };
}

/** The name a folder's trust is kept under, and the checkout whose local settings Claude Code reads for it. */
function locate(root) {
  const here = realPath(root);
  for (let dir = here; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) {
      const { main, sure } = mainCheckout(dir);
      return { main, key: sure ? join(main, relative(dir, here)) : here };
    }
    if (dir === dirname(dir)) return { main: here, key: here };
  }
}

const AGY_FOLDERS = ['.agents', '.agent', '_agents', '_agent'];
const AGY_FILES = ['hooks.json', 'mcp_config.json', 'mcp.json'];
const RUNS_NOTHING = /^\s*(\{\s*("mcpServers"\s*:\s*\{\s*\}\s*)?\})?\s*$/;

/**
 * The files with commands that Antigravity (`agy`) runs by itself in a folder: hooks and MCP servers, also those in plugins.
 * Whole files as they are written, because its parser and JavaScript's can read the same text differently.
 */
function readAgyCommands(root) {
  const here = realPath(root);
  const folders = [here];
  while (folders.at(-1) !== dirname(folders.at(-1))) folders.push(dirname(folders.at(-1)));
  // It stops at the top of the repository, but not at every `.git` that git would refuse, so look up to the last one.
  const top = folders.findLastIndex((dir) => existsSync(join(dir, '.git')));
  const commands = [];
  const lists = []; // files that load plugins from other folders
  for (const base of folders.slice(0, Math.max(top, 0) + 1).flatMap((dir) => AGY_FOLDERS.map((name) => join(dir, name)))) {
    let plugins = [];
    try {
      plugins = readdirSync(join(base, 'plugins')).map((name) => join(base, 'plugins', name));
    } catch {
      // No plugins.
    }
    const read = (file) => {
      try {
        const text = readFileSync(file, 'utf8');
        return RUNS_NOTHING.test(text) ? '' : text;
      } catch {
        return ''; // not there, or agy cannot read it either
      }
    };
    if (read(join(base, 'plugins.json'))) lists.push(relative(here, join(base, 'plugins.json')));
    for (const file of [base, ...plugins].flatMap((dir) => AGY_FILES.map((name) => join(dir, name)))) {
      const text = read(file);
      const source = relative(here, file);
      if (text) commands.push({ source, name: 'Antigravity', command: printable(text.trim().replace(/\s+/g, ' ')), hash: hashOf([source, text]) });
    }
  }
  return { commands, lists };
}

/** Everything a repository would run here, read once: SkimpCode's hooks, and all commands there are for the user to allow. */
function readWorkspaceHooks(root) {
  const { main, key } = locate(root);
  const found = { key, hooks: emptyBucket(), commands: [], problems: [] };
  const local = '.claude/settings.local.json';
  const files = [['.claude/settings.json', root], [local, root], ['.skimpcode/hooks.json', root]];
  if (main !== realPath(root)) files.push([local, main, 'read by Claude Code only']);
  for (const [source, folder, claudeOnly] of files) {
    try {
      const doc = readJson(join(folder, source), source);
      if (!doc) continue;
      found.commands.push(...readHooks(doc, source, claudeOnly ? emptyBucket() : found.hooks));
      if (isClaudeFile(source)) found.commands.push(...readClaudeSettings(doc, source));
    } catch (err) {
      found.problems.push(err.message);
    }
  }
  found.commands.push(...readAgyCommands(root).commands);
  return found;
}

const trustFile = () => join(os.homedir(), '.skimpcode', 'trusted-hooks.json');

/** What the user allowed, by folder. One that cannot be read allows nothing. */
function readTrust() {
  return readSaved(trustFile(), 'list of projects whose commands you allowed') ?? {};
}

function isTrusted({ key, commands, problems }) {
  if (process.env.SKIMPCODE_TRUST_HOOKS === '1') return true;
  if (problems.length) return false;
  if (!commands.length) return true;
  const allowed = readTrust()[key];
  return Array.isArray(allowed) && commands.every((c) => allowed.includes(c.hash));
}

/**
 * What a repository would run on this computer, and whether the user allowed all of it. A cloned repository must not run
 * its commands just because someone opened it, so they are skipped until then, and again when they change.
 */
export function inspectWorkspaceHooks(root) {
  const found = readWorkspaceHooks(root);
  return { count: found.commands.length, commands: found.commands, problems: found.problems, trusted: isTrusted(found) };
}

/** Allows exactly the commands the user was shown (from `inspectWorkspaceHooks`), or with null none at all. */
export function setWorkspaceHookTrust(root, shown) {
  if (shown?.problems.length) throw new Error(shown.problems.join('\n'));
  const { key } = locate(root);
  const { [key]: _before, ...others } = readTrust();
  writeSaved(trustFile(), shown ? { ...others, [key]: shown.commands.map((c) => c.hash) } : others);
}

/** For Claude Code's `--setting-sources`. It would run what a repository's settings say, so it gets them once they are allowed. */
export const claudeSettingSources = (root) => (inspectWorkspaceHooks(root).trusted ? 'project,local' : '');

/**
 * Why Antigravity may not start in a folder, or ''. It runs a repository's commands at once and has no switch to leave
 * them out, so it waits until they are allowed.
 */
export function agyProblem(root) {
  if (process.env.SKIMPCODE_TRUST_HOOKS === '1') return '';
  const agy = readAgyCommands(root);
  // ponytail: such a project cannot be allowed at all. Follow the list, and show what it leads to, if people use one.
  if (agy.lists.length) return `Antigravity cannot be used in this project: ${printable(agy.lists[0])} loads plugins from other folders, and SkimpCode cannot show you what they run. Choose another model.`;
  if (isTrusted({ key: locate(root).key, commands: agy.commands, problems: [] })) return '';
  return 'Antigravity would run commands that came with this project, and you have not allowed them. Review them first (in the app: Permissions, Agent hooks; in a terminal: skimpcode hooks, then skimpcode hooks trust), or choose another model.';
}

const emptyBucket = () => new Map(LIFECYCLE_HOOK_EVENTS.map((e) => [e, []]));
const userHooksFile = () => join(os.homedir(), '.skimpcode', 'hooks.json');

/** The user's own hooks, which run in every project. `problem` says why they cannot be read; until that is fixed no turn starts. */
export function inspectUserHooks() {
  const file = userHooksFile();
  try {
    return { commands: readHooks(readJson(file), file, emptyBucket()), problem: '' };
  } catch (err) {
    return { commands: [], problem: err.message };
  }
}

/**
 * Loads merged lifecycle hooks from global and repository config files. A repository's own are left out until the user
 * allows them. Throws when a file with hooks that should apply cannot be read.
 */
export function loadLifecycleHooks({ workspaceRoot, globalConfigPath, includeGlobal = true, includeClaude = true, includeUntrusted = false } = {}) {
  const bucket = emptyBucket();
  if (includeGlobal) {
    const globalPath = globalConfigPath || userHooksFile();
    readHooks(readJson(globalPath), globalPath, bucket);
  }
  if (!workspaceRoot) return bucket;
  const found = readWorkspaceHooks(workspaceRoot);
  if (!includeUntrusted) {
    if (!isTrusted(found)) return bucket;
    if (found.problems.length) throw new Error(found.problems.join('\n'));
  }
  for (const [event, hooks] of found.hooks) bucket.get(event).push(...hooks.filter((h) => includeClaude || !isClaudeFile(h.source)));
  return bucket;
}

function matcherMatches(matcher, value) {
  if (!matcher || matcher === '*') return true;
  try {
    return new RegExp(matcher).test(String(value ?? ''));
  } catch {
    return matcher === String(value ?? '');
  }
}

function parseHookDecision(stdout) {
  const trimmed = String(stdout || '').trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object') return null;
    const blocked =
      parsed.decision === 'block' ||
      parsed.decision === 'deny' ||
      parsed.continue === false ||
      parsed.allow === false;
    return {
      blocked,
      reason: typeof parsed.reason === 'string' ? parsed.reason : typeof parsed.stopReason === 'string' ? parsed.stopReason : '',
      additionalContext: typeof parsed.additionalContext === 'string' ? parsed.additionalContext : '',
    };
  } catch {
    return null;
  }
}

function runCommandHook(hook, inputJson, { workspaceRoot, toolName, signal }) {
  return new Promise((resolve) => {
    const started = Date.now();
    const shell = process.platform === 'win32' ? 'cmd.exe' : '/bin/sh';
    const args = process.platform === 'win32' ? ['/d', '/s', '/c', hook.command] : ['-c', hook.command];
    const child = spawnTree(shell, args, {
      cwd: workspaceRoot && existsSync(workspaceRoot) ? workspaceRoot : process.cwd(),
      env: {
        ...process.env,
        SKIMPCODE_HOOK_EVENT: hook.event,
        SKIMPCODE_WORKSPACE: workspaceRoot || '',
        SKIMPCODE_TOOL: toolName || '',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const append = (cur, chunk) => {
      const next = cur + chunk.toString('utf8');
      return next.length > MAX_OUTPUT_BYTES ? next.slice(0, MAX_OUTPUT_BYTES) : next;
    };
    child.stdout.on('data', (c) => { stdout = append(stdout, c); });
    child.stderr.on('data', (c) => { stderr = append(stderr, c); });
    child.stdin.on('error', () => {});
    try {
      child.stdin.write(inputJson);
      child.stdin.end();
    } catch { /* ignore */ }

    const timer = setTimeout(() => {
      timedOut = true;
      void stopTree(child);
    }, Math.round(hook.timeoutSec * 1000));
    timer.unref?.();
    const onAbort = () => void stopTree(child);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });

    const finish = (code, errMsg) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      const durationMs = Date.now() - started;
      if (signal?.aborted) {
        // Whatever the hook was guarding must not go ahead either.
        resolve({ source: hook.source, type: 'command', ok: false, blocked: true, exitCode: code, reason: 'Cancelled.', additionalContext: '', durationMs });
        return;
      }
      if (timedOut) {
        resolve({
          source: hook.source,
          type: 'command',
          ok: false,
          blocked: hook.failClosed,
          exitCode: code,
          reason: `Hook timed out after ${hook.timeoutSec}s`,
          additionalContext: '',
          durationMs,
        });
        return;
      }
      if (errMsg) {
        resolve({
          source: hook.source,
          type: 'command',
          ok: false,
          blocked: hook.failClosed,
          exitCode: code,
          reason: errMsg,
          additionalContext: '',
          durationMs,
        });
        return;
      }
      if (code === 2) {
        const parsed = parseHookDecision(stdout);
        resolve({
          source: hook.source,
          type: 'command',
          ok: true,
          blocked: true,
          exitCode: 2,
          reason: parsed?.reason || stderr.trim() || `Blocked by ${hook.event} hook (${hook.source})`,
          additionalContext: parsed?.additionalContext || '',
          durationMs,
        });
        return;
      }
      if (code === 0) {
        const parsed = parseHookDecision(stdout);
        resolve({
          source: hook.source,
          type: 'command',
          ok: true,
          blocked: Boolean(parsed?.blocked),
          exitCode: 0,
          reason: parsed?.reason || '',
          additionalContext: parsed?.additionalContext || '',
          durationMs,
        });
        return;
      }
      resolve({
        source: hook.source,
        type: 'command',
        ok: false,
        blocked: hook.failClosed,
        exitCode: code,
        reason: stderr.trim() || `Hook exited with code ${code}`,
        additionalContext: '',
        durationMs,
      });
    };

    child.once('error', (err) => finish(null, err.message));
    child.once('close', (code) => finish(code));
  });
}

async function runHttpHook(hook, inputJson, fetchFn, signal) {
  const started = Date.now();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), Math.round(hook.timeoutSec * 1000));
  timer.unref?.();
  try {
    const res = await fetchFn(hook.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...hook.headers },
      body: inputJson,
      signal: signal ? AbortSignal.any([ac.signal, signal]) : ac.signal,
    });
    const text = (await res.text()).slice(0, MAX_OUTPUT_BYTES);
    const parsed = parseHookDecision(text);
    const durationMs = Date.now() - started;
    if (!res.ok) {
      return {
        source: hook.source,
        type: 'http',
        ok: false,
        blocked: hook.failClosed || res.status === 403,
        status: res.status,
        reason: parsed?.reason || `HTTP hook returned ${res.status}`,
        additionalContext: '',
        durationMs,
      };
    }
    return {
      source: hook.source,
      type: 'http',
      ok: true,
      blocked: Boolean(parsed?.blocked),
      status: res.status,
      reason: parsed?.reason || '',
      additionalContext: parsed?.additionalContext || '',
      durationMs,
    };
  } catch (err) {
    return {
      source: hook.source,
      type: 'http',
      ok: false,
      blocked: hook.failClosed || Boolean(signal?.aborted),
      reason: err instanceof Error ? err.message : String(err),
      additionalContext: '',
      durationMs: Date.now() - started,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Runs all matching hooks for `event` in order, stopping early if one blocks.
 */
export async function runLifecycleHooks(event, payload = {}, options = {}) {
  if (!EVENT_SET.has(event)) {
    return { allowed: true, additionalContext: [], results: [] };
  }
  let bucket = options.hooks;
  try {
    bucket ??= loadLifecycleHooks(options);
  } catch (err) {
    // One of those hooks may be there to block exactly this.
    return { allowed: false, blockedBy: 'hooks', reason: `${err.message}. Fix or remove that file to go on.`, additionalContext: [], results: [] };
  }
  const candidates = bucket.get(event) ?? [];
  if (candidates.length === 0) {
    return { allowed: true, additionalContext: [], results: [] };
  }

  const matchTarget = String(payload.toolName ?? payload.tool_name ?? payload.source ?? '');
  const matching = candidates.filter((h) => matcherMatches(h.matcher, matchTarget));
  if (matching.length === 0) {
    return { allowed: true, additionalContext: [], results: [] };
  }

  const envelope = {
    hook_event_name: event,
    event,
    cwd: options.workspaceRoot || process.cwd(),
    timestamp: new Date().toISOString(),
    ...payload,
  };
  const inputJson = JSON.stringify(envelope);
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const results = [];
  const additionalContext = [];

  for (const hook of matching) {
    const res =
      hook.type === 'command'
        ? await runCommandHook(hook, inputJson, { workspaceRoot: options.workspaceRoot, toolName: matchTarget, signal: options.signal })
        : await runHttpHook(hook, inputJson, fetchFn, options.signal);
    results.push(res);
    if (res.additionalContext) additionalContext.push(res.additionalContext);
    if (res.blocked) {
      return {
        allowed: false,
        blockedBy: hook.source,
        reason: res.reason || `Blocked by ${event} hook.`,
        additionalContext,
        results,
      };
    }
  }

  return { allowed: true, additionalContext, results };
}

const startedChats = new Set();

/**
 * The hooks around one agent turn, the same in the app and in the terminal: SessionStart until a turn of the chat has
 * gone through since SkimpCode was opened, UserPromptSubmit before every turn and, through `end`, Stop after it.
 */
export async function runTurnHooks({ chatId, source, provider, ...turn }, options) {
  // Claude Code runs the hooks in .claude/ itself.
  const opts = { ...options, includeClaude: provider !== 'claude' && provider !== 'claude-code' };
  const chat = chatId ? JSON.stringify([options?.workspaceRoot, chatId]) : null;
  const additionalContext = [];
  const before = [['UserPromptSubmit', { source, provider, ...turn }]];
  if (!startedChats.has(chat)) before.unshift(['SessionStart', { source, provider }]);
  for (const [event, payload] of before) {
    const res = await runLifecycleHooks(event, payload, opts);
    if (!res.allowed) return { allowed: false, reason: `Blocked by ${event} hook: ${res.reason || 'policy denied'}`, additionalContext, end: async () => '' };
    additionalContext.push(...res.additionalContext);
  }
  return {
    allowed: true,
    reason: '',
    additionalContext,
    /** `ranStop`: the agent loop ran the Stop hooks itself, to act on what they say. Returns what the user should know. */
    async end(ok, ranStop = false) {
      if (ok && chat) startedChats.add(chat);
      if (ranStop) return '';
      const { results } = await runLifecycleHooks('Stop', { source, provider, ok }, { ...opts, signal: undefined });
      return results.filter((r) => r.blocked || !r.ok).map((r) => `Stop hook in ${r.source}: ${r.reason}`).join('\n');
    },
  };
}
