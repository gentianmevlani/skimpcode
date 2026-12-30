import { constants } from 'node:fs';
import { open, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { abilityCommand, abilityPrefix, installedAbilities, searchAbilities } from '../shared/composer-menus.js';
import { canStageAbility } from '../shared/engine.js';
import type { ExoSkillInfo } from '../shared/workspace.js';
import type { AbilityPublication, AbilityRecord, AbilityRunResult, EngineOp, EngineResult } from '../shared/engine.js';
import { localCheckRequest, type DesktopAbilityId, type LocalCheckRequest } from '../shared/local-workspace-checks.js';
import { isReaSwarmPrompt, parseReaSwarmCommand, runReaSwarmLocalCommand } from './rea-swarm-route.js';
import { describeDesktopReport, runDesktopAbility, type DesktopAbilityRunResult } from './workspace-desktop-abilities.js';

export { localCheckId as autoCheckId } from '../shared/local-workspace-checks.js';
export { isReaSwarmPrompt, parseReaSwarmCommand, runReaSwarmLocalCommand } from './rea-swarm-route.js';

interface AbilityCatalog {
  readonly native: readonly { readonly id: string; readonly title: string }[];
  readonly forged: readonly AbilityRecord[];
}

type WorkspaceEngine = <T>(op: EngineOp, args: Record<string, unknown>, ownerApproved: false) => Promise<EngineResult<T>>;
type ApproveStage = (ability: AbilityRecord, root: string, params: Readonly<Record<string, unknown>>) => Promise<boolean>;

export type WorkspaceRoute =
  | { readonly kind: 'agent' | 'swarm'; readonly prompt: string; readonly skill?: { readonly name: string; readonly text: string } }
  | { readonly kind: 'local'; readonly ok: boolean; readonly reply: string; readonly modelCalls?: number };

const SKILL_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SKILL_BYTES = 8192;
const SUPER_SKILLS = [
  'taste', 'motion', 'craft', 'a11y', 'copy', 'root-cause', 'security-audit',
  'test-design', 'safe-migrations', 'perf', 'reconcile-records', 'reproduce-result',
];
const SWARM_PREFIX = /^(?:swarm\s*:|\/swarm(?:\s|$)|(?:please\s+)?(?:use (?:a |the )?swarm|(?:have|ask|run|use) two agents(?: in parallel)?|get a second opinion)\b(?:\s+(?:to|on|about)\b)?)\s*/i;
const key = (text: string) => text.toLowerCase().replace(/[\p{P}\s]+/gu, ' ').trim();
const local = (ok: boolean, reply: string): WorkspaceRoute => ({ kind: 'local', ok, reply });

function runReport(title: string, report: Record<string, unknown>, elapsedMs: number, modelCalls: number, evidence = ''): WorkspaceRoute {
  const json = JSON.stringify(report, null, 2);
  const preview = json.length > 12_000 ? json.slice(0, 12_000) + '\n…' : json;
  const reply = `**${title}** ran on this workspace in ${elapsedMs} ms · ${modelCalls} model call${modelCalls === 1 ? '' : 's'}.\n\n~~~json\n${preview}\n~~~${evidence}`;
  return { kind: 'local', ok: true, reply, modelCalls };
}

function inputProblem(ability: AbilityRecord, params: Record<string, unknown>): string | undefined {
  const schema = ability.parameters ?? [];
  for (const [name, value] of Object.entries(params)) {
    const param = schema.find(p => p.name === name);
    if (!param) return `Unknown input ${JSON.stringify(name)}.`;
    const valid = param.type === 'integer' ? Number.isSafeInteger(value)
      : param.type === 'number' ? Number.isFinite(value)
      : param.type === 'boolean' ? typeof value === 'boolean'
      : typeof value === 'string' && Buffer.byteLength(value) <= 500;
    if (!valid) return `Input ${JSON.stringify(name)} requires ${param.type === 'string' ? 'a string of at most 500 UTF-8 bytes' : param.type}.`;
  }
  const missing = schema.filter(p => p.defaultValue === undefined && !Object.hasOwn(params, p.name));
  if (missing.length) return `Missing inputs: ${missing.map(p => `${p.name} (${p.type})`).join(', ')}.`;
}

/** A small UTF-8 file inside `root`, or null: no symlinks, nothing over `max` bytes. Never executes anything. */
async function readSmallText(root: string, parts: readonly string[], max: number): Promise<string | null> {
  try {
    const file = join(await realpath(root), ...parts);
    if (await realpath(file) !== file) return null;
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > max) return null;
      const bytes = Buffer.alloc(max + 1);
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      return bytesRead <= max ? new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, bytesRead)).trim() || null : null;
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

