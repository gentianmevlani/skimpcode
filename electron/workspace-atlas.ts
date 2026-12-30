import { constants as fsConstants } from 'node:fs';
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { CodeGraph } from '@wholestack/vibecheck';
import { SECRET_PATH } from '../agent-hub/governance.js';

// VibeCheck is optional: a build without it runs, and only the code map reports itself unavailable.
type VibeCheck = typeof import('@wholestack/vibecheck');
let engine: Promise<VibeCheck> | undefined;
const vibecheck = (): Promise<VibeCheck> =>
  (engine ??= import('@wholestack/vibecheck').catch((err) => {
    // Reset so transient failures don't permanently poison the process, or keep cached if strictly static
    engine = undefined;
    throw new Error('The code map needs @wholestack/vibecheck, which this build does not include.', { cause: err });
  }));

const EXCLUDE = [
  'node_modules', 'dist', 'build', 'out', 'coverage', 'vendor', 'secrets', 'credentials',
].map(dir => `**/${dir}/**`).concat([
  '**/*.min.js', '**/*.bundle.js', '**/*.d.ts', '**/pnpm-lock.yaml', '**/package-lock.json',
  '**/credentials*.json', '**/secrets*.json', '**/secrets*.yaml', '**/secrets*.yml',
]);

const MAX_GRAPHS_CACHED = 3;
const MAX_PREVIEW_READ_BYTES = 256 * 1024;
const MAX_PREVIEW_LINES = 120;
const MAX_PREVIEW_CHARS = 16_000;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export type ImpactDirection = 'upstream' | 'downstream' | 'both';

export interface AtlasFileInspection {
  readonly file: string;
  readonly language: string;
  readonly size: number;
  /** Number of lines within the inspected prefix (see `truncated` if file exceeds read cap). */
  readonly lineCount: number;
  readonly startLine: number;
  readonly endLine: number;
  readonly focusLine: number | null;
  readonly truncated: boolean;
  readonly redacted: boolean;
  readonly preview: string | null;
  readonly imports: readonly string[];
  readonly importedBy: readonly string[];
  readonly symbols: readonly {
    readonly id: string;
    readonly name: string;
    readonly kind: string;
    readonly line: number;
    readonly exported: boolean;
  }[];
}

const required = (value: unknown, limit: number): string => {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || CONTROL_CHARS.test(value)) {
    throw new Error('Invalid map selection.');
  }
  return value;
};

const normaliseRel = (value: string): string => {
  let s = value.replace(/\\/g, '/').trim();
  while (s.startsWith('./')) s = s.slice(2);
  return s.replace(/\/+/g, '/').replace(/\/$/, '');
};

const requiredRelPath = (value: unknown, limit = 4096): string =>
  normaliseRel(required(value, limit));

const isSafeRepoFile = (path: string): boolean => {
  if (!path || isAbsolute(path) || /^[a-zA-Z]:/.test(path)) return false;
  if (path.split('/').some(part => !part || part === '.' || part === '..' || part.startsWith('.'))) {
    return false;
  }
  // Reset lastIndex defensively in case SECRET_PATH carries the /g or /y flag
  SECRET_PATH.lastIndex = 0;
  return !SECRET_PATH.test(path);
};

const parseDirection = (value: unknown): ImpactDirection | undefined =>
  value === 'upstream' || value === 'downstream' || value === 'both' ? value : undefined;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/**
 * Verifies that `relPath` inside `canonicalRoot` resolves to a real, non-symlinked regular file
 * without escaping the workspace root.
 */
async function resolveVerifiedFile(canonicalRoot: string, relPath: string): Promise<string> {
  const candidate = join(canonicalRoot, relPath);
  try {
    const [stat, resolvedCandidate] = await Promise.all([
      lstat(candidate),
      realpath(candidate),
    ]);
    const relFromRoot = relative(canonicalRoot, resolvedCandidate).replace(/\\/g, '/');
    if (!stat.isFile() || stat.isSymbolicLink() || relFromRoot !== relPath) {
      throw new Error('The mapped file moved.');
    }
    return resolvedCandidate;
  } catch {
    throw new Error('The mapped file moved.');
  }
}

