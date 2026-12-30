/**
 * Whether the owner described a customer instead of naming one: "new customer, the guy with the red F-150", "add the
 * lady from the bakery as a customer" (a customer by description), or "the red F-150 guy is Tom Reyes", "the bakery
 * lady's number is 555 0142" (a description gaining a name, number or email later).
 *
 * A question is never one, and neither is adding a customer by name ("add a customer Rivera Residence"): that already
 * works and stays the write it is. Only a phrase that reads as a person described (a role word like guy or lady, or
 * "the one with / from ...") counts.
 */

export type NicknameRequest =
  | { readonly kind: 'add'; readonly description: string }
  | { readonly kind: 'upgrade'; readonly description: string; readonly name: string | null; readonly phone: string | null; readonly email: string | null };

/** Words that say who, so a phrase made of them describes a person. */
export const ROLE_WORDS = /\b(?:guys?|men|man|dudes?|fell(?:a|as)|gentlem[ae]n|boys?|lady|ladies|women|woman|gals?|girls?|kids?|drivers?|owners?|couple|person|people|folks|regulars?|mechanics?|baker|neighbou?rs?)\b/i;
const ARTICLE = /^(?:the|a|an|that|this)\s+/i;
const QUESTION = /^(?:what|who|whom|whose|how|when|where|why|which|did|do|does|is|are|was|were|has|have|had|can|could|should|would|will|show|tell|list|find)\b/i;
const POLITE = /^(?:please\s+)?(?:(?:can|could|would|will) you\s+(?:please\s+)?)?/i;

/** Whether a phrase reads as a person described rather than named. */
export function describes(phrase: string): boolean {
  const p = phrase.trim();
  if (p.split(/\s+/).length < 2 && !ROLE_WORDS.test(p)) return false;
  if (ROLE_WORDS.test(p)) return true;
  return ARTICLE.test(p) && /\b(?:with|from|who|that|at the|in the|driving|owns|drives)\b/i.test(p);
}

/** The description as the owner sees it as a name: no leading "the", first letter up. "the guy with the red F-150" -> "Guy with the red F-150". */
export function tidyDescription(description: string): string {
  const d = description.trim().replace(/\s+/g, ' ').replace(/[.!,;]+$/, '').replace(ARTICLE, '');
  return d ? d.charAt(0).toUpperCase() + d.slice(1) : d;
}

const clean = (s: string): string => s.trim().replace(/[.!]+$/, '').trim();

const ADD_AFTER = /^(?:add|create|make|save|put|log|start|record|enter)\s+(?:(?:a|an|another|one)\s+)?(?:new\s+)?(?:customer|client)s?\s*(?:[,:\-–—]|called|named|as|for)?\s*(.+)$/i;
const NEW_AFTER = /^(?:new|another)\s+(?:customer|client)\s*[,:\-–—]?\s*(.+)$/i;
const ADD_AS = /^(?:add|save|put|log|create|record|enter)\s+(.+?)\s+(?:as|to)\s+(?:a\s+|my\s+|the\s+)?(?:new\s+)?(?:customers?|clients?)(?:\s+list)?$/i;

const NAME = "[A-Z][\\w'’.-]*(?:\\s+[A-Z][\\w'’.-]*){0,2}";
const NAMED = new RegExp(`^(.+?)\\s+(?:is|=|'s|’s)\\s+(?:(?:called|named)\\s+)?(${NAME})$`);
const NAMED_LOWER = /^(.+?)\s+is\s+(?:called|named)\s+(.+)$/i;
const NAME_IS = /^(.+?)(?:'s|’s)\s+name\s+is\s+(.+)$/i;
const PHONE = /^(.+?)(?:'s|’s)?\s+(?:(?:phone|cell|mobile|contact)\s+)?(?:number|phone|cell|mobile)\s+(?:is\s+)?(\+?\d[\d\s().-]{5,}\d)$/i;
const EMAIL = /^(.+?)(?:'s|’s)?\s+e-?mail(?:\s+address)?\s+is\s+([^\s@]+@[^\s@]+\.[^\s@]+)$/i;

const digits = (s: string): number => s.replace(/\D/g, '').length;

export function nicknameRequest(words: string): NicknameRequest | null {
  const said = clean(words.replace(/\s+/g, ' ')).replace(POLITE, '');
  if (!said || words.trim().endsWith('?') || QUESTION.test(said)) return null;

  const added = ADD_AFTER.exec(said) ?? NEW_AFTER.exec(said) ?? ADD_AS.exec(said);
  // "Add a customer named Baker": a name was given, so the plain add-a-customer path has it ("baker" alone would read as a
  // description, being a role word).
  if (added && /\b(?:customer|client)s?\s+(?:called|named)\s/i.test(said)) return null;
  if (added) {
    const description = clean(added[1]!.replace(/^(?:called|named|as)\s+/i, ''));
    return description && describes(description) ? { kind: 'add', description } : null;
  }

  const fields = (subject: string, name: string | null, phone: string | null, email: string | null): NicknameRequest | null => {
    const description = subject.trim().replace(/^(?:that|this)\s+/i, '');
    if (!describes(description)) return null;
    return { kind: 'upgrade', description, name, phone, email };
  };
  let m: RegExpExecArray | null;
  if ((m = PHONE.exec(said)) && digits(m[2]!) >= 7) return fields(m[1]!, null, m[2]!.trim(), null);
  if ((m = EMAIL.exec(said))) return fields(m[1]!, null, null, m[2]!.toLowerCase());
  if ((m = NAME_IS.exec(said)) ?? (m = NAMED_LOWER.exec(said))) return fields(m[1]!, clean(m[2]!), null, null);
  if ((m = NAMED.exec(said))) return fields(m[1]!, clean(m[2]!), null, null);
  return null;
}
