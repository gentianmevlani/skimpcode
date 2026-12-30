/**
 * Project rules and memory for agent turns.
 * Each lane already reads its own instructions file (Claude Code: CLAUDE.md, Codex: AGENTS.md,
 * Antigravity CLI (agy): GEMINI.md); this adds the ones it does not, plus Cursor rules and the project's
 * memory (.skimpcode/memory.md, written from the composer with `# note`), so every lane sees the same context.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { claudeSettingSources } from '../shared/lifecycle-hooks.mjs';
import { formatScopedRulesBlock, loadRepositoryRules, matchScopedRules } from '../shared/scoped-rules.mjs';

export type Lane = 'claude' | 'codex' | 'gemini' | 'hosted';

const NATIVE: Record<Lane, readonly string[]> = {
  claude: ['CLAUDE.md'],
  codex: ['AGENTS.md'],
  gemini: ['GEMINI.md'],
  hosted: [],
};
const RULE_FILES = ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', '.cursorrules'];
export const MEMORY_FILE = '.skimpcode/memory.md';
const CAP = 20_000;

const read = (file: string): string => { try { return readFileSync(file, 'utf8').trim(); } catch { return ''; } };

/** Cursor's .cursor/rules/*.mdc that apply to every request (frontmatter `alwaysApply: true`), body only. */
export function cursorRules(root: string): { name: string; body: string }[] {
  const dir = join(root, '.cursor', 'rules');
  let names: string[] = [];
  try { names = readdirSync(dir).filter((n) => /\.mdc?$/.test(n)).sort(); } catch { return []; }
  return names.flatMap((name) => {
    const text = read(join(dir, name));
    const fm = text.match(/^---\n([\s\S]*?)\n---\n?/);
    if (fm && !/^alwaysApply:\s*true\s*$/m.test(fm[1]!)) return [];
    const body = (fm ? text.slice(fm[0].length) : text).trim();
    return body ? [{ name: `.cursor/rules/${name}`, body }] : [];
  });
}

export function readMemory(root: string): string { return read(join(root, MEMORY_FILE)); }

/** Appends one bullet to the project memory and returns the new file text. */
export function addMemory(root: string, note: unknown): string {
  const text = typeof note === 'string' ? note.replace(/\s+/g, ' ').trim() : '';
  if (!text) throw new Error('Write something to remember.');
  if (text.length > 1000) throw new Error('Keep a memory under 1000 characters.');
  const file = join(root, MEMORY_FILE);
  mkdirSync(join(root, '.skimpcode'), { recursive: true });
  const prev = existsSync(file) ? readFileSync(file, 'utf8') : '# Project memory\n\nNotes the agent keeps across conversations. Edit freely.\n\n';
  const next = `${prev.replace(/\n*$/, '\n')}- ${text}\n`;
  writeFileSync(file, next);
  return next;
}

export function writeMemory(root: string, text: unknown): void {
  if (typeof text !== 'string' || text.length > CAP) throw new Error('Memory must be text under 20,000 characters.');
  mkdirSync(join(root, '.skimpcode'), { recursive: true });
  writeFileSync(join(root, MEMORY_FILE), text.endsWith('\n') ? text : `${text}\n`);
}

/** Formats path-scoped rules (`.skimpcode/rules`, `.claude/rules`, `.cursor/rules`) matching `touchedFiles`. */
export function scopedRulesContext(root: string, touchedFiles: readonly string[]): string {
  if (!touchedFiles.length) return '';
  return formatScopedRulesBlock(matchScopedRules(root, touchedFiles, { includeAlways: false }));
}

/** The block to add to a lane's system prompt, or '' when the project has nothing the lane would miss. */
export function projectContext(root: string, lane: Lane, touchedFiles: readonly string[] = []): string {
  const parts: string[] = [];
  // Claude Code reads its own files only from a repository whose settings the user allowed.
  const native = lane !== 'claude' || claudeSettingSources(root) ? NATIVE[lane] : [];
  for (const name of RULE_FILES) {
    if (native.includes(name)) continue;
    const body = read(join(root, name));
    if (body) parts.push(`<rules file="${name}">\n${body}\n</rules>`);
  }
  const seen = new Set<string>();
  for (const r of loadRepositoryRules(root)) {
    if (!r.alwaysApply) continue;
    // Claude Code natively reads `.claude/rules/*.md`.
    if (lane === 'claude' && native.length && r.file.startsWith('.claude/rules/')) continue;
    seen.add(r.file);
    parts.push(`<rules file="${r.file}">\n${r.body}\n</rules>`);
  }
  if (touchedFiles.length > 0) {
    const scoped = matchScopedRules(root, touchedFiles, { includeAlways: false }).filter((r) => !seen.has(r.file));
    const block = formatScopedRulesBlock(scoped);
    if (block) parts.push(block);
  }
  const memory = readMemory(root);
  if (memory) parts.push(`<memory file="${MEMORY_FILE}">\n${memory}\n</memory>`);
  if (!parts.length) return '';
  const block = `Project instructions. Follow them; the user's request wins where they conflict.\n\n${parts.join('\n\n')}`;
  return block.length > CAP ? `${block.slice(0, CAP)}\n…(truncated)` : block;
}

/** What a Claude Code run that works on its own gets from the project: its settings, once allowed, and the block above. */
export function claudeProjectArgs(root: string): string[] {
  const context = projectContext(root, 'claude');
  return ['--setting-sources', claudeSettingSources(root), ...(context ? ['--append-system-prompt', context] : [])];
}
