/**
 * Model pass over an absorb report: a model reads each skill/command/agent, says what kind of document it is,
 * and for real procedures drafts the ExoSkill steps and binds a step to a capability only when that capability
 * does the whole step. Drafts still go through defineExoSkill; assurance stays UNVERIFIED.
 *
 * `model` is injectable: async ({ system, prompt, schema }) => parsed JSON. claudeCliModel() is the default
 * backend (the local `claude` CLI with --json-schema), so it runs on the user's Claude sign-in with no API key.
 * ponytail: CLI backend only; add a Messages API backend when this runs server-side.
 *
 * Spike CLI: node packages/exo-reflexes/src/absorb-model.mjs <marketplace-dir> [--limit N] [--sample N] [--store decisions.json] [--json]
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { absorbTree, knownCapabilityIds } from './absorb-plugin.mjs';
import { defineExoSkill } from './exo-skills.mjs';

export const DOC_CLASSES = ['procedure', 'interview', 'menu', 'rules', 'reference', 'persona'];
const MAX_CHARS = 60_000;

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 48) || 'x';

export const SYSTEM = `You classify Claude Code skills, commands and agents so they can be converted into ExoSkills: ordered, checkable workflows an agent runs step by step.

Classes:
- procedure: the document tells an agent to carry out an ordered sequence of actions to finish one task (even if written as prose).
- interview: mostly questions to ask the user.
- menu: a list of options or modes to choose between.
- rules: standing guidance, constraints or style rules to follow while doing other work.
- reference: background knowledge, how-to documentation or API notes to consult.
- persona: a role or agent description ("you are an expert in...").

Only for procedure, give 2-12 steps in order. Each step: a short title and a one-sentence intent saying what the agent does.
Set capabilityId to a listed capability only when that capability performs the whole step by itself; otherwise "none". Most steps are "none". Never bind on a shared word alone.
For every other class, steps is empty.`;

export function draftSchema(capabilityIds) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['class', 'reason', 'steps'],
    properties: {
      class: { type: 'string', enum: DOC_CLASSES },
      reason: { type: 'string' },
      steps: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['title', 'intent', 'capabilityId'],
          properties: {
            title: { type: 'string' },
            intent: { type: 'string' },
            capabilityId: { type: 'string', enum: [...capabilityIds, 'none'] },
          },
        },
      },
    },
  };
}

export function draftPrompt({ name, from, text, capabilityIds }) {
  return `Capabilities: ${capabilityIds.join(', ')}\n\n${from} "${name}":\n<document>\n${text.slice(0, MAX_CHARS)}\n</document>`;
}

/** Default backend: `claude -p --json-schema`, run from a temp dir with no settings, tools or MCP servers. */
export function claudeCliModel({ model = 'claude-opus-5-6', effort = 'low', bin = 'claude' } = {}) {
  return ({ system, prompt, schema }) =>
    new Promise((resolve, reject) => {
      const args = ['-p', prompt, '--output-format', 'json', '--json-schema', JSON.stringify(schema), '--system-prompt', system,
        '--model', model, '--effort', effort, '--tools', '', '--no-session-persistence', '--disable-slash-commands',
        '--strict-mcp-config', '--setting-sources', ''];
      execFile(bin, args, { cwd: tmpdir(), maxBuffer: 16 * 1024 * 1024, timeout: 300_000 }, (err, stdout) => {
        if (err) return reject(err);
        try {
          const out = JSON.parse(stdout);
          if (out.is_error || !out.structured_output) return reject(new Error(`model: ${out.subtype ?? 'no structured_output'} ${out.result ?? ''}`.trim()));
          resolve({ ...out.structured_output, costUsd: out.total_cost_usd ?? 0 });
        } catch (e) {
          reject(e);
        }
      });
    });
}

/** Re-convert one markdown item from the heuristic report using the model's classification and draft. */
/**
 * Asks the classifier `votes` times; a class needs more than half of all votes. Failed calls count as no vote;
 * if every call fails the first error is thrown. Without a majority the item is kept as a plain skill.
 */
export async function classify(req, { model, votes = 3 }) {
  const settled = await Promise.allSettled(Array.from({ length: votes }, () => model(req)));
  const drafts = settled.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  if (!drafts.length) throw settled[0].reason;
  const tally = {};
  for (const d of drafts) tally[d.class] = (tally[d.class] ?? 0) + 1;
  const [top, n] = Object.entries(tally).sort((a, b) => b[1] - a[1])[0];
  const costUsd = drafts.reduce((c, d) => c + (d.costUsd ?? 0), 0);
  // ponytail: steps come from the first draft of the winning class, not merged across drafts.
  const winner = n * 2 > votes ? drafts.find((d) => d.class === top) : null;
  return { draft: winner, tally, costUsd };
}

/**
 * Stores classification decisions in one JSON file, keyed by a hash of the exact request (prompt, document text,
 * capability list, schema). Same file in, same decision out; any change to the file or the prompt misses.
 * ponytail: whole file rewritten on each set and the model id is not in the key; move to a DB row per
 * listing when the marketplace has storage.
 */
export function fileDecisionStore(path) {
  let data = {};
  try { if (existsSync(path)) data = JSON.parse(readFileSync(path, 'utf8')); } catch { data = {}; } // corrupt file: start over
  return {
    get: (key) => data[key],
    // Write then rename, so a crash mid-write never leaves a half file behind.
    set(key, value) { data[key] = value; writeFileSync(`${path}.tmp`, JSON.stringify(data, null, 2)); renameSync(`${path}.tmp`, path); },
  };
}

export const requestKey = (req) => createHash('sha256').update(JSON.stringify([req.system, req.prompt, req.schema])).digest('hex');

