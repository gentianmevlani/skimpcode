/**
 * One text the owner pressed Send on, sent through Messages on this Mac into a conversation Messages already has, so
 * it goes from the owner's own number in the thread the customer knows. Morf never sends by itself: the desktop asks
 * only from the owner's tap, with the words the owner saw (src/messages/MessagesPanel.tsx).
 *
 * Pure: main hands in the AppleScript runner, so tests/messages-send.test.ts drives it all. The script takes the chat
 * and the words as arguments, so nothing the page sends is ever spliced into the script. Only a one-to-one chat id is
 * accepted (`<service>;-;<handle>`, as chat.db's `chat.guid` keeps it); a group's has `;+;`.
 *
 * "Sent" means Messages took the text. Whether it was delivered is Messages' to say, in its own window.
 *
 * Google Voice: a conversation that came from Google Voice's emails (electron/mail-reader.ts) carries `mail:<address>`,
 * Voice's reply address for it. The words are emailed there through Mail, and Voice sends them as a text from the
 * owner's Voice number. Only a Google Voice reply address is accepted, never another email address.
 *
 * WhatsApp has no scripting and no API for a personal account: a `whatsapp:+<number>` conversation opens WhatsApp on that
 * chat with the words filled in (`opened`), and the owner presses send there. Morf cannot see whether they did.
 */
import { MESSAGES_SEND_MAX, type MessagesSend, type MessagesSendResult } from '../shared/desktop-canvas.js';

export { MESSAGES_SEND_MAX };

export interface MessagesSendDeps {
  /** Runs an AppleScript with arguments; resolves to its output, or rejects with the error text. */
  osascript(lines: readonly string[], argv: readonly string[]): Promise<string>;
  /** Opens a whatsapp:// link; rejects when nothing opened it. */
  openUrl?(url: string): Promise<void>;
  mac: boolean;
}

const CHAT = /^[A-Za-z]{2,12};-;[A-Za-z0-9+@._-]{3,120}$/;
const WHATSAPP = /^whatsapp:\+(\d{7,15})$/;
const VOICE_REPLY = /^mail:(\d{10,15}\.[A-Za-z0-9._+-]{1,80}@txt\.voice\.google\.com)$/;

/** An email to Google Voice's reply address, which Voice sends on as a text. Mail answers true once it sent it. */
const VOICE_SCRIPT = [
  'on run argv',
  'set theTo to item 1 of argv',
  'set theText to item 2 of argv',
  'tell application "Mail"',
  'set m to make new outgoing message with properties {subject:"", content:theText, visible:false}',
  'tell m to make new to recipient at end of to recipients with properties {address:theTo}',
  'set sentIt to send m',
  'return sentIt as string',
  'end tell',
  'end run',
] as const;

const SEND_SCRIPT = [
  'on run argv',
  'set theChat to item 1 of argv',
  'set theText to item 2 of argv',
  'tell application "Messages" to send theText to chat id theChat',
  'return "sent"',
  'end run',
] as const;

export function parseSend(raw: unknown): MessagesSend | null {
  if (!raw || typeof raw !== 'object') return null;
  const { chat, text } = raw as Record<string, unknown>;
  if (typeof chat !== 'string' || !(CHAT.test(chat) || VOICE_REPLY.test(chat) || WHATSAPP.test(chat))) return null;
  if (typeof text !== 'string' || !text.trim() || text.trim().length > MESSAGES_SEND_MAX) return null;
  return { chat, text: text.trim() };
}

export async function sendText(deps: MessagesSendDeps, raw: unknown): Promise<MessagesSendResult> {
  const send = parseSend(raw);
  if (!send || !deps.mac) return { ok: false, reason: 'error' };
  const whatsApp = WHATSAPP.exec(send.chat);
  if (whatsApp) {
    if (!deps.openUrl) return { ok: false, reason: 'error' };
    try { await deps.openUrl(`whatsapp://send?phone=${whatsApp[1]}&text=${encodeURIComponent(send.text)}`); return { ok: true, opened: true }; }
    catch { return { ok: false, reason: 'no-chat' }; }
  }
  try {
    const voice = VOICE_REPLY.exec(send.chat);
    if (voice) return (await deps.osascript(VOICE_SCRIPT, [voice[1]!, send.text])).trim() === 'true' ? { ok: true } : { ok: false, reason: 'error' };
    const out = await deps.osascript(SEND_SCRIPT, [send.chat, send.text]);
    return out.trim() === 'sent' ? { ok: true } : { ok: false, reason: 'error' };
  } catch (error) {
    const said = error instanceof Error ? error.message : String(error);
    // -1743: the owner has not let Morf control Messages (Automation). -1728 / -1719: Messages has no such chat.
    if (/-1743|not authori[sz]ed|not allowed to send/i.test(said)) return { ok: false, reason: 'no-access' };
    if (/-1728|-1719|can[’']t get chat/i.test(said)) return { ok: false, reason: 'no-chat' };
    return { ok: false, reason: 'error' };
  }
}
