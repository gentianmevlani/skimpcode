/**
 * Sending a message through a connected app (owner, 2026-11-11: "Message Sarah on Slack and tell her to be there at 9 AM
 * for the meeting. Resolve the correct Sarah and workspace. Open the conversation/composer. Populate the message. Execute
 * the explicitly requested send when the connection and authorization permit it. Show success only after the provider
 * confirms it. Ask a focused question if the recipient is ambiguous.").
 *
 * One draft, shared: the composer card's fields and Morf write the same store, and Send reads the draft as it is at that
 * moment, so an edit made while Morf works is what goes out. Sending runs through Composio in main
 * (electron/app-actions.ts), which finds the person, asks the owner's yes for anything that sends, and leaves a receipt.
 */
import { isReadAction, type AppActionsBridge } from '../../shared/app-actions';
import { slackDraft } from '../desktop-canvas/morf-intents';
import { currentScope, DEFAULT_SCOPE, onScopeChange, scopeKey } from './context';
import { createStore, fields, register, text, type ActionResult, type WidgetCapability } from './registry';

/**
 * `uncertain`: it was handed to Slack and no answer came back (or the app stopped while it was on its way), so it may
 * have gone: never shown as sent, never as not sent.
 */
export type MessageStatus = 'draft' | 'sending' | 'sent' | 'failed' | 'question' | 'uncertain';

export interface MessageDraft {
  readonly app: 'slack';
  readonly to: string;
  readonly text: string;
  readonly status: MessageStatus;
  /** What the provider or Morf said about the last attempt. */
  readonly note: string;
  /** It can't go until Slack is connected: the card offers Connect. */
  readonly blocked?: 'connection';
}

/** What the composer says when Slack can't be reached for lack of a connection. */
export const CONNECT_SLACK = 'Connect Slack to send this. Your draft is kept.';
export const UNCONFIRMED = "Couldn't confirm it was sent. Check Slack before sending it again.";

/**
 * Main's answer when there is no key for the apps Slack runs through (electron/app-actions.ts: "Add your Composio key
 * in Settings › Integrations…"): a missing connection, said to the owner as Slack, never as plumbing.
 */
export const isNoConnectionReply = (reply: string): boolean => /\b(?:add your composio key|composio key)\b/i.test(reply);

export const MESSAGE_CARD = 'message:slack';

/**
 * The draft is kept on this Mac (owner, 2026-11-11: "Restoring saved layout, safe drafts"): who it is for and what it
 * says, never whether it went (a restored draft is always a draft, so nothing is ever shown as sent that was not).
 */
export const DRAFT_KEY = 'morf.message-draft.v1';
/**
 * Each workspace and account keeps its own draft (owner, 2026-11-11: "Switching workspaces/accounts must not expose
 * another context's drafts"). The default scope keeps the original key, so a draft saved before scopes still comes back.
 */
export const draftKey = (scope: string): string => (scope === scopeKey(DEFAULT_SCOPE) ? DRAFT_KEY : `${DRAFT_KEY}@${encodeURIComponent(scope)}`);
const local = (): Storage | null => { try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; } };
export function loadDraft(storage: Pick<Storage, 'getItem'> | null = local(), key: string = DRAFT_KEY): MessageDraft {
  try {
    const raw = JSON.parse(storage?.getItem(key) ?? 'null') as { to?: unknown; text?: unknown; unconfirmed?: unknown } | null;
    const to = typeof raw?.to === 'string' ? raw.to.slice(0, 200) : '';
    const text = typeof raw?.text === 'string' ? raw.text.slice(0, 4000) : '';
    // One that was on its way when the app stopped, or never confirmed, may have gone: it comes back saying so, so a
    // relaunch never offers it as a plain draft to send a second time.
    if (raw?.unconfirmed === true && to && text) return { app: 'slack', to, text, status: 'uncertain', note: UNCONFIRMED };
    return { app: 'slack', to, text, status: 'draft', note: '' };
  } catch {
    return { app: 'slack', to: '', text: '', status: 'draft', note: '' };
  }
}
export const message = createStore<MessageDraft>(loadDraft());
/** Exactly what is on its way to Slack now, if anything: only that draft can come back unconfirmed. */
let inFlight: { readonly to: string; readonly text: string } | null = null;
function persist(scope: string, { to, text, status }: MessageDraft): void {
  try {
    // A sent message is done: its draft goes, so the next composer starts empty after a relaunch.
    if (status === 'sent' || (!to && !text)) { local()?.removeItem(draftKey(scope)); return; }
    // The very words on their way (not an edit made meanwhile, which is a new draft) may go even if the app stops now.
    const going = status === 'uncertain' || (status === 'sending' && inFlight !== null && inFlight.to === to.trim() && inFlight.text === text.trim());
    local()?.setItem(draftKey(scope), JSON.stringify({ to, text, ...(going ? { unconfirmed: true } : {}) }));
  } catch { /* the draft still holds for this session */ }
}
message.subscribe(() => persist(scopeKey(currentScope()), message.get()));

