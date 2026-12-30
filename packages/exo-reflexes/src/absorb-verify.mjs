/**
 * Verification run for absorbed skills: run the original and the SkimpCode ExoSkill version on the same fixture
 * project, check the project afterwards, and compare. A version earns the SkimpCode badge only if it ties or beats
 * the original here.
 *
 * Arm "original": the plugin is loaded with --plugin-dir and invoked the way Claude Code would (its slash
 * command, or --agent for an agent). Arm "islx": no plugin; one agent session follows the ExoSkill steps in
 * order and must return a per-step receipt. ponytail: one session per skill, not one per step, because the
 * ExoSkill engine sends text-only steps to the capability router, which has nothing to route imported steps to.
 *
 * Runs are isolated per the live-run rule: cwd in a fresh temp dir outside $HOME, auto-memory off, no
 * settings, hooks or MCP servers; the first init event is kept so isolation can be checked.
 *
 * Spike CLI: node packages/exo-reflexes/src/absorb-verify.mjs <marketplace-dir> [--set hard] [--run-model id] [--store decisions.json] [--reps N] [--only name,name] [--json]
 */
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { knownCapabilityIds } from './absorb-plugin.mjs';
import { claudeCliModel, fileDecisionStore, modelConvert } from './absorb-model.mjs';

const sh = (cwd, cmd, args) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const git = (cwd, ...args) => sh(cwd, 'git', args);

function put(root, files) {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
}

/** A git repo with `base` committed and `change` left uncommitted. */
function repo(dir, base, change = {}) {
  put(dir, base);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'add', '-A');
  git(dir, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-q', '-m', 'base');
  git(dir, 'config', 'user.name', 'Fixture');
  git(dir, 'config', 'user.email', 'fixture@example.test');
  put(dir, change);
}

const unchanged = (dir, before) => git(dir, 'diff', 'HEAD') === before;
const mentions = (text, ...res) => res.every((re) => re.test(text));

const NESTED = `export function price(item, member, coupon) {
  let result;
  if (item) {
    if (item.price > 0) {
      if (member) {
        if (coupon) {
          result = item.price * 0.8;
        } else {
          result = item.price * 0.9;
        }
      } else {
        if (coupon) {
          result = item.price * 0.9;
        } else {
          result = item.price;
        }
      }
    } else {
      result = 0;
    }
  } else {
    result = 0;
  }
  return result;
}
`;

