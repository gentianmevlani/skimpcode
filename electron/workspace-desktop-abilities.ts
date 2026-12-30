import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';

import { findDesktopAbility, type DesktopAbilityId } from '../shared/local-workspace-checks.js';
export { DESKTOP_ABILITIES, findDesktopAbility, type DesktopAbilityId, type DesktopAbilitySpec } from '../shared/local-workspace-checks.js';

export interface DesktopAbilityRunResult {
  readonly id: DesktopAbilityId;
  readonly title: string;
  readonly elapsedMs: number;
  readonly report: Record<string, unknown>;
}

const MAX_SCAN_FILES = 2000;
const MAX_SCAN_DEPTH = 16;
const MAX_TEXT_FILE_BYTES = 512 * 1024;
const MAX_LOCKFILE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_SCAN_BYTES = 16 * 1024 * 1024;
const MAX_FINDINGS = 200;
const GIT_TIMEOUT_MS = 2500;
const SKIP_DIRS = new Set(['.git', 'node_modules']);
const ENV_TEMPLATE_NAMES = new Set(['.env.example', '.env.sample', '.env.template', '.env.schema']);
const LIFECYCLE_HOOKS = ['preinstall', 'install', 'postinstall'] as const;
const UNPINNED_SPEC_RE = /^(?:git\+|git:\/\/|https?:\/\/|file:|link:|github:|bitbucket:|gitlab:)/i;
const UNPINNED_RESOLVED_RE = /^(?:git\+|git:\/\/|http:\/\/|file:)/i;

function isWithinRoot(canonicalRoot: string, targetPath: string): boolean {
  const rel = relative(canonicalRoot, targetPath);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function hasDisallowedSegment(relPath: string): boolean {
  if (!relPath || isAbsolute(relPath) || /[\0\\]/.test(relPath)) return true;
  const parts = relPath.split('/');
  return parts.some(part => !part || part === '.' || part === '..' || SKIP_DIRS.has(part));
}

async function resolveCanonicalRoot(root: string): Promise<string> {
  if (!root || typeof root !== 'string') throw new Error('Workspace root is required.');
  const canonical = await realpath(root);
  const st = await lstat(canonical);
  if (!st.isDirectory()) throw new Error('Workspace root is not a directory.');
  return canonical;
}

type ReadFileOutcome =
  | { readonly ok: true; readonly buffer: Buffer }
  | { readonly ok: false; readonly reason: 'symlink' | 'not-file' | 'too-large' | 'outside' | 'unreadable' };

async function readBoundedFile(canonicalRoot: string, relPath: string, maxBytes: number): Promise<ReadFileOutcome> {
  if (hasDisallowedSegment(relPath)) return { ok: false, reason: 'outside' };
  const fullPath = join(canonicalRoot, relPath);
  if (!isWithinRoot(canonicalRoot, fullPath)) return { ok: false, reason: 'outside' };

  try {
    const parentReal = await realpath(dirname(fullPath));
    if (parentReal !== dirname(fullPath) || !isWithinRoot(canonicalRoot, parentReal)) {
      return { ok: false, reason: 'symlink' };
    }
    const lst = await lstat(fullPath);
    if (lst.isSymbolicLink()) return { ok: false, reason: 'symlink' };
    if (!lst.isFile()) return { ok: false, reason: 'not-file' };
    if (lst.size > maxBytes) return { ok: false, reason: 'too-large' };

    const handle = await open(fullPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const st = await handle.stat();
      if (!st.isFile()) return { ok: false, reason: 'not-file' };
      if (st.size > maxBytes) return { ok: false, reason: 'too-large' };

      const buf = Buffer.allocUnsafe(Math.min(maxBytes + 1, Math.max(st.size + 1, 64)));
      let total = 0;
      while (total < buf.length) {
        const { bytesRead } = await handle.read(buf, total, buf.length - total, total);
        if (bytesRead === 0) break;
        total += bytesRead;
        if (total > maxBytes) return { ok: false, reason: 'too-large' };
      }
      return { ok: true, buffer: buf.subarray(0, total) };
    } finally {
      await handle.close();
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ELOOP') return { ok: false, reason: 'symlink' };
    return { ok: false, reason: 'unreadable' };
  }
}

async function walkWorkspaceFiles(
  canonicalRoot: string,
  maxFiles: number,
): Promise<{ readonly files: string[]; readonly skippedSymlinks: number; readonly truncated: boolean }> {
  const files: string[] = [];
  let skippedSymlinks = 0;
  let truncated = false;

  async function visit(dir: string, relDir: string, depth: number): Promise<void> {
    if (depth > MAX_SCAN_DEPTH || files.length >= maxFiles) {
      if (files.length >= maxFiles) truncated = true;
      return;
    }
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= maxFiles) {
        truncated = true;
        return;
      }
      if (SKIP_DIRS.has(entry.name)) continue;
      if (entry.isSymbolicLink()) {
        skippedSymlinks += 1;
        continue;
      }
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await visit(full, rel, depth + 1);
      } else if (entry.isFile()) {
        files.push(rel);
      }
    }
  }

  await visit(canonicalRoot, '', 0);
  return { files, skippedSymlinks, truncated };
}

