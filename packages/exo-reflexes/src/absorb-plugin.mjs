/**
 * Absorb a Claude Code plugin (or a bare skills folder) into SkimpCode shapes:
 *   procedure skill / command -> ExoSkill draft (defineExoSkill)
 *   hook                      -> Reflex rule draft (defineReflexRule)
 *   skill with scripts/       -> Ability candidate (code; needs behavior checks before it is trusted)
 *   rules-only skill          -> stays a context Skill
 *   MCP server                -> capability provider
 * Every draft is validated with the real define* functions. "converted" means schema-valid, not verified:
 * assurance stays UNVERIFIED until the ability/ExoSkill checks run. Anything that fails keeps the original.
 *
 * Spike CLI: node packages/exo-reflexes/src/absorb-plugin.mjs <plugin-or-marketplace-dir> [--json]
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILTIN_EXO_SKILLS, defineExoSkill } from './exo-skills.mjs';
import { defineReflexRule } from './reflex-runtime.mjs';

export const ABSORB_SCHEMA = 'islx.absorb-report/v1';

/** Capability ids the first-party ExoSkills already call, as the step-mapping vocabulary. */
export function knownCapabilityIds() {
  const ids = new Set();
  for (const s of BUILTIN_EXO_SKILLS) for (const st of s.steps) if (st.capabilityId) ids.add(st.capabilityId);
  return [...ids].sort();
}

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 48) || 'x';
const words = (s) => String(s).toLowerCase().match(/[a-z0-9]+/g) ?? [];

export function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (kv) meta[kv[1]] = kv[2].replace(/^["']|["']$/g, '').trim();
  }
  return { meta, body: text.slice(m[0].length) };
}

