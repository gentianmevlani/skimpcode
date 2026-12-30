import { createHmac } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createSocketServer } from 'node:net';
import os from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildBubblewrapArgs,
  buildSeatbeltProfile,
  detectSandboxBackend,
  SandboxUnavailableError,
  wrapSpawnWithSandbox,
} from '../shared/command-sandbox.mjs';
import { loadLifecycleHooks, runLifecycleHooks } from '../shared/lifecycle-hooks.mjs';
import { globMatches, loadRepositoryRules, matchScopedRules } from '../shared/scoped-rules.mjs';
import { projectContext, scopedRulesContext } from '../electron/project-context.js';
import { runShellCommand } from '../electron/workspace-run-command.js';
import { startAgent, listAgents, type Logins } from '../electron/background-agents.js';
import { SandboxConfigStore } from '../electron/sandbox-config.js';
import {
  AutomationsManager,
  cronMatches,
  parseSkimpCodeDeepLink,
  validateCronExpression,
  verifyWebhookSignature,
} from '../electron/automations.js';
import { RemoteCompanionServer } from '../electron/remote-companion.js';
import { buildFixDeepLink, renderPrCommentMarkdown } from '../packages/github-action/pr-comment.mjs';

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runCli(args: string[], cwd?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  const bin = resolve(process.cwd(), 'bin/skimpcode.mjs');
  return new Promise((done) => {
    execFile(process.execPath, [bin, ...args], { cwd: cwd ?? process.cwd(), timeout: 15_000 }, (err, stdout, stderr) => {
      done({
        code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
      });
    });
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('OS-level command sandboxing (sandbox-exec / bwrap)', () => {
  it('generates Seatbelt and Bubblewrap profiles with credential denies, .git/hooks protection, and strict fail-closed', () => {
    const profile = buildSeatbeltProfile({
      workspaceRoot: '/tmp/ws',
      mode: 'workspace-write',
      allowNetwork: false,
      homeDir: '/Users/alice',
    });
    expect(profile).toContain('(deny file-write*)');
    expect(profile).toContain('/tmp/ws/.git/hooks');
    expect(profile).toContain('/Users/alice/.ssh');
    expect(profile).toContain('(deny network-outbound (remote ip))');
    expect(profile).not.toContain('/dev/ptmx'); // only with allowPty
    expect(buildSeatbeltProfile({ workspaceRoot: '/tmp/ws', statePaths: ['/tmp/state'], readOnlyPaths: ['/tmp/state/settings.json'] }))
      .toContain('(deny file-write* (literal "/tmp/state/settings.json") (subpath "/tmp/state/settings.json"))');

    const bwrapArgs = buildBubblewrapArgs('/bin/sh', ['-c', 'echo hi'], {
      workspaceRoot: '/tmp/ws',
      mode: 'workspace-write',
      allowNetwork: false,
      homeDir: '/home/alice',
      statFn: ((p: string) => ({ isDirectory: () => p.endsWith('.ssh') })) as unknown as typeof import('node:fs').lstatSync,
    });
    expect(bwrapArgs).toContain('--unshare-net');
    expect(bwrapArgs).toContain('--ro-bind-try');
    expect(bwrapArgs).toContain('/tmp/ws/.git/hooks');
    expect(bwrapArgs).toContain('--tmpfs');

    expect(() =>
      wrapSpawnWithSandbox('/bin/echo', ['hi'], {
        workspaceRoot: '/tmp/ws',
        mode: 'workspace-write',
        strict: true,
        detected: { available: false, backend: 'none', binary: null, reason: 'missing' },
      }),
    ).toThrow(SandboxUnavailableError);
  });

  it('with allowLocalhost, lets a command use servers and sockets of its own and nothing outside', async () => {
    const detected = detectSandboxBackend();
    if (!detected.available || detected.backend !== 'seatbelt') return;

    const ws = makeTempDir('skimp-sb-net-');
    // 192.0.2.1 is reserved for documentation, so nobody is called even if the sandbox let this through.
    const theirs = join(makeTempDir('skimp-sb-out-'), 's');
    const program = createSocketServer((socket) => socket.end());
    await new Promise<void>((done) => program.listen(theirs, done));
    writeFileSync(join(ws, 'net.mjs'), `
      import { spawnSync } from 'node:child_process';
      import { connect, createServer } from 'node:net';
      const reach = (to) => new Promise((done) => {
        const socket = connect({ ...to, timeout: 2000 });
        socket.on('connect', () => { socket.destroy(); done('reached'); });
        socket.on('error', (err) => done(err.code));
        socket.on('timeout', () => { socket.destroy(); done('no answer'); });
      });
      const own = (at) => new Promise((done) => {
        const server = createServer((socket) => socket.end());
        server.on('error', (err) => done('cannot listen: ' + err.code));
        server.listen(at, async () => done(await reach(at.path ? at : { host: at.host, port: server.address().port })));
      });
      console.log(JSON.stringify({
        ownServer: await own({ host: '127.0.0.1', port: 0 }),
        ownSocket: await own({ path: 'own' }),
        // Chrome listens in the user's own temporary folder, whatever TMPDIR says. Only connecting is refused there.
        socketOutside: await own({ path: ${JSON.stringify(`${theirs}2`)} }),
        elsewhere: await reach({ host: '192.0.2.1', port: 443 }),
        theirSocket: await reach({ path: ${JSON.stringify(theirs)} }),
        // Asks the system what it would refuse, so nothing opens where it would not.
        apps: spawnSync('osascript', ['-l', 'JavaScript', '-e', \`
          ObjC.bindFunction('getpid', ['int', []]);
          ObjC.bindFunction('sandbox_check', ['int', ['int', 'char *', 'int']]);
          ['lsopen', 'appleevent-send'].filter((what) => $.sandbox_check($.getpid(), what, 0) === 0).join();\`], { encoding: 'utf8' }).stdout.trim(),
      }));
      process.exit();`);
    const run = async (allowLocalhost: boolean) => JSON.parse((await runShellCommand(`"${process.execPath}" net.mjs`, ws, undefined, {
      sandbox: 'workspace-write', allowNetwork: false, allowLocalhost,
    })).output);
    try {
      expect(await run(true)).toEqual({ ownServer: 'reached', ownSocket: 'reached', socketOutside: 'EPERM', elsewhere: 'EPERM', theirSocket: 'EPERM', apps: '' });
      expect(await run(false)).toMatchObject({ ownServer: 'cannot listen: EPERM', elsewhere: 'EPERM' });
    } finally {
      program.close();
    }
  });

  it('enforces real macOS Seatbelt filesystem isolation when sandbox-exec is present', async () => {
    const detected = detectSandboxBackend();
    if (!detected.available || detected.backend !== 'seatbelt') return;

    const ws = makeTempDir('skimp-sb-ws-');
    mkdirSync(join(ws, '.git', 'hooks'), { recursive: true });
    // Put a secret file in a temp dir explicitly listed in denyPaths
    const secretDir = makeTempDir('skimp-sb-secret-');
    const secretFile = join(secretDir, 'id_ed25519');
    writeFileSync(secretFile, 'SUPER_SECRET_KEY', 'utf8');

    // Allowed write inside workspace
    const okWrite = await runShellCommand('printf "ok" > allowed.txt', ws, undefined, {
      sandbox: 'workspace-write',
      allowNetwork: false,
      denyPaths: [secretDir],
    });
    expect(okWrite.ok).toBe(true);
    expect(okWrite.sandboxed).toBe(true);
    expect(okWrite.sandboxBackend).toBe('seatbelt');
    expect(readFileSync(join(ws, 'allowed.txt'), 'utf8')).toBe('ok');

    // Denied write into .git/hooks
    const hookWrite = await runShellCommand('printf "evil" > .git/hooks/pre-commit', ws, undefined, {
      sandbox: 'workspace-write',
      allowNetwork: false,
    });
    expect(hookWrite.ok).toBe(false);
    expect(existsSync(join(ws, '.git', 'hooks', 'pre-commit'))).toBe(false);

    // Denied read from protected credential path
    const secretRead = await runShellCommand(`cat "${secretFile}"`, ws, undefined, {
      sandbox: 'workspace-write',
      allowNetwork: false,
      denyPaths: [secretDir],
    });
    expect(secretRead.ok).toBe(false);
    expect(secretRead.output).not.toContain('SUPER_SECRET_KEY');

    // Denied write inside workspace in read-only mode
    const roWrite = await runShellCommand('printf "nope" > blocked.txt', ws, undefined, {
      sandbox: 'read-only',
      allowNetwork: false,
    });
    expect(roWrite.ok).toBe(false);
    expect(existsSync(join(ws, 'blocked.txt'))).toBe(false);
  });
});

describe('Path-scoped rules and user lifecycle hooks', () => {
  it('loads path-scoped rules across .skimpcode, .claude, and .cursor and only injects matching globs', () => {
    const ws = makeTempDir('skimp-rules-');
    mkdirSync(join(ws, '.skimpcode', 'rules'), { recursive: true });
    mkdirSync(join(ws, '.claude', 'rules'), { recursive: true });
    mkdirSync(join(ws, '.cursor', 'rules'), { recursive: true });

    writeFileSync(
      join(ws, '.skimpcode', 'rules', 'api.md'),
      '---\npaths:\n  - src/api/**/*.ts\ndescription: API conventions\n---\nAlways validate query params.\n',
    );
    writeFileSync(
      join(ws, '.claude', 'rules', 'sql.md'),
      '---\npaths: ["*.sql", "db/**"]\n---\nNever use SELECT *.\n',
    );
    writeFileSync(
      join(ws, '.cursor', 'rules', 'always.mdc'),
      '---\nalwaysApply: true\n---\nKeep functions small.\n',
    );

    expect(globMatches('src/api/**/*.ts', 'src/api/v1/users.ts')).toBe(true);
    expect(globMatches('src/api/**/*.ts', 'src/ui/button.tsx')).toBe(false);
    expect(globMatches('*.sql', 'migrations/001.sql')).toBe(true);

    const all = loadRepositoryRules(ws);
    expect(all).toHaveLength(3);

    const matchedApi = matchScopedRules(ws, ['src/api/v1/users.ts']);
    expect(matchedApi.map((r) => r.file)).toEqual(['.skimpcode/rules/api.md']);

    const scopedBlock = scopedRulesContext(ws, ['migrations/001.sql']);
    expect(scopedBlock).toContain('Never use SELECT *');
    expect(scopedBlock).not.toContain('Always validate query params');

    const ctx = projectContext(ws, 'codex', ['src/api/v1/users.ts']);
    expect(ctx).toContain('Keep functions small.');
    expect(ctx).toContain('Always validate query params.');
    expect(ctx).not.toContain('Never use SELECT *');
  });

  it('runs command and loopback HTTP hooks, injects additionalContext, and blocks on exit 2 or JSON block', async () => {
    const ws = makeTempDir('skimp-hooks-');
    mkdirSync(join(ws, '.skimpcode'), { recursive: true });

    // Start a tiny loopback HTTP hook server
    const received: unknown[] = [];
    const srv = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        received.push(JSON.parse(body));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ additionalContext: 'From HTTP hook' }));
      });
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const port = (srv.address() as { port: number }).port;

    try {
      writeFileSync(
        join(ws, '.skimpcode', 'hooks.json'),
        JSON.stringify({
          hooks: {
            UserPromptSubmit: [
              {
                matcher: '*',
                hooks: [
                  { type: 'command', command: `node -e 'process.stdout.write(JSON.stringify({additionalContext:"From cmd hook"}))'` },
                  { type: 'http', url: `http://127.0.0.1:${port}/hook` },
                  // Non-loopback http:// must be ignored for SSRF safety
                  { type: 'http', url: 'http://169.254.169.254/latest/meta-data' },
                ],
              },
            ],
            PreToolUse: [
              {
                matcher: '^Bash$',
                hooks: [
                  {
                    type: 'command',
                    command: `node -e 'const d=JSON.parse(require("fs").readFileSync(0,"utf8")); if((d.command||"").includes("rm -rf /")){ process.stderr.write("Blocked destructive rm"); process.exit(2); }'`,
                  },
                ],
              },
            ],
          },
        }),
      );

      vi.stubEnv('SKIMPCODE_TRUST_HOOKS', '1');
      const loaded = loadLifecycleHooks({ workspaceRoot: ws, includeGlobal: false });
      expect(loaded.get('UserPromptSubmit')).toHaveLength(2);

      const promptOut = await runLifecycleHooks('UserPromptSubmit', { prompt: 'hello' }, { workspaceRoot: ws, includeGlobal: false });
      expect(promptOut.allowed).toBe(true);
      expect(promptOut.additionalContext).toEqual(['From cmd hook', 'From HTTP hook']);
      expect(received).toHaveLength(1);

      const safeBash = await runLifecycleHooks('PreToolUse', { toolName: 'Bash', command: 'echo ok' }, { workspaceRoot: ws, includeGlobal: false });
      expect(safeBash.allowed).toBe(true);

      const badBash = await runLifecycleHooks('PreToolUse', { toolName: 'Bash', command: 'rm -rf /' }, { workspaceRoot: ws, includeGlobal: false });
      expect(badBash.allowed).toBe(false);
      expect(badBash.reason).toContain('Blocked destructive rm');
    } finally {
      vi.unstubAllEnvs();
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });
});