/** Accept only a named skill from the Exo installation. Read bounded Markdown without executing Exo. */
function readSkill(root: string, name: string): Promise<string | null> {
  return SKILL_ID.test(name) ? readSmallText(root, ['skills', name, 'SKILL.md'], SKILL_BYTES) : Promise.resolve(null);
}

/** The first root that has the skill wins. */
async function exoSkill(roots: readonly string[], name: string): Promise<string | null> {
  for (const root of roots) {
    const text = await readSkill(root, name);
    if (text) return text;
  }
  return null;
}

/** Every readable skill across the roots (first root wins a name), super skills first, then alphabetical. */
export async function listExoSkills(exoRoots: readonly string[]): Promise<ExoSkillInfo[]> {
  const found = new Map<string, ExoSkillInfo>();
  for (const [index, root] of exoRoots.entries()) {
    const names = await readdir(join(root, 'skills')).catch(() => [] as string[]);
    for (const name of names) {
      if (found.has(name)) continue;
      const text = await readSkill(root, name);
      if (text === null) continue;
      const description = text.match(/^---\r?\n(?:[^\n]*\r?\n)*?description:[ \t]*(.*?)\r?\n/)?.[1]?.trim() ?? '';
      found.set(name, { name, description, source: index === 0 ? 'exo-root' : 'exoskill' });
    }
  }
  const rank = (name: string) => { const i = SUPER_SKILLS.indexOf(name); return i < 0 ? SUPER_SKILLS.length : i; };
  return [...found.values()].sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
}

type CheckUnavailable = { readonly kind: 'unavailable'; readonly reason: string };

async function inspectLocalCheck(check: LocalCheckRequest, root: string): Promise<DesktopAbilityRunResult | CheckUnavailable> {
  // Only the workspace controller owns the project's language service.
  if (check.id === 'ts-callers') return { kind: 'unavailable', reason: 'Caller lookup requires the workspace host.' };
  if (!check.valid) return { kind: 'unavailable', reason: 'This local check takes no arguments.' };
  try {
    const result = await runDesktopAbility(check.id, root);
    if (result?.id === check.id) return result;
  } catch {
    // An inspection error may include a private path or file contents.
  }
  return { kind: 'unavailable', reason: 'Local workspace inspection failed. Check project access and try again.' };
}

