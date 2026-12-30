/**
 * Who is waiting on whom, read from the words of each conversation (threads.ts). No model reads a text: these are
 * plain word lists, so what Morf shows can always be traced to the message that caused it.
 *
 * Waiting on you: they asked for a price or a time and you have not written since, or you said you would get back to
 * them a day or more ago and have not written since. Waiting on them: you sent a price or asked a question three days
 * or more ago and they have not written since. A conversation gives its most pressing item only. Small talk (thanks,
 * ok, emoji, family) gives nothing.
 */
import type { Row, Thread } from './threads';

export type SignalKind = 'call' | 'price' | 'time' | 'promise' | 'quiet';

export interface Signal {
  /** The conversation (Thread.key). */
  readonly key: string;
  readonly who: string;
  readonly clientId: string | null;
  readonly kind: SignalKind;
  /** When the message that caused it was sent, ms since 1970. */
  readonly at: number;
  readonly ago: string;
  /** The start of that message, at most 80 characters. */
  readonly said: string;
}

/** What each kind says to the owner. */
export const SIGNAL_LABEL: Readonly<Record<SignalKind, string>> = {
  call: 'Tried to reach you by phone',
  price: 'Asked for a price',
  time: 'Asked about a time',
  promise: 'You said you’d get back to them',
  quiet: 'Hasn’t written back',
};

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const PROMISE_AFTER = DAY;
const QUIET_AFTER = 3 * DAY;
const RANK: Readonly<Record<SignalKind, number>> = { call: -1, price: 0, time: 1, promise: 2, quiet: 3 };

