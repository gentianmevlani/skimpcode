/**
 * Local 0-Token REA Swarm Router (`electron/rea-swarm-route.ts`).
 *
 * Intercepts `/swarm rea ...`, `swarm: rea ...`, and `/rea ...` commands inside SkimpCode
 * workspace conversations, executing the parallel read-only REA Swarm Dissector, Cleanroom
 * `.islx` Prover, Polyglot Compiler (`rust`, `typescript`, `python`, `wasm`), and Knowledge
 * Library Crystallizer locally at **0 model tokens**.
 *
 * Loads `@islx/rea-swarm` dynamically via `pathToFileURL` (matching `workspace-host-ipc.ts`)
 * so both `dist-desktop/` and packaged `SkimpCode.app/Contents/Resources/packages/` preserve
 * each runtime package's native `import.meta.url` and sibling asset paths (`runtime_prelude.rs`).
 */

import { existsSync, statSync } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type * as ReaSwarmModule from '../packages/rea-swarm/src/index.mjs';

const REA_PREFIX = /^(?:\/rea(?:\s|$)|(?:\/swarm|swarm\s*:)\s+rea(?:\s|$))/i;
const DEFAULT_TARGETS = ['rust', 'typescript', 'python', 'wasm'] as const;
const ALLOWED_TARGETS = new Set(['rust', 'rs', 'typescript', 'ts', 'python', 'py', 'wasm']);

const dynamicEsmImport = (specifier: string): Promise<typeof ReaSwarmModule> =>
  import(/* @vite-ignore */ specifier) as Promise<typeof ReaSwarmModule>;

function isDatalessStat(filePath: string): boolean {
  try {
    const st = statSync(filePath);
    return st.size > 0 && st.blocks === 0;
  } catch {
    return false;
  }
}

function resolveReaSwarmModuleUrl(): string {
  const baseDir = typeof __dirname === 'string' ? __dirname : dirname(fileURLToPath(import.meta.url));
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates = [
    process.env.ISLX_ENGINE_REPO_ROOT
      ? resolve(process.env.ISLX_ENGINE_REPO_ROOT, 'packages/rea-swarm/src/index.mjs')
      : '',
    resourcesPath ? join(resourcesPath, 'packages', 'rea-swarm', 'src', 'index.mjs') : '',
    resolve(baseDir, '..', '..', 'packages', 'rea-swarm', 'src', 'index.mjs'),
    resolve(baseDir, '..', 'packages', 'rea-swarm', 'src', 'index.mjs'),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (existsSync(candidate) && !isDatalessStat(candidate)) {
      return pathToFileURL(candidate).href;
    }
  }

  throw new Error(
    `REA_SWARM_ENTRY_NOT_FOUND: Unable to locate packages/rea-swarm/src/index.mjs (checked ${candidates.join(', ')}).`,
  );
}

let reaSwarmPromise: Promise<typeof ReaSwarmModule> | null = null;
function loadReaSwarm(): Promise<typeof ReaSwarmModule> {
  reaSwarmPromise ??= dynamicEsmImport(resolveReaSwarmModuleUrl()).catch((err) => {
    reaSwarmPromise = null;
    throw err;
  });
  return reaSwarmPromise;
}

export interface ReaSwarmCommand {
  readonly action: 'harvest' | 'library' | 'query';
  readonly targetArg: string | null;
  readonly query: string | null;
  readonly approveBy: string | null;
  readonly targets: readonly string[];
  readonly outRelDir: string | null;
  readonly error?: string;
}

export interface ReaSwarmLocalResult {
  readonly ok: boolean;
  readonly title: string;
  readonly reply: string;
  readonly elapsedMs: number;
}

