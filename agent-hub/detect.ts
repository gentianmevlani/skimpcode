/**
 * What an existing repository is and how it runs, read from its own files. Nothing here executes
 * project code. Commands come from the repository's package.json scripts, or, for a check those do
 * not declare, from its toolchain's own convention (`toolchainCommands`). The hub never invents a
 * command a project of that kind would not run itself.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

export type PackageManager = 'pnpm' | 'yarn' | 'npm' | 'bun';

export interface PackageJson {
  readonly name?: string;
  readonly scripts?: Record<string, string>;
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
  readonly workspaces?: unknown;
  readonly packageManager?: string;
}

export interface ProjectCommands {
  readonly dev?: string[];
  readonly test?: string[];
  readonly lint?: string[];
  readonly typecheck?: string[];
  readonly build?: string[];
}

export interface DetectedApp {
  /** Directory of the app, repo-relative ('' for the root). */
  readonly appDir: string;
  readonly framework: 'next' | 'vite' | 'remix' | 'astro' | 'nuxt' | 'express' | 'unknown';
  readonly frameworkVersion: string | null;
  readonly packageManager: PackageManager;
  readonly scripts: Record<string, string>;
  readonly commands: ProjectCommands;
  readonly testFramework: 'vitest' | 'jest' | 'node:test' | 'playwright' | 'mocha' | 'unknown' | null;
  readonly typescript: boolean;
  /** Files the facts above were read from. */
  readonly evidence: readonly string[];
}

const NO_TEST = /no test specified/i;

export function readPackage(dir: string): PackageJson | null {
  try {
    return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as PackageJson;
  } catch {
    return null;
  }
}

export function packageManagerOf(root: string, appDir = ''): PackageManager {
  const dirs = appDir ? [join(root, appDir), root] : [root];
  for (const d of dirs) {
    if (existsSync(join(d, 'pnpm-lock.yaml')) || existsSync(join(d, 'pnpm-workspace.yaml'))) return 'pnpm';
    if (existsSync(join(d, 'yarn.lock'))) return 'yarn';
    if (existsSync(join(d, 'bun.lock')) || existsSync(join(d, 'bun.lockb'))) return 'bun';
    if (existsSync(join(d, 'package-lock.json'))) return 'npm';
  }
  const declared = readPackage(root)?.packageManager?.split('@')[0];
  if (declared === 'pnpm' || declared === 'yarn' || declared === 'bun' || declared === 'npm') return declared;
  return 'npm';
}

function versionOf(pkg: PackageJson, name: string): string | null {
  return pkg.dependencies?.[name] ?? pkg.devDependencies?.[name] ?? null;
}

function frameworkOf(pkg: PackageJson): DetectedApp['framework'] {
  if (versionOf(pkg, 'next')) return 'next';
  if (versionOf(pkg, '@remix-run/react') || versionOf(pkg, '@remix-run/node')) return 'remix';
  if (versionOf(pkg, 'astro')) return 'astro';
  if (versionOf(pkg, 'nuxt')) return 'nuxt';
  if (versionOf(pkg, 'vite')) return 'vite';
  if (versionOf(pkg, 'express')) return 'express';
  return 'unknown';
}

function testFrameworkOf(pkg: PackageJson): DetectedApp['testFramework'] {
  if (versionOf(pkg, 'vitest')) return 'vitest';
  if (versionOf(pkg, 'jest')) return 'jest';
  if (versionOf(pkg, '@playwright/test')) return 'playwright';
  if (versionOf(pkg, 'mocha')) return 'mocha';
  const t = pkg.scripts?.test ?? '';
  if (/node\s+(--[\w-]+\s+)*--test/.test(t)) return 'node:test';
  return t && !NO_TEST.test(t) ? 'unknown' : null;
}

/** `npm run x`, `pnpm run x`, `yarn x`, `bun run x`: argv that runs a declared script. */
export function scriptArgv(pm: PackageManager, script: string): string[] {
  if (pm === 'yarn') return ['yarn', script];
  return [pm, 'run', script];
}