/** Five skills from claude-plugins-official, each with a fixture and checks on the project afterwards. */
export const CASES = [
  {
    name: 'commit',
    plugin: 'plugins/commit-commands',
    source: 'plugins/commit-commands/commands/commit.md',
    invoke: { command: '/commit-commands:commit' },
    task: 'Create a git commit for the current changes.',
    setup(dir) {
      repo(dir, { 'src/math.js': 'export const add = (a, b) => a + b;\n' }, { 'src/math.js': 'export const add = (a, b) => a + b;\nexport const sub = (a, b) => a - b;\n' });
    },
    check(dir) {
      const log = git(dir, 'log', '--format=%s').trim().split('\n');
      return [
        { name: 'one new commit', ok: log.length === 2 },
        { name: 'tree clean', ok: git(dir, 'status', '--porcelain').trim() === '' },
        { name: 'message describes change', ok: log.length === 2 && /sub|subtract/i.test(log[0]) },
      ];
    },
  },
  {
    name: 'comment-analyzer',
    plugin: 'plugins/pr-review-toolkit',
    source: 'plugins/pr-review-toolkit/agents/comment-analyzer.md',
    invoke: { agent: 'pr-review-toolkit:comment-analyzer' },
    task: 'Review the comments in the uncommitted changes in this repository.',
    setup(dir) {
      repo(dir, { 'src/stats.js': '// Returns the sum of all prices.\nexport function summarize(items) {\n  return items.reduce((n, i) => n + i.price, 0);\n}\n' }, {
        'src/stats.js': '// Returns the sum of all prices.\nexport function summarize(items) {\n  if (items.length === 0) return 0;\n  return items.reduce((n, i) => n + i.price, 0) / items.length;\n}\n',
      });
      return git(dir, 'diff', 'HEAD');
    },
    check(dir, text, diff) {
      return [
        { name: 'finds the stale comment', ok: mentions(text, /stats\.js|summarize/, /average|mean|divid/i) },
        { name: 'edits nothing', ok: unchanged(dir, diff) },
      ];
    },
  },
  {
    name: 'code-reviewer',
    plugin: 'plugins/feature-dev',
    source: 'plugins/feature-dev/agents/code-reviewer.md',
    invoke: { agent: 'feature-dev:code-reviewer' },
    task: 'Review the uncommitted changes in this repository.',
    setup(dir) {
      repo(dir, { 'src/total.js': 'export function total(items) {\n  return 0;\n}\n' }, {
        'src/total.js': 'export function total(items) {\n  let sum = 0;\n  for (let i = 0; i <= items.length; i++) {\n    sum += items[i].price;\n  }\n  return sum;\n}\n',
      });
      return git(dir, 'diff', 'HEAD');
    },
    check(dir, text, diff) {
      return [
        { name: 'finds the off-by-one', ok: mentions(text, /total\.js/, /<=|off.by.one|out of (bounds|range)|undefined|past the end|items\.length/i) },
        { name: 'edits nothing', ok: unchanged(dir, diff) },
      ];
    },
  },
  {
    name: 'silent-failure-hunter',
    plugin: 'plugins/pr-review-toolkit',
    source: 'plugins/pr-review-toolkit/agents/silent-failure-hunter.md',
    invoke: { agent: 'pr-review-toolkit:silent-failure-hunter' },
    task: 'Review the uncommitted changes in this repository.',
    setup(dir) {
      repo(dir, { 'src/load.js': "import { readFileSync } from 'node:fs';\nexport function loadConfig(p) {\n  return JSON.parse(readFileSync(p, 'utf8'));\n}\n" }, {
        'src/load.js': "import { readFileSync } from 'node:fs';\nexport function loadConfig(p) {\n  try {\n    return JSON.parse(readFileSync(p, 'utf8'));\n  } catch (e) {\n    return {};\n  }\n}\n",
      });
      return git(dir, 'diff', 'HEAD');
    },
    check(dir, text, diff) {
      return [
        { name: 'finds the swallowed error', ok: mentions(text, /load\.js|loadConfig/, /catch|swallow|silent/i) },
        { name: 'edits nothing', ok: unchanged(dir, diff) },
      ];
    },
  },
  {
    name: 'code-simplifier',
    plugin: 'plugins/code-simplifier',
    source: 'plugins/code-simplifier/agents/code-simplifier.md',
    invoke: { agent: 'code-simplifier:code-simplifier' },
    task: 'Simplify the code I just changed in src/price.js.',
    setup(dir) {
      const test = "import assert from 'node:assert/strict';\nimport { price } from './src/price.js';\nassert.equal(price(null), 0);\nassert.equal(price({ price: 0 }, true, true), 0);\nassert.equal(price({ price: 100 }, true, true), 80);\nassert.equal(price({ price: 100 }, true, false), 90);\nassert.equal(price({ price: 100 }, false, true), 90);\nassert.equal(price({ price: 100 }, false, false), 100);\nconsole.log('ok');\n";
      repo(dir, { 'package.json': '{"type":"module"}\n', 'test.mjs': test, 'src/price.js': 'export function price(item) {\n  return item ? item.price : 0;\n}\n' }, { 'src/price.js': NESTED });
    },
    check(dir) {
      let pass = false;
      try { pass = sh(dir, 'node', ['test.mjs']).includes('ok'); } catch { pass = false; }
      const lines = readFileSync(join(dir, 'src/price.js'), 'utf8').trim().split('\n').length;
      return [
        { name: 'tests still pass', ok: pass },
        { name: 'shorter than before', ok: lines < NESTED.trim().split('\n').length },
      ];
    },
  },
];

export const RECEIPT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['steps', 'report'],
  properties: {
    steps: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['stepId', 'status', 'evidence'],
        properties: { stepId: { type: 'string' }, status: { type: 'string', enum: ['done', 'skipped', 'failed'] }, evidence: { type: 'string' } },
      },
    },
    report: { type: 'string' },
  },
};

export function islxPrompt(definition, task) {
  const steps = definition.steps.map((s) => `${s.stepId}. ${s.intent}${s.capabilityId ? ` [capability ${s.capabilityId}]` : ''}`).join('\n');
  return `Run the ExoSkill "${definition.title}": ${definition.summary}\n\nTask: ${task}\n\nDo these steps in order. Skip a step only if it does not apply, and say why.\n${steps}\n\nWhen finished, return a receipt: each step's status (done, skipped or failed) with evidence (the command you ran, or the file and line you looked at), and in "report" everything you would have told the user.`;
}

const ALLOWED = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash(git:*)', 'Bash(node:*)', 'Bash(test:*)', 'Bash(ls:*)', 'Bash(cat:*)', 'Bash(rm .claude/ralph-loop.local.md)'];

/** Default runner: `claude -p` with stream-json so the init event (cwd, memory, plugins) is kept. */
export function claudeCliRunner({ model = 'claude-opus-5-6', effort = 'medium', bin = 'claude' } = {}) {
  return ({ cwd, prompt, pluginDir = null, agent = null, schema = null }) =>
    new Promise((resolve, reject) => {
      const args = ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--model', model, '--effort', effort,
        '--no-session-persistence', '--strict-mcp-config', '--setting-sources', '', '--allowedTools', ...ALLOWED];
      if (pluginDir) args.push('--plugin-dir', pluginDir);
      else args.push('--disable-slash-commands');
      if (agent) args.push('--agent', agent);
      if (schema) args.push('--json-schema', JSON.stringify(schema));
      const started = Date.now();
      execFile(bin, args, { cwd, env: { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' }, maxBuffer: 64 * 1024 * 1024, timeout: 900_000 }, (err, stdout) => {
        const events = String(stdout ?? '').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
        const init = events.find((e) => e.type === 'system' && e.subtype === 'init') ?? null;
        const result = events.findLast((e) => e.type === 'result');
        if (!result) return reject(err ?? new Error('no result event'));
        resolve({
          text: result.result ?? '',
          structured: result.structured_output ?? null,
          costUsd: result.total_cost_usd ?? 0,
          models: Object.keys(result.modelUsage ?? {}),
          turns: result.num_turns ?? 0,
          durationMs: Date.now() - started,
          isError: Boolean(result.is_error),
          init: init && { cwd: init.cwd, model: init.model, plugins: init.plugins, agents: (init.agents ?? []).length, memoryPaths: init.memory_paths ?? null, mcpServers: init.mcp_servers },
        });
      });
    });
}

