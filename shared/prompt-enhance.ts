/**
 * The composer's Enhance button: what the rewriting model is told, what it is given, and how its reply is cleaned.
 * Shared by every model the desktop host can use for it, so they all rewrite the same way.
 */

export interface EnhanceContext {
  readonly projectName?: string;
  /** The composer mode (Engineering, Research, Creative…), so a non-code request is not rewritten as code work. */
  readonly mode?: string;
  readonly files?: readonly string[];
  /** The last few exchanges, so "do the same for X" or "that didn't work" can be made specific. */
  readonly recent?: readonly { readonly prompt: string; readonly reply: string }[];
}

export const ENHANCE_SYSTEM_PROMPT = [
  'You improve a message a user is about to send to an AI agent. Any kind of message: a coding task, a bug report, a question, research, writing, a design or image idea, a plan, a one-word note.',
  'Rewrite it into the prompt they would have written with more time: same intent, scope and voice, but specific and complete.',
  'Fill in what the agent needs and the user left implicit: the goal, the relevant context (from the conversation and project shown), where (name files only from the list given, as @path), constraints they implied, and what a good result looks like.',
  'Resolve references like "it", "that", "the same" using the recent conversation.',
  'Never answer or carry out the request. Never invent facts, requirements or files. Keep @mentions, /commands, code, URLs and quoted text exactly as written.',
  'A question stays a question. Match length to the task: one or two sentences for a simple ask, a short structured prompt (a sentence of goal, then brief bullets) for a multi-part one. No headings, no preamble.',
  'Write in the same language as the message. Reply with the rewritten message only.',
].join('\n');

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

export function buildEnhanceInput(prompt: string, ctx: EnhanceContext = {}): string {
  const recent = (ctx.recent ?? []).slice(-3);
  const files = (ctx.files ?? []).slice(0, 150);
  return [
    ctx.projectName ? `Project: ${ctx.projectName}` : '',
    ctx.mode ? `Mode: ${ctx.mode}` : '',
    recent.length
      ? `Recent conversation (oldest first):\n${recent.map((t) => `User: ${clip(t.prompt.trim(), 600)}\nAgent: ${clip(t.reply.trim(), 900)}`).join('\n\n')}`
      : '',
    files.length ? `Some project files:\n${files.join('\n')}` : '',
    `Message to rewrite:\n<<<\n${prompt}\n>>>`,
  ].filter(Boolean).join('\n\n');
}

/** Drops what models add around the rewrite: a lead-in line, wrapping quotes, a code fence, the input markers. */
export function cleanEnhanced(text: string): string {
  let t = text.trim();
  t = t.replace(/^(?:here(?:'s| is)[^\n]*?|(?:rewritten|improved|enhanced) (?:prompt|message|request)[^\n]*?):\s*\n+/i, '');
  t = t.replace(/^<<<\s*\n?/, '').replace(/\n?\s*>>>$/, '');
  const fence = t.match(/^```[a-z]*\n([\s\S]*?)\n```$/i);
  if (fence) t = fence[1]!;
  if (/^(["“])[\s\S]*(["”])$/.test(t) && !t.slice(1, -1).includes('"')) t = t.slice(1, -1);
  return t.trim();
}
