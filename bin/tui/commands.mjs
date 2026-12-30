/**
 * The user's own `/name` commands: Markdown prompts in `.claude/commands`, `.skimpcode/commands` or `~/.claude/commands`.
 *
 * ponytail: a plain-JS port of electron/slash-commands.ts and v4/slash-expand.ts, which Node 20 cannot import and the
 * public CLI bundle does not include. tests/cli-app.test.ts fails when they disagree.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import { join, relative } from 'node:path';

const MAX_FILES = 200;
const MAX_BYTES = 64_000;

function frontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    if (kv) meta[kv[1].toLowerCase()] = kv[2].replace(/^["']|["']$/g, '').trim();
  }
  return { meta, body: text.slice(m[0].length) };
}

function walk(dir, out, depth = 0) {
  if (depth > 3 || out.length >= MAX_FILES) return out;
  let entries = [];
  try {
    entries = readdirSync(dir).sort();
  } catch {
    return out;
  }
  for (const name of entries) {
    if (name.startsWith('.')) continue;
    const full = join(dir, name);
    const st = statSync(full, { throwIfNoEntry: false });
    if (st?.isDirectory()) walk(full, out, depth + 1);
    else if (st && name.endsWith('.md') && st.size <= MAX_BYTES) out.push(full);
  }
  return out;
}

/** Project commands first, so they win over personal ones with the same name. */
export function listSlashCommands(cwd, home = os.homedir()) {
  const seen = new Map();
  for (const dir of [join(cwd, '.claude/commands'), join(cwd, '.skimpcode/commands'), join(home, '.claude/commands')]) {
    for (const file of walk(dir, [])) {
      const name = relative(dir, file).replace(/\.md$/, '').split(/[\\/]/).join(':').toLowerCase();
      if (!/^[a-z0-9][a-z0-9_.:-]*$/.test(name) || seen.has(name)) continue;
      let text;
      try {
        text = readFileSync(file, 'utf8');
      } catch {
        continue; // one unreadable file must not hide the rest
      }
      const { meta, body } = frontmatter(text);
      const firstLine = body.split('\n').find((l) => l.trim())?.replace(/^#+\s*/, '').trim() ?? '';
      seen.set(name, { name, description: (meta.description || firstLine || name).slice(0, 160), body: body.trim() });
    }
  }
  return [...seen.values()];
}

/** `/name rest` as that command's prompt, or null when it is not one. `$ARGUMENTS` takes the rest, `$1` to `$9` its words. */
export function expandSlashCommand(prompt, commands) {
  const m = prompt.trim().match(/^\/([a-z0-9][a-z0-9_.:-]*)(?:\s+([\s\S]*))?$/i);
  const cmd = m && commands.find((c) => c.body && c.name === m[1].toLowerCase());
  if (!cmd) return null;
  const args = (m[2] ?? '').trim();
  const words = args ? args.split(/\s+/) : [];
  const usesArgs = /\$ARGUMENTS|\$[1-9]/.test(cmd.body);
  const out = cmd.body.replace(/\$ARGUMENTS/g, () => args).replace(/\$([1-9])/g, (_, n) => words[Number(n) - 1] ?? '');
  return usesArgs || !args ? out : `${out}\n\n${args}`;
}
