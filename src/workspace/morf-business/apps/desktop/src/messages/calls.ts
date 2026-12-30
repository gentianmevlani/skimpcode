/**
 * Missed calls the owner has not answered, from the call history on this Mac (electron/calls-reader.ts). One line per
 * person, joined to their texts' conversation and matched to the business's customers the way texts are (threads.ts).
 * A call counts as answered back once the owner called them or texted them after it.
 */
import { agoText, type Signal } from './signals';
import { matchClient, phoneDigits, samePhone, showHandle, type Client, type Thread } from './threads';

/** One call, as the reader hands it over. */
export interface Call {
  readonly id: number;
  readonly handle: string;
  readonly at: number;
  readonly outgoing: boolean;
  readonly answered: boolean;
  readonly seconds: number;
  /** They left a voicemail. */
  readonly voicemail: boolean;
}

/** A missed call older than this is old news. */
const KEEP = 14 * 86_400_000;

export function missedCalls(calls: readonly Call[], threads: readonly Thread[], now: number, clients: readonly Client[] = []): Signal[] {
  const byKey = new Map<string, { who: string; clientId: string | null; calls: Call[] }>();
  for (const c of calls) {
    const client = matchClient(c.handle, clients);
    const thread = threads.find((t) => (client ? t.clientId === client.id : samePhone(t.handle, c.handle) || t.handle === c.handle));
    const key = client ? `client:${client.id}` : thread?.key ?? `phone:${phoneDigits(c.handle) ?? c.handle}`;
    const entry = byKey.get(key) ?? { who: client?.name.trim() || thread?.who || showHandle(c.handle), clientId: client?.id ?? null, calls: [] };
    entry.calls.push(c);
    byKey.set(key, entry);
  }
  const out: Signal[] = [];
  for (const [key, { who, clientId, calls: theirs }] of byKey) {
    const thread = threads.find((t) => t.key === key);
    const lastMine = Math.max(-Infinity, ...theirs.filter((c) => c.outgoing).map((c) => c.at), ...(thread?.messages ?? []).filter((r) => r.fromMe).map((r) => r.at));
    const missed = theirs.filter((c) => !c.outgoing && !c.answered && c.at > lastMine && now - c.at <= KEEP).sort((a, b) => a.at - b.at);
    if (!missed.length) continue;
    const first = missed[0]!;
    const said = `${missed.length === 1 ? 'Missed call' : `Called ${missed.length} times`}${missed.some((c) => c.voicemail) ? ', left a voicemail' : ''}`;
    out.push({ key, who, clientId, kind: 'call', at: first.at, ago: agoText(Math.max(0, now - first.at)), said });
  }
  return out;
}
