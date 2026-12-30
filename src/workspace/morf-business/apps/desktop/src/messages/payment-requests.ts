import { MESSAGES_SEND_MAX } from '../../shared/desktop-canvas';
import { money } from '../invoices/model';
import { saysPaid, type BillDraft, type Said } from './drafts';
import { NUDGE_AFTER, NUDGE_AGAIN } from './follow';
import type { Row, Thread } from './threads';

export interface PaymentRecipient { readonly handle: string; readonly chat: string; readonly guid: string | null }
export interface ConfirmedReceipt { readonly cents: number; readonly reference: string; readonly at: number }

export interface PaymentRequest {
  readonly id: string;
  readonly draft: BillDraft;
  readonly recipient: PaymentRecipient;
  readonly work: string;
  readonly cents: number;
  readonly created: number;
  readonly sentCount: number;
  readonly lastSent: number | null;
  /** Written before calling the transport. A crash or an uncertain result leaves the attempt for review. */
  readonly delivery: { readonly text: string; readonly at: number; readonly opened: boolean } | null;
  readonly receipts: readonly ConfirmedReceipt[];
  readonly repliesReviewedThrough: number;
}

export type RequestStep = 'ready' | 'delivery' | 'wait' | 'remind' | 'reported' | 'received';

export const paymentRequestsKey = (scope: string): string => `morf.messages.requests.v1:${scope}`;
export const requestReference = (request: PaymentRequest): string => `TP-${request.id.replace(/-/g, '').slice(0, 12).toUpperCase()}`;

const validTime = (time: unknown): time is number => typeof time === 'number' && Number.isSafeInteger(time) && time >= 0;
const validAmount = (amount: unknown): amount is number => validTime(amount) && amount > 0;
const validEvidence = (evidence: Said | undefined): boolean => !!evidence && Number.isSafeInteger(evidence.id) && validTime(evidence.at) && typeof evidence.said === 'string';
const validReceipt = (receipt: ConfirmedReceipt): boolean => !!receipt && validAmount(receipt.cents) && validTime(receipt.at)
  && typeof receipt.reference === 'string' && receipt.reference.trim().length > 0 && receipt.reference.length <= 160;
export const outstandingCents = (request: PaymentRequest): number => request.cents - request.receipts.reduce((total, receipt) => total + receipt.cents, 0);

function validRequest(request: PaymentRequest): boolean {
  return !!request && typeof request.id === 'string' && /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(request.id)
    && typeof request.work === 'string' && validAmount(request.cents) && validTime(request.created)
    && validTime(request.sentCount) && validTime(request.repliesReviewedThrough) && (request.sentCount === 0 ? request.lastSent === null : validTime(request.lastSent))
    && typeof request.recipient?.handle === 'string' && typeof request.recipient?.chat === 'string' && (request.recipient.guid === null || typeof request.recipient.guid === 'string')
    && typeof request.draft?.key === 'string' && typeof request.draft.who === 'string' && typeof request.draft.what === 'string'
    && validAmount(request.draft.cents) && validEvidence(request.draft.price) && validEvidence(request.draft.done)
    && (request.draft.acceptance === undefined || validEvidence(request.draft.acceptance))
    && (request.draft.part === undefined || (!!request.draft.part && validAmount(request.draft.part.cents) && validEvidence(request.draft.part.said)))
    && (request.delivery === null || (!!request.delivery && validTime(request.delivery.at) && typeof request.delivery.text === 'string'
      && request.delivery.text.length > 0 && request.delivery.text.length <= MESSAGES_SEND_MAX && typeof request.delivery.opened === 'boolean'))
    && Array.isArray(request.receipts) && request.receipts.every(validReceipt) && outstandingCents(request) >= 0;
}

export function loadPaymentRequests(scope: string): PaymentRequest[] {
  if (!scope) return [];
  try {
    const requests: unknown = JSON.parse(localStorage.getItem(paymentRequestsKey(scope)) ?? '[]');
    if (Array.isArray(requests) && requests.every(validRequest) && new Set(requests.map((r) => r.id)).size === requests.length) return requests;
  } catch { /* Preserve the original storage on any read failure. */ }
  throw new Error('Saved payment requests could not be read on this Mac.');
}

/** The caller holds the business's request lock and checks the active scope before starting an action. */
export function updatePaymentRequests(scope: string, change: (current: readonly PaymentRequest[]) => readonly PaymentRequest[]): PaymentRequest[] {
  if (!scope || scope.startsWith('demo:')) throw new Error('Open your business to save payment requests.');
  const next = [...change(loadPaymentRequests(scope))];
  try { localStorage.setItem(paymentRequestsKey(scope), JSON.stringify(next)); }
  catch { throw new Error('SkimpCode couldn’t save this payment request on this Mac.'); }
  return next;
}