async function readBoundedPrefix(
  filePath: string,
  maxBytes: number,
): Promise<{ readonly buffer: Buffer; readonly moreBytes: boolean }> {
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  let handle: FileHandle | undefined;
  try {
    handle = await open(filePath, flags);
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error('The mapped file moved.');

    const chunk = Buffer.allocUnsafe(maxBytes + 1);
    let totalRead = 0;
    // Loop until EOF or maxBytes + 1 (a single read() call can return short reads on some filesystems)
    while (totalRead < maxBytes + 1) {
      const { bytesRead } = await handle.read(chunk, totalRead, maxBytes + 1 - totalRead, totalRead);
      if (bytesRead === 0) break;
      totalRead += bytesRead;
    }
    return {
      buffer: chunk.subarray(0, Math.min(totalRead, maxBytes)),
      moreBytes: totalRead > maxBytes,
    };
  } catch (err) {
    if (err instanceof Error && err.message === 'The mapped file moved.') throw err;
    throw new Error('The mapped file moved.');
  } finally {
    await handle?.close();
  }
}

function decodeUtf8Cleanly(buffer: Buffer, truncated: boolean): string {
  if (!truncated) return buffer.toString('utf8');
  // StringDecoder omits trailing incomplete multi-byte sequences instead of emitting U+FFFD
  const decoder = new StringDecoder('utf8');
  return decoder.write(buffer);
}

export class WorkspaceAtlas {
  private readonly graphs = new Map<string, Promise<CodeGraph>>();

  private async canonicalRoot(root: string): Promise<string> {
    try {
      return await realpath(resolve(root));
    } catch {
      return resolve(root);
    }
  }

  private graph(canonicalRootPath: string, refresh = false): Promise<CodeGraph> {
    const existing = this.graphs.get(canonicalRootPath);
    if (existing && !refresh) {
      // Refresh LRU ordering on hit
      this.graphs.delete(canonicalRootPath);
      this.graphs.set(canonicalRootPath, existing);
      return existing;
    }

    const next = vibecheck().then(vc =>
      vc.buildCodeGraph({ projectRoot: canonicalRootPath, exclude: EXCLUDE }),
    );
    this.graphs.delete(canonicalRootPath);
    this.graphs.set(canonicalRootPath, next);

    while (this.graphs.size > MAX_GRAPHS_CACHED) {
      const oldestKey = this.graphs.keys().next().value;
      if (oldestKey !== undefined) this.graphs.delete(oldestKey);
    }

    void next.catch(() => {
      if (this.graphs.get(canonicalRootPath) === next) {
        this.graphs.delete(canonicalRootPath);
      }
    });
    return next;
  }

  async query(root: string, operation: unknown, a?: unknown, b?: unknown) {
    const [vc, canonicalRootPath] = await Promise.all([
      vibecheck(),
      this.canonicalRoot(root),
    ]);

    if (operation === 'timeline') return vc.timelineOf(canonicalRootPath);

    const graph = await this.graph(canonicalRootPath, operation === 'data' && a === true);

    switch (operation) {
      case 'data':
        return vc.atlasData(graph, { projectName: basename(canonicalRootPath) });

      case 'search':
        return vc.searchCodeGraph(graph, required(a, 200), 24);

      case 'impact': {
        if (!isRecord(a)) throw new Error('Invalid map selection.');
        const direction = parseDirection(b);
        const options = direction ? { direction } : undefined;
        if (typeof a.file === 'string') {
          return vc.impactOf(graph, { file: requiredRelPath(a.file) }, options);
        }
        return vc.impactOf(graph, { symbolId: required(a.symbolId, 2048) }, options);
      }

      case 'route':
        return vc.findRoute(graph, requiredRelPath(a), requiredRelPath(b));

      case 'fog':
        return vc.fogOf(graph, canonicalRootPath);

      case 'history':
        return vc.archaeologyOf(canonicalRootPath, graph, requiredRelPath(a));

      case 'file':
        return this.inspectFile(vc, canonicalRootPath, graph, a, b);

      default:
        throw new Error('Unknown map query.');
    }
  }

