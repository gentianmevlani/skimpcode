/* Counts what you asked Claude Code and Codex on this Mac, and how you work with them, for the public profile. Prompts and
 * replies are read here and only totals leave this file: the cache holds prompt ids, category bits, lengths, model, skill and project
 * names, never text.
 * Terminal sessions come from each tool's history.jsonl, which outlives its transcripts. App sessions are only in transcripts. */
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import { basename, dirname, join } from 'node:path';
import { type Agent, countHabits, type SessionUse, signs, signsIn, skillUseSchema, WINDOW_MS } from '../shared/builder.js';
import { type AgentActivity, type AgentHistory, areas, classify } from '../shared/engineering-profile.js';

const MINUTE_MS = 60_000;
/** [prompt id, category and sign bits, the minute it was sent, words]. Only transcripts have the last two. */
type Prompt = readonly [string, number, number?, number?];
/** What a transcript shows about how a session was worked: replies per model, skills used, and so on. */
interface Use { project: string; models: Record<string, number>; skills: string[]; planned: boolean; delegated: boolean }
/** One log file. A terminal history file holds many sessions, a transcript one. `v` is missing where only prompts were read. */
interface Entry extends Partial<Use> { readonly size: number; readonly mtime: number; readonly sessions: Record<string, Prompt[]>; readonly v?: 2 | 3 }
type Cache = Record<string, Entry>;
export type Row = Record<string, any>;
type Found = { session: string; id: string; text: string; picture?: boolean } | 'skip-file' | null;
/** The model and message being read, so a reply split over several rows counts once. */
type Reading = Use & { model?: string; message?: string };
export const newReading = (): Reading => ({ project: '', models: {}, skills: [], planned: false, delegated: false });
/** A transcript worth sampling for a review (builder-review.ts). `last` is when its last prompt was sent. */
export interface ReviewSource { readonly agent: Agent; readonly file: string; readonly project: string; readonly prompts: number; readonly last: number }

const TEMP = /^\/(?:private\/)?(?:tmp|var\/folders)\//;
const flags = [...areas, ...signs] as const;
const bits = (text: string, picture?: boolean) => { const hit = { ...classify(text), ...signsIn(own(text), picture) }; return flags.reduce((n, flag, i) => n | (hit[flag] ? 1 << i : 0), 0); };
/** Without what was pasted in: that is not how someone writes. */
const own = (text: string) => text.replace(/<pasted_content[\s\S]*?(?:<\/pasted_content[^>]*>|$)/g, '').replace(/```[\s\S]*?(?:```|$)/g, '').trim();
const wordsIn = (text: string) => own(text).split(/\s+/).filter(Boolean).length;
const hasPicture = (content: unknown) => Array.isArray(content) && content.some(part => part?.type === 'image' || part?.type === 'input_image');

const PLANNING = /(?:^|[:-])(?:brainstorm\w*|plans?|planning|specs?|prd)(?:$|-)/i;
const projectOf = (cwd: unknown) => basename(String(cwd ?? '').replace(/\/\.claude\/worktrees\/.*$/, ''));
const wrote = (use: Reading, model: unknown) => { if (typeof model === 'string' && model) use.models[model] = (use.models[model] ?? 0) + 1; };
function used(use: Reading, skill: unknown) {
  if (typeof skill !== 'string' || use.skills.includes(skill) || !skillUseSchema.shape.name.safeParse(skill).success) return;
  use.skills.push(skill);
}

