import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { routeWorkspaceTurn } from '../electron/workspace-routing';

vi.mock('electron', () => ({ ipcMain: { handle: () => undefined }, safeStorage: {} }));

const CLI = join(import.meta.dirname, '../bin/skimpcode.mjs');

const dirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function runCli(args: string[], cwd: string) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((done) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd,
      env: { ...process.env, NO_COLOR: '1' },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => done({ code, stdout, stderr }));
    child.stdin.end();
  });
}

describe('REA Swarm workspace routing & 0-token desktop runner', () => {
  it('routes /swarm rea and /rea locally at 0 model tokens without contacting any LLM provider', async () => {
    const repo = makeTempDir('islx-rea-route-');
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(
      join(repo, 'src', 'pricing.ts'),
      `export function computeDiscountedCents(priceCents: number, discountCents: number): number {
  if (discountCents >= priceCents) {
    return 0;
  }
  return priceCents - discountCents;
}\n`,
      'utf8',
    );

    const engine = vi.fn();
    const preview = await routeWorkspaceTurn('/swarm rea src/pricing.ts', repo, [], engine, async () => false);
    expect(preview.kind).toBe('local');
    if (preview.kind === 'local') {
      expect(preview.ok).toBe(true);
      expect(preview.modelCalls).toBe(0);
      expect(preview.reply).toContain('HARVEST_PREVIEW_READY');
      expect(preview.reply).toContain('computeDiscountedCents');
    }
    expect(engine).not.toHaveBeenCalled();

    // Provider runner test: fake Claude binary must never be invoked
    const claudeBin = join(repo, 'fake-claude');
    const claudeLog = join(repo, 'claude-invoked.log');
    writeFileSync(
      claudeBin,
      `#!/usr/bin/env node\nrequire('node:fs').writeFileSync(${JSON.stringify(claudeLog)}, 'INVOKED');\n`,
    );
    chmodSync(claudeBin, 0o755);
    vi.stubEnv('ISLX_CLAUDE_BIN', claudeBin);
    vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '1');

    const { createDesktopProviderRouter } = await import('../electron/workspace-host-ipc');
    const runner = createDesktopProviderRouter({ getActiveRepoRoot: () => repo, stateDir: repo })['claude-code'];
    const session = { checkoutPath: repo, providerId: 'claude-code', modelId: 'claude-opus-5-5', conversationId: 'rea-1' };

    const tools: string[] = [];
    const harvestTurn = await runner({
      prompt: '/swarm rea src/pricing.ts --approve-by alice --out cleanroom-out',
      session,
      onTool: (t) => tools.push(`${t.name}:${t.target}`),
    });

    expect(harvestTurn).toMatchObject({ modelInvoked: false, tokensUsed: 0 });
    expect(harvestTurn.text).toContain('CRYSTALLIZED');
    expect(tools).toEqual(['REA Swarm:REA Swarm Cleanroom Crystallizer']);
    expect(existsSync(claudeLog)).toBe(false);
    expect(existsSync(join(repo, 'cleanroom-out', 'computeDiscountedCents'))).toBe(true);

    const libTurn = await runner({ prompt: '/rea --library', session });
    expect(libTurn).toMatchObject({ modelInvoked: false, tokensUsed: 0 });
    expect(libTurn.text).toContain('compute-discounted-cents');

    const queryTurn = await runner({
      prompt: '/rea --query "compute discounted cents priceCents=1500 discountCents=350"',
      session,
    });
    expect(queryTurn).toMatchObject({ modelInvoked: false, tokensUsed: 0 });
    expect(queryTurn.text).toContain('1150');
    expect(existsSync(claudeLog)).toBe(false);
  });

  it('blocks path traversal, symlinks, and missing --approve-by locally without provider fallback', async () => {
    const repo = makeTempDir('islx-rea-sec-');
    const outside = makeTempDir('islx-rea-outside-');
    writeFileSync(join(outside, 'secret.ts'), 'export function secretFn(x: number): number { return x; }\n');
    symlinkSync(join(outside, 'secret.ts'), join(repo, 'linked.ts'));

    const { createDesktopProviderRouter } = await import('../electron/workspace-host-ipc');
    const runner = createDesktopProviderRouter({ getActiveRepoRoot: () => repo, stateDir: repo })['claude-code'];
    const session = { checkoutPath: repo, providerId: 'claude-code', modelId: 'claude-opus-5-5' };

    for (const badPrompt of [
      '/swarm rea ../outside',
      '/swarm rea linked.ts',
      '/rea . --crystallize',
      '/rea . --targets cobol',
    ]) {
      await expect(runner({ prompt: badPrompt, session })).rejects.toMatchObject({
        code: 'LOCAL_CHECK_UNAVAILABLE',
        modelInvoked: false,
        tokensUsed: 0,
      });
    }
  });
});

describe('skimpcode rea CLI', () => {
  it('supports --help, JSON harvest + crystallization, --library, and 0-token --query', async () => {
    const repo = makeTempDir('islx-rea-cli-');
    writeFileSync(
      join(repo, 'math_kernel.py'),
      `def clamp_score(raw_score: int, max_score: int) -> int:
    if raw_score < 0:
        return 0
    if raw_score > max_score:
        return max_score
    return raw_score
`,
      'utf8',
    );

    const help = await runCli(['rea', '--help'], repo);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain('skimpcode rea');

    const unapproved = await runCli(['rea', 'math_kernel.py', '--crystallize'], repo);
    expect(unapproved.code).toBe(2);
    expect(unapproved.stderr).toContain('--approve-by');

    const harvest = await runCli(
      ['rea', 'math_kernel.py', '--approve-by', 'cli-owner', '--json'],
      repo,
    );
    expect(harvest.code).toBe(0);
    const parsed = JSON.parse(harvest.stdout);
    expect(parsed.ok).toBe(true);
    expect(parsed.status).toBe('CRYSTALLIZED');
    expect(parsed.tokensUsed).toBe(0);
    expect(parsed.summary.provenPureUnits).toBe(1);

    const query = await runCli(
      ['rea', '--query', 'clamp score raw_score=140 max_score=100', '--json'],
      repo,
    );
    expect(query.code).toBe(0);
    const qOut = JSON.parse(query.stdout);
    expect(qOut.ok).toBe(true);
    expect(qOut.output).toBe(100);
    expect(qOut.tokensUsed).toBe(0);
  });
});
