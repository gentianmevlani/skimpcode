/**
 * Grammar resolver (`resolver: 'grammar'`): deterministic, no model, no clock
 * beyond the injected `now`.
 *
 *   utterance -> write-verb guard -> range phrase -> project mention -> content tokens
 *   -> per-widget coverage = content tokens whose concepts meet the widget's tag concepts
 *   -> >= 0.8 and unique: plan · 0.5-0.8 or tie: ambiguous (<= 3) · < 0.5: no_widget
 *
 * Range words only break ties (they are params, not subjects), except when the
 * utterance has no other content ("what's on today").
 */
import type { MorphOutcome, MorphPlan, WidgetCatalog, WidgetSpec } from '../../contracts/src/index';

import { describeRange, extractRange, sameRange, type DateRange } from './date-range.js';
import { STOPWORDS, conceptsOf, isWriteRequest, normalizeText, singular, tagConcepts, tokens } from './vocabulary.js';

export const PLAN_THRESHOLD = 0.8;
export const AMBIGUOUS_THRESHOLD = 0.5;
export const MAX_SUGGESTIONS = 3;

export interface MorphProject { id: string; name: string }

export interface GrammarContext {
  /** Clock for named periods ("last month") and the explanation label. Tests pin it. */
  now?: Date;
  /** Tenant time zone. Default UTC. */
  timeZone?: string;
  /** Projects the owner can name. A mention that matches none is `unsupported_param`. */
  projects?: readonly MorphProject[];
}

export interface WidgetScore { widgetId: string; coverage: number; tieBreak: number }

/** Everything the grammar learned; the model resolver reuses it. */
export interface GrammarAnalysis {
  utterance: string;
  write: boolean;
  range?: DateRange;
  rangeConcept?: string;
  /** Raw project words the owner used, if any. */
  projectMention?: string;
  content: string[];
  scores: WidgetScore[];
}

const PREPOSITIONS = new Set(['for', 'on', 'at']);
const MENTION_NOISE = new Set(['project', 'job', 'site', 'the', 'a', 'an', 'our', 'my']);

function catalogConcepts(catalog: WidgetCatalog): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const w of catalog.widgets) out.set(w.id, new Set(w.tags.flatMap(tagConcepts)));
  return out;
}

function isVocabulary(tok: string, vocab: Set<string>): boolean {
  return STOPWORDS.has(tok) || conceptsOf(tok).some((c) => vocab.has(c));
}

/** "budget vs actual on the Maple Street project" -> "maple street". Words that are catalog vocabulary are not a name. */
function findProjectMention(words: string[], vocab: Set<string>): { mention?: string; rest: string[] } {
  for (let i = 0; i < words.length; i++) {
    if (!PREPOSITIONS.has(words[i]!)) continue;
    const tail = words.slice(i + 1);
    const nameWords = tail.filter((w) => !MENTION_NOISE.has(w) && !isVocabulary(w, vocab));
    if (nameWords.length === 0) continue;
    // A name is the run of non-vocabulary words; keep whatever vocabulary followed it as content.
    const used = new Set(nameWords);
    return { mention: nameWords.join(' '), rest: [...words.slice(0, i), ...tail.filter((w) => !used.has(w) && !MENTION_NOISE.has(w))] };
  }
  return { rest: words };
}

export function analyze(utterance: string, catalog: WidgetCatalog, ctx: GrammarContext = {}): GrammarAnalysis {
  const now = ctx.now ?? new Date();
  const write = isWriteRequest(utterance);
  const normalized = normalizeText(utterance);
  const { range, concept: rangeConcept, rest } = extractRange(normalized, now, ctx.timeZone);
  const concepts = catalogConcepts(catalog);
  const vocab = new Set([...concepts.values()].flatMap((s) => [...s]));
  const { mention, rest: words } = findProjectMention(tokens(rest), vocab);

  let content = words.filter((w) => !STOPWORDS.has(w) && !STOPWORDS.has(singular(w)));
  const tieConcepts = rangeConcept ? [rangeConcept] : [];
  if (content.length === 0 && rangeConcept) content = [rangeConcept];

  const scores: WidgetScore[] = catalog.widgets.map((w) => {
    const have = concepts.get(w.id)!;
    const hits = content.filter((tok) => (tok === rangeConcept ? [tok] : conceptsOf(tok)).some((c) => have.has(c))).length;
    return {
      widgetId: w.id,
      coverage: content.length ? hits / content.length : 0,
      tieBreak: tieConcepts.filter((c) => have.has(c)).length,
    };
  });
  scores.sort((a, b) => b.coverage - a.coverage || b.tieBreak - a.tieBreak);
  return { utterance, write, range, rangeConcept, projectMention: mention, content, scores };
}

function suggestionsFrom(scores: WidgetScore[], min: number): string[] {
  return scores.filter((s) => s.coverage > 0 && s.coverage >= min).slice(0, MAX_SUGGESTIONS).map((s) => s.widgetId);
}