/** The drafts of the scopes switched away from, as they were left (a send on its way finishes into its own). */
const parked = new Map<string, MessageDraft>();
onScopeChange((from, to) => {
  parked.delete(scopeKey(from));
  parked.set(scopeKey(from), message.get());
  while (parked.size > 8) parked.delete(parked.keys().next().value!);
  const back = parked.get(scopeKey(to));
  parked.delete(scopeKey(to));
  message.set(back ?? loadDraft(local(), draftKey(scopeKey(to))));
});

/** The draft of one scope, wherever it is: the composer's when that scope is current, else the one put away. */
const draftIn = (scope: string): MessageDraft => (scope === scopeKey(currentScope()) ? message.get() : parked.get(scope) ?? loadDraft(local(), draftKey(scope)));
function updateIn(scope: string, change: (d: MessageDraft) => MessageDraft): void {
  if (scope === scopeKey(currentScope())) { message.set(change); return; }
  const next = change(draftIn(scope));
  parked.set(scope, next);
  persist(scope, next);
}

/** The composer's fields and Morf both edit through here. An edit after a send starts a new draft. */
export function editDraft(patch: Partial<Pick<MessageDraft, 'to' | 'text'>>): void {
  // Editing never clears a missing connection: Connect stays on the card until Slack is connected.
  message.set((d) => ({ ...d, ...patch, status: d.status === 'sending' ? 'sending' : 'draft', note: d.status === 'sending' || d.blocked ? d.note : '' }));
}

const appsBridge = (): AppActionsBridge | null => (typeof window !== 'undefined' && window.morfApps ? window.morfApps : null);

/**
 * Sends the draft as it reads right now. "Sent" only when the provider ran a sending action and reported success; a
 * reply without one (a question about which Sarah, a refusal, no connection) is shown as what it is. If the composer was
 * changed to someone or something else while this one was going out, the new draft is left a draft: it was not sent.
 * A request that went out and never came back is `uncertain`, never "didn't send".
 */
export async function sendDraft(bridge: AppActionsBridge | null = appsBridge()): Promise<ActionResult> {
  const now = message.get();
  if (now.status === 'sending') return { ok: false, say: 'Still sending.' };
  const to = now.to.trim();
  const text = now.text.trim();
  if (!to) { message.set({ ...now, status: 'question', note: 'Who is it for?' }); return { ok: false, needs: 'answer', say: 'Who should I send it to?' }; }
  if (!text) { message.set({ ...now, status: 'question', note: `What should I tell ${to}?` }); return { ok: false, needs: 'answer', say: `What should I tell ${to}?` }; }
  // Nothing was attempted: it is still a draft, and the place to connect Slack opens (connections/manager.ts).
  if (!bridge) {
    message.set({ ...now, status: 'draft', note: CONNECT_SLACK, blocked: 'connection' });
    return { ok: false, needs: 'connection', say: CONNECT_SLACK };
  }
  inFlight = { to, text };
  message.set({ ...now, status: 'sending', note: '', blocked: undefined });
  // The workspace and account it goes out from: its outcome is written to that scope's draft, even when the owner has
  // switched to another account meanwhile (whose draft is never touched by it).
  const scope = scopeKey(currentScope());
  /** Still the draft that went out: the same person and the same words. */
  const same = (d: MessageDraft) => d.to.trim() === to && d.text.trim() === text;
  const instruction = `Send a Slack direct message to the person named "${to}" with exactly this text and nothing else: "${text.replace(/"/g, "'")}". If more than one person could be "${to}", do not send anything: reply with their full names so I can ask which one.`;
  let result: Awaited<ReturnType<AppActionsBridge['ask']>>;
  try {
    result = await bridge.ask(instruction);
    inFlight = null;
  } catch {
    inFlight = null;
    // Handed over and no answer: it may have gone. The card says so (never "didn't send"); the reason stays out of it.
    const say = `I couldn't confirm the message to ${to} went. Check Slack before sending it again.`;
    updateIn(scope, (d) => (same(d) ? { ...d, status: 'uncertain', note: UNCONFIRMED } : { ...d, status: 'draft' }));
    return { ok: false, status: 'uncertain', say };
  }
  const sent = result.ok && result.actions.some((slug) => !isReadAction(slug));
  if (sent) {
    if (same(draftIn(scope))) { updateIn(scope, (d) => ({ ...d, status: 'sent', note: 'Slack confirmed it.' })); return { ok: true, say: `Sent to ${to} on Slack.` }; }
    updateIn(scope, (d) => ({ ...d, status: 'draft', note: `The message to ${to} was sent; this one is a new draft.` }));
    return { ok: true, say: `Sent to ${to} on Slack. What you changed since is still a draft.` };
  }
  // No key for the apps Slack runs through: nothing went, the draft stays, and Connect is offered.
  if (!result.ok && isNoConnectionReply(result.reply)) {
    updateIn(scope, (d) => ({ ...d, status: 'draft', note: CONNECT_SLACK, blocked: 'connection' }));
    return { ok: false, needs: 'connection', say: CONNECT_SLACK };
  }
  const question = result.ok || /\?\s*$/.test(result.reply.trim());
  updateIn(scope, (d) => (same(d) ? { ...d, status: question ? 'question' : 'failed', note: result.reply || "It didn't send." } : { ...d, status: 'draft' }));
  // A question is the owner's to answer; anything else is a plain failure (not a missing connection, so the place to
  // connect apps is not opened for it).
  return question ? { ok: false, needs: 'answer', say: result.reply } : { ok: false, say: result.reply || "It didn't send." };
}