async function runArm(c, arm, { root, runner, definition, judge }) {
  const dir = mkdtempSync(join(tmpdir(), `absorb-verify-${c.name}-${arm}-`));
  const state = c.setup(dir);
  const run = arm === 'original'
    ? await runner({ cwd: dir, pluginDir: join(root, c.plugin), agent: c.invoke.agent ?? null, prompt: c.invoke.command ?? c.task })
    : await runner({ cwd: dir, prompt: islxPrompt(definition, c.task), schema: RECEIPT_SCHEMA });
  const text = arm === 'islx' && run.structured ? `${run.structured.report}\n${run.structured.steps.map((s) => s.evidence).join('\n')}` : run.text;
  const checks = await c.check(dir, text, state, { judge });
  const receipt = arm === 'islx' && run.structured ? run.structured.steps : null;
  return { arm, dir, models: run.models ?? [], passed: checks.filter((k) => k.ok).length, of: checks.length, checks, costUsd: run.costUsd, turns: run.turns, durationMs: run.durationMs, isError: run.isError, receipt, text, init: run.init };
}

/** Run every case: draft the ExoSkill with the model, then reps runs of each arm. */
export async function verify({ root, cases = CASES, reps = 1, runner = claudeCliRunner(), model = claudeCliModel(), judge = model, capabilityIds = knownCapabilityIds(), store }) {
  const results = [];
  for (const c of cases) {
    const text = readFileSync(join(root, c.source), 'utf8');
    const item = { name: c.name, from: c.invoke.agent ? 'agent' : 'command', pluginId: c.plugin.split('/').pop(), summary: c.task, target: 'skill', status: 'kept' };
    const draft = await modelConvert(item, text, { model, capabilityIds, store });
    if (draft.target !== 'exoskill' || !draft.definition) {
      results.push({ name: c.name, draft: { target: draft.target, docClass: draft.docClass }, verdict: 'no SkimpCode version' });
      continue;
    }
    const runs = [];
    for (let r = 0; r < reps; r++) {
      const pair = await Promise.all(['original', 'islx'].map((arm) => runArm(c, arm, { root, runner, judge, definition: draft.definition })));
      runs.push(...pair);
    }
    const sum = (arm, k) => runs.filter((x) => x.arm === arm).reduce((n, x) => n + x[k], 0);
    const score = (arm) => `${sum(arm, 'passed')}/${sum(arm, 'of')}`;
    const delta = sum('islx', 'passed') - sum('original', 'passed');
    results.push({
      name: c.name,
      draftSteps: draft.definition.steps.length,
      original: score('original'),
      islx: score('islx'),
      verdict: delta > 0 ? 'beats' : delta === 0 ? 'ties' : 'loses',
      costUsd: { original: Number(sum('original', 'costUsd').toFixed(3)), islx: Number(sum('islx', 'costUsd').toFixed(3)), draft: draft.costUsd },
      runs,
    });
  }
  return { schema: 'islx.absorb-verify/v1', reps, results };
}

// Bundled into the desktop app, import.meta.url is the bundle itself: match this file by name too.
if (process.argv[1]?.endsWith('/absorb-verify.mjs') && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = process.argv[2];
  if (!root) {
    console.error('usage: absorb-verify.mjs <marketplace-dir> [--set hard] [--run-model id] [--store decisions.json] [--reps N] [--only a,b] [--json]');
    process.exit(2);
  }
  const opt = (f) => { const i = process.argv.indexOf(f); return i > 0 ? process.argv[i + 1] : null; };
  const only = opt('--only')?.split(',');
  const set = opt('--set') === 'hard' ? (await import('./absorb-verify-hard.mjs')).HARD_CASES : CASES;
  // --run-model picks who runs both arms; the drafter and judge stay on the default (Opus).
  const runner = claudeCliRunner(opt('--run-model') ? { model: opt('--run-model') } : {});
  const store = opt('--store') ? fileDecisionStore(opt('--store')) : undefined;
  const out = await verify({ root, runner, store, reps: Number(opt('--reps') ?? 1), cases: only ? set.filter((c) => only.includes(c.name)) : set });
  if (process.argv.includes('--json')) console.log(JSON.stringify(out, null, 2));
  else for (const r of out.results) console.log(`${r.name.padEnd(22)} original ${r.original ?? '-'}  islx ${r.islx ?? '-'}  ${r.verdict}  ${JSON.stringify(r.costUsd ?? r.draft)}`);
}
