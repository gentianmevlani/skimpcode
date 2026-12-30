/*
 * Codebase search by meaning. Files are cut into overlapping line chunks and kept per project in
 * <stateDir>/semantic/. Every chunk is ranked by keywords (BM25 over identifier-split tokens);
 * when the index was built with an embedder, the query's embedding is blended in.
 * Embedders: a local Ollama embedding model (nothing leaves the Mac) or OpenAI (sends chunks; the
 * user picks it). Unchanged files and unchanged chunks keep their existing vectors on rebuild.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { git } from './workspace-repo.js';

export interface Chunk { readonly path: string; readonly start: number; readonly end: number; readonly text: string; v?: number[] }
export interface SearchHit { readonly path: string; readonly start: number; readonly end: number; readonly text: string; readonly score: number }
export type Embed = (texts: readonly string[]) => Promise<number[][]>;
export interface Embedder { readonly id: string; readonly embed: Embed }

interface Stored { readonly model: string | null; readonly files: Record<string, { sig: string; chunks: Chunk[] }> }

const LINES = 60;
const OVERLAP = 10;
const MAX_FILE = 200_000;
const MAX_FILES = 4000;
const BATCH_SIZE = 32;
const EMBED_TIMEOUT_MS = 30_000;
const SKIP = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|poetry\.lock|bun\.lockb?)$|\.(png|jpe?g|gif|webp|svg|ico|pdf|zip|gz|mp[34]|mov|woff2?|ttf|wasm|lock|snap|min\.(js|css)|map)$/i;
const DECL = /^(export\s+)?(default\s+)?(async\s+)?(function|class|interface|type|enum|const|def|fn|pub|struct|impl)\b/;
const STOP = new Set('the a an and or of to in on for is are be it this that with as by from at not no do does how where what which when why get set'.split(' '));

/** Lowercase words with acronym, PascalCase, camelCase, snake_case and paths split, stop words dropped, light plural strip. */
export function tokens(text: string): string[] {
  return text
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1 && !STOP.has(t))
    .map((t) => (t.length > 4 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t));
}

/** Cuts file into ~60-line overlapping windows, snapping to blank lines or top-level declarations when nearby. */
export function chunkFile(path: string, text: string): Chunk[] {
  const lines = text.split(/\r?\n/);
  const out: Chunk[] = [];
  for (let s = 0; s < lines.length; ) {
    let e = Math.min(lines.length, s + LINES);
    if (e < lines.length) {
      const floor = Math.max(s + OVERLAP + 1, e - 15);
      for (let k = e; k >= floor; k--) {
        if (!lines[k - 1]!.trim() || DECL.test(lines[k]!)) {
          e = k;
          break;
        }
      }
    }
    const body = lines.slice(s, e).join('\n');
    if (body.trim()) out.push({ path, start: s + 1, end: e, text: body });
    if (e >= lines.length) break;
    s = Math.max(s + 1, e - OVERLAP);
  }
  return out;
}

const docCache = new WeakMap<Chunk, { len: number; tf: Map<string, number> }>();

function docStats(c: Chunk) {
  let hit = docCache.get(c);
  if (!hit) {
    const toks = tokens(`${c.path} ${c.text}`);
    const tf = new Map<string, number>();
    for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
    hit = { len: toks.length, tf };
    docCache.set(c, hit);
  }
  return hit;
}

/** BM25 scores of `query` against each chunk (path words count as chunk text). */
export function bm25(query: string, chunks: readonly Chunk[], k1 = 1.2, b = 0.75): number[] {
  const q = [...new Set(tokens(query))];
  if (!q.length || !chunks.length) return chunks.map(() => 0);

  const docs = chunks.map(docStats);
  let totalLen = 0;
  for (const d of docs) totalLen += d.len;
  const avg = totalLen / docs.length || 1;

  const idf = new Map<string, number>();
  for (const t of q) {
    let df = 0;
    for (const d of docs) if (d.tf.has(t)) df++;
    idf.set(t, Math.log(1 + (docs.length - df + 0.5) / (df + 0.5)));
  }

  return docs.map((d) => {
    let score = 0;
    const norm = k1 * (1 - b + (b * d.len) / avg);
    for (const t of q) {
      const f = d.tf.get(t);
      if (!f) continue;
      score += idf.get(t)! * ((f * (k1 + 1)) / (f + norm));
    }
    return score;
  });
}

const dot = (a: readonly number[], b: readonly number[]) => {
  const len = Math.min(a.length, b.length);
  let s = 0;
  for (let i = 0; i < len; i++) s += a[i]! * b[i]!;
  return s;
};

const unit = (v: readonly number[]) => {
  const n = Math.sqrt(dot(v, v)) || 1;
  return v.map((x) => x / n);
};