/** What a person typed. The tools also log their own notices, commands and context as user messages, in tags. */
function typed(content: unknown): string {
  const parts = typeof content === 'string' ? [content]
    : Array.isArray(content) ? content.map(part => typeof part?.text === 'string' ? part.text as string : '') : [];
  return parts.map(part => part.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim())
    .filter(part => part && !/^(?:<(?!pasted_content)|# AGENTS\.md|\/|\[Request interrupted)/.test(part)).join('\n');
}

export const claudeHistoryRow = (row: Row): Found => TEMP.test(String(row.project)) || !row.sessionId ? null
  : { session: String(row.sessionId), id: String(row.timestamp), text: typed(row.display) };
export const codexHistoryRow = (row: Row): Found => !row.session_id ? null
  : { session: String(row.session_id), id: String(row.ts), text: typed(row.text) };

export function claudeTranscriptRow(row: Row, file: string, use: Reading): Found {
  if (row.type === 'assistant' && !row.isSidechain) {
    const { id, model, content } = row.message ?? {};
    if (id !== use.message && model !== '<synthetic>') wrote(use, model);
    use.message = String(id);
    for (const part of Array.isArray(content) ? content : []) {
      if (part?.type !== 'tool_use') continue;
      if (part.name === 'Skill') {
        used(use, part.input?.skill);
        if (PLANNING.test(String(part.input?.skill))) use.planned = true;
      } else if (part.name === 'ExitPlanMode') use.planned = true;
      else if (part.name === 'Agent' || part.name === 'Task') use.delegated = true;
    }
  }
  if (row.type !== 'user') return null;
  // Runs started by another program, SkimpCode included, are not sessions you had. SkimpCode counts its own threads.
  if (/^sdk/.test(String(row.entrypoint)) || TEMP.test(String(row.cwd))) return 'skip-file';
  use.project ||= projectOf(row.cwd);
  if (row.isMeta || row.isSidechain || row.isCompactSummary || (row.origin?.kind && row.origin.kind !== 'human')) return null;
  return { session: basename(file, '.jsonl'), id: String(row.uuid), text: typed(row.message?.content), picture: hasPicture(row.message?.content) };
}

export function codexTranscriptRow(row: Row, file: string, use: Reading): Found {
  const payload = row.payload ?? {};
  if (row.type === 'session_meta') {
    const own = payload.originator !== 'codex_exec' && payload.source !== 'exec' && typeof payload.source !== 'object';
    use.project ||= projectOf(payload.cwd);
    return own && !TEMP.test(String(payload.cwd)) ? null : 'skip-file';
  }
  if (row.type === 'turn_context') use.model = payload.model;
  // Codex does not log skill use. A command that opens a skill's file is the closest sign of it.
  if (payload.type === 'custom_tool_call' || payload.type === 'function_call') {
    for (const [, skill] of JSON.stringify(payload.input ?? payload.arguments ?? '').matchAll(/([\w.-]+)\/SKILL\.md/g)) used(use, skill);
  }
  if (payload.type === 'message' && payload.role === 'assistant' && use.model !== 'codex-auto-review') wrote(use, use.model);
  if (row.type !== 'response_item' || payload.type !== 'message' || payload.role !== 'user') return null;
  return { session: basename(file, '.jsonl').slice(-36), id: String(row.timestamp), text: typed(payload.content), picture: hasPicture(payload.content) };
}

/** Reads a log of any size in chunks and parses only the lines `wanted` picks, so gigabytes of tool output are never decoded.
 * `take` ends it early by returning false. Answers whether it got to the end. */
export async function readRows(file: string, wanted: (line: Buffer) => boolean, take: (row: Row) => boolean): Promise<boolean> {
  let rest: Buffer[] = [];
  const one = (line: Buffer): boolean => {
    if (!wanted(line)) return true;
    let row: Row;
    try { row = JSON.parse(line.toString('utf8')) as Row; } catch { return true; }
    return !row || typeof row !== 'object' || take(row);
  };
  for await (const chunk of createReadStream(file, { highWaterMark: 1 << 20 }) as AsyncIterable<Buffer>) {
    let from = 0;
    for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, from)) {
      const piece = chunk.subarray(from, end);
      from = end + 1;
      if (!one(rest.length ? Buffer.concat([...rest, piece]) : piece)) return false;
      rest = [];
    }
    if (from < chunk.length) rest.push(chunk.subarray(from));
  }
  return !rest.length || one(Buffer.concat(rest));
}

