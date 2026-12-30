/**
 * A business question, end to end: understand it, read the numbers, say the line. Returns what the card should become,
 * or `pass` when it is not a question these answers take (a change to make, a named desktop widget), so the caller's
 * older paths still get it. The optional chooser is the model fallback for questions the words leave unsure; it can only
 * pick one of the answer kinds, and its pick is checked (acceptChosenKind).
 */
import type { LocalStore } from '../data/local-store';
import { currentViewsBridge, type ViewsBridge } from '../experience/business/view-bridge';
import { SOURCES, hasRecords, readAnswer, readEntities, type AnswerData, type AskPlan, readsPeriod } from './data';
import { ANSWERS, type AnswerKind } from './kinds';
import { plannedWeek } from './period';
import { eventCursor, newAskKey, type Proof } from './proof';
import { proveAnswer } from './proof-answer';
import { PRICE_KINDS, priceKindFor } from './price-memory';
import { ymd } from './sample/plumbline';
import { headline } from './say';
import { acceptChosenKind, looksLikeQuestion, parseCount, parseReplayRule, understand, type EntityRef, type Understood } from './understand';

type Store = Pick<LocalStore, 'query' | 'tenantId'>;

export interface Insight {
  readonly question: string;
  readonly plan: AskPlan;
  readonly data: AnswerData;
  /** Morf's sentence over the card. */
  readonly line: string;
  /** The store has nothing of this kind yet. */
  readonly empty: boolean;
  /** Empty, and a spreadsheet can fill it (import/targets.ts): the Mac says "import a spreadsheet"; the phone cannot. */
  readonly fromFile?: boolean;
  readonly via: Understood['via'];
  readonly asOf: string;
  /** The records behind the card's main number, worked out and stored when the number was made (proof.ts). */
  readonly proof?: Proof;
}

export type AskOutcome =
  | { readonly kind: 'insight'; readonly insight: Insight }
  | { readonly kind: 'choose'; readonly question: string; readonly suggestions: readonly AnswerKind[]; readonly unknown: boolean }
  | { readonly kind: 'pass' };

/** Asks the model to pick one answer kind for a question the words could not settle. Main runs it; null = no pick. */
export type AnswerChooser = (ask: { question: string; kinds: readonly { kind: AnswerKind; about: string; examples: readonly string[] }[]; shortlist: readonly AnswerKind[] }) => Promise<unknown>;

/**
 * The chooser in the app: main runs the model (the keys live there) and holds the list of answers itself, so only the
 * question and the shortlist cross. No bridge (a browser, a test) is no pick, and Morf offers the choice instead.
 */
export function bridgeAnswerChooser(bridge: () => Pick<ViewsBridge, 'chooseAnswer'> | undefined = currentViewsBridge): AnswerChooser {
  return async ({ question, shortlist }) => (await bridge()?.chooseAnswer?.({ question, shortlist })) ?? null;
}

export interface AskOptions {
  readonly now?: Date;
  readonly entities?: readonly EntityRef[];
  readonly chooser?: AnswerChooser;
}

/**
 * The answer a business keeps the asked thing in. A garage's day is its work orders, not a construction schedule: "what's
 * on today" there is the board; a salon's, a clinic's or a cleaner's is the appointment book. Only when the business has
 * none of the usual records and does keep the other, so a contractor's week and jobs stay exactly theirs.
 */
export async function kindFor(store: Store, kind: AnswerKind, question = ''): Promise<AnswerKind> {
  if ((kind === 'week' || kind === 'jobs') && !(await hasRecords(store, kind))) {
    if (kind === 'jobs' && (await hasRecords(store, 'work_orders'))) return 'work_orders';
    if (await hasRecords(store, 'appointments')) return 'appointments';
    if (await hasRecords(store, 'work_orders')) return 'work_orders';
  }
  // "How are bookings this week" is the book where the business keeps one, and its sales where it does not.
  if (kind === 'sales' && /\bbook(?:ings?|ed)\b/i.test(question) && (await hasRecords(store, 'appointments'))) return 'appointments';
  // "Any appointments this week" asked of a business with a job schedule and no book is its week.
  if (kind === 'appointments' && !(await hasRecords(store, 'appointments')) && (await hasRecords(store, 'week'))) return 'week';
  return kind;
}

