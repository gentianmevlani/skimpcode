/** A "Request a widget" entry for docs/widget-requests.jsonl (Lane 3's backlog). Pure; no fs. */
import type { MorphOutcome } from '../../contracts/src/index';

export interface WidgetRequestEntry {
  at: string;
  blueprintId: string;
  utterance: string;
  reason: 'no_widget' | 'ambiguous' | 'unsupported_param';
  suggestions: string[];
}

export function widgetRequestEntry(
  utterance: string,
  outcome: Extract<MorphOutcome, { ok: false }>,
  blueprintId: string,
  now = new Date(),
): WidgetRequestEntry {
  return { at: now.toISOString(), blueprintId, utterance: utterance.trim().slice(0, 500), reason: outcome.reason, suggestions: outcome.suggestions };
}