describe('Automations, signed webhooks, and skimpcode://fix deep-links', () => {
  it('evaluates 5-field cron expressions and verifies GitHub, Linear, and Slack webhook signatures', () => {
    expect(validateCronExpression('*/15 9-17 * * 1-5')).toBe(true);
    expect(validateCronExpression('99 * * * *')).toBe(false);
    // Wednesday 2026-12-16 09:30 local
    const wed = new Date(2026, 11, 16, 9, 30, 0);
    expect(cronMatches('30 9 * * 1-5', wed)).toBe(true);
    expect(cronMatches('0 9 * * 1-5', wed)).toBe(false);

    const secret = 'super-webhook-secret';
    const body = Buffer.from(JSON.stringify({ action: 'opened', pull_request: { title: 'Fix auth' } }));
    const ghSig = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
    expect(verifyWebhookSignature('github', secret, { 'x-hub-signature-256': ghSig }, body).ok).toBe(true);
    expect(verifyWebhookSignature('github', secret, { 'x-hub-signature-256': 'sha256=deadbeef' }, body).ok).toBe(false);

    const linSig = createHmac('sha256', secret).update(body).digest('hex');
    expect(verifyWebhookSignature('linear', secret, { 'linear-signature': linSig }, body).ok).toBe(true);

    const nowSec = 1_700_000_000;
    const slackSig = `v0=${createHmac('sha256', secret).update(`v0:${nowSec}:`).update(body).digest('hex')}`;
    expect(verifyWebhookSignature('slack', secret, { 'x-slack-signature': slackSig, 'x-slack-request-timestamp': String(nowSec) }, body, nowSec).ok).toBe(true);
    expect(verifyWebhookSignature('slack', secret, { 'x-slack-signature': slackSig, 'x-slack-request-timestamp': String(nowSec - 999) }, body, nowSec).ok).toBe(false);
  });

  it('triggers cron and signed GitHub webhook automations, and round-trips skimpcode://fix links from PR comments', async () => {
    const stateDir = makeTempDir('skimp-auto-');
    const bgSpy = vi.fn(async () => ({ id: 'agent_1', summary: 'Dispatched' }));
    const cmdSpy = vi.fn(async () => ({ ok: true, output: 'pass' }));

    const mgr = new AutomationsManager({
      stateDir,
      runBackgroundAgent: bgSpy,
      runSandboxCommand: cmdSpy,
    });

    try {
      const cronRule = await mgr.upsert({
        name: 'Morning check',
        workspaceRoot: stateDir,
        trigger: { kind: 'cron', expression: '30 9 * * *' },
        action: { kind: 'sandbox-command', command: 'echo ok' },
        cooldownSec: 60,
      });
      const runs1 = await mgr.tickCron(new Date(2026, 11, 16, 9, 30, 0));
      const runs2 = await mgr.tickCron(new Date(2026, 11, 16, 9, 30, 15)); // same minute -> deduped
      expect(runs1).toHaveLength(1);
      expect(runs2).toHaveLength(0);
      expect(cmdSpy).toHaveBeenCalledTimes(1);
      expect(cronRule.id).toMatch(/^auto_/);

      const secret = 'gh-secret-12345678';
      const hookRule = await mgr.upsert({
        name: 'PR triage',
        workspaceRoot: stateDir,
        trigger: { kind: 'webhook', source: 'github', eventFilter: 'pull_request.opened', secret },
        action: { kind: 'background-agent', provider: 'codex', prompt: 'Review {{repo}}: {{title}}' },
        cooldownSec: 0,
      });

      const base = await mgr.startWebhookServer(0);
      const payload = JSON.stringify({
        action: 'opened',
        repository: { full_name: 'Ship-Gate/skimpcode' },
        pull_request: { title: 'Add sandbox' },
      });

      // Unsigned request is rejected
      const bad = await fetch(`${base}/hooks/${hookRule.id}`, { method: 'POST', body: payload });
      expect(bad.status).toBe(401);

      // Properly signed GitHub request launches background agent with interpolated prompt
      const sig = `sha256=${createHmac('sha256', secret).update(payload).digest('hex')}`;
      const good = await fetch(`${base}/hooks/${hookRule.id}`, {
        method: 'POST',
        headers: { 'x-github-event': 'pull_request', 'x-hub-signature-256': sig },
        body: payload,
      });
      expect(good.status).toBe(202);
      expect(bgSpy).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'Review Ship-Gate/skimpcode: Add sandbox' }));

      // Deep-link round-trip with packages/github-action/pr-comment.mjs
      const gateResult = {
        verdict: 'BLOCKED',
        domain: 'payments',
        repository: 'Ship-Gate/skimpcode',
        prNumber: 42,
        file: 'src/pay.ts',
        line: 88,
        failureReasons: ['Unhandled refund race'],
      };
      const md = renderPrCommentMarkdown(gateResult);
      const link = buildFixDeepLink(gateResult);
      expect(md).toContain(`[Fix in SkimpCode](${link})`);
      const parsed = parseSkimpCodeDeepLink(link);
      expect(parsed).toMatchObject({ repo: 'Ship-Gate/skimpcode', pr: '42', file: 'src/pay.ts', line: 88 });
      expect(parsed?.prompt).toContain('Unhandled refund race');
      // A link that names nothing to fix would only push the current draft out of view.
      for (const empty of ['skimpcode://fix', 'skimpcode://fix?line=3', 'skimpcode://open']) expect(parseSkimpCodeDeepLink(empty)).toBeNull();
    } finally {
      await mgr.stop();
    }
  });
});