/** Ranks chunks: keywords alone, or 0.7 meaning + 0.3 keywords when vectors exist, suppressing overlapping same-file windows. */
export function rank(query: string, chunks: readonly Chunk[], qv: readonly number[] | null, limit = 20): SearchHit[] {
  if (!chunks.length || limit <= 0) return [];
  const lex = bm25(query, chunks);
  let top = 0;
  for (let i = 0; i < lex.length; i++) if (lex[i]! > top) top = lex[i]!;
  const lexDenom = top + 3; // Dampens weak single-token spikes and avoids divide-by-zero

  const scored: { c: Chunk; score: number }[] = [];
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i]!;
    const kw = top > 0 ? lex[i]! / lexDenom : 0;
    let score: number;
    if (qv && c.v) {
      // Subtract a small cosine floor so weakly related vectors don't surface when lex is 0
      const sem = Math.max(0, (dot(qv, c.v) - 0.15) / 0.85);
      score = 0.7 * sem + 0.3 * kw;
    } else {
      score = kw;
    }
    if (score > 0) scored.push({ c, score });
  }

  scored.sort((a, b) => b.score - a.score);

  const picked: SearchHit[] = [];
  for (const { c, score } of scored) {
    if (picked.length >= limit) break;
    const overlaps = picked.some(
      (p) => p.path === c.path && c.start <= p.end && c.end >= p.start,
    );
    if (!overlaps) {
      picked.push({
        path: c.path,
        start: c.start,
        end: c.end,
        text: c.text,
        score: Math.round(score * 1000) / 1000,
      });
    }
  }
  return picked;
}

// Omit line number so inserting lines above a chunk doesn't invalidate its semantic vector
const embedInput = (c: Chunk) => `${c.path}\n${c.text}`.slice(0, 2000);

async function fetchWithRetry(url: string, init: RequestInit, label: string, retries = 2): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(EMBED_TIMEOUT_MS) });
    if (res.ok) return res;
    if (attempt < retries && (res.status === 429 || res.status >= 500)) {
      const retryAfter = Number(res.headers.get('retry-after'));
      const delayMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 500 * 2 ** attempt;
      await new Promise((r) => setTimeout(r, Math.min(delayMs, 10_000)));
      continue;
    }
    throw new Error(`${label} failed (${res.status}).`);
  }
}

export const ollamaEmbedder = (model: string, base = 'http://127.0.0.1:11434'): Embedder => ({
  id: `ollama:${model}`,
  embed: async (texts) => {
    if (!texts.length) return [];
    const res = await fetchWithRetry(
      `${base}/api/embed`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, input: texts, truncate: true }),
      },
      'Ollama embed',
    );
    return ((await res.json()) as { embeddings: number[][] }).embeddings.map(unit);
  },
});

export const openaiEmbedder = (key: string, model = 'text-embedding-3-small'): Embedder => ({
  id: `openai:${model}`,
  embed: async (texts) => {
    if (!texts.length) return [];
    const res = await fetchWithRetry(
      'https://api.openai.com/v1/embeddings',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify({ model, input: texts }),
      },
      'OpenAI embeddings',
    );
    const { data } = (await res.json()) as { data: { index: number; embedding: number[] }[] };
    return data
      .slice()
      .sort((a, b) => a.index - b.index)
      .map((d) => unit(d.embedding));
  },
});

/** Installed Ollama models that can embed, by declared capability or name. */
export async function ollamaEmbedModels(base = 'http://127.0.0.1:11434'): Promise<string[]> {
  try {
    const res = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return [];
    const { models } = (await res.json()) as { models?: { name: string; capabilities?: string[] }[] };
    return (models ?? [])
      .filter((m) => m.capabilities?.includes('embedding') || /embed|minilm|bge|e5-/i.test(m.name))
      .map((m) => m.name);
  } catch {
    return [];
  }
}

function canonicalRoot(root: string): string {
  try {
    return realpathSync(root);
  } catch {
    return resolve(root);
  }
}

const storeFile = (stateDir: string, root: string) =>
  join(stateDir, 'semantic', `${createHash('sha1').update(canonicalRoot(root)).digest('hex').slice(0, 16)}.json`);

const memo = new Map<string, { mtimeMs: number; stored: Stored }>();

function load(stateDir: string, root: string): Stored | null {
  const f = storeFile(stateDir, root);
  let st;
  try {
    st = statSync(f);
  } catch {
    memo.delete(f);
    return null;
  }
  const hit = memo.get(f);
  if (hit && hit.mtimeMs === st.mtimeMs) return hit.stored;
  try {
    const stored = JSON.parse(readFileSync(f, 'utf8')) as Stored;
    memo.set(f, { mtimeMs: st.mtimeMs, stored });
    return stored;
  } catch {
    return null;
  }
}

