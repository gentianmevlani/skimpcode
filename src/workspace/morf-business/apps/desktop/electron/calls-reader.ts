/**
 * Reading the call history on this Mac, main-process side, like electron/messages-reader.ts. Phone and FaceTime keep
 * one history (~/Library/Application Support/CallHistoryDB/CallHistory.storedata, a Core Data SQLite store); with an
 * iPhone signed in to the same Apple Account and "Calls on Other Devices" on, the phone's calls show up here too.
 * macOS lets an app read it only with Full Disk Access, which reading Messages already needs.
 *
 * Pure: the arguments for `/usr/bin/sqlite3` (run with execFile, no shell), and what to make of what it prints. No
 * model reads it; src/messages/calls.ts turns it into "missed call, not called back".
 *
 * What is assumed about the store (its columns as this Mac's macOS 26 has them; never checked against a store with
 * calls in it): ZCALLRECORD (Z_PK, ZADDRESS, ZDATE in seconds since 2001, ZANSWERED, ZORIGINATED, ZDURATION in seconds,
 * ZHASMESSAGE, ZJUNKCONFIDENCE, ZFILTERED_OUT_REASON).
 */
import type { CallsRow } from '../shared/desktop-canvas.js';

const APPLE_EPOCH_S = 978_307_200;
const MAX_ROWS = 5_000;

export function callsCommand(dbPath: string, sinceDays = 30, now: number = Date.now()): string[] {
  if (!dbPath.startsWith('/')) throw new Error('Call history path must be absolute.');
  const days = Number.isFinite(sinceDays) ? Math.min(365, Math.max(1, Math.floor(sinceDays))) : 30;
  const fromS = Math.floor(now / 1000) - APPLE_EPOCH_S - days * 86_400;
  const sql = `SELECT Z_PK AS id, ZADDRESS AS handle, ZDATE AS date, ZANSWERED AS answered, ZORIGINATED AS outgoing,
  ZDURATION AS seconds, ZHASMESSAGE AS voicemail
FROM ZCALLRECORD
WHERE ZDATE >= ${fromS} AND ZADDRESS IS NOT NULL AND trim(ZADDRESS) <> ''
  AND coalesce(ZJUNKCONFIDENCE, 0) = 0 AND coalesce(ZFILTERED_OUT_REASON, 0) = 0
ORDER BY ZDATE DESC
LIMIT ${MAX_ROWS};`;
  return ['-init', '/dev/null', '-readonly', '-json', dbPath, sql];
}

/** sqlite3's JSON output as calls. Empty output is none; output that is not JSON throws, and the caller reports an error. */
export function parseCalls(json: string): CallsRow[] {
  if (!json.trim()) return [];
  const raw: unknown = JSON.parse(json);
  if (!Array.isArray(raw)) throw new Error('The call history gave back something SkimpCode could not read.');
  const out: CallsRow[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    const id = Number(r?.id);
    const date = Number(r?.date);
    const handle = typeof r?.handle === 'string' ? r.handle.trim() : '';
    if (!Number.isFinite(id) || !Number.isFinite(date) || !handle) continue;
    out.push({
      id, handle, at: Math.round((date + APPLE_EPOCH_S) * 1000),
      outgoing: Number(r.outgoing) === 1, answered: Number(r.answered) === 1,
      seconds: Math.max(0, Math.round(Number(r.seconds) || 0)), voicemail: Number(r.voicemail) === 1,
    });
  }
  return out;
}
