/**
 * What the owner can say or press in the Payroll maker, as acts: the vocabulary the routine watcher records
 * (src/routines, PAYROLL_RULES) and the maker's executor runs. Nothing here pays anyone: 'paid' only marks the period
 * paid, as the Mark paid button does.
 */
import type { OvertimePreset } from './pay-model';

export type ExtraKind = 'tips' | 'bonus' | 'commission' | 'reimbursement' | 'deduction';

export type PayrollAct =
  | { readonly kind: 'period'; readonly which: 'this' | 'last' | 'next' }
  | { readonly kind: 'hoursFrom'; readonly from: 'timesheet' | 'schedule' }
  | { readonly kind: 'overtime'; readonly preset: OvertimePreset }
  | { readonly kind: 'extra'; readonly person: string; readonly what: ExtraKind; readonly cents: number; readonly note?: string }
  /** "Maya is $18 an hour on the register and $22 in the kitchen". */
  | { readonly kind: 'rates'; readonly person: string; readonly rates: readonly { readonly role: string; readonly cents: number }[] }
  /** "Everyone earns an hour off every 30 they work, up to 40". `person` is a name or 'everyone'. */
  | { readonly kind: 'pto'; readonly person: string; readonly earn: number; readonly every: number; readonly cap: number | null }
  /** "How much PTO does Sam have?" */
  | { readonly kind: 'ptoAsk'; readonly person: string }
  | { readonly kind: 'approve' }
  | { readonly kind: 'reopen' }
  | { readonly kind: 'stubs' }
  | { readonly kind: 'csv' }
  | { readonly kind: 'pdf' }
  | { readonly kind: 'paid' };

const PAYROLL_KINDS = new Set(['period', 'hoursFrom', 'overtime', 'extra', 'rates', 'pto', 'ptoAsk', 'approve', 'reopen', 'stubs', 'csv', 'pdf', 'paid']);
/** Acts about one person's pay this period or their setup: done when said, never kept in a routine (they change). */
export const PERSONAL_ACTS: ReadonlySet<string> = new Set(['extra', 'rates', 'pto', 'ptoAsk']);
/** An act from a kept routine, checked before it runs: only what this maker knows. */
export function asPayrollAct(v: unknown): PayrollAct | null {
  if (!v || typeof v !== 'object' || !PAYROLL_KINDS.has((v as { kind?: string }).kind ?? '')) return null;
  const a = v as Record<string, unknown>;
  switch (a.kind) {
    case 'period': return a.which === 'this' || a.which === 'last' || a.which === 'next' ? { kind: 'period', which: a.which } : null;
    case 'hoursFrom': return a.from === 'timesheet' || a.from === 'schedule' ? { kind: 'hoursFrom', from: a.from } : null;
    case 'overtime': return ['federal', 'california', 'daily', 'none'].includes(a.preset as string) ? { kind: 'overtime', preset: a.preset as OvertimePreset } : null;
    case 'extra':
      return typeof a.person === 'string' && ['tips', 'bonus', 'commission', 'reimbursement', 'deduction'].includes(a.what as string) && typeof a.cents === 'number' && Number.isInteger(a.cents) && a.cents >= 0
        ? { kind: 'extra', person: a.person, what: a.what as ExtraKind, cents: a.cents, ...(typeof a.note === 'string' ? { note: a.note } : {}) } : null;
    case 'rates': {
      const rates = Array.isArray(a.rates) ? a.rates.filter((r): r is { role: string; cents: number } => !!r && typeof r === 'object' && typeof (r as { role?: unknown }).role === 'string' && typeof (r as { cents?: unknown }).cents === 'number') : [];
      return typeof a.person === 'string' && rates.length ? { kind: 'rates', person: a.person, rates } : null;
    }
    case 'pto':
      return typeof a.person === 'string' && typeof a.earn === 'number' && typeof a.every === 'number' && a.every > 0
        ? { kind: 'pto', person: a.person, earn: a.earn, every: a.every, cap: typeof a.cap === 'number' ? a.cap : null } : null;
    case 'ptoAsk': return typeof a.person === 'string' ? { kind: 'ptoAsk', person: a.person } : null;
    default: return { kind: a.kind as 'approve' | 'reopen' | 'stubs' | 'csv' | 'pdf' | 'paid' };
  }
}