/** Texts can quote two jobs in one message. Compare the work as well as its evidence. */
export function sameOpportunity(a: BillDraft, b: BillDraft): boolean {
  const samePrice = a.price.id === b.price.id && a.price.at === b.price.at;
  const sameDone = a.done.id === b.done.id && a.done.at === b.done.at;
  return (samePrice && a.cents === b.cents) || (sameDone && (samePrice || a.what === b.what));
}

/** Bind delivery to an actual evidence conversation. Customer records may merge multiple channels. */
export function recipientFor(draft: BillDraft, threads: readonly Thread[]): PaymentRecipient | null {
  const thread = threads.find((candidate) => candidate.key === draft.key);
  const done = thread?.messages.find((row) => row.id === draft.done.id && row.at === draft.done.at);
  const price = thread?.messages.find((row) => row.id === draft.price.id && row.at === draft.price.at);
  const row = [done, price].find((entry) => entry?.guid) ?? done ?? price;
  return row ? { handle: row.handle, chat: row.chat, guid: row.guid ?? null } : null;
}

export function makePaymentRequest(draft: BillDraft, recipient: PaymentRecipient, work: string, cents: number, now: number): PaymentRequest {
  if (!work.trim() || work.length > 160 || !validAmount(cents)) throw new Error('Enter the work and a positive USD amount.');
  return { id: crypto.randomUUID(), draft, recipient, work: work.trim(), cents, created: now, sentCount: 0, lastSent: null, delivery: null, receipts: [], repliesReviewedThrough: 0 };
}

export function paymentMessage(request: PaymentRequest, payLine: string, remind: boolean): string {
  const amount = money(outstandingCents(request));
  const ask = remind ? `Hi! Following up on the ${amount} for ${request.work}.` : `Hi! The amount due for ${request.work} is ${amount}.`;
  const pay = payLine.trim();
  return [ask, pay ? `How to pay: ${pay}` : '', `Reference: ${requestReference(request)}`, 'Thank you!'].filter(Boolean).join('\n');
}

const sameConversation = (request: PaymentRequest, row: Row): boolean => (
  request.recipient.guid ? row.guid === request.recipient.guid : row.chat === request.recipient.chat && row.handle === request.recipient.handle
);

export function deliveryEvidence(request: PaymentRequest, rows: readonly Row[]): Row | undefined {
  const attempt = request.delivery;
  return attempt ? rows.find((row) => row.fromMe && sameConversation(request, row)
    && row.at >= Math.floor(attempt.at / 1000) * 1000 && row.text.trim() === attempt.text) : undefined;
}

export function reportedPayment(request: PaymentRequest, rows: readonly Row[]): Row | undefined {
  const after = Math.max(request.lastSent ?? 0, request.delivery?.at ?? 0, request.draft.done.at, request.repliesReviewedThrough);
  const reference = requestReference(request);
  return rows.filter((row) => !row.fromMe && sameConversation(request, row) && row.at > after && saysPaid(row))
    .filter((row) => {
      const references = row.text.toUpperCase().match(/\bTP-[\dA-F]{12}\b/g);
      // A reply without a reference can pause reminders for review, but it cannot identify a payment.
      return !references || references.includes(reference);
    })
    .reduce<Row | undefined>((latest, row) => !latest || row.at > latest.at ? row : latest, undefined);
}

export function requestStep(request: PaymentRequest, report: Row | undefined, now: number): RequestStep {
  if (outstandingCents(request) === 0) return 'received';
  if (request.delivery) return 'delivery';
  if (report) return 'reported';
  if (request.lastSent === null) return 'ready';
  return now - request.lastSent >= (request.sentCount === 1 ? NUDGE_AFTER : NUDGE_AGAIN) ? 'remind' : 'wait';
}

export function sentRequest(request: PaymentRequest, at: number): PaymentRequest {
  return { ...request, lastSent: at, sentCount: request.sentCount + 1, delivery: null };
}

export function recordRequestReceipt(request: PaymentRequest, receipt: ConfirmedReceipt): PaymentRequest {
  const outstanding = outstandingCents(request);
  if (!validReceipt(receipt) || receipt.cents > outstanding) throw new Error('Enter a confirmed amount within the remaining balance and its receipt reference.');
  if (request.receipts.some((prior) => prior.reference.toLowerCase() === receipt.reference.toLowerCase())) throw new Error('This receipt reference is already recorded for the request.');
  return { ...request, receipts: [...request.receipts, receipt], delivery: receipt.cents === outstanding ? null : request.delivery };
}