function commandsOf(pkg: PackageJson, pm: PackageManager, hasTsconfig: boolean): ProjectCommands {
  const s = pkg.scripts ?? {};
  const has = (n: string): boolean => typeof s[n] === 'string' && s[n]!.trim() !== '' && !(n === 'test' && NO_TEST.test(s[n]!));
  const out: { -readonly [K in keyof ProjectCommands]: string[] } = {};
  if (has('dev')) out.dev = scriptArgv(pm, 'dev');
  if (has('test')) out.test = scriptArgv(pm, 'test');
  if (has('lint')) out.lint = scriptArgv(pm, 'lint');
  if (has('typecheck')) out.typecheck = scriptArgv(pm, 'typecheck');
  else if (has('type-check')) out.typecheck = scriptArgv(pm, 'type-check');
  else if (hasTsconfig && (versionOf(pkg, 'typescript') !== null)) out.typecheck = pm === 'npm' ? ['npx', '--no-install', 'tsc', '--noEmit'] : [pm, 'exec', 'tsc', '--noEmit'];
  if (has('build')) out.build = scriptArgv(pm, 'build');
  return out;
}

/**
 * The test command a repository's toolchain implies when no package.json script declares one, so a
 * Rust, Go or Python project (or anything with a `make test` target) is still checked by its own
 * tests. Python is tested only when it shows tests or pytest configuration; nothing installs dependencies.
 */
// ponytail: tests only, and the system python3 (an owner .venv under ~/Desktop is unreadable in the sandbox). Add lint/typecheck per toolchain when owners ask.
export function toolchainCommands(dir: string): ProjectCommands {
  const has = (f: string): boolean => existsSync(join(dir, f));
  const text = (f: string): string => { try { return readFileSync(join(dir, f), 'utf8'); } catch { return ''; } };
  if (has('Cargo.toml')) return { test: ['cargo', 'test', '--quiet'] };
  if (has('go.mod')) return { test: ['go', 'test', './...'] };
  const python = ['pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt'].some(has);
  const pytest = has('pytest.ini') || has('conftest.py') || ['pyproject.toml', 'setup.cfg', 'tox.ini', 'requirements.txt', 'requirements-dev.txt'].some((f) => /\bpytest\b/.test(text(f)));
  if (pytest || (python && (has('tests') || has('test')))) return { test: ['python3', '-m', 'pytest', '-q'] };
  if (/^test:/m.test(text('Makefile'))) return { test: ['make', 'test'] };
  return {};
}

/** Candidate app directories: the root, then one level of conventional workspace folders. */
function candidateDirs(root: string): string[] {
  const out = [''];
  for (const group of ['apps', 'packages', 'services']) {
    const g = join(root, group);
    try {
      if (!statSync(g).isDirectory()) continue;
      for (const name of readdirSync(g).sort()) {
        const d = join(g, name);
        if (statSync(d).isDirectory() && existsSync(join(d, 'package.json'))) out.push(relative(root, d));
      }
    } catch { /* group absent */ }
  }
  return out;
}

/** The repository's web app: the first Next.js app (root first), else the first framework app, else null. */
export function detectApp(root: string): DetectedApp | null {
  let best: DetectedApp | null = null;
  for (const appDir of candidateDirs(root)) {
    const dir = join(root, appDir);
    const pkg = readPackage(dir);
    if (!pkg) continue;
    const framework = frameworkOf(pkg);
    const pm = packageManagerOf(root, appDir);
    const hasTsconfig = existsSync(join(dir, 'tsconfig.json'));
    const app: DetectedApp = {
      appDir,
      framework,
      frameworkVersion: framework === 'unknown' ? null : versionOf(pkg, framework === 'remix' ? '@remix-run/react' : framework),
      packageManager: pm,
      scripts: { ...(pkg.scripts ?? {}) },
      commands: commandsOf(pkg, pm, hasTsconfig),
      testFramework: testFrameworkOf(pkg),
      typescript: hasTsconfig || versionOf(pkg, 'typescript') !== null,
      evidence: [join(appDir, 'package.json')],
    };
    if (framework === 'next') return app;
    if (!best || (best.framework === 'unknown' && framework !== 'unknown')) best = app;
  }
  return best;
}
