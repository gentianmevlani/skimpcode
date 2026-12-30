/**
 * Understanding a business question: which answer it wants, for what period, about which job, client or subcontractor.
 *
 * Deterministic and instant. It scores every answer by evidence (strong phrases, then topic words); words it does not
 * know cost nothing, so "how are sales doing lately, roughly?" is still sales. It only commits when one answer clearly
 * leads; otherwise it says it is unsure and names the closest answers, which the caller can hand to the model chooser
 * (choices are limited to these kinds) or show as a pick. It never invents an answer kind and never computes a number.
 */
import { isWriteRequest, normalizeText, singular, tokens } from '../../../../packages/morph/src/index.js';
import type { ReplayRule } from '../replay/types';
import type { GeneralSampleId } from './sample/general';
import { ANSWERS, type AnswerKind, type AnswerSpec, type FocusType } from './kinds';
import { findPeriod, type Period } from './period';

export interface EntityRef {
  readonly type: FocusType;
  readonly id: string;
  readonly name: string;
  /** Other words it goes by: a job number. */
  readonly aliases?: readonly string[];
}

export interface Understood {
  readonly ok: true;
  readonly kind: AnswerKind;
  readonly period?: Period;
  readonly focus?: EntityRef;
  /** How many jobs a replay drops ("5 worst jobs"); absent when the question names no number. */
  readonly count?: number;
  /** The rule a replay reruns the year with, read from the question; absent when it names none (the default applies). */
  readonly rule?: ReplayRule;
  /** 0..1: how clearly this answer led. */
  readonly confidence: number;
  /** Other answers that also fit, best first. */
  readonly alternatives: readonly AnswerKind[];
  readonly via: 'words' | 'name' | 'period' | 'model' | 'pick';
}

export interface NotUnderstood {
  readonly ok: false;
  /** write: a request to change something · unsure: more than one answer fits · unknown: none does. */
  readonly reason: 'write' | 'unsure' | 'unknown';
  readonly suggestions: readonly AnswerKind[];
  readonly period?: Period;
  readonly focus?: EntityRef;
}

export type Understanding = Understood | NotUnderstood;

export interface Score {
  readonly kind: AnswerKind;
  readonly score: number;
}

export interface UnderstandContext {
  readonly now: Date;
  /** The business's own projects, clients and subcontractors, so a name narrows the answer. */
  readonly entities?: readonly EntityRef[];
}

// ---------------------------------------------------------------------------------------------------------------------
// Questions versus requests to change something.

const LEAD_IN = /^(?:(?:hey|hi|ok|okay|so|um|uh|morf|yo|please|quick question)[,\s]+)*/;
const ASKING = /^(?:what|whats|who|whos|whose|how|hows|when|where|which|why|is|are|am|do|does|did|have|has|had|any|anything|anyone|show|tell|give|list|display|pull up|bring up|see|let me see|can i see|can you show|could you show|can you tell|could you tell|i want to see|id like to see|i need to see|i need to know|i want to know|remind me|check|look at|whereabouts|status)\b/;

/** A question, even with a word like "pay" or "issue" in it ("what do I need to pay this week?"). */
export function looksLikeQuestion(text: string): boolean {
  const n = normalizeText(text).replace(LEAD_IN, '');
  if (ASKING.test(n)) return true;
  // "job status update", "project update please": the noun, not the verb.
  if (/\b(?:status|project|job|progress|quick|weekly|daily) update\b|\bupdate (?:on|for) (?:the |my |our )?\w+/.test(n)) return true;
  // "Sales this month?" "Riverside?" A short phrase with a question mark is a question unless it opens with an order.
  return text.trim().endsWith('?') && !/^(?:add|create|make|send|email|text|pay|delete|remove|update|change|set|mark|book|approve|reject|submit|cancel)\b/.test(n);
}

const SOFTWARE = '(?:apps?|application|website|web site|webpage|web page|landing page|online store|storefront|crm|portal|platform|marketplace|software|saas|booking system)';
// "build" and "design" are trade words too ("build schedule", "design submittal"): as an order they take an object.
const BUILD_ORDER = /^(?:(?:can|could|would) you |i (?:want|need|would like) (?:you )?to |lets )?(?:build|design|generate|scaffold|develop|code|prototype)\s+(?:(?:me|us)\b|(?:a|an|my|our)\s|.*\bwith\b)/;
const A_SOFTWARE_THING = new RegExp(`\\b(?:a|an|new)\\s+(?:[a-z0-9_]+\\s+){0,3}${SOFTWARE}\\b`);

