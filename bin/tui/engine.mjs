/**
 * Model providers, review and session storage shared by the TUI and the headless commands.
 *
 * - Codex, Claude Code and Antigravity run through their own CLIs and sign-ins, with JSONL streaming.
  * - Heavy modules load on first use so the TUI paints immediately.
 */
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { accessSync, constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import os from 'node:os';
import { delimiter, isAbsolute, join, relative, resolve } from 'node:path';
import { AGENT_NAMES } from '../../shared/agent-rules.mjs';
import { claudeSettings, codexHookArgs, createRulesGate } from '../../shared/agent-rules-gate.mjs';
import { openRules } from '../../shared/agent-rules-store.mjs';
import { buildHandoffNote } from '../../shared/agent-runtime/handoff.mjs';
import { untilText, usageLimit } from '../../shared/agent-runtime/limits.mjs';
import { agentTurn } from '../../shared/agent-runtime/turn.mjs';
import { startWatchdog } from '../../shared/agent-runtime/watchdog.mjs';
import { readSaved, savedDataProblem, writeSaved } from '../../shared/saved-data.mjs';
import {
  agySandboxAccess,
  detectSandboxBackend,
  resolveDeniedPaths,
  wrapSpawnWithSandbox,
} from '../../shared/command-sandbox.mjs';
import {
  agyProblem,
  claudeSettingSources,
  inspectUserHooks,
  inspectWorkspaceHooks,
  runLifecycleHooks,
  runTurnHooks,
} from '../../shared/lifecycle-hooks.mjs';
import { spawnTree, stopTree } from '../../shared/process-tree.mjs';
import {
  formatScopedRulesBlock,
  loadRepositoryRules,
  matchScopedRules,
} from '../../shared/scoped-rules.mjs';
import { loginEnv, loginLimits, orderLogins, saveGood, saveLimit, saveSignedOut } from './logins.mjs';
import { codeBlocks } from './markdown.mjs';
import { AGENT_MODES, cleanText, TUI_SESSIONS_PATH } from './themes.mjs';

/** Install locations to try after PATH, which is often short in GUI-launched terminals. */
const FALLBACK_BINS = {
  claude: [join(os.homedir(), '.local/bin/claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'],
  codex: [
    '/opt/homebrew/bin/codex',
    '/usr/local/bin/codex',
    '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
  ],
  agy: [join(os.homedir(), '.local/bin/agy'), '/opt/homebrew/bin/agy', '/usr/local/bin/agy'],
};

function isExecutableFile(file) {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

const _binCache = new Map();
export function findCliBin(name) {
  if (_binCache.has(name)) return _binCache.get(name);
  // Relative PATH entries are skipped: they would let a repository supply its own `claude`.
  const onPath = (process.env.PATH || '').split(delimiter).filter(isAbsolute).map((dir) => join(dir, name));
  const candidates = [process.env[`ISLX_${name.toUpperCase()}_BIN`], ...onPath, ...(FALLBACK_BINS[name] || [])];
  const found = candidates.find((file) => file && isExecutableFile(file)) || null;
  if (found) _binCache.set(name, found); // a miss is not kept, so installing one while SkimpCode is open works
  return found;
}

/** An empty model means "whatever that CLI is configured to use", which never goes stale. */
export const MODEL_CATALOG = Object.freeze([
  { provider: 'auto', model: 'smart', label: 'Auto · picks a model for each message', tier: 'recommended', contextWindow: 256_000 },
  { provider: 'codex', model: '', label: 'Codex · your default model', tier: 'your plan', contextWindow: 256_000 },
  { provider: 'claude', model: 'sonnet', label: 'Claude Code · Sonnet', tier: 'your plan', contextWindow: 200_000 },
  { provider: 'claude', model: 'opus', label: 'Claude Code · Opus', tier: 'your plan · strongest', contextWindow: 200_000 },
  { provider: 'claude', model: 'haiku', label: 'Claude Code · Haiku', tier: 'your plan · fastest', contextWindow: 200_000 },
  { provider: 'agy', model: '', label: 'Antigravity · your default model', tier: 'your plan', contextWindow: 1_000_000 },
]);

/** What a new user can set up, easiest first. `copy` goes on the clipboard when the row is clicked. */
export const SETUP_CHOICES = Object.freeze([
  { id: 'claude', name: 'Claude Code', need: 'a paid Claude plan', copy: 'curl -fsSL https://claude.ai/install.sh | bash', then: 'run claude to sign in' },
  { id: 'codex', name: 'Codex', need: 'a ChatGPT plan', copy: 'npm install -g @openai/codex', then: 'run codex to sign in' },
]);

/** Models reached with a key need an agent loop of their own, which this build does not have. */
const API_PROVIDERS = Object.freeze({});

export const PROVIDER_IDS = Object.freeze(['auto', 'codex', 'claude', 'agy']);
export const knownProviderIds = () => [...PROVIDER_IDS];
export const loadCustomProviders = () => ({});

export const NO_PROVIDER_HELP = 'No agent found. Install Claude Code, Codex or Antigravity and sign in.';

/** What to do about a provider that is not set up yet. */
export function setupHint(provider, configPath) {
  const custom = (() => { try { return loadCustomProviders(configPath)[provider]; } catch { return null; } })();
  const env = custom?.apiKeyEnv || API_PROVIDERS[provider]?.env;
  if (env) return `Set ${env}, then start skimpcode again`;
  const choice = SETUP_CHOICES.find((c) => c.id === provider);
  return choice ? `Run: ${choice.copy}  Then ${choice.then}` : `Install ${providerName(provider)} and sign in first`;
}

export const listOllamaModels = async () => [];
export const modelChoices = () => [...MODEL_CATALOG];

export function checkProviderAvailability(configPath) {
  return {
    auto: true,
    codex: Boolean(findCliBin('codex')),
    claude: Boolean(findCliBin('claude')),
    agy: Boolean(findCliBin('agy')),
  };
}

/**
 * Works out the provider for `--model` on its own: `claude/opus`, `codex`, or a catalog model like `opus`.
 * Other slashes belong to the model id, as in `qwen/qwen3-coder` or `hlb/zai-org/GLM-5.3-Flash`.
 */
export function parseModelFlag(provider, model, configPath) {
  if (provider || !model) return { provider, model };
  const known = knownProviderIds(configPath);
  if (known.includes(model)) return { provider: model, model: undefined };
  const slash = model.indexOf('/');
  const prefix = model.slice(0, Math.max(0, slash));
  if (known.includes(prefix)) return { provider: prefix, model: model.slice(slash + 1) };
  return { provider: MODEL_CATALOG.find((m) => m.model === model)?.provider, model };
}

export function resolveProviderChoice(requestedProvider, requestedModel, configPath) {
  const provider = requestedProvider || 'auto';
  if (provider === 'auto') return { provider, model: 'smart', contextWindow: 256_000, ready: true };
  if (requestedModel === 'smart') requestedModel = ''; // the auto router's label, not a model
  let custom = null;
  try {
    custom = loadCustomProviders(configPath)[provider] || null;
  } catch {
    custom = null;
  }
  if (custom) {
    const model = requestedModel || custom.defaultModel || '';
    const modelCfg = resolveCustomModelConfig(custom, model);
    return {
      provider,
      model,
      contextWindow: modelCfg.contextWindow || 128_000,
      ready: Boolean(checkProviderAvailability(configPath)[provider]),
    };
  }
  const entries = MODEL_CATALOG.filter((m) => m.provider === provider);
  const match = entries.find((m) => m.model === requestedModel) || entries[0];
  return {
    provider,
    model: requestedModel || match?.model || '',
    contextWindow: match?.contextWindow || 200_000,
    ready: Boolean(checkProviderAvailability(configPath)[provider]),
  };
}

/**
 * Picks a provider for one prompt: a quick model for short questions, a deeper one for edits and reviews.
 */
export function pickSmartRoute({ prompt, agentModeId, touchedFiles = [], availability = checkProviderAvailability() }) {
  const text = String(prompt || '').trim();
  const isComplex =
    agentModeId === 'build' ||
    agentModeId === 'review' ||
    touchedFiles.length >= 2 ||
    text.length > 220 ||
    /\b(refactor|architect|migrate|implement|fix|debug|security|audit|test suite|multi-file)\b/i.test(text);
  const defaultModel = (provider) => MODEL_CATALOG.find((m) => m.provider === provider)?.model || '';

  if (!isComplex) {
    if (availability.cerebras) return { provider: 'cerebras', model: defaultModel('cerebras'), reason: 'fast-api' };
    if (availability.claude) return { provider: 'claude', model: 'haiku', reason: 'fast-sub' };
  }
  const reasons = { codex: 'sub', claude: 'sub', agy: 'sub', ollama: 'local' };
  const provider = ['codex', 'claude', 'agy', 'cerebras', 'anthropic', 'openai', 'grok', 'openrouter', 'ollama'].find((p) => availability[p]);
  return provider
    ? { provider, model: defaultModel(provider), reason: reasons[provider] || 'api' }
    : { provider: 'none', model: '', reason: '' };
}

/**
 * Where auto may go by itself when its first choice is out of quota. API keys bill per call and small local models
 * cannot do most coding tasks, so the user has to pick those.
 */
const FAILOVER_PROVIDERS = ['codex', 'claude', 'agy'];
const CARRY_ON_PROVIDERS = ['codex', 'claude', 'agy', 'openrouter', 'cerebras', 'anthropic', 'openai', 'grok', 'ollama'];
const PROVIDER_NAMES = { codex: 'Codex', claude: 'Claude Code', agy: 'Antigravity' };
export const providerName = (id) => PROVIDER_NAMES[id] || API_PROVIDERS[id]?.label || id;

/**
 * Who runs in `/race`: the model in use, then one from each plan, then models on this computer. Like auto's backups,
 * API keys bill for each call, so one runs only when it is the model in use.
 */
export function pickRacers({ provider, model }, { choices = modelChoices(), availability = checkProviderAvailability(), limited = new Set(), max = 3 } = {}) {
  const can = (m) => availability[m.provider] && !limited.has(m.provider);
  const current = choices.find((m) => m.provider === provider && m.model === model) || { provider, model };
  const plans = FAILOVER_PROVIDERS.map((id) => choices.find((m) => m.provider === id)).filter((m) => m && m.provider !== provider);
  const local = choices.filter((m) => m.provider === 'ollama' && m !== current);
  return [...(provider === 'auto' ? [] : [current]), ...plans, ...local].filter(can).slice(0, max).map((m) => ({ provider: m.provider, model: m.model }));
}

/** `pickSmartRoute`, moved past providers in `limited` (a Map or Set of ids). `exhausted` means nothing is left. */
export function pickAvailableRoute({ limited, availability, allowAllBackups = false, ...ask }) {
  const pool = allowAllBackups ? CARRY_ON_PROVIDERS : FAILOVER_PROVIDERS;
  const first = pickSmartRoute({ ...ask, availability });
  if (!limited.has(first.provider)) return first;
  const left = Object.fromEntries(pool.map((id) => [id, Boolean(availability[id]) && !limited.has(id)]));
  const next = pickSmartRoute({ ...ask, availability: left });
  return next.provider === 'none' ? { ...first, exhausted: true } : { ...next, instead: first.provider };
}

export function runGitCommand(cwd, args, timeoutMs = 10_000, env = undefined) {
  return new Promise((done) => {
    execFile('git', ['-C', cwd, ...args], { maxBuffer: 8 * 1024 * 1024, timeout: timeoutMs, env }, (err, stdout, stderr) => {
      done({
        code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
      });
    });
  });
}

export async function inspectWorkspaceStatus(cwd) {
  const [branchRes, numstatRes, untrackedRes] = await Promise.all([
    runGitCommand(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']),
    runGitCommand(cwd, ['-c', 'core.quotePath=false', 'diff', '--relative', '--numstat', 'HEAD']),
    runGitCommand(cwd, ['ls-files', '--others', '--exclude-standard']),
  ]);

  const branch = branchRes.code === 0 ? branchRes.stdout.trim() : '';
  const modifiedFiles = [];
  if (numstatRes.code === 0) {
    for (const line of numstatRes.stdout.split('\n')) {
      const m = line.match(/^(\d+|-)\t(\d+|-)\t(.+)$/);
      if (!m) continue;
      modifiedFiles.push({
        path: m[3].trim(),
        added: m[1] === '-' ? 0 : Number(m[1]),
        removed: m[2] === '-' ? 0 : Number(m[2]),
      });
    }
  }
  if (untrackedRes.code === 0) {
    for (const u of untrackedRes.stdout.split('\n').map((s) => s.trim()).filter(Boolean)) {
      if (!modifiedFiles.some((f) => f.path === u)) {
        modifiedFiles.push({ path: u, added: 0, removed: 0, untracked: true });
      }
    }
  }

  const sandbox = detectSandboxBackend();
  const rules = loadRepositoryRules(cwd);
  const mine = inspectUserHooks();
  const project = inspectWorkspaceHooks(cwd);

  return {
    branch,
    modifiedFiles,
    sandbox,
    rules,
    hooksCount: mine.commands.length + (project.trusted ? project.count : 0),
    hooksProblem: mine.problem,
    memoryPresent: existsSync(join(cwd, '.skimpcode', 'memory.md')),
  };
}

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'dist-desktop',
  'dist-islx',
  '.next',
  '.turbo',
  '.pnpm-store',
  '.claude',
  'coverage',
  'target',
  'build',
  'out',
]);

/**
 * Ultra-fast async workspace file index: uses `git ls-files` (~8ms) inside git repos
 * and falls back to non-blocking breadth-first `readdir` outside git repos.
 */
export async function indexWorkspaceFilesAsync(cwd, limit = 4000) {
  const gitRes = await runGitCommand(cwd, ['ls-files', '--cached', '--others', '--exclude-standard'], 4000);
  if (gitRes.code === 0 && gitRes.stdout.trim()) {
    const files = gitRes.stdout
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, limit);
    files.sort();
    return files;
  }

  const files = [];
  const queue = [resolve(cwd)];
  let head = 0;
  while (head < queue.length && files.length < limit) {
    const dir = queue[head++];
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (files.length >= limit) break;
      if (entry.name.startsWith('.') && !['.skimpcode', '.claude', '.cursor', '.github'].includes(entry.name)) {
        continue;
      }
      if (SKIP_DIRS.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) queue.push(full);
      else if (entry.isFile()) files.push(relative(cwd, full).replace(/\\/g, '/'));
    }
  }
  files.sort();
  return files;
}