/** The answers a brought-in file feeds: sales, what sold, orders, stock, customers, and the prices and costs in them. */
const IMPORTABLE: ReadonlySet<AnswerKind> = new Set<AnswerKind>(['sales', 'top_items', 'orders', 'stock', 'customers', 'customer_prices', 'item_prices', 'item_costs']);

export async function answerFor(store: Store, question: string, wanted: AskPlan, via: Understood['via'], now: Date, options: { readonly proofKey?: string } = {}): Promise<Insight> {
  // The record log's place before anything is read: a change that lands while this answer is worked out counts as after it.
  const cursor = await eventCursor(store);
  const kind = await priceKindFor(store, await kindFor(store, wanted.kind, question), question);
  // The book is read for a day unless more was asked: "what does my week look like" moved to it still means the week.
  const span = wanted.period ?? (kind === 'appointments' && wanted.kind === 'week' ? plannedWeek(now) : undefined);
  const moved: AskPlan = kind === wanted.kind ? wanted : { kind, ...(span ? { period: span } : {}), ...(kind === 'appointments' && wanted.focus ? { focus: wanted.focus } : {}) };
  // A replay uses the rule the question names (drop jobs, deposits, a price rise), however the answer was chosen (words, model or pick).
  const count = kind === 'replay' ? wanted.count ?? parseCount(question) : undefined;
  const rule = kind === 'replay' ? wanted.rule ?? parseReplayRule(question) : undefined;
  // A price or a cost is looked up by the thing the question names, so its plan carries the question's words.
  const priced: AskPlan = PRICE_KINDS.has(kind) ? { ...moved, words: question } : moved;
  const asked: AskPlan = { ...priced, ...(count ? { count } : {}), ...(rule ? { rule } : {}) };
  // The plan the answer carries is what was read. An answer that says how things stand now ("how are my jobs this
  // month") is not read for the period, so it does not keep one to be shown under.
  const { period: _unread, ...standing } = asked;
  const plan: AskPlan = readsPeriod(asked.kind) ? asked : standing;
  const [data, any] = await Promise.all([readAnswer(store, plan, now), hasRecords(store, plan.kind)]);
  const empty = !any;
  // Nothing recorded is "not set yet", never "all clear": a new store says nothing about who owes what. Said plainly,
  // in words any business uses (owner, 2026-11-13: fix the wording when the business has no records).
  const line = empty ? `SkimpCode has no ${SOURCES[plan.kind].name} for your business yet.` : headline(data, plan, ymd(now));
  // What a spreadsheet can fill says so where it can be done (the Mac's card): an owner with a file is one sentence away.
  const fromFile = empty && IMPORTABLE.has(plan.kind);
  // The proof never throws and never holds the answer back; a kept card passes its board id so it keeps one proof, not a trail.
  const proof = await proveAnswer(store, { key: options.proofKey ?? newAskKey(), question, plan, data, empty, now, cursor });
  return { question, plan, data, line, empty, ...(fromFile ? { fromFile } : {}), via, asOf: now.toISOString(), ...(proof ? { proof } : {}) };
}

export async function askBusiness(store: Store, question: string, options: AskOptions = {}): Promise<AskOutcome> {
  const now = options.now ?? new Date();
  const entities = options.entities ?? (await readEntities(store));
  let u = understand(question, { now, entities });
  if (!u.ok && u.reason === 'write') return { kind: 'pass' };
  // The model is asked when the words half-know (unsure), and when they know nothing but it reads as a question.
  if (!u.ok && options.chooser && (u.reason === 'unsure' || (u.reason === 'unknown' && looksLikeQuestion(question)))) {
    try {
      const raw = await options.chooser({ question, kinds: ANSWERS.map((a) => ({ kind: a.kind, about: a.about, examples: a.examples })), shortlist: u.suggestions });
      u = acceptChosenKind(raw, u);
    } catch {
      // The model is a helper: when it fails, Morf offers the choice instead.
    }
  }
  if (!u.ok) return { kind: 'choose', question, suggestions: u.suggestions, unknown: u.reason === 'unknown' };
  const insight = await answerFor(store, question, { kind: u.kind, period: u.period, focus: u.focus, ...(u.kind === 'replay' && u.count ? { count: u.count } : {}), ...(u.kind === 'replay' && u.rule ? { rule: u.rule } : {}) }, u.via, now);
  return { kind: 'insight', insight };
}