const pathDepth = (p: string) => {
  let n = 0;
  for (let i = 0; i < p.length; i++) if (p.charCodeAt(i) === 47) n++;
  return n;
};

export function indexStatus(stateDir: string, root: string) {
  const s = load(stateDir, root);
  if (!s) return { built: false as const };
  const chunks = Object.values(s.files).reduce((n, f) => n + f.chunks.length, 0);
  return { built: true as const, model: s.model, files: Object.keys(s.files).length, chunks };
}

/** (Re)builds the project's index; unchanged files and unchanged chunks keep their vectors when the model matches. */
export async function buildIndex(
  stateDir: string,
  root: string,
  embedder: Embedder | null,
  onProgress?: (done: number, total: number) => void,
) {
  const listed = await git(root, ['ls-files', '-co', '--exclude-standard', '-z']);
  if (listed.code !== 0) throw new Error('Not a git repository.');

  // Sort shallower paths first so MAX_FILES doesn't starve top-level src/ behind deep early-alphabet dirs
  const paths = listed.out
    .split('\0')
    .filter((p) => p && !SKIP.test(p))
    .sort((a, b) => pathDepth(a) - pathDepth(b) || a.localeCompare(b))
    .slice(0, MAX_FILES);

  const prev = load(stateDir, root);
  const reuse = prev && prev.model === (embedder?.id ?? null) ? prev.files : {};
  const files: Stored['files'] = {};
  const fresh: Chunk[] = [];

  for (const p of paths) {
    const full = join(root, p);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (!st.isFile() || st.size > MAX_FILE) continue;
    const sig = `${st.size}:${st.mtimeMs}`;
    const prevFile = reuse[p];

    if (prevFile?.sig === sig) {
      files[p] = prevFile;
      continue;
    }

    let buf;
    try {
      buf = readFileSync(full);
    } catch {
      continue;
    }
    if (buf.subarray(0, 8000).includes(0)) continue;

    const chunks = chunkFile(p, buf.toString('utf8'));

    // Reuse chunk vectors whose exact text didn't change (e.g. edits elsewhere in file or mtime-only branch switches)
    if (embedder) {
      const oldVecs = new Map<string, number[]>();
      if (prevFile) {
        for (const c of prevFile.chunks) if (c.v) oldVecs.set(c.text, c.v);
      }
      for (const c of chunks) {
        const v = oldVecs.get(c.text);
        if (v) c.v = v;
        else fresh.push(c);
      }
    }

    files[p] = { sig, chunks };
  }

  if (embedder && fresh.length > 0) {
    for (let i = 0; i < fresh.length; i += BATCH_SIZE) {
      const batch = fresh.slice(i, i + BATCH_SIZE);
      const vs = await embedder.embed(batch.map(embedInput));
      batch.forEach((c, j) => {
        const vec = vs[j];
        if (vec) c.v = vec.map((x) => Math.round(x * 1e4) / 1e4);
      });
      onProgress?.(Math.min(i + BATCH_SIZE, fresh.length), fresh.length);
    }
  } else if (embedder) {
    onProgress?.(0, 0);
  }

  const stored: Stored = { model: embedder?.id ?? null, files };
  const dir = join(stateDir, 'semantic');
  const f = storeFile(stateDir, root);
  const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;

  mkdirSync(dir, { recursive: true });
  try {
    writeFileSync(tmp, JSON.stringify(stored), { mode: 0o600 });
    renameSync(tmp, f);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }

  try {
    memo.set(f, { mtimeMs: statSync(f).mtimeMs, stored });
  } catch {
    memo.delete(f);
  }

  return { ...indexStatus(stateDir, root), embedded: fresh.length };
}

/**
 * Searches the project. Without an index built from embeddings, a keyword index is made (or brought up to date) first:
 * that happens on this Mac and costs nothing. Null when the folder cannot be indexed.
 */
export async function searchIndex(
  stateDir: string,
  root: string,
  query: string,
  embedder: Embedder | null,
  limit = 20,
): Promise<SearchHit[] | null> {
  // ponytail: lists and stats every file on each search; watch the folder instead if that gets slow on huge projects.
  if (!load(stateDir, root)?.model) await buildIndex(stateDir, root, null).catch(() => undefined);
  const s = load(stateDir, root);
  if (!s) return null;
  const trimmed = query.trim();
  if (!trimmed || limit <= 0) return [];

  const chunks = Object.values(s.files).flatMap((f) => f.chunks);
  if (!chunks.length) return [];

  const qv = embedder && s.model === embedder.id ? ((await embedder.embed([trimmed]))[0] ?? null) : null;
  return rank(trimmed, chunks, qv, limit);
}
