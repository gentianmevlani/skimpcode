/**
 * Grow's past customers: everyone the business has done work for, from three places on this Mac, merged into one
 * person each. Pure: the invoices come from the ledger (invoices/model.ts), the customers from the store
 * (messages/clients.ts), the texts from Messages (messages/threads.ts).
 *
 * Merged by the matched customer first, then by phone, then by email. Each person gets the best way to reach them: a
 * text when Messages has a one-to-one conversation with them, else an email, else none.
 */
import { stateOf, type Invoice } from '../invoices/model';
import { matchClient, phoneDigits, samePhone, threadsOf, type Client, type Row } from '../messages/threads';

export type Channel = 'text' | 'email' | 'none';

export interface PastCustomer {
  /** Stable across reads: `client:<id>`, else `phone:<digits>`, `email:<address>` or `name:<name>`. */
  readonly key: string;
  readonly name: string;
  /** The first name for "Hi {first}"; empty when only a number is known. */
  readonly first: string;
  readonly clientId: string | null;
  readonly phone: string | null;
  readonly email: string | null;
  /** Messages' one-to-one conversation (`iMessage;-;+1…`), what a text is sent into. Never a group's. */
  readonly chat: string | null;
  readonly lastText: number | null;
  /** The day of every issued or paid job, ms. */
  readonly jobDates: readonly number[];
  readonly lastJob: number | null;
  /** When the latest payment came in, ms. */
  readonly lastPaid: number | null;
  readonly jobs: number;
  readonly paidCents: number;
  readonly channel: Channel;
}

/** A one-to-one Messages conversation id; a group's has `;+;` and is never used. */
export const ONE_TO_ONE = /^[A-Za-z]{2,12};-;[A-Za-z0-9+@._-]{3,120}$/;

const mail = (s: string | null | undefined): string | null => {
  const e = (s ?? '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
};
/** "2026-11-18" as local midnight, ms; null for anything else. */
export function dayMs(day: string | null | undefined): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day ?? '');
  if (!m) return null;
  const t = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
  return Number.isNaN(t) ? null : t;
}
const looksLikeName = (name: string): boolean => /[a-z]/i.test(name) && !name.includes('@');

interface Bucket {
  key: string;
  name: string;
  clientId: string | null;
  phone: string | null;
  email: string | null;
  chat: string | null;
  chatAt: number;
  lastText: number | null;
  jobDates: number[];
  lastPaid: number | null;
  jobs: number;
  paidCents: number;
  worked: boolean;
  /** Invoice customer ids seen for this person. */
  ids: Set<string>;
}

export interface PastCustomerSources {
  readonly invoices: readonly Invoice[];
  readonly clients: readonly Client[];
  /** Texts from Messages on this Mac. */
  readonly rows: readonly Row[];
}

export function pastCustomers({ invoices, clients, rows }: PastCustomerSources): PastCustomer[] {
  const buckets: Bucket[] = [];
  const add = (b: Partial<Bucket> & { key: string }): Bucket => {
    const made: Bucket = { name: '', clientId: null, phone: null, email: null, chat: null, chatAt: 0, lastText: null, jobDates: [], lastPaid: null, jobs: 0, paidCents: 0, worked: false, ids: new Set<string>(), ...b };
    buckets.push(made);
    return made;
  };
  const byClient = (id: string | null | undefined) => (id ? buckets.find((b) => b.clientId === id || b.ids.has(id)) : undefined);
  const byPhone = (p: string | null | undefined) => (phoneDigits(p) ? buckets.find((b) => samePhone(b.phone, p)) : undefined);
  const byEmail = (e: string | null | undefined) => (mail(e) ? buckets.find((b) => b.email === mail(e)) : undefined);
  const byName = (n: string) => { const k = n.trim().toLowerCase(); return k ? buckets.find((b) => b.name.trim().toLowerCase() === k) : undefined; };

  for (const c of clients) {
    if (byClient(c.id)) continue;
    add({ key: `client:${c.id}`, name: c.name.trim(), clientId: c.id, phone: phoneDigits(c.phone) ? c.phone!.trim() : null, email: mail(c.email) });
  }

  for (const inv of invoices) {
    if (inv.kind === 'credit') continue;
    const state = stateOf(inv);
    if (state !== 'issued' && state !== 'paid' && state !== 'part paid') continue;
    const c = inv.customer;
    const name = (c?.name || inv.billTo || '').trim();
    const phone = phoneDigits(c?.contact) ? c!.contact!.trim() : null;
    const email = mail(c?.email) ?? mail(c?.contact);
    const b = byClient(c?.id) ?? byPhone(phone) ?? byEmail(email) ?? (name ? byName(name) : undefined)
      ?? add({ key: phone ? `phone:${phoneDigits(phone)}` : email ? `email:${email}` : `name:${name.toLowerCase()}`, name });
    if (!b.name && name) b.name = name;
    b.phone ??= phone;
    b.email ??= email;
    b.worked = true;
    if (c?.id) b.ids.add(c.id);
    b.jobs += 1;
    const issued = dayMs(inv.issued);
    const paidDays = (inv.payments ?? []).map((p) => dayMs(p.date)).filter((t): t is number => t !== null);
    const last = Math.max(issued ?? 0, ...paidDays);
    if (last > 0) b.jobDates.push(last);
    if (paidDays.length) b.lastPaid = Math.max(b.lastPaid ?? 0, ...paidDays);
    b.paidCents += (inv.payments ?? []).reduce((s, p) => s + (Number.isFinite(p.amount) ? p.amount : 0), 0);
  }

  for (const t of threadsOf(rows, clients)) {
    const b = byClient(t.clientId) ?? byPhone(t.handle) ?? byEmail(t.handle);
    if (!b) continue; // someone who only texted: not a customer SkimpCode knows of
    if (!b.phone && phoneDigits(t.handle)) b.phone = t.handle;
    if (!b.email && mail(t.handle)) b.email = mail(t.handle);
    for (const r of t.messages) {
      b.lastText = Math.max(b.lastText ?? 0, r.at);
      if (r.guid && ONE_TO_ONE.test(r.guid) && r.at >= b.chatAt) { b.chat = r.guid; b.chatAt = r.at; }
    }
  }

  return buckets.filter((b) => b.worked || b.clientId).map((b) => {
    const named = looksLikeName(b.name);
    const lastJob = b.jobDates.length ? Math.max(...b.jobDates) : null;
    return {
      key: b.key, name: b.name || b.phone || b.email || 'Customer', first: named ? b.name.split(/\s+/)[0]! : '',
      clientId: b.clientId, phone: b.phone, email: b.email, chat: b.chat, lastText: b.lastText,
      jobDates: [...b.jobDates].sort((x, y) => x - y), lastJob, lastPaid: b.lastPaid, jobs: b.jobs, paidCents: b.paidCents,
      channel: b.chat ? 'text' : b.email ? 'email' : 'none',
    };
  });
}

/** The person a text came from, among the past customers. */
export function contactForHandle(handle: string, contacts: readonly PastCustomer[], clients: readonly Client[] = []): PastCustomer | null {
  const client = matchClient(handle, clients);
  if (client) { const c = contacts.find((p) => p.clientId === client.id); if (c) return c; }
  const e = mail(handle);
  return contacts.find((p) => (e ? p.email === e : samePhone(p.phone, handle))) ?? null;
}