/**
 * A brief for software to build ("a booking app for my studio, with classes"), not a question about the business. Its
 * words overlap the answers' ("invoices", "scheduling", "sales"), so it is settled before any scoring.
 */
export function isBuildBrief(text: string): boolean {
  const n = normalizeText(text).replace(LEAD_IN, '');
  return BUILD_ORDER.test(n) || (A_SOFTWARE_THING.test(n) && !looksLikeQuestion(text));
}

/** The sample businesses by the names people say them ("open the Rosa's Cocina sample"); Plumbline is its own word. */
const SAMPLE_NAMES: readonly (readonly [RegExp, GeneralSampleId])[] = [
  [/\brosas? cocina\b/, 'rosas-cocina'], [/\bkiln (?:and|&)? ?wick\b/, 'kiln-and-wick'], [/\bdantes? auto\b/, 'dantes-auto'], [/\bmain street goods\b/, 'main-street-goods'],
  [/\bfern (?:and|&)? ?finch\b/, 'fern-and-finch'], [/\bharbor physio\b/, 'harbor-physio'], [/\bnorthside yoga\b/, 'northside-yoga'], [/\btidy nest\b/, 'tidy-nest'], [/\bslate studio\b/, 'slate-studio'],
];

/** Which sample business the words name, if one. */
export function sampleNamed(text: string): (typeof SAMPLE_NAMES)[number][1] | null {
  const n = normalizeText(text);
  return SAMPLE_NAMES.find(([re]) => re.test(n))?.[1] ?? null;
}

