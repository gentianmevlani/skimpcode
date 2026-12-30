/**
 * Model resolver (`resolver: 'model'`). Used ONLY when the grammar says `ambiguous`.
 *
 * The model is a chooser, not a generator: it is shown catalog ids, titles, tags and
 * the param schema, and must answer `{ widgetId, params }`. Whatever comes back is
 * untrusted: it is parsed with a zod schema built from THIS catalog (an id outside it
 * fails the enum), params go through the same bindings as the grammar, and anything
 * that fails is never shown. Out-of-catalog id -> `no_widget`.
 *
 * Morph does not import a model SDK. The caller injects a `CatalogChooser`
 * (in the app: `chooseFromCatalog` from @wholestack/model-adapter, run where the keys live).
 */
import { z } from 'zod';
import type { MorphOutcome, WidgetCatalog } from '../../contracts/src/index';

import { DateRangeSchema } from './date-range.js';
import { planFor, type GrammarAnalysis, type GrammarContext } from './grammar.js';

export const NO_CHOICE = 'none';

export interface CatalogChoiceOption { id: string; title: string; tags: string[]; params: { name: string; from: string }[] }

export interface CatalogChoiceRequest {
  utterance: string;
  options: CatalogChoiceOption[];
  /** Ids the grammar narrowed to; the model may still pick any catalog id. */
  shortlist: string[];
  /** JSON Schema the reply must satisfy (enum of catalog ids + `none`). */
  responseSchema: Record<string, unknown>;
}

/** Returns the raw reply. Morph validates it; the chooser is not trusted. */
export type CatalogChooser = (request: CatalogChoiceRequest) => Promise<unknown>;

export function choiceResponseSchema(catalog: WidgetCatalog): Record<string, unknown> {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['widgetId', 'params'],
    properties: {
      widgetId: { type: 'string', enum: [...catalog.widgets.map((w) => w.id), NO_CHOICE] },
      params: {
        type: 'object',
        additionalProperties: false,
        properties: {
          range: {
            anyOf: [
              { type: 'string', enum: ['today', 'week', 'month', 'quarter', 'ytd', 'last_30d', 'next_30d'] },
              { type: 'object', additionalProperties: false, required: ['from', 'to'], properties: { from: { type: 'string' }, to: { type: 'string' } } },
            ],
          },
          project: { type: 'string', description: 'A project name the owner said, verbatim. Omit if none.' },
        },
      },
    },
  };
}

/** zod twin of `choiceResponseSchema`: the acceptance gate. */
export function choiceZodSchema(catalog: WidgetCatalog) {
  const ids = catalog.widgets.map((w) => w.id);
  return z.object({
    widgetId: z.enum([NO_CHOICE, ...ids] as [string, ...string[]]),
    params: z.object({ range: DateRangeSchema.optional(), project: z.string().min(1).max(120).optional() }).strict().default({}),
  }).strict();
}

export function choiceRequest(a: GrammarAnalysis, catalog: WidgetCatalog, shortlist: string[]): CatalogChoiceRequest {
  return {
    utterance: a.utterance.slice(0, 500),
    options: catalog.widgets.map((w) => ({ id: w.id, title: w.title, tags: [...w.tags], params: w.paramBindings.map((b) => ({ name: b.param, from: b.from })) })),
    shortlist,
    responseSchema: choiceResponseSchema(catalog),
  };
}

export type ModelVerdict =
  | { accepted: true; outcome: MorphOutcome }
  | { accepted: false; outcome: MorphOutcome; why: 'out_of_catalog' | 'invalid_reply' | 'declined' | 'chooser_failed' };

/**
 * Validate a raw chooser reply. Pure: tests drive it with hand-written replies.
 * `ambiguous` is what the grammar already returned; a declined choice falls back to it.
 */
export function acceptChoice(
  raw: unknown,
  a: GrammarAnalysis,
  catalog: WidgetCatalog,
  ctx: GrammarContext,
  ambiguous: MorphOutcome,
): ModelVerdict {
  const ids = new Set(catalog.widgets.map((w) => w.id));
  const rawId = typeof raw === 'object' && raw !== null ? (raw as { widgetId?: unknown }).widgetId : undefined;
  if (typeof rawId === 'string' && rawId !== NO_CHOICE && !ids.has(rawId)) {
    return { accepted: false, why: 'out_of_catalog', outcome: { ok: false, reason: 'no_widget', suggestions: ambiguous.ok ? [] : ambiguous.suggestions } };
  }
  const parsed = choiceZodSchema(catalog).safeParse(raw);
  if (!parsed.success) return { accepted: false, why: 'invalid_reply', outcome: ambiguous };
  if (parsed.data.widgetId === NO_CHOICE) return { accepted: false, why: 'declined', outcome: ambiguous };
  const spec = catalog.widgets.find((w) => w.id === parsed.data.widgetId)!;
  // The owner's own words outrank the model's: a range/project the grammar heard is kept.
  const outcome = planFor(spec, a, ctx, {
    resolver: 'model',
    confidence: Math.max(a.scores.find((s) => s.widgetId === spec.id)?.coverage ?? 0, 0.5),
    alternatives: (ambiguous.ok ? [] : ambiguous.suggestions).filter((id) => id !== spec.id),
    range: a.range ?? parsed.data.params.range,
    projectMention: a.projectMention ?? parsed.data.params.project?.toLowerCase(),
  });
  return outcome.ok ? { accepted: true, outcome } : { accepted: false, why: 'invalid_reply', outcome };
}
