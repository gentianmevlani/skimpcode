/**
 * Where Night Shift's ideas come from: what you told Claude Code and Codex you would do later, open items in your
 * notes, TODO comments and the GitHub issues you opened. Everything is read on this Mac; secrets and addresses are
 * removed before any snippet reaches the agent that picks the night's work.
 */
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';
import { git } from './workspace-repo.js';
import { ghBinary, run as exec } from './pr-flow.js';
import type { NightIdea } from '../shared/night-shift.js';

export interface Snippet {
  readonly text: string;
  readonly source: string;
  readonly at: number;
  readonly weight: number;
  readonly repo?: string;
}

const DAY = 86_400_000;
const NOTE_FILES = ['TODO.md', 'IDEAS.md', 'ROADMAP.md', 'BACKLOG.md', 'NOTES.md', 'PLAN.md', '.skimpcode/memory.md'];
const TEMP_PATH = /^\/(?:private\/)?(?:tmp|var\/folders)\/|\/\.claude\/worktrees\/|\/\.islx-commercial\//;
/** A prompt is an idea when it puts something off; most other prompts were simply done at the time. */
const LATER = /\b(?:later|someday|eventually|next time|not now|for now skip|v2|idea|todo|would be (?:nice|cool|great)|we should|i should|i want to (?:build|make)|look into|remind me)\b/i;

const SECRETS: readonly (readonly [RegExp, string])[] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[redacted]'],
  [/\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{12,}|\bgh[pousr]_[A-Za-z0-9]{16,}|\bgithub_pat_\w{16,}|\bglpat-[\w-]{16,}|\bnpm_[A-Za-z0-9]{20,}|\bAIza[\w-]{20,}|\bAKIA[0-9A-Z]{16}|\bxox[abprs]-[\w-]{10,}|\beyJ[\w-]{10,}\.[\w-]{10,}[\w.-]*/g, '[redacted]'],
  // Any other maker's key: a long run that mixes letters and digits. A commit id, 40 of 0-9a-f, is the one such run worth keeping.
  [/(?<![A-Za-z0-9])(?![0-9a-f]{40}(?![A-Za-z0-9]))(?=[A-Za-z]*\d)(?=\d*[A-Za-z])[A-Za-z0-9]{24,}/g, '[redacted]'],
  [/\b(Bearer\s+)[\w.~+/-]{12,}=*/gi, '$1[redacted]'],
  [/(:\/\/[^/\s:@]*:)[^/\s@]+@/g, '$1[redacted]@'],
  [/\b([\w-]*(?:password|passwd|secret|token|api[_-]?key|access[_-]?key)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|\S+)/gi, '$1[redacted]'],
  [/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b/gi, '[redacted]'],
];
export const redact = (text: string): string => SECRETS.reduce((t, [re, to]) => t.replace(re, to), text);

const read = (file: string, max = 2_000_000): string => {
  try {
    if (statSync(file).size > max * 20) return '';
    const text = readFileSync(file, 'utf8');
    return text.length > max ? text.slice(-max) : text;
  } catch { return ''; }
};
const mtime = (file: string) => { try { return statSync(file).mtimeMs; } catch { return 0; } };

