import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { autoCheckId, autoRouteTurn, autoSkillName, autoTemplateName, routeWorkspaceTurn } from '../electron/workspace-routing';
import * as desktop from '../electron/workspace-desktop-abilities';
import { localCheckId } from '../shared/local-workspace-checks';

vi.mock('electron', () => ({ ipcMain: { handle: () => undefined }, safeStorage: {} }));

const dirs: string[] = [];
const temp = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** An Exo root with a few skills and one catalog block. */
function exoRoot(): string {
  const exo = temp('islx-exo-');
  for (const name of ['taste', 'root-cause', 'security-audit']) {
    mkdirSync(join(exo, 'skills', name), { recursive: true });
    writeFileSync(join(exo, 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name}\n---\nUse ${name} rules.\n`);
  }
  mkdirSync(join(exo, 'catalog', 'rate-limit', 'files'), { recursive: true });
  writeFileSync(join(exo, 'catalog', 'rate-limit', 'ability.yaml'), 'ability: rate-limit\nsummary: A per-key sliding-window rate limiter.\n');
  writeFileSync(join(exo, 'catalog', 'rate-limit', 'files', 'rate-limit.js.tmpl'), 'export function createRateLimiter() {}\n');
  return exo;
}

describe('automatic turn routing triggers', () => {
  it('answers repo questions locally and leaves requests to change things with the agent', () => {
    expect(autoCheckId('are any secrets exposed?')).toBe('secret-scan');
    expect(autoCheckId('was an API key committed?')).toBe('secret-scan');
    expect(autoCheckId('scan for leaked credentials')).toBe('secret-scan');
    expect(autoCheckId('is my .env missing anything?')).toBe('env-doctor');
    expect(autoCheckId('what dependencies changed?')).toBe('lockfile-diff');
    // Changes, topics that only sound alike, and long prompts go to the agent.
    expect(autoCheckId('remove the leaked API key from config.ts')).toBeNull();
    expect(autoCheckId('check the password reset flow')).toBeNull();
    expect(autoCheckId('upgrade dependencies that changed')).toBeNull();
    expect(autoCheckId('how many tokens did that turn use?')).toBeNull();
    expect(autoCheckId(`are any secrets exposed? ${'x'.repeat(200)}`)).toBeNull();
  });

  it('reserves only named native checks, independently of the composer mode', () => {
    expect(autoCheckId).toBe(localCheckId);
    for (const { id, title } of desktop.DESKTOP_ABILITIES) {
      for (const command of [`/${id}`, `/ability ${id}`, `/ability run ${id}`, `/forge ${title}`,
        `[Execution Mode: Auto] /ability ${title} {}`, `please run the ${title}`, `use ability ${id}`]) {
        expect(localCheckId(command), command).toBe(id);
      }
    }
    for (const command of ['/ability --search lockfile-diff', '/ability run secret-scan-plus',
      '/ability custom check dependencies', '/exo audit check .env', '/swarm scan for secrets',
      '/ability --search env-doctor: local', 'Worktree environment doctor documentation',
      '/other are any secrets exposed?', `/ability secret-scan@${'a'.repeat(64)}`]) {
      expect(localCheckId(command), command).toBeNull();
    }
  });

  it('picks one skill by intent, and none for chat', () => {
    expect(autoSkillName('build the billing drawer')).toBe('taste');
    expect(autoSkillName('the drawer crashes with TypeError on open')).toBe('root-cause');
    expect(autoSkillName('fix the failing login test')).toBe('root-cause');
    expect(autoSkillName('add a migration for the orders table')).toBe('safe-migrations');
    expect(autoSkillName('review the auth flow for security holes')).toBe('security-audit');
    expect(autoSkillName('write unit tests for the parser')).toBe('test-design');
    expect(autoSkillName('thanks, that works')).toBeNull();
    expect(autoSkillName('explain how the router picks a model')).toBeNull();
  });

  it('offers a verified building block for building one, not for asking about one', () => {
    expect(autoTemplateName('add rate limiting to /api/login')).toBe('rate-limit');
    expect(autoTemplateName('rate limit the login endpoint')).toBe('rate-limit');
    expect(autoTemplateName('verify Stripe webhook signatures')).toBe('webhook-signature');
    expect(autoTemplateName('make POST /charge idempotent')).toBe('idempotency-keys');
    expect(autoTemplateName('how does our rate limiter work?')).toBeNull();
  });
});

describe('autoRouteTurn', () => {
  it('rejects malformed native commands without scanning, consulting the catalog, or echoing arguments', async () => {
    const root = temp('islx-auto-invalid-');
    const scan = vi.spyOn(desktop, 'runDesktopAbility');
    const engine = vi.fn();
    for (const command of ['/ability run secret-scan {"path":"private"}', '/env-doctor --private',
      '/forge lockfile-diff {"private":', '/ability Committed secret scan [private]',
      '/env-doctor: private', 'Worktree environment doctor path=/private',
      '/ability run secret-scan:private', 'Lockfile supply-chain diff file = private',
      'lockfile-diff --private', 'Committed secret scan {"private":true}']) {
      expect(localCheckId(command)).not.toBeNull();
      const result = await autoRouteTurn(command, root, []);
      expect(result).toMatchObject({ kind: 'unavailable', reason: expect.stringContaining('no arguments') });
      expect(JSON.stringify(result)).not.toContain('private');
      const legacy = await routeWorkspaceTurn(command, root, [], engine, async () => false);
      expect(legacy).toMatchObject({ kind: 'local', ok: false, reply: expect.stringContaining('no arguments') });
    }
    expect(scan).not.toHaveBeenCalled();
    expect(engine).not.toHaveBeenCalled();
  });

  it('keeps an inspection error local and omits filesystem details', async () => {
    const missing = join(temp('islx-auto-fail-'), 'private-path');
    const result = await autoRouteTurn('are any secrets exposed?', missing, [exoRoot()]);
    expect(result).toMatchObject({ kind: 'unavailable', reason: expect.any(String) });
    expect(JSON.stringify(result)).not.toContain('private-path');
  });

  it('runs the secret scan at 0 tokens and replies in plain words, never with the secret', async () => {
    const root = temp('islx-auto-repo-');
    const leaked = 'ghp_' + 'autoRouteToken1234567';
    writeFileSync(join(root, 'app.js'), `const k = "${leaked}";\n`);
    const route = await autoRouteTurn('are any secrets exposed?', root, []);
    expect(route.kind).toBe('local');
    if (route.kind !== 'local') return;
    expect(route.reply).toContain('Found 1 possible secret');
    expect(route.reply).toContain('`app.js:1`');
    expect(route.reply).not.toContain(leaked);
    expect(route.reply).not.toContain('{');
    expect(route.reply).not.toContain('[object');
  });

  it('names an env file git would commit', async () => {
    const root = temp('islx-auto-env-');
    writeFileSync(join(root, '.env'), 'PORT=3000\n');
    const route = await autoRouteTurn('are any secrets exposed?', root, []);
    expect(route.kind === 'local' && route.reply).toContain('`.env` is not ignored by git.');
  });

  it('prefers a building block over a skill and reads only from the Exo roots', async () => {
    const exo = exoRoot();
    const block = await autoRouteTurn('add rate limiting to the login page', '/nowhere', [exo]);
    expect(block).toMatchObject({ kind: 'guide', name: 'rate-limit' });
    if (block.kind === 'guide') expect(block.guidance).toContain('createRateLimiter');
    const skill = await autoRouteTurn('build the billing drawer', '/nowhere', [exo]);
    expect(skill).toMatchObject({ kind: 'guide', name: 'taste' });
    // A skill that isn't installed routes nothing.
    expect(await autoRouteTurn('write unit tests for the parser', '/nowhere', [exo])).toEqual({ kind: 'none' });
  });
});

describe('provider runner with automatic routing', () => {
  /** The warm CLI can receive follow-ups on the same stdin until shutdown. */
  function fakeClaude(dir: string): string {
    const bin = join(dir, 'claude');
    const log = join(dir, 'prompts.log');
    writeFileSync(bin, `#!/usr/bin/env node
const idle = setTimeout(() => process.exit(0), 5000);
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  idle.refresh();
  require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.parse(line).message.content + '\\n<<END>>\\n');
  console.log('{"type":"result","result":"done","session_id":"s-1","usage":{"input_tokens":10,"output_tokens":5}}');
});
`);
    chmodSync(bin, 0o755);
    vi.stubEnv('ISLX_CLAUDE_BIN', bin);
    vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '1');
    return log;
  }

  it('adds a skill once and keeps the local question and report out of the resumed thread', async () => {
    const dir = temp('islx-auto-runner-');
    const log = fakeClaude(dir);
    writeFileSync(join(dir, 'app.js'), `const k = "${'ghp_' + 'runnerToken12345678'}";\n`);
    const { createDesktopProviderRouter } = await import('../electron/workspace-host-ipc');
    const claude = createDesktopProviderRouter({ getActiveRepoRoot: () => dir, stateDir: dir, exoRoots: [exoRoot()] })['claude-code'];
    const session = { checkoutPath: dir, providerId: 'claude-code', modelId: 'claude-opus-5-5', conversationId: 'c1' };
    const tools: string[] = [];
    const onTool = (t: { name: string }) => { tools.push(t.name); };

    // Skills are Skimmer's; any other agent gets the request as it was typed.
    await claude({ prompt: 'build the billing drawer', request: 'build the billing drawer', session, onTool });
    expect(readFileSync(log, 'utf8')).toBe('build the billing drawer\n<<END>>\n');
    writeFileSync(log, '');
    const first = await claude({ prompt: 'build the billing drawer', request: 'build the billing drawer', skimmer: true, session, onTool });
    expect(first.providerSessionId).toBe('s-1');
    const local = await claude({ prompt: 'are any secrets exposed?', session: { ...session, providerSessionId: 's-1' }, onTool });
    expect(local).toMatchObject({ modelInvoked: false, tokensUsed: 0, providerSessionId: 's-1' });
    expect(local.text).toContain('0 tokens');
    await claude({ prompt: 'restyle the billing drawer', session: { ...session, providerSessionId: 's-1' }, onTool });

    const prompts = readFileSync(log, 'utf8').split('\n<<END>>\n').filter(Boolean);
    expect(prompts).toHaveLength(2); // the secret scan never reached the agent
    expect(prompts[0]).toContain('## Exo skill: taste');
    expect(prompts[1]).toBe('restyle the billing drawer');
    expect(tools).toEqual(['Guidance', 'Check']);
  });

  it('gives the agent an installed SkimpCode version when the request names it, ahead of the built-in skills', async () => {
    const dir = temp('islx-auto-installed-');
    const log = fakeClaude(dir);
    mkdirSync(join(dir, '.islx'));
    const definition = {
      skillId: 'import.commit-commands.commit', title: 'commit', summary: 'Create a git commit', maxPermissionScope: 'propose_only',
      steps: [{ stepId: 's1', intent: 'Read diff: Inspect the staged changes.' }, { stepId: 's2', intent: 'Commit: Create the commit.', capabilityId: 'git.commit' }],
    };
    writeFileSync(join(dir, '.islx', 'marketplace.json'), JSON.stringify({ installs: [{ id: 'official/commit-commands/command/commit', variant: 'islx', installedAt: '', definition }] }));
    const { createDesktopProviderRouter } = await import('../electron/workspace-host-ipc');
    const session = { checkoutPath: dir, providerId: 'claude-code', modelId: 'claude-opus-5-5', conversationId: 'c2' };
    const tools: string[] = [];
    const onTool = (t: { name: string; target?: string }) => { tools.push(`${t.name}:${t.target}`); };
    // "bug" would pick the built-in root-cause skill; the installed version the request names wins.
    await createDesktopProviderRouter({ getActiveRepoRoot: () => dir, stateDir: dir, exoRoots: [exoRoot()] })['claude-code']({ prompt: 'commit the bug fix', session, onTool });
    // No Exo roots at all: installed versions still route.
    await createDesktopProviderRouter({ getActiveRepoRoot: () => dir, stateDir: dir })['claude-code']({ prompt: 'please /commit', session: { ...session, conversationId: 'c3' } });
    await createDesktopProviderRouter({ getActiveRepoRoot: () => dir, stateDir: dir })['claude-code']({ prompt: 'rename this', session: { ...session, conversationId: 'c4' } });

    const prompts = readFileSync(log, 'utf8').split('\n<<END>>\n').filter(Boolean);
    expect(prompts[0]).toContain('## SkimpCode version: commit');
    expect(prompts[0]).toContain('1. Read diff: Inspect the staged changes.\n2. Commit: Create the commit. (SkimpCode capability: git.commit)');
    expect(prompts[0]).not.toContain('## Exo skill');
    expect(prompts[1]).toContain('## SkimpCode version: commit');
    expect(prompts[2]).not.toContain('SkimpCode version');
    expect(tools).toEqual(['Guidance:SkimpCode version: commit']);
  });

  it('runs automatic and explicit checks without an Exo installation or provider call', async () => {
    const dir = temp('islx-auto-off-');
    const log = fakeClaude(dir);
    const { createDesktopProviderRouter } = await import('../electron/workspace-host-ipc');
    const run = createDesktopProviderRouter({ getActiveRepoRoot: () => dir, stateDir: dir })['claude-code'];
    const session = { checkoutPath: dir, providerId: 'claude-code', modelId: 'claude-opus-5-5' };
    for (const request of ['are any secrets exposed?', '/ability run env-doctor', '/lockfile-diff']) {
      const out = await run({ prompt: 'context followed by ' + request, request, session });
      expect(out).toMatchObject({ modelInvoked: false, tokensUsed: 0 });
    }
    expect(existsSync(log)).toBe(false);
  });

  it('rejects invalid inputs and unavailable checks without falling through to a provider', async () => {
    const dir = temp('islx-auto-unavailable-');
    const log = fakeClaude(dir);
    const { createDesktopProviderRouter } = await import('../electron/workspace-host-ipc');
    const run = createDesktopProviderRouter({ getActiveRepoRoot: () => dir, stateDir: dir, exoRoots: [exoRoot()] })['claude-code'];
    const session = { checkoutPath: dir, providerId: 'claude-code', modelId: 'claude-opus-5-5' };
    const failure = { code: 'LOCAL_CHECK_UNAVAILABLE', modelInvoked: false, tokensUsed: 0 };
    await expect(run({ prompt: '/ability secret-scan {"path":"private"}', session })).rejects.toMatchObject(failure);
    await expect(run({ prompt: 'check my .env', session: { ...session, checkoutPath: join(dir, 'missing') } })).rejects.toMatchObject(failure);
    expect(existsSync(log)).toBe(false);
  });
});