async function runNamedAbility(text: string, root: string, engine: WorkspaceEngine, approveStage: ApproveStage): Promise<WorkspaceRoute | null> {
  const check = localCheckRequest(text);
  if (check) {
    const result = await inspectLocalCheck(check, root);
    if ('kind' in result) return local(false, result.reason);
    return runReport(result.title, result.report, result.elapsedMs, 0);
  }
  const search = /^\/(?:ability|forge)(?:\s+--search(?:\s+([\s\S]+))?)?$/i.exec(text.trim());
  if (search) {
    const catalog = await engine<AbilityCatalog>('forge.workspace', {}, false);
    if (!catalog.ok || !catalog.result) return local(false, 'The ability library is unavailable.');
    const available = installedAbilities(catalog.result.forged);
    if (!available.length) return local(true, 'No approved workspace abilities yet. Open **Abilities** to create or verify one.');
    const matches = searchAbilities(available, search[1] ?? '');
    if (!matches.length) return local(true, 'No matching approved abilities. Use `/ability` to browse the catalog.');
    const shown = matches.slice(0, 10);
    const lines = shown.map(a => [
      `${a.name} · v${a.version} · ${a.effect}`, a.description,
      ...a.inputs, abilityCommand(a.id, {}, a.artifactSha256),
    ].filter(Boolean).map(line => '    ' + line).join('\n'));
    return local(true, `Showing ${shown.length} of ${matches.length} matching abilities. Filter with \`/ability --search <keywords>\`.\n\n${lines.join('\n\n')}`);
  }
  const explicit = abilityPrefix.exec(text);
  const tail = explicit ? text.slice(explicit[0].length) : '';
  const inputAt = tail.indexOf('{');
  let label = tail.trim();
  let literalName = false;
  let params: Record<string, unknown> = {};
  if (explicit) {
    if (inputAt >= 0) {
      try {
        const parsed = JSON.parse(tail.slice(inputAt));
        params = parsed;
        label = tail.slice(0, inputAt).trim();
      } catch { /* A previously installed title can itself contain braces. Match it literally below. */ }
    }
    if (!label || /[\r\n]/.test(label)) return local(false, 'Use `/ability <name>` followed by an optional JSON object. Find names in Abilities.');
    literalName = /[[\]{}]/.test(label);
  }
  const command = text.match(/^(?:please\s+)?(?:run|use)\s+(?:the\s+)?([^\r\n]{1,150})$/i);
  if (!explicit && !command && (text.length > 250 || /[\r\n]|^(?:\/|@|swarm\s*:)/i.test(text) || key(text).split(' ').length < 3)) return null;
  const name = key(explicit ? label : command?.[1] ?? text);
  const pinned = /^([a-z0-9-]+)@([a-f0-9]{64})$/.exec(label);

  const catalog = await engine<AbilityCatalog>('forge.workspace', {}, false);
  if (!catalog.ok || !catalog.result) return explicit ? local(false, 'The ability library is unavailable.') : null;

  const named = (value: string) => literalName ? value.toLowerCase() === label.toLowerCase() : key(value) === name;
  const matches = ({ id, title }: { id: string; title: string }) => named(id) || named(title);
  const forged = catalog.result.forged.filter(record => pinned
    ? record.id === pinned[1] && record.artifactSha256 === pinned[2]
    : matches(record) || named(record.summary));
  const native = !pinned && catalog.result.native.find(matches);
  if (!forged.length) {
    if (native) return local(true, `**${native.title}** needs a staged plan. Open **Abilities → Plan in Shadow Mode** to select inputs and review the plan.`);
    if (pinned) return local(false, 'That ability version is unavailable. Select an installed version in Abilities.');
    if (literalName) return local(false, 'Supply ability inputs as one JSON object after the name.');
    return explicit ? local(false, `No ability matches “${label}”. Open Abilities to see available names.`) : null;
  }

  const ready = forged.filter(record => record.stage === 'graduated' && !record.invalid);
  if (ready.length !== 1) return local(false, ready.length ? 'More than one approved ability matches. Choose the version in Abilities.' : 'This ability needs verification or owner approval. Open Abilities to review it.');
  const [ability] = ready;
  if (!ability) return null;
  const problem = inputProblem(ability, params);
  if (problem) return local(false, `${problem} Use \`${abilityCommand(ability.id, {}, ability.artifactSha256)}\` followed by a JSON object. See **Abilities** for input descriptions.`);
  const args = { abilityId: ability.id, artifactSha256: ability.artifactSha256, workspaceRoot: root, ...(inputAt >= 0 ? { params } : {}) };
  if (ability.risk !== 'readOnly') {
    if (!canStageAbility(ability)) {
      return local(false, `${ability.title} needs a supported staging contract. Open Abilities to review it.`);
    }
    if (!await approveStage(ability, root, params)) return local(false, 'Staging cancelled.');
    const result = await engine<AbilityPublication>('forge.stage', args, false);
    if (!result.ok || !result.result) return local(false, `${ability.title}: ${result.error ?? 'The engine refused to stage changes.'}`);
    const count = result.result.changes.length;
    const reply = `**${ability.title}** staged ${count} change${count === 1 ? '' : 's'} in a private copy. Open **Abilities → File changes** to review stage \`${result.result.id}\`.`;
    return { kind: 'local', ok: true, reply, modelCalls: result.result.aiCalls };
  }

  const result = await engine<AbilityRunResult>('forge.run', args, false);
  if (!result.ok || !result.result) return local(false, `${ability.title}: ${result.error ?? 'The engine refused the run.'}`);
  const run = result.result;
  const evidence = `\n\nRun \`${run.id}\` · v${ability.version}\n\nArtifact SHA-256 \`${run.artifactSha256}\`\n\nReport SHA-256 \`${run.reportSha256}\``;
  return runReport(ability.title, run.report, run.elapsedMs, run.aiCalls, evidence);
}