function runGit(
  canonicalRoot: string,
  args: readonly string[],
): Promise<{ readonly ok: boolean; readonly stdout: Buffer }> {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      { cwd: canonicalRoot, timeout: GIT_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, encoding: 'buffer' },
      (error, stdout) => {
        if (error) {
          resolve({ ok: false, stdout: Buffer.alloc(0) });
          return;
        }
        resolve({ ok: true, stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? '') });
      },
    );
  });
}

function splitNullRecords(buf: Buffer): string[] {
  if (buf.length === 0) return [];
  return buf.toString('utf8').split('\0').filter(Boolean);
}

// --- 1. secret-scan ---

interface SecretFinding {
  readonly file: string;
  readonly line: number;
  readonly kind: string;
  readonly redacted: string;
  readonly length: number;
}

interface SecretPattern {
  readonly kind: string;
  readonly regex: RegExp;
  readonly redact: (raw: string) => string;
}

const SECRET_PATTERNS: readonly SecretPattern[] = [
  {
    kind: 'private-key-header',
    regex: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g,
    redact: () => '-----BEGIN ... PRIVATE KEY----- [REDACTED]',
  },
  {
    kind: 'aws-access-key',
    regex: /\bAKIA[0-9A-Z]{16}\b/g,
    redact: () => 'AKIA****',
  },
  {
    kind: 'stripe-live-key',
    regex: /\b[sr]k_live_[0-9A-Za-z]{8,}\b/g,
    redact: (raw) => `${raw.slice(0, 8)}****`,
  },
  {
    kind: 'github-token',
    regex: /\b(?:gh[pousr]_[0-9A-Za-z]{10,}|github_pat_[0-9A-Za-z_]{16,})\b/g,
    redact: (raw) => (raw.startsWith('github_pat_') ? 'github_pat_****' : `${raw.slice(0, 4)}****`),
  },
  {
    kind: 'slack-token',
    regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g,
    redact: (raw) => `${raw.slice(0, 5)}****`,
  },
];

function isSensitiveEnvFilename(relPath: string): boolean {
  const name = basename(relPath);
  if (name !== '.env' && !name.startsWith('.env.')) return false;
  return !ENV_TEMPLATE_NAMES.has(name);
}

function gitignoreCoversEnvRules(content: string): boolean {
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('!')) continue;
    const normalized = line.replace(/^\/+/, '');
    if (
      normalized === '.env' ||
      normalized === '.env*' ||
      normalized === '.env.*' ||
      normalized === '*.env' ||
      normalized === '**/.env' ||
      normalized === '**/.env*'
    ) {
      return true;
    }
  }
  return false;
}

