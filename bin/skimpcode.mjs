#!/usr/bin/env node
/**
 * SkimpCode CLI entry point (`skimpcode`).
 *
 * `COMMANDS` is the single source for parsing and help, so an option that is not listed for a command is
 * rejected instead of leaking into the prompt. Heavy modules load inside each command to keep startup fast.
 */
import { spawn } from 'node:child_process';
import { existsSync, fstatSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { detectSandboxBackend, SANDBOX_MODES, wrapSpawnWithSandbox } from '../shared/command-sandbox.mjs';
import {
  inspectUserHooks,
  inspectWorkspaceHooks,
  LIFECYCLE_HOOK_EVENTS,
  loadLifecycleHooks,
  runLifecycleHooks,
  setWorkspaceHookTrust,
} from '../shared/lifecycle-hooks.mjs';
import { stopAllTrees } from '../shared/process-tree.mjs';
import { onSavedDataProblem } from '../shared/saved-data.mjs';
import { formatScopedRulesBlock, loadRepositoryRules, matchScopedRules } from '../shared/scoped-rules.mjs';

const MAX_STDIN_BYTES = 512_000;
const STDIN_WAIT_MS = 3000;
const MAX_REVIEW_DIFF_CHARS = 120_000;
const EFFORT_LEVELS = Object.freeze(['auto', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

class UsageError extends Error {}

/** What SIGINT, SIGTERM and SIGHUP do right now. A command with something to stop first puts its own handler here. */
let onSignal = (_signal, number) => process.exit(128 + number);
/** The exit code once a signal has asked a turn to stop. */
let stopCode = 0;

const OPTIONS = {
  help: { type: 'boolean', short: 'h', desc: 'Show help' },
  version: { type: 'boolean', short: 'v', desc: 'Show the version' },
  cwd: { type: 'string', arg: 'dir', desc: 'Work in this folder (default: current folder)' },
  json: { type: 'boolean', desc: 'Print one JSON object instead of text' },
  provider: { type: 'string', arg: 'id', desc: 'auto, codex, claude, agy, cerebras, openrouter, openai, anthropic, grok or ollama' },
  model: { type: 'string', short: 'm', arg: 'id', desc: 'Model id, or provider/model' },
  agent: { type: 'string', arg: 'mode', desc: 'build, plan (read-only), review (read-only) or fast' },
  sandbox: { type: 'string', arg: 'mode', desc: 'workspace-write (default), read-only or off' },
  network: { type: 'boolean', desc: 'Let commands run by the agent use the network' },
  'strict-sandbox': { type: 'boolean', desc: 'Fail if no OS sandbox is available' },
  'carry-on': { type: 'boolean', desc: 'Continue mid-turn on your next login, plan, API key or local Ollama when a limit hits' },
  continue: { type: 'boolean', short: 'c', desc: 'Continue the latest session in this folder' },
  'max-steps': { type: 'string', arg: 'n', desc: 'Stop after this many model calls. API key and Ollama models only' },
  prove: { type: 'boolean', desc: 'Accept finished work only after a command has checked it. API key and Ollama models only' },
  effort: { type: 'string', arg: 'level', desc: 'Reasoning effort: auto, none, minimal, low, medium, high, xhigh or max' },
  'base-url': { type: 'string', arg: 'url', desc: 'Custom OpenAI-compatible base URL' },
  'api-key-env': { type: 'string', arg: 'name', desc: 'Environment variable holding the API key' },
  'context-window': { type: 'string', arg: 'n', desc: 'Context window size in tokens' },
  'max-output-tokens': { type: 'string', arg: 'n', desc: 'Maximum output tokens per model call' },
  trajectory: { type: 'string', arg: 'path', desc: 'Write Harbor ATIF-v1.8 trajectory JSON to this path' },
  yolo: { type: 'boolean', desc: 'Skip permission prompts in unattended containers (still blocks guardrail edits)' },
  'dangerously-skip-permissions': { type: 'boolean', desc: 'Alias for --yolo' },
  config: { type: 'string', arg: 'path', desc: 'Path to provider config JSON (default: ~/.skimpcode/provider.json)' },
  session: { type: 'string', short: 's', arg: 'id', desc: 'Continue a specific session' },
  file: { type: 'string', short: 'f', multiple: true, arg: 'path', desc: 'Add a file to the prompt (repeatable)' },
  theme: { type: 'string', arg: 'id', desc: 'Use this theme once' },
  staged: { type: 'boolean', desc: 'Review staged changes only' },
  base: { type: 'string', arg: 'ref', desc: 'Everything since this branch or commit, not only what is uncommitted' },
  'static-only': { type: 'boolean', desc: 'Run static checks only, with no model call' },
  'fail-on-issues': { type: 'boolean', desc: 'Exit 1 when static checks find a blocking issue' },
  check: { type: 'string', multiple: true, arg: 'command', desc: "Run this instead of the project's own checks (repeatable)" },
  timeout: { type: 'string', arg: 'minutes', desc: 'Stop a check that takes longer than this (default: 10)' },
  mode: { type: 'string', arg: 'mode', desc: 'workspace-write (default) or read-only' },
  files: { type: 'string', arg: 'a,b', desc: 'Show only the rules that apply to these files' },
  tool: { type: 'string', arg: 'name', desc: 'Tool name to send to the hook (default: Bash)' },
  all: { type: 'boolean', desc: 'Include sessions from every folder' },
  targets: { type: 'string', arg: 'list', desc: 'Polyglot targets (default: rust,typescript,python,wasm)' },
  crystallize: { type: 'boolean', desc: 'Crystallize proven primitives into .islx/knowledge-library' },
  'approve-by': { type: 'string', arg: 'owner', desc: 'Human authority approving cleanroom crystallization' },
  out: { type: 'string', arg: 'dir', desc: 'Write emitted .islx and polyglot targets to this folder' },
  library: { type: 'boolean', desc: 'List crystallized capabilities in .islx/knowledge-library' },
  query: { type: 'string', arg: 'intent', desc: 'Execute a crystallized Wasm capability at 0 tokens' },
};

const MODEL_FLAGS = ['provider', 'model', 'sandbox', 'network', 'strict-sandbox'];

const COMMANDS = {
  tui: {
    usage: '["prompt"]',
    desc: 'Open the interactive terminal UI (default)',
    flags: [...MODEL_FLAGS.filter((f) => f !== 'strict-sandbox'), 'carry-on', 'agent', 'continue', 'session', 'theme', 'cwd'],
  },
  exec: {
    usage: '"<prompt>"',
    alias: 'run',
    desc: 'Run one prompt and print the reply; reads piped stdin',
    flags: [
      ...MODEL_FLAGS,
      'carry-on',
      'agent',
      'file',
      'max-steps',
      'prove',
      'effort',
      'base-url',
      'api-key-env',
      'context-window',
      'max-output-tokens',
      'trajectory',
      'yolo',
      'dangerously-skip-permissions',
      'config',
      'continue',
      'session',
      'cwd',
      'json',
    ],
    run: cmdExec,
  },
  review: {
    usage: '',
    desc: 'Check uncommitted changes, then ask a model to review them',
    flags: ['staged', 'base', 'static-only', 'fail-on-issues', 'provider', 'model', 'strict-sandbox', 'cwd', 'json'],
    run: cmdReview,
  },
  verify: {
    usage: '',
    desc: "Run the project's own checks on uncommitted changes, in a sandboxed copy; exits 0 only if they pass",
    flags: ['base', 'check', 'timeout', 'cwd', 'json'],
    run: cmdVerify,
  },
  models: { usage: '', desc: 'List providers and models, and which are set up', flags: ['json'], run: cmdModels },
  sessions: {
    usage: '[list | show <id> | delete <id>]',
    desc: 'List, print or delete saved sessions',
    flags: ['all', 'cwd', 'json'],
    run: cmdSessions,
  },
  sandbox: {
    usage: '[status | run -- <command...>]',
    desc: 'Run a command in the macOS Seatbelt or Linux Bubblewrap sandbox',
    flags: ['mode', 'network', 'cwd', 'json'],
    run: cmdSandbox,
  },
  rules: { usage: '', desc: 'List repository rules and the files they apply to', flags: ['files', 'cwd', 'json'], run: cmdRules },
  hooks: {
    usage: '[list | trust | untrust | test <event>]',
    desc: 'List, trust or run lifecycle hooks',
    flags: ['tool', 'cwd', 'json'],
    run: cmdHooks,
  },
  themes: { usage: '[list | set <id>]', alias: 'theme', desc: 'List or choose a color theme', flags: ['json'], run: cmdThemes },
  doctor: { usage: '', desc: 'Check providers, sandbox, hooks and rules', flags: ['cwd', 'json'], run: cmdDoctor },
  rea: {
    usage: '[<target>]',
    desc: 'Run parallel REA Swarm to dissect, prove .islx, compile polyglot targets, and crystallize',
    flags: ['targets', 'crystallize', 'approve-by', 'out', 'library', 'query', 'cwd', 'json'],
    run: cmdRea,
  },
};

/* ---------------- Parsing & help ---------------- */

function resolveCommand(word) {
  return Object.keys(COMMANDS).find((name) => name === word || COMMANDS[name].alias === word) || null;
}

function parseCommandLine(name, argv) {
  const allowed = [...COMMANDS[name].flags, 'help', ...(name === 'tui' ? ['version'] : [])];
  const options = Object.fromEntries(
    allowed.map((flag) => {
      const { type, short, multiple } = OPTIONS[flag];
      return [flag, { type, ...(short ? { short } : {}), ...(multiple ? { multiple } : {}) }];
    }),
  );
  try {
    const { values, positionals } = parseArgs({ args: argv, options, allowPositionals: true });
    return { flags: values, positionals };
  } catch (err) {
    throw new UsageError(`${err.message.split('. To specify')[0]}. Run \`skimpcode ${name === 'tui' ? '' : `${name} `}--help\`.`);
  }
}

async function validateFlags(flags) {
  const oneOf = (flag, allowed) => {
    if (flags[flag] !== undefined && !allowed.includes(flags[flag])) {
      throw new UsageError(`Unknown --${flag} "${flags[flag]}". Use ${allowed.join(', ')}.`);
    }
  };
  if (flags.cwd !== undefined && !statSync(flags.cwd, { throwIfNoEntry: false })?.isDirectory()) {
    throw new UsageError(`--cwd "${flags.cwd}" is not a folder.`);
  }
  oneOf('sandbox', SANDBOX_MODES);
  oneOf('effort', EFFORT_LEVELS);
  if (flags['max-steps'] !== undefined && !/^[1-9]\d{0,5}$/.test(flags['max-steps'])) {
    throw new UsageError(`--max-steps takes a whole number from 1, not "${flags['max-steps']}".`);
  }
  if (flags['base-url'] !== undefined && !/^https?:\/\/\S+$/i.test(flags['base-url'])) {
    throw new UsageError(`--base-url takes an http:// or https:// URL, not "${flags['base-url']}".`);
  }
  if (flags['api-key-env'] !== undefined && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(flags['api-key-env'])) {
    throw new UsageError(`--api-key-env takes an environment variable name, not "${flags['api-key-env']}".`);
  }
  if (flags['context-window'] !== undefined && !/^[1-9]\d{0,8}$/.test(flags['context-window'])) {
    throw new UsageError(`--context-window takes a whole number from 1, not "${flags['context-window']}".`);
  }
  if (flags['max-output-tokens'] !== undefined && !/^[1-9]\d{0,7}$/.test(flags['max-output-tokens'])) {
    throw new UsageError(`--max-output-tokens takes a whole number from 1, not "${flags['max-output-tokens']}".`);
  }
  oneOf('mode', SANDBOX_MODES.filter((m) => m !== 'off'));
  if (flags.config !== undefined || flags.provider !== undefined || flags.model !== undefined) {
    const { knownProviderIds, loadCustomProviders, parseModelFlag } = await import('./tui/engine.mjs');
    if (flags.config !== undefined) {
      try {
        loadCustomProviders(flags.config, { explicit: true });
      } catch (err) {
        throw new UsageError(err instanceof Error ? err.message : String(err));
      }
    }
    if (flags.provider !== undefined || flags.model !== undefined) {
      oneOf('provider', knownProviderIds(flags.config));
      Object.assign(flags, parseModelFlag(flags.provider, flags.model, flags.config));
      if (flags.model && !flags.provider && flags['base-url']) flags.provider = 'openai';
      if (flags.model && !flags.provider) {
        throw new UsageError(`Which provider has "${flags.model}"? Use provider/model, for example: ollama/${flags.model}.`);
      }
    }
  }
  if (flags.agent !== undefined || flags.theme !== undefined) {
    const { AGENT_MODES, THEME_LIST } = await import('./tui/themes.mjs');
    oneOf('agent', AGENT_MODES.map((m) => m.id));
    oneOf('theme', THEME_LIST.map((t) => t.id));
  }
}

function useRichStyle() {
  if (process.env.NO_COLOR || process.env.FORCE_COLOR === '0') return false;
  return Boolean(process.stdout.isTTY) || Boolean(process.env.FORCE_COLOR);
}

async function makeStyler() {
  const rich = useRichStyle();
  const mod = await import('./tui/themes.mjs');
  const theme = mod.getTheme(mod.loadTuiConfig().theme);
  const style = (text, hex, { bold = false } = {}) =>
    rich ? `${mod.fg(hex)}${bold ? mod.BOLD : ''}${text}${mod.RESET}` : String(text);
  return { rich, theme, mod, style };
}

function readVersion() {
  return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
}

async function printHelp(name) {
  const { rich, theme: t, mod, style } = await makeStyler();
  const heading = (text) => console.log(`\n${style(text, t.text, { bold: true })}`);
  const row = (left, desc, width) => console.log(`  ${style(left.padEnd(width), t.primary)}  ${style(desc, t.textMuted)}`);
  const flagRows = (flags) =>
    flags.forEach((flag) => {
      const { short, arg, desc } = OPTIONS[flag];
      row(`${short ? `-${short}, ` : '    '}--${flag}${arg ? ` <${arg}>` : ''}`, desc, 24);
    });

  if (name) {
    const { usage, desc, alias, flags } = COMMANDS[name];
    console.log(`${desc}.${alias ? ` Alias: ${alias}.` : ''}`);
    heading('Usage');
    console.log(`  skimpcode ${[name === 'tui' ? '' : name, usage, '[options]'].filter(Boolean).join(' ')}`);
    heading('Options');
    flagRows([...flags, 'help']);
    return;
  }

  if (rich) {
    console.log('');
    for (const [l, r] of mod.LOGO_FULL) {
      console.log(`  ${mod.fg(t.logoMuted)}${mod.BOLD}${l}${mod.fg(t.logoBright)}${r}${mod.RESET}`);
    }
    console.log('');
  }
  console.log(`SkimpCode ${readVersion()}: a terminal coding agent for Claude Code, Codex, API keys and local models.`);
  heading('Usage');
  console.log('  skimpcode [command] [options]');
  heading('Commands');
  for (const [cmd, { usage, desc }] of Object.entries(COMMANDS)) row(`${cmd === 'tui' ? '' : `${cmd} `}${usage}`.trim(), desc, 46);
  heading('Options');
  flagRows([...COMMANDS.tui.flags, 'help', 'version']);
  heading('Examples');
  for (const example of [
    'skimpcode "fix the failing tests"',
    'git diff | skimpcode exec "write a commit message"',
    'skimpcode exec -c "now add a test for it"',
    'skimpcode exec -m ollama/qwen2.5-coder:7b "explain src/index.ts"',
    'skimpcode review --static-only --fail-on-issues',
  ]) console.log(`  ${style(example, t.accent)}`);
  console.log(`\nRun \`skimpcode <command> --help\` for a command's options.`);
}

/* ---------------- Prompts ---------------- */

/**
 * Reads what was piped in. Tools and CI often start a program with an open stdin that never gets data or closes. That is
 * a socket, while a shell's `a | b` is a pipe, so with a prompt already given (`optional`) an idle socket is let go.
 * A quiet pipe may only be slow (`npm test | skimpcode exec "fix it"`), so it says what it is waiting for.
 */
async function readPipedStdin({ optional }) {
  if (process.stdin.isTTY) return '';
  const chunks = [];
  let total = 0;
  let gaveUp = false;
  const timer = setTimeout(() => {
    gaveUp = optional && fstatSync(0).isSocket();
    console.error(gaveUp ? 'Nothing was piped in, so going on without it.' : 'Waiting for piped input to end. If there is none, add < /dev/null.');
    if (gaveUp) process.stdin.destroy();
  }, STDIN_WAIT_MS);
  try {
    for await (const chunk of process.stdin) {
      clearTimeout(timer);
      chunks.push(chunk);
      total += chunk.length;
      if (total > MAX_STDIN_BYTES) {
        console.error(`Warning: piped input is over ${MAX_STDIN_BYTES / 1000} KB. Only the first part was sent.`);
        break;
      }
    }
  } catch (err) {
    if (!gaveUp) throw err;
  } finally {
    clearTimeout(timer);
  }
  return Buffer.concat(chunks).subarray(0, MAX_STDIN_BYTES).toString('utf8').trim();
}

function noteSkippedHooks(cwd) {
  const { count, problems, trusted } = inspectWorkspaceHooks(cwd);
  if (trusted) return;
  for (const problem of problems) console.error(`Skipped this repository's hooks: ${problem}`);
  if (count) console.error(`Skipped ${count} untrusted hook(s) or setting(s) that run commands. Review: skimpcode hooks. Allow: skimpcode hooks trust.`);
}

/** Runs work that the first SIGINT, SIGTERM or SIGHUP stops in good order, and a second one at once. */
async function stoppable(work) {
  const abort = new AbortController();
  const endNow = onSignal;
  onSignal = (signal, number) => {
    if (stopCode) endNow(signal, number);
    stopCode = 128 + number;
    abort.abort();
  };
  try {
    return await work(abort.signal);
  } finally {
    onSignal = endNow;
  }
}

/**
 * Runs one headless turn and returns a JSON-ready report. Text mode streams the reply to stdout and keeps
 * progress on stderr, so the reply can be piped.
 */
async function runHeadlessTurn({ cwd, flags, prompt, agent, sandbox, files = [], session }) {
  const engine = await import('./tui/engine.mjs');
  const { loadTuiConfig } = await import('./tui/themes.mjs');
  noteSkippedHooks(cwd);

  // Stay with the session's provider so its own transcript can be resumed.
  const previous = session.messages.findLast((m) => m.role === 'assistant' && m.provider);
  const config = loadTuiConfig();
  const saved = previous || config;
  const choice = engine.resolveProviderChoice(
    flags.provider || saved.provider,
    flags.model || (flags.provider && flags.provider !== saved.provider ? '' : saved.model),
    flags.config,
  );

  const tools = new Map();
  let streamed = '';
  let gap = ''; // trailing blank lines, printed only if more text follows
  let midLine = false; // on a terminal, progress must not land on the end of the reply's last line
  const note = (text) => {
    console.error(midLine && process.stdout.isTTY ? `\n${text}` : text);
    midLine = false;
  };
  /** Asks about one step. Anything but y is a no, and so is a closed or stopped terminal. */
  const askStep = (question) => new Promise((done) => {
    if (question.signal.aborted) return done('deny');
    const { title, detail } = engine.stepQuestion(question);
    note(`\n${title}\n\n  ${detail.replaceAll('\n', '\n  ')}\n`);
    // Not a "terminal" to readline: it would keep Ctrl-C for itself.
    const line = createInterface({ input: process.stdin, output: process.stderr, terminal: false });
    line.once('close', () => done('deny'));
    question.signal.addEventListener('abort', () => line.close(), { once: true });
    line.question('Do it? y/N ', (answer) => { done(/^y(es)?$/i.test(answer.trim()) ? 'allow' : 'deny'); line.close(); });
  });
  let asking = Promise.resolve();
  const yolo = Boolean(flags.yolo || flags['dangerously-skip-permissions']);
  const onAsk =
    process.stdin.isTTY && process.stderr.isTTY && !flags.json && !yolo
      ? (question) => (asking = asking.then(() => askStep(question)))
      : undefined;
  const res = await stoppable((signal) => engine.runStreamingTurn({
    cwd,
    prompt,
    ...(onAsk ? { onAsk } : {}),
    provider: choice.provider,
    model: choice.model,
    agentModeId: agent,
    sandboxMode: sandbox,
    allowNetwork: Boolean(flags.network),
    strictSandbox: Boolean(flags['strict-sandbox']),
    carryOn: Boolean(flags['carry-on']),
    maxSteps: flags['max-steps'] && Number(flags['max-steps']),
    requireProof: Boolean(flags.prove),
    effort: flags.effort,
    baseUrl: flags['base-url'],
    apiKeyEnv: flags['api-key-env'],
    contextWindow: flags['context-window'] ? Number(flags['context-window']) : undefined,
    maxOutputTokens: flags['max-output-tokens'] ? Number(flags['max-output-tokens']) : undefined,
    bypassPermissions: yolo,
    providerConfigPath: flags.config,
    source: 'cli',
    touchedFiles: [...new Set([...files, ...engine.extractMentionedFiles(prompt, cwd)])],
    history: session.messages,
    sessionId: session.id,
    nativeSessions: session,
    signal,
    onMeta: ({ effectiveProvider, effectiveModel }) => {
      if (!flags.json) console.error(`> ${[effectiveProvider, effectiveModel].filter(Boolean).join('/')} (${sandbox})`);
      const os = detectSandboxBackend();
      if (sandbox !== 'off' && effectiveProvider !== 'codex' && !os.available) console.error(`Warning: no OS sandbox. ${os.reason}`);
    },
    onTool: (step) => {
      const tool = { ...tools.get(step.id), ...step };
      tools.set(step.id, tool);
      if (step.done && !flags.json) note(`${tool.ok === false ? '✗' : '✓'} ${tool.name || 'Tool'} ${tool.target || ''}`.trimEnd());
    },
    onNotice: (text) => {
      if (!flags.json) note(text);
    },
    onDelta: (delta) => {
      streamed += delta;
      const text = gap + delta;
      const body = text.trimEnd();
      gap = text.slice(body.length);
      if (!flags.json) process.stdout.write(body);
      if (body) midLine = true;
    },
  }));

  if (!flags.json) {
    if (!streamed.trim() && res.text) process.stdout.write(res.text);
    if (streamed || res.text) process.stdout.write('\n');
    if (res.skipped) console.error(`Not done, because of your rules:\n${res.skipped.map(({ step, target }) => `  ${step}: ${target.slice(0, 160)}`).join('\n')}`);
  }

  const safetyBlocked = !onAsk && !yolo && Boolean(res.skipped?.length);
  const ok = Boolean(res.ok) && !safetyBlocked;
  const error =
    res.error ||
    (safetyBlocked ? `Blocked by safety rules: ${res.skipped.map((s) => `${s.step} (${s.target})`).join('; ')}` : '');

  if (flags.trajectory) {
    const trajectoryPath = resolve(flags.trajectory);
    mkdirSync(dirname(trajectoryPath), { recursive: true });
    const trajectory = res.trajectory || {
      schema_version: 'ATIF-v1.8',
      session_id: session.id,
      agent: {
        name: 'skimpcode',
        version: readVersion(),
        ...(res.effectiveModel ? { model_name: res.effectiveModel } : {}),
      },
      steps: [
        { step_id: 1, source: 'user', message: prompt },
        {
          step_id: 2,
          source: 'agent',
          message: String(res.text || error || ''),
          ...(res.effectiveModel ? { model_name: res.effectiveModel } : {}),
          metrics: {
            prompt_tokens: res.inputTokens || 0,
            completion_tokens: res.outputTokens || 0,
            cached_tokens: res.cachedTokens || 0,
          },
        },
      ],
      final_metrics: {
        total_prompt_tokens: res.inputTokens || 0,
        total_completion_tokens: res.outputTokens || 0,
        total_cached_tokens: res.cachedTokens || 0,
        total_steps: 2,
      },
    };
    writeFileSync(trajectoryPath, `${JSON.stringify(trajectory, null, 2)}\n`, 'utf8');
  }

  let kept = false;
  if (res.text) {
    if (session.title === 'New session') session.title = prompt.replace(/\s+/g, ' ').slice(0, 44);
    session.messages.push(
      { role: 'user', content: prompt, agentMode: agent, files },
      {
        role: 'assistant',
        provider: res.effectiveProvider,
        model: res.effectiveModel,
        content: res.text,
        error: !ok,
        elapsedMs: res.elapsedMs,
        inputTokens: res.inputTokens,
        tokensOut: res.outputTokens,
        cachedTokens: res.cachedTokens,
      },
    );
    engine.rememberNativeSession(session, res);
    session.tokensUsed += (res.inputTokens || 0) + (res.outputTokens || 0);
    session.cachedTokens += res.cachedTokens || 0;
    session.updatedAt = new Date().toISOString();
    kept = engine.saveSession(session);
  }

  return {
    ok,
    exitCode: ok ? 0 : res.cancelled ? stopCode : res.blocked ? 2 : 1,
    sessionId: kept ? session.id : null,
    provider: res.effectiveProvider,
    model: res.effectiveModel || null,
    sandbox: res.sandbox || sandbox,
    sandboxBackend: res.sandboxBackend || 'none',
    output: res.text,
    ...(error ? { error } : {}),
    ...(res.skipped ? { skipped: res.skipped } : {}),
    ...(res.failedOver?.length ? { failedOver: res.failedOver } : {}),
    tools: [...tools.values()].map(({ name, target, ok: stepOk }) => ({ name, target, ok: stepOk !== false })),
    usage: { inputTokens: res.inputTokens || 0, outputTokens: res.outputTokens || 0, cachedTokens: res.cachedTokens || 0 },
    elapsedMs: res.elapsedMs,
  };
}

function finishTurn(report, flags) {
  if (flags.json) console.log(JSON.stringify(report, null, 2));
  else if (!report.ok) console.error(`Error: ${report.error}`);
  return report.exitCode;
}

async function cmdExec(flags, positionals) {
  const { createNewSession, findSession } = await import('./tui/engine.mjs');
  const { expandSlashCommand, listSlashCommands } = await import('./tui/commands.mjs');
  let cwd = resolve(flags.cwd || '.');
  let session = null;
  if (flags.session || flags.continue) {
    session = findSession({ id: flags.session, cwd });
    if (!session) {
      throw new UsageError(
        flags.session ? `No saved session "${flags.session}". Run \`skimpcode sessions --all\`.` : 'No saved session in this folder yet.',
      );
    }
    if (!flags.cwd) cwd = session.cwd;
  }

  const typed = positionals.join(' ').trim();
  const piped = await readPipedStdin({ optional: Boolean(typed) });
  const asked = (typed.startsWith('/') && expandSlashCommand(typed, listSlashCommands(cwd))) || typed;
  const prompt = typed && piped ? `${asked}\n\n<stdin>\n${piped}\n</stdin>` : asked || piped;
  if (!prompt) throw new UsageError('Give a prompt, for example: skimpcode exec "fix the failing tests".');

  const files = flags.file || [];
  const missing = files.find((file) => !statSync(join(cwd, file), { throwIfNoEntry: false })?.isFile());
  if (missing) throw new UsageError(`--file "${missing}" was not found in ${cwd}.`);

  const agent = flags.agent || 'build';
  const sandbox = agent === 'plan' || agent === 'review' ? 'read-only' : flags.sandbox || 'workspace-write';
  const report = await runHeadlessTurn({ cwd, flags, prompt, agent, sandbox, files, session: session || createNewSession(cwd) });
  return finishTurn(report, flags);
}

async function cmdReview(flags) {
  const { collectReviewDiff, createNewSession, runStaticReview } = await import('./tui/engine.mjs');
  const cwd = resolve(flags.cwd || '.');
  const changes = await collectReviewDiff(cwd, { staged: flags.staged, base: flags.base });
  if (!changes.ok) {
    if (flags.json) console.log(JSON.stringify({ ok: false, error: changes.error }, null, 2));
    else console.error(`Error: ${changes.error}`);
    return 1;
  }

  const { files } = changes;
  const { staticCheck, matchedRules } = await runStaticReview(cwd, files);
  const blocked = staticCheck.blockingCount > 0;
  const report = {
    ok: !blocked,
    files,
    staticCheck,
    matchedScopedRules: matchedRules.map((r) => ({ file: r.file, matchedFiles: r.matchedFiles })),
  };

  if (!flags.json) {
    const { theme: t, style } = await makeStyler();
    const bar = style('┃', blocked ? t.error : t.accent);
    const verdict = !files.length ? 'no changes to review' : blocked ? `${staticCheck.blockingCount} blocking issue(s)` : 'no blocking issues';
    console.log(`${bar} ${style('Static checks', t.primary, { bold: true })}  ${files.length} file(s), ${verdict}`);
    for (const f of staticCheck.findings) {
      const color = f.severity === 'HIGH' || f.severity === 'CRITICAL' ? t.error : t.warning;
      console.log(`${bar}   ${style(`[${f.severity}]`, color, { bold: true })} ${f.relPath}:${f.line} ${style(f.ruleId, t.secondary)} ${f.message}`);
    }
    if (matchedRules.length) console.log(`${bar}   Rules: ${matchedRules.map((r) => r.file).join(', ')}`);
  }

  const gate = flags['fail-on-issues'] && blocked ? 1 : 0;
  if (flags['static-only'] || !files.length) {
    if (flags.json) console.log(JSON.stringify(report, null, 2));
    return gate;
  }

  const clipped = changes.diff.length > MAX_REVIEW_DIFF_CHARS;
  if (clipped) console.error(`Warning: the diff is too long to send whole. The model sees the first ${MAX_REVIEW_DIFF_CHARS / 1000}k characters.`);
  const prompt = [
    'Review this git diff for concrete bugs, regressions, security issues and missing edge cases.',
    'Report only real issues, each with its file:line and a concise fix. Say so plainly if there are none.',
    matchedRules.length ? `\nRepository rules that apply:\n${formatScopedRulesBlock(matchedRules)}` : '',
    staticCheck.findings.length ? `\nStatic findings:\n${JSON.stringify(staticCheck.findings, null, 2)}` : '',
    `\nGit diff (${files.length} files${clipped ? ', truncated' : ''}):\n${changes.diff.slice(0, MAX_REVIEW_DIFF_CHARS)}`,
  ].filter(Boolean).join('\n');

  const session = createNewSession(cwd, `Review of ${files.length} file(s)`);
  const turn = await runHeadlessTurn({ cwd, flags, prompt, agent: 'review', sandbox: 'read-only', session });
  return finishTurn(flags.json ? { ...report, ...turn, ok: report.ok && turn.ok } : turn, flags) || gate;
}

async function cmdVerify(flags, positionals) {
  if (positionals.length) throw new UsageError(`To check everything since a branch or commit: skimpcode verify --base ${positionals[0]}`);
  const minutes = Number(flags.timeout ?? 10);
  if (!(minutes > 0)) throw new UsageError('Give --timeout in minutes, for example: --timeout 20.');
  if (flags.check?.some((command) => !command.trim())) throw new UsageError('Give --check a command, for example: --check "npm test".');
  const { checkChange } = await import('../shared/project-checks.mjs');
  const { failureText } = await import('../shared/test-failures.mjs');
  const { runGitCommand } = await import('./tui/engine.mjs');

  const cwd = resolve(flags.cwd || '.');
  let base = flags.base || 'HEAD';
  if (flags.base) {
    // From where this branch left the other one, or what happened there since would count as undone here.
    const fork = await runGitCommand(cwd, ['merge-base', '--end-of-options', base, 'HEAD']);
    if (fork.code === 0) base = fork.stdout.trim();
  }
  let report;
  try {
    report = await stoppable((signal) => checkChange({
      root: cwd,
      base,
      checks: flags.check?.map((command) => ({ kind: 'command', command })),
      timeoutMs: Math.min(minutes * 60_000, 2 ** 31 - 1), // the longest a timer can wait
      signal,
      onProgress: (step) => {
        if (!flags.json) console.error(`${step}…`);
      },
    }));
  } catch (err) {
    if (!stopCode) throw err;
    return finishTurn({ ok: false, exitCode: stopCode, error: 'Cancelled.' }, flags);
  }

  const ok = report.verdict === 'pass';
  const exitCode = ok ? 0 : 1;
  if (flags.json) {
    console.log(JSON.stringify({ ok, exitCode, ...report }, null, 2));
    return exitCode;
  }
  const { theme: t, style } = await makeStyler();
  const ran = report.checks.filter((c) => c.status !== 'not-run');
  for (const { status, command, durationMs, output, failures } of ran) {
    const [mark, color] = { passed: ['✓', t.accent], broken: ['✗', t.error] }[status] ?? ['–', t.warning];
    console.log(`${style(`${mark} ${command}`, color)}  ${Math.ceil(durationMs / 1000)} s`);
    // What failed before too says nothing about the change, so only the names of its tests are shown. The rest is in the JSON.
    const names = failures && failureText({ ...failures, tests: failures.tests.map((test) => ({ ...test, reason: '' })) });
    const shown = status === 'already-broken' ? names : status !== 'passed' && output;
    if (shown) console.log(shown.replace(/^(?=.)/gm, '  '));
  }
  console.log(`${ran.length ? '\n' : ''}${report.reason}`);
  if (ran.some((c) => c.status === 'too-slow')) console.log('Give it more time with --timeout.');
  return exitCode;
}

/* ---------------- Inspection commands ---------------- */

async function cmdModels(flags) {
  const { checkProviderAvailability, listOllamaModels, modelChoices } = await import('./tui/engine.mjs');
  await listOllamaModels();
  const ready = checkProviderAvailability();
  const models = modelChoices().map((m) => ({ provider: m.provider, model: m.model || null, label: m.label, ready: ready[m.provider] }));
  if (flags.json) {
    console.log(JSON.stringify(models, null, 2));
    return 0;
  }
  const { theme: t, style } = await makeStyler();
  for (const m of models) {
    const id = [m.provider, m.model].filter(Boolean).join('/');
    console.log(`${m.ready ? style('●', t.accent) : style('○', t.textDim)} ${style(id.padEnd(34), m.ready ? t.text : t.textDim)} ${style(m.label, t.textMuted)}`);
  }
  console.log(`\n● available  ○ not set up. Use one with: skimpcode exec -m <id> "<prompt>"`);
  return 0;
}

async function cmdSessions(flags, positionals) {
  const { deleteSession, findSession, loadSavedSessions, sessionMarkdown } = await import('./tui/engine.mjs');
  const [sub = 'list', id] = positionals;
  if (sub === 'list') {
    const cwd = resolve(flags.cwd || '.');
    const sessions = loadSavedSessions().filter((s) => flags.all || s.cwd === cwd);
    if (flags.json) {
      console.log(JSON.stringify(sessions.map(({ id, title, cwd, updatedAt, messages }) => ({ id, title, cwd, updatedAt, messages: messages.length })), null, 2));
      return 0;
    }
    if (!sessions.length) console.log(flags.all ? 'No saved sessions.' : 'No saved sessions in this folder. Use --all to see every folder.');
    for (const s of sessions) console.log(`${s.id}  ${s.updatedAt.slice(0, 16).replace('T', ' ')}  ${s.title}${flags.all ? `  (${s.cwd})` : ''}`);
    return 0;
  }
  if (sub !== 'show' && sub !== 'delete') throw new UsageError(`Unknown sessions command "${sub}". Use list, show or delete.`);
  const session = id && findSession({ id });
  if (!session) throw new UsageError(id ? `No saved session "${id}".` : `Give a session id: skimpcode sessions ${sub} <id>.`);
  if (sub === 'delete') {
    deleteSession(id);
    console.log(flags.json ? JSON.stringify({ ok: true, deleted: id }, null, 2) : `Deleted ${id}.`);
  } else console.log(flags.json ? JSON.stringify(session, null, 2) : sessionMarkdown(session));
  return 0;
}

async function cmdSandbox(flags, positionals) {
  const [sub = 'status', ...command] = positionals;
  if (sub === 'status') {
    const info = detectSandboxBackend();
    if (flags.json) console.log(JSON.stringify(info, null, 2));
    else console.log(info.available ? `Sandbox ready: ${info.backend} (${info.binary})` : `No sandbox: ${info.reason}`);
    return info.available ? 0 : 1;
  }
  if (sub !== 'run') throw new UsageError(`Unknown sandbox command "${sub}". Use status or run.`);
  if (!command.length) throw new UsageError('Give a command after --, for example: skimpcode sandbox run -- npm test.');

  const cwd = resolve(flags.cwd || '.');
  const mode = flags.mode || 'workspace-write';
  const wrapped = wrapSpawnWithSandbox(command[0], command.slice(1), {
    workspaceRoot: cwd,
    cwd,
    mode,
    allowNetwork: Boolean(flags.network),
    strict: true,
  });
  return new Promise((done) => {
    const child = spawn(wrapped.command, wrapped.args, { cwd, stdio: flags.json ? ['inherit', 'pipe', 'pipe'] : 'inherit' });
    const out = { stdout: '', stderr: '' };
    for (const name of ['stdout', 'stderr']) child[name]?.setEncoding('utf8').on('data', (s) => { out[name] += s; });
    // A terminal sends Ctrl-C to the command as well, and the command decides what to do about it. The others come here only.
    onSignal = (signal) => {
      if (signal !== 'SIGINT') child.kill(signal);
    };
    child.on('error', (err) => {
      console.error(`Error: ${err.message}`);
      done(1);
    });
    child.on('close', (exit, signal) => {
      const code = exit ?? 128 + os.constants.signals[signal];
      if (flags.json) console.log(JSON.stringify({ ok: code === 0, code, backend: wrapped.backend, mode, ...out }, null, 2));
      done(code);
    });
  });
}

async function cmdRules(flags) {
  const cwd = resolve(flags.cwd || '.');
  const all = loadRepositoryRules(cwd);
  const files = (flags.files || '').split(',').filter(Boolean);
  const matched = files.length ? matchScopedRules(cwd, files, { includeAlways: true }) : all.map((r) => ({ ...r, matchedFiles: [] }));
  if (flags.json) {
    const rules = matched.map(({ file, alwaysApply, paths, matchedFiles, description }) => ({ file, alwaysApply, paths, matchedFiles, description }));
    console.log(JSON.stringify({ cwd, totalRules: all.length, rules }, null, 2));
    return 0;
  }
  if (!matched.length) console.log('No rules found in .skimpcode/rules, .claude/rules or .cursor/rules.');
  for (const r of matched) {
    const scope = r.alwaysApply ? 'always' : r.paths.join(', ') || 'no paths';
    console.log(`${r.file}  (${scope})${r.matchedFiles.length ? `  applies to ${r.matchedFiles.join(', ')}` : ''}`);
  }
  return 0;
}

const hookLine = ({ name, command, source }) => `${name}  ${command}  (${source})`;

async function cmdHooks(flags, positionals) {
  const cwd = resolve(flags.cwd || '.');
  const [sub = 'list', event] = positionals;
  const found = inspectWorkspaceHooks(cwd);
  const { count, commands, problems, trusted } = found;

  if (sub === 'list') {
    if (flags.json) {
      const map = loadLifecycleHooks({ workspaceRoot: cwd, includeUntrusted: true });
      console.log(JSON.stringify({ trusted, commands, problems, ...Object.fromEntries(map) }, null, 2));
      return 0;
    }
    const mine = inspectUserHooks();
    const broken = [mine.problem, ...problems].filter(Boolean);
    for (const c of [...mine.commands, ...commands]) console.log(hookLine(c));
    for (const problem of broken) console.log(`Cannot use ${problem}`);
    if (!mine.commands.length && !count && !broken.length) console.log('No hooks in ~/.skimpcode/hooks.json, .skimpcode/hooks.json or .claude/settings*.json.');
    if (count) console.log(`\n${count} from this repository: ${trusted ? 'trusted' : 'not trusted, so they do not run. Allow them with: skimpcode hooks trust'}`);
    return 0;
  }
  if (sub === 'trust' || sub === 'untrust') {
    if (sub === 'trust' && !count && !problems.length) throw new UsageError('This repository defines no hooks.');
    setWorkspaceHookTrust(cwd, sub === 'trust' ? found : null);
    if (flags.json) {
      console.log(JSON.stringify({ ok: true, trusted: sub === 'trust', commands }, null, 2));
      return 0;
    }
    if (sub === 'trust') for (const c of commands) console.log(hookLine(c));
    console.log(sub === 'trust' ? `Trusted ${count} hook(s) in ${cwd}. You will be asked again if they change.` : `Hooks in ${cwd} will no longer run.`);
    return 0;
  }
  if (sub !== 'test') throw new UsageError(`Unknown hooks command "${sub}". Use list, trust, untrust or test.`);
  if (!LIFECYCLE_HOOK_EVENTS.includes(event)) throw new UsageError(`Give a hook event: ${LIFECYCLE_HOOK_EVENTS.join(', ')}.`);
  // This runs the hooks for real; `test: true` in the payload lets a hook tell.
  noteSkippedHooks(cwd);
  const outcome = await runLifecycleHooks(event, { toolName: flags.tool || 'Bash', test: true }, { workspaceRoot: cwd });
  console.log(JSON.stringify(outcome, null, 2));
  return outcome.allowed ? 0 : 2;
}

async function cmdThemes(flags, positionals) {
  const { rich, theme: active, mod, style } = await makeStyler();
  const [sub = 'list', id] = positionals;
  if (sub === 'set') {
    const chosen = mod.THEME_LIST.find((t) => t.id === id);
    if (!chosen) throw new UsageError(`Unknown theme "${id ?? ''}". Use ${mod.THEME_LIST.map((t) => t.id).join(', ')}.`);
    mod.saveTuiConfig({ theme: id });
    console.log(flags.json ? JSON.stringify({ ok: true, theme: id }, null, 2) : `Theme set to ${chosen.name}.`);
    return 0;
  }
  if (sub !== 'list') throw new UsageError(`Unknown themes command "${sub}". Use list or set.`);
  if (flags.json) {
    const themes = mod.THEME_LIST.map(({ id, name, tagline }) => ({ id, name, tagline }));
    console.log(JSON.stringify({ active: active.id, themes }, null, 2));
    return 0;
  }
  for (const th of mod.THEME_LIST) {
    const swatch = rich ? `${[th.primary, th.secondary, th.accent, th.warning].map((c) => `${mod.fg(c)}██`).join('')}${mod.RESET}  ` : '';
    console.log(`${th.id === active.id ? '●' : '○'} ${style(th.id.padEnd(16), th.text, { bold: th.id === active.id })} ${swatch}${style(th.tagline, active.textMuted)}`);
  }
  return 0;
}

async function cmdDoctor(flags) {
  const { checkProviderAvailability, listOllamaModels, NO_PROVIDER_HELP, providerLimit } = await import('./tui/engine.mjs');
  const { untilText } = await import('../shared/agent-runtime/limits.mjs');
  const { countLogins } = await import('./tui/logins.mjs');
  const cwd = resolve(flags.cwd || '.');
  await listOllamaModels();
  const { auto, ...providers } = checkProviderAvailability();
  const limits = Object.fromEntries(Object.keys(providers).map((id) => [id, providerLimit(id)]).filter(([, limit]) => limit));
  const sandbox = detectSandboxBackend();
  const { count, problems, trusted } = inspectWorkspaceHooks(cwd);
  const { problem } = inspectUserHooks();
  const broken = [problem, ...problems].filter(Boolean);
  const logins = Object.fromEntries(['claude', 'codex'].map((id) => [id, countLogins(id)]));
  const info = {
    version: readVersion(),
    node: process.version,
    platform: process.platform,
    cwd,
    sandbox,
    providers,
    outOfQuota: limits,
    logins,
    repoRulesCount: loadRepositoryRules(cwd).length,
    hooksProblem: problem,
    repoHooks: { count, trusted, problems },
  };
  const ready = Object.values(providers).some(Boolean);
  if (flags.json) console.log(JSON.stringify(info, null, 2));
  else {
    const { theme: t, style } = await makeStyler();
    const row = (ok, label, value) => console.log(`${ok ? style('●', t.accent) : style('○', t.warning)} ${label.padEnd(12)} ${value}`);
    console.log(`SkimpCode ${info.version}, Node ${info.node}, ${info.platform}\n`);
    for (const [id, ok] of Object.entries(providers)) row(ok && !limits[id], id, !ok ? 'not set up' : limits[id] ? `out of quota${untilText(limits[id])}; auto skips it` : ['codex', 'claude', 'agy'].includes(id) ? `installed${logins[id] > 1 ? `, ${logins[id]} logins` : ''} (sign-in not checked)` : 'ready');
    console.log('');
    row(sandbox.available, 'sandbox', sandbox.available ? sandbox.backend : sandbox.reason);
    row(trusted && !broken.length, 'hooks', broken.length ? broken.join('; ') : `${count} from this repository${count ? (trusted ? ', trusted' : ', not trusted') : ''}`);
    row(true, 'rules', `${info.repoRulesCount} from this repository`);
    if (!ready) console.log(`\n${NO_PROVIDER_HELP}`);
  }
  return 0;
}

async function cmdRea(flags, positionals) {
  const cwd = resolve(flags.cwd || process.cwd());
  const binDir = dirname(fileURLToPath(import.meta.url));
  // Never from the opened folder: what is found here runs, and a cloned repository could plant one.
  const candidates = [
    process.env.ISLX_ENGINE_REPO_ROOT
      ? resolve(process.env.ISLX_ENGINE_REPO_ROOT, 'packages/rea-swarm/src/index.mjs')
      : '',
    resolve(binDir, '..', 'packages', 'rea-swarm', 'src', 'index.mjs'),
    resolve(binDir, '..', '..', '..', 'packages', 'rea-swarm', 'src', 'index.mjs'),
    '/Applications/SkimpCode.app/Contents/Resources/packages/rea-swarm/src/index.mjs',
  ].filter(Boolean);
  const entry = candidates.find((p) => existsSync(p));
  if (!entry) {
    throw new UsageError(
      'REA Swarm requires SkimpCode for Mac (/Applications/SkimpCode.app) or a local SkimpCode engine checkout.',
    );
  }
  const moduleHref = pathToFileURL(entry).href;
  const {
    DEFAULT_POLYGLOT_TARGETS,
    executeFromKnowledgeLibrary,
    formatReaSwarmReportMarkdown,
    loadKnowledgeLibrary,
    runReaSwarm,
  } = await import(/* @vite-ignore */ moduleHref);

  if (flags.library) {
    const lib = loadKnowledgeLibrary(cwd);
    if (flags.json) console.log(JSON.stringify({ ok: true, ...lib }, null, 2));
    else if (lib.entries.length === 0) console.log('No crystallized capabilities in .islx/knowledge-library yet.');
    else {
      for (const e of lib.entries) {
        console.log(`${e.capabilityId}@${e.version} (${e.tier}) — approved by ${e.approvedBy} [${Object.keys(e.artifacts).join(', ')}]`);
      }
    }
    return 0;
  }

  if (flags.query !== undefined) {
    const res = await executeFromKnowledgeLibrary(cwd, { query: flags.query });
    if (flags.json) console.log(JSON.stringify(res, null, 2));
    else if (!res.ok) console.error(`Abstained (${res.code}): ${res.reason}`);
    else console.log(`${res.capabilityId}@${res.version} -> ${res.output} (0 tokens, ${res.elapsedMs} ms)`);
    return res.ok ? 0 : 1;
  }

  if (positionals.length > 1) {
    throw new UsageError('Give at most one target path for `skimpcode rea`.');
  }

  const allowedTargets = new Set(['rust', 'rs', 'typescript', 'ts', 'python', 'py', 'wasm']);
  const targets = flags.targets
    ? String(flags.targets)
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean)
    : [...DEFAULT_POLYGLOT_TARGETS];
  if (targets.length === 0 || targets.some((t) => !allowedTargets.has(t))) {
    throw new UsageError('Supported --targets are rust, typescript, python, and wasm.');
  }

  const targetPath = resolve(cwd, positionals[0] || '.');
  if (!statSync(targetPath, { throwIfNoEntry: false })) {
    throw new UsageError(`Target "${positionals[0]}" was not found.`);
  }

  const approvedBy = flags['approve-by'] ? String(flags['approve-by']).trim() : null;
  const shouldCrystallize = Boolean(flags.crystallize || approvedBy);
  if (shouldCrystallize && !approvedBy) {
    throw new UsageError('Pass --approve-by <owner> to sign and crystallize into .islx/knowledge-library.');
  }

  const report = await runReaSwarm({
    targetPath,
    workspaceRoot: cwd,
    targets,
    crystallize: shouldCrystallize,
    approvedBy,
    lockRecommendedDecisions: Boolean(approvedBy),
    outDir: flags.out ? resolve(cwd, flags.out) : null,
  });

  if (flags.json) console.log(JSON.stringify(report, null, 2));
  else console.log(formatReaSwarmReportMarkdown(report));
  return report.ok ? 0 : 1;
}

/* ---------------- Entry ---------------- */

async function main(argv) {
  const [first, ...rest] = argv;
  if (first === 'help') {
    const name = rest[0] && resolveCommand(rest[0]);
    if (rest[0] && !name) throw new UsageError(`Unknown command "${rest[0]}".`);
    await printHelp(name);
    return 0;
  }

  const explicit = first && resolveCommand(first);
  const name = explicit || 'tui';
  const { flags, positionals } = parseCommandLine(name, explicit ? rest : argv);
  if (flags.version) {
    console.log(readVersion());
    return 0;
  }
  if (flags.help) {
    await printHelp(explicit);
    return 0;
  }
  // `skimpcode reviw` is a typo, not a prompt worth paying for.
  if (!explicit && positionals.length === 1 && /^[a-z-]+$/.test(positionals[0])) {
    throw new UsageError(`Unknown command "${positionals[0]}". Run \`skimpcode --help\`, or use \`skimpcode exec "${positionals[0]}"\` to send it as a prompt.`);
  }
  await validateFlags(flags);
  if (name !== 'tui') {
    onSavedDataProblem((message) => console.error(message));
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, (...args) => onSignal(...args));
    return COMMANDS[name].run(flags, positionals);
  }

  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    if (!argv.length) {
      await printHelp();
      return 0;
    }
    throw new UsageError('The interactive UI needs a terminal. Use `skimpcode exec "<prompt>"` in scripts and pipes.');
  }
  const { launchTui } = await import('./tui/app.mjs');
  return launchTui({ ...flags, version: readVersion(), initialPrompt: positionals.join(' ') });
}

for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (err) => {
    // Nobody reads any more: `skimpcode ... | head`, or a closed terminal.
    if (err.code !== 'EPIPE' && err.code !== 'EIO') throw err;
    if (!stopCode) process.exit(0);
  });
}

main(process.argv.slice(2))
  .catch((err) => {
    const usage = err instanceof UsageError;
    const message = err instanceof Error ? err.message : String(err);
    if (process.argv.includes('--json')) console.log(JSON.stringify({ ok: false, error: message }, null, 2));
    else console.error(`Error: ${message}`);
    if (process.env.SKIMPCODE_DEBUG && !usage) console.error(err);
    return usage ? 2 : 1;
  })
  .then(async (code) => {
    await stopAllTrees();
    // Let buffered output reach a pipe before exiting.
    process.stdout.write('', () => process.exit(code));
  });