export async function routeWorkspaceTurn(prompt: string, root: string, exoRoots: readonly string[], engine: WorkspaceEngine, approveStage: ApproveStage): Promise<WorkspaceRoute> {
  // The composer may prefix the request with its selected execution mode. That prefix is still sent to agents.
  const mode = prompt.match(/^\[Execution Mode:[^\]\r\n]+\]\s*/)?.[0] ?? '';
  const instruction = prompt.slice(mode.length);
  if (/^\/exo$/i.test(instruction)) return local(false, 'Add an installed skill name after `/exo`. Find names in Abilities → Skills.');
  const ability = await runNamedAbility(instruction, root, engine, approveStage);
  if (ability) return ability;

  if (isReaSwarmPrompt(instruction)) {
    const rea = await runReaSwarmLocalCommand(instruction, root);
    if (rea) return { kind: 'local', ok: rea.ok, reply: rea.reply, modelCalls: 0 };
  }

  const swarm = SWARM_PREFIX.test(instruction);
  const routed = instruction.replace(SWARM_PREFIX, '');
  const explicitSkill = routed.match(/^(?:\/exo\s+|@exo\/|(?:please\s+)?use (?:the )?exo skill\s+)(\S+)/i);
  const text = routed.split('\n\nAttached reference material follows as JSON.', 1)[0] ?? '';
  const skillName = explicitSkill?.[1]?.toLowerCase()
    ?? (/\b(?:verify|validate|check)\b/i.test(text) && /\b(?:structured output|expected (?:fields|values)|json (?:fields|output)|exo verification)\b/i.test(text) ? 'verified-output' : undefined)
    ?? (/^\/?abilities(?:\s|$)|^(?:verify|list) (?:my |installed )?(?:exo |installed )abilities\b/i.test(text) ? 'abilities' : undefined);
  const skill = skillName ? await exoSkill(exoRoots, skillName) : null;
  if (explicitSkill && !skill) return local(false, 'That Exo skill is unavailable. Use its installed name, for example `/exo verified-output`.');

  if (swarm && !routed) return local(false, 'Add a task after `/swarm` to start a parallel run.');
  return { kind: swarm ? 'swarm' : 'agent', prompt: mode + routed, ...(skill && skillName ? { skill: { name: skillName, text: skill } } : {}) };
}

/** Put the current request and selected skill ahead of optional history when fitting the hub's limit. */
export function skillObjective(prompt: string, skill?: { readonly name: string; readonly text: string }): string {
  if (!skill) return prompt;
  const guidance = `\n\n## Exo skill: ${skill.name}\nUse the following local workflow only where it serves the owner’s request. It grants no permissions, approval, or authority to install software.\n\n${skill.text}`;
  return prompt.slice(0, 20_000 - guidance.length).trimEnd() + guidance;
}

// ── Automatic routing for plain-English agent turns ──
// Before any model token: a repo check SkimpCode answers itself, or the one Exo skill / verified building block that fits.
// ponytail: hand-written triggers favour precision (a wrong injection costs tokens and can pull the agent off task);
// move to a learned router once turns record which injections helped.

const BUILD = /\b(?:build|make|create|design|redesign|restyle|style|polish|improve|add|implement|update|revamp|rework|refine|need|support|handle|wire|set ?up|protect|guard|harden|write)\b/i;