export async function runSecretScan(root: string): Promise<Record<string, unknown>> {
  const canonicalRoot = await resolveCanonicalRoot(root);
  const insideGit = await runGit(canonicalRoot, ['rev-parse', '--is-inside-work-tree']);
  const isGitRepo = insideGit.ok && insideGit.stdout.toString('utf8').trim() === 'true';

  const gitignoreRead = await readBoundedFile(canonicalRoot, '.gitignore', 64 * 1024);
  const gitignorePresent = gitignoreRead.ok;
  const gitignoreCoversEnv = gitignoreRead.ok
    ? gitignoreCoversEnvRules(gitignoreRead.buffer.toString('utf8'))
    : false;

  let candidateFiles: string[] = [];
  let trackedSet = new Set<string>();
  let skippedSymlinks = 0;
  let truncated = false;

  if (isGitRepo) {
    const [cachedRes, allRes] = await Promise.all([
      runGit(canonicalRoot, ['ls-files', '-z', '--cached']),
      runGit(canonicalRoot, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']),
    ]);
    if (cachedRes.ok) trackedSet = new Set(splitNullRecords(cachedRes.stdout));
    if (allRes.ok) {
      const seen = new Set<string>();
      for (const rel of splitNullRecords(allRes.stdout)) {
        if (hasDisallowedSegment(rel) || seen.has(rel)) continue;
        seen.add(rel);
        candidateFiles.push(rel);
        if (candidateFiles.length >= MAX_SCAN_FILES) {
          truncated = true;
          break;
        }
      }
    }
  }

  if (!isGitRepo) {
    const walked = await walkWorkspaceFiles(canonicalRoot, MAX_SCAN_FILES);
    candidateFiles = walked.files;
    skippedSymlinks = walked.skippedSymlinks;
    truncated = walked.truncated;
  }

  const unignoredEnvFiles: Array<{ readonly file: string; readonly reason: string }> = [];
  const findings: SecretFinding[] = [];
  let filesScanned = 0;
  let skippedLargeFiles = 0;
  let skippedBinaryFiles = 0;
  let totalBytes = 0;

  for (const relPath of candidateFiles) {
    if (totalBytes >= MAX_TOTAL_SCAN_BYTES) {
      truncated = true;
      break;
    }

    if (isSensitiveEnvFilename(relPath)) {
      if (isGitRepo) {
        const reason = trackedSet.has(relPath) ? 'tracked-by-git' : 'not-ignored-by-git';
        unignoredEnvFiles.push({ file: relPath, reason });
      } else if (!gitignoreCoversEnv) {
        unignoredEnvFiles.push({ file: relPath, reason: 'missing-gitignore-env-rule' });
      }
    }

    const res = await readBoundedFile(canonicalRoot, relPath, MAX_TEXT_FILE_BYTES);
    if (!res.ok) {
      if (res.reason === 'symlink') skippedSymlinks += 1;
      else if (res.reason === 'too-large') skippedLargeFiles += 1;
      continue;
    }

    if (res.buffer.includes(0)) {
      skippedBinaryFiles += 1;
      continue;
    }

    totalBytes += res.buffer.length;
    filesScanned += 1;
    if (findings.length >= MAX_FINDINGS) {
      truncated = true;
      continue;
    }

    const text = res.buffer.toString('utf8');
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]!;
      for (const pattern of SECRET_PATTERNS) {
        pattern.regex.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = pattern.regex.exec(line)) !== null) {
          const raw = match[0];
          findings.push({
            file: relPath,
            line: i + 1,
            kind: pattern.kind,
            redacted: pattern.redact(raw),
            length: raw.length,
          });
          if (findings.length >= MAX_FINDINGS) {
            truncated = true;
            break;
          }
        }
        if (findings.length >= MAX_FINDINGS) break;
      }
      if (findings.length >= MAX_FINDINGS) break;
    }
  }

  return {
    ability: 'secret-scan',
    title: 'Committed secret scan',
    clean: findings.length === 0 && unignoredEnvFiles.length === 0,
    isGitRepo,
    filesScanned,
    skippedSymlinks,
    skippedLargeFiles,
    skippedBinaryFiles,
    truncated,
    gitignore: {
      present: gitignorePresent,
      coversEnv: gitignoreCoversEnv,
    },
    unignoredEnvFiles,
    findings,
  };
}

// --- 2. lockfile-diff ---

interface DepEntry {
  readonly source: string;
  readonly name: string;
  readonly version: string;
}

interface UnpinnedSpec {
  readonly source: string;
  readonly name: string;
  readonly spec: string;
}

interface LifecycleScriptEntry {
  readonly source: string;
  readonly package: string;
  readonly hooks: readonly string[];
}

interface ParsedManifest {
  readonly deps: Map<string, string>;
  readonly unpinned: UnpinnedSpec[];
  readonly lifecycle: LifecycleScriptEntry[];
}

function collectHookNames(scripts: unknown): string[] {
  if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) return [];
  const rec = scripts as Record<string, unknown>;
  return LIFECYCLE_HOOKS.filter(hook => typeof rec[hook] === 'string' && rec[hook].trim().length > 0);
}

function parsePackageJson(raw: string): ParsedManifest {
  const deps = new Map<string, string>();
  const unpinned: UnpinnedSpec[] = [];
  const lifecycle: LifecycleScriptEntry[] = [];

  let parsed: Record<string, unknown>;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { deps, unpinned, lifecycle };
    }
    parsed = value as Record<string, unknown>;
  } catch {
    return { deps, unpinned, lifecycle };
  }

  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    const block = parsed[section];
    if (!block || typeof block !== 'object' || Array.isArray(block)) continue;
    for (const [name, val] of Object.entries(block as Record<string, unknown>)) {
      if (typeof val !== 'string') continue;
      if (!deps.has(name)) deps.set(name, val);
      if (UNPINNED_SPEC_RE.test(val.trim())) {
        unpinned.push({ source: 'package.json', name, spec: val.trim() });
      }
    }
  }

  const rootHooks = collectHookNames(parsed.scripts);
  if (rootHooks.length > 0) {
    const pkgName = typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim() : '(root)';
    lifecycle.push({ source: 'package.json', package: pkgName, hooks: rootHooks });
  }

  return { deps, unpinned, lifecycle };
}

