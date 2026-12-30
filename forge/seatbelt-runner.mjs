/**
 * Seatbelt-Confined Node.js Runner for Bundled Ability Modules (`ability.mjs`).
 *
 * Enforces the derived `permissions.json` at the macOS kernel boundary via `/usr/bin/sandbox-exec`:
 *   - Denies all network (`deny network*`), Mach IPC (`deny mach-lookup`), AppleEvents, POSIX IPC.
 *   - Denies all file writes except the disposable `WORK` scratch folder and `/dev/null`.
 *   - Denies reading file contents outside system runtime libraries and:
 *       * the exact pinned Node binary (`EXECUTABLE`)
 *       * `WORK`
 *       * `READ_ROOT` (ONLY when `allowReadScopeRoot === true`), followed by explicit kernel-level
 *         `(deny file-read-data ...)` rules for every `protected` path and credential file (`.env`, `.ssh`)!
 *   - Denies `process-exec` (except `EXECUTABLE`) and denies `process-fork`.
 *   - Strips all environment variables (including any AI API keys), proving 0 runtime model calls.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PINNED_NODE = fs.realpathSync(process.execPath);

function sbplQuote(str) {
  return '"' + String(str).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

function sbplRegexEscape(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\"]/g, '\\$&');
}

function resolveProtectedPaths(readRoot, protectedPaths = []) {
  const out = new Set();
  for (const raw of protectedPaths) {
    if (!raw) continue;
    const abs = path.normalize(path.isAbsolute(raw) ? raw : path.join(readRoot ?? '/var/empty', raw));
    out.add(abs);
    try {
      if (fs.existsSync(abs)) out.add(fs.realpathSync(abs));
    } catch { /* keep lexical path */ }
  }
  return [...out];
}

export function buildSeatbeltProfile({ workDir, readRoot, permissions, protectedPaths = [] }) {
  const canonicalReadRoot = readRoot;
  const allowScopeRead = Boolean(permissions?.sandbox?.allowReadScopeRoot && canonicalReadRoot);
  const protectedAbs = resolveProtectedPaths(canonicalReadRoot, protectedPaths);

  const lines = [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    `(allow file-write* (subpath ${sbplQuote(workDir)}) (literal "/dev/null"))`,
    '(deny network*)',
    '(deny mach-lookup)',
    '(deny appleevent-send)',
    '(deny ipc-posix*)',
    '(deny file-read-data)',
    // dyld needs the root directory itself during startup.
    '(allow file-read-data (literal "/") (subpath "/System/Library") (subpath "/System/Cryptexes/OS/System/Library") (subpath "/System/Volumes/Preboot/Cryptexes/OS/System/Library") (subpath "/usr/lib") (subpath "/usr/share/icu") (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom"))',
    `(allow file-read-data (literal ${sbplQuote(PINNED_NODE)}) (subpath ${sbplQuote(workDir)})${
      allowScopeRead ? ` (subpath ${sbplQuote(canonicalReadRoot)})` : ''
    })`,
  ];

  // Kernel-level regex denies over the entire scope tree (no folder-entry cap, no TOCTOU walk).
  // Last rule wins in SBPL: agent config dirs are denied except linked worktrees, then secret/key files
  // and explicit protected paths are denied everywhere including inside linked worktrees.
  if (allowScopeRead) {
    const rxRoot = sbplRegexEscape(canonicalReadRoot.replace(/\/+$/, ''));
    const agent = '\\.(?:[cC][lL][aA][uU][dD][eE]|[cC][oO][dD][eE][xX])';
    lines.push(`(deny file-read-data (regex #"^${rxRoot}/(.*/)?${agent}(/.*)?$"))`);
    lines.push(`(allow file-read-data (require-all (regex #"^${rxRoot}/(.*/)?${agent}$") (vnode-type DIRECTORY)))`);
    lines.push(`(allow file-read-data (regex #"^${rxRoot}/(.*/)?${agent}/worktrees(/.*)?$"))`);
    lines.push(`(deny file-read-data (regex #"^${rxRoot}/(.*/)?\\.[eE][nN][vV][^/]*(/.*)?$"))`);
    lines.push(`(deny file-read-data (regex #"^${rxRoot}/(.*/)?(\\.[cC][oO][nN][fF][iI][gG]|${agent}\\.[jJ][sS][oO][nN])(/.*)?$"))`);
    lines.push(
      `(deny file-read-data (regex #"^${rxRoot}/(.*/)?(\\.[sS][sS][hH]|\\.[aA][wW][sS]|\\.[gG][nN][uU][pP][gG]|\\.[sS][eE][cC][rR][eE][tT][sS]|\\.[nN][pP][mM][rR][cC]|\\.[nN][eE][tT][rR][cC]|\\.[gG][iI][tT]-[cC][rR][eE][dD][eE][nN][tT][iI][aA][lL][sS]|\\.[kK][uU][bB][eE]|\\.[dD][oO][cC][kK][eE][rR]|\\.[tT][rR][aA][sS][hH]|[kK][eE][yY][cC][hH][aA][iI][nN][sS]|id_rsa|id_ed25519)(/.*)?$"))`,
    );
    lines.push(
      `(deny file-read-data (regex #"^${rxRoot}/(.*/)?[^/]+\\.([pP][eE][mM]|[pP]12|[pP][fF][xX]|[kK][eE][yY]|[kK][dD][bB][xX])$"))`,
    );
  }

  for (const prot of protectedAbs) {
    lines.push(`(deny file-read-data (literal ${sbplQuote(prot)}) (subpath ${sbplQuote(prot)}))`);
  }

  lines.push('(deny process-exec)');
  lines.push(`(allow process-exec (literal ${sbplQuote(PINNED_NODE)}))`);
  lines.push('(deny process-fork)');
  return lines.join('\n');
}

