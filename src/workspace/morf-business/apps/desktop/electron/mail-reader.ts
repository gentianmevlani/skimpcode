/**
 * Reading Apple Mail on this Mac, main-process side, like electron/messages-reader.ts. Mail keeps an index
 * (~/Library/Mail/V10/MailData/Envelope Index, SQLite) with who each message is from and to, its subject, and Mail's own
 * snippet of the body (`summaries`). Morf reads that, never the message files, and only mail between the owner and a
 * person: no mailing lists, no automated mail, nothing in Junk or Trash. Full Disk Access covers it, as for Messages.
 *
 * Each message becomes a text-like row (src/messages/threads.ts `Row`) with a negative id, so mail and texts with the
 * same customer are one conversation without their ids colliding. The other person is the sender of mail that came in
 * and the first "to" of mail the owner sent. No model reads it unless the owner turned on AI reading.
 *
 * Google Voice has no API, but it can email each text, voicemail and missed call to the owner's Gmail, and a reply to a
 * text's email goes back as a text from the Voice number. With that Gmail in Apple Mail, those emails become texts and
 * calls from the caller's number here (`parseMail`, `parseVoiceCalls`), and a text carries its reply address as `guid`
 * (`mail:<address>`), which electron/messages-send.ts sends to through Mail. The email shapes are as Google Voice is
 * reported to send them (sender <number>.<…>@txt.voice.google.com for a text, voice-noreply@google.com with "New
 * voicemail from …" / "New missed call from …" for calls); no real Voice email has been checked.
 *
 * What is assumed about the index (its columns as this Mac's Mail V10 has them; the "to" recipient type 0 and the
 * mailbox names Sent / Junk / Deleted / Trash are not confirmed for every account type): messages (ROWID, sender,
 * subject, summary, date_received in seconds since 1970, mailbox, deleted, list_id_hash, automated_conversation),
 * addresses (ROWID, address), subjects, summaries, mailboxes (ROWID, url), recipients (message, address, type, position).
 */
import type { CallsRow, MessagesRow } from '../shared/desktop-canvas.js';

const MAX_ROWS = 5_000;
/** Mail's snippets run to about 900 characters; a little more than that is plenty to read a price. */
const MAX_TEXT = 1_200;

export function mailCommand(dbPath: string, sinceDays = 30, now: number = Date.now()): string[] {
  if (!dbPath.startsWith('/')) throw new Error('Mail index path must be absolute.');
  const days = Number.isFinite(sinceDays) ? Math.min(365, Math.max(1, Math.floor(sinceDays))) : 30;
  const from = Math.floor(now / 1000) - days * 86_400;
  const sent = `lower(b.url) LIKE '%sent%'`;
  const sql = `SELECT m.ROWID AS id, CASE WHEN ${sent} THEN 1 ELSE 0 END AS from_me,
  CASE WHEN ${sent} THEN (SELECT a2.address FROM recipients r JOIN addresses a2 ON a2.ROWID = r.address WHERE r.message = m.ROWID AND r.type = 0 ORDER BY r.position LIMIT 1) ELSE a.address END AS other,
  m.date_received AS date, sj.subject AS subject, su.summary AS summary
FROM messages m
JOIN mailboxes b ON b.ROWID = m.mailbox
LEFT JOIN addresses a ON a.ROWID = m.sender
LEFT JOIN subjects sj ON sj.ROWID = m.subject
LEFT JOIN summaries su ON su.ROWID = m.summary
WHERE m.date_received >= ${from} AND coalesce(m.deleted, 0) = 0
  AND ((coalesce(m.list_id_hash, 0) = 0 AND coalesce(m.automated_conversation, 0) = 0)
    OR lower(a.address) LIKE '%@txt.voice.google.com' OR lower(a.address) = 'voice-noreply@google.com')
  AND lower(b.url) NOT LIKE '%junk%' AND lower(b.url) NOT LIKE '%spam%' AND lower(b.url) NOT LIKE '%trash%' AND lower(b.url) NOT LIKE '%deleted%'
ORDER BY m.date_received DESC
LIMIT ${MAX_ROWS};`;
  return ['-init', '/dev/null', '-readonly', '-json', dbPath, sql];
}