/** Fuzzy score matcher for `@file` and Command Palette filtering. */
export function fuzzyFilter(items, query, getText = (x) => String(x), maxResults = 10) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return items.slice(0, maxResults);
  const scored = [];
  for (const item of items) {
    const text = getText(item).toLowerCase();
    const idx = text.indexOf(q);
    if (idx >= 0) {
      const boundary = idx === 0 || '/._- '.includes(text[idx - 1]);
      scored.push({ item, score: 1000 - idx * 2 + (boundary ? 120 : 0) - text.length * 0.2 });
      continue;
    }
    let qi = 0;
    let bonus = 0;
    let lastMatch = -2;
    for (let ti = 0; ti < text.length && qi < q.length; ti += 1) {
      if (text[ti] === q[qi]) {
        if (ti === lastMatch + 1) bonus += 15;
        if (ti === 0 || '/._- '.includes(text[ti - 1])) bonus += 20;
        lastMatch = ti;
        qi += 1;
      }
    }
    if (qi === q.length) {
      scored.push({ item, score: 200 + bonus - text.length * 0.4 });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, maxResults).map((s) => s.item);
}

/** Extracts `@path/to/file` mentions from a user prompt. */
export function extractMentionedFiles(prompt, cwd) {
  const out = [];
  const re = /(?:^|\s)@([A-Za-z0-9._/\\-]+)/g;
  let m;
  while ((m = re.exec(String(prompt || ''))) !== null) {
    const rel = m[1];
    if (existsSync(join(cwd, rel))) out.push(rel);
  }
  return [...new Set(out)];
}