function packageNameFromLockKey(lockKey: string): string {
  const idx = lockKey.lastIndexOf('node_modules/');
  if (idx >= 0) return lockKey.slice(idx + 'node_modules/'.length);
  return lockKey;
}

function parsePackageLock(raw: string): ParsedManifest {
  const deps = new Map<string, string>();
  const unpinned: UnpinnedSpec[] = [];
  const lifecycle: LifecycleScriptEntry[] = [];

  let parsed: Record<string, unknown>;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { deps, unpinned, lifecycle };
    }
    parsed = value as Record<string, unknown>;
  } catch {
    return { deps, unpinned, lifecycle };
  }

  const packages = parsed.packages;
  if (packages && typeof packages === 'object' && !Array.isArray(packages)) {
    for (const [pkgPath, entryVal] of Object.entries(packages as Record<string, unknown>)) {
      if (!entryVal || typeof entryVal !== 'object' || Array.isArray(entryVal)) continue;
      const entry = entryVal as Record<string, unknown>;
      if (pkgPath === '') {
        const rootHooks = collectHookNames(entry.scripts);
        if (rootHooks.length > 0) {
          const pkgName = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : '(root)';
          lifecycle.push({ source: 'package-lock.json', package: pkgName, hooks: rootHooks });
        }
        continue;
      }

      const name = packageNameFromLockKey(pkgPath);
      const version = typeof entry.version === 'string' ? entry.version : '';
      const resolved = typeof entry.resolved === 'string' ? entry.resolved : '';
      const displayVersion = version || resolved || '(unknown)';
      if (!deps.has(pkgPath)) deps.set(pkgPath, displayVersion);

      if (version && UNPINNED_SPEC_RE.test(version)) {
        unpinned.push({ source: 'package-lock.json', name, spec: version });
      } else if (resolved && UNPINNED_RESOLVED_RE.test(resolved)) {
        unpinned.push({ source: 'package-lock.json', name, spec: resolved });
      } else if (entry.link === true) {
        unpinned.push({ source: 'package-lock.json', name, spec: 'link:true' });
      }

      const hooks = collectHookNames(entry.scripts);
      if (entry.hasInstallScript === true && hooks.length === 0) {
        hooks.push('hasInstallScript');
      }
      if (hooks.length > 0) {
        lifecycle.push({ source: 'package-lock.json', package: name, hooks });
      }
    }
    return { deps, unpinned, lifecycle };
  }

  // Fallback for lockfileVersion 1 `dependencies` tree
  function walkV1(tree: unknown, depth: number): void {
    if (depth > 10 || !tree || typeof tree !== 'object' || Array.isArray(tree)) return;
    for (const [name, entryVal] of Object.entries(tree as Record<string, unknown>)) {
      if (!entryVal || typeof entryVal !== 'object' || Array.isArray(entryVal)) continue;
      const entry = entryVal as Record<string, unknown>;
      const version = typeof entry.version === 'string' ? entry.version : '';
      const resolved = typeof entry.resolved === 'string' ? entry.resolved : '';
      const from = typeof entry.from === 'string' ? entry.from : '';
      if (!deps.has(name)) deps.set(name, version || resolved || '(unknown)');
      if (version && UNPINNED_SPEC_RE.test(version)) {
        unpinned.push({ source: 'package-lock.json', name, spec: version });
      } else if (from && UNPINNED_SPEC_RE.test(from)) {
        unpinned.push({ source: 'package-lock.json', name, spec: from });
      } else if (resolved && UNPINNED_RESOLVED_RE.test(resolved)) {
        unpinned.push({ source: 'package-lock.json', name, spec: resolved });
      }
      if (entry.dependencies) walkV1(entry.dependencies, depth + 1);
    }
  }
  walkV1(parsed.dependencies, 0);
  return { deps, unpinned, lifecycle };
}

