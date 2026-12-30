/**
 * Reading Messages on this Mac, main-process side. Pure: the arguments for `/usr/bin/sqlite3` (run with execFile, no
 * shell), and what to make of what it prints. Nothing here opens a file; the caller runs the command, and only after
 * the owner turned Messages on.
 *
 * Messages keeps its history in ~/Library/Messages/chat.db, which macOS lets an app read only with Full Disk Access.
 * The text never leaves the Mac and no model reads it: src/messages reads it with word lists.
 *
 * What is assumed about chat.db (checked against Apple's schema as it is commonly documented, not against a real
 * database): `message` (ROWID, text, attributedBody, handle_id, is_from_me, date, associated_message_type, item_type),
 * `handle` (ROWID, id), `chat` (ROWID, guid, chat_identifier, style, room_name), `chat_message_join` (chat_id, message_id).
 * A chat with style 43 or a room_name is a group.
 */
import { SINCE_DAYS, type Row } from '../src/messages/threads';

/** Messages counts time from 2001-01-01 UTC. */
const APPLE_EPOCH_S = 978_307_200;
/** Above this a date is in nanoseconds (macOS 10.13 and later); below it, seconds. */
const NANOS_FROM = 100_000_000_000;
/** The most rows read at once, newest first: a month of a busy owner's texts, well inside execFile's buffer. */
const MAX_ROWS = 20_000;

export const SQLITE = '/usr/bin/sqlite3';

/**
 * The arguments for `execFile(SQLITE, messagesCommand(path))`: read-only, JSON out, the owner's ~/.sqliterc ignored.
 * Selects the last `sinceDays` of one-to-one texts, newest first, leaving out tapbacks ("Loved …") and group events.
 * `body` is the attributedBody in hex, only when `text` is empty (current macOS often keeps the words only there).
 */
export function messagesCommand(dbPath: string, sinceDays: number = SINCE_DAYS, now: number = Date.now()): string[] {
  if (!dbPath.startsWith('/')) throw new Error('Messages path must be absolute.');
  const days = Number.isFinite(sinceDays) ? Math.min(365, Math.max(1, Math.floor(sinceDays))) : SINCE_DAYS;
  const fromS = Math.floor(now / 1000) - APPLE_EPOCH_S - days * 86_400;
  const fromNs = (BigInt(fromS) * 1_000_000_000n).toString();
  const group = `(c.style = 43 OR c.room_name IS NOT NULL)`;
  const sql = `SELECT m.ROWID AS id, m.text AS text,
  CASE WHEN m.text IS NULL OR trim(m.text) = '' THEN hex(m.attributedBody) END AS body,
  m.is_from_me AS from_me, m.date AS date, h.id AS handle, c.chat_identifier AS chat, c.guid AS guid,
  CASE WHEN ${group} THEN 1 ELSE 0 END AS is_group
FROM message m
JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
JOIN chat c ON c.ROWID = cmj.chat_id
LEFT JOIN handle h ON h.ROWID = m.handle_id
WHERE (m.date >= ${fromNs} OR (m.date >= ${fromS} AND m.date < ${NANOS_FROM}))
  AND coalesce(m.associated_message_type, 0) = 0 AND coalesce(m.item_type, 0) = 0
  AND NOT ${group}
ORDER BY m.date DESC
LIMIT ${MAX_ROWS};`;
  return ['-init', '/dev/null', '-readonly', '-json', dbPath, sql];
}

/** A Messages date as ms since 1970: nanoseconds since 2001 on current macOS, seconds on old ones. Null when it is none. */
export function appleDate(value: unknown): number | null {
  const v = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return null;
  const seconds = v >= NANOS_FROM ? v / 1e9 : v;
  return Math.round((seconds + APPLE_EPOCH_S) * 1000);
}

const utf8 = new TextDecoder('utf-8', { fatal: true });
const STREAM = [...'streamtyped'].map((c) => c.charCodeAt(0));
const NSSTRING = [...'NSString'].map((c) => c.charCodeAt(0));
/** The typedstream type tag that precedes an NSString's bytes: a new one-character type string "+". */
const PLUS = [0x84, 0x01, 0x2b];

