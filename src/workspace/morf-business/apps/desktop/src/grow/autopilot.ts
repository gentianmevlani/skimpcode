/**
 * Grow's sending: the owner's Send now, and the autopilot that runs every ten minutes while the app is open for the
 * campaigns the owner turned automatic. No React here: the bridge, the clock and the storage are handed in, so tests
 * run it with a fake Messages, a fake Mail and a fake clock.
 *
 * Every send re-reads the saved state and checks every rule again first (a STOP that came in, Pause all, the caps),
 * then logs what happened. A failure is logged and shown; the rules allow one more try, the next day, and no more.
 */
import { COMMS_EMAIL, footerProblem, MADE_UP_ADDRESS, type CommsMail, type CommsMailResult } from '../../shared/comms-mail';
import { MESSAGES_SEND_MAX, type MessagesSend, type MessagesSendResult } from '../../shared/desktop-canvas';
import type { Invoice } from '../invoices/model';
import type { Row } from '../messages/threads';
import { contactForHandle, type PastCustomer } from './contacts';
import {
  autoKinds, holdFor, queueOf, loadGrow, logSend, newCode, plan, referralCodeFor, renderMessage, saveGrow, subjectFor,
  withAnswers, withCampaign, withReferrals, withStops, type CampaignKind, type GrowState, type Hold,
} from './grow-model';

export const TICK_MS = 10 * 60_000;

type Store = Pick<Storage, 'getItem' | 'setItem'> | null;

export interface GrowDeps {
  readonly scope: string;
  readonly storage: Store;
  now(): number;
  readonly hourOf?: (t: number) => number;
  /** The business's name and postal address, for the email footer main adds. */
  readonly business: string;
  readonly address: string;
  /** Absent: texts can't go (outside the app, or a sample business). */
  readonly sendText?: (m: MessagesSend) => Promise<MessagesSendResult>;
  readonly sendMail?: (m: CommsMail) => Promise<CommsMailResult>;
  /** Addresses that replied "unsubscribe" to the business's emails (workspace comms opt-outs). */
  readonly emailOptOuts?: ReadonlySet<string>;
  readonly random?: () => number;
}

export interface GrowSources {
  readonly contacts: readonly PastCustomer[];
  /** Texts from Messages. */
  readonly rows: readonly Row[];
  /** Mail from Apple Mail, as rows. */
  readonly mail: readonly Row[];
  readonly invoices: readonly Invoice[];
}

export interface BatchResult {
  readonly sent: number;
  readonly failed: number;
  readonly held: Partial<Record<Hold | 'needs-address' | 'no-sender', number>>;
}

/** What came in since last time: STOP replies, referral codes from new customers, survey answers. */
export function refresh(state: GrowState, s: GrowSources): GrowState {
  let next = withStops(state, [...s.rows, ...s.mail]);
  const firstJob = (c: PastCustomer | null) => (c && c.jobDates.length ? c.jobDates[0]! : null);
  next = withReferrals(next, {
    rows: s.rows,
    invoices: s.invoices.filter((i) => i.kind !== 'credit' && i.status !== 'void'),
    whoIs: (handle) => { const c = contactForHandle(handle, s.contacts); return c ? { key: c.key, name: c.name, firstJob: firstJob(c) } : null; },
    nameOf: (key) => s.contacts.find((c) => c.key === key)?.name ?? null,
  });
  next = withAnswers(next, s.rows, s.contacts, 'text');
  next = withAnswers(next, s.mail, s.contacts, 'email');
  return next;
}

const bump = (held: BatchResult['held'], why: keyof BatchResult['held']) => { held[why] = (held[why] ?? 0) + 1; };