function unquoteYaml(val: string): string {
  const trimmed = val.trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parsePnpmPkgName(rawKey: string): string {
  const cleaned = unquoteYaml(rawKey.replace(/:$/, '').trim()).replace(/^\//, '');
  if (cleaned.startsWith('@')) {
    const slash = cleaned.indexOf('/');
    const at = slash > 0 ? cleaned.indexOf('@', slash + 1) : -1;
    return at > 0 ? cleaned.slice(0, at) : cleaned;
  }
  const at = cleaned.indexOf('@');
  return at > 0 ? cleaned.slice(0, at) : cleaned;
}

function parsePnpmLock(raw: string): ParsedManifest {
  const deps = new Map<string, string>();
  const unpinned: UnpinnedSpec[] = [];
  const lifecycle: LifecycleScriptEntry[] = [];

  const lines = raw.split(/\r?\n/);
  let topSection = '';
  let subSection = '';
  let currentDepName = '';
  let currentPkgKey = '';
  let currentPkgName = '';
  let currentPkgHooks: string[] = [];

  const flushPkg = () => {
    if (currentPkgName && currentPkgHooks.length > 0) {
      lifecycle.push({
        source: 'pnpm-lock.yaml',
        package: currentPkgName,
        hooks: [...new Set(currentPkgHooks)],
      });
    }
    currentPkgKey = '';
    currentPkgName = '';
    currentPkgHooks = [];
  };

  for (const line of lines) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;
    const trimmed = line.trim();

    if (indent === 0) {
      flushPkg();
      topSection = trimmed.replace(/:.*$/, '');
      subSection = '';
      currentDepName = '';
      continue;
    }

    if (topSection === 'packages') {
      if (indent === 2 && trimmed.endsWith(':')) {
        flushPkg();
        currentPkgKey = unquoteYaml(trimmed.slice(0, -1));
        currentPkgName = parsePnpmPkgName(currentPkgKey);
        if (!deps.has(currentPkgKey)) deps.set(currentPkgKey, currentPkgKey);
        continue;
      }
      if (currentPkgName) {
        if (/^requiresBuild:\s*true\b/.test(trimmed)) {
          currentPkgHooks.push('requiresBuild');
        }
        const hookMatch = trimmed.match(/^(preinstall|install|postinstall)\s*:/);
        if (hookMatch?.[1]) {
          currentPkgHooks.push(hookMatch[1]);
        }
        if (/resolution:\s*\{/.test(trimmed)) {
          if (/type:\s*git\b/.test(trimmed)) {
            unpinned.push({ source: 'pnpm-lock.yaml', name: currentPkgName, spec: 'resolution:type=git' });
          } else {
            const tarballMatch = trimmed.match(/tarball:\s*([^,}\s]+)/);
            if (tarballMatch?.[1]) {
              const tarball = unquoteYaml(tarballMatch[1]);
              if (UNPINNED_RESOLVED_RE.test(tarball)) {
                unpinned.push({ source: 'pnpm-lock.yaml', name: currentPkgName, spec: tarball });
              }
            }
          }
        }
      }
      continue;
    }

    if (topSection === 'importers' || topSection === 'dependencies' || topSection === 'devDependencies' || topSection === 'optionalDependencies') {
      if (topSection === 'importers') {
        if (indent === 4 && /^(?:dependencies|devDependencies|optionalDependencies):$/.test(trimmed)) {
          subSection = trimmed.slice(0, -1);
          currentDepName = '';
          continue;
        }
        if (indent === 6 && subSection && trimmed.endsWith(':')) {
          currentDepName = unquoteYaml(trimmed.slice(0, -1));
          continue;
        }
        if (indent >= 8 && currentDepName) {
          const kv = trimmed.match(/^(specifier|version):\s*(.+)$/);
          if (kv?.[1] && kv[2]) {
            const val = unquoteYaml(kv[2]);
            if (kv[1] === 'version' && !deps.has(currentDepName)) deps.set(currentDepName, val);
            if (UNPINNED_SPEC_RE.test(val)) {
              unpinned.push({ source: 'pnpm-lock.yaml', name: currentDepName, spec: val });
            }
          }
        }
      } else {
        if (indent === 2 && trimmed.endsWith(':')) {
          currentDepName = unquoteYaml(trimmed.slice(0, -1));
          continue;
        }
        if (indent === 2 && trimmed.includes(':')) {
          const idx = trimmed.indexOf(':');
          const name = unquoteYaml(trimmed.slice(0, idx));
          const val = unquoteYaml(trimmed.slice(idx + 1));
          if (name && val) {
            if (!deps.has(name)) deps.set(name, val);
            if (UNPINNED_SPEC_RE.test(val)) {
              unpinned.push({ source: 'pnpm-lock.yaml', name, spec: val });
            }
          }
          continue;
        }
        if (indent >= 4 && currentDepName) {
          const kv = trimmed.match(/^(specifier|version):\s*(.+)$/);
          if (kv?.[1] && kv[2]) {
            const val = unquoteYaml(kv[2]);
            if (kv[1] === 'version' && !deps.has(currentDepName)) deps.set(currentDepName, val);
            if (UNPINNED_SPEC_RE.test(val)) {
              unpinned.push({ source: 'pnpm-lock.yaml', name: currentDepName, spec: val });
            }
          }
        }
      }
    }
  }
  flushPkg();

  return { deps, unpinned, lifecycle };
}

const LOCKFILE_TARGETS = [
  { file: 'package.json', parse: parsePackageJson },
  { file: 'package-lock.json', parse: parsePackageLock },
  { file: 'pnpm-lock.yaml', parse: parsePnpmLock },
] as const;

export async function runLockfileDiff(root: string): Promise<Record<string, unknown>> {
  const canonicalRoot = await resolveCanonicalRoot(root);
  const insideGit = await runGit(canonicalRoot, ['rev-parse', '--is-inside-work-tree']);
  const hasHead = insideGit.ok
    && insideGit.stdout.toString('utf8').trim() === 'true'
    && (await runGit(canonicalRoot, ['rev-parse', '--verify', '--quiet', 'HEAD'])).ok;

  const targetNames = LOCKFILE_TARGETS.map(t => t.file);
  let comparison: 'HEAD vs working tree' | 'HEAD~1 vs HEAD' | 'current manifests' = 'current manifests';
  let baseRef: string | null = null;

  if (hasHead) {
    const wtStatus = await runGit(canonicalRoot, ['status', '--porcelain=v1', '-z', '--', ...targetNames]);
    if (wtStatus.ok && wtStatus.stdout.length > 0) {
      comparison = 'HEAD vs working tree';
      baseRef = 'HEAD';
    } else {
      const hasParent = (await runGit(canonicalRoot, ['rev-parse', '--verify', '--quiet', 'HEAD~1'])).ok;
      if (hasParent) {
        const parentDiff = await runGit(canonicalRoot, ['diff', '--name-only', 'HEAD~1', 'HEAD', '--', ...targetNames]);
        if (parentDiff.ok && parentDiff.stdout.toString('utf8').trim().length > 0) {
          comparison = 'HEAD~1 vs HEAD';
          baseRef = 'HEAD~1';
        }
      }
    }
  }

  const filesInspected: string[] = [];
  const addedDependencies: DepEntry[] = [];
  const removedDependencies: DepEntry[] = [];
  const unpinnedSpecs: UnpinnedSpec[] = [];
  const lifecycleScripts: LifecycleScriptEntry[] = [];

  for (const target of LOCKFILE_TARGETS) {
    const currentRead = await readBoundedFile(canonicalRoot, target.file, MAX_LOCKFILE_BYTES);
    const currentText = currentRead.ok ? currentRead.buffer.toString('utf8') : null;
    if (currentText !== null) filesInspected.push(target.file);

    let baselineText: string | null = null;
    if (baseRef) {
      const showRes = await runGit(canonicalRoot, ['show', `${baseRef}:${target.file}`]);
      if (showRes.ok && showRes.stdout.length <= MAX_LOCKFILE_BYTES) {
        baselineText = showRes.stdout.toString('utf8');
      }
    }

    const currentParsed = currentText !== null ? target.parse(currentText) : { deps: new Map(), unpinned: [], lifecycle: [] };
    unpinnedSpecs.push(...currentParsed.unpinned);
    lifecycleScripts.push(...currentParsed.lifecycle);

    if (baseRef && (currentText !== null || baselineText !== null)) {
      const baseParsed = baselineText !== null ? target.parse(baselineText) : { deps: new Map<string, string>(), unpinned: [], lifecycle: [] };
      for (const [name, version] of currentParsed.deps.entries()) {
        if (!baseParsed.deps.has(name)) {
          addedDependencies.push({ source: target.file, name, version });
        }
      }
      for (const [name, version] of baseParsed.deps.entries()) {
        if (!currentParsed.deps.has(name)) {
          removedDependencies.push({ source: target.file, name, version });
        }
      }
    }
  }

  const dedupUnpinned = new Map<string, UnpinnedSpec>();
  for (const item of unpinnedSpecs) {
    dedupUnpinned.set(`${item.source}\0${item.name}\0${item.spec}`, item);
  }
  const dedupLifecycle = new Map<string, LifecycleScriptEntry>();
  for (const item of lifecycleScripts) {
    dedupLifecycle.set(`${item.source}\0${item.package}\0${item.hooks.join(',')}`, item);
  }

  return {
    ability: 'lockfile-diff',
    title: 'Lockfile supply-chain diff',
    comparison,
    filesInspected,
    addedDependencies,
    removedDependencies,
    unpinnedSpecs: [...dedupUnpinned.values()],
    lifecycleScripts: [...dedupLifecycle.values()],
  };
}

// --- 3. env-doctor ---

interface EnvPortDeclaration {
  readonly file: string;
  readonly key: string;
  readonly port: number;
}

interface ParsedEnvKeys {
  readonly keys: string[];
  readonly emptyKeys: string[];
  readonly duplicateKeys: string[];
  readonly ports: EnvPortDeclaration[];
}

function stripQuotesAndComment(rawVal: string): string {
  const trimmed = rawVal.trim();
  if (!trimmed) return '';
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1).trim();
  }
  const hashIdx = trimmed.indexOf('#');
  const withoutComment = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  return withoutComment.trim();
}

