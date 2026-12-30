import { parseCivilDate, resolveDateRange, type DateRangeInput, type DateRangePreset } from '../../../../packages/runtime/src/views/date-range';
import type { NativeInvoiceMoneyRange } from './native-invoice-reports';
import type { TextInvoiceReview } from './text-invoice-review';
import { parseBillingWatch, type BillingWatchInput } from './billing-watch';

export interface FinancialWorkspaceIntent {
  section: 'invoices' | 'money';
  range?: NativeInvoiceMoneyRange;
  notice?: string;
  reviewRequired?: boolean;
  textReview?: TextInvoiceReview;
  billingRule?: BillingWatchInput;
  moneyPanel?: 'matching' | 'rules';
}

type Clock = { now: Date; timeZone: string };
const CHOOSE_PERIOD = 'Choose the report period in Money. I could not match one clear supported period in this request.';
// Says how invoices start here, so an ask that names a new customer or a sale with no job knows why nothing was made
// (real app, 2026-11-17: "Invoice Rosa Diaz for 2 dozen croissants…" opened Invoices with no hint why).
const REVIEW = 'Invoices here start from a customer in your records and work you finished for them. Choose the customer below, or ask SkimpCode to add them as a customer first. No invoice, receipt, payment, refund or credit has been changed.';
const MUTATION_VERBS = 'add|create|make|new|draft|prepare|issue|send|cancel|void|remove|delete|update|edit|change|correct|adjust|replace|revise|rename|record|log|enter|save|apply|unapply|allocate|deallocate|reverse|reconcile|mark|set|assign|schedule|transfer|settle|repay|refund|credit|debit|pay|charge|collect|receive|return|received|collected|refunded|paid|returned';
const NONFINANCIAL_ENTITY = '(?:customer|client|contact|lead|estimate|quote|job|project|task|booking|appointment|product|order|material|item|stock|inventory|delivery|supplier|vendor|employee|team member|milestone|note|document|form|routine|workflow|field|column|rule|policy)s?';
const PRIMARY_OTHER_WRITE = new RegExp(`^(?:${MUTATION_VERBS})\\s+(?:(?:me|a|an|the|my|our|new|another)\\s+)*${NONFINANCIAL_ENTITY}\\b`);
const PRIMARY_OTHER_LABEL = new RegExp(`^(?:show|list|open|view|display|find|check|review)\\s+(?:me\\s+)?(?:(?:the|my|our|a|an)\\s+)*${NONFINANCIAL_ENTITY}\\s+(?:named|called|titled)\\b`);
const PRIMARY_CUSTOMER_FUNDS = new RegExp(`^(?:${MUTATION_VERBS})\\s+(?:(?:me|a|an|the|my|our|new|another)\\s+)*customer (?:receipts?|refunds?|credits?|payments?|invoices?|deposits?)(?:$|\\s+(?:of|for|from|to|against|on|with)\\b|\\s+[$€£\\d])`);
const DIRECT_FUNDS_CHANGE = /^(?:refund|pay|credit|debit|charge|repay)\s+(?:(?:a|an|the|my|our) )?(?:customers?|clients?|vendors?|suppliers?|employees?|[$€£]\s*\d+(?:\.\d+)?)\b/;
const FINANCIAL_NOUN = /\b(?:invoices?|receipts?|payments?|refunds?|credits?|debits?|deposits?|funds|money|cash|pay\s*applications?)\b/;
const MUTATION = new RegExp(`^(?:${MUTATION_VERBS})\\b`);
const READ = /^(?:show|list|open|view|display|find|check|review|look at|pull up|bring up|go to|take me to|what|which|how much|how many|who|is|are|has|have|did|do|was|were)\b/;
const FORECAST_OR_ACCOUNTING = /\b(?:profits?|profitability|revenue|turnover|forecasts?|forecasting|projected|predictions?|predict|margins?|expected|expect|will|future)\b/;
const OWED = /\b(?:who (?:still )?owes? (?:me|us)|(?:customers?|clients?) (?:who |that )?(?:still )?owe (?:me|us|money)|(?:what|how much) (?:am i|are we) owed|money (?:i am|i'm|we are|we're) owed)\b/;
const INVOICE_STATUS = /\b(?:(?:unpaid|overdue|outstanding|unsettled) (?:issued )?invoices?|invoice(?:s)? (?:history|status|statuses)|payment (?:history|status|statuses))\b/;
const CASH_ACTION = /\b(?:receiv(?:e|ed)|return(?:ed)?|collect(?:ed)?|came in|come in|taken in|paid in|paid out)\b/;
const CASH_OBJECT = /\b(?:cash|money|funds|payments?|receipts?|refunds?|collections?)\b/;
const OPEN_MONEY = /^(?:(?:openmoney|money|cash)(?:$|\s)|(?:open|show|view|display|go to|take me to|pull up|bring up) (?:me )?(?:(?:my|our|the) )?(?:money|cash)(?: (?:report|ledger|history))?(?:$|\s))/;
const BARE_MONEY_NAVIGATION = /^(?:openmoney|money|cash|(?:open|show|view|display|go to|take me to|pull up|bring up) (?:(?:my|our|the) )?(?:money|cash)(?: (?:report|ledger))?)$/;
const OPEN_FINANCIAL_OPERATIONS = /^(?:open(?:invoices?|payments?|receipts?|refunds?|creditnotes?|debitnotes?)|open (?:(?:the|my|our) )?(?:invoices?|payments?|receipts?|refunds?|credit notes?|debit notes?))$/;
const TEMPORAL = /\b(?:tonight|yesterday|tomorrow|daily|weekly|monthly|quarterly|annually|days?|weeks?|weekends?|weekdays?|months?|quarters?|years?|decades?|ytd|last_30d|last30d|next_30d|last|previous|next|past|recent|recently|period|since|until|q[1-4]|fy\d{2,4}|january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|spring|summer|fall|autumn|winter)\b|\b\d{4}-\d{2}-\d{2}\b|\b(?:in|during|before|after|from|for|between|through|to|on)\s+(?:the\s+)?(?:\d{1,4}(?:st|nd|rd|th)?|first|fifteenth|last)\b|\ball[ -]time\b|\bas of\b/;