function bindingFor(spec: WidgetSpec, param: string) {
  return spec.paramBindings.find((b) => b.param === param);
}

function matchProject(mention: string, projects: readonly MorphProject[] = []): MorphProject | 'none' | 'many' {
  const want = mention.split(' ');
  const hits = projects.filter((p) => {
    const have = tokens(normalizeText(p.name));
    return want.every((w) => have.includes(w) || have.includes(singular(w)));
  });
  if (hits.length === 1) return hits[0]!;
  return hits.length === 0 ? 'none' : 'many';
}

export type ParamCheck =
  | { ok: true; params: Record<string, unknown>; projectName?: string }
  | { ok: false };

/**
 * Apply the owner's range / project to a widget's bindings. A `user-*` binding takes
 * the owner's value; a `fixed` binding only accepts its own default; a param the
 * widget does not bind is `unsupported_param` (Morph will not show unfiltered data
 * under a filtered request).
 */
export function bindParams(
  spec: WidgetSpec,
  wanted: { range?: DateRange; project?: { id: string; name: string } },
): ParamCheck {
  const params: Record<string, unknown> = { ...spec.defaultParams };
  if (wanted.range !== undefined) {
    const b = bindingFor(spec, 'range');
    if (!b) return { ok: false };
    if (b.from === 'fixed') { if (!sameRange(wanted.range, spec.defaultParams.range)) return { ok: false }; }
    else if (b.from === 'user-range') params.range = wanted.range;
    else return { ok: false };
  }
  if (wanted.project !== undefined) {
    const b = bindingFor(spec, 'project');
    if (!b || b.from !== 'user-project') return { ok: false };
    params.project = wanted.project.id;
  }
  return { ok: true, params, projectName: wanted.project?.name };
}

export function explain(spec: WidgetSpec, params: Record<string, unknown>, projectName: string | undefined, ctx: GrammarContext): string {
  const parts = [`Showing '${spec.title}' from ${spec.viewId}`];
  const range = params.range;
  if (range !== undefined) parts.push(`for ${describeRange(range as DateRange, ctx.now ?? new Date(), ctx.timeZone)}`);
  if (projectName) parts.push(`on ${projectName}`);
  return parts.join(' ');
}

/** Build a plan for `spec`, or say which param cannot be honored. */
export function planFor(
  spec: WidgetSpec,
  a: GrammarAnalysis,
  ctx: GrammarContext,
  meta: { resolver: MorphPlan['resolver']; confidence: number; alternatives: string[]; range?: DateRange; projectMention?: string },
): MorphOutcome {
  let project: MorphProject | undefined;
  const mention = meta.projectMention ?? a.projectMention;
  if (mention !== undefined) {
    const m = matchProject(mention, ctx.projects);
    if (m === 'none' || m === 'many') return { ok: false, reason: 'unsupported_param', suggestions: [spec.id] };
    project = m;
  }
  const bound = bindParams(spec, { range: meta.range ?? a.range, project });
  if (!bound.ok) return { ok: false, reason: 'unsupported_param', suggestions: [spec.id] };
  return {
    ok: true,
    plan: {
      utterance: a.utterance,
      widgetId: spec.id,
      viewId: spec.viewId,
      params: bound.params,
      confidence: Math.round(meta.confidence * 100) / 100,
      explanation: explain(spec, bound.params, bound.projectName, ctx),
      resolver: meta.resolver,
      alternatives: meta.alternatives,
    },
  };
}

export function resolveGrammar(utterance: string, catalog: WidgetCatalog, ctx: GrammarContext = {}): MorphOutcome {
  return resolveFromAnalysis(analyze(utterance, catalog, ctx), catalog, ctx);
}

export function resolveFromAnalysis(a: GrammarAnalysis, catalog: WidgetCatalog, ctx: GrammarContext): MorphOutcome {
  // Read-only: a request to change anything never selects a widget.
  if (a.write) return { ok: false, reason: 'no_widget', suggestions: [] };
  const [best, second] = a.scores;
  if (!best || best.coverage < AMBIGUOUS_THRESHOLD) {
    return { ok: false, reason: 'no_widget', suggestions: suggestionsFrom(a.scores, 0) };
  }
  const tied = second !== undefined && second.coverage === best.coverage && second.tieBreak === best.tieBreak;
  if (best.coverage < PLAN_THRESHOLD || tied) {
    return { ok: false, reason: 'ambiguous', suggestions: suggestionsFrom(a.scores, AMBIGUOUS_THRESHOLD) };
  }
  // Won on a tie-break (same coverage, better range fit): still a plan, at lower confidence.
  const confidence = second !== undefined && second.coverage === best.coverage ? best.coverage * 0.85 : best.coverage;
  const spec = catalog.widgets.find((w) => w.id === best.widgetId)!;
  const alternatives = a.scores.slice(1).filter((s) => s.coverage >= AMBIGUOUS_THRESHOLD).slice(0, MAX_SUGGESTIONS).map((s) => s.widgetId);
  return planFor(spec, a, ctx, { resolver: 'grammar', confidence, alternatives });
}