function parseEnvKeysOnly(file: string, content: string): ParsedEnvKeys {
  const seen = new Set<string>();
  const keys: string[] = [];
  const emptyKeys: string[] = [];
  const duplicateKeys: string[] = [];
  const ports: EnvPortDeclaration[] = [];

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const stripped = line.replace(/^export\s+/, '');
    const match = stripped.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/);
    if (!match?.[1]) continue;

    const keyName = match[1];
    const cleanVal = stripQuotesAndComment(match[2] ?? '');

    if (seen.has(keyName)) {
      if (!duplicateKeys.includes(keyName)) duplicateKeys.push(keyName);
    } else {
      seen.add(keyName);
      keys.push(keyName);
    }

    if (cleanVal.length === 0 && !emptyKeys.includes(keyName)) {
      emptyKeys.push(keyName);
    }

    // Never output secret values; only numeric TCP port values (1..65535) for PORT / *_PORT keys.
    if ((keyName === 'PORT' || keyName.endsWith('_PORT')) && /^\d{1,5}$/.test(cleanVal)) {
      const port = Number(cleanVal);
      if (Number.isInteger(port) && port >= 1 && port <= 65535) {
        ports.push({ file, key: keyName, port });
      }
    }
  }

  return { keys, emptyKeys, duplicateKeys, ports };
}

