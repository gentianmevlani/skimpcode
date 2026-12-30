/**
 * The invoice, built only from records. Pure: no store, no clock (today is passed in), no model. A missing customer, email or amount is
 * listed in `missing` and never filled in; an invoice with no amount is `blocked` so there is nothing to prepare. Money is whole cents.
 */
import type { Cents, InvoiceDraft, InvoiceLine, UnbilledItem } from './types';

/** One address and nothing else: no spaces, no characters that would let a mailto URL grow a second recipient, header or parameter. */
export const EMAIL_ADDRESS = /^[^\s@?&,;:%<>"]+@[^\s@?&,;:%<>"]+$/;

/** $38,400.00, -$8,500.00, $0.00. No Intl (its output moves with the machine's locale), and never "-$0.00". */
export function dollars(cents: Cents): string {
  const whole = Math.round(cents);
  const abs = Math.abs(whole);
  const text = `${Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${String(abs % 100).padStart(2, '0')}`;
  return `${whole < 0 ? '-' : ''}$${text}`;
}

const escapeRe = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `${job}-NN` one past the biggest NN already used on the job. Numbers that do not look like `${job}-<digits>` are ignored. */
export function nextApplicationNumber(projectNumber: string, numbers: readonly (string | null)[]): string {
  const re = new RegExp(`^${escapeRe(projectNumber)}-(\\d+)$`);
  let max = 0;
  for (const n of numbers) {
    const m = n === null ? null : re.exec(n);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${projectNumber}-${String(max + 1).padStart(2, '0')}`;
}

/** Long jobs have many change orders; past this the rest are one summed line so the email stays well under the mailto limit. */
const MAX_CHANGE_LINES = 30;

export function draftInvoice(item: UnbilledItem, today: string): InvoiceDraft {
  const { project, client } = item;
  const to = { name: client?.name ?? null, contact: client?.contact ?? null, email: client?.email ?? null };
  const lines: InvoiceLine[] = [];
  const notes = [...item.notes];
  let number: string;
  let date = today;
  let periodEnd = today;
  let storedCents: Cents = 0;
  let retainageCents: Cents | null;
  let workCents: Cents | null;
  let dueCents: Cents | null;

  if (item.kind === 'final') {
    number = nextApplicationNumber(project.number, item.payApps.map((p) => p.number));
    if (item.base) {
      lines.push(item.base.from === 'bid'
        ? { label: `Contract: ${item.base.label} (won bid)`, cents: item.base.cents, entity: 'bids', id: item.base.id }
        : { label: `Contract value: ${project.name}`, cents: item.base.cents, entity: 'projects', id: item.base.id });
    }
    for (const c of item.changes.slice(0, MAX_CHANGE_LINES)) lines.push({ label: `Change order: ${c.title}`, cents: c.cents, entity: 'change_orders', id: c.id });
    const rest = item.changes.slice(MAX_CHANGE_LINES);
    if (rest.length) lines.push({ label: `${rest.length} more change orders`, cents: rest.reduce((s, c) => s + c.cents, 0), entity: null, id: null });
    lines.push({ label: 'Contract to date', cents: item.contractCents, entity: null, id: null });
    lines.push({ label: `Billed before (${item.payApps.length} pay application${item.payApps.length === 1 ? '' : 's'})`, cents: -item.billedCents, entity: null, id: null });
    if (item.retainageHeldCents !== 0) lines.push({ label: 'Retainage held back, now due', cents: item.retainageHeldCents, entity: null, id: null });
    lines.push({ label: 'Amount due', cents: item.dueCents, entity: null, id: null });
    workCents = item.workCents;
    retainageCents = item.retainageHeldCents === 0 ? 0 : -item.retainageHeldCents;
    dueCents = item.dueCents;
  } else {
    const d = item.draft!;
    number = d.number ?? nextApplicationNumber(project.number, item.payApps.map((p) => p.number));
    periodEnd = d.periodEnd;
    lines.push({ label: `Work completed to ${d.periodEnd}`, cents: d.workCents, entity: 'pay_applications', id: d.id });
    if (d.retainageCents !== 0) lines.push({ label: 'Retainage held back', cents: d.retainageCents === null ? null : -d.retainageCents, entity: null, id: null });
    lines.push({ label: 'Amount due', cents: d.dueCents, entity: null, id: null });
    storedCents = d.storedCents ?? 0;
    workCents = d.workCents;
    retainageCents = d.retainageCents;
    dueCents = d.dueCents;
    if (workCents !== null && retainageCents !== null && dueCents !== null && workCents - retainageCents !== dueCents) {
      notes.push(`The amounts on pay application ${number} don't add up: ${dollars(workCents)} less ${dollars(retainageCents)} is ${dollars(workCents - retainageCents)}, but it says ${dollars(dueCents)} is due. SkimpCode shows what it says.`);
    }
  }

  let blocked: string | null = null;
  if (dueCents === null) blocked = item.missing[0] ?? `SkimpCode can't work out the amount for ${project.name}.`;
  else if (dueCents <= 0) blocked = 'Nothing to bill.';

  return { kind: item.kind, number, date, periodEnd, project, to, lines, workCents, storedCents, retainageCents, dueCents, missing: item.missing, notes, blocked };
}

/** The words of the email the owner's own mail app opens with. Morf never sends it. Lines end in CRLF, which is what mail expects. */
export function invoiceEmail(draft: InvoiceDraft): { to: string | null; subject: string; body: string } {
  const amount = (c: Cents | null): string => (c === null ? 'missing' : dollars(c));
  const body = [
    draft.to.contact ? `Hello ${draft.to.contact},` : 'Hello,',
    '',
    `Here is invoice ${draft.number} for ${draft.project.name} (job ${draft.project.number}).`,
    '',
    ...draft.lines.filter((l) => l.label !== 'Amount due').map((l) => `${l.label}: ${amount(l.cents)}`),
    '',
    `Amount due: ${amount(draft.dueCents)}`,
    '',
    'Thank you.',
  ].join('\r\n');
  return { to: draft.to.email, subject: `Invoice ${draft.number} for ${draft.project.name}`, body };
}

/** An address that fails the check is left out: Mail opens with an empty To and the owner types it. */
export function mailtoUrl(mail: { to: string | null; subject: string; body: string }): string {
  const to = mail.to && EMAIL_ADDRESS.test(mail.to) ? mail.to : '';
  return `mailto:${to}?subject=${encodeURIComponent(mail.subject)}&body=${encodeURIComponent(mail.body)}`;
}