export async function modelConvert(item, text, { model, capabilityIds, votes = 3, store }) {
  const req = { system: SYSTEM, prompt: draftPrompt({ name: item.name, from: item.from, text, capabilityIds }), schema: draftSchema(capabilityIds) };
  const key = store && requestKey(req);
  const hit = key && store.get(key);
  const { draft, tally, costUsd } = hit ? { ...hit, costUsd: 0 } : await classify(req, { model, votes });
  if (key && !hit) store.set(key, { draft, tally, decidedAt: new Date().toISOString() });
  const base = { ...item, heuristic: { target: item.target, status: item.status }, docClass: draft?.class ?? 'split', classVotes: tally, classCached: Boolean(hit), classReason: draft?.reason ?? 'no class won a majority', costUsd };
  delete base.definition;
  delete base.reason;
  if (!draft) return { ...base, target: 'skill', status: 'kept', reason: `classifier split ${JSON.stringify(tally)}: kept as a context skill` };
  const ids = new Set(capabilityIds);
  const steps = draft.class === 'procedure' ? (draft.steps ?? []) : [];
  if (steps.length >= 2) {
    const raw = {
      skillId: `import.${slug(item.pluginId)}.${slug(item.name)}`,
      version: '0.1.0',
      title: item.name,
      summary: item.summary,
      domainFacets: ['imported', slug(item.pluginId)],
      triggerIntents: [item.summary.split(/(?<=[.!?])\s/)[0], item.name].filter(Boolean),
      maxPermissionScope: 'propose_only',
      steps: steps.slice(0, 12).map((s, i) => ({
        stepId: `s${i + 1}`,
        ...(ids.has(s.capabilityId) ? { capabilityId: s.capabilityId } : {}),
        intent: `${s.title}: ${s.intent}`,
        onFailure: 'abort',
      })),
    };
    try {
      const def = defineExoSkill(raw);
      return { ...base, target: 'exoskill', status: 'converted', assurance: 'UNVERIFIED', steps: def.steps.length, mappedSteps: def.steps.filter((s) => s.capabilityId).length, definition: raw };
    } catch (err) {
      return { ...base, target: 'exoskill', status: 'original-only', reason: err.message };
    }
  }
  if (item.hasScripts) return { ...base, target: 'ability', status: 'candidate', assurance: 'UNVERIFIED', reason: `${draft.class} with scripts: needs behavior checks` };
  return { ...base, target: 'skill', status: 'kept', reason: `${draft.class}: kept as a context skill` };
}

const isMarkdown = (i) => ['skill', 'command', 'agent'].includes(i.from);

/** Model pass over absorbTree(dir). `pick` chooses which markdown items to send (default: all). */
export async function refineWithModel(report, { model = claudeCliModel(), capabilityIds = knownCapabilityIds(), pick = (xs) => xs, concurrency = 4, store } = {}) {
  const chosen = new Set(pick(report.items.filter(isMarkdown)));
  const items = [...report.items];
  const queue = items.map((it, idx) => [it, idx]).filter(([it]) => chosen.has(it));
  const errors = [];
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [it, idx] = next;
      try {
        items[idx] = await modelConvert(it, readFileSync(join(report.root, it.source), 'utf8'), { model, capabilityIds, store });
      } catch (err) {
        errors.push({ source: it.source, error: err.message });
      }
    }
  }));
  const refined = items.filter((i) => i.docClass);
  const exo = refined.filter((i) => i.target === 'exoskill' && i.status === 'converted');
  return {
    ...report,
    items,
    model: {
      sent: chosen.size,
      refined: refined.length,
      errors,
      costUsd: Number(refined.reduce((n, i) => n + i.costUsd, 0).toFixed(4)),
      byClass: Object.fromEntries(DOC_CLASSES.map((c) => [c, refined.filter((i) => i.docClass === c).length])),
      changedTarget: refined.filter((i) => i.heuristic.target !== i.target).length,
      exoSteps: exo.reduce((n, i) => n + i.steps, 0),
      exoStepsMapped: exo.reduce((n, i) => n + i.mappedSteps, 0),
    },
  };
}

/** Deterministic spread: every k-th markdown item, so a sample covers many plugins. */
export const everyKth = (n) => (xs) => xs.filter((_, i) => i % Math.max(1, Math.floor(xs.length / n)) === 0).slice(0, n);

// Bundled into the desktop app, import.meta.url is the bundle itself: match this file by name too.
if (process.argv[1]?.endsWith('/absorb-model.mjs') && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dir = process.argv[2];
  const arg = (f) => { const i = process.argv.indexOf(f); return i > 0 ? Number(process.argv[i + 1]) : null; };
  if (!dir) {
    console.error('usage: absorb-model.mjs <plugin-or-marketplace-dir> [--sample N] [--json]');
    process.exit(2);
  }
  const sample = arg('--sample');
  const storePath = process.argv.includes('--store') ? process.argv[process.argv.indexOf('--store') + 1] : null;
  const report = await refineWithModel(absorbTree(dir), { ...(sample ? { pick: everyKth(sample) } : {}), ...(storePath ? { store: fileDecisionStore(storePath) } : {}) });
  if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
  else {
    console.log(JSON.stringify(report.model, null, 2));
    for (const i of report.items.filter((x) => x.docClass)) {
      console.log(`${i.docClass.padEnd(10)} ${i.heuristic.target.padEnd(8)} -> ${i.target.padEnd(8)} ${i.pluginId}/${i.name}  steps=${i.steps ?? 0} mapped=${i.mappedSteps ?? 0}`);
    }
  }
}
