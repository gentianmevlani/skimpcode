import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import { join, relative } from 'node:path';

export interface SlashCommand {
  /** What follows the slash, e.g. `review` or `frontend:test` for a file in a subfolder. */
  readonly name: string;
  readonly description: string;
  readonly argumentHint: string;
  readonly body: string;
  readonly source: 'project' | 'user';
}

const MAX_FILES = 200;
const MAX_BYTES = 64_000;

function frontmatter(text: string): { meta: Record<string, string>; body: string } {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { meta: {}, body: text };
  const meta: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    if (kv) meta[kv[1]!.toLowerCase()] = kv[2]!.replace(/^["']|["']$/g, '').trim();
  }
  return { meta, body: text.slice(m[0].length) };
}

function walk(dir: string, out: string[], depth = 0): void {
  if (depth > 3 || out.length >= MAX_FILES) return;
  let entries: string[];
  try { entries = readdirSync(dir); } catch { return; }
  for (const name of entries.sort()) {
    if (name.startsWith('.')) continue;
    const full = join(dir, name);
    let st;
    try { st = statSync(full); } catch { continue; }
    if (st.isDirectory()) walk(full, out, depth + 1);
    else if (name.endsWith('.md') && st.size <= MAX_BYTES) out.push(full);
  }
}

/**
 * Prompt files the user keeps for themselves, in the folders Claude Code reads plus SkimpCode's own:
 * `<project>/.claude/commands`, `<project>/.skimpcode/commands`, then `~/.claude/commands`. The first
 * file with a name wins, so a project command overrides a personal one of the same name.
 */
export function listSlashCommands(projectRoot: string | null, home = os.homedir()): SlashCommand[] {
  const dirs: Array<readonly [string, SlashCommand['source']]> = [
    ...(projectRoot ? [[join(projectRoot, '.claude/commands'), 'project'] as const, [join(projectRoot, '.skimpcode/commands'), 'project'] as const] : []),
    [join(home, '.claude/commands'), 'user'] as const,
  ];
  const seen = new Map<string, SlashCommand>();
  for (const [dir, source] of dirs) {
    if (!existsSync(dir)) continue;
    const files: string[] = [];
    walk(dir, files);
    for (const file of files) {
      const name = relative(dir, file).replace(/\.md$/, '').split(/[\\/]/).join(':').toLowerCase();
      if (!/^[a-z0-9][a-z0-9_.:-]*$/.test(name) || seen.has(name)) continue;
      const { meta, body } = frontmatter(readFileSync(file, 'utf8'));
      const firstLine = body.split('\n').find(l => l.trim())?.replace(/^#+\s*/, '').trim() ?? '';
      seen.set(name, {
        name,
        description: (meta.description || firstLine || name).slice(0, 160),
        argumentHint: meta['argument-hint'] ?? '',
        body: body.trim(),
        source,
      });
    }
  }
  return [...seen.values()];
}

export { expandSlashCommand } from '../src/workspace-product/v4/slash-expand.js';