function readSmallFile(file, maxChars = 6000) {
  try {
    return readFileSync(file, 'utf8').trim().slice(0, maxChars);
  } catch {
    return '';
  }
}

export function estimateTokens(text) {
  return Math.max(1, Math.ceil(String(text || '').length / 4));
}

const touchedFileBodies = (cwd, touchedFiles) =>
  touchedFiles.slice(0, 4).map((rel) => [rel, readSmallFile(join(cwd, rel), 4500)]).filter(([, body]) => body);

const chatMessages = (history) => history.filter((m) => m.role === 'user' || m.role === 'assistant');

function recentHistoryBlock(history) {
  const recent = chatMessages(history).filter((m) => m.content?.trim()).slice(-6);
  if (!recent.length) return '';
  const convo = recent.map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content.slice(0, 1200)}`).join('\n\n');
  return `<conversation_history>\n${convo}\n</conversation_history>`;
}

/** What Skimmer's own loop already holds per chat: the messages up to its last request, and the files and rules it was sent. */
const API_CHATS = new Map();

/**
 * Context for a turn on Skimmer's own loop, which keeps the conversation itself. The system part stays the same from
 * turn to turn so the provider can reuse its cached prompt. What is new goes with the request: touched files
 * and their rules unless it has the same text already, and messages the loop has not seen.
 */
export function buildApiTurnContext({ cwd, provider, agentModeId, touchedFiles = [], history = [], hookContext = [], prompt, sessionId = null, sessionAlive = false }) {
  const { systemBlock, matchedRules: always } = buildTurnContext({ cwd, provider, agentModeId });
  const chat = chatMessages(history);
  let known = sessionId && sessionAlive ? API_CHATS.get(sessionId) : null;
  // After /undo or /compact the loop remembers messages the user removed, so it must start over.
  if (known && !(known.messages.every((text, i) => chat[i]?.content === text) && chat[known.messages.length]?.role === 'assistant')) known = null;

  const sent = new Map(known?.sent);
  const parts = [];
  const addOnce = (file, body, block) => {
    if (sent.get(file) === body) return;
    sent.set(file, body);
    parts.push(block);
  };
  const matchedRules = matchScopedRules(cwd, touchedFiles, { includeAlways: true });
  for (const rule of matchedRules) {
    if (!always.some((a) => a.file === rule.file)) addOnce(`rule ${rule.file}`, rule.body, formatScopedRulesBlock([rule]));
  }
  for (const [rel, body] of touchedFileBodies(cwd, touchedFiles)) addOnce(rel, body, `<file path="${rel}">\n${body}\n</file>`);
  const unseen = recentHistoryBlock(known ? chat.slice(known.messages.length + 1) : chat);
  if (unseen) parts.push(unseen);
  parts.push(...hookContext);

  return {
    systemBlock,
    matchedRules,
    startOver: !known,
    prompt: parts.length ? `${parts.join('\n\n')}\n\nUser request:\n${prompt}` : prompt,
    /** Call when the loop has finished the turn, so that a turn that failed is sent again as history. */
    remember: () => sessionId && API_CHATS.set(sessionId, { messages: [...chat.map((m) => m.content), prompt], sent }),
  };
}

export function buildTurnContext({ cwd, provider, agentModeId, touchedFiles = [], history = [], resumingNative = false }) {
  const mode = AGENT_MODES.find((m) => m.id === agentModeId) || AGENT_MODES[0];
  // Claude Code reads its own files only from a repository whose settings the user allowed.
  const claudeReads = provider === 'claude' && claudeSettingSources(cwd) !== '';
  const nativeRule = claudeReads ? 'CLAUDE.md' : provider === 'codex' ? 'AGENTS.md' : provider === 'agy' ? 'GEMINI.md' : '';
  const parts = [];

  if (!resumingNative) {
    parts.push(mode.systemHint);
    for (const name of ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', '.cursorrules']) {
      if (name === nativeRule) continue;
      const body = readSmallFile(join(cwd, name), 4000);
      if (body) parts.push(`<rules file="${name}">\n${body}\n</rules>`);
    }
  }

  const matched = matchScopedRules(cwd, touchedFiles, { includeAlways: !resumingNative }).filter(
    (r) => !(claudeReads && r.file.startsWith('.claude/rules/') && r.alwaysApply && r.matchedFiles.length === 0),
  );
  const rulesBlock = formatScopedRulesBlock(matched);
  if (rulesBlock) parts.push(rulesBlock);

  if (!resumingNative) {
    const memory = readSmallFile(join(cwd, '.skimpcode', 'memory.md'), 3000);
    if (memory) parts.push(`<memory file=".skimpcode/memory.md">\n${memory}\n</memory>`);
  }

  for (const [rel, body] of touchedFileBodies(cwd, touchedFiles)) parts.push(`<file path="${rel}">\n${body}\n</file>`);

  // A resumed agent has its own transcript, so it only needs what other providers did since its last reply.
  const lastOwn = resumingNative ? history.findLastIndex((m) => m.role === 'assistant' && m.provider === provider) : -1;
  const recent = recentHistoryBlock(history.slice(lastOwn + 1));
  if (recent) parts.push(recent);

  return {
    systemBlock: parts.join('\n\n').slice(0, 22_000),
    matchedRules: matched,
  };
}

const home = (...parts) => join(os.homedir(), ...parts);

/** What each agent CLI needs to reach to stay signed in and keep its transcripts inside the OS sandbox. */
const CLI_SANDBOX_ACCESS = {
  claude: {
    statePaths: [home('.claude'), home('.claude.json'), process.env.CLAUDE_CONFIG_DIR].filter(Boolean),
    allowPaths: [home('Library/Keychains')],
  },
  agy: agySandboxAccess(),
};

/**
 * Leaves out the user's own MCP servers, plugins and hooks, as the desktop app does: they ride on every model call.
 * A repository's settings can run commands, so Claude reads them once the user allowed that.
 */
const leanClaudeArgs = (cwd) => ['--strict-mcp-config', '--setting-sources', claudeSettingSources(cwd)];

/**
 * Claude Code's own sandbox for the commands it runs: Claude itself stays outside (it must write its login and
 * `~/.claude.json`), while commands may only write the workspace and temp folders, never retry unsandboxed, and
 * reach no network unless `--network` was given. Inside it, commands run without approval, like Codex's workspace-write.
 */
export function claudeSandboxSettings({ allowNetwork = false, denyWrite = [] } = {}) {
  return {
    // Auto-allow still asks about commands Claude Code cannot parse (many heredocs and loops), and a headless turn
    // cannot answer, so they were refused. The sandbox below is what confines every command.
    permissions: { allow: ['Bash'] },
    sandbox: {
      enabled: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      failIfUnavailable: true,
      filesystem: { denyRead: resolveDeniedPaths(), ...(denyWrite.length ? { denyWrite } : {}) },
      network: allowNetwork ? { allowedDomains: ['*'] } : { strictAllowlist: true },
    },
  };
}

const CLAUDE_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
function mapClaudeEffort(effort) {
  if (!effort || effort === 'auto' || effort === 'none') return null;
  if (effort === 'minimal') return 'low';
  return CLAUDE_EFFORTS.has(effort) ? effort : null;
}

const CODEX_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh']);
function mapCodexEffort(effort) {
  if (!effort || effort === 'auto') return null;
  if (effort === 'max') return 'xhigh';
  return CODEX_EFFORTS.has(effort) ? effort : null;
}

/**
 * Builds the command for one agent CLI turn. Codex and Claude (when it can write) bring their own sandbox; the others get ours.
 * `rules` is the check before every step and what no step may write (shared/agent-rules-gate.mjs).
 */
export function buildCliTurn({
  provider,
  bin,
  cwd,
  model,
  sandbox,
  allowNetwork,
  strictSandbox,
  effort,
  bypassPermissions = false,
  resumeId,
  prompt,
  login,
  rules,
  osSandbox = detectSandboxBackend(),
}) {
  const readOnly = sandbox === 'read-only';
  const modelArgs = (flag) => (model ? [flag, model] : []);

  if (provider === 'codex') {
    const codexEffort = mapCodexEffort(effort);
    const fullAccess = bypassPermissions && sandbox === 'off' && !readOnly;
    // `-s` goes before `resume`, which otherwise ignores the mode chosen for this turn.
    const args = [
      'exec',
      '-s',
      readOnly ? 'read-only' : fullAccess ? 'danger-full-access' : 'workspace-write',
      ...(allowNetwork && !readOnly ? ['-c', 'sandbox_workspace_write.network_access=true'] : []),
      ...(resumeId ? ['resume', resumeId] : []),
      '--json',
      '--skip-git-repo-check',
      ...(bypassPermissions && !readOnly ? ['-c', 'approval_policy="never"'] : []),
      ...(codexEffort ? ['-c', `model_reasoning_effort=${JSON.stringify(codexEffort)}`] : []),
      // The user's own Codex settings could bring hooks, which the switch that comes with our check would trust.
      ...(rules ? ['--ignore-user-config', ...codexHookArgs(bin, [{ matcher: '.*', command: rules.command, timeout: 660 }])] : []),
      ...modelArgs('-m'),
      '-',
    ];
    return { command: bin, args, stdin: prompt, sandboxed: !fullAccess, backend: 'codex-native' };
  }

  const problem = provider === 'agy' && agyProblem(cwd);
  if (problem) throw new Error(problem);

  // With an OS sandbox around it (or Claude Code's own), an agent may run its commands without asking:
  // headless runs have nobody to ask, so otherwise every test or build command is refused.
  const osSandboxed = sandbox !== 'off' && osSandbox.available;
  const claudeNative = provider === 'claude' && sandbox === 'workspace-write' && osSandboxed;
  const claudeEffort = mapClaudeEffort(effort);
  const settings = {
    ...(claudeNative ? claudeSandboxSettings({ allowNetwork, denyWrite: rules?.lockedPaths }) : {}),
    ...(rules ? claudeSettings(rules.command) : {}),
  };

  // Prompts go over stdin where possible: Linux caps a single argument at 128 KB.
  const args =
    provider === 'claude'
      ? [
          ...leanClaudeArgs(cwd),
          '-p',
          '--output-format',
          'stream-json',
          '--verbose',
          '--include-partial-messages',
          '--permission-mode',
          readOnly ? 'plan' : 'acceptEdits',
          ...(Object.keys(settings).length ? ['--settings', JSON.stringify(settings)] : []),
          ...modelArgs('--model'),
          ...(claudeEffort ? ['--effort', claudeEffort] : []),
          ...(resumeId ? ['--resume', resumeId] : []),
        ]
      : [
          '--mode',
          readOnly ? 'plan' : 'accept-edits',
          '--output-format',
          'stream-json',
          // Headless agy denies every command that needs approval, then prints nothing. Read-only stays OS-enforced.
          ...(osSandboxed || (bypassPermissions && !readOnly) ? ['--dangerously-skip-permissions'] : []),
          // Its shared server would run the commands outside this sandbox.
          ...(osSandboxed ? ['--no-server'] : []),
          ...modelArgs('--model'),
          ...(resumeId ? ['--conversation', resumeId] : []),
          '-p',
          prompt,
        ];

  if (claudeNative) return { command: bin, args, stdin: prompt, sandboxed: true, backend: 'claude-native' };

  const wrapped = wrapSpawnWithSandbox(bin, args, {
    workspaceRoot: cwd,
    cwd,
    mode: sandbox,
    allowNetwork: true, // the agent has to reach its own model
    // Antigravity does not enforce read-only by itself, so refuse to run it without an OS sandbox.
    strict: strictSandbox || (provider === 'agy' && readOnly),
    detected: osSandbox,
    ...CLI_SANDBOX_ACCESS[provider],
    statePaths: [...(CLI_SANDBOX_ACCESS[provider]?.statePaths || []), ...(login?.dir ? [login.dir] : [])],
    readOnlyPaths: [...(CLI_SANDBOX_ACCESS[provider]?.readOnlyPaths || []), ...(rules?.lockedPaths || [])],
  });
  return { ...wrapped, stdin: provider === 'claude' ? prompt : '' };
}

/** One line for a step. A plan has no target of its own, so it says how far it is. */
function stepLine({ target, input }) {
  const todos = Array.isArray(input?.todos) ? input.todos : [];
  if (!todos.length) return (target ?? '').replace(/\s+/g, ' ').slice(0, 96);
  return `${todos.filter((t) => t?.completed === true || t?.status === 'completed').length} of ${todos.length} done`;
}

function runCliTurn({ turn, provider, login, cwd, resumeId, before, signal, onDelta, onTool, onThinking, onNotice }) {
  return new Promise((done) => {
    const child = spawnTree(turn.command, turn.args, { cwd, env: { ...process.env, ...loginEnv(provider, login) }, stdio: ['pipe', 'pipe', 'pipe'] });
    child.stdin.on('error', () => {}); // the CLI may exit before reading its prompt
    child.stdin.end(turn.stdin);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    const watchdog = startWatchdog({ pid: child.pid, onNotice });
    const stop = () => void stopTree(child);
    let stderr = '';
    let lineBuf = '';
    const reader = agentTurn({
      agent: provider,
      name: providerName(provider),
      cwd,
      resumeId,
      before,
      onDelta,
      onThinking,
      onTool: (tool) => {
        const { id, name, done: ended, ok } = tool;
        const step = { id, ...(name ? { name } : {}), ...(tool.target != null ? { target: stepLine(tool) } : {}), done: ended, ok };
        watchdog.tool(step);
        onTool?.(step);
      },
      onStop: stop,
    });

    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });

    child.stdout.on('data', (chunk) => {
      watchdog.heard();
      const lines = (lineBuf + chunk).split('\n');
      lineBuf = lines.pop();
      lines.forEach((line) => reader.line(line));
    });
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-16_000);
    });

    const finish = (verdict) => {
      watchdog.stop();
      signal?.removeEventListener('abort', stop);
      const { text, sessionId, usage, total, tokensUsed, cachedTokens } = reader.turn;
      done({
        ...verdict,
        text: text.trim(), // Codex ends every message with a blank line
        sessionId: sessionId || resumeId || null,
        total,
        usage: usage && { inputTokens: tokensUsed - usage.output, outputTokens: usage.output, cachedTokens },
      });
    };
    child.on('error', (err) => finish({ ok: false, error: err.message }));
    child.on('close', (code) => {
      reader.line(lineBuf);
      finish(reader.end({ code, stderr }));
    });
  });
}

/** Saves what a turn says about its login. Returns the limit when the turn failed because of one. */
function noteLogin(res, id) {
  const provider = res.effectiveProvider;
  if (res.ok) saveGood(provider, id, { thread: res.nativeSessionId, tokens: res.inputTokens + res.outputTokens, cached: res.cachedTokens });
  if (res.ok || res.blocked || res.cancelled) return {};
  if (usageLimit(res.error).limited) return { limit: saveLimit(provider, id, res.error) };
  const signedOut = /^Not signed in/.test(res.error);
  if (signedOut) saveSignedOut(provider, id);
  return { signedOut };
}

/** The limit that stops a provider: the one that ends first, once every login is out. Null while any login is left. */
export function providerLimit(provider) {
  const known = loginLimits(provider);
  const limits = orderLogins(provider).map(({ id }) => known.get(id));
  return limits.every(Boolean) ? limits.sort((a, b) => a.retryAt - b.retryAt)[0] : null;
}

/** Keeps what the next turn needs to carry on in the agent's own conversation, which only the login that made it can open. */
export function rememberNativeSession(session, { effectiveProvider, nativeSessionId, nativeTotal, login }) {
  if (!nativeSessionId || !effectiveProvider) return;
  session.nativeSessionIds = { ...session.nativeSessionIds, [effectiveProvider]: nativeSessionId };
  session.nativeLogins = { ...session.nativeLogins, [effectiveProvider]: login || 'default' };
  // Codex and Antigravity count a conversation from its start, so the next turn needs to know what was counted already.
  session.nativeTotals = { ...session.nativeTotals, [effectiveProvider]: nativeTotal || null };
}

/**
 * One turn on one provider, moving to the next login when one is out of quota or signed out. Like `auto`, it stops
 * moving once a reply or tool step has started. `limit` is set when no login is left.
 */
async function runOnLogins({ nativeSessions, ...options }) {
  const { provider, carryOn = false, onDelta, onTool, onNotice } = options;
  const basePrompt = options.originalPrompt ?? options.prompt;
  const priorStopped = options.priorStopped ?? [];
  const owner = nativeSessions?.nativeLogins?.[provider] || 'default';
  const nativeId = nativeSessions?.nativeSessionIds?.[provider] || null;
  const all = orderLogins(provider, nativeId);
  if (nativeId) all.sort((a, b) => Number(b.id === owner) - Number(a.id === owner)); // stay with the login that has the conversation
  const limits = loginLimits(provider);
  const free = all.filter((login) => !limits.has(login.id));
  // Someone who chose this provider gets a real try, since a limit can end early.
  const logins = free.length ? free : all.slice(0, 1);

  const localStopped = [...priorStopped];
  let res = null;
  for (const [i, login] of logins.entries()) {
    let started = false;
    let attemptDelta = '';
    const stepsById = new Map();
    const watchDelta = (chunk) => {
      started = true;
      attemptDelta += String(chunk || '');
      onDelta?.(chunk);
    };
    const watchTool = (event) => {
      started = true;
      if (event?.id) stepsById.set(event.id, { ...stepsById.get(event.id), ...event });
      onTool?.(event);
    };
    const currentPrompt =
      localStopped.length > 0 && i > 0
        ? `${basePrompt}\n\n${buildHandoffNote(localStopped, [], providerName)}`
        : options.prompt;
    const turn = { ...options, prompt: currentPrompt, login, onDelta: watchDelta, onTool: watchTool };
    const resume = login.id === owner && localStopped.length === 0 ? nativeId : null;
    res = await runTurnOn({ ...turn, nativeSessionId: resume, nativeTotal: resume ? nativeSessions?.nativeTotals?.[provider] : null });
    // The agent deleted that conversation, or it was made on another computer: start a new one from our history.
    if (resume && !res.ok && !started && !res.cancelled && /no conversation found|no rollout found|(?:session|thread|conversation) .*not found/i.test(res.error)) {
      res = await runTurnOn(turn);
    }
    const { limit, signedOut } = noteLogin(res, login.id);
    const stoppedTurn =
      started && limit
        ? {
            providerId: provider,
            prompt: basePrompt,
            partialText: (res.text || attemptDelta || '').trim(),
            error: res.error,
            toolCalls: [...stepsById.values()],
          }
        : null;
    if (stoppedTurn) localStopped.push(stoppedTurn);
    const next = logins[i + 1];
    if ((started && !carryOn) || !next || !(limit || signedOut)) {
      return {
        ...res,
        started,
        stoppedTurns: localStopped,
        login: login.id,
        limit: limit && (providerLimit(provider) || limit),
      };
    }
    if (started && attemptDelta.trim()) onDelta?.('\n\n');
    onNotice?.(`${providerName(provider)}: ${login.id === 'default' ? 'your login' : login.label} is ${limit ? `out of quota${untilText(limit)}` : 'signed out'}. ${started ? 'Carrying on with' : 'Using'} ${next.id === 'default' ? 'your login' : next.label}.`);
  }
  return res;
}

/**
 * Runs one assistant turn on any provider, streaming text, tool steps and thinking.
 * `auto` skips providers that are out of quota, and moves to the next one when it finds out during this turn.
 * It never moves on after a reply or tool step has started: running half-done work again could repeat its effects.
 * Never throws: failures come back as `{ ok: false, error }`.
 * `skipped` in the result lists the steps the rules, or the user, said no to: the agent may finish well without them.
 * `onAsk` puts a step the rules want a yes for to the user (shared/agent-rules-gate.mjs). Without it such a step is skipped.
 */
export async function runStreamingTurn(options) {
  const rules = openRules();
  const skipped = new Map();
  const gate = createRulesGate({
    rules: () => rules.get(),
    ask: async (question) => options.onAsk(question),
    record: (event) => {
      if (event.outcome !== 'denied') return;
      const { label: step, what } = event.decision;
      const target = cleanText(what || event.tool).replace(/\s+/g, ' ').trim().replace(`${realpathSync(options.cwd)}/`, '');
      skipped.set(`${step}\n${target}`, { step, target });
    },
  });
  const shared = { gate }; // the hooks run once for each message, however many logins and providers it takes
  try {
    const res = await routeTurn({ ...options, shared });
    const note = await shared.hooks?.end(res.ok);
    if (note) options.onNotice?.(note);
    return skipped.size ? { ...res, skipped: [...skipped.values()] } : res;
  } finally {
    gate.close();
  }
}

/** What someone at the terminal has to decide, safe to print: a command can't use control codes to hide a part of itself. */
export function stepQuestion({ run, tool, input, decision }) {
  const what = [input.command, input.url, input.query, input.file_path, input.notebook_path, input.path].find((v) => typeof v === 'string' && v.trim());
  return {
    title: `${AGENT_NAMES[run.agent]} wants to: ${decision.label}`,
    // Marks that turn the reading direction around, or show nothing at all, become visible.
    detail: cleanText(what ?? `${tool} ${JSON.stringify(input)}`).replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '\ufffd').trim(),
    reason: cleanText(decision.reason ?? '').replace(/\s+/g, ' ').trim(),
  };
}

async function routeTurn(options) {
  const { prompt, provider, carryOn = false, agentModeId, touchedFiles = [], onDelta, onNotice } = options;
  const startedAt = Date.now();

  if (provider !== 'auto') {
    const { limit, stoppedTurns: _stopped, ...res } = await runOnLogins({ ...options, startedAt });
    if (limit) res.error = `${res.error}\n${providerName(provider)} is out of quota${untilText(limit)}. Choose Auto or another model to keep going.`;
    return res;
  }

  const agyWhy = findCliBin('agy') ? agyProblem(options.cwd) : '';
  const usable = () => ({ ...checkProviderAvailability(options.providerConfigPath), ...(agyWhy ? { agy: false } : {}) });
  let availability = usable();
  if (carryOn && !availability.ollama) {
    await listOllamaModels();
    availability = usable();
  } else if (!Object.entries(availability).some(([id, ready]) => ready && id !== 'auto')) {
    await listOllamaModels();
    availability = usable();
  }
  const limited = new Map();
  for (const id of Object.keys(availability)) {
    const limit = providerLimit(id);
    if (limit) limited.set(id, limit);
  }
  const failedOver = [];
  let stoppedTurns = [];
  let res = null;
  for (;;) {
    const route = pickAvailableRoute({ prompt, agentModeId, touchedFiles, availability, limited, allowAllBackups: carryOn });
    if (route.exhausted && res) break; // everything auto may use was tried or is known to be out
    if (route.instead) {
      const target = [route.provider, route.model].filter(Boolean).join('/');
      onNotice?.(`${providerName(route.instead)} is out of quota${untilText(limited.get(route.instead))}. Auto is ${stoppedTurns.length ? 'carrying on with' : 'using'} ${target}.`);
    }
    let nextPrompt = prompt;
    if (stoppedTurns.length > 0) {
      const status = await inspectWorkspaceStatus(options.cwd).catch(() => ({ modifiedFiles: [] }));
      const gitFiles = (status.modifiedFiles ?? []).map((f) => f.path).filter(Boolean);
      const handoff = buildHandoffNote(stoppedTurns, gitFiles, providerName);
      nextPrompt = `${prompt}\n\n${handoff}`;
    }
    const { limit, started, stoppedTurns: nextStopped, ...turn } = await runOnLogins({
      ...options,
      prompt: nextPrompt,
      originalPrompt: prompt,
      priorStopped: stoppedTurns,
      // When handing off mid-turn to another provider, start a clean native thread carrying the full handoff brief
      ...(stoppedTurns.length > 0 ? { nativeSessions: null } : {}),
      provider: route.provider,
      model: route.model,
      routeReason: route.reason,
      startedAt,
    });
    res = turn;
    if (route.provider === 'none' && agyWhy) res.error = agyWhy;
    if (!limit) return { ...res, failedOver };
    limited.set(route.provider, limit);
    if (started && !carryOn) return { ...res, failedOver };
    if (Array.isArray(nextStopped)) stoppedTurns = nextStopped;
    if (started && turn.text) onDelta?.('\n\n');
    failedOver.push(route.provider);
  }
  const pool = carryOn ? CARRY_ON_PROVIDERS : FAILOVER_PROVIDERS;
  const out = pool.filter((id) => availability[id]).map((id) => `${providerName(id)}${untilText(limited.get(id))}`);
  res.error = `${res.error}\nOut of quota: ${out.join(', ')}.${carryOn ? '' : ' To use an API key or a local model, choose it yourself.'}`;
  if (agyWhy) res.error += `\n${agyWhy}`;
  return { ...res, failedOver };
}

/** One turn on one provider, already routed. */
async function runTurnOn({
  cwd,
  prompt,
  provider: effectiveProvider,
  model: effectiveModel,
  routeReason = '',
  startedAt,
  agentModeId,
  sandboxMode,
  allowNetwork,
  strictSandbox = false,
  maxSteps,
  requireProof,
  effort,
  baseUrl,
  apiKeyEnv,
  contextWindow,
  maxOutputTokens,
  bypassPermissions = false,
  providerConfigPath,
  source = 'tui',
  touchedFiles = [],
  history = [],
  sessionId = null,
  nativeSessionId = null,
  nativeTotal = null,
  shared,
  login,
  signal,
  onDelta,
  onTool,
  onThinking,
  onMeta,
  onNotice,
  onAsk,
}) {
  const result = (extra) => ({
    elapsedMs: Math.max(1, Date.now() - startedAt),
    effectiveProvider,
    effectiveModel,
    routeReason,
    matchedRules: [],
    text: '',
    ...extra,
  });
  if (effectiveProvider === 'none') return result({ ok: false, error: NO_PROVIDER_HELP });

  let customProvider = null;
  try {
    customProvider = loadCustomProviders(providerConfigPath)[effectiveProvider] || null;
  } catch (err) {
    return result({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }

  shared.hooks ??= await runTurnHooks(
    { chatId: sessionId, source, provider: effectiveProvider, prompt, model: effectiveModel, files: touchedFiles },
    { workspaceRoot: cwd, signal },
  );
  const { hooks } = shared;
  if (signal?.aborted) return result({ ok: false, cancelled: true, error: 'Cancelled.' });
  if (!hooks.allowed) return result({ ok: false, blocked: true, error: hooks.reason });

  const isApi =
    Object.hasOwn(API_PROVIDERS, effectiveProvider) ||
    Boolean(customProvider) ||
    Boolean(baseUrl && !['codex', 'claude', 'agy'].includes(effectiveProvider));
  const resumeId = isApi ? null : nativeSessionId;
  const context = isApi
    ? buildApiTurnContext({
        cwd,
        provider: effectiveProvider,
        agentModeId,
        touchedFiles,
        history,
        hookContext: hooks.additionalContext,
        prompt,
        sessionId,
      })
    : buildTurnContext({
        cwd,
        provider: effectiveProvider,
        agentModeId,
        touchedFiles,
        history,
        resumingNative: Boolean(resumeId),
      });
  const matchedRules = context.matchedRules.map((r) => r.file);
  const systemBlock = [context.systemBlock, ...(isApi ? [] : hooks.additionalContext)].filter(Boolean).join('\n\n');
  const fullPrompt = isApi ? `${systemBlock}\n\n${context.prompt}` : systemBlock ? `${systemBlock}\n\nUser request:\n${prompt}` : prompt;
  const modeObj = AGENT_MODES.find((m) => m.id === agentModeId) || AGENT_MODES[0];
  const sandbox = modeObj.defaultSandbox === 'read-only' ? 'read-only' : sandboxMode;

  onMeta?.({
    effectiveProvider,
    effectiveModel,
    routeReason,
    resumedNative: Boolean(resumeId),
    matchedRules,
    hookContextCount: hooks.additionalContext.length,
  });

  let res;
  let hook;
  let backend = isApi ? detectSandboxBackend().backend : 'none';
  const run = {
    agent: isApi ? 'skimmer' : effectiveProvider === 'agy' ? 'antigravity' : effectiveProvider,
    root: cwd,
    alone: !onAsk,
    internet: Boolean(allowNetwork), // `--network`, or Internet switched on, is the user's yes to it
    mayAllow: false,
    bypassPermissions: Boolean(bypassPermissions),
  };
  try {
    if (isApi) {
    } else {
      const bin = findCliBin(effectiveProvider);
      if (!bin) throw new Error(`Could not find the ${effectiveProvider} command. Install it or choose another provider.`);
      hook = await shared.gate.hook(run);
      const turn = buildCliTurn({
        provider: effectiveProvider,
        bin,
        cwd,
        model: effectiveModel,
        sandbox,
        allowNetwork,
        strictSandbox,
        effort,
        bypassPermissions,
        resumeId,
        login,
        rules: hook,
        prompt: fullPrompt,
      });
      // An Allow becomes Claude Code's yes only where a sandbox or someone watching stands behind it.
      run.mayAllow = sandbox !== 'read-only' && (turn.sandboxed || Boolean(onAsk) || Boolean(bypassPermissions));
      backend = turn.backend;
      res = await runCliTurn({ turn, provider: effectiveProvider, login, cwd, resumeId, before: resumeId && nativeTotal, signal, onDelta, onTool, onThinking, onNotice });
    }
  } catch (err) {
    res = { ok: false, text: '', error: err instanceof Error ? err.message : String(err) };
  } finally {
    hook?.release();
  }

  const cancelled = Boolean(signal?.aborted);
  const ok = res.ok && !cancelled;
  const elapsedMs = Math.max(1, Date.now() - startedAt);
  const outputTokens = res.usage?.outputTokens || estimateTokens(res.text);
  return result({
    ok,
    cancelled,
    text: res.text,
    error: cancelled ? 'Cancelled.' : res.error || '',
    elapsedMs,
    nativeSessionId: res.sessionId,
    nativeTotal: res.total,
    matchedRules,
    sandbox,
    sandboxBackend: sandbox === 'off' && effectiveProvider !== 'codex' ? 'none' : backend,
    inputTokens: res.usage?.inputTokens || (ok ? estimateTokens(fullPrompt) : 0),
    outputTokens,
    cachedTokens: res.usage?.cachedTokens || 0,
    tokPerSec: Math.round((outputTokens / elapsedMs) * 1000),
    ...(res.trajectory ? { trajectory: res.trajectory } : {}),
  });
}

/** Runs an inline `!cmd` command inside the active OS sandbox + lifecycle hooks. */
export async function runSandboxedInlineShell({ cwd, command, sandboxMode, allowNetwork, signal, onDelta }) {
  const startedAt = Date.now();
  const pre = await runLifecycleHooks('PreToolUse', { toolName: 'Bash', command, source: 'tui' }, { workspaceRoot: cwd, signal });
  if (!pre.allowed) {
    return {
      ok: false,
      code: 2,
      output: `Blocked by PreToolUse hook: ${pre.reason || 'denied'}`,
      sandboxed: false,
      backend: 'hook-blocked',
      elapsedMs: Date.now() - startedAt,
    };
  }

  const shellBin = process.platform === 'win32' ? 'cmd.exe' : '/bin/sh';
  const shellArgs = process.platform === 'win32' ? ['/d', '/s', '/c', command] : ['-lc', command];
  const wrapped = wrapSpawnWithSandbox(shellBin, shellArgs, {
    workspaceRoot: cwd,
    cwd,
    mode: sandboxMode,
    allowNetwork,
    strict: false,
  });

  const res = await new Promise((done) => {
    const child = spawnTree(wrapped.command, wrapped.args, { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const onAbort = () => void stopTree(child);
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    const push = (chunk) => {
      const s = chunk.toString('utf8');
      out += s;
      if (out.length > 64_000) out = out.slice(-64_000);
      onDelta?.(s);
    };
    child.stdout.on('data', push);
    child.stderr.on('data', push);
    child.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      done({ code: 1, output: err.message });
    });
    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      done({ code: code ?? 1, output: out.trim() || '(no output)' });
    });
  });

  await runLifecycleHooks(
    'PostToolUse',
    { toolName: 'Bash', command, ok: res.code === 0, exitCode: res.code, sandboxed: wrapped.sandboxed, source: 'tui' },
    { workspaceRoot: cwd },
  );

  return {
    ok: res.code === 0,
    code: res.code,
    output: res.output,
    sandboxed: wrapped.sandboxed,
    backend: wrapped.backend,
    mode: sandboxMode,
    elapsedMs: Date.now() - startedAt,
  };
}

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/**
 * Collects the changes to review: everything uncommitted by default (staged, unstaged and new files),
 * or just the index (`staged`), or the branch since `base`. `file` limits it to one path.
 */
export async function collectReviewDiff(cwd, { staged = false, base = '', file = '' } = {}) {
  if (base.startsWith('-')) return { ok: false, error: `"${base}" is not a branch or commit.` }; // git would read it as an option
  const hasHead = (await runGitCommand(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD'])).code === 0;
  const range = staged ? ['--cached'] : base ? [`${base}...HEAD`] : [hasHead ? 'HEAD' : EMPTY_TREE];
  // `--relative` keeps names resolvable from a subfolder; git reports them from the repository root otherwise.
  const diffArgs = ['-c', 'core.quotePath=false', 'diff', '--relative', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/'];
  const only = file ? ['--', file] : ['--'];
  const [diffRes, namesRes, newRes] = await Promise.all([
    runGitCommand(cwd, [...diffArgs, ...range, ...only]),
    runGitCommand(cwd, [...diffArgs, '--name-only', '-z', ...range, ...only]),
    staged || base ? { code: 0, stdout: '' } : runGitCommand(cwd, ['ls-files', '--others', '--exclude-standard', '-z', ...only]),
  ]);
  const failed = [diffRes, namesRes, newRes].find((r) => r.code !== 0);
  if (failed) return { ok: false, error: failed.stderr.trim().split('\n')[0] || 'git diff failed.' };

  const split = (out) => out.split('\0').filter(Boolean);
  const untracked = split(newRes.stdout);
  const newFiles = untracked
    .map((file) => ({ file, body: readSmallFile(join(cwd, file), 8000) }))
    .filter(({ body }) => body && !body.includes('\0'))
    .map(({ file, body }) => `--- /dev/null\n+++ b/${file}\n${body.split('\n').map((l) => `+${l}`).join('\n')}\n`);
  return { ok: true, files: [...split(namesRes.stdout), ...untracked], diff: [diffRes.stdout, ...newFiles].join('') };
}

/** Static checks over a set of changed files. Uses no model and no tokens. */
export async function runStaticReview(cwd, files) {
  const { runIncrementalStaticCheckOnFiles } = await import('../../packages/workspace-host/src/static-check.mjs');
  return {
    staticCheck: runIncrementalStaticCheckOnFiles(cwd, files),
    matchedRules: matchScopedRules(cwd, files, { includeAlways: false }),
  };
}

/** `/review`: static checks plus a diff summary, rendered as Markdown. */
export async function runInstantLocalReview(cwd) {
  const changes = await collectReviewDiff(cwd);
  if (!changes.ok) {
    return { markdown: `Could not read changes: ${changes.error}`, filesCount: 0, blockingCount: 1, findingsCount: 0 };
  }
  const { files } = changes;
  const { staticCheck, matchedRules } = await runStaticReview(cwd, files);
  const diffRes = await runGitCommand(cwd, ['diff', '--stat', 'HEAD']);

  const lines = [
    `### Quick check of ${files.length} changed file${files.length === 1 ? '' : 's'}`,
  ];
  if (staticCheck.findings.length > 0) {
    lines.push('', `Found ${staticCheck.findings.length} thing${staticCheck.findings.length === 1 ? '' : 's'} to look at:`, '');
    for (const f of staticCheck.findings.slice(0, 15)) {
      lines.push(`- **[${f.severity}]** \`${f.relPath}:${f.line}\` — \`${f.ruleId}\`: ${f.message}`);
    }
  } else if (files.length > 0) {
    lines.push('', 'No passwords, keys or unsafe code found. This check uses no tokens, and it does not look for other bugs.');
  } else {
    lines.push('', 'Nothing has changed since your last commit.');
  }
  if (matchedRules.length) {
    lines.push('', `Project rules for these files: ${matchedRules.map((r) => `\`${r.file}\``).join(', ')}`);
  }
  if (diffRes.code === 0 && diffRes.stdout.trim()) {
    lines.push('', '```diff', diffRes.stdout.trim().slice(0, 2000), '```');
  }

  return {
    markdown: lines.join('\n'),
    filesCount: files.length,
    blockingCount: staticCheck.blockingCount,
    findingsCount: staticCheck.findings.length,
  };
}

/** Undoes one change on disk (`undo`), or puts it back. `patch` comes from `parseDiff`. Changes nothing unless all of it fits. */
export async function applyChange(cwd, patch, { undo = false } = {}) {
  const dir = mkdtempSync(join(os.tmpdir(), 'skimpcode-change-'));
  const file = join(dir, 'change.patch');
  try {
    writeFileSync(file, patch, 'utf8');
    return await applyPatch(cwd, file, ['--recount', ...(undo ? ['--reverse'] : [])]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function applyPatch(cwd, file, args) {
  const res = await runGitCommand(cwd, ['apply', '--whitespace=nowarn', ...args, file]);
  return { ok: res.code === 0, error: res.stderr.trim().split('\n')[0] || '' };
}

/** New files over this size are not copied before every message, so `/undo` leaves them alone. */
const SNAPSHOT_MAX_BYTES = 5 * 1024 * 1024;

/**
 * Remembers what the files in `cwd` looked like, so a whole turn can be undone, whichever agent or command changed them.
 * Git makes the copies, but into a temporary folder: the person's repository, staging area and history are not touched.
 *
 * `take()` gives an id for how things are now, or null outside git. `since(id)` gives `{ files, undo, redo }`, or null
 * when nothing changed. Undo and redo change nothing unless all of it fits.
 */
export function openSnapshots(cwd) {
  let dir = null;
  let env = null;
  let patches = 0;

  const copy = async () => {
    const where = await runGitCommand(cwd, ['rev-parse', '--path-format=absolute', '--git-path', 'index', '--git-path', 'objects']);
    if (where.code !== 0) return null;
    const [index, objects] = where.stdout.trim().split('\n');
    if (!dir) {
      dir = mkdtempSync(join(os.tmpdir(), 'skimpcode-undo-'));
      mkdirSync(join(dir, 'objects'));
      env = { ...process.env, GIT_INDEX_FILE: join(dir, 'index'), GIT_OBJECT_DIRECTORY: join(dir, 'objects'), GIT_ALTERNATE_OBJECT_DIRECTORIES: objects };
    }
    // Starting from the real index means only files that differ from it are read.
    if (existsSync(index)) {
      copyFileSync(index, env.GIT_INDEX_FILE);
      // Git reads a file again when it changed as late as the index did. A copy that looked newer would hide that edit.
      const saved = Math.floor(statSync(index).mtimeMs / 1000);
      utimesSync(env.GIT_INDEX_FILE, saved, saved);
    }
    const fresh = await runGitCommand(cwd, ['ls-files', '--others', '--exclude-standard', '-z', '--', '.']);
    const huge = fresh.stdout.split('\0').filter((name) => name && (statSync(join(cwd, name), { throwIfNoEntry: false })?.size || 0) > SNAPSHOT_MAX_BYTES);
    await runGitCommand(cwd, ['add', '--all', '--ignore-errors', '--', '.', ...huge.map((name) => `:(exclude,literal)${name}`)], 10_000, env);
    const tree = await runGitCommand(cwd, ['write-tree'], 10_000, env);
    return tree.code === 0 ? tree.stdout.trim() : null;
  };
  /** A full disk, or the app closing right now, costs the undo and never the message. */
  const take = () => copy().catch(() => null);

  const since = async (id) => {
    const now = id && (await take());
    if (!now || now === id) return null;
    const names = await runGitCommand(cwd, ['diff', '--name-only', '--no-renames', '--relative', '-z', id, now, '--', '.'], 10_000, env);
    const files = names.stdout.split('\0').filter(Boolean);
    const patch = join(dir, `${(patches += 1)}.patch`);
    // Git writes the file itself, so no byte of it is changed on the way.
    const diff = await runGitCommand(cwd, ['diff', '--binary', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--src-prefix=a/', '--dst-prefix=b/', `--output=${patch}`, id, now, '--', '.'], 10_000, env);
    if (diff.code !== 0 || !files.length) return null;
    return { files, undo: () => applyPatch(cwd, patch, ['--reverse']), redo: () => applyPatch(cwd, patch, []) };
  };

  return { take, since, close: () => dir && rmSync(dir, { recursive: true, force: true }) };
}

/** Extracts the last fenced code block from Markdown text for `/copy code`. */
export function extractLastCodeBlock(markdown) {
  return codeBlocks(markdown).at(-1)?.trimEnd() ?? null;
}

/** Copies text to the OS clipboard (`pbcopy` on macOS, `wl-copy`/`xclip` on Linux). */
export function copyToClipboard(text) {
  return new Promise((done) => {
    const candidates =
      process.platform === 'darwin'
        ? [['/usr/bin/pbcopy', []]]
        : [['wl-copy', []], ['xclip', ['-selection', 'clipboard']], ['xsel', ['--clipboard', '--input']]];
    const [cmd, args] = candidates.find(([c]) => c.startsWith('/') ? existsSync(c) : true) || [];
    if (!cmd) return done(false);
    const child = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'ignore'] });
    child.on('error', () => done(false));
    child.on('close', (code) => done(code === 0));
    child.stdin.end(String(text || ''));
  });
}

/* ---------------- Persistent Session Store ---------------- */

export function createNewSession(cwd, title = 'New session') {
  return {
    id: `ses_${randomUUID().slice(0, 8)}`,
    title,
    cwd,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    messages: [],
    undoStack: [],
    nativeSessionIds: {},
    tokensUsed: 0,
    cachedTokens: 0,
    zeroTokenChecks: 0,
  };
}

const MAX_SAVED_SESSIONS = 100;

export function loadSavedSessions(sessionsPath = TUI_SESSIONS_PATH) {
  return (readSaved(sessionsPath, 'chats', Array.isArray) ?? []).slice(0, MAX_SAVED_SESSIONS);
}

let lastSaveFailed = false;

/** Saves one session next to whatever other SkimpCode processes have saved since. False when it could not, which the user hears once. */
export function saveSession(session, sessionsPath = TUI_SESSIONS_PATH) {
  try {
    const rest = loadSavedSessions(sessionsPath).filter((s) => s.id !== session.id);
    writeSaved(sessionsPath, [session, ...rest].slice(0, MAX_SAVED_SESSIONS));
    lastSaveFailed = false;
  } catch (err) {
    if (!lastSaveFailed) savedDataProblem(`SkimpCode could not save this chat: ${err.message}`);
    lastSaveFailed = true;
  }
  return !lastSaveFailed;
}

/** Finds a saved session by id, or the latest one for `cwd` when no id is given. */
export function findSession({ id, cwd }, sessions = loadSavedSessions()) {
  return sessions.find((s) => (id ? s.id === id : s.cwd === cwd)) || null;
}

export function deleteSession(id, sessionsPath = TUI_SESSIONS_PATH) {
  const rest = loadSavedSessions(sessionsPath).filter((s) => s.id !== id);
  writeSaved(sessionsPath, rest);
}

export function exportSessionMarkdown(session, outDir) {
  const safeName = (session.title || 'session').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'session';
  const fileName = `skimpcode-${safeName}-${session.id}.md`;
  const target = join(outDir, fileName);
  writeFileSync(target, sessionMarkdown(session), 'utf8');
  return target;
}

export function sessionMarkdown(session) {
  return [
    `# ${session.title || 'SkimpCode Session'}`,
    '',
    `- **Session ID**: \`${session.id}\``,
    `- **Workspace**: \`${session.cwd}\``,
    `- **Updated**: ${session.updatedAt}`,
    `- **Tokens**: ${session.tokensUsed} (cached: ${session.cachedTokens || 0}, local checks: ${session.zeroTokenChecks || 0})`,
    '',
    '---',
    '',
    ...session.messages.map((m) => {
      const heading = m.role === 'user' ? '## User' : m.role === 'shell' ? `## Shell (\`${m.command || ''}\`)` : m.role === 'system' ? '## System' : `## Assistant (${m.provider || 'skimpcode'})`;
      return `${heading}\n\n${m.content}\n`;
    }),
  ].join('\n');
}