type Reader = (row: Row, file: string, use: Reading) => Found;
async function scan(file: string, wanted: (line: Buffer) => boolean, read: Reader, use: Reading): Promise<Entry['sessions']> {
  const sessions: Entry['sessions'] = {};
  const counts = await readRows(file, wanted, row => {
    let found: Found;
    try { found = read(row, file, use); } catch { return true; }
    if (found === 'skip-file') return false;
    if (found?.text) (sessions[found.session] ??= []).push([found.id, bits(found.text, found.picture), Math.floor(Date.parse(row.timestamp) / MINUTE_MS), wordsIn(found.text)]);
    return true;
  });
  return counts ? sessions : {};
}

const list = async (dir: string, recursive: boolean) => ((await readdir(dir, { recursive }).catch(() => [])) as string[])
  .filter(name => name.endsWith('.jsonl')).map(name => join(dir, name));

function totals(entries: readonly Entry[]): AgentActivity {
  const out: AgentActivity = { sessions: 0, turns: 0, testing: 0, debugging: 0, design: 0, refactoring: 0, building: 0 };
  // A forked session starts with a copy of its parent's prompts, and history and transcript can both hold a session.
  const seen = new Set<string>();
  const counted = new Set<string>();
  for (const entry of entries) {
    const before = new Set(counted);
    for (const [session, prompts] of Object.entries(entry.sessions)) {
      if (before.has(session)) continue;
      for (const [id, mask] of prompts) {
        if (seen.has(id)) continue;
        seen.add(id);
        counted.add(session);
        out.turns++;
        areas.forEach((area, i) => { if (mask & 1 << i) out[area]++; });
      }
    }
  }
  out.sessions = counted.size;
  return out;
}

/** Every transcript with a prompt of yours in the last 90 days, as one session. */
function recent(agent: Agent, files: readonly (readonly [string, Entry])[], now: number): { source: ReviewSource; use: SessionUse }[] {
  const from = (now - WINDOW_MS) / MINUTE_MS;
  const seen = new Set<string>();
  return files.flatMap(([file, entry]) => {
    if (!entry.v) return [];
    // ponytail: a fork that went on also brings the skills it was forked with. Rare enough to leave.
    const prompts = Object.values(entry.sessions).flat().filter(([id, , minute]) => (minute ?? 0) >= from && !seen.has(id) && seen.add(id));
    if (!prompts.length) return [];
    const wrote = Object.values(entry.models ?? {}).reduce((a, b) => a + b, 0);
    const asked = Object.values(entry.sessions).flat().length;
    const model = Object.entries(entry.models ?? {}).sort((a, b) => b[1] - a[1])[0]?.[0];
    return [{
      source: { agent, file, project: entry.project ?? '', prompts: prompts.length, last: Math.max(...prompts.map(([, , minute]) => minute!)) * MINUTE_MS },
      use: { agent, model, project: entry.project, ...(agent === 'claude' && { replies: wrote / asked }), skills: entry.skills ?? [], planned: Boolean(entry.planned), delegated: Boolean(entry.delegated),
        prompts: prompts.map(([, mask, minute, words]) => ({ minute: minute!, areas: areas.filter((_, i) => mask & 1 << i),
          ...(words !== undefined && { words, signs: signs.filter((_, i) => mask & 1 << areas.length + i) }) })) },
    }];
  });
}

type History = { readonly history: AgentHistory; readonly sources: ReviewSource[] };
export const readAgentSessions = async (...args: Parameters<typeof readHistory>): Promise<AgentHistory> => (await readHistory(...args)).history;

