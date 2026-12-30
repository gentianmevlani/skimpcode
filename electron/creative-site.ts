/**
 * A Create website, art-directed and checked before it ships.
 *
 * One agent works alone in the website's folder. It starts from a skeleton, one of WholeStack's showcase landing
 * pages (electron/site-showcases, catalogued in index.json), and rebuilds it for the brief with the rules of
 * tasteskill v2 (electron/site-taste, MIT): the idea from the subject, its own copy, photographs it generates, and
 * none of the devices that make a page read as generated. It declares what it built, skeleton included, in
 * ./site.json.
 *
 * Then SkimpCode measures the page itself in a real browser (the skill's inspector, at 1440, 768 and 390 px) and checks
 * the declaration plus those measurements against the ISL contract below with SkimpCode's own ISL evaluator. The page
 * ships only when every invariant holds. Otherwise the violations go back to the agent (at most twice) and the
 * best round is kept.
 *
 * Passing the measurements is the floor, not the grade (critique.md). Once they pass, a juror who did not build the
 * page scores the screenshots like an Awwwards juror (design 40, usability 30, creativity 20, content 10, with the
 * rubric's caps). SkimpCode does the arithmetic, and the page ships only at Site-of-the-Day level: 7.5 overall.
 *
 * No Electron here: the agent and the inspector are injected, which keeps it testable.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseIslxSource } from '../packages/core/isl-bridge.mjs';
import { evaluateAstExpr } from '../packages/core/challenger.mjs';

/** What "this website ships" means. The agent fills the plain fields; SkimpCode fills the [derived] ones by measuring. */
export const SITE_ISL = `domain IslxSite {
  version: "1.0.0"

  entity Section {
    id: String [max: 40]
    heading: String [max: 90]
  }

  entity Site {
    name: String [max: 60]
    skeleton: String [max: 60]
    idea: String [max: 240]
    live_thing: String [max: 200]
    primary_action: String [max: 40]
    sections: List<Section> [max: 12]
    skeleton_known: Boolean [derived]
    sections_missing: Int [derived]
    inspector_fails: Int [derived]
    pictures: Int [derived]
    moving: Int [derived]
    judged: Boolean [derived]
    jury: Int [derived]

    invariants {
      skeleton_known == true
      idea != ""
      live_thing != ""
      primary_action != ""
      sections.length >= 3
      all(sections, s => s.heading != "")
      sections_missing == 0
      inspector_fails == 0
      pictures >= 6
      moving >= 16
      judged == true
      jury >= 75
    }
  }
}
`;

export interface InspectFinding { readonly level: 'FAIL' | 'WARN'; readonly id: string; readonly width: number; readonly message: string; readonly fix: string; readonly alsoAt?: readonly number[] }
export interface InspectReport {
  readonly findings: readonly InspectFinding[];
  readonly viewports: readonly { readonly width: number; readonly motion?: { readonly elements?: number }; readonly metrics?: { readonly page?: { readonly realPictures?: number; readonly uiPictures?: number } } }[];
}
export type SiteVerdict = 'SHIP' | 'NO_SHIP';
/** The juror's scores (1–10, caps already applied) and the problems to fix first, most visible first. */
export interface JuryCard {
  readonly design: number; readonly usability: number; readonly creativity: number; readonly content: number;
  readonly seen: string; readonly caps: readonly string[]; readonly problems: readonly string[];
}
/** What the board shows: the overall SkimpCode computed and the subscores it came from. */
export interface JuryScore { readonly overall: number; readonly design: number; readonly usability: number; readonly creativity: number; readonly content: number }
/** Progress and outcome, kept on the board item. */
export interface SiteBuild { readonly stage: string; readonly round: number; readonly verdict?: SiteVerdict; readonly violations?: readonly string[]; readonly jury?: JuryScore }
export type SiteAgent = (prompt: string, cancel: AbortSignal, round: number) => Promise<string>;
export type SiteInspector = (dir: string, cancel: AbortSignal) => Promise<InspectReport>;
/** Scores the inspector's screenshots in `dir`; never the builder's own run. */
export type SiteJuror = (prompt: string, cancel: AbortSignal) => Promise<string>;