function tokenizeArgs(raw: string): string[] {
  const tokens: string[] = [];
  const re = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    tokens.push((m[1] ?? m[2] ?? m[3] ?? '').replace(/\\(["'])/g, '$1'));
  }
  return tokens;
}

export function isReaSwarmPrompt(text: string): boolean {
  const stripped = text.trim().replace(/^\[Execution Mode:[^\]\r\n]+\]\s*/i, '');
  return REA_PREFIX.test(stripped);
}

export function parseReaSwarmCommand(rawText: string): ReaSwarmCommand | null {
  const stripped = rawText.trim().replace(/^\[Execution Mode:[^\]\r\n]+\]\s*/i, '');
  const prefix = REA_PREFIX.exec(stripped);
  if (!prefix) return null;

  const rest = stripped.slice(prefix[0].length).trim();
  if (!rest) {
    return {
      action: 'harvest',
      targetArg: '.',
      query: null,
      approveBy: null,
      targets: DEFAULT_TARGETS,
      outRelDir: null,
    };
  }

  const tokens = tokenizeArgs(rest);
  let action: 'harvest' | 'library' | 'query' = 'harvest';
  let targetArg: string | null = null;
  let query: string | null = null;
  let approveBy: string | null = null;
  let outRelDir: string | null = null;
  let targets: string[] = [...DEFAULT_TARGETS];

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (tok === '--library' || tok === 'library') {
      action = 'library';
    } else if (tok === '--query' || tok === '-q') {
      const val = tokens[++i];
      if (!val) return { action: 'query', targetArg, query: null, approveBy, targets, outRelDir, error: 'Supply a query string after `--query`.' };
      action = 'query';
      query = val;
    } else if (tok === '--approve-by') {
      const val = tokens[++i];
      if (!val) return { action, targetArg, query, approveBy: null, targets, outRelDir, error: 'Supply an owner identifier after `--approve-by`.' };
      approveBy = val;
    } else if (tok === '--crystallize') {
      if (!approveBy) approveBy = '';
    } else if (tok === '--targets') {
      const val = tokens[++i];
      if (!val) return { action, targetArg, query, approveBy, targets, outRelDir, error: 'Supply comma-separated targets after `--targets` (rust,typescript,python,wasm).' };
      const list = val.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
      if (list.length === 0 || list.some((t) => !ALLOWED_TARGETS.has(t))) {
        return { action, targetArg, query, approveBy, targets, outRelDir, error: 'Supported `--targets` are `rust`, `typescript`, `python`, and `wasm`.' };
      }
      targets = list;
    } else if (tok === '--out') {
      const val = tokens[++i];
      if (!val) return { action, targetArg, query, approveBy, targets, outRelDir: null, error: 'Supply a workspace-relative directory after `--out`.' };
      outRelDir = val;
    } else if (tok.startsWith('-')) {
      return { action, targetArg, query, approveBy, targets, outRelDir, error: `Unknown REA Swarm flag \`${tok}\`.` };
    } else if (!targetArg) {
      targetArg = tok;
    } else {
      return { action, targetArg, query, approveBy, targets, outRelDir, error: 'Specify at most one target path for `/swarm rea`.' };
    }
  }

  if (approveBy === '') {
    return {
      action,
      targetArg,
      query,
      approveBy: null,
      targets,
      outRelDir,
      error: 'Crystallizing into the Knowledge Library requires `--approve-by <owner>`.',
    };
  }

  return {
    action,
    targetArg: targetArg ?? '.',
    query,
    approveBy,
    targets,
    outRelDir,
  };
}

