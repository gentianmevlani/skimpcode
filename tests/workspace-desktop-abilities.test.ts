import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runDesktopAbility, runEnvDoctor, runLockfileDiff, runSecretScan } from '../electron/workspace-desktop-abilities';
import { listExoSkills, routeWorkspaceTurn } from '../electron/workspace-routing';
import type { EngineResult } from '../shared/engine';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeTempDir(prefix = 'desktop-ability-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, {
    cwd,
    stdio: 'ignore',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });
}

describe('workspace desktop abilities', () => {
  describe('secret-scan', () => {
    it('detects and redacts leaked credentials without echoing raw secrets', async () => {
      const root = makeTempDir('secret-scan-');
      const awsKey = 'AKIA' + 'IOSFODNN7EXAMPLE';
      const stripeKey = 'sk_live_' + '51AbCdEfGhIjKlMnOpQr';
      const githubToken = 'ghp_' + '1234567890abcdefghij';
      const slackToken = 'xoxb-' + '1234567890-abcdefghi';
      const pemHeader = '-----BEGIN ' + 'RSA PRIVATE KEY-----';

      git(root, 'init', '-q', '-b', 'main');
      writeFileSync(join(root, '.gitignore'), 'dist/\n');
      writeFileSync(join(root, '.env'), `APP_SECRET=${stripeKey}\n`);
      writeFileSync(join(root, '.env.example'), 'APP_SECRET=\n');
      mkdirSync(join(root, 'src'), { recursive: true });
      writeFileSync(
        join(root, 'src', 'config.ts'),
        [
          `export const aws = "${awsKey}";`,
          `export const gh = "${githubToken}";`,
          `export const slack = "${slackToken}";`,
          `export const key = "${pemHeader}\\nFAKEBODY";`,
        ].join('\n'),
      );
      git(root, 'add', '.gitignore', 'src/config.ts');
      git(root, 'commit', '-qm', 'init');

      const report = await runSecretScan(root);
      const serialized = JSON.stringify(report);

      expect(report.clean).toBe(false);
      expect(report.unignoredEnvFiles).toEqual([{ file: '.env', reason: 'not-ignored-by-git' }]);

      const findings = report.findings as Array<{ file: string; kind: string; redacted: string }>;
      expect(findings.map(f => f.kind)).toEqual(
        expect.arrayContaining([
          'stripe-live-key',
          'aws-access-key',
          'github-token',
          'slack-token',
          'private-key-header',
        ]),
      );
      expect(findings.find(f => f.kind === 'stripe-live-key')?.redacted).toBe('sk_live_****');
      expect(findings.find(f => f.kind === 'aws-access-key')?.redacted).toBe('AKIA****');
      expect(findings.find(f => f.kind === 'github-token')?.redacted).toBe('ghp_****');
      expect(findings.find(f => f.kind === 'slack-token')?.redacted).toBe('xoxb-****');

      // Raw secrets must never appear anywhere in the report.
      for (const secret of [awsKey, stripeKey, githubToken, slackToken]) {
        expect(serialized).not.toContain(secret);
      }
    });

    it('skips symlinks, node_modules, and gitignored .env files', async () => {
      const root = makeTempDir('secret-safe-');
      const outside = makeTempDir('secret-outside-');
      const outsideSecret = 'sk_live_' + 'outside999999999999';
      const nmSecret = 'ghp_' + 'nodemodules1234567890';
      const ignoredSecret = 'sk_live_' + 'ignored123456789012';

      writeFileSync(join(outside, 'leak.txt'), `SECRET=${outsideSecret}\n`);
      mkdirSync(join(outside, 'dir'), { recursive: true });
      writeFileSync(join(outside, 'dir', 'nested.txt'), `SECRET=${outsideSecret}\n`);

      git(root, 'init', '-q', '-b', 'main');
      writeFileSync(join(root, '.gitignore'), '.env\nnode_modules/\n');
      writeFileSync(join(root, '.env'), `STRIPE=${ignoredSecret}\n`);
      writeFileSync(join(root, '.env.example'), 'STRIPE=\n');
      mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true });
      writeFileSync(join(root, 'node_modules', 'pkg', 'index.js'), `const t = "${nmSecret}";\n`);
      writeFileSync(join(root, 'README.md'), '# Clean repo\n');

      symlinkSync(join(outside, 'leak.txt'), join(root, 'linked-file.txt'));
      symlinkSync(join(outside, 'dir'), join(root, 'linked-dir'));
      git(root, 'add', '.gitignore', '.env.example', 'README.md');
      git(root, 'commit', '-qm', 'clean');

      const report = await runSecretScan(root);
      const serialized = JSON.stringify(report);

      expect(report.clean).toBe(true);
      expect(report.unignoredEnvFiles).toEqual([]);
      expect(report.findings).toEqual([]);
      expect(serialized).not.toContain(outsideSecret);
      expect(serialized).not.toContain(nmSecret);
      expect(serialized).not.toContain(ignoredSecret);

      // Also verify non-git traversal skips symlinks and node_modules.
      rmSync(join(root, '.git'), { recursive: true, force: true });
      const nonGitReport = await runSecretScan(root);
      // Without git, the .gitignore .env rule is honored for the env-file check, but file contents are still scanned.
      expect(nonGitReport.isGitRepo).toBe(false);
      expect(nonGitReport.unignoredEnvFiles).toEqual([]);
      expect((nonGitReport.findings as Array<{ file: string }>).map(f => f.file)).toEqual(['.env']);
      expect(nonGitReport.skippedSymlinks).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(nonGitReport)).not.toContain(ignoredSecret);
      expect(JSON.stringify(nonGitReport)).not.toContain(outsideSecret);
      expect(JSON.stringify(nonGitReport)).not.toContain(nmSecret);
    });
  });

  describe('lockfile-diff', () => {
    it('flags added/removed deps, postinstall scripts, and unpinned git+/http:/file: specs', async () => {
      const root = makeTempDir('lockfile-diff-');
      git(root, 'init', '-q', '-b', 'main');

      writeFileSync(
        join(root, 'package.json'),
        JSON.stringify(
          {
            name: 'app',
            dependencies: { zod: '^3.22.0', legacy: '^1.0.0' },
          },
          null,
          2,
        ),
      );
      writeFileSync(
        join(root, 'package-lock.json'),
        JSON.stringify(
          {
            name: 'app',
            lockfileVersion: 3,
            packages: {
              '': { name: 'app', dependencies: { zod: '^3.22.0', legacy: '^1.0.0' } },
              'node_modules/zod': {
                version: '3.22.4',
                resolved: 'https://registry.npmjs.org/zod/-/zod-3.22.4.tgz',
              },
              'node_modules/legacy': {
                version: '1.0.0',
                resolved: 'https://registry.npmjs.org/legacy/-/legacy-1.0.0.tgz',
              },
            },
          },
          null,
          2,
        ),
      );
      git(root, 'add', 'package.json', 'package-lock.json');
      git(root, 'commit', '-qm', 'baseline');

      // Modify working tree without committing.
      writeFileSync(
        join(root, 'package.json'),
        JSON.stringify(
          {
            name: 'app',
            dependencies: {
              zod: '^3.22.0',
              'git-dep': 'git+https://github.com/example/repo.git#main',
              'local-dep': 'file:../local-pkg',
            },
          },
          null,
          2,
        ),
      );
      writeFileSync(
        join(root, 'package-lock.json'),
        JSON.stringify(
          {
            name: 'app',
            lockfileVersion: 3,
            packages: {
              '': { name: 'app', dependencies: { zod: '^3.22.0', 'git-dep': 'git+https://github.com/example/repo.git#main' } },
              'node_modules/zod': {
                version: '3.22.4',
                resolved: 'https://registry.npmjs.org/zod/-/zod-3.22.4.tgz',
              },
              'node_modules/evil-pkg': {
                version: '0.1.0',
                resolved: 'http://insecure.example.com/evil-pkg-0.1.0.tgz',
                hasInstallScript: true,
                scripts: { postinstall: 'node setup.js' },
              },
            },
          },
          null,
          2,
        ),
      );
      writeFileSync(
        join(root, 'pnpm-lock.yaml'),
        [
          "lockfileVersion: '9.0'",
          'importers:',
          '  .:',
          '    dependencies:',
          '      custom-http:',
          '        specifier: http://example.com/pkg.tgz',
          '        version: http://example.com/pkg.tgz',
          'packages:',
          '  sharp@0.33.0:',
          '    requiresBuild: true',
        ].join('\n'),
      );

      const report = await runLockfileDiff(root);
      expect(report.comparison).toBe('HEAD vs working tree');
      expect(report.addedDependencies).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ source: 'package.json', name: 'git-dep' }),
          expect.objectContaining({ source: 'package.json', name: 'local-dep' }),
          expect.objectContaining({ source: 'package-lock.json', name: 'node_modules/evil-pkg' }),
        ]),
      );
      expect(report.removedDependencies).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ source: 'package.json', name: 'legacy' }),
          expect.objectContaining({ source: 'package-lock.json', name: 'node_modules/legacy' }),
        ]),
      );
      expect(report.unpinnedSpecs).toEqual(
        expect.arrayContaining([
          { source: 'package.json', name: 'git-dep', spec: 'git+https://github.com/example/repo.git#main' },
          { source: 'package.json', name: 'local-dep', spec: 'file:../local-pkg' },
          { source: 'package-lock.json', name: 'evil-pkg', spec: 'http://insecure.example.com/evil-pkg-0.1.0.tgz' },
          { source: 'pnpm-lock.yaml', name: 'custom-http', spec: 'http://example.com/pkg.tgz' },
        ]),
      );
      // Normal registry tarball URLs must not be flagged as unpinned.
      expect(JSON.stringify(report.unpinnedSpecs)).not.toContain('registry.npmjs.org/zod');
      expect(report.lifecycleScripts).toEqual(
        expect.arrayContaining([
          { source: 'package-lock.json', package: 'evil-pkg', hooks: ['postinstall'] },
          { source: 'pnpm-lock.yaml', package: 'sharp', hooks: ['requiresBuild'] },
        ]),
      );
    });
  });

  describe('env-doctor', () => {
    it('reports missing, empty, duplicate keys and PORTs without leaking .env values', async () => {
      const root = makeTempDir('env-doctor-');
      const dbSecret = 'postgres://admin:super_secret_password_123@db.internal:5432/prod';
      const apiSecret = 'very_secret_api_token_do_not_echo';

      writeFileSync(
        join(root, '.env.example'),
        ['DATABASE_URL=', 'API_KEY=', 'MISSING_KEY=placeholder', 'PORT=3000'].join('\n'),
      );
      writeFileSync(
        join(root, '.env'),
        [
          `DATABASE_URL=${dbSecret}`,
          'API_KEY=""',
          `API_KEY=${apiSecret}`,
          'PORT=3000',
          'EXTRA_FLAG=true',
        ].join('\n'),
      );
      writeFileSync(join(root, '.env.local'), 'PORT=3000\nMETRICS_PORT=9090\n');

      const report = await runEnvDoctor(root);
      const serialized = JSON.stringify(report);

      expect(report.templateFiles).toEqual(['.env.example']);
      expect(report.localFiles).toEqual(['.env', '.env.local']);
      expect(report.missingKeys).toEqual(['MISSING_KEY']);
      expect(report.extraKeys).toEqual(['EXTRA_FLAG', 'METRICS_PORT']);
      expect(report.emptyKeys).toEqual([{ file: '.env', key: 'API_KEY' }]);
      expect(report.duplicateKeys).toEqual([{ file: '.env', key: 'API_KEY' }]);
      expect(report.ports).toEqual([
        { file: '.env.example', key: 'PORT', port: 3000 },
        { file: '.env', key: 'PORT', port: 3000 },
        { file: '.env.local', key: 'PORT', port: 3000 },
        { file: '.env.local', key: 'METRICS_PORT', port: 9090 },
      ]);
      expect(report.portCollisions).toEqual([
        {
          port: 3000,
          declarations: [
            { file: '.env.example', key: 'PORT' },
            { file: '.env', key: 'PORT' },
            { file: '.env.local', key: 'PORT' },
          ],
        },
      ]);

      // Secret values must never appear in the report.
      expect(serialized).not.toContain(dbSecret);
      expect(serialized).not.toContain('super_secret_password_123');
      expect(serialized).not.toContain(apiSecret);
    });
  });

  describe('routing and super skill ordering', () => {
    it('routes /ability secret-scan locally with 0 model calls and leaves ordinary prompts with the agent', async () => {
      const root = makeTempDir('route-desktop-');
      const exo = makeTempDir('exo-');
      const leaked = 'ghp_' + 'routeTestToken123456';
      writeFileSync(join(root, 'app.js'), `const k = "${leaked}";\n`);

      const engine = vi.fn(async (_op: string, _args: Record<string, unknown>, _approved: false): Promise<EngineResult> => ({
        ok: true,
        result: { native: [], forged: [] },
      }));
      const approve = vi.fn(async () => true);

      const scanRoute = await routeWorkspaceTurn(
        '/ability secret-scan',
        root,
        [exo],
        engine as Parameters<typeof routeWorkspaceTurn>[3],
        approve,
      );
      expect(scanRoute).toMatchObject({
        kind: 'local',
        ok: true,
        reply: expect.stringContaining('Committed secret scan'),
      });
      if (scanRoute.kind !== 'local') throw new Error('Expected local route');
      expect(scanRoute.reply).toContain('0 model calls');
      expect(scanRoute.reply).toContain('ghp_****');
      expect(scanRoute.reply).not.toContain(leaked);
      // Desktop read-only abilities short-circuit before calling forge.workspace.
      expect(engine).not.toHaveBeenCalled();

      // Title match and lockfile-diff / env-doctor commands also work.
      const envRoute = await routeWorkspaceTurn(
        '/ability Worktree environment doctor',
        root,
        [exo],
        engine as Parameters<typeof routeWorkspaceTurn>[3],
        approve,
      );
      expect(envRoute).toMatchObject({ kind: 'local', ok: true, reply: expect.stringContaining('0 model calls') });
      expect(engine).not.toHaveBeenCalled();

      // Ordinary prompts still fall through to the coding agent.
      const normal = await routeWorkspaceTurn(
        'Update the lockfile',
        root,
        [exo],
        engine as Parameters<typeof routeWorkspaceTurn>[3],
        approve,
      );
      expect(normal).toEqual({ kind: 'agent', prompt: 'Update the lockfile' });
      expect(await runDesktopAbility('nonexistent-ability', root)).toBeNull();
    });

    it('orders installed super skills ahead of alphabetical skills in listExoSkills', async () => {
      const exoA = makeTempDir('exo-a-');
      const exoB = makeTempDir('exo-b-');
      const writeSkill = (dir: string, name: string, description: string) => {
        mkdirSync(join(dir, 'skills', name), { recursive: true });
        writeFileSync(join(dir, 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\nbody\n`);
      };

      writeSkill(exoB, 'zeta', 'Zeta skill');
      writeSkill(exoA, 'alpha', 'Alpha skill');
      writeSkill(exoB, 'perf', 'Performance optimization');
      writeSkill(exoA, 'reproduce-result', 'Recompute a reported metric');
      writeSkill(exoB, 'reconcile-records', 'Explain differences between exports');
      writeSkill(exoA, 'safe-migrations', 'Zero-downtime migrations');
      writeSkill(exoB, 'test-design', 'Behavior-first tests');
      writeSkill(exoA, 'security-audit', 'Trust-boundary review');
      writeSkill(exoB, 'root-cause', 'Root-cause debugging');
      writeSkill(exoA, 'copy', 'Clear UI copy');
      writeSkill(exoB, 'a11y', 'WCAG 2.2 AA');
      writeSkill(exoA, 'craft', 'Craft discipline');
      writeSkill(exoB, 'motion', 'Motion choreography');
      writeSkill(exoA, 'taste', 'Anti-slop UI');

      const skills = await listExoSkills([exoA, exoB]);
      expect(skills.map(s => s.name)).toEqual([
        'taste',
        'motion',
        'craft',
        'a11y',
        'copy',
        'root-cause',
        'security-audit',
        'test-design',
        'safe-migrations',
        'perf',
        'reconcile-records',
        'reproduce-result',
        'alpha',
        'zeta',
      ]);
    });
  });
});