/** Site of the Day pages land at 7.5–8.0 from the real jury (critique.md §2). */
export const JURY_BAR = 7.5;
const clamp = (n: unknown) => Math.min(10, Math.max(1, typeof n === 'number' && Number.isFinite(n) ? n : 1));
/** Awwwards weights; SkimpCode does the arithmetic so a juror cannot round itself up. */
export function juryScore(card: JuryCard): JuryScore {
  const design = clamp(card.design), usability = clamp(card.usability), creativity = clamp(card.creativity), content = clamp(card.content);
  const overall = Math.round((0.4 * design + 0.3 * usability + 0.2 * creativity + 0.1 * content) * 10) / 10;
  return { overall, design, usability, creativity, content };
}

interface AstNode { readonly kind: string; readonly [k: string]: unknown }
interface Field { readonly name: string; readonly type: string; readonly annotations: Readonly<Record<string, unknown>> }
interface Entity { readonly name: string; readonly fields: readonly Field[]; readonly invariants: readonly { readonly expression: string; readonly ast: AstNode }[] }

/** Kinds the ISL evaluator really evaluates; it treats anything else as true, so the contract may use only these. */
const EVALUATED = new Set(['NumberLiteral', 'StringLiteral', 'BooleanLiteral', 'NullLiteral', 'ListExpr', 'Identifier', 'MemberExpr', 'IndexExpr', 'UnaryExpr', 'BinaryExpr', 'LogicalExpr', 'ConditionalExpr', 'QuantifierExpr']);
const evaluable = (node: unknown): boolean => !node || typeof node !== 'object'
  || ((typeof (node as AstNode).kind !== 'string' || EVALUATED.has((node as AstNode).kind)) && Object.values(node).every(evaluable));

let cached: readonly Entity[] | null = null;
const entities = (): readonly Entity[] => {
  if (cached) return cached;
  const r = parseIslxSource(SITE_ISL, 'site.islx') as { ok: boolean; errors: unknown[]; ast: { entities: Entity[] } | null };
  if (!r.ok || !r.ast) throw new Error(`The site contract does not parse: ${JSON.stringify(r.errors).slice(0, 300)}`);
  for (const e of r.ast.entities) for (const i of e.invariants) if (!evaluable(i.ast)) throw new Error(`Site contract: the ISL evaluator cannot evaluate \`${i.expression}\`.`);
  cached = r.ast.entities;
  return cached;
};

type Value = Record<string, unknown>;
function checkValue(e: Entity, v: unknown, path: string, out: string[]): void {
  if (!v || typeof v !== 'object' || Array.isArray(v)) { out.push(`${path} must be an object with ${e.fields.filter((f) => !f.annotations.derived).map((f) => f.name).join(', ')}.`); return; }
  const before = out.length;
  for (const f of e.fields) {
    const x = (v as Value)[f.name];
    const at = `${path}.${f.name}`;
    const max = typeof f.annotations.max === 'number' ? f.annotations.max : Infinity;
    const item = /^List<(.+)>$/.exec(f.type)?.[1];
    if (item) {
      if (!Array.isArray(x)) { out.push(`${at} must be a list.`); continue; }
      if (x.length > max) out.push(`${at} has ${x.length} items; at most ${max}.`);
      const inner = entities().find((n) => n.name === item);
      x.forEach((y, n) => { if (inner) checkValue(inner, y, `${at}[${n}]`, out); });
    } else if (f.type === 'String') {
      if (typeof x !== 'string') out.push(`${at} must be text.`);
      else if (x.length > max) out.push(`${at} is ${x.length} characters; at most ${max}.`);
    } else if (f.type === 'Int' && typeof x !== 'number') out.push(`${at} must be a number.`);
  }
  if (out.length > before) return; // invariants assume well-typed fields
  for (const inv of e.invariants) {
    if (!evaluateAstExpr(inv.ast, { bindings: v, newState: {}, oldState: {} })) out.push(`${path} breaks the rule \`${inv.expression}\`.`);
  }
}