/** Asking to use the sample business, or to go back to the owner's own. */
export function sampleCommand(text: string): 'on' | 'off' | null {
  const n = normalizeText(text);
  if (/\b(?:turn off|stop|exit|leave|hide|close|end|switch off|get rid of|no more)\b.*\b(?:sample|demo|example|plumbline)\b|\b(?:back to|use|show|switch to) (?:my )?(?:own|real) (?:data|business|numbers)\b/.test(n)) return 'off';
  if (/\b(?:use|show|try|turn on|switch to|load|open|start|see|give me)\b.*\b(?:sample|demo|example) (?:business|data|company|numbers)\b|\bplumbline\b/.test(n)) return 'on';
  // A sample shop asked for by name, as one: "open Kiln & Wick", "switch to the Dante's Auto sample".
  if (sampleNamed(text) && /\b(?:use|show|try|turn on|switch to|load|open|start)\b/.test(n)) return 'on';
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Names from the business's own records.

/** Words that are part of many names or of plain questions: they never pick a project, client or sub on their own. */
const COMMON = new Set(
  ('the and of for at on in to a an co inc llc ltd corp company group partners partner associates services service ' +
    'office offices medical center centre building buildings project projects job jobs site street st ave avenue road rd ' +
    'lane ln drive dr way blvd boulevard parkway pkwy city county district school elementary addition renovation remodel ' +
    'fit out tenant shell retail phase station clinic dental library community parking structure expansion senior living ' +
    'logistics storage hospitality properties property development health brewing commons fire new old main north south ' +
    'east west first second third suite unit hotel lobby refresh park yard works public warehouse apartments amenity ' +
    'church daycare car wash bank branch union credit hoa clubhouse office plumbing electric electrical mechanical steel ' +
    'concrete roofing glass glazing painting millwork elevator masonry landscaping flooring drywall acoustics erectors ' +
    'protection earthworks construction builders contractors contracting home homes house residence residential ' +
    'commercial business sales money week today month year time work crew team people ' +
    // The names of shops, trucks and garages are made of these too ("Fern & Fable Gift Shop"): "how's the shop doing" is
    // the business, not one customer.
    'shop shops store stores market goods gift gifts auto garage truck studio fleet tech league parish brewery cafe').split(' '),
);

interface IndexedEntity {
  readonly ref: EntityRef;
  readonly words: readonly string[];
  /** The name's first word: how people say it ("Northgate", "Summit"), even when another name shares it. */
  readonly lead: string | undefined;
}

export interface EntityIndex {
  readonly entities: readonly IndexedEntity[];
  /** How many names each word appears in. */
  readonly frequency: ReadonlyMap<string, number>;
}

const nameWords = (name: string) => tokens(normalizeText(name)).map(singular).filter((t) => t.length >= 3 || /^\d+$/.test(t));

export function indexEntities(refs: readonly EntityRef[]): EntityIndex {
  const entities = refs.map((ref) => ({ ref, words: [...new Set([ref.name, ...(ref.aliases ?? [])].flatMap(nameWords))], lead: nameWords(ref.name)[0] }));
  const frequency = new Map<string, number>();
  for (const e of entities) for (const word of e.words) frequency.set(word, (frequency.get(word) ?? 0) + 1);
  return { entities, frequency };
}

interface NameHit {
  readonly ref: EntityRef;
  readonly hits: number;
  readonly words: readonly string[];
}

/** Every entity the question names, best first: a name needs at least one word that is its own (not COMMON, not shared). */
export function findNames(normalized: string, index: EntityIndex): NameHit[] {
  const have = new Set(tokens(normalized).map(singular));
  const out: NameHit[] = [];
  for (const e of index.entities) {
    const hit = e.words.filter((word) => have.has(word));
    if (!hit.length) continue;
    const own = hit.some((word) => !COMMON.has(word) && ((index.frequency.get(word) ?? 0) <= 1 || (word === e.lead && (index.frequency.get(word) ?? 0) <= 3)));
    const shared = hit.filter((word) => !COMMON.has(word));
    const phrase = e.words.some((word, i) => i + 1 < e.words.length && normalized.includes(`${word} ${e.words[i + 1]}`));
    // A shared word counts only when the question carries two of the name's words ("summit ridge", "front range");
    // two of its words in a row are the name whatever they are ("fire station", "medical office").
    if (!own && shared.length < 2 && !phrase) continue;
    out.push({ ref: e.ref, hits: hit.length, words: hit });
  }
  return out.sort((a, b) => b.hits - a.hits);
}

// ---------------------------------------------------------------------------------------------------------------------
// Scoring.

/** Words of a job's money: a cost question with one in it is the job's (job_costs), not an item's (item_costs). */
const JOB_WORDS = /\b(?:job|jobs|project|projects|budget|margins?|profit\w*|overruns?)\b/;

/** What-ifs the records cannot replay exactly: when money arrives, what suppliers charge, a fee Morf has no rows for. */
const UNSUPPORTED_WHAT_IFS: readonly RegExp[] = [
  /\bnet ?\d{1,3}\b|\bpayment terms?\b|\bpaid (?:within|in) \d+ days\b|\b(?:early|prompt) pay(?:ment)? discounts?\b/,
  /\b(?:buy|buying|bought|purchase|purchased|order|ordered|shop|shopped)\b.{0,40}\b(?:best|cheapest|lowest|better) (?:price|prices|supplier|vendor)\b|\bcheapest (?:supplier|vendor)\b/,
  /\bcall-? ?out fees?\b|\bservice call fees?\b|\btrip (?:fee|charge)s?\b|\bminimum (?:charge|fee|job)\b|\blate fees?\b|\bfinance charges?\b|\binterest on (?:late|overdue)\b/,
];

/** Phrases that rule an answer out even though one of its words is present. */
const VETO: Partial<Record<AnswerKind, readonly RegExp[]>> = {
  // A what-if the records cannot replay exactly is never a replay with a made-up rule (see isUnsupportedWhatIf).
  replay: UNSUPPORTED_WHAT_IFS,
  // "What if I raised prices 10%" reruns the year (replay); one item's price history is still the item's.
  item_prices: [
    /\bwhat if\b.{0,40}\b(?:rais(?:e|ed|ing)|increas(?:e|ed|ing)|bump(?:ed|ing)?|put up) (?:all )?(?:my |our |the )?(?:prices?|rates?)\b(?! (?:of|for|on)\b)/,
    // One item raised by a percent is a replay too; its price history has no percent in it.
    /\bwhat if\b.{0,40}\b(?:rais\w*|increas\w*|bump\w*|put up)\b.{0,40}\b(?:prices?|rates?)\b.{0,40}(?:%|percent|per ?cent)/,
  ],
  week: [/\b(?:behind|ahead of|on|off) schedule\b/, /\bpayroll\b/, /\binspect\w*\b/],
  attention: [/\b(?:invoice|invoices|payment|payments|pay_app|bill|bills|paid|receivable|owe|owed|owes)\b/, /\binspection\w*\b/, /\brfi\w*\b|\bsubmittal\w*\b/, /\b(?:compliance|insurance|cois?)\b/],
  sales: [
    /\bowes?\b|\bowed\b|\bun ?paid\b|\boverdue\b|\bpast due\b|\breceivables?\b|\bcollect from\b/, /\bpayroll\b|\blabou?r\b/, /\bsales by (?:item|product|menu|dish)\b|\b(?:best|top)[ -]?sell/,
    // "Last bill", "last ticket": what one customer was charged, not the month's sales.
    /\b(?:last|latest|previous) (?:bill|ticket|receipt|order)\b/,
  ],
  customers: [
    /\b(?:owe|owes|owed|paying|paid|pay|unpaid|overdue|outstanding|receivables?)\b/,
    // Who is on the book ("my next client", "clients today") is the appointments, not the customer list.
    /\b(?:first|next|last) (?:client|patient)\b|\b(?:clients?|patients?) (?:(?:do|did) (?:i|we) have |are |booked |coming in |coming )*(?:for |in )?(?:today|tomorrow|tonight|this (?:morning|afternoon|evening))\b/,
  ],
  pulse: [/\bhow (?:are|is|am) (?:we|i|the \w+) (?:doing|going|looking|tracking) (?:on|with|at|in terms of|for)\b/],
  money_owed: [/\b(?:work|jobs|projects|leads) (?:are )?we (?:are )?chasing\b|\bchasing (?:work|jobs|leads|projects)\b/],
  job_costs: [
    /\bpayroll\b|\blabou?r (?:hours|cost)\b/,
    // What something costs to buy ("costing me more", "my cost on tortillas"), unless a job is in the question.
    new RegExp(`^(?!.*${JOB_WORDS.source}).*(?:\\b(?:more|less) expensive\\b|\\bpricier\\b|\\bcheaper\\b|\\bcost(?:s|ing)? (?:me|us) more\\b|\\bcosting (?:me|us)\\b|\\b(?:did|do|have|am|are) (?:i|we) (?:pay|paid|paying) (?:for|on)\\b|\\bmy costs? (?:on|for|of)\\b|\\bcosts?\\b.{0,25}\\b(?:going|gone|went|go|gotten|got) (?:up|down)\\b|\\b(?:what|how much) (?:does|do|did) (?:a |an |the |my |our )?(?!(?:a|an|the|my|our) )(?:[\\w-]+ ){1,3}cost\\b)`),
  ],
  item_costs: [JOB_WORDS, /\blabou?r\b|\bpayroll\b|\bcrews?\b|\bwages?\b/],
  subs: [/\binsurance\b.*\bclaim\b/],
  jobs: [/\bover ?budget\b|\bunder ?budget\b|\bbudget\b|\bmargins?\b|\bprofit\w*\b/, /\bbehind on (?:paying|payments?|pay)\b|\blate (?:paying|payers?|on payments?)\b/],
  inspections: [],
  // "Sales by item" and "best sellers" are what sold, not the month's total.
  orders: [/\bwork ?orders?\b|\brepair orders?\b|\bsupply orders?\b|\bpurchase orders?\b|\bchange_order\b/],
  stock: [/\bover ?budget\b|\bbudget\b/, /\b(?:cost|costs|costing|expensive|cheaper|prices?|pay|paid|paying)\b/],
  // What the owner quoted one customer ("what did I quote Tom for brakes") is not a bid.
  bids: [/\b(?:what|how much) (?:did|do|have|would) (?:i|we) (?:quote|quoted)\b|\bquoted\b/],
};

/** "Frames" set the scene but carry no subject: they lead only when nothing else is asked about. */
const FRAMES: readonly RegExp[] = [
  /\bwhats (?:on|happening|going on|coming up|planned|lined up|scheduled|on deck)\b|\bwhat is (?:on|happening|coming up|planned)\b/,
  /\bcoming up\b|\bupcoming\b|\bon (?:the|my) (?:books|plate|calendar)\b|\bon deck\b|\blined up\b/,
  /\bwhat do (?:i|we) have\b|\bdo (?:i|we) have anything\b|\bplan for\b|\bplans for\b/,
];

const EXTRA_STRONG: Partial<Record<AnswerKind, readonly (readonly [RegExp, number])[]>> = {
  pulse: [[/\b(?:the|my|our) numbers\b/, 2], [/\bhow (?:are|is) (?:we|the business|business|things) (?:doing|going|looking|tracking)\b/, 3]],
  attention: [
    [/\b(?:whats|what is|whats been|is anything|anything) (?:late|overdue|slipping|behind|stuck|wrong|broken|urgent)\b/, 3],
    [/\b(?:anything|something|stuff) (?:i|we) (?:should|need to|have to|ought to) (?:know|worry|look at|deal with|handle|do)\b/, 3],
    [/\bwhat (?:do|should) i (?:need to )?(?:do|handle|fix|look at|deal with) (?:today|first|next|this week)?\b/, 2],
  ],
  sales: [[/\bcash ?flow\b|\bcash\b/, 2]],
  money_owed: [[/\bwho (?:still )?(?:owes|hasnt paid|has not paid)\b/, 3], [/\bwhen (?:do|will) (?:we|i) get paid\b|\bget paid\b/, 3]],
  crew: [[/\bwho(?:s| is) (?:on|at) (?:site|the site|the job)\b/, 3], [/\bon site\b|\bon the job\b/, 1.5]],
  week: [[/\bdeadlines?\b/, 2], [/\bwhat (?:do|does) (?:i|we|my|our) (?:have|got) (?:going on|on)\b/, 2]],
  customer_prices: [[/\b(?:last|latest|previous) (?:visit|order|ticket|invoice|bill|receipt)\b/, 3], [/\blast time\b|\btime before\b/, 1.5]],
  item_prices: [[/\bhow much (?:is|are|does|do) (?:a|an|one)\b/, 2]],
  // "Who's my next client" is the book, not the customer list.
  appointments: [[/\b(?:first|next|last) (?:client|patient|class|session|visit|booking)\b/, 2]],
};

function strongScore(spec: AnswerSpec, text: string): number {
  let hits = 0;
  for (const re of spec.strong) if (re.test(text)) hits += 3;
  for (const [re, weight] of EXTRA_STRONG[spec.kind] ?? []) if (re.test(text)) hits += weight;
  // Two strong phrases say it twice; more than that says nothing new.
  return Math.min(hits, 6);
}

function wordScore(spec: AnswerSpec, words: readonly string[]): number {
  let sum = 0;
  const seen = new Set<string>();
  for (const word of words) {
    const weight = spec.words[word] ?? spec.words[singular(word)];
    const key = singular(word);
    if (weight === undefined || seen.has(key)) continue;
    seen.add(key);
    sum += weight;
  }
  return Math.min(sum, 4);
}

export function scoreKinds(text: string): Score[] {
  const words = tokens(text);
  const strong = new Map<AnswerKind, number>();
  const scores = ANSWERS.map((spec) => {
    const vetoed = (VETO[spec.kind] ?? []).some((re) => re.test(text));
    const s = strongScore(spec, text);
    strong.set(spec.kind, vetoed ? 0 : s);
    let score = s + wordScore(spec, words);
    // A veto phrase says the subject belongs to another answer: this one keeps at most a hint.
    if (vetoed) score = Math.min(score, 1);
    return { kind: spec.kind, score: Math.round(score * 100) / 100 };
  });
  // "How are we doing on sales?" is about sales: the overall answer gives way to any topic asked about by name.
  if ([...strong].some(([kind, s]) => kind !== 'pulse' && s >= 3)) {
    const pulse = scores.find((x) => x.kind === 'pulse')!;
    (pulse as { score: number }).score = Math.max(0, pulse.score - 4);
  }
  // A frame ("what's coming up") is the week's only when nothing else is asked about.
  const framed = FRAMES.some((f) => f.test(text));
  if (framed) {
    const week = scores.find((s) => s.kind === 'week')!;
    const others = scores.filter((s) => s.kind !== 'week' && s.score >= 2);
    if (!others.length) (week as { score: number }).score += 1.5;
  }
  return scores.sort((a, b) => b.score - a.score);
}

const NUMBER_WORDS: Readonly<Record<string, number>> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const COUNT = '(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)';

/** The number in "5 worst jobs", "five worst", "worst 3" or "worst three jobs"; undefined when none is named. */
export function parseCount(question: string): number | undefined {
  const text = question.toLowerCase();
  const m = new RegExp(`\\b${COUNT}\\s+(?:of\\s+(?:my|the|our)\\s+)?(?:worst|losing|least|bad|unprofitable|slowest|slow|quietest)\\b`).exec(text)
    ?? new RegExp(`\\b(?:worst|bottom|slowest)\\s+${COUNT}\\b`).exec(text);
  if (!m) return undefined;
  const n = /^\d+$/.test(m[1]!) ? Number(m[1]) : NUMBER_WORDS[m[1]!];
  return n !== undefined && n >= 1 ? n : undefined;
}

const DEFAULT_DEPOSIT_PERCENT = 30;
const DEFAULT_SLOW_ITEMS = 3;
const DEFAULT_RAISE_PERCENT = 10;
/** What Morf assumes you would lose when a price rise names no guess: 1 in 10 jobs. */
export const DEFAULT_LOSE = 0.1;

/** "15%" is "15 percent": normalizing drops the sign, and "charged 15 more" is not "charged 15% more". */
const spellPercent = (text: string): string => text.replace(/(\d)\s*%/g, '$1 percent');

/** True for a what-if Morf cannot rerun exactly from the records ("what if I had net 15 terms"). */
export function isUnsupportedWhatIf(question: string): boolean {
  const text = question.toLowerCase().replace(/[\u2019']/g, '');
  return UNSUPPORTED_WHAT_IFS.some((re) => re.test(text));
}

const PERCENT = '(\\d{1,3}(?:\\.\\d+)?)\\s*(?:%|percent|per ?cent)';
const percentIn = (text: string, skipLoss = false): number | undefined => {
  const re = new RegExp(PERCENT, 'g');
  for (const m of text.matchAll(re)) {
    const n = Number(m[1]);
    if (!(n > 0 && n <= 100)) continue;
    if (skipLoss) {
      // The percent must belong to the thing asked about, not to "lose 20% of jobs".
      const after = text.slice((m.index ?? 0) + m[0].length, (m.index ?? 0) + m[0].length + 14);
      const before = text.slice(Math.max(0, (m.index ?? 0) - 24), m.index ?? 0);
      if (/^\s*of (?:my |the |our )?(?:jobs?|customers?|clients?|work)/.test(after) || /\blos(?:e|ing|t)\s+(?:about |maybe |around |roughly )?$/.test(before)) continue;
    }
    return n;
  }
  return undefined;
};
const numberOf = (word: string): number | undefined => (/^\d+$/.test(word) ? Number(word) : NUMBER_WORDS[word]);

/** The owner's guess of lost jobs: "lose 1 in 10 jobs" is 0.1, "lose 20% of jobs" is 0.2; undefined when none is given. */
function parseLose(text: string): number | undefined {
  const ratio = new RegExp(`\\blos(?:e|ing|t)\\s+(?:about |maybe |around |roughly |like )?${COUNT}\\s+(?:in|out of|of every)\\s+${COUNT}\\b`).exec(text);
  if (ratio) {
    const a = numberOf(ratio[1]!);
    const b = numberOf(ratio[2]!);
    if (a !== undefined && b && a <= b) return Math.round((a / b) * 1000) / 1000;
  }
  const pct = new RegExp(`\\blos(?:e|ing|t)\\s+(?:about |maybe |around |roughly |like )?${PERCENT}`).exec(text);
  if (pct) {
    const n = Number(pct[1]);
    if (n >= 0 && n <= 100) return n / 100;
  }
  return undefined;
}

/**
 * The rule a replay question asks for, or undefined when it names none Morf can rerun (then the default drop-worst-jobs
 * applies for a plain "replay my year", and an unsupported what-if never gets here: see isUnsupportedWhatIf).
 */
 /** One item or service a price rise names: "raise the price of haircuts 10%", "raise brisket taco prices 15%". */
function raisedItem(text: string): string | undefined {
  const STOP = /^(?:all|my|our|the|every|each|everything|your|menu|shop|store|average|overall)$/;
  const of = /\b(?:rais\w*|increas\w*|bump\w*|put up|charg\w*)\s+(?:the\s+)?(?:price|prices|rate|rates)\s+(?:of|for|on)\s+(?:my |our |the |a |an |all )?([a-z][a-z0-9 &-]{0,40}?)(?=\s+(?:by|to|\d)|\s*[?.,!]|\s*$)/.exec(text);
  const before = /\b(?:rais\w*|increas\w*|bump\w*|put up)\s+(?:my |our |the |all )?([a-z][a-z0-9 &-]{0,40}?)\s+(?:prices?|rates?)\b/.exec(text);
  const words = (of?.[1] ?? before?.[1])?.trim();
  if (!words || words.split(/\s+/).every((w) => STOP.test(w))) return undefined;
  return words.replace(/^(?:all|my|our|the)\s+/, '');
}

/** "1 in 8 are no-shows" is 0.125, "15% no-shows" is 0.15; undefined when the question gives no share. */
function parseNoShows(text: string): number | undefined {
  const ratio = new RegExp(`\\b${COUNT}\\s+(?:in|out of|of every)\\s+${COUNT}\\b[^.?!]{0,30}\\bno[- ]?shows?\\b`).exec(text);
  if (ratio) {
    const a = numberOf(ratio[1]!);
    const b = numberOf(ratio[2]!);
    if (a !== undefined && b && a < b) return Math.round((a / b) * 1000) / 1000;
  }
  const share = new RegExp(`${PERCENT}\\s+(?:of (?:my |our |the )?(?:bookings|appointments|clients|customers) )?(?:are |were |is )?no[- ]?shows?\\b(?!\\s*(?:deposits?|fees?|charges?))`).exec(text);
  const n = share ? Number(share[1]) : NaN;
  return n > 0 && n < 100 ? n / 100 : undefined;
}

export function parseReplayRule(question: string): ReplayRule | undefined {
  if (isUnsupportedWhatIf(question)) return undefined;
  const text = question.toLowerCase().replace(/[\u2019']/g, '');
  if (/\bno[- ]?shows?\b/.test(text)) {
    const deposit = new RegExp(`${PERCENT}\\s+(?:no[- ]?show\\s+)?(?:deposits?|up ?front)`).exec(text);
    const noShows = parseNoShows(text);
    return { id: 'no_show_deposits', percent: deposit ? Number(deposit[1]) : DEFAULT_DEPOSIT_PERCENT, ...(noShows !== undefined ? { noShows } : {}) };
  }
  if (/\b(?:clos\w*|shut\w*|off|drop\w*|cut\w*|skip\w*)\b.{0,30}\b(?:slow\w*|quiet\w*|dead)\b.{0,12}\b(?:days?|hours?|nights?|shifts?)\b/.test(text)) {
    return { id: 'close_slow_day', count: parseCount(question) ?? 1, lose: parseLose(text) ?? 1 };
  }
  if (/\b(?:slow\w*|worst[- ]sell\w*|least profitable|dead|worst)\b.{0,15}\b(?:items?|products?|dishes|menu items?|services?|sellers?)\b/.test(text)) {
    return { id: 'drop_slow_items', count: parseCount(question) ?? DEFAULT_SLOW_ITEMS };
  }
  const item = raisedItem(text);
  const raising = (item !== undefined && new RegExp(PERCENT).test(text)) || /\b(?:rais(?:e|ed|ing)|increas(?:e|ed|ing)|bump(?:ed|ing)?|put up|up) (?:all )?(?:my |our |the )?(?:prices?|rates?|bids?|quotes?)\b|\bcharg(?:e|ed|ing)\b.{0,12}(?:%|percent|per ?cent) more\b|\bprices?\b.{0,10}\b(?:were|was|are|up)\b.{0,10}(?:%|percent)|\bmark(?:ed|ing)? (?:everything |all )?up\b/.test(text);
  if (raising) {
    const percent = percentIn(text, true) ?? DEFAULT_RAISE_PERCENT;
    return { id: 'raise_prices', percent, lose: parseLose(text) ?? DEFAULT_LOSE, ...(item ? { item } : {}) };
  }
  if (/\bdeposits?\b|\bpaid up ?front\b|\bmoney up ?front\b|\bup ?front payments?\b/.test(text)) {
    return { id: 'deposits', percent: percentIn(text) ?? DEFAULT_DEPOSIT_PERCENT };
  }
  const count = parseCount(question);
  return count ? { id: 'drop_worst_jobs', count } : undefined;
}

const DEFAULT_FOR: Readonly<Record<FocusType, AnswerKind>> = { project: 'jobs', client: 'customers', sub: 'subs' };

/** A period on its own asks for the calendar when it is days or a week, and for the overall picture when longer. */
function periodKind(period: Period): AnswerKind {
  const days = (Date.parse(period.to) - Date.parse(period.from)) / 86_400_000 + 1;
  return days <= 14 ? 'week' : 'pulse';
}

function pickFocus(hits: readonly NameHit[], kind: AnswerKind | null): EntityRef | undefined {
  if (!hits.length) return undefined;
  const top = hits.filter((h) => h.hits === hits[0]!.hits);
  if (top.length === 1) return top[0]!.ref;
  // A tie between a job and its client ("Harbor Lofts"): the answer's own preference decides; else the job.
  const order: readonly FocusType[] = kind ? ANSWERS.find((a) => a.kind === kind)!.focus : ['project', 'client', 'sub'];
  for (const type of [...order, 'project', 'client', 'sub'] as FocusType[]) {
    const ofType = top.filter((h) => h.ref.type === type);
    if (ofType.length === 1) return ofType[0]!.ref;
  }
  return undefined;
}

function accepts(kind: AnswerKind, focus: EntityRef | undefined): EntityRef | undefined {
  if (!focus) return undefined;
  return ANSWERS.find((a) => a.kind === kind)!.focus.includes(focus.type) ? focus : undefined;
}

// ---------------------------------------------------------------------------------------------------------------------

export function understand(question: string, ctx: UnderstandContext): Understanding {
  const asking = looksLikeQuestion(question);
  if (isWriteRequest(question) && !asking) return { ok: false, reason: 'write', suggestions: [] };
  // Something to build is passed on the same way: the caller's build paths take it.
  if (isBuildBrief(question)) return { ok: false, reason: 'write', suggestions: [] };

  const normalized = normalizeText(spellPercent(question)).replace(LEAD_IN, '');
  // The period is read for its dates; its words stay in the text ("what does my week look like" is about the week).
  const { period } = findPeriod(normalized, ctx.now);

  // Names first, so "Summit Electric" is a subcontractor and not a word about electrical work.
  const named = findNames(normalized, indexEntities(ctx.entities ?? []));
  const nameWordsUsed = new Set(named.flatMap((h) => h.words));
  const text = nameWordsUsed.size ? tokens(normalized).filter((t) => !nameWordsUsed.has(singular(t))).join(' ') : normalized;

  let scores = scoreKinds(text);
  // An item's price asked about one customer ("what did I charge Maria for the ring dish") is that customer's answer; a
  // cost asked about a job ("what did concrete cost us on Riverside") is the job's. The job is read from the words as
  // typed too, since normalizing makes "the dental job cost" "the dental cost".
  const top = scores[0]!;
  const jobAsked = pickFocus(named, 'job_costs')?.type === 'project' || JOB_WORDS.test(question.toLowerCase());
  const takenBy = top.kind === 'item_prices' && pickFocus(named, 'customer_prices')?.type === 'client' ? 'customer_prices'
    : top.kind === 'item_costs' && jobAsked ? 'job_costs' : null;
  if (takenBy) scores = [{ kind: takenBy, score: top.score }, ...scores.slice(1).filter((s) => s.kind !== takenBy)];
  const best = scores[0]!;
  const second = scores[1]?.score ?? 0;
  const lead = best.score - second;
  const alternatives = scores.slice(1).filter((s) => s.score >= 2).slice(0, 2).map((s) => s.kind);

  const focusHere = pickFocus(named, best.kind);
  const short = tokens(text).length <= 2;
  const clear =
    (best.score >= 3 && lead >= 1.5) ||
    (best.score >= 2 && second <= best.score / 2) ||
    (best.score >= 1.5 && second === 0) ||
    // A little evidence is enough when something else agrees: the period ("what's due tomorrow" is the week), a name the
    // answer narrows to ("is Lakeview finished"), or a one or two word question ("jobs", "payroll").
    (best.score >= 1 && lead > 0 && ((period !== undefined && periodKind(period) === best.kind) || accepts(best.kind, focusHere) !== undefined || short));
  if (clear) {
    const focus = accepts(best.kind, pickFocus(named, best.kind));
    const count = best.kind === 'replay' ? parseCount(question) : undefined;
    const rule = best.kind === 'replay' ? parseReplayRule(question) : undefined;
    return { ok: true, kind: best.kind, period, focus, ...(count ? { count } : {}), ...(rule ? { rule } : {}), confidence: Math.min(1, best.score / 6 + lead / 12), alternatives, via: 'words' };
  }
  if (best.score >= 1) {
    return { ok: false, reason: 'unsure', suggestions: scores.filter((s) => s.score > 0).slice(0, 3).map((s) => s.kind), period, focus: pickFocus(named, null) };
  }

  // Hardly a topic at all: a name ("how's Riverside?") or a period ("what about tomorrow?") carries the question.
  const focus = pickFocus(named, null);
  if (focus) return { ok: true, kind: DEFAULT_FOR[focus.type], period, focus, confidence: 0.7, alternatives: [], via: 'name' };
  if (period) return { ok: true, kind: periodKind(period), period, confidence: 0.6, alternatives: [], via: 'period' };
  if (best.score > 0) return { ok: false, reason: 'unsure', suggestions: scores.filter((s) => s.score > 0).slice(0, 3).map((s) => s.kind) };
  return { ok: false, reason: 'unknown', suggestions: [] };
}

/**
 * The plan for an answer the person picked for `question`: the period in the question, and the name in it when the
 * picked answer takes that kind of name. "RFIs and inspections for Riverside?" then "Inspections" stays on Riverside.
 */
export function planForPick(kind: AnswerKind, question: string, ctx: UnderstandContext): { readonly kind: AnswerKind; readonly period?: Period; readonly focus?: EntityRef } {
  const normalized = normalizeText(question).replace(LEAD_IN, '');
  const { period } = findPeriod(normalized, ctx.now);
  const focus = accepts(kind, pickFocus(findNames(normalized, indexEntities(ctx.entities ?? [])), kind));
  return { kind, ...(period ? { period } : {}), ...(focus ? { focus } : {}) };
}

/** The chooser's answer, checked: only a known kind is ever accepted. */
export function acceptChosenKind(raw: unknown, unsure: NotUnderstood): Understanding {
  const kind = typeof raw === 'object' && raw !== null ? (raw as { kind?: unknown }).kind : undefined;
  if (typeof kind !== 'string' || !ANSWERS.some((a) => a.kind === kind)) return unsure;
  return { ok: true, kind: kind as AnswerKind, period: unsure.period, focus: accepts(kind as AnswerKind, unsure.focus), confidence: 0.6, alternatives: unsure.suggestions.filter((k) => k !== kind), via: 'model' };
}
