/**
 * Morph vocabulary: how an owner's words become catalog concepts.
 *
 * Every word (utterance or catalog tag) goes through the same pipeline:
 * lowercase -> multi-word phrases joined (`change orders` -> `change_order`) ->
 * tokens -> naive singular -> synonym expansion into canonical concepts.
 * Because catalog tags take the same path, Lane 3 can write tags in plain words
 * and they still meet the owner's words on the same concepts.
 */

/** Multi-word phrases that must stay one token. Applied in order, before tokenizing. */
const PHRASES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bchange[\s-]+orders?\b/g, 'change_order'],
  [/\bpay[\s-]+app(?:lication)?s?\b/g, 'pay_app'],
  [/\bdaily[\s-]+(?:logs?|reports?)\b/g, 'daily_log'],
  [/\bsite[\s-]+diar(?:y|ies)\b/g, 'daily_log'],
  [/\bfield[\s-]+notes?\b/g, 'daily_log'],
  [/\bpunch[\s-]*(?:lists?|items?)\b/g, 'punch'],
  [/\brequests? for information\b/g, 'rfi'],
  [/\baccounts? receivable\b/g, 'receivable'],
  [/\bover[\s-]+budget\b/g, 'budget'],
  [/\bbudget[\s-]+(?:vs\.?|versus|against|to)[\s-]+actuals?\b/g, 'budget actual'],
  [/\bcash[\s-]+in\b/g, 'collected'],
  [/\bcame[\s-]+in\b/g, 'collected'],
  [/\bjob[\s-]+costs?(?:ing)?\b/g, 'cost'],
  [/\bbr(?:ing|ought)[\s-]+in\b/g, 'collected'],
  [/\bcertificates? of insurance\b/g, 'coi'],
  [/\bclose[\s-]?out\b/g, 'closeout'],
];

/** Irregular or ambiguous plurals the naive singularizer would get wrong. */
const SINGULAR: Readonly<Record<string, string>> = {
  rfis: 'rfi', cos: 'co', subs: 'sub', status: 'status', statuses: 'status', actuals: 'actual',
  diaries: 'diary', receivables: 'receivable', proposals: 'proposal', estimates: 'estimate',
  bids: 'bid', jobs: 'job', crews: 'crew', invoices: 'invoice', payments: 'payment', costs: 'cost',
  projects: 'project', questions: 'question', certificates: 'certificate', subcontractors: 'subcontractor',
  sales: 'sales', news: 'news', this: 'this', is: 'is', was: 'was', has: 'has', does: 'does',
  its: 'its', us: 'us', always: 'always', process: 'process', progress: 'progress', business: 'business',
};

/**
 * Surface word -> canonical concepts. A word not listed is its own concept.
 * Superprompt minimum: sales -> revenue, billed · invoices -> pay apps · jobs -> schedule.
 */
export const SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  sales: ['revenue', 'billed'],
  revenue: ['revenue'],
  income: ['revenue'],
  earn: ['revenue'], earned: ['revenue'], earnings: ['revenue'], made: ['revenue'], make: ['revenue'],
  billed: ['billed'], billing: ['billed'], bill: ['billed'], invoiced: ['billed'],
  invoice: ['pay_app'], pay_app: ['pay_app'],
  job: ['schedule'], schedule: ['schedule'], scheduled: ['schedule'], calendar: ['schedule'],
  collected: ['collected'], collect: ['collected'], collection: ['collected'], collections: ['collected'],
  payment: ['collected'], received: ['collected'], deposit: ['collected'], deposits: ['collected'], cash: ['collected'],
  unpaid: ['unpaid'], outstanding: ['unpaid'], owed: ['unpaid'], owe: ['unpaid'], owes: ['unpaid'], overdue: ['unpaid'],
  receivable: ['unpaid'], ar: ['unpaid'], late: ['unpaid'],
  change_order: ['change_order'], co: ['change_order'],
  pending: ['pending'], submitted: ['pending'], awaiting: ['pending'], waiting: ['pending'], approval: ['pending'],
  rfi: ['rfi'], question: ['rfi'], architect: ['rfi'], engineer: ['rfi'], unanswered: ['open'],
  open: ['open'], remaining: ['open'], left: ['open'], unresolved: ['open'],
  budget: ['budget'], actual: ['actual'], cost: ['actual'], spend: ['actual'], spent: ['actual'], spending: ['actual'],
  variance: ['budget'], overrun: ['budget'], overruns: ['budget'],
  bid: ['bid'], estimate: ['bid'], proposal: ['bid'], tender: ['bid'], due: ['due'], deadline: ['due'],
  insurance: ['insurance'], coi: ['insurance'], certificate: ['insurance'], coverage: ['insurance'], compliance: ['insurance'],
  expiring: ['expiring'], expire: ['expiring'], expires: ['expiring'], expired: ['expiring'], lapsing: ['expiring'], renewal: ['expiring'],
  sub: ['subcontractor'], subcontractor: ['subcontractor'], trade: ['subcontractor'], trades: ['subcontractor'],
  punch: ['punch'], punchlist: ['punch'], closeout: ['punch'],
  daily_log: ['daily_log'], log: ['daily_log'], diary: ['daily_log'],
  latest: ['latest'], recent: ['latest'], newest: ['latest'],
  project: ['project'], status: ['status'], overview: ['status'], pipeline: ['status'], active: ['status'],
  money: ['money'],
};