/** Sends the planned messages one at a time, each re-checked against the saved state right before it goes. */
export async function sendBatch(d: GrowDeps, items: readonly { kind: CampaignKind; contact: PastCustomer; channel: 'text' | 'email' }[], by: 'owner' | 'auto'): Promise<BatchResult> {
  let sent = 0, failed = 0;
  const held: BatchResult['held'] = {};
  for (const { kind, contact, channel } of items) {
    let state = loadGrow(d.storage, d.scope);
    const now = d.now();
    const hold = holdFor(state, contact, kind, now, { emailOptOuts: d.emailOptOuts, hourOf: d.hourOf, auto: by === 'auto' });
    if (hold === 'paused') { bump(held, 'paused'); break; }
    if (hold) { bump(held, hold); continue; }
    if (channel === 'text' && !d.sendText) { bump(held, 'no-sender'); continue; }
    if (channel === 'email' && (!d.sendMail || !contact.email || !COMMS_EMAIL.test(contact.email) || MADE_UP_ADDRESS.test(contact.email))) { bump(held, 'no-sender'); continue; }
    if (channel === 'email' && footerProblem(d.business, d.address)) { bump(held, 'needs-address'); continue; }

    let code: string | null = null;
    if (kind === 'referral') ({ state, code } = referralCodeFor(state, contact.key, d.random));
    if (kind === 'coupon') code = newCode('CPN', new Set([...Object.values(state.referralCodes), ...state.log.map((l) => l.code ?? '')]), d.random);
    const camp = state.campaigns[kind];
    const words = renderMessage(camp, { first: contact.first, business: d.business, code, now }, channel);

    let ok = false, reason: string | null = null;
    if (words.length > MESSAGES_SEND_MAX && channel === 'text') reason = 'The message is too long for one text.';
    else {
      try {
        if (channel === 'text') {
          const r = await d.sendText!({ chat: contact.chat!, text: words });
          ok = r.ok && !r.opened;
          if (!r.ok) reason = r.reason === 'no-access' ? 'SkimpCode needs permission to control Messages.' : r.reason === 'no-chat' ? 'Messages has no conversation with them.' : 'Messages did not confirm the text.';
          else if (r.opened) reason = 'Opened instead of sent.';
        } else {
          const r = await d.sendMail!({ to: contact.email!, subject: subjectFor(kind, d.business), body: words, business: d.business, address: d.address, attach: null });
          ok = r.ok;
          if (!r.ok) reason = r.message;
        }
      } catch { reason = 'Sending failed.'; }
    }
    // Keep what changed meanwhile (a STOP, Pause all) and add this send to it.
    const latest = loadGrow(d.storage, d.scope);
    const withCode = kind === 'referral' && code ? { ...latest, referralCodes: { ...latest.referralCodes, [contact.key]: code } } : latest;
    saveGrow(d.storage, d.scope, logSend(withCode, { key: contact.key, who: contact.name, at: d.now(), channel, kind, code, ok, reason, by }));
    if (ok) sent += 1; else failed += 1;
  }
  return { sent, failed, held };
}

/** One autopilot turn: read what came in, then send what the automatic campaigns have due, within every rule. */
export async function runAutopilot(d: GrowDeps, s: GrowSources): Promise<BatchResult> {
  const before = loadGrow(d.storage, d.scope);
  const state = refresh(before, s);
  if (state !== before) saveGrow(d.storage, d.scope, state);
  if (state.paused) return { sent: 0, failed: 0, held: { paused: 1 } };
  const kinds = autoKinds(state);
  if (!kinds.length) return { sent: 0, failed: 0, held: {} };
  const items = plan(state, kinds, s.contacts, d.now(), { emailOptOuts: d.emailOptOuts, hourOf: d.hourOf, auto: true });
  return sendBatch(d, items, 'auto');
}

/** The owner's Send now for one campaign: it starts, and what is due today goes. */
export async function sendNow(d: GrowDeps, s: GrowSources, kind: CampaignKind): Promise<BatchResult> {
  const before = loadGrow(d.storage, d.scope);
  let state = refresh(before, s);
  state = withCampaign(state, kind, { on: true, startedAt: state.campaigns[kind].startedAt ?? d.now() });
  saveGrow(d.storage, d.scope, state);
  if (state.paused) return { sent: 0, failed: 0, held: { paused: 1 } };
  const items = plan(state, [kind], s.contacts, d.now(), { emailOptOuts: d.emailOptOuts, hourOf: d.hourOf });
  const done = await sendBatch(d, items, 'owner');
  // Who is still waiting, and on what: the quiet hours, today's limit, the 30-day cap.
  const held = { ...done.held };
  for (const i of queueOf(loadGrow(d.storage, d.scope), kind, s.contacts, d.now(), { emailOptOuts: d.emailOptOuts, hourOf: d.hourOf }).items) {
    if (i.hold && i.hold !== 'already') bump(held, i.hold);
  }
  return { ...done, held };
}

/** One sentence on how a batch went. */
export function batchLine(r: BatchResult): string {
  if (r.held.paused) return 'Paused. Nothing went out.';
  const parts = [r.sent ? `Sent ${r.sent}.` : 'Nothing went out yet.'];
  if (r.failed) parts.push(`${r.failed} didn't go; I'll try once more tomorrow.`);
  if (r.held['needs-address']) parts.push('Emails wait for your mailing address.');
  else if (r.held.quiet) parts.push('Texts wait until 8:00.');
  else if (r.held.limit) parts.push("The rest go tomorrow, within today's limit.");
  return parts.join(' ');
}