  private async inspectFile(
    vc: VibeCheck,
    canonicalRootPath: string,
    graph: CodeGraph,
    rawFile: unknown,
    rawLine?: unknown,
  ): Promise<AtlasFileInspection> {
    const path = requiredRelPath(rawFile);
    const entry = graph.files.find(file => file.path === path);
    if (!entry) throw new Error('That file is outside the current map.');

    const neighbors = vc.fileNeighbors(graph, path);
    const focusLine =
      typeof rawLine === 'number' && Number.isInteger(rawLine) && rawLine >= 1 ? rawLine : null;

    const emptyInspection = (redacted: boolean, truncated = false): AtlasFileInspection => ({
      file: path,
      language: entry.language,
      size: entry.size,
      lineCount: 0,
      startLine: 1,
      endLine: 0,
      focusLine,
      truncated,
      redacted,
      preview: null,
      imports: neighbors.imports,
      importedBy: neighbors.importedBy,
      symbols: neighbors.symbols,
    });

    if (!isSafeRepoFile(path)) {
      return emptyInspection(true);
    }

    const verifiedPath = await resolveVerifiedFile(canonicalRootPath, path);
    const { buffer, moreBytes } = await readBoundedPrefix(verifiedPath, MAX_PREVIEW_READ_BYTES);

    // Treat files containing NUL bytes in their prefix as binary
    if (buffer.includes(0)) {
      return emptyInspection(false);
    }

    const text = decodeUtf8Cleanly(buffer, moreBytes);
    const allLines = text.split(/\r?\n/);

    // If truncated mid-file, the last element is likely a partial line—drop it unless it's the only line
    if (moreBytes && allLines.length > 1) {
      allLines.pop();
    }

    const totalLines = allLines.length;

    // If focusLine lies beyond the 256 KB prefix we read, avoid showing misleading lines from the wrong offset
    if (moreBytes && focusLine !== null && focusLine > totalLines) {
      return emptyInspection(false, true);
    }

    const half = Math.floor(MAX_PREVIEW_LINES / 2);
    let startIdx = 0;
    if (focusLine !== null && focusLine > half && totalLines > MAX_PREVIEW_LINES) {
      startIdx = Math.min(
        Math.max(0, focusLine - 1 - half),
        Math.max(0, totalLines - MAX_PREVIEW_LINES),
      );
    }

    const endIdx = Math.min(totalLines, startIdx + MAX_PREVIEW_LINES);
    const slice = allLines.slice(startIdx, endIdx);

    let preview = '';
    let included = 0;
    let charTrimmed = false;

    for (let i = 0; i < slice.length; i++) {
      const line = slice[i] ?? '';
      const next = i === 0 ? line : `\n${line}`;
      if (preview.length + next.length > MAX_PREVIEW_CHARS) {
        // If even the very first line exceeds MAX_PREVIEW_CHARS (e.g., minified single-line JSON), slice it
        if (i === 0) {
          preview = line.slice(0, MAX_PREVIEW_CHARS);
          included = 1;
        }
        charTrimmed = true;
        break;
      }
      preview += next;
      included++;
    }

    const endLine = included > 0 ? startIdx + included : startIdx;
    return {
      file: path,
      language: entry.language,
      size: entry.size,
      lineCount: totalLines,
      startLine: included > 0 ? startIdx + 1 : 1,
      endLine,
      focusLine,
      truncated: moreBytes || startIdx > 0 || endLine < totalLines || charTrimmed,
      redacted: false,
      preview,
      imports: neighbors.imports,
      importedBy: neighbors.importedBy,
      symbols: neighbors.symbols,
    };
  }

  async revealPath(root: string, file: unknown): Promise<string> {
    const path = requiredRelPath(file);
    if (!isSafeRepoFile(path)) {
      throw new Error('Choose a source file from the map.');
    }
    const canonicalRootPath = await this.canonicalRoot(root);
    const graph = await this.graph(canonicalRootPath);
    if (!graph.files.some(entry => entry.path === path)) {
      throw new Error('That file is outside the current map.');
    }
    return resolveVerifiedFile(canonicalRootPath, path);
  }
}