const HARNESS_ENTRY = `
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const workDir = process.argv[2];
const input = JSON.parse(fs.readFileSync(path.join(workDir, 'input.json'), 'utf8'));
const mod = await import(pathToFileURL(path.join(workDir, 'ability.mjs')).href);
const out = await mod.run(Object.freeze(input));
fs.writeFileSync(path.join(workDir, 'output.json'), JSON.stringify({ ok: true, result: out }), { mode: 0o600 });
`;

export function runInSeatbelt({
  abilityCode,
  permissions,
  scopeRoot,
  protectedPaths = [],
  contextInput,
  pinnedScope = false,
  timeoutMs = 15_000,
}) {
  const started = performance.now();
  const baseTmp = fs.realpathSync(os.tmpdir());
  const workDir = fs.realpathSync(fs.mkdtempSync(path.join(baseTmp, 'jargonaut-forge-sbx-')));
  fs.chmodSync(workDir, 0o700);

  try {
    const canonicalScope = scopeRoot && fs.existsSync(scopeRoot) ? fs.realpathSync(scopeRoot) : null;
    if (pinnedScope && (!canonicalScope || canonicalScope !== scopeRoot)) {
      throw new Error('The approved scope moved or became a link.');
    }
    fs.writeFileSync(path.join(workDir, 'ability.mjs'), abilityCode, { mode: 0o400 });
    fs.writeFileSync(path.join(workDir, 'runner.mjs'), HARNESS_ENTRY, { mode: 0o400 });
    fs.writeFileSync(
      path.join(workDir, 'input.json'),
      JSON.stringify({
        ...contextInput,
        scopeRoot: canonicalScope,
        scratchDir: path.join(workDir, 'scratch'),
      }),
      { mode: 0o400 },
    );
    fs.mkdirSync(path.join(workDir, 'scratch'), { mode: 0o700 });

    const profile = buildSeatbeltProfile({
      workDir,
      readRoot: canonicalScope,
      permissions,
      protectedPaths,
    });

    const proc = spawnSync(
      '/usr/bin/sandbox-exec',
      ['-p', profile, PINNED_NODE, '--disallow-code-generation-from-strings', path.join(workDir, 'runner.mjs'), workDir],
      {
        cwd: workDir,
        env: {
          PATH: '/usr/bin:/bin',
          HOME: '/var/empty',
          TMPDIR: workDir,
          LC_ALL: 'C',
          // Explicitly empty AI credentials: proves 0 model inference inside runtime execution
          ANTHROPIC_API_KEY: '',
          OPENAI_API_KEY: '',
          GEMINI_API_KEY: '',
        },
        encoding: 'utf8',
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
        maxBuffer: 8 * 1024 * 1024,
      },
    );

    const elapsedMs = performance.now() - started;
    const outFile = path.join(workDir, 'output.json');
    if (proc.status !== 0 || !fs.existsSync(outFile)) {
      return {
        ok: false,
        elapsedMs,
        exitCode: proc.status,
        signal: proc.signal,
        aiCalls: 0,
        reason: (proc.stderr || proc.error?.message || 'Seatbelt execution refused or failed').trim().slice(0, 400),
      };
    }

    const output = fs.openSync(outFile, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    let parsed;
    try {
      const stat = fs.fstatSync(output);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16 * 1024 * 1024) throw new Error('Invalid sandbox result file.');
      parsed = JSON.parse(fs.readFileSync(output, 'utf8'));
    } finally {
      fs.closeSync(output);
    }

    return {
      ok: true,
      elapsedMs,
      aiCalls: 0,
      result: parsed.result,
      pinnedNode: PINNED_NODE,
    };
  } catch (err) {
    return {
      ok: false,
      elapsedMs: performance.now() - started,
      aiCalls: 0,
      reason: err instanceof Error ? err.message : String(err),
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}