function history(file: string, source: string, row: (r: any) => { text?: unknown; at?: unknown; project?: unknown }): Snippet[] {
  const out: Snippet[] = [];
  for (const line of read(file).split('\n')) {
    try {
      const r = row(JSON.parse(line));
      const text = String(r.text ?? '').replace(/\s+/g, ' ').trim();
      const at = Number(r.at) < 1e12 ? Number(r.at) * 1000 : Number(r.at);
      const project = typeof r.project === 'string' ? r.project : '';
      if (text.length < 24 || text.length > 900 || /^[/#<]/.test(text) || TEMP_PATH.test(project) || !LATER.test(text)) continue;
      out.push({ text, source, at, weight: 2, ...(project ? { repo: project } : {}) });
    } catch { /* a blank or half-written line */ }
  }
  return out;
}
export const claudeHistory = (home: string) =>
  history(join(home, '.claude', 'history.jsonl'), 'Claude Code sessions', (r) => ({ text: r.display, at: r.timestamp, project: r.project }));
export const codexHistory = (home: string) =>
  history(join(home, '.codex', 'history.jsonl'), 'Codex sessions', (r) => ({ text: r.text, at: r.ts }));

/** Open checkboxes, `Idea:`/`TODO:` lines, and lists under headings such as "Next steps". */
export function notesIn(markdown: string): string[] {
  const out: string[] = [];
  let listed = false;
  let fenced = false;
  for (const raw of markdown.split('\n')) {
    const line = raw.trim();
    if (/^(?:```|~~~)/.test(line)) { fenced = !fenced; continue; }
    if (fenced) continue;
    const heading = /^#{1,6}\s+(.+)/.exec(line);
    if (heading) { listed = /\b(?:ideas?|next(?: steps?)?|to-?dos?|backlog|later|someday|roadmap|planned)\b/i.test(heading[1]!); continue; }
    if (/^[-*+]\s+\[[xX]\]/.test(line)) continue;
    const item = /^[-*+]\s+\[ \]\s+(.+)/.exec(line)?.[1]
      ?? /^(?:[-*+]\s+)?(?:idea|todo|next)\s*:\s*(.+)/i.exec(line)?.[1]
      ?? (listed ? /^(?:[-*+]|\d+[.)])\s+(.+)/.exec(line)?.[1] : undefined);
    if (item && item.length >= 12) out.push(item.slice(0, 400));
  }
  return out;
}

const noteSnippets = (file: string, repo?: string): Snippet[] =>
  notesIn(read(file, 256_000)).map((text) => ({ text, source: basename(file), at: mtime(file), weight: 3, ...(repo ? { repo } : {}) }));

function markdownUnder(dir: string, since: number, budget = { files: 2000 }, depth = 0): string[] {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  return entries.flatMap((e) => {
    if (e.name.startsWith('.') || /^archives?$/i.test(e.name) || e.name === 'node_modules' || budget.files <= 0) return [];
    const path = join(dir, e.name);
    if (e.isDirectory()) return depth < 6 ? markdownUnder(path, since, budget, depth + 1) : [];
    if (!e.isFile() || !e.name.endsWith('.md')) return [];
    budget.files--;
    return mtime(path) >= since ? [path] : [];
  });
}

/** Vendored and generated files, at any depth. Script under `wasm/` is what a compiler wrote to load the binary next to it. */
const NOT_YOURS = [
  '**/node_modules/**', '**/dist/**', '**/third_party/**', '**/third-party/**', '**/generated/**', '**/__generated__/**',
  '**/*.generated.*', '**/*.bundle.*', '**/wasm/**/*.js', '**/wasm/**/*.mjs',
].map((glob) => `:(exclude,glob)${glob}`);
const GENERATED = /@generated\b|\bdo not edit\b/i;
/** The marker has to open the comment; further in, it is prose about markers, a string or an object key. */
const TODO_COMMENT = /(?:^\s*(?:\*+|;+|%+)|(?:^|[^'"`\\:\w])(?:\/\/+!?|\/\*+|#+|<!--|--))\s*(?:TODO|FIXME)(?:\([^)]*\))?:\s*(.{12,300})/;
const MINIFIED_LINE = 500;
const TODOS_PER_FILE = 3;
const TODOS_PER_REPO = 40;

/** The TODO comments in `git grep -n` output that are yours, a few per file so that no file crowds out the rest. */
function todosIn(root: string, grep: string): string[] {
  const out: string[] = [];
  const taken = new Map<string, number>();
  for (const line of grep.split('\n')) {
    if (out.length >= TODOS_PER_REPO) break;
    const [, file, at, code] = /^([^:]+):(\d+):(.*)/.exec(line) ?? [];
    if (!file || !code || code.length > MINIFIED_LINE) continue;
    const text = TODO_COMMENT.exec(code)?.[1];
    if (!text) continue;
    // A generated file counts as full from the start. `read` keeps the end of a long file, so allow enough to see its top.
    const count = taken.get(file) ?? (GENERATED.test(read(join(root, file), 50_000_000).split('\n', 5).join('\n')) ? TODOS_PER_FILE : 0);
    taken.set(file, Math.min(count + 1, TODOS_PER_FILE));
    if (count < TODOS_PER_FILE) out.push(`${text.trim()} (${file}:${at})`);
  }
  return out;
}

async function repoSnippets(root: string, since: number, issues: boolean): Promise<Snippet[]> {
  const out = NOTE_FILES.flatMap((f) => noteSnippets(join(root, f), root));
  const last = Number((await git(root, ['log', '-1', '--format=%ct'])).out.trim()) * 1000;
  if (!last || last < since) return out;
  // Tracked files only, so dependencies and build output never count as your TODOs.
  const todos = await git(root, ['grep', '-nIE', '(TODO|FIXME)(\\([^)]*\\))?:', '--', '.', ':!*.md', ':!*.lock', ':!*vendor*', ':!*.min.*', ...NOT_YOURS]);
  for (const text of todosIn(root, todos.out)) out.push({ text, source: 'TODO comments', at: last, weight: 1, repo: root });
  const gh = issues ? ghBinary() : null;
  if (gh) {
    try {
      // Only issues you opened: anyone can write an issue that is assigned to you.
      const list = JSON.parse(await exec(gh, ['issue', 'list', '--author', '@me', '--state', 'open', '--limit', '20', '--json', 'number,title,updatedAt'], root)) as { number: number; title: string; updatedAt: string }[];
      for (const i of list) out.push({ text: `${i.title} (#${i.number})`, source: 'GitHub issues', at: Date.parse(i.updatedAt), weight: 3, repo: root });
    } catch { /* no remote, or gh is not signed in */ }
  }
  return out;
}

const words = (s: string) => new Set((s.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter((w) => !/^(?:the|and|for|with|that|this|from|should|later|todo|idea)$/.test(w)));
export function alike(a: string, b: string): boolean {
  const x = words(a);
  const y = words(b);
  if (!x.size || !y.size) return false;
  const both = [...x].filter((w) => y.has(w)).length;
  return both / (x.size + y.size - both) >= 0.6;
}

export const ideaId = (text: string) => createHash('sha256').update([...words(text)].sort().join(' ')).digest('hex').slice(0, 12);

/** Merges repeats, drops what was finished or skipped, and puts what came up often and recently first. */
export function rankIdeas(snippets: readonly Snippet[], opts: { readonly done?: readonly string[]; readonly skipped?: readonly string[]; readonly now?: number; readonly limit?: number } = {}): NightIdea[] {
  const now = opts.now ?? Date.now();
  // ponytail: compares every pair; fine for the few hundred snippets a few weeks of notes make.
  const groups: { text: string; sources: Set<string>; mentions: number; last: number; score: number; repo?: string }[] = [];
  for (const s of snippets) {
    const text = redact(s.text).slice(0, 500);
    const score = s.weight * 0.5 ** (Math.max(0, now - s.at) / (10 * DAY));
    const same = groups.find((g) => alike(g.text, text));
    if (same) {
      same.sources.add(s.source);
      same.mentions++;
      same.last = Math.max(same.last, s.at);
      same.score += score;
      same.repo ??= s.repo;
    } else groups.push({ text, sources: new Set([s.source]), mentions: 1, last: s.at, score, repo: s.repo });
  }
  return groups
    .map((g) => ({ ...g, id: ideaId(g.text) }))
    .filter((g) => !opts.skipped?.includes(g.id) && !opts.done?.some((d) => alike(d, g.text)))
    .sort((a, b) => b.score - a.score)
    .slice(0, opts.limit ?? 40)
    .map((g) => ({ id: g.id, text: g.text, sources: [...g.sources], mentions: g.mentions, lastSeen: new Date(g.last).toISOString(), ...(g.repo ? { repo: g.repo } : {}) }));
}

export interface MineOptions {
  readonly home: string;
  /** Projects to read even if no session mentions them. */
  readonly roots: readonly string[];
  readonly notesDirs: readonly string[];
  readonly days?: number;
  readonly issues?: boolean;
  readonly now?: number;
}

export async function mineIdeas(opts: MineOptions): Promise<Snippet[]> {
  const since = (opts.now ?? Date.now()) - (opts.days ?? 21) * DAY;
  const sessions = [...claudeHistory(opts.home), ...codexHistory(opts.home)].filter((s) => s.at >= since);
  // A session's folder counts as a project only when it is the top of a git checkout.
  const roots = new Set<string>();
  for (const dir of [...opts.roots, ...sessions.map((s) => s.repo ?? '')]) {
    if (!dir || roots.size >= 8 || !existsSync(join(dir, '.git'))) continue;
    try { roots.add(realpathSync(dir)); } catch { /* gone */ }
  }
  const perRepo = await Promise.all([...roots].map((r) => repoSnippets(r, since, opts.issues ?? true).catch(() => [])));
  const notes = opts.notesDirs.flatMap((d) => markdownUnder(d, since).flatMap((f) => noteSnippets(f)));
  return [...sessions.map((s) => (s.repo && !existsSync(join(s.repo, '.git')) ? { ...s, repo: undefined } : s)), ...perRepo.flat(), ...notes];
}