const draftInput = fields<{ to: string; text: string }>({ to: text('recipient', 200, { optional: true }), text: text('message', 4000, { optional: true }) });

export const messageCapability: WidgetCapability = {
  id: 'message:slack',
  title: 'Slack message',
  shows: 'A message being written to one person on Slack, and whether it was sent.',
  actions: {
    draft: { describe: 'Set who it is for and what it says.', input: draftInput },
    send: { describe: 'Send the draft as it reads now (with who and what, if given).', input: draftInput, external: true },
    answer: { describe: 'Answer its question: which person, or what to say.', input: fields<{ words: string }>({ words: text('answer', 4000) }), external: true },
  },
  editable: ['to', 'text'],
  needs: ['composio:slack'],
  succeeds: 'Slack ran the send and reported success.',
  lifecycle: {
    opens: 'A composer card with To and Message; SkimpCode fills them, and Send is the same button for both.',
    updates: 'Typing in the card and SkimpCode write the same draft; a question (which Sarah?) is shown on the card.',
    resumes: 'The draft (who and what, never whether it went) is kept on this Mac and comes back as a draft.',
    closes: 'Closing keeps the draft. A send already on its way finishes; its result is never put on a different draft.',
  },
  coverage: 'partial',
  missing: ['Channels and group messages (direct messages only)', 'Workspace choice when several Slack workspaces are connected (the one you connected is used)', 'Reading replies'],
  owns: (widgetId) => widgetId === MESSAGE_CARD,
  contextOf: () => ({ to: message.get().to.trim().toLowerCase() }),
  state: () => message.get(),
  hear(said, ctx) {
    const draft = slackDraft(said);
    if (draft) {
      // The owner asked for it to be sent: Morf sends it (main still asks their yes before anything leaves).
      // "Draft a message …" only ever drafts: the owner checks it and presses Send.
      const send = Boolean(draft.text) && !draft.draftOnly;
      return { widgetId: MESSAGE_CARD, size: { w: 420, h: 320 }, say: draft.text ? `A message to ${draft.to}.` : `What should I tell ${draft.to}?`, action: send ? 'send' : 'draft', input: { to: draft.to, text: draft.text } };
    }
    if (ctx.last !== 'message:slack') return null;
    if (/^(?:ok(?:ay)?[,\s]+)?(?:send(?: it| that| the message)?|go ahead|yes,? send(?: it)?)[.!]*$/i.test(said.trim())) {
      return { widgetId: MESSAGE_CARD, say: 'Sending.', action: 'send', input: {} };
    }
    // An answer to "which Sarah?" or "what should I tell her?".
    if (message.get().status === 'question') return { widgetId: MESSAGE_CARD, say: 'Got it.', action: 'answer', input: { words: said.trim() } };
    return null;
  },
  async perform(action, input) {
    if (action === 'answer') {
      const words = (input as { words: string }).words.trim();
      const now = message.get();
      if (!now.text.trim()) editDraft({ text: words });
      else if (words.split(/\s+/).length <= 4) editDraft({ to: words });
      else return { ok: false, needs: 'answer', say: now.note || 'Who is it for?' };
      return sendDraft();
    }
    const { to, text: words } = input as { to: string; text: string };
    if (to || words) message.set({ app: 'slack', to: to || message.get().to, text: words || message.get().text, status: 'draft', note: '' });
    if (action === 'draft') return words ? { ok: true, say: `A message to ${to || message.get().to}. Say send when it's right.` } : { ok: false, needs: 'answer', say: `What should I tell ${to || message.get().to}?` };
    return sendDraft();
  },
};

register(messageCapability);