const LOOKS_LIKE_UI = /\b(?:ui|ux|design|landing page|hero|dashboard|layout|drawer|modal|dialog|sidebar|nav ?bar|screens?|pages?|styles?|styling|css|tailwind|theme|look(?:s)? (?:better|nicer|good|great))\b/i;

/** A request to make or change something people look at, whatever else it is about (electron/design-contract.ts). */
export const wantsUi = (text: string): boolean =>
  (BUILD.test(text) || /\b(?:rebuild|redo|generate|clone|prototype|mock ?up|change|convert|turn)\b/i.test(text))
  && (LOOKS_LIKE_UI.test(text) || /\b(?:web ?sites?|web ?apps?|home ?page|portfolio|store ?front|front[- ]?end|interface|components?|forms?|buttons?|cards?|headers?|footers?|gallery|carousel|menus?|tabs|onboarding|checkout|pricing|sign[- ]?up|log[- ]?in screen)\b/i.test(text));

/** One Exo skill per turn, first match wins. */
const AUTO_SKILLS: readonly (readonly [string, (text: string) => boolean])[] = [
  ['root-cause', t => /\b(?:bugs?|crash(?:es|ed|ing)?|stack ?traces?|traceback|uncaught|regress(?:ion|ed)|broken|(?:does ?n[o']?t|is ?n[o']?t|not) work(?:ing)?|failing|failed|TypeError|ReferenceError)\b/i.test(t)],
  ['safe-migrations', t => /\b(?:migrations?|schema changes?|alter table|(?:add|drop|rename) (?:a |the )?columns?|ddl|backfill)\b/i.test(t)],
  ['security-audit', t => /\b(?:audit|review|check|scan|harden|pen ?test)\b/i.test(t)
    && /\b(?:secur\w*|vulnerab\w*|auth(?:n|z|entication|orization)?|permissions?|idor|ssrf|csrf|xss|injection|exploits?)\b/i.test(t)],
  ['perf', t => /\b(?:slow(?:er|ly|ness)?|sluggish|laggy|janky|performance|lcp|inp|bundle size|memory leak|speed (?:it |this )?up|load(?:s|ing)? time)\b/i.test(t)],
  ['test-design', t => /\b(?:write|add|create|need|more)\b[^.?!\n]{0,40}\b(?:tests?|specs?|test coverage)\b|\b(?:unit|integration|e2e|end-to-end) tests?\b/i.test(t)],
  ['a11y', t => /\b(?:accessib\w*|a11y|wcag|screen ?readers?|aria|keyboard (?:nav\w*|access\w*)|focus (?:traps?|order|rings?))\b/i.test(t)],
  ['copy', t => /\b(?:copy ?writing|microcopy|ux copy|(?:button|cta) (?:labels?|text|copy)|error messages?|empty states?|wording)\b/i.test(t)],
  ['spatial-web', t => /\b(?:three\.?js|webgl|react three fiber|r3f|3d (?:scenes?|heroe?s?|models?|websites?|viewers?))\b/i.test(t)],
  ['motion', t => /\b(?:animat\w*|gsap|scroll ?trigger|lenis|parallax|scroll[- ]driven|micro-?interactions?)\b/i.test(t)],
  ['taste', t => BUILD.test(t) && LOOKS_LIKE_UI.test(t)],
];

/** Verified building blocks in Exo's catalog (exoskill/catalog/<name>), for requests to build one. */
const AUTO_TEMPLATES: readonly (readonly [string, RegExp])[] = [
  ['rate-limit', /\brate[- ]?limit\w*|\bthrottl\w*/i],
  ['webhook-signature', /\bwebhooks?\b[^.?!\n]{0,60}\b(?:signatures?|signing|signed|verif\w*|hmac)\b|\b(?:verify|validate)\b[^.?!\n]{0,30}\bwebhooks?\b/i],
  ['idempotency-keys', /\bidempoten\w*/i],
  ['retry-backoff', /\bbackoff\b|\bretr(?:y|ies)\b[^.?!\n]{0,40}\b(?:logic|policy|jitter|transient)\b/i],
  ['csrf-origin', /\b[cx]srf\b/i],
  ['ssrf-guard', /\bssrf\b/i],
  ['circuit-breaker', /\bcircuit[- ]breakers?\b/i],
  ['cursor-pagination', /\bpaginat\w*/i],
  ['password-reset', /\b(?:password resets?|reset (?:the |a |their |your )?passwords?|forgot(?:ten)? password)\b/i],
  ['audit-log', /\baudit (?:logs?|trails?)\b/i],
  ['feature-flag', /\bfeature (?:flags?|toggles?)\b/i],
  ['upload-limits', /\bupload (?:size )?limits?\b|\blimit (?:the )?(?:file )?uploads?\b/i],
];