describe('Remote phone/web companion & approval relay', () => {
  it('pairs via token cookie, resolves remote approvals, steers sessions, and invalidates sessions on token rotation', async () => {
    const onSteer = vi.fn(async (prompt: string) => ({ ok: true, prompt }));
    const onStartBg = vi.fn(async (prompt: string, provider: string) => ({ id: 'bg_9', prompt, provider }));

    const companion = new RemoteCompanionServer({
      getSnapshot: () => ({ activeRepoRoot: '/tmp/repo' }),
      onSteer,
      onStartBackgroundAgent: onStartBg,
    });

    const st = await companion.start({ port: 0, allowLan: false });
    const base = st.localUrl!;
    try {
      // Unauthenticated request denied
      const unauth = await fetch(`${base}/api/status`);
      expect(unauth.status).toBe(401);

      // Bad pairing token denied
      const badPair = await fetch(`${base}/api/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: 'wrong-token' }),
      });
      expect(badPair.status).toBe(401);

      // Valid pairing token sets HttpOnly cookie
      const okPair = await fetch(`${base}/api/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: st.pairingToken }),
      });
      expect(okPair.status).toBe(200);
      const setCookie = okPair.headers.get('set-cookie') || '';
      expect(setCookie).toContain('HttpOnly');
      const cookie = setCookie.split(';')[0]!;

      // Register approval and answer remotely
      const pending = companion.registerApproval({
        tool: 'Bash',
        summary: 'Bash: pnpm test',
        detail: 'Run unit tests',
        ruleDescription: 'Bash commands starting pnpm test',
      });
      const snapRes = await fetch(`${base}/api/status`, { headers: { cookie } });
      expect(snapRes.status).toBe(200);
      const snapJson = (await snapRes.json()) as { pendingApprovals: Array<{ id: string }> };
      expect(snapJson.pendingApprovals.map((a) => a.id)).toContain(pending.id);

      const ansRes = await fetch(`${base}/api/approvals/${pending.id}`, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ decision: 'allow_session' }),
      });
      expect(ansRes.status).toBe(200);
      expect(await pending.promise).toBe('allow_session');

      // Steer & launch background agent
      const steerRes = await fetch(`${base}/api/steer`, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: 'focus on failing tests' }),
      });
      expect(steerRes.status).toBe(200);
      expect(onSteer).toHaveBeenCalledWith('focus on failing tests', undefined);

      const bgRes = await fetch(`${base}/api/agents/start`, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: 'audit api routes', provider: 'codex' }),
      });
      expect(bgRes.status).toBe(200);
      expect(onStartBg).toHaveBeenCalledWith('audit api routes', 'codex');

      // Token rotation revokes old cookie immediately
      companion.rotateToken();
      const revoked = await fetch(`${base}/api/status`, { headers: { cookie } });
      expect(revoked.status).toBe(401);
    } finally {
      await companion.stop();
    }
  });
});

