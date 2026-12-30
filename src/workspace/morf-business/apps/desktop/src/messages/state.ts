/**
 * Whether the Messages panel is up, and whether the owner turned Messages on. Its own file, so anything can open the
 * panel without loading it. Off until the owner turns it on; the switch lives in localStorage on this Mac only.
 */
import { createStore } from '../widget-runtime/registry';
import type { Pick } from './picks';

export const MESSAGES_KEY = 'morf.messages.v1';

export const messagesPanel = createStore<{ readonly open: boolean; readonly payments?: true }>({ open: false });
export const openMessages = (): void => messagesPanel.set({ open: true });
export const openTextToPaid = (): void => messagesPanel.set({ open: true, payments: true });
export const closeMessages = (): void => messagesPanel.set({ open: false });

function readSwitch(): boolean {
  try { return globalThis.localStorage?.getItem(MESSAGES_KEY) === 'on'; } catch { return false; }
}

export const messagesSwitch = createStore<boolean>(readSwitch());

/** Turns reading Messages on or off, and remembers it. */
export function setMessagesOn(on: boolean): void {
  try {
    if (on) globalThis.localStorage?.setItem(MESSAGES_KEY, 'on');
    else globalThis.localStorage?.removeItem(MESSAGES_KEY);
  } catch { /* storage refused: the switch still holds for this run */ }
  messagesSwitch.set(on);
}

/** The drafts (drafts.ts draftId) the owner already made an invoice from, so the same texts never offer it twice. */
export const BILLED_KEY = 'morf.messages.billed.v1';

export function billedDrafts(): Set<string> {
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(BILLED_KEY) ?? '[]') as unknown;
    return new Set(Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string') : []);
  } catch { return new Set(); }
}

/** Texts are read 30 days back, so the newest 500 is far more than can come up again. */
export function markBilled(id: string): void {
  try { globalThis.localStorage?.setItem(BILLED_KEY, JSON.stringify([id, ...[...billedDrafts()].filter((v) => v !== id)].slice(0, 500))); } catch { /* storage refused: the invoice is kept; the draft may be offered once more */ }
}

/**
 * Whether the owner let a model read their texts (picks.ts). Off until they turn it on in the panel, which says what
 * leaves the Mac. Turning it off also forgets what the model read.
 */
export const AI_KEY = 'morf.messages.ai.v1';
/** What the model pointed at, per conversation, so the same texts are not sent twice. Ids and a total: never a text. */
export const PICKS_KEY = 'morf.messages.picks.v1';

function readAi(): boolean {
  try { return globalThis.localStorage?.getItem(AI_KEY) === 'on'; } catch { return false; }
}

export const messagesAi = createStore<boolean>(readAi());

export function setMessagesAi(on: boolean): void {
  try {
    if (on) globalThis.localStorage?.setItem(AI_KEY, 'on');
    else { globalThis.localStorage?.removeItem(AI_KEY); globalThis.localStorage?.removeItem(PICKS_KEY); }
  } catch { /* storage refused: the switch still holds for this run */ }
  messagesAi.set(on);
}

/** A conversation's picks, and the id of its newest text when they were read: a newer text means read it again. */
export interface KeptPicks { readonly last: number; readonly picks: readonly Pick[] }

export function loadPicks(): Record<string, KeptPicks> {
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(PICKS_KEY) ?? '{}') as unknown;
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, KeptPicks>) : {};
  } catch { return {}; }
}

/** Texts are read 30 days back, so the 200 conversations read last are far more than can come up again. */
export function savePicks(all: Readonly<Record<string, KeptPicks>>): void {
  try { globalThis.localStorage?.setItem(PICKS_KEY, JSON.stringify(Object.fromEntries(Object.entries(all).slice(-200)))); } catch { /* storage refused: those texts are read again next time */ }
}

/**
 * The invoices made from texts: which conversation each came from, what the work was, and when Morf texted about it,
 * so the panel can offer to text it and then to nudge (follow.ts). The invoice itself lives in the invoice ledger.
 */
export const FOLLOW_KEY = 'morf.messages.follow.v1';

export interface Followed {
  /** The invoice's id in the ledger. */
  readonly invoice: string;
  /** The conversation (Thread.key). */
  readonly key: string;
  readonly what: string;
  /** When the invoice was made, ms since 1970: a payment said before then is not about it. */
  readonly made: number;
  /** When Morf texted about it, each time the owner pressed Send. */
  readonly sent: readonly number[];
}

export function loadFollowed(): Followed[] {
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(FOLLOW_KEY) ?? '[]') as unknown;
    return Array.isArray(raw) ? (raw as Followed[]).filter((f) => f && typeof f.invoice === 'string' && typeof f.key === 'string' && Array.isArray(f.sent)) : [];
  } catch { return []; }
}

export function saveFollowed(all: readonly Followed[]): void {
  try { globalThis.localStorage?.setItem(FOLLOW_KEY, JSON.stringify(all.slice(-200))); } catch { /* storage refused: the invoice is kept; SkimpCode forgets it came from a text */ }
}

/** How customers pay this business, in the owner's own words or link. Per business, like the invoice ledger. */
export const payLineKey = (scope = ''): string => (scope ? `morf.messages.payline.v1:${scope}` : 'morf.messages.payline.v1');

export function loadPayLine(scope = ''): string {
  try { return globalThis.localStorage?.getItem(payLineKey(scope)) ?? ''; } catch { return ''; }
}

export function savePayLine(scope: string, line: string): void {
  try {
    if (line.trim()) globalThis.localStorage?.setItem(payLineKey(scope), line.trim().slice(0, 200));
    else globalThis.localStorage?.removeItem(payLineKey(scope));
  } catch { /* storage refused: SkimpCode asks again */ }
}