const TEMPLATE_BYTES = 12_000;

export function autoSkillName(text: string): string | null {
  return AUTO_SKILLS.find(([, fits]) => fits(text))?.[0] ?? null;
}

const QUESTION = /^(?:how|what|why|where|when|which|who|does|do|is|are|can|could|should)\b|\?\s*$/i;

/** A building block for a request to build one ("rate limit /login", "how do I add CSRF?"), not a question about one. */
export function autoTemplateName(text: string): string | null {
  return !QUESTION.test(text) || BUILD.test(text) ? AUTO_TEMPLATES.find(([, re]) => re.test(text))?.[0] ?? null : null;
}

/** The block's spec (ability.yaml) and its shipped files; the spec alone when the files are too big to carry. */
async function catalogModule(roots: readonly string[], name: string): Promise<string | null> {
  for (const root of roots) {
    const spec = await readSmallText(root, ['catalog', name, 'ability.yaml'], 4096);
    if (!spec) continue;
    const files: string[] = [];
    for (const file of (await readdir(join(root, 'catalog', name, 'files')).catch(() => [] as string[])).sort()) {
      const text = await readSmallText(root, ['catalog', name, 'files', file], TEMPLATE_BYTES);
      if (text) files.push(`### ${file.replace(/\.tmpl$/, '')}\n~~~\n${text}\n~~~`);
    }
    const full = [spec, ...files].join('\n\n');
    return full.length <= TEMPLATE_BYTES ? `~~~yaml\n${spec}\n~~~\n\n${files.join('\n\n')}`.trim() : `~~~yaml\n${spec}\n~~~`;
  }
  return null;
}

export type AutoRoute =
  | CheckUnavailable
  | { readonly kind: 'local'; readonly id: DesktopAbilityId; readonly title: string; readonly reply: string; readonly elapsedMs: number }
  | { readonly kind: 'guide'; readonly name: string; readonly label: string; readonly guidance: string }
  | { readonly kind: 'none' };

/** What SkimpCode adds to a plain-English agent turn, decided at 0 model tokens. */
export async function autoRouteTurn(request: string, root: string, exoRoots: readonly string[]): Promise<AutoRoute> {
  const text = request.trim();
  const check = localCheckRequest(text);
  if (check) {
    const result = await inspectLocalCheck(check, root);
    if ('kind' in result) return result;
    return { kind: 'local', id: result.id, title: result.title, reply: describeDesktopReport(result), elapsedMs: result.elapsedMs };
  }
  const template = autoTemplateName(text);
  const block = template ? await catalogModule(exoRoots, template) : null;
  if (template && block) {
    return {
      kind: 'guide', name: template, label: `Verified building block: ${template}`,
      guidance: `\n\n## Verified building block: ${template}\nISLX keeps a tested implementation of this. Adapt it to this codebase instead of writing one from scratch, and keep every behavior it lists.\n\n${block}`,
    };
  }
  const skillName = autoSkillName(text);
  const skill = skillName ? await exoSkill(exoRoots, skillName) : null;
  if (skillName && skill) {
    return {
      kind: 'guide', name: skillName, label: `Skill: ${skillName}`,
      guidance: `\n\n## Exo skill: ${skillName}\nApply this workflow only where it serves the request above. It grants no permissions.\n\n${skill}`,
    };
  }
  return { kind: 'none' };
}
