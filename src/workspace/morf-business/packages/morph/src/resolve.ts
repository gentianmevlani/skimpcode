/**
 * resolveMorph: the one entry point. Grammar first; the model only on `ambiguous`,
 * only if a chooser was injected, and only within the session's call budget.
 */
import type { MorphOutcome, WidgetCatalog } from '../../contracts/src/index';

import { analyze, resolveFromAnalysis, type GrammarContext } from './grammar.js';
import { acceptChoice, choiceRequest, type CatalogChooser } from './model.js';

/** Names in the desktop's canonical telemetry schema (apps/desktop/shared/telemetry-events.ts). */
export type MorphEventName = 'morph_resolved' | 'morph_unresolved' | 'morph_model_resolved';
export type MorphEventProps = Record<string, string | boolean>;
export type MorphEventSink = (event: MorphEventName, props: MorphEventProps) => void;

/** Cost guard: model calls are counted per session and capped. */
export class MorphSession {
  modelCalls = 0;
  constructor(readonly maxModelCalls = 20) {}
  canCallModel(): boolean { return this.modelCalls < this.maxModelCalls; }
}

export interface MorphContext extends GrammarContext {
  chooser?: CatalogChooser;
  session?: MorphSession;
  onEvent?: MorphEventSink;
}

function emit(ctx: MorphContext, event: MorphEventName, props: MorphEventProps): void {
  try { ctx.onEvent?.(event, props); } catch { /* analytics never breaks morph */ }
}

function report(ctx: MorphContext, outcome: MorphOutcome): MorphOutcome {
  if (outcome.ok) emit(ctx, 'morph_resolved', { resolver: outcome.plan.resolver, widget: outcome.plan.widgetId });
  else emit(ctx, 'morph_unresolved', { reason: outcome.reason });
  return outcome;
}

export async function resolveMorph(utterance: string, catalog: WidgetCatalog, ctx: MorphContext = {}): Promise<MorphOutcome> {
  const a = analyze(utterance, catalog, ctx);
  const grammar = resolveFromAnalysis(a, catalog, ctx);
  if (grammar.ok || grammar.reason !== 'ambiguous' || !ctx.chooser) return report(ctx, grammar);
  const session = ctx.session ?? new MorphSession();
  if (!session.canCallModel()) return report(ctx, grammar);

  session.modelCalls += 1;
  let raw: unknown;
  try {
    raw = await ctx.chooser(choiceRequest(a, catalog, grammar.suggestions));
  } catch {
    emit(ctx, 'morph_model_resolved', { accepted: false });
    return report(ctx, grammar);
  }
  const verdict = acceptChoice(raw, a, catalog, ctx, grammar);
  emit(ctx, 'morph_model_resolved', { accepted: verdict.accepted });
  return report(ctx, verdict.outcome);
}
