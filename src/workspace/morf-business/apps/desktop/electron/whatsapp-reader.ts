/**
 * Reading WhatsApp on this Mac, main-process side, like electron/messages-reader.ts. WhatsApp for Mac keeps chats in
 * ChatStorage.sqlite in its group container (~/Library/Group Containers/group.net.whatsapp.WhatsApp.shared), which
 * Full Disk Access covers. One-to-one chats only (JIDs ending @s.whatsapp.net): no groups, no status updates.
 *
 * Each message becomes a text-like row with the number as `handle`, so a person's texts, email and WhatsApp are one
 * conversation, and `guid` `whatsapp:+<number>`, which electron/messages-send.ts opens WhatsApp on. Ids are offset
 * negative, apart from Messages' and Mail's.
 *
 * What is assumed about the store, from forensic write-ups of WhatsApp's iOS/Mac store; WhatsApp was not installed on
 * the development Mac, so no real store has been read: ZWACHATSESSION (Z_PK, ZCONTACTJID, ZSESSIONTYPE 0 = one-to-one),
 * ZWAMESSAGE (Z_PK, ZCHATSESSION, ZISFROMME, ZMESSAGEDATE in seconds since 2001, ZTEXT).
 */
import type { MessagesRow } from '../shared/desktop-canvas.js';

const APPLE_EPOCH_S = 978_307_200;
const MAX_ROWS = 20_000;
const ID_OFFSET = 3_000_000_000;

export function whatsAppCommand(dbPath: string, sinceDays = 30, now: number = Date.now()): string[] {
  if (!dbPath.startsWith('/')) throw new Error('WhatsApp path must be absolute.');
  const days = Number.isFinite(sinceDays) ? Math.min(365, Math.max(1, Math.floor(sinceDays))) : 30;
  const fromS = Math.floor(now / 1000) - APPLE_EPOCH_S - days * 86_400;
  const sql = `SELECT m.Z_PK AS id, m.ZISFROMME AS from_me, m.ZMESSAGEDATE AS date, m.ZTEXT AS text, c.ZCONTACTJID AS jid
FROM ZWAMESSAGE m JOIN ZWACHATSESSION c ON c.Z_PK = m.ZCHATSESSION
WHERE m.ZMESSAGEDATE >= ${fromS} AND coalesce(c.ZSESSIONTYPE, 0) = 0 AND c.ZCONTACTJID LIKE '%@s.whatsapp.net'
  AND m.ZTEXT IS NOT NULL AND trim(m.ZTEXT) <> ''
ORDER BY m.ZMESSAGEDATE DESC
LIMIT ${MAX_ROWS};`;
  return ['-init', '/dev/null', '-readonly', '-json', dbPath, sql];
}

export function parseWhatsApp(json: string): MessagesRow[] {
  if (!json.trim()) return [];
  const raw: unknown = JSON.parse(json);
  if (!Array.isArray(raw)) throw new Error('WhatsApp gave back something SkimpCode could not read.');
  const rows: MessagesRow[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    const id = Number(r?.id);
    const date = Number(r?.date);
    const digits = /^(\d{7,15})@s\.whatsapp\.net$/.exec(typeof r?.jid === 'string' ? r.jid.trim() : '')?.[1];
    const text = typeof r?.text === 'string' ? r.text.replace(/\s+/g, ' ').trim() : '';
    if (!Number.isFinite(id) || !Number.isFinite(date) || !digits || !text) continue;
    rows.push({ id: -(ID_OFFSET + id), chat: 'whatsapp', handle: `+${digits}`, fromMe: Number(r.from_me) === 1, at: Math.round((date + APPLE_EPOCH_S) * 1000), text, guid: `whatsapp:+${digits}` });
  }
  return rows;
}
