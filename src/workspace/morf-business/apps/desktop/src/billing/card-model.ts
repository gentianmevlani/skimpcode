/**
 * What the billing card says and shows, as plain functions the card, the controller and their tests share. The owner's words live here:
 * short sentences, never draft, sync, entity or payload. Nothing is sent by Morf; every step is one owner tap.
 */
import { dollars } from './invoice-draft';
import type { BillingView, BillingStep } from './controller';

export type ButtonId = BillingStep | 'records';
export interface CardButton { readonly id: ButtonId; readonly label: string; readonly primary: boolean }

/** A fixed list, not Intl: the same words on every Mac and in every test. */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** 'Nov 13' from YYYY-MM-DD (read as that local day, so no time zone moves it) or from an ISO time (read in local time). */
export function shortDay(isoOrYmd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoOrYmd);
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(isoOrYmd);
  if (Number.isNaN(d.getTime())) return isoOrYmd;
  return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
}

const numberOf = (view: BillingView): string => (view.kind === 'found' ? view.invoice.number : view.action.draft.number);

/** 'Work done, not billed' for a found bill, 'Invoice P-2402-12' once Morf has prepared one; ' · 1 of 3' when more wait. index is 0-based. */
export function cardTitle(view: BillingView, index: number, count: number): string {
  const base = view.kind === 'found' ? 'Work done, not billed' : `Invoice ${numberOf(view)}`;
  return count > 1 ? `${base} · ${index + 1} of ${count}` : base;
}

export function closedLine(action: { draft: { number: string }; dueCents: number }): string {
  return `Paid: invoice ${action.draft.number}, ${dollars(action.dueCents)}. Card closed.`;
}

export function cardLine(view: BillingView): string {
  if (view.kind === 'found') {
    const { item, invoice } = view;
    if (item.kind === 'final') {
      return item.dueCents === null
        ? `${item.project.name} is finished, but SkimpCode can't tell what is left to bill.`
        : `${item.project.name} is finished. ${dollars(item.dueCents)} has not been billed.`;
    }
    return `Pay application ${invoice.number} for ${item.project.name} covers work to ${shortDay(item.draft?.periodEnd ?? invoice.periodEnd)} and was never sent.`;
  }
  const { action } = view;
  if (action.state === 'drafted') return `Ready: ${dollars(action.dueCents)} to ${action.draft.to.name ?? 'the customer'}. Check it, then approve.`;
  if (action.state === 'approved') return action.handedAt ? `Opened in Mail ${shortDay(action.handedAt)}. Did it go out?` : 'Approved. Open it in Mail to send it.';
  if (action.state === 'submitted') return `Sent ${shortDay(action.submittedAt ?? action.draftedAt)}. Waiting for ${dollars(action.dueCents)}.`;
  return closedLine(action);
}

export function cardButtons(view: BillingView): CardButton[] {
  const records: CardButton = { id: 'records', label: 'Show the records', primary: false };
  if (view.kind === 'found') {
    return view.invoice.blocked ? [records] : [records, { id: 'prepare', label: 'Prepare the invoice', primary: true }];
  }
  const { action } = view;
  if (action.state === 'drafted') return [records, { id: 'approve', label: 'Approve', primary: true }];
  if (action.state === 'approved') {
    const handed = action.handedAt !== null;
    return [records, { id: 'mail', label: 'Open in Mail', primary: !handed }, { id: 'sent', label: 'It went out', primary: handed }];
  }
  if (action.state === 'submitted') return [records, { id: 'paid', label: 'Record payment in Invoices', primary: true }];
  return [records];
}