async function readHistory(cacheFile: string, home = os.homedir(), codexHome = process.env.CODEX_HOME || join(home, '.codex'), now = Date.now()): Promise<History> {
  let old: Cache = {};
  try { old = JSON.parse(readFileSync(cacheFile, 'utf8')) as Cache; } catch { /* first run */ }
  // Kept when a file goes away: Claude Code deletes old transcripts, and the sessions still happened.
  const cache: Cache = { ...old };
  let changed = false;
  const user = Buffer.from('"type":"user"');
  // Inside a prompt these quotes would be escaped, so this only matches real tool results.
  const tool = Buffer.from('"tool_use_id"');
  const meta = Buffer.from('"session_meta"');
  const role = Buffer.from('"role":"user"');
  const assistant = Buffer.from('"type":"assistant"');
  const answer = Buffer.from('"role":"assistant"');
  const skill = Buffer.from('/SKILL.md');
  const context = Buffer.from('"turn_context"');
  /** `replies` picks the lines that show how a session was worked. They are read only where they can still matter. */
  async function update(files: readonly string[], wanted: (line: Buffer) => boolean, read: Reader, replies?: (line: Buffer) => boolean) {
    for (const file of files) {
      try {
        const { size, mtimeMs: mtime } = await stat(file);
        const full = replies && mtime > now - WINDOW_MS;
        if (cache[file]?.size === size && cache[file].mtime === mtime && (!full || cache[file].v === 3)) continue;
        const reading = newReading();
        const sessions = await scan(file, full ? line => wanted(line) || replies(line) : wanted, read, reading);
        const { model: _, message: __, ...use } = reading;
        cache[file] = { size, mtime, sessions, ...(full && { v: 3 as const, ...use }) };
        changed = true;
      } catch { /* deleted or unreadable: keep what was counted before */ }
    }
  }
  const claudeHistory = join(home, '.claude', 'history.jsonl');
  const codexHistory = join(codexHome, 'history.jsonl');
  const projects = join(home, '.claude', 'projects');
  await update([claudeHistory], () => true, claudeHistoryRow);
  await update([codexHistory], () => true, codexHistoryRow);
  // One level down only: deeper files are subagents.
  const dirs = await readdir(projects).catch(() => [] as string[]);
  for (const dir of dirs) await update(await list(join(projects, dir), false), line => line.includes(user) && !line.includes(tool), claudeTranscriptRow, line => line.includes(assistant));
  for (const dir of ['sessions', 'archived_sessions']) {
    await update(await list(join(codexHome, dir), true), line => line.includes(role) || line.subarray(0, 200).includes(meta), codexTranscriptRow,
      line => line.includes(answer) || line.subarray(0, 200).includes(context) || line.includes(skill));
  }
  if (changed) {
    mkdirSync(dirname(cacheFile), { recursive: true });
    writeFileSync(cacheFile + '.tmp', JSON.stringify(cache), { mode: 0o600 });
    renameSync(cacheFile + '.tmp', cacheFile);
  }
  const under = (root: string, first: string) => [
    ...(cache[first] ? [[first, cache[first]] as const] : []),
    ...Object.keys(cache).filter(file => file !== first && file.startsWith(root + '/')).sort().map(file => [file, cache[file]!] as const),
  ];
  const claude = under(join(home, '.claude'), claudeHistory);
  const codex = under(codexHome, codexHistory);
  const sessions = [...recent('claude', claude, now), ...recent('codex', codex, now)];
  const only = (files: typeof claude) => totals(files.map(([, entry]) => entry));
  return {
    history: { claude: only(claude), codex: only(codex), builder: countHabits(sessions.map(s => s.use)) },
    sources: sessions.map(s => s.source).filter(s => existsSync(s.file)),
  };
}

const FRESH_MS = 10 * 60_000;
let last: { readonly at: number; readonly counts: Promise<History> } | undefined;
/** One scan at a time, reused for ten minutes. The first can take a while on a long history, later ones read changed files only. */
function fresh(stateDir: string): Promise<History> {
  if (!last || Date.now() - last.at > FRESH_MS) {
    const counts = readHistory(join(stateDir, 'agent-sessions.json'));
    last = { at: Date.now(), counts };
    counts.catch(() => { last = undefined; });
  }
  return last.counts;
}
export const agentSessions = async (stateDir: string): Promise<AgentHistory> => (await fresh(stateDir)).history;
export const reviewSources = async (stateDir: string): Promise<ReviewSource[]> => (await fresh(stateDir)).sources;
