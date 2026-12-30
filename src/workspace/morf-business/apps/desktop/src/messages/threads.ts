/**
 * Texts as conversations: one per person, oldest first, with the person matched to the business's own customers by
 * phone or email. Pure: the rows come from Messages on this Mac (electron/messages-reader.ts), the customers from the
 * store (clients.ts).
 */

/** How far back Morf reads Messages, in days. The reader's default and what the panel says. */
export const SINCE_DAYS = 30;

/** One text, as the reader hands it over. `handle` is the other person's phone or email; `at` is ms since 1970. */
export interface Row {
  readonly id: number;
  readonly chat: string;
  readonly handle: string;
  readonly fromMe: boolean;
  readonly at: number;
  readonly text: string;
  /** Messages' own id for the conversation (chat.db `chat.guid`), when it gave one: what a text is sent into. */
  readonly guid?: string;
}

/** A customer as the store keeps one. */
export interface Client {
  readonly id: string;
  readonly name: string;
  readonly phone?: string | null;
  readonly email?: string | null;
}

export interface Thread {
  readonly key: string;
  /** The customer's name when matched, else the number or email, as the owner reads it. */
  readonly who: string;
  readonly clientId: string | null;
  readonly handle: string;
  readonly messages: readonly Row[];
}

/**
 * A phone number as digits only: "+1 (303) 555-0101" is "13035550101". The international "00" prefix and a national
 * trunk "0" are dropped, so "0044 7700 900123" and "07700 900123" line up with "+44 7700 900123". Null for an email,
 * a name, or anything too short to be a number. "+44 (0)7700 900123" drops the written-in trunk zero too.
 */
export function phoneDigits(raw: string | null | undefined): string | null {
  const s = (raw ?? '').trim().replace(/\(0\)/g, '');
  if (!s || /[a-z@]/i.test(s)) return null;
  let d = s.replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  else if (d.startsWith('0') && !s.startsWith('+')) d = d.slice(1);
  return d.length >= 5 ? d : null;
}

/**
 * Whether two numbers are the same phone, with or without the country code: equal digits, or the shorter (seven digits
 * or more) is the end of the longer and what is left over is a country code of one to three digits.
 */
export function samePhone(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = phoneDigits(a);
  const y = phoneDigits(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length < y.length ? [x, y] : [y, x];
  return short.length >= 7 && long.length - short.length <= 3 && long.endsWith(short);
}

const email = (s: string | null | undefined) => {
  const e = (s ?? '').trim().toLowerCase();
  return e.includes('@') ? e : null;
};

/** The customer a handle belongs to: by email when it is one, else by phone. */
export function matchClient(handle: string, clients: readonly Client[]): Client | null {
  const mail = email(handle);
  const matches = clients.filter((client) => mail ? email(client.email) === mail : samePhone(handle, client.phone));
  return matches.length === 1 ? matches[0]! : null;
}

/** A number as an owner writes it: "(303) 555-0101" for a North American one, else as Messages keeps it. */
export function showHandle(handle: string): string {
  const d = phoneDigits(handle);
  const us = d && d.length === 11 && d.startsWith('1') ? d.slice(1) : d && d.length === 10 && !handle.trim().startsWith('+') ? d : null;
  return us ? `(${us.slice(0, 3)}) ${us.slice(3, 6)}-${us.slice(6)}` : handle.trim();
}

/**
 * One conversation per person. A matched customer's texts are one conversation even across their phone and email;
 * an unknown person's are one per number (the same number with and without a country code is one).
 */
export function threadsOf(rows: readonly Row[], clients: readonly Client[]): Thread[] {
  const byKey = new Map<string, { who: string; clientId: string | null; handle: string; messages: Row[] }>();
  const keyOf = new Map<string, string>();
  for (const row of rows) {
    const handle = row.handle.trim();
    if (!handle) continue;
    let key = keyOf.get(handle);
    if (!key) {
      const client = matchClient(handle, clients);
      const mail = email(handle);
      key = client ? `client:${client.id}`
        : mail ? `email:${mail}`
          : [...byKey.keys()].find((k) => k.startsWith('phone:') && samePhone(k.slice(6), handle)) ?? `phone:${phoneDigits(handle) ?? handle}`;
      keyOf.set(handle, key);
      if (!byKey.has(key)) byKey.set(key, { who: client?.name.trim() || showHandle(handle), clientId: client?.id ?? null, handle, messages: [] });
    }
    byKey.get(key)!.messages.push(row);
  }
  return [...byKey].map(([key, t]) => ({ key, ...t, messages: t.messages.sort((a, b) => a.at - b.at || a.id - b.id) }));
}