const AMOUNT = /\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?/;
const AMOUNTS = /\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?/g;
const centsIn = (m: RegExpExecArray | RegExpMatchArray): number => Number(m[1]!.replace(/,/g, '')) * 100 + (m[2] ? Number(m[2].padEnd(2, '0')) : 0);
const NAME = "([a-z][a-z'-]*(?: [a-z][a-z'-]*)?)";
const title = (s: string) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());
const NOT_NAMES = new Set(['i', 'we', 'you', 'it', 'they', 'everyone', 'the', 'a', 'an', 'what', 'how', 'why']);
const nameOk = (n: string | undefined): n is string => !!n && !NOT_NAMES.has(n.split(' ')[0]!);
const clip = (n: string) => n.replace(/\s+(?:for|this|as|in|on|back|today|please)\b.*$/, '').replace(/\s+(?:a|an)$/, '').trim();

/** "on the register" → Register; "in the kitchen" → Kitchen; "as a server" → Server; "for cooking" → Cooking. */
function rolesIn(said: string): { role: string; cents: number }[] {
  const out: { role: string; cents: number }[] = [];
  for (const m of said.matchAll(new RegExp(`${AMOUNTS.source}(?:\\s*(?:an|a|per|/)\\s*(?:hour|hr))?\\s+(?:on|in|at|as|for|doing)\\s+(?:the\\s+|a\\s+|an\\s+)?([a-z][a-z ]*?)(?=\\s+and\\b|\\s*,|[.!?]*$)`, 'g'))) {
    const role = title(m[3]!.trim()).slice(0, 40);
    if (role && !out.some((r) => r.role === role)) out.push({ role, cents: centsIn(m) });
  }
  return out;
}

/**
 * The owner's words as a payroll act: "approve it", "mark it paid", "pay stubs please", "export csv", "use the schedule
 * hours", "use California overtime", "Maya made $140 in tips", "give Sam a $50 bonus", "Leo gets $20 back for gas",
 * "take $30 off Jo for the uniform", "Maya is $18 an hour on the register and $22 in the kitchen", "everyone earns an
 * hour off every 30 they work, up to 40", "how much PTO does Sam have?". Null when it is none of these.
 */
