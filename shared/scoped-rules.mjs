/**
 * Path-scoped repository rules (`.skimpcode/rules/`, `.claude/rules/`, `.cursor/rules/`).
 *
 * Rules with YAML frontmatter `paths:` / `globs:` only match when one of the active
 * workspace-relative files satisfies a glob, keeping agent prompts lean and relevant.
 */
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const RULE_DIRS = Object.freeze([
  '.skimpcode/rules',
  '.claude/rules',
  '.cursor/rules',
]);

const MAX_RULE_FILE_BYTES = 32_000;
const MAX_RULE_FILES = 128;
const MAX_GLOB_LENGTH = 200;

function isDataless(st) {
  return Boolean(st) && st.size > 0 && st.blocks === 0;
}

function normalizeRel(file) {
  return String(file || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '');
}

function parseListValue(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    return trimmed
      .slice(1, -1)
      .split(',')
      .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
      .filter(Boolean);
  }
  return trimmed
    .split(',')
    .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
    .filter(Boolean);
}

/**
 * Parses lightweight YAML frontmatter (`paths`, `globs`, `alwaysApply`, `description`).
 */
export function parseRuleFrontmatter(text) {
  const normalized = String(text || '').replace(/\r\n/g, '\n');
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!match) {
    return { paths: [], alwaysApply: false, description: '', body: normalized.trim() };
  }
  const fm = match[1];
  const body = normalized.slice(match[0].length).trim();
  const paths = [];
  let alwaysApply = false;
  let description = '';
  let activeListKey = null;

  for (const rawLine of fm.split('\n')) {
    const line = rawLine.trimEnd();
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (activeListKey && /^\s*-\s+/.test(line)) {
      const item = line.replace(/^\s*-\s+/, '').trim().replace(/^['"]|['"]$/g, '');
      if (item) paths.push(item);
      continue;
    }
    activeListKey = null;
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    const [, key, val] = kv;
    if (key === 'paths' || key === 'globs') {
      if (!val.trim()) {
        activeListKey = key;
      } else {
        paths.push(...parseListValue(val));
      }
    } else if (key === 'alwaysApply') {
      alwaysApply = val.trim().toLowerCase() === 'true';
    } else if (key === 'description') {
      description = val.trim().replace(/^['"]|['"]$/g, '');
    }
  }

  return {
    paths: [...new Set(paths.map((p) => p.replace(/\\/g, '/').replace(/^\.\//, '')))],
    alwaysApply,
    description,
    body,
  };
}

/**
 * Compiles a gitignore-like glob (`*`, `**`, `?`, `{a,b}`) into a RegExp without external deps.
 */
export function compileGlob(pattern) {
  const clean = String(pattern || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || clean.length > MAX_GLOB_LENGTH) return null;

  let out = '^';
  let i = 0;
  let braceDepth = 0;
  while (i < clean.length) {
    const ch = clean[i];
    if (ch === '*') {
      if (clean[i + 1] === '*') {
        if (clean[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 3;
        } else {
          out += '.*';
          i += 2;
        }
      } else {
        out += '[^/]*';
        i += 1;
      }
    } else if (ch === '?') {
      out += '[^/]';
      i += 1;
    } else if (ch === '{') {
      braceDepth += 1;
      if (braceDepth > 2) return null;
      out += '(?:';
      i += 1;
    } else if (ch === '}' && braceDepth > 0) {
      braceDepth -= 1;
      out += ')';
      i += 1;
    } else if (ch === ',' && braceDepth > 0) {
      out += '|';
      i += 1;
    } else if ('.+^$()|[]\\'.includes(ch)) {
      out += `\\${ch}`;
      i += 1;
    } else {
      out += ch;
      i += 1;
    }
  }
  if (braceDepth !== 0) return null;
  out += '$';
  try {
    return new RegExp(out);
  } catch {
    return null;
  }
}

export function globMatches(pattern, relPath) {
  const re = compileGlob(pattern);
  if (!re) return false;
  const norm = normalizeRel(relPath);
  if (!norm) return false;
  if (re.test(norm)) return true;
  // Basename shortcut when pattern has no slash (e.g. `*.test.ts`).
  if (!pattern.includes('/')) {
    const base = norm.split('/').pop() || '';
    return re.test(base);
  }
  return false;
}

/**
 * Loads all rule files from `.skimpcode/rules`, `.claude/rules`, and `.cursor/rules`.
 */
export function loadRepositoryRules(root) {
  if (!root || !existsSync(root)) return [];
  let canonicalRoot;
  try {
    canonicalRoot = realpathSync(root);
  } catch {
    canonicalRoot = resolve(root);
  }

  const rules = [];
  const walk = (dir, depth) => {
    if (rules.length >= MAX_RULE_FILES || depth > 4) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const entry of entries) {
      if (rules.length >= MAX_RULE_FILES) break;
      if (entry.isSymbolicLink()) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile() && /\.mdc?$/i.test(entry.name)) {
        let st;
        try { st = lstatSync(full); } catch { continue; }
        if (!st.isFile() || isDataless(st) || st.size > MAX_RULE_FILE_BYTES) continue;
        let real;
        try { real = realpathSync(full); } catch { continue; }
        if (!real.startsWith(`${canonicalRoot}/`) && !real.startsWith(`${canonicalRoot}\\`)) continue;
        let raw;
        try { raw = readFileSync(real, 'utf8'); } catch { continue; }
        const parsed = parseRuleFrontmatter(raw);
        if (!parsed.body) continue;
        const relFile = relative(canonicalRoot, real).replace(/\\/g, '/');
        rules.push({
          file: relFile,
          paths: parsed.paths,
          alwaysApply: parsed.alwaysApply || (parsed.paths.length === 0 && !relFile.startsWith('.cursor/rules/')),
          description: parsed.description,
          body: parsed.body,
        });
      }
    }
  };

  for (const relDir of RULE_DIRS) {
    const abs = join(canonicalRoot, relDir);
    if (existsSync(abs)) walk(abs, 0);
  }
  return rules;
}

/**
 * Returns rules matching any of `touchedFiles` (optionally including `alwaysApply` rules).
 */
export function matchScopedRules(root, touchedFiles = [], { includeAlways = false, maxBytes = 12_000 } = {}) {
  const normalized = [...new Set((touchedFiles || []).map(normalizeRel).filter(Boolean))];
  const all = loadRepositoryRules(root);
  const matched = [];
  let used = 0;

  for (const rule of all) {
    let matchedBy = [];
    if (rule.paths.length > 0 && normalized.length > 0) {
      matchedBy = normalized.filter((f) => rule.paths.some((p) => globMatches(p, f)));
    }
    const isHit = matchedBy.length > 0 || (includeAlways && rule.alwaysApply);
    if (!isHit) continue;
    const cost = Buffer.byteLength(rule.body, 'utf8') + rule.file.length + 32;
    if (used + cost > maxBytes && matched.length > 0) break;
    used += cost;
    matched.push({ ...rule, matchedFiles: matchedBy });
  }
  return matched;
}

export function formatScopedRulesBlock(matchedRules) {
  if (!Array.isArray(matchedRules) || matchedRules.length === 0) return '';
  return matchedRules
    .map((r) => {
      const attr = r.matchedFiles?.length ? ` matched="${r.matchedFiles.slice(0, 6).join(', ')}"` : '';
      return `<rules file="${r.file}"${attr}>\n${r.body}\n</rules>`;
    })
    .join('\n\n');
}