export async function runEnvDoctor(root: string): Promise<Record<string, unknown>> {
  const canonicalRoot = await resolveCanonicalRoot(root);
  const entries = await readdir(canonicalRoot, { withFileTypes: true });
  const templateFiles: string[] = [];
  const localFiles: string[] = [];

  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isFile()) continue;
    if (ENV_TEMPLATE_NAMES.has(entry.name)) {
      templateFiles.push(entry.name);
    } else if (entry.name === '.env' || entry.name.startsWith('.env.')) {
      localFiles.push(entry.name);
    }
  }
  templateFiles.sort();
  localFiles.sort((a, b) => {
    const rank = (name: string) => (name === '.env' ? 0 : name === '.env.local' ? 1 : 2);
    return rank(a) - rank(b) || a.localeCompare(b);
  });

  const templateKeySet = new Set<string>();
  const localKeySet = new Set<string>();
  const emptyKeys: Array<{ readonly file: string; readonly key: string }> = [];
  const duplicateKeys: Array<{ readonly file: string; readonly key: string }> = [];
  const ports: EnvPortDeclaration[] = [];

  for (const file of templateFiles) {
    const res = await readBoundedFile(canonicalRoot, file, 256 * 1024);
    if (!res.ok || res.buffer.includes(0)) continue;
    const parsed = parseEnvKeysOnly(file, res.buffer.toString('utf8'));
    for (const k of parsed.keys) templateKeySet.add(k);
    for (const k of parsed.duplicateKeys) duplicateKeys.push({ file, key: k });
    ports.push(...parsed.ports);
  }

  for (const file of localFiles) {
    const res = await readBoundedFile(canonicalRoot, file, 256 * 1024);
    if (!res.ok || res.buffer.includes(0)) continue;
    const parsed = parseEnvKeysOnly(file, res.buffer.toString('utf8'));
    for (const k of parsed.keys) localKeySet.add(k);
    for (const k of parsed.emptyKeys) emptyKeys.push({ file, key: k });
    for (const k of parsed.duplicateKeys) duplicateKeys.push({ file, key: k });
    ports.push(...parsed.ports);
  }

  const missingKeys = [...templateKeySet].filter(k => !localKeySet.has(k)).sort();
  const extraKeys = templateFiles.length > 0
    ? [...localKeySet].filter(k => !templateKeySet.has(k)).sort()
    : [];

  const byPort = new Map<number, Array<{ readonly file: string; readonly key: string }>>();
  for (const p of ports) {
    const list = byPort.get(p.port) ?? [];
    list.push({ file: p.file, key: p.key });
    byPort.set(p.port, list);
  }
  const portCollisions = [...byPort.entries()]
    .filter(([, declarations]) => declarations.length > 1)
    .map(([port, declarations]) => ({ port, declarations }));

  return {
    ability: 'env-doctor',
    title: 'Worktree environment doctor',
    templateFiles,
    localFiles,
    templateKeyCount: templateKeySet.size,
    localKeyCount: localKeySet.size,
    missingKeys,
    extraKeys,
    emptyKeys,
    duplicateKeys,
    ports,
    portCollisions,
  };
}