/** Ordered steps from a markdown body: a numbered list, else "Step N" / "Phase N" headings. Code fences are skipped. */
export function extractSteps(body) {
  const text = body.replace(/```[\s\S]*?```/g, '');
  const numbered = [...text.matchAll(/^\s{0,3}\d+[.)]\s+(.+)$/gm)].map((m) => m[1].trim());
  if (numbered.length >= 2) return numbered.slice(0, 12);
  const heads = [...text.matchAll(/^#{2,4}\s+(?:step|phase|stage)\s*\d*[:.\-—]?\s*(.+)$/gim)].map((m) => m[1].trim());
  return heads.length >= 2 ? heads.slice(0, 12) : [];
}

/**
 * A step maps to a capability only when it names it unambiguously: a two-word action ("security scan") or the
 * one-word action plus its namespace ("growth report"). One shared word ("report") mapped every reporting step
 * to growth.report in the spike run, so a lone word never counts.
 * ponytail: word matching only; a model-proposed mapping checked by running the capability replaces this.
 */
export function mapCapability(stepText, capabilityIds) {
  const have = new Set(words(stepText));
  let best = null;
  let bestLen = 0;
  for (const id of capabilityIds) {
    const [ns, action] = [words(id.split('.')[0]), words(id.split('.').pop())];
    const need = action.length >= 2 ? action : [...ns, ...action];
    if (need.length >= 2 && need.every((w) => have.has(w)) && need.length > bestLen) [best, bestLen] = [id, need.length];
  }
  return best;
}

const clean = (s) => s.replace(/[*_`]/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').trim();

function convertMarkdown({ pluginId, name, kind, text, hasScripts, capabilityIds, source }) {
  const { meta, body } = parseFrontmatter(text);
  const title = meta.name || name;
  const summary = meta.description || clean(body.split(/\n\s*\n/).find((p) => p.trim() && !p.startsWith('#')) ?? title).slice(0, 240);
  const steps = extractSteps(body);
  const base = { source, pluginId, name: title, from: kind, summary, hasScripts };

  if (steps.length >= 2) {
    const raw = {
      skillId: `import.${slug(pluginId)}.${slug(title)}`,
      version: '0.1.0',
      title,
      summary,
      domainFacets: ['imported', slug(pluginId)],
      triggerIntents: [summary.split(/(?<=[.!?])\s/)[0], title].filter(Boolean),
      maxPermissionScope: 'propose_only',
      steps: steps.map((s, i) => {
        const capabilityId = mapCapability(s, capabilityIds);
        return capabilityId
          ? { stepId: `s${i + 1}`, capabilityId, intent: clean(s), onFailure: 'abort' }
          : { stepId: `s${i + 1}`, intent: clean(s), onFailure: 'abort' };
      }),
    };
    try {
      const def = defineExoSkill(raw);
      const mapped = def.steps.filter((s) => s.capabilityId).length;
      return { ...base, target: 'exoskill', status: 'converted', assurance: 'UNVERIFIED', steps: def.steps.length, mappedSteps: mapped, definition: raw };
    } catch (err) {
      return { ...base, target: 'exoskill', status: 'original-only', reason: err.message };
    }
  }
  if (hasScripts) return { ...base, target: 'ability', status: 'candidate', assurance: 'UNVERIFIED', reason: 'scripts need behavior checks before they count as an Ability' };
  return { ...base, target: 'skill', status: 'kept', reason: 'no ordered steps: kept as a context skill' };
}

/** Claude Code hook events -> the transition names Reflex rules watch. */
const HOOK_TRANSITIONS = {
  SessionStart: ['workspace.opened'],
  UserPromptSubmit: ['prompt.submitted'],
  UserPromptExpansion: ['prompt.submitted'],
  PermissionRequest: ['permission.requested'],
  PreToolUse: ['tool.before'],
  PostToolUse: ['tool.after'],
  PostToolUseFailure: ['tool.failed'],
  Stop: ['turn.ended'],
  SubagentStop: ['turn.ended'],
  StopFailure: ['turn.failed'],
  Notification: ['notification'],
  PreCompact: ['context.compacting'],
  SessionEnd: ['workspace.closed'],
};

export function convertHooks({ pluginId, hooks, source }) {
  const out = [];
  for (const [event, groups] of Object.entries(hooks ?? {})) {
    for (const [gi, group] of (Array.isArray(groups) ? groups : []).entries()) {
      for (const [hi, h] of (group.hooks ?? []).entries()) {
        const fileEdit = event === 'PostToolUse' && /Edit|Write/.test(group.matcher ?? '');
        const reflexId = `import.${slug(pluginId)}.${slug(event)}_${gi + 1}_${hi + 1}`;
        const base = { source, pluginId, name: reflexId, from: 'hook', summary: `${event}${group.matcher ? ` (${group.matcher})` : ''}${h.if ? ` if ${h.if}` : ''}` };
        if (!HOOK_TRANSITIONS[event]) {
          out.push({ ...base, target: 'reflex', status: 'original-only', reason: `no SkimpCode transition for ${event}` });
          continue;
        }
        try {
          const raw = {
            reflexId,
            title: base.summary,
            targetCapabilityOrSkillId: `${reflexId}.run`,
            watchEntityType: fileEdit ? ['file_change'] : ['workspace'],
            watchTransitionTypes: fileEdit ? ['file.changed'] : HOOK_TRANSITIONS[event],
            autonomousMaxScope: 'propose_only',
            command: h.command ?? null,
          };
          defineReflexRule(raw);
          out.push({ ...base, target: 'reflex', status: 'converted', assurance: 'UNVERIFIED', definition: raw });
        } catch (err) {
          out.push({ ...base, target: 'reflex', status: 'original-only', reason: err.message });
        }
      }
    }
  }
  return out;
}

const readJson = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };
const dirs = (p) => (existsSync(p) ? readdirSync(p).filter((n) => !n.startsWith('.') && statSync(join(p, n)).isDirectory()) : []);

/** One plugin folder: .claude-plugin/plugin.json (optional), skills/, commands/, agents/, hooks/hooks.json, .mcp.json. */
export function absorbPlugin(dir, { capabilityIds = knownCapabilityIds(), root = dir } = {}) {
  const manifest = readJson(join(dir, '.claude-plugin', 'plugin.json')) ?? {};
  const pluginId = manifest.name || basename(dir);
  const items = [];
  for (const s of dirs(join(dir, 'skills'))) {
    const f = join(dir, 'skills', s, 'SKILL.md');
    if (!existsSync(f)) continue;
    items.push(convertMarkdown({ pluginId, name: s, kind: 'skill', text: readFileSync(f, 'utf8'), hasScripts: existsSync(join(dir, 'skills', s, 'scripts')), capabilityIds, source: relative(root, f) }));
  }
  for (const sub of ['commands', 'agents']) {
    const d = join(dir, sub);
    if (!existsSync(d)) continue;
    for (const f of readdirSync(d).filter((n) => n.endsWith('.md'))) {
      items.push(convertMarkdown({ pluginId, name: f.replace(/\.md$/, ''), kind: sub.slice(0, -1), text: readFileSync(join(d, f), 'utf8'), hasScripts: false, capabilityIds, source: relative(root, join(d, f)) }));
    }
  }
  const hooksFile = join(dir, 'hooks', 'hooks.json');
  if (existsSync(hooksFile)) items.push(...convertHooks({ pluginId, hooks: readJson(hooksFile)?.hooks, source: relative(root, hooksFile) }));
  const mcp = readJson(join(dir, '.mcp.json'));
  for (const name of Object.keys(mcp?.mcpServers ?? mcp ?? {})) {
    items.push({ source: relative(root, join(dir, '.mcp.json')), pluginId, name, from: 'mcp', target: 'provider', status: 'converted', assurance: 'UNVERIFIED', summary: `MCP server "${name}": its tools become capabilities ExoSkill steps can call` });
  }
  return { pluginId, items };
}

/** A plugin, a marketplace (plugins/*, external_plugins/*) or a bare skills/ folder. */
export function absorbTree(dir) {
  const capabilityIds = knownCapabilityIds();
  // marketplace.json lists the plugins; local sources are paths, the rest (git, url, github) need fetching first.
  const listed = readJson(join(dir, '.claude-plugin', 'marketplace.json'))?.plugins;
  const local = (listed ?? []).filter((p) => typeof p.source === 'string').map((p) => join(dir, p.source));
  const remote = (listed ?? []).length - local.length;
  const roots = listed
    ? [...new Set(local)].filter((p) => existsSync(p))
    : ['plugins', 'external_plugins'].some((n) => existsSync(join(dir, n)))
      ? ['plugins', 'external_plugins'].flatMap((d) => dirs(join(dir, d)).map((n) => join(dir, d, n)))
      : [dir];
  const plugins = roots.map((p) => absorbPlugin(p, { capabilityIds, root: dir }));
  const items = plugins.flatMap((p) => p.items);
  const count = (pred) => items.filter(pred).length;
  const exo = items.filter((i) => i.target === 'exoskill' && i.status === 'converted');
  return {
    schema: ABSORB_SCHEMA,
    root: dir,
    plugins: plugins.length,
    remotePluginsSkipped: remote,
    totals: {
      items: items.length,
      converted: count((i) => i.status === 'converted'),
      candidates: count((i) => i.status === 'candidate'),
      kept: count((i) => i.status === 'kept'),
      originalOnly: count((i) => i.status === 'original-only'),
      byTarget: Object.fromEntries(['exoskill', 'reflex', 'ability', 'provider', 'skill'].map((t) => [t, count((i) => i.target === t)])),
      exoWithScripts: exo.filter((i) => i.hasScripts).length,
      exoSteps: exo.reduce((n, i) => n + i.steps, 0),
      exoStepsMapped: exo.reduce((n, i) => n + i.mappedSteps, 0),
    },
    items,
  };
}

// Bundled into the desktop app, import.meta.url is the bundle itself: match this file by name too.
if (process.argv[1]?.endsWith('/absorb-plugin.mjs') && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dir = process.argv[2];
  if (!dir) {
    console.error('usage: absorb-plugin.mjs <plugin-or-marketplace-dir> [--json]');
    process.exit(2);
  }
  const report = absorbTree(dir);
  if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
  else {
    console.log(`${report.plugins} plugins, ${report.totals.items} items`);
    console.log(JSON.stringify(report.totals, null, 2));
    for (const i of report.items) console.log(`${i.status.padEnd(13)} ${i.from.padEnd(7)} -> ${i.target.padEnd(8)} ${i.pluginId}/${i.name}${i.reason ? `  (${i.reason})` : ''}`);
  }
}