export function readPayrollTalk(words: string): PayrollAct | null {
  const said = words.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();
  if (!said || /\bwhat if\b/.test(said)) return null;

  // Questions and PTO.
  const ptoAsk = new RegExp(`\\bhow much (?:pto|paid time off|time off|vacation)\\b.*?\\b(?:does|has|is)\\s+${NAME}\\b`).exec(said)
    ?? new RegExp(`\\b${NAME}'s (?:pto|time off) balance\\b`).exec(said);
  if (ptoAsk && nameOk(ptoAsk[1])) return { kind: 'ptoAsk', person: clip(ptoAsk[1].replace(/\s+(?:have|got|left)$/, '')) };
  const earn = /\b(?:earns?|gets?|accrues?)\s+(an?|one|\d+(?:\.\d+)?)\s+hours?\s+(?:off\s+|of (?:pto|time off)\s+|pto\s+)?(?:for\s+)?every\s+(\d+(?:\.\d+)?)\s*(?:hours?)?/.exec(said);
  if (earn) {
    const who = new RegExp(`^(everyone|everybody|all of them|${NAME.slice(1, -1)})\\s+(?:earns?|gets?|accrues?)\\b`).exec(said)?.[1] ?? 'everyone';
    const cap = /\bup to\s+(\d+(?:\.\d+)?)/.exec(said);
    const n = earn[1] === 'a' || earn[1] === 'an' || earn[1] === 'one' ? 1 : Number(earn[1]);
    return { kind: 'pto', person: /^(everyone|everybody|all of them)$/.test(who) ? 'everyone' : who, earn: n, every: Number(earn[2]), cap: cap ? Number(cap[1]) : null };
  }

  // Rates by role: "Maya is $18 an hour on the register and $22 in the kitchen".
  const rateWho = new RegExp(`^${NAME}\\s+(?:is|makes|gets|earns)\\s+\\$`).exec(said);
  if (rateWho && nameOk(rateWho[1]) && /\b(?:an|a|per)\s+hour\b|\/hr\b/.test(said)) {
    const rates = rolesIn(said);
    if (rates.length) return { kind: 'rates', person: rateWho[1], rates };
  }

  // Extras: tips, bonus, commission, money paid back, something taken off.
  const amount = AMOUNT.exec(said);
  if (amount) {
    const cents = centsIn(amount);
    const back = new RegExp(`^${NAME}\\s+(?:gets|is owed|should get|needs)\\s+\\$[\\d,.]+\\s+back(?:\\s+for\\s+(?:the\\s+)?([a-z ]+?))?[.!?]*$`).exec(said)
      ?? new RegExp(`\\b(?:pay|give)\\s+${NAME}\\s+back\\s+\\$[\\d,.]+(?:\\s+for\\s+(?:the\\s+)?([a-z ]+?))?[.!?]*$`).exec(said)
      ?? new RegExp(`\\breimburse\\s+${NAME}\\s+\\$[\\d,.]+(?:\\s+for\\s+(?:the\\s+)?([a-z ]+?))?[.!?]*$`).exec(said);
    if (back && nameOk(back[1])) return { kind: 'extra', person: clip(back[1]), what: 'reimbursement', cents, ...(back[2] ? { note: back[2].trim() } : {}) };
    const off = new RegExp(`\\b(?:take|took|deduct|knock)\\s+\\$[\\d,.]+\\s+(?:off|from)\\s+${NAME}(?:'s pay)?(?:\\s+for\\s+(?:the\\s+|a\\s+|an\\s+|her\\s+|his\\s+|their\\s+)?([a-z ]+?))?[.!?]*$`).exec(said);
    if (off && nameOk(off[1])) return { kind: 'extra', person: clip(off[1]), what: 'deduction', cents, ...(off[2] ? { note: off[2].trim() } : {}) };
    const what: ExtraKind | null = /\btips?\b/.test(said) ? 'tips' : /\bbonus\b/.test(said) ? 'bonus' : /\bcommission\b/.test(said) ? 'commission'
      : /\breimburse|\bpaid back\b/.test(said) ? 'reimbursement' : /\bdeduct/.test(said) ? 'deduction' : null;
    if (what) {
      const who = new RegExp(`^${NAME}\\s+(?:made|got|earned|gets|has|had|took home)\\b`).exec(said)
        ?? new RegExp(`\\bgive\\s+${NAME}\\s+(?:a|an|\\$)`).exec(said)
        ?? new RegExp(`\\b(?:for|to)\\s+${NAME}[.!?]*$`).exec(said);
      const note = what === 'deduction' ? /\bfor\s+(?:the\s+|a\s+|an\s+)?([a-z ]+?)[.!?]*$/.exec(said)?.[1] : undefined;
      if (who && nameOk(who[1])) return { kind: 'extra', person: clip(who[1]), what, cents, ...(note ? { note } : {}) };
    }
  }

  if (/\breopen\b|\bunlock\b/.test(said)) return { kind: 'reopen' };
  if (/\bapprove\b/.test(said)) return { kind: 'approve' };
  if (/\bmark(?: it| this| the period| everyone)? (?:as )?paid\b|\bwe paid\b|\bpaid it\b|\bi paid (?:them|everyone)\b/.test(said)) return { kind: 'paid' };
  if (/\bpay ?stubs?\b|\bpayslips?\b|\bstubs\b/.test(said)) return { kind: 'stubs' };
  if (/\bcsv\b|\bspreadsheet\b/.test(said)) return { kind: 'csv' };
  if (/\bpdf\b|\bprint (?:the )?sheet\b/.test(said)) return { kind: 'pdf' };
  if (/\bschedule(?:'s)? hours\b|\bfrom the schedule\b|\buse the schedule\b/.test(said)) return { kind: 'hoursFrom', from: 'schedule' };
  if (/\btyped hours\b|\btimesheet\b|\btype (?:the )?hours\b/.test(said)) return { kind: 'hoursFrom', from: 'timesheet' };
  if (/\bcalifornia\b/.test(said)) return { kind: 'overtime', preset: 'california' };
  if (/\bfederal\b|\bover 40\b/.test(said)) return { kind: 'overtime', preset: 'federal' };
  if (/\bdaily (?:overtime|over 8)\b|\bover 8 (?:hours )?a day\b/.test(said)) return { kind: 'overtime', preset: 'daily' };
  if (/\bno overtime\b|\bovertime off\b/.test(said)) return { kind: 'overtime', preset: 'none' };
  if (/\b(?:last|previous) (?:pay )?(?:period|week)\b/.test(said)) return { kind: 'period', which: 'last' };
  if (/\bnext (?:pay )?(?:period|week)\b/.test(said)) return { kind: 'period', which: 'next' };
  if (/\bthis (?:pay )?(?:period|week)\b/.test(said)) return { kind: 'period', which: 'this' };
  return null;
}

// ── Which words are payroll's, for Morf's main conversation (workspace/maker-talk.ts) ─────────────────────────────

/** Words that are an invoice's or a customer's, never payroll's: "the customer paid", "payment", "paid invoice". */
const INVOICE_WORDS = /\b(?:invoices?|customers?|clients?|payments?|bills?|billed|billing|estimates?|quotes?|receipts?|deposits?)\b/i;
/** Words that clearly name payroll. "pay" alone only as people's pay, not "pay the rent". */
const NAMES_PAYROLL = new RegExp([
  String.raw`\bpay ?rolls?\b`, String.raw`\bpay ?checks?\b`, String.raw`\bpay ?stubs?\b`, String.raw`\bpayslips?\b`, String.raw`\bover ?time\b`,
  String.raw`\btips?\b`, String.raw`\bpto\b`, String.raw`\bpaid time off\b`, String.raw`\bwages?\b`, String.raw`\bwho'?s owed\b`, String.raw`\bbonus(?:es)?\b`,
  String.raw`\bcommissions?\b`, String.raw`\bhourly rate\b`, String.raw`\bpay (?:period|run|sheet|rate)s?\b`,
  String.raw`\bpay\b(?!\s+(?:the|my|this|that|our|a|an|for|off|back)?\s*(?:bills?|rent|invoices?|suppliers?|vendors?|taxe?s?|loan|card|electric\w*|utilities)\b)(?=\s+(?:everyone|the (?:team|staff|crew)|staff|people|this (?:week|period)|for (?:this|the) (?:week|period))|\s*[?.!]?$)`,
].join('|'), 'i');

/**
 * Whether Morf's conversation should hand these words to the Payroll maker. With `onTab` false (another tab, or the
 * desktop), only words that clearly name payroll, or a payroll act about a person's pay ("Maya made $140 in tips");
 * with `onTab` true, also follow-ups ("approve it", "mark it paid", "add $50 bonus for Sam"). Never invoice talk.
 */
export function claimsPayrollTalk(words: string, onTab: boolean): boolean {
  const w = words.replace(/[’']/g, "'").trim();
  if (!w || INVOICE_WORDS.test(w)) return false;
  if (NAMES_PAYROLL.test(w)) return true;
  const act = readPayrollTalk(w);
  if (!act) return false;
  if (onTab) return true;
  return PERSONAL_ACTS.has(act.kind);
}
