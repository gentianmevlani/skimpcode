/**
 * Chats outlive the signed ledger they were written beside. When the ledger's key is gone, the whole host folder is set
 * aside as `<dir>.unverifiable-<time>` and a new one starts; this brings the chats in it over. Set-aside folders are only read.
 */
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { readSaved, writeSaved } from '../shared/saved-data.mjs';

type Saved = Record<string, any>;
const CHATS = 'conversations.json';
/** Names of the set-aside folders already brought over, so a chat the owner deletes afterwards stays deleted. */
const DONE = 'recovered-chats.json';

const read = (file: string): Saved => JSON.parse(readFileSync(file, 'utf8')) as Saved;

/** The host signed these turns with a key that is gone, so none of it counts as checked any more. */
function unverified(conv: Saved): Saved {
  const strip = (item: Saved) => ({ ...item, assuranceClass: 'UNVERIFIED', receiptVerified: false });
  return {
    ...conv,
    turns: (conv.turns ?? []).map((t: Saved) => ({ ...strip(t), ...(t.capital ? { capital: strip(t.capital) } : {}), canCrystallize: false })),
    capitalItems: (conv.capitalItems ?? []).map(strip),
  };
}

/** Moves an unreadable host folder aside, keeping note of which older folders were brought over already. */
export function setHostAside(hostDir: string): void {
  const aside = `${hostDir}.unverifiable-${Date.now()}`;
  renameSync(hostDir, aside);
  mkdirSync(hostDir, { recursive: true });
  if (existsSync(join(aside, DONE))) copyFileSync(join(aside, DONE), join(hostDir, DONE));
}

/** Brings each set-aside folder's chats over once. Returns how many chats came back. Call before the host starts. */
export function bringChatsOver(hostDir: string): number {
  const file = join(hostDir, CHATS);
  const now: Saved = readSaved<Saved>(file, 'chats') // before anything else, so the host never saves over chats it could not read
    ?? { schema: 'islx.workspace-conversations/v1', activeConversationId: null, conversations: [] };
  const prefix = `${basename(hostDir)}.unverifiable-`;
  let done: string[] = [];
  try { done = read(join(hostDir, DONE)).folders ?? []; } catch { /* first time */ }
  const folders = readdirSync(dirname(hostDir), { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.startsWith(prefix) && !done.includes(d.name))
    .map((d) => d.name).sort().reverse(); // newest first: a copy of the same chat in an older folder adds only what is missing
  if (!folders.length) return 0;

  const conversations: Saved[] = now.conversations ?? [];
  const ids = new Set(conversations.map((c) => c.conversationId));
  const turns = new Set(conversations.flatMap((c) => (c.turns ?? []).map((t: Saved) => t.turnId)));
  let back = 0;
  for (const name of folders) {
    const from = join(dirname(hostDir), name);
    const saved = readSaved<Saved>(join(from, CHATS), 'earlier chats');
    if (!saved && existsSync(join(from, CHATS))) continue; // could not be opened: left for the next start
    const old = saved ?? {};
    for (const conv of old.conversations ?? []) {
      const missing = (conv?.turns ?? []).filter((t: Saved) => !turns.has(t.turnId));
      if (!conv?.conversationId || !missing.length) continue; // an empty chat holds nothing to bring back
      let next = unverified({ ...conv, turns: missing });
      if (ids.has(conv.conversationId)) {
        // Another chat goes by this id now (the app reuses its first chat's). This one comes back beside it.
        const conversationId = `${conv.conversationId}_${randomUUID().slice(0, 8)}`;
        next = {
          ...next, conversationId, sessionId: null,
          turns: next.turns.map((t: Saved) => ({ ...t, conversationId })),
          session: conv.session ? { ...conv.session, sessionId: undefined } : null,
        };
      }
      conversations.push(next);
      ids.add(next.conversationId);
      for (const t of missing) turns.add(t.turnId);
      back++;
    }
    now.activeConversationId ??= ids.has(old.activeConversationId) ? old.activeConversationId : null;
    const blobs = join(from, 'recovery-blobs');
    if (existsSync(blobs)) {
      mkdirSync(join(hostDir, 'recovery-blobs'), { recursive: true });
      for (const blob of readdirSync(blobs)) {
        try { copyFileSync(join(blobs, blob), join(hostDir, 'recovery-blobs', blob), constants.COPYFILE_EXCL); } catch { /* there already: they are named by content */ }
      }
    }
    done.push(name);
  }
  // Chats first: a stop between the two brings nothing back twice, because its turns are there by then.
  if (back) writeSaved(file, { ...now, conversations }, { indent: 0 });
  writeSaved(join(hostDir, DONE), { folders: done });
  return back;
}
