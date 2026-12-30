/**
 * The billing card's brain, with no React: which cards are waiting, and what one owner tap does. Every number comes from the billing files
 * (deterministic SQL and whole-cent arithmetic); this file only decides which step a tap is and says it in plain words. Morf never sends
 * anything: "mail" only hands the prepared email to the owner's own Mail, through `openMail`.
 */
import { ymd } from '../answers/sample/plumbline';
import type { Proof } from '../answers/proof';
import type { LocalStore } from '../data/store-plan';
import { draftInvoice, invoiceEmail, mailtoUrl } from './invoice-draft';
import { approveInvoice, claimedPayApps, markSubmitted, openActions, prepareInvoice, recordHandedToMail, type StepResult, type Writer } from './lifecycle';
import type { BillingAction, InvoiceDraft, UnbilledItem } from './types';
import { findUnbilled } from './unbilled';
import { proveInvoice, proveUnbilled } from './unbilled-proof';

export type BillingView =
  | { readonly kind: 'found'; readonly item: UnbilledItem; readonly invoice: InvoiceDraft }
  | { readonly kind: 'action'; readonly action: BillingAction };
export type BillingStep = 'prepare' | 'approve' | 'mail' | 'sent' | 'paid';
export interface StepDeps { readonly write: Writer; readonly openMail?: (url: string) => Promise<boolean> }
/** `invoices`: the step belongs in native Invoices; the caller opens it there. */
export interface StepOutcome { readonly ok: boolean; readonly say: string | null; readonly error: string | null; readonly invoices?: true }

const SAVE_FAILED = 'SkimpCode couldn’t save that. Try again.';
const NOT_READY = 'That step is not ready yet.';
const NO_MAIL = 'Mail opens from SkimpCode on your Mac.';
const MAIL_FAILED = 'Mail didn’t open. Try again.';
/** A paid flag is not payment evidence (invoice-write-guards): received money is recorded and allocated in Invoices. */
export const PAID_IN_INVOICES = 'Record the money you received in Invoices. A paid tap here is not proof of payment, so SkimpCode saves nothing.';

/** Open invoices first (the owner is in the middle of them), then what Morf found; a found final for a job that already has an open one is hidden. */
export async function loadBillingViews(store: LocalStore, now: Date): Promise<BillingView[]> {
  const day = ymd(now);
  const actions = await openActions(store);
  const found = await findUnbilled(store, day, { claimed: await claimedPayApps(store) });
  const openFinal = new Set(actions.filter((a) => a.kind === 'final').map((a) => a.projectId));
  const views: BillingView[] = actions.map((action) => ({ kind: 'action', action }));
  for (const item of found) {
    if (item.kind === 'final' && openFinal.has(item.project.id)) continue;
    views.push({ kind: 'found', item, invoice: draftInvoice(item, day) });
  }
  return views;
}

const failed = (error: string): StepOutcome => ({ ok: false, say: null, error });

function outcome(res: StepResult, say: (a: BillingAction) => string | null): StepOutcome {
  return res.ok ? { ok: true, say: say(res.action), error: null } : failed(res.reason);
}

/** One owner tap. Never throws: a denied or failed save is the same plain sentence, and nothing is half-said. */
export async function runBillingStep(store: LocalStore, deps: StepDeps, view: BillingView, step: BillingStep, now: Date): Promise<StepOutcome> {
  try {
    if (step === 'prepare') {
      if (view.kind !== 'found') return failed(NOT_READY);
      // The proof is saved first so the card can show the records at once; a proof that fails to build never blocks the invoice.
      try { await proveUnbilled(store, view.item, now); } catch { /* the invoice does not depend on it */ }
      return outcome(await prepareInvoice(store, deps.write, view.item, now), (a) => `Invoice ${a.draft.number} is ready. Check it, then approve.`);
    }
    if (view.kind !== 'action') return failed(NOT_READY);
    const { action } = view;
    if (step === 'approve') {
      if (action.state !== 'drafted') return failed(NOT_READY);
      return outcome(await approveInvoice(store, action.id, now), () => null);
    }
    if (step === 'mail') {
      if (action.state !== 'approved') return failed(NOT_READY);
      if (!deps.openMail) return failed(NO_MAIL);
      if (!(await deps.openMail(mailtoUrl(invoiceEmail(action.draft))))) return failed(MAIL_FAILED);
      return outcome(await recordHandedToMail(store, action.id, now), () => 'Opened in Mail. Send it from there, then tell SkimpCode it went out.');
    }
    if (step === 'sent') {
      if (action.state !== 'approved') return failed(NOT_READY);
      return outcome(await markSubmitted(store, deps.write, action.id, now), (a) => `Invoice ${a.draft.number} marked as sent.`);
    }
    if (step === 'paid') {
      if (action.state !== 'submitted') return failed(NOT_READY);
      return { ok: false, say: PAID_IN_INVOICES, error: null, invoices: true };
    }
    return failed(NOT_READY);
  } catch {
    // A denied write (WriteDeniedError) and every other failure read the same to the owner.
    return failed(SAVE_FAILED);
  }
}

/**
 * The proof behind a card, worked out fresh and stored each time it is shown. For an invoice Morf already prepared, the invoice's own pay
 * application is left out of the rows, so the loop's own steps (prepared, sent, paid) never make the proof read as out of date.
 */
export async function proofFor(store: LocalStore, view: BillingView, now: Date): Promise<Proof | null> {
  try {
    if (view.kind === 'found') return await proveUnbilled(store, view.item, now);
    return await proveInvoice(store, view.action, now);
  } catch {
    return null;
  }
}