describe('Headless skimpcode CLI (bin/skimpcode.mjs)', () => {
  it('runs doctor, sandbox status, rules matching, hooks listing, and static git diff review', async () => {
    const ws = makeTempDir('skimp-cli-');
    mkdirSync(join(ws, '.skimpcode', 'rules'), { recursive: true });
    writeFileSync(join(ws, '.skimpcode', 'rules', 'ts.md'), '---\npaths: ["src/**/*.ts"]\n---\nPrefer const.\n');

    const doc = await runCli(['doctor', '--cwd', ws, '--json']);
    expect(doc.code).toBe(0);
    const docJson = JSON.parse(doc.stdout) as { repoRulesCount: number; sandbox: { backend: string } };
    expect(docJson.repoRulesCount).toBe(1);
    expect(typeof docJson.sandbox.backend).toBe('string');

    const rules = await runCli(['rules', '--cwd', ws, '--files', 'src/app.ts', '--json']);
    expect(rules.code).toBe(0);
    const rulesJson = JSON.parse(rules.stdout) as { rules: Array<{ file: string; matchedFiles: string[] }> };
    expect(rulesJson.rules[0]).toMatchObject({ file: '.skimpcode/rules/ts.md', matchedFiles: ['src/app.ts'] });

    // Initialize a git repo with a modified file containing an eval() to test `skimpcode review --static-only --fail-on-issues`
    const runGit = (args: string[]) =>
      new Promise<void>((ok, bad) => {
        execFile('git', ['-C', ws, ...args], (err) => (err ? bad(err) : ok()));
      });
    await runGit(['init', '-q']);
    await runGit(['config', 'user.email', 'test@example.com']);
    await runGit(['config', 'user.name', 'Test']);
    mkdirSync(join(ws, 'src'), { recursive: true });
    writeFileSync(join(ws, 'src', 'app.ts'), 'export const x = 1;\n');
    await runGit(['add', '.']);
    await runGit(['commit', '-q', '-m', 'init']);
    writeFileSync(join(ws, 'src', 'app.ts'), 'export const run = (s: string) => eval(s);\n');

    const rev = await runCli(['review', '--cwd', ws, '--static-only', '--fail-on-issues', '--json']);
    expect(rev.code).toBe(1);
    const revJson = JSON.parse(rev.stdout) as { staticCheck: { blockingCount: number }; matchedScopedRules: Array<{ file: string }> };
    expect(revJson.staticCheck.blockingCount).toBeGreaterThan(0);
    expect(revJson.matchedScopedRules.map((r) => r.file)).toContain('.skimpcode/rules/ts.md');
  });
});