function clean(utterance: string): string {
  let text = utterance.trim().toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ')
    .replace(/^(?:(?:hey|hi) )?morf[,: ]+/, '').replace(/[.!?]+$/, '').trim();
  for (let i = 0; i < 4; i++) text = text.replace(/^(?:please|now|(?:can|could|would|will) you)\s+/, '');
  return text;
}

function primaryOtherWrite(text: string): boolean {
  const customerInvoiceDelivery = /^send (?:(?:a|an|the|my|our) )?(?:customer|client) (?:an?|the) invoice\b/.test(text);
  return PRIMARY_OTHER_WRITE.test(text) && !PRIMARY_CUSTOMER_FUNDS.test(text) && !DIRECT_FUNDS_CHANGE.test(text) && !customerInvoiceDelivery;
}

function financialMutation(text: string): boolean {
  if (primaryOtherWrite(text)) return false;
  if (DIRECT_FUNDS_CHANGE.test(text)) return true;
  if (MUTATION.test(text) && (FINANCIAL_NOUN.test(text) || /\b(?:paid|unpaid|settled)\b/.test(text))) return true;
  if (/^invoice\s+(?!history\b|status\b|statuses\b|details\b|balance\b|payments\b|#?\d+\b)/.test(text)) return true;
  return /^(?:i|we) (?:have )?(?:received|collected|refunded|paid|returned)\b/.test(text) && (FINANCIAL_NOUN.test(text) || /[$€£]\s*\d/.test(text));
}

const PERIODS: readonly [DateRangePreset | 'previous_month' | 'previous_year', RegExp][] = [
  ['today', /\btoday\b/g],
  ['week', /\b(?:this|current) week\b|\b(?:for|during) (?:the )?week\b/g],
  ['month', /\b(?:this|current) month\b|\b(?:for|during) (?:the )?month\b/g],
  ['quarter', /\b(?:this|current) quarter\b|\b(?:for|during) (?:the )?quarter\b/g],
  ['ytd', /\bytd\b|\byear[ -]to[ -]date\b|\bthis year\b/g],
  ['last_30d', /\blast[_ ]?30d\b|\b(?:last|past) (?:30|thirty) days\b/g],
  ['previous_month', /\b(?:last|previous) month\b/g],
  ['previous_year', /\b(?:last|previous) year\b/g],
];

function previousPeriod(kind: 'previous_month' | 'previous_year', clock: Clock): DateRangeInput {
  const today = resolveDateRange('today', clock).from;
  const year = Number(today.slice(0, 4)), month = Number(today.slice(5, 7));
  if (kind === 'previous_year') return { from: `${String(year - 1).padStart(4, '0')}-01-01`, to: `${String(year - 1).padStart(4, '0')}-12-31` };
  const firstThisMonth = `${today.slice(0, 7)}-01`;
  const lastPreviousMonth = new Date((parseCivilDate(firstThisMonth) - 1) * 86_400_000).toISOString().slice(0, 10);
  const previousYear = month === 1 ? year - 1 : year, previousMonth = month === 1 ? 12 : month - 1;
  return { from: `${String(previousYear).padStart(4, '0')}-${String(previousMonth).padStart(2, '0')}-01`, to: lastPreviousMonth };
}

function requestedRange(text: string, clock: Clock): Pick<FinancialWorkspaceIntent, 'range' | 'notice'> {
  let remaining = text;
  const requests = new Map<string, DateRangeInput | 'previous_month' | 'previous_year'>();
  remaining = remaining.replace(/\b(?:from )?(\d{4}-\d{2}-\d{2})\s*(?:\.\.|through |to |until )(\d{4}-\d{2}-\d{2})\b/g, (_match, from: string, to: string) => {
    requests.set(`${from}..${to}`, { from, to }); return ' ';
  });
  for (const [preset, pattern] of PERIODS) remaining = remaining.replace(pattern, () => { requests.set(preset, preset); return ' '; });
  if (requests.size !== 1 || TEMPORAL.test(remaining)) {
    return requests.size === 0 && !TEMPORAL.test(remaining) && BARE_MONEY_NAVIGATION.test(text) ? {} : { notice: CHOOSE_PERIOD };
  }
  try {
    const request = [...requests.values()][0]!;
    const input = request === 'previous_month' || request === 'previous_year' ? previousPeriod(request, clock) : request;
    const resolved = resolveDateRange(input, clock);
    return { range: { from: resolved.from, through: resolved.to } };
  } catch {
    return { notice: 'Choose valid report dates and a valid business time zone in Money. No requested period was applied.' };
  }
}

/** Navigation only. A matched mutation must enter owner review before any generic extraction or model call. */
export function resolveFinancialWorkspaceIntent(utterance: string, clock?: Clock): FinancialWorkspaceIntent | null {
  const text = clean(utterance);
  const billingRule = parseBillingWatch(text);
  if (billingRule) return { section: 'money', moneyPanel: 'rules', billingRule, notice: 'Review this billing rule before enabling it.' };
  if (/^(?:(?:show|open|review|list) (?:my |the )?)?billing (?:rules|alerts)$/.test(text)) return { section: 'money', moneyPanel: 'rules' };
  if (/^(?:match|reconcile|review) (?:my |the )?(?:stripe )?payments?$/.test(text)) return { section: 'money', moneyPanel: 'matching' };
  if (!text || primaryOtherWrite(text) || PRIMARY_OTHER_LABEL.test(text)) return null;
  // Jobs already owns scheduling-policy previews; these are not recorded funds changes.
  if (/\bdeposits?\b/.test(text) && /\b(?:schedul\w*|book\w*)\b/.test(text)
    && /\b(?:rules?|polic(?:y|ies)|require(?:d|ments?)?|percent(?:age)?)\b|%/.test(text)
    && !/\b(?:invoices?|receipts?|payments?|refunds?|credits?|debits?|pay\s*applications?)\b/.test(text)) return null;
  if (financialMutation(text)) return { section: 'invoices', reviewRequired: true, notice: REVIEW };
  if (FORECAST_OR_ACCOUNTING.test(text)) return null;
  if (OPEN_FINANCIAL_OPERATIONS.test(text)) return { section: 'invoices' };
  const invoiceStatus = OWED.test(text) || INVOICE_STATUS.test(text);
  const invoiceRead = /\binvoices?\b/.test(text) && (READ.test(text) || /^invoices?(?:$|\s)/.test(text));
  const moneyRead = OPEN_MONEY.test(text) || (READ.test(text) && (
    (CASH_OBJECT.test(text) && CASH_ACTION.test(text)) || /\b(?:actual|recorded) (?:cash|money|funds|receipts?|refunds?|payments?|collections?)\b/.test(text)
    || /^how much (?:did|have|has) (?:i|we|you|the business) (?:actually )?(?:collect(?:ed)?|receive(?:d)?|return(?:ed)?|refund(?:ed)?)\b/.test(text)
    || /^(?:show|list|view|display) (?:me )?(?:(?:my|our|the|recorded|actual) )?(?:receipts|refunds)\b/.test(text)
  ));
  if (invoiceStatus || (invoiceRead && !moneyRead)) {
    return TEMPORAL.test(text)
      ? { section: 'invoices', notice: 'Invoices shows current balances and retained history. The requested period was not applied as an invoice filter.' }
      : { section: 'invoices' };
  }
  if (!moneyRead) return null;
  const actualClock = clock ?? { now: new Date(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone };
  return { section: 'money', ...requestedRange(text, actualClock) };
}