const PRICE = /\b(?:how much|quote|estimate|pricing|what do you charge|what(?:'s| is) the (?:price|cost)|price (?:for|of|on)|cost (?:for|of|to)|what (?:would|will|does|do) (?:it|that|this|you|they) (?:cost|charge|run))\b/;
const TIME = /\b(?:can you (?:come|make it|fit (?:me|us|it) in|squeeze (?:me|us) in)|are you open|(?:you guys|y'all) open|open (?:today|tonight|tomorrow|on|this|sunday|saturday)|do you have (?:anything|any (?:openings?|room|availability|slots?|spots?)|room|a (?:slot|spot|day))|available|availability|any openings?|when can you|can (?:i|we) (?:come|bring|drop|book|stop))\b/;
/** A sentence that asks without a question mark: "can I get a quote for 3 dozen", "are you open sunday". */
const REQUEST = /^(?:(?:hi|hey|hello|yo|morning)\b[\s,!]*)?(?:are|is|do|does|can|could|would|will|any)\b|\b(?:(?:can|could|would|will) (?:i|you|we) (?:get|have|do|come|make|fit|send|give|see|bring|drop|book)|how much (?:for|is|are|do|does|would|will|to)|i(?:'d| would) like|(?:i|we) need|need (?:a|an|some|it)|looking for|interested in|send me)\b/;
/** An invitation, not a booking: "can you come to dinner Sunday?" */
const INVITE = /\bcan you (?:come|make it)\b/;
const SOCIAL = /\b(?:dinner|lunch|brunch|party|birthday|bbq|wedding|game|movie|drinks|church|grandma|grandpa|mom|dad)\b/;
const THANKED = /\b(?:thanks|thank you|thx|got) (?:for )?(?:the|your) (?:quote|estimate|price)\b/g;
const PROMISE = /\b(?:i(?:'ll| will|ll) (?:send|get back|get you|get it|get that|let you know|call|text|email|check|look|have|drop|bring|follow up|find out|come by|swing by)|(?:will|should) have (?:it|that|them|those|your)\b[^.?!]{0,30}\b(?:by|on|tomorrow|today|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|next week)|let me (?:check|see|find out|look|ask|get back))\b/;
const MONEY = /\$\s?\d|\b\d[\d,]*(?:\.\d\d)?\s?(?:dollars|bucks|usd)\b/;
const QUOTED = /\b(?:quote|estimate|price|total|deposit)\b/;

/** Lower case, straight apostrophes, one space; thanks for a price is not asking for one. */
const plain = (text: string) => text.toLowerCase().replace(/[‘’]/g, "'").replace(THANKED, ' ').replace(/\s+/g, ' ').trim();
const sentences = (text: string) => plain(text).split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
/** A sentence with these words that is a question or a request. */
const asks = (text: string, words: RegExp, also: (s: string) => boolean = () => true) =>
  sentences(text).some((s) => words.test(s) && (s.endsWith('?') || REQUEST.test(s)) && also(s));

export const asksPrice = (text: string): boolean => asks(text, PRICE);
export const asksTime = (text: string): boolean => asks(text, TIME, (s) => !(INVITE.test(s) && SOCIAL.test(s)));
export const promised = (text: string): boolean => PROMISE.test(plain(text));
const priced = (text: string) => { const t = plain(text); return MONEY.test(t) || QUOTED.test(t); };

/** How long ago, as an owner says it. */
export function agoText(ms: number): string {
  const n = (v: number, one: string) => `${v} ${one}${v === 1 ? '' : 's'} ago`;
  if (ms < 60_000) return 'just now';
  if (ms < HOUR) return n(Math.floor(ms / 60_000), 'minute');
  if (ms < DAY) return n(Math.floor(ms / HOUR), 'hour');
  if (ms < 2 * DAY) return 'yesterday';
  if (ms < 14 * DAY) return n(Math.floor(ms / DAY), 'day');
  return n(Math.floor(ms / (7 * DAY)), 'week');
}

/** At most the first 80 characters, never cutting an emoji in half. */
export function firstWords(text: string, max = 80): string {
  const chars = Array.from(text.replace(/\s+/g, ' ').trim());
  return chars.length <= max ? chars.join('') : `${chars.slice(0, max - 1).join('').trimEnd()}…`;
}

/** The one thing this conversation is waiting on, or null. */
export function signalOf(thread: Thread, now: number): Signal | null {
  const m = thread.messages;
  let mine = -1;
  let theirs = -1;
  m.forEach((r, i) => { if (r.fromMe) mine = i; else theirs = i; });
  const item = (kind: SignalKind, r: Row): Signal => ({ key: thread.key, who: thread.who, clientId: thread.clientId, kind, at: r.at, ago: agoText(Math.max(0, now - r.at)), said: firstWords(r.text) });

  // Their asks since you last wrote.
  const unanswered = m.slice(mine + 1);
  const price = unanswered.find((r) => asksPrice(r.text));
  if (price) return item('price', price);
  const time = unanswered.find((r) => asksTime(r.text));
  if (time) return item('time', time);

  // Your side counts only where there is business: a customer, a price, or something they asked.
  const business = thread.clientId !== null || m.some((r) => priced(r.text) || (!r.fromMe && (asksPrice(r.text) || asksTime(r.text))));
  if (!business || mine < 0) return null;
  const last = m[mine]!;
  if (promised(last.text) && now - last.at >= PROMISE_AFTER) return item('promise', last);
  const waiting = m.slice(theirs + 1).find((r) => priced(r.text) || r.text.includes('?'));
  if (waiting && now - waiting.at >= QUIET_AFTER) return item('quiet', waiting);
  return null;
}

/**
 * Every conversation's item, in two lists: missed calls first (calls.ts, passed in), then prices, times, promises; the
 * longest waiting first. One line per person: a missed call stands for that person's texts too.
 */
export function signalsOf(threads: readonly Thread[], now: number, calls: readonly Signal[] = []): { waitingOnYou: Signal[]; waitingOnThem: Signal[] } {
  const called = new Set(calls.map((c) => c.key));
  const all = [...calls, ...threads.filter((t) => !called.has(t.key)).map((t) => signalOf(t, now)).filter((s): s is Signal => s !== null)]
    .sort((a, b) => RANK[a.kind] - RANK[b.kind] || a.at - b.at);
  return { waitingOnYou: all.filter((s) => s.kind !== 'quiet'), waitingOnThem: all.filter((s) => s.kind === 'quiet') };
}
