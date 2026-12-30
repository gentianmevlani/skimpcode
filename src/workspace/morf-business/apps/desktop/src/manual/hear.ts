import type { Entry } from './entries';
import { findEntry } from './find';

/**
 * What the owner (or staff) said about the shop manual. A save needs an explicit start ("remember: ...", "for the
 * manual: ...", "how to close up: ...", "to close up, you ...", "the spare key is in ..."). An ask is claimed only when
 * the saved manual holds a match, so "how are sales doing" and "where is the Henderson order" stay Morf's business
 * answers. "Show the manual" opens it. Anything else is null.
 */
export type ManualRequest =
  | { readonly kind: 'save'; readonly text: string }
  | { readonly kind: 'ask'; readonly question: string }
  | { readonly kind: 'open' };

const OPEN = /^(?:show|open|pull up|bring up|see)\s+(?:me\s+)?(?:the|my|our)?\s*(?:shop\s+|staff\s+)?manual$/;
const SAVE_LEAD = /^(?:remember(?:\s+that)?|for the manual|add to the manual|put (?:this )?in the manual|note for the manual)\s*[:,\-]?\s*(.+)$/;
const SAVE_HOW = /^how to\s+[^:,\-?]{2,40}\s*[:\-]\s*\S/;
const SAVE_TO = /^to\s+[^,:?]{2,40}\s*,\s*(?:you|we|first|just)\b/;
// Things that are the business's own data, not the shop's habits: never a "fact" to keep.
const BUSINESS = /\b(?:sales?|orders?|revenue|invoices?|customers?|clients?|profit|payroll|stock|money|cash|balance)\b/;
const SAVE_FACT = /^(?:the|our|my)\s+(?:[\w' -]{2,30}?)\s+(?:is|are)\s+(?:(?:in|at|under|on|behind|inside|next to|by|above|below|near)\s+\S|\S*\d)/;
const SAVE_CODE = /^(?:the|our|my)\s+[\w' -]{2,30}?\s+(?:code|password|passcode|combination|pin)\s+is\s+\S/;
const SAVE_WHEN = /^(?:when|if)\s+the\s+[^,]{2,40},\s*\S/;

const QUESTION = /^(?:how (?:do|does|should|can|would) (?:i|we|you|someone|staff|they|one)\b|how to\b|where(?:'s|s| is| are| do| does| did| can| should| would)\b|what(?:'s|s| is| are| do| does| should)\b|who (?:do|should|does|can)\b|when (?:do|does|should) (?:i|we|you)\b|which\b)/;
// Questions about the numbers, unless they ask how something is done.
const DATA = /\bhow (?:many|much|are|is)\b|\b(?:today|yesterday|this (?:week|month|year)|last (?:week|month))\b|\b(?:sales|revenue|profit|owe|owes|owed|balance)\b/;
const PROCEDURE = /^how (?:do|should|can|would) (?:i|we|you)\b|^how to\b/;

const squash = (words: string): string => words.trim().toLowerCase().replace(/[’]/g, "'").replace(/^(?:hey |hi |ok |okay )?morf[,:]?\s+/, '').replace(/\s+/g, ' ');

export function manualRequest(words: string, entries: readonly Entry[] = []): ManualRequest | null {
  const said = squash(words).replace(/[.!]+$/, '');
  if (!said) return null;
  if (OPEN.test(said)) return { kind: 'open' };

  const original = words.trim().replace(/^(?:hey |hi |ok |okay )?morf[,:]?\s+/i, '');
  const lead = said.match(SAVE_LEAD);
  if (lead) {
    const text = original.replace(/^(?:remember(?:\s+that)?|for the manual|add to the manual|put (?:this )?in the manual|note for the manual)\s*[:,\-]?\s*/i, '').trim();
    return text ? { kind: 'save', text } : null;
  }
  if (SAVE_HOW.test(said) || SAVE_TO.test(said) || SAVE_CODE.test(said)) return { kind: 'save', text: original };
  const subject = said.split(/\s+(?:is|are)\s+/)[0] ?? '';
  if ((SAVE_FACT.test(said) || SAVE_WHEN.test(said)) && !QUESTION.test(said) && !BUSINESS.test(subject)) return { kind: 'save', text: original };

  const question = said.replace(/\?+$/, '').trim();
  if (QUESTION.test(question) || said.endsWith('?')) {
    if (DATA.test(question) && !PROCEDURE.test(question)) return null;
    if (findEntry(question, entries).kind !== 'none') return { kind: 'ask', question };
  }
  return null;
}