/** The measured facts the contract's [derived] fields hold. */
export function measure(declared: Value, html: string, report: InspectReport, skeletons: ReadonlySet<string>, jury?: JuryScore): Value {
  const ids = new Set([...html.matchAll(/\sid\s*=\s*["']?([^"'\s>]+)/gi)].map((m) => m[1]));
  const sections = Array.isArray(declared.sections) ? (declared.sections as Value[]) : [];
  const wide = [...report.viewports].sort((a, b) => b.width - a.width)[0];
  const page = wide?.metrics?.page;
  return {
    ...declared,
    skeleton_known: skeletons.has(String(declared.skeleton ?? '')),
    sections_missing: sections.filter((s) => !ids.has(String(s?.id ?? ''))).length,
    inspector_fails: report.findings.filter((f) => f.level === 'FAIL').length,
    pictures: (page?.realPictures ?? 0) + (page?.uiPictures ?? 0),
    moving: wide?.motion?.elements ?? 0,
    judged: Boolean(jury),
    jury: jury ? Math.round(jury.overall * 10) : 0,
  };
}

const JURY_RULES = /`\(?(judged == true|jury >= 75)\)?`/;
/** checkSite's whole answer when everything measured holds and only the jury is left. */
export const NOT_JUDGED = 'The page has not been judged yet (`judged == true`).';

/**
 * Checks a declaration and a measured page against SITE_ISL. Violations come back as sentences an agent can act on.
 * Without `jury` the page has not been judged: the jury rules are reported only once everything measured holds.
 */
export function checkSite(declared: unknown, html: string, report: InspectReport, skeletons: ReadonlySet<string>, jury?: { readonly score: JuryScore; readonly card: JuryCard }): string[] {
  const out: string[] = [];
  const site = entities().find((e) => e.name === 'Site')!;
  if (!declared || typeof declared !== 'object' || Array.isArray(declared)) return ['site.json is missing or is not a JSON object.'];
  checkValue(site, measure(declared as Value, html, report, skeletons, jury?.score), 'Site', out);
  // The inspector's own findings say what to change, so they replace the bare count.
  const fails = report.findings.filter((f) => f.level === 'FAIL');
  const measured = [
    ...out.filter((v) => !v.includes('inspector_fails') && !JURY_RULES.test(v)),
    ...fails.map((f) => `[${f.id}] at ${[f.width, ...(f.alsoAt ?? [])].join(', ')} px: ${f.message} Fix: ${f.fix}`),
  ];
  if (measured.length || !out.some((v) => JURY_RULES.test(v))) return measured;
  if (!jury) return [NOT_JUDGED];
  // The juror's findings say what to change, so they replace the bare score.
  const s = jury.score;
  return [
    `The jury scored it ${s.overall.toFixed(1)} (design ${s.design}, usability ${s.usability}, creativity ${s.creativity}, content ${s.content}); it ships at ${JURY_BAR} (\`jury >= 75\`). Seen in one second: ${jury.card.seen || 'nothing in particular'}.`,
    ...jury.card.caps.map((c) => `Cap applied: ${c}`),
    ...jury.card.problems.map((p) => `Jury: ${p}`),
  ];
}

/** The screenshots the inspector wrote, in the order critique.md reads them. */
export function juryShots(dir: string): string[] {
  const at = join(dir, '.taste-skill', 'inspect');
  if (!existsSync(at)) return [];
  const files = readdirSync(at);
  const pick = (re: RegExp) => files.filter((f) => re.test(f)).sort().map((f) => join(at, f));
  return [...pick(/^desktop-fold\.jpg$/), ...pick(/^desktop-page-\d+\.jpg$/), ...pick(/^mobile-fold\.jpg$/), ...pick(/^mobile-page-\d+\.jpg$/)].slice(0, 12);
}

/** The juror's answer shape (Codex --output-schema). */
export const JURY_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['seen', 'design', 'usability', 'creativity', 'content', 'caps', 'problems'],
  properties: {
    seen: { type: 'string' },
    design: { type: 'number' }, usability: { type: 'number' }, creativity: { type: 'number' }, content: { type: 'number' },
    caps: { type: 'array', items: { type: 'string' } },
    problems: { type: 'array', items: { type: 'string' } },
  },
} as const;

export function juryPrompt(skill: string, brief: string, idea: string): string {
  return `You are an Awwwards juror. You did not build this website and you owe its builder nothing. The attached images are screenshots of it, measured in a real browser: the desktop first screen, desktop page sheets, then the phone. Judge only what the pictures show.
Brief it was built for: ${brief}
The idea its builder claims: ${idea || '(none given)'}

Read ${skill}/references/critique.md and ${skill}/references/tells.md. Make the fourteen passes of critique.md §1 on the screenshots, score the four criteria 1–10 as §2 describes, then apply every cap in §3 that the screenshots show (lower the capped criterion to the cap). Calibration: real Sites of the Day score 7.5–8.0 overall; most competent studio sites score 6–7; a generated page that reads as a kit is a 6. If your first instinct is 9, score again. Any device from tells.md you can see counts against design.
Answer with JSON only:
- seen: what you saw in one second, a few words
- design, usability, creativity, content: your capped scores
- caps: each cap you applied, as "criterion ≤ limit: why"
- problems: the top three problems, most visible first, each naming the screenshot it shows in and the fix, in a designer's words to a colleague (critique.md §4). Order them by critique.md §5: the idea first, motion last.`;
}

/** Runs the juror on the screenshots and reads its card; null when it gave no usable answer. */
export async function judgeSite(juror: SiteJuror, skill: string, brief: string, declared: unknown, cancel: AbortSignal): Promise<{ score: JuryScore; card: JuryCard } | null> {
  const idea = declared && typeof declared === 'object' && typeof (declared as Value).idea === 'string' ? String((declared as Value).idea) : '';
  const raw = await juror(juryPrompt(skill, brief, idea), cancel);
  const json = /\{[\s\S]*\}/.exec(raw)?.[0];
  const card = json ? (() => { try { return JSON.parse(json) as Partial<JuryCard>; } catch { return null; } })() : null;
  if (!card || typeof card.design !== 'number') return null;
  const list = (x: unknown) => (Array.isArray(x) ? x.filter((y): y is string => typeof y === 'string' && y.trim() !== '').slice(0, 6) : []);
  const full: JuryCard = {
    design: card.design, usability: Number(card.usability), creativity: Number(card.creativity), content: Number(card.content),
    seen: typeof card.seen === 'string' ? card.seen.slice(0, 120) : '', caps: list(card.caps), problems: list(card.problems).slice(0, 3),
  };
  return { score: juryScore(full), card: full };
}

const readJson = (file: string): unknown => { try { return JSON.parse(readFileSync(file, 'utf8')) as unknown; } catch { return null; } };

/** The skeleton a site declares when there is no showcase catalogue (the open-source build ships without one). */
export const BLANK_SKELETON = 'blank';

/** showcases: the catalogue folder, or null to start from a blank page. */
export function directorPrompt(skill: string, showcases: string | null, brief: string): string {
  const start = showcases
    ? `1. Skeleton. ${showcases}/index.json lists SkimpCode's showcase landing pages (id, title, headline); each page is ${showcases}/<id>/landing.html. Pick the one whose composition, section rhythm and motion best suit this subject (look at two or three, not all), copy its landing.html to ./index.html, and keep its structure, layout and motion code as the starting point.
2. Rebuild it for this brief. Replace every word, name, fact and picture. Find the idea in the subject (one sentence) and carry it through every section. Restructure sections the brief needs and the skeleton lacks. Then remove every device ${skill}/references/tells.md bans: the skeletons predate those rules and carry glass panels, monospace labels, 01/02/03 numbering, eyebrow labels, hairline rules, resting shadows, gradients and emoji. Close the gaps they leave; never fill them with another ornament.`
    : `1. Start from a blank ./index.html: there is no skeleton. Choose the composition, section rhythm and motion that suit this subject.
2. Build it for this brief. Find the idea in the subject (one sentence) and carry it through every section. Use none of the devices ${skill}/references/tells.md bans (glass panels, monospace labels, 01/02/03 numbering, eyebrow labels, hairline rules, resting shadows, gradients, emoji), and never replace one with another ornament.`;
  return `You are the art director and front-end developer of one website, working alone in this folder. Work fast: one pass, decided, no research detours.
Brief: ${brief}
Where the brief leaves facts out, decide them and keep going: nobody will answer questions.

${start} Read ${skill}/references/critique.md §3 (caps) and copy.md §6: the page is scored on them.
3. Pictures: generate every photograph with your image generation tool, six to eight of them, of this subject's own world (its place, its people, its things), in one light and one grade; save each in ./assets/ and use it as assets/<file>. No found, stock or hotlinked pictures, and no remaining picture from the skeleton.
- One file: ./index.html with its CSS and JS inline. Fonts from Google Fonts or Fontshare. Run node ${skill}/scripts/lint.mjs index.html once and fix what it reports. Do not run inspect.mjs: SkimpCode measures the page in a real browser and an independent juror scores it.
- Last, write ./site.json, your declaration. SkimpCode checks it, together with its own measurements of the page, against this ISL contract:
${SITE_ISL}
site.json holds only the fields that are not [derived]: {"name", "skeleton" (${showcases ? 'the showcase id you started from' : `"${BLANK_SKELETON}"`}), "idea" (your idea sentence), "live_thing", "primary_action", "sections": [{"id", "heading"}]}. Each section id is the id of a <section> in index.html.
Reply with one line: the skeleton you started from and your idea sentence.`;
}

export function fixPrompt(skill: string, brief: string, violations: readonly string[]): string {
  return `You built the website in this folder (./index.html, ./site.json) for this brief: ${brief}
It follows the rules in ${skill}/references (tells.md, critique.md). New pictures, if you need them, come from your image generation tool, saved in ./assets/.

SkimpCode measured the page in a real browser and checked it against its ISL site contract (every Site invariant must hold, and the inspector must find no FAIL). It does not ship yet:
${violations.map((v) => `- ${v}`).join('\n')}

Lines starting "Jury:" come from an independent Awwwards juror who scored those screenshots with ${skill}/references/critique.md; the page ships at ${JURY_BAR} overall. Fix in the order of critique.md §5: when the idea is the problem, change the concept, not the details, and never fill a gap with an ornament from references/tells.md.
Screenshots at 1440, 768 and 390 px are in .taste-skill/inspect/: look at them before you change anything. Fix every item above without dropping the direction, the idea or any content, keep site.json true to the page, and do not run inspect.mjs yourself. Reply with one line saying what you changed.`;
}

/**
 * Builds, measures, judges and checks; repairs up to `rounds - 1` times. Keeps the best round: fewest measured
 * violations first, then the higher jury score. The jury sits only once the measurements pass (a FAIL caps the
 * score at 6.0 anyway), so a juror run is never spent on a page the meter already rejects.
 */
export async function buildSite(opts: {
  readonly dir: string;
  readonly prompt: string;
  readonly skill: string;
  /** The showcase skeletons: a folder per id, catalogued in index.json. */
  readonly showcases: string;
  readonly agent: SiteAgent;
  readonly inspect: SiteInspector;
  readonly juror: SiteJuror;
  readonly cancel: AbortSignal;
  readonly onProgress: (build: SiteBuild) => void;
  readonly rounds?: number;
}): Promise<SiteBuild> {
  const { dir, prompt, skill, showcases, agent, inspect, juror, cancel, onProgress } = opts;
  const skeletons = new Set((readJson(join(showcases, 'index.json')) as { id?: string }[] | null ?? []).map((e) => String(e?.id ?? '')));
  const blank = skeletons.size === 0; // no catalogue: the page starts from scratch and declares the blank skeleton
  if (blank) skeletons.add(BLANK_SKELETON);
  const rounds = opts.rounds ?? 3;
  const page = join(dir, 'index.html');
  const decl = join(dir, 'site.json');
  type Round = { violations: string[]; measured: number; jury?: JuryScore; html: string; json: string };
  const better = (a: Round, b: Round) => a.measured < b.measured || (a.measured === b.measured && (a.jury?.overall ?? 0) >= (b.jury?.overall ?? 0));
  let best: Round | null = null;
  let ran = 0;
  const done = (b: Round, round: number, extra: string[] = []): SiteBuild => ({
    stage: 'Done', round, verdict: b.violations.length || extra.length ? 'NO_SHIP' : 'SHIP', violations: [...b.violations, ...extra], ...(b.jury ? { jury: b.jury } : {}),
  });
  for (let round = 1; round <= rounds; round++) {
    if (cancel.aborted) throw new Error('Cancelled.');
    ran = round;
    onProgress({ stage: round === 1 ? 'Art-directing and building' : `Fixing (round ${round})`, round });
    try {
      await agent(round === 1 ? directorPrompt(skill, blank ? null : showcases, prompt) : fixPrompt(skill, prompt, best!.violations), cancel, round);
    } catch (err) {
      if (round === 1 || cancel.aborted) throw err;
      break; // a failed repair keeps the best page so far
    }
    if (!existsSync(page)) {
      if (round === 1) throw new Error('The agent did not write index.html.');
      break;
    }
    onProgress({ stage: 'Measuring in a real browser', round });
    const html = readFileSync(page, 'utf8');
    const declared = readJson(decl);
    let violations: string[];
    let jury: { score: JuryScore; card: JuryCard } | null = null;
    let doing = 'measure';
    try {
      const report = await inspect(dir, cancel);
      violations = checkSite(declared, html, report, skeletons);
      if (violations.length === 1 && violations[0] === NOT_JUDGED) {
        doing = 'judge';
        onProgress({ stage: 'Judging like an Awwwards juror', round });
        jury = await judgeSite(juror, skill, prompt, declared, cancel);
        if (!jury) throw new Error('the jury gave no usable score');
        violations = checkSite(declared, html, report, skeletons, jury);
      }
    } catch (err) {
      if (cancel.aborted) throw err;
      // Nothing the agent can fix: report it and stop.
      const reason = err instanceof Error ? err.message : String(err);
      const kept: Round = best ?? { violations: [], measured: 0, html: '', json: '' };
      return done(kept, round, [`SkimpCode could not ${doing} the page: ${reason}`]);
    }
    const now: Round = { violations, measured: jury ? 0 : violations.length, ...(jury ? { jury: jury.score } : {}), html, json: existsSync(decl) ? readFileSync(decl, 'utf8') : '' };
    if (!best || better(now, best)) best = now;
    else { writeFileSync(page, best.html); if (best.json) writeFileSync(decl, best.json); } // the repair made it worse
    if (best.jury) onProgress({ stage: `Jury ${best.jury.overall.toFixed(1)}`, round, jury: best.jury });
    if (!best.violations.length) break;
  }
  return done(best!, ran);
}