export async function runDesktopAbility(idOrTitle: string, root: string): Promise<DesktopAbilityRunResult | null> {
  const spec = findDesktopAbility(idOrTitle);
  if (!spec) return null;

  const started = performance.now();
  let report: Record<string, unknown>;
  switch (spec.id) {
    case 'secret-scan':
      report = await runSecretScan(root);
      break;
    case 'lockfile-diff':
      report = await runLockfileDiff(root);
      break;
    case 'env-doctor':
      report = await runEnvDoctor(root);
      break;
  }
  const elapsedMs = Math.max(1, Math.round(performance.now() - started));
  return { id: spec.id, title: spec.title, elapsedMs, report };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const listed = (items: readonly string[], max = 10) =>
  items.slice(0, max).map(item => `- ${item}`).join('\n') + (items.length > max ? `\n- …and ${items.length - max} more` : '');

/** A desktop check's report in plain words, for a reply. Secret values never appear: only the redacted forms. */
export function describeDesktopReport(result: DesktopAbilityRunResult): string {
  const r = result.report as Record<string, any>;
  if (result.id === 'secret-scan') {
    const findings = (r.findings ?? []) as SecretFinding[];
    const envFiles = (r.unignoredEnvFiles ?? []) as { file: string; reason: string }[];
    const parts = findings.length
      ? [`Found ${plural(findings.length, 'possible secret')} in this repository:`, listed(findings.map(f => `\`${f.file}:${f.line}\` · ${f.kind} \`${f.redacted}\``))]
      : [`No committed secrets in ${plural(r.filesScanned ?? 0, 'file')}.`];
    for (const env of envFiles) parts.push(`\`${env.file}\` ${env.reason === 'tracked-by-git' ? 'is committed to git' : 'is not ignored by git'}.`);
    if (findings.length) parts.push('Rotate any real key that was committed: deleting it from the file leaves it in git history.');
    if (r.truncated) parts.push('The scan stopped early; more may exist.');
    return parts.join('\n\n');
  }
  if (result.id === 'env-doctor') {
    if (!(r.templateFiles ?? []).length && !(r.localFiles ?? []).length) return 'This repository has no `.env` files or `.env.example` template.';
    const parts: string[] = [];
    if ((r.missingKeys ?? []).length) parts.push(`Missing from your local env (in the template): ${r.missingKeys.map((k: string) => `\`${k}\``).join(', ')}.`);
    if ((r.emptyKeys ?? []).length) parts.push(`Set but empty: ${r.emptyKeys.map((e: { file: string; key: string }) => `\`${e.key}\` in ${e.file}`).join(', ')}.`);
    if ((r.duplicateKeys ?? []).length) parts.push(`Declared twice: ${r.duplicateKeys.map((e: { file: string; key: string }) => `\`${e.key}\` in ${e.file}`).join(', ')}.`);
    for (const c of (r.portCollisions ?? []) as { port: number; declarations: { file: string; key: string }[] }[]) {
      parts.push(`Port ${c.port} is claimed by ${c.declarations.map(d => `\`${d.key}\` (${d.file})`).join(', ')}.`);
    }
    if ((r.extraKeys ?? []).length) parts.push(`Local keys the template doesn't list: ${r.extraKeys.map((k: string) => `\`${k}\``).join(', ')}.`);
    return parts.length ? parts.join('\n\n') : `Your env matches the template (${plural(r.localKeyCount ?? 0, 'key')}).`;
  }
  const added = (r.addedDependencies ?? []) as DepEntry[];
  const removed = (r.removedDependencies ?? []) as DepEntry[];
  const unpinned = (r.unpinnedSpecs ?? []) as UnpinnedSpec[];
  const hooks = (r.lifecycleScripts ?? []) as LifecycleScriptEntry[];
  const parts = [`Compared ${r.comparison ?? 'current manifests'}: ${plural(added.length, 'dependency')} added, ${removed.length} removed.`];
  if (added.length) parts.push(listed(added.map(d => `\`${d.name}@${d.version}\` (${d.source})`)));
  if (unpinned.length) parts.push(`Not pinned to a registry version:\n${listed(unpinned.map(u => `\`${u.name}\` → \`${u.spec}\` (${u.source})`))}`);
  if (hooks.length) parts.push(`Run code on install:\n${listed(hooks.map(h => `\`${h.package}\` · ${h.hooks.join(', ')}`))}`);
  return parts.join('\n\n');
}