const words = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');

/** A Google Voice text's address: the other person's number, then Voice's own parts. */
const VOICE_TEXT = /^(\d{10,15})\.[a-z0-9._+-]{1,80}@txt\.voice\.google\.com$/;
const VOICE_NOREPLY = 'voice-noreply@google.com';
const VOICE_CALL = /^new (voicemail|missed call) from (\+?[\d\s().-]{10,20}?)\s*(?:at\b|$)/i;
/** Where Google's own words start after the text or the transcript. */
const VOICE_FOOTER = /\s*(?:to respond to this text message|your account\b|help center\b|google llc|play message\b).*$/i;

const phone = (digits: string): string => (digits.length === 10 ? `+1${digits}` : `+${digits}`);
const callFrom = (subject: string): { voicemail: boolean; handle: string } | null => {
  const m = VOICE_CALL.exec(subject);
  const digits = m ? m[2]!.replace(/\D/g, '') : '';
  return m && digits.length >= 10 && digits.length <= 15 ? { voicemail: m[1]!.toLowerCase() === 'voicemail', handle: phone(digits) } : null;
};

/** Voicemails and missed calls Google Voice emailed, as calls from the caller's number (src/messages/calls.ts). */
export function parseVoiceCalls(json: string): CallsRow[] {
  if (!json.trim()) return [];
  const raw: unknown = JSON.parse(json);
  if (!Array.isArray(raw)) throw new Error('Mail gave back something SkimpCode could not read.');
  const out: CallsRow[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    const id = Number(r?.id);
    const date = Number(r?.date);
    if (words(r?.other).toLowerCase() !== VOICE_NOREPLY || Number(r?.from_me) === 1 || !Number.isFinite(id) || !Number.isFinite(date)) continue;
    const call = callFrom(words(r.subject));
    if (call) out.push({ id: -id, handle: call.handle, at: date * 1000, outgoing: false, answered: false, seconds: 0, voicemail: call.voicemail });
  }
  return out;
}

/** sqlite3's JSON output as text-like rows. Empty output is none; output that is not JSON throws. */
export function parseMail(json: string): MessagesRow[] {
  if (!json.trim()) return [];
  const raw: unknown = JSON.parse(json);
  if (!Array.isArray(raw)) throw new Error('Mail gave back something SkimpCode could not read.');
  const rows: MessagesRow[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    const id = Number(r?.id);
    const date = Number(r?.date);
    const other = words(r?.other).toLowerCase();
    if (!Number.isFinite(id) || !Number.isFinite(date) || !other.includes('@')) continue;
    const fromMe = Number(r.from_me) === 1;
    const voiceText = VOICE_TEXT.exec(other);
    if (voiceText) {
      const text = words(r.summary).replace(VOICE_FOOTER, '').slice(0, MAX_TEXT) || words(r.subject).replace(/^(?:re:\s*)?new text message from .*$/i, '');
      if (text) rows.push({ id: -id, chat: 'voice', handle: phone(voiceText[1]!), fromMe, at: date * 1000, text, guid: `mail:${other}` });
      continue;
    }
    if (other === VOICE_NOREPLY) {
      // A voicemail's transcript is what they said: a text from them. A missed call is a call only (parseVoiceCalls).
      const call = callFrom(words(r.subject));
      const said = words(r.summary).replace(VOICE_FOOTER, '').slice(0, MAX_TEXT);
      if (call?.voicemail && said && !fromMe) rows.push({ id: -id, chat: 'voice', handle: call.handle, fromMe: false, at: date * 1000, text: `Voicemail: ${said}` });
      continue;
    }
    const text = (words(r?.summary) || words(r?.subject)).slice(0, MAX_TEXT);
    if (!text) continue;
    rows.push({ id: -id, chat: 'mail', handle: other, fromMe, at: date * 1000, text });
  }
  return rows;
}