/** Words that carry no subject. They neither help nor hurt a widget's score. */
export const STOPWORDS: ReadonlySet<string> = new Set([
  'show', 'me', 'my', 'the', 'a', 'an', 'what', 'whats', 'is', 'are', 'was', 'were', 'how', 'many', 'much',
  'do', 'does', 'did', 'we', 'i', 'our', 'us', 'you', 'your', 'of', 'for', 'on', 'in', 'at', 'to', 'from', 'with',
  'and', 'or', 'please', 'can', 'could', 'would', 'will', 'let', 'see', 'give', 'list', 'display', 'pull', 'up', 'get',
  'all', 'any', 'have', 'has', 'got', 'there', 'which', 'who', 'that', 'this', 'these', 'those', 'it', 'its', 'be',
  'by', 'right', 'now', 'currently', 'current', 'so', 'far', 'number', 'numbers', 'total', 'totals', 'figure',
  'figures', 'data', 'report', 'stuff', 'thing', 'things', 'info', 'look', 'like', 'tell', 'about', 'doing', 'going',
  'happening', 'still', 'yet', 'need', 'needs', 'should', 'know', 'want', 'just', 'quick', 'view', 'summary', 'out',
  'vs', 'versus', 'against', 'where', 'when', 'hey', 'morf', 'okay', 'ok', 'then', 'bring', 'some',
  'today', 'week', 'month', 'quarter', 'year', 'as', 'next', 'last', 'which', 'one', 'ones', 'am', 'been',
  'being', 'any', 'anything', 'everything', 'every', 'count', 'amount', 'more', 'most', 'top', 'over', 'under',
  'item', 'items', 'entry', 'entries', 'note', 'notes', 'detail', 'details', 'come', 'came',
]);

/**
 * Write verbs. Morph is read-only: an utterance containing any of these resolves to
 * `no_widget` before scoring, and a catalog tag that is one of these is dropped,
 * so no destructive tag can ever resolve. Phrase tokens (`change_order`, `pay_app`)
 * are joined first, so "change orders" and "pay apps" are not mistaken for verbs.
 */
export const WRITE_VERBS: ReadonlySet<string> = new Set([
  'delete', 'deleted', 'deleting', 'remove', 'removed', 'erase', 'wipe', 'purge', 'destroy', 'truncate',
  'void', 'cancel', 'approve', 'reject', 'deny', 'decline', 'pay', 'refund', 'send', 'email', 'text', 'notify',
  'update', 'edit', 'modify', 'change', 'create', 'add', 'insert', 'mark', 'close', 'archive', 'reset', 'overwrite',
  'write', 'submit', 'sign', 'assign', 'transfer', 'move', 'rename', 'import', 'export', 'set', 'apply', 'deploy',
  'publish', 'fix', 'clear', 'kill', 'charge', 'issue', 'book', 'post', 'merge', 'restore', 'undo',
]);

export function normalizeText(text: string): string {
  let t = text.toLowerCase().normalize('NFKC').replace(/[’`]/g, "'");
  t = t.replace(/'s\b/g, '').replace(/'/g, '');
  t = t.replace(/[^a-z0-9_\s-]/g, ' ');
  for (const [re, rep] of PHRASES) t = t.replace(re, rep);
  return t.replace(/\s+/g, ' ').trim();
}

export function singular(word: string): string {
  const s = SINGULAR[word];
  if (s) return s;
  if (word.length > 3 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

/** Tokens of already-normalized text (words, `_`-joined phrases). Hyphens split words. */
export function tokens(normalized: string): string[] {
  return normalized.split(/[\s-]+/).filter(Boolean);
}

export function conceptsOf(token: string): readonly string[] {
  const s = singular(token);
  return SYNONYMS[token] ?? SYNONYMS[s] ?? [s];
}

/** Concepts of a catalog tag. Destructive tags yield nothing. */
export function tagConcepts(tag: string): string[] {
  const out: string[] = [];
  for (const tok of tokens(normalizeText(tag))) {
    if (WRITE_VERBS.has(tok) || WRITE_VERBS.has(singular(tok))) continue;
    if (STOPWORDS.has(tok)) {
      // Range words in tags ('today', 'month') stay as tie-break concepts.
      if (['today', 'week', 'month', 'quarter', 'year'].includes(tok)) out.push(tok);
      continue;
    }
    out.push(...conceptsOf(tok));
  }
  return out;
}

/** True when the utterance asks to change something. */
export function isWriteRequest(text: string): boolean {
  const n = normalizeText(text);
  // "make a change order", "open a new RFI", "log a delay": creating a record.
  // SQL-shaped writes ("drop table ..."); "why did sales drop" stays a question.
  if (/\b(?:drop|alter|truncate|insert|delete|update)\s+(?:table|from|into|database|schema)\b/.test(n)) return true;
  if (/\b(?:make|start|open|log|record|enter|raise|file|draft)\s+(?:a|an|new|another)\b/.test(n)) return true;
  return tokens(n).some((t) => WRITE_VERBS.has(t));
}