function find(bytes: Uint8Array, needle: readonly number[], from = 0, to = bytes.length): number {
  for (let i = from; i + needle.length <= to; i++) {
    let j = 0;
    while (j < needle.length && bytes[i + j] === needle[j]) j++;
    if (j === needle.length) return i;
  }
  return -1;
}

/**
 * The words of a message from its `attributedBody` (hex), an NSAttributedString archived as a typedstream:
 * "\x04\x0bstreamtyped…", then the class chain, then "NSString", then the type tag 84 01 2B ("+"), then the length
 * (one byte below 0x80; 0x81 and two bytes little-endian; 0x82 and four), then that many bytes of UTF-8.
 *
 * Built from the format as publicly described, not checked against a real chat.db. Null, never a guess, when the
 * bytes are not that: no header, no NSString, a length past the end, or bytes that are not UTF-8.
 */
export function textFromAttributedBody(hex: unknown): string | null {
  if (typeof hex !== 'string' || !hex || hex.length % 2 || /[^0-9a-f]/i.test(hex)) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  if (find(bytes, STREAM, 0, 16) < 0) return null;
  const name = find(bytes, NSSTRING);
  if (name < 0) return null;
  const tag = find(bytes, PLUS, name + NSSTRING.length, name + NSSTRING.length + 32);
  if (tag < 0) return null;
  let at = tag + PLUS.length;
  const head = bytes[at];
  let length: number;
  if (head === undefined) return null;
  if (head === 0x81) { length = (bytes[at + 1] ?? 0) | ((bytes[at + 2] ?? 0) << 8); at += 3; }
  else if (head === 0x82) { length = ((bytes[at + 1] ?? 0) | ((bytes[at + 2] ?? 0) << 8) | ((bytes[at + 3] ?? 0) << 16) | ((bytes[at + 4] ?? 0) << 24)) >>> 0; at += 5; }
  else if (head >= 0x80 && head <= 0x91) return null; // the format's other tags, never a length
  else { length = head; at += 1; }
  if (length === 0 || at + length > bytes.length) return null;
  try {
    return utf8.decode(bytes.subarray(at, at + length));
  } catch {
    return null;
  }
}

/** The words of a text: attachments are U+FFFC in Messages, and are not words. */
const words = (s: string | null) => (s ?? '').replace(/￼/g, '').trim();

/**
 * sqlite3's JSON output as rows, dropping group chats and texts with no words (a photo alone). Empty output is no
 * rows; output that is not JSON throws, and the caller reports an error.
 */
export function parseRows(json: string): Row[] {
  if (!json.trim()) return [];
  const raw: unknown = JSON.parse(json);
  if (!Array.isArray(raw)) throw new Error('Messages gave back something SkimpCode could not read.');
  const rows: Row[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    if (!r || typeof r !== 'object' || Number(r.is_group) === 1) continue;
    const id = Number(r.id);
    const at = appleDate(r.date);
    const chat = typeof r.chat === 'string' ? r.chat.trim() : '';
    const handle = typeof r.handle === 'string' && r.handle.trim() ? r.handle.trim() : chat;
    const text = words(typeof r.text === 'string' ? r.text : null) || words(textFromAttributedBody(r.body));
    if (!Number.isFinite(id) || at === null || !handle || !text) continue;
    // Messages' own id for the conversation, which a text is sent into (electron/messages-send.ts).
    const guid = typeof r.guid === 'string' && r.guid.trim() ? r.guid.trim() : null;
    rows.push({ id, chat, handle, fromMe: Number(r.from_me) === 1, at, text, ...(guid ? { guid } : {}) });
  }
  return rows;
}

/**
 * What sqlite3's failure means for the owner: `no-access` when macOS has not given Morf Full Disk Access (sqlite3 says
 * "authorization denied" or "unable to open database"), else `error`.
 */
export function accessProblem(error: unknown): 'no-access' | 'error' {
  const e = error as { stderr?: unknown; message?: unknown } | null;
  const said = typeof error === 'string' ? error : `${String(e?.stderr ?? '')} ${String(e?.message ?? '')}`;
  return /authorization denied|unable to open database|operation not permitted/i.test(said) ? 'no-access' : 'error';
}