describe.runIf(process.platform === 'darwin')('background agents with the sandbox settings a new install has', () => {
  it('lets Claude Code reach its service', async () => {
    const root = makeTempDir('agent-net-');
    const git = (...args: string[]) => new Promise<void>((ok, no) => execFile('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: root }, (e) => (e ? no(e) : ok())));
    await git('init', '-q');
    await git('commit', '-q', '--allow-empty', '-m', 'first');
    const server = createServer((_req, res) => res.end('reached'));
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const bin = join(root, 'fake-claude');
    writeFileSync(bin, `#!/bin/sh\nprintf '{"type":"result","result":"%s"}\\n' "$(/usr/bin/curl -sS -m 5 http://127.0.0.1:${(server.address() as { port: number }).port}/ 2>&1)"\n`, { mode: 0o755 });
    const stateDir = makeTempDir('agent-net-state-');
    const sb = new SandboxConfigStore(stateDir).get();
    const logins = { order: () => [{ id: 'test', label: 'Test' }], env: () => ({ ...process.env }) as Record<string, string>, out: () => undefined, signedOut: () => undefined, good: () => undefined } as unknown as Logins;
    try {
      await startAgent(stateDir, root, 'say hi', 'claude', () => undefined, bin, logins, { sandboxMode: sb.unattendedMode, allowNetwork: sb.unattendedAllowNetwork, strictSandbox: sb.strict });
      await vi.waitFor(() => expect(listAgents(stateDir, root)[0]!.status).not.toBe('running'), { timeout: 10_000 });
      expect(listAgents(stateDir, root)[0]!.summary).toBe('reached');
    } finally { server.close(); }
  });
});