function isWithinCanonicalRoot(canonicalRoot: string, candidate: string): boolean {
  const rel = relative(canonicalRoot, candidate);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

async function resolveSafeWorkspaceTarget(canonicalRoot: string, relOrDot: string): Promise<string | null> {
  if (isAbsolute(relOrDot) || /[\0\\]/.test(relOrDot)) return null;
  const candidate = resolve(canonicalRoot, relOrDot);
  if (!isWithinCanonicalRoot(canonicalRoot, candidate)) return null;
  try {
    const lst = await lstat(candidate);
    if (lst.isSymbolicLink()) return null;
    const real = await realpath(candidate);
    if (!isWithinCanonicalRoot(canonicalRoot, real)) return null;
    return real;
  } catch {
    return null;
  }
}

export async function runReaSwarmLocalCommand(request: string, workspaceRoot: string): Promise<ReaSwarmLocalResult | null> {
  const cmd = parseReaSwarmCommand(request);
  if (!cmd) return null;
  const t0 = performance.now();

  if (cmd.error) {
    return {
      ok: false,
      title: 'REA Swarm',
      reply: cmd.error,
      elapsedMs: Math.round(performance.now() - t0),
    };
  }

  let canonicalRoot: string;
  try {
    canonicalRoot = await realpath(workspaceRoot);
    const st = await lstat(canonicalRoot);
    if (!st.isDirectory()) throw new Error('Not a directory');
  } catch {
    return {
      ok: false,
      title: 'REA Swarm',
      reply: 'Workspace directory is unavailable for REA Swarm inspection.',
      elapsedMs: Math.round(performance.now() - t0),
    };
  }

  let reaMod: typeof ReaSwarmModule;
  try {
    reaMod = await loadReaSwarm();
  } catch {
    return {
      ok: false,
      title: 'REA Swarm',
      reply: 'REA Swarm runtime engine is unavailable in this installation.',
      elapsedMs: Math.round(performance.now() - t0),
    };
  }

  if (cmd.action === 'library') {
    const lib = reaMod.loadKnowledgeLibrary(canonicalRoot);
    const elapsedMs = Math.round(performance.now() - t0);
    if (lib.entries.length === 0) {
      return {
        ok: true,
        title: 'REA Knowledge Library',
        reply: 'No crystallized REA capabilities in `.islx/knowledge-library` yet. Run `/swarm rea <path> --approve-by <owner>` to dissect, prove, and crystallize.',
        elapsedMs,
      };
    }
    const lines = lib.entries.map((e) => {
      const targets = Object.keys(e.artifacts).join(', ');
      return `- **\`${e.capabilityId}\`** (v${e.version} · ${e.tier}) — approved by \`${e.approvedBy}\` · artifacts: \`${targets}\``;
    });
    return {
      ok: true,
      title: 'REA Knowledge Library',
      reply: `### Crystallized Knowledge Library (${lib.entries.length} active)\n\n${lines.join('\n')}`,
      elapsedMs,
    };
  }

  if (cmd.action === 'query' && cmd.query) {
    const execRes = await reaMod.executeFromKnowledgeLibrary(canonicalRoot, { query: cmd.query });
    const elapsedMs = Math.round(performance.now() - t0);
    if (!execRes.ok) {
      return {
        ok: false,
        title: 'REA Knowledge Library Execution',
        reply: `Knowledge Library abstained (\`${execRes.code}\`): ${execRes.reason ?? 'No eligible crystallized capability matched.'}`,
        elapsedMs,
      };
    }
    return {
      ok: true,
      title: 'REA Knowledge Library Execution',
      reply:
        `### Zero-Token Crystallized Wasm Execution\n` +
        `- **Capability:** \`${execRes.capabilityId}@${execRes.version}\` (\`${execRes.exportFnName}\`)\n` +
        `- **Bound Inputs:** \`${JSON.stringify(execRes.boundInputs)}\`\n` +
        `- **Output:** \`${execRes.output}\`\n` +
        `- **Wasm SHA-256:** \`${execRes.wasmSha256?.slice(0, 16)}…\` · **Receipt:** \`${execRes.resolutionReceiptHash?.slice(0, 16)}…\``,
      elapsedMs,
    };
  }

  const safeTarget = await resolveSafeWorkspaceTarget(canonicalRoot, cmd.targetArg ?? '.');
  if (!safeTarget) {
    return {
      ok: false,
      title: 'REA Swarm',
      reply: 'Target path must exist inside the active workspace without symbolic links.',
      elapsedMs: Math.round(performance.now() - t0),
    };
  }

  let safeOutDir: string | null = null;
  if (cmd.outRelDir) {
    if (isAbsolute(cmd.outRelDir) || /[\0\\]/.test(cmd.outRelDir)) {
      return {
        ok: false,
        title: 'REA Swarm',
        reply: '`--out` must be a relative directory inside the active workspace.',
        elapsedMs: Math.round(performance.now() - t0),
      };
    }
    const candidateOut = resolve(canonicalRoot, cmd.outRelDir);
    if (!isWithinCanonicalRoot(canonicalRoot, candidateOut) || candidateOut === canonicalRoot) {
      return {
        ok: false,
        title: 'REA Swarm',
        reply: '`--out` must point to a subdirectory inside the active workspace.',
        elapsedMs: Math.round(performance.now() - t0),
      };
    }
    safeOutDir = candidateOut;
  }

  try {
    const report = await reaMod.runReaSwarm({
      targetPath: safeTarget,
      workspaceRoot: canonicalRoot,
      targets: cmd.targets,
      crystallize: Boolean(cmd.approveBy),
      approvedBy: cmd.approveBy,
      lockRecommendedDecisions: Boolean(cmd.approveBy),
      outDir: safeOutDir,
    });
    return {
      ok: report.ok,
      title: 'REA Swarm Cleanroom Crystallizer',
      reply: reaMod.formatReaSwarmReportMarkdown(report),
      elapsedMs: report.elapsedMs ?? Math.round(performance.now() - t0),
    };
  } catch {
    return {
      ok: false,
      title: 'REA Swarm',
      reply: 'REA Swarm inspection failed on the requested workspace target.',
      elapsedMs: Math.round(performance.now() - t0),
    };
  }
}
