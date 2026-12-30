/**
 * Morf works it out: the contract between the renderer, which holds the owner's record book and runs every tool, and
 * main, which holds the model route and asks it for one turn at a time. Main offers the model ONLY the tools listed
 * here (a renderer cannot add one), and checks every ask's size before anything reaches a model.
 *
 * Nothing here is shown to the owner: they ask Morf, Morf works it out, the answer lands as a card.
 */

/** Read the record book. */
export const READ_TOOLS = ['records_tables', 'records_query', 'business_answer'] as const;
/** Read the owner's own Mac apps (Calendar, Reminders, Mail, Notes). */
export const MAC_READ_TOOLS = ['calendar_events', 'reminders', 'unread_mail', 'notes_search'] as const;
/** Add to the owner's Mac apps. Main asks the owner in a native dialog before each one. */
export const MAC_ADD_TOOLS = ['add_reminder', 'add_event', 'add_note'] as const;
/** Ends the work: what Morf says and shows. */
export const SHOW_TOOL = 'show_answer' as const;

export type ThinkToolName = (typeof READ_TOOLS)[number] | (typeof MAC_READ_TOOLS)[number] | (typeof MAC_ADD_TOOLS)[number] | typeof SHOW_TOOL;

export const THINK_TOOL_NAMES: readonly ThinkToolName[] = [...READ_TOOLS, ...MAC_READ_TOOLS, ...MAC_ADD_TOOLS, SHOW_TOOL];

export interface ThinkToolDefinition {
  readonly name: ThinkToolName;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });

export const THINK_TOOLS: readonly ThinkToolDefinition[] = [
  {
    name: 'records_tables',
    description: "List the tables in the owner's record book with their columns and how many rows each has. Call it before records_query.",
    inputSchema: obj({}),
  },
  {
    name: 'records_query',
    description: 'Run ONE read-only SQL SELECT (Postgres) on the record book and get up to 50 rows back, plus how many rows matched. Use the table and column names records_tables gave. Nothing can be changed: writes fail.',
    inputSchema: obj({ sql: { type: 'string', maxLength: 4000 } }, ['sql']),
  },
  {
    name: 'business_answer',
    description: "Ask one of SkimpCode's ready-made answers a simple question (who owes me, sales this month, jobs, top items, stock, customers, the week...). Its numbers are already checked; prefer it when it covers part of the question.",
    inputSchema: obj({ question: { type: 'string', maxLength: 300 } }, ['question']),
  },
  {
    name: 'calendar_events',
    description: "Events in the owner's Apple Calendar from now until days_ahead days out.",
    inputSchema: obj({ days_ahead: { type: 'integer', minimum: 1, maximum: 31 } }, ['days_ahead']),
  },
  {
    name: 'reminders',
    description: "The owner's open Apple Reminders.",
    inputSchema: obj({}),
  },
  {
    name: 'unread_mail',
    description: "Subject, sender and date of the owner's unread Apple Mail messages.",
    inputSchema: obj({ limit: { type: 'integer', minimum: 1, maximum: 20 } }, ['limit']),
  },
  {
    name: 'notes_search',
    description: "Search the owner's Apple Notes; returns titles and snippets.",
    inputSchema: obj({ query: { type: 'string', maxLength: 120 } }, ['query']),
  },
  {
    name: 'add_reminder',
    description: "Add a reminder to the owner's week in SkimpCode, kept on this Mac, on a day if they named one (YYYY-MM-DD). Only when the owner asked for one. Name people and jobs by their real names, never as the owner described them.",
    inputSchema: obj({ title: { type: 'string', maxLength: 200 }, day: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, notes: { type: 'string', maxLength: 1000 } }, ['title']),
  },
  {
    name: 'add_event',
    description: 'Add an event to Apple Calendar (ISO 8601 times with offset). Only when the owner asked for one; the Mac asks the owner first.',
    inputSchema: obj({ title: { type: 'string', maxLength: 200 }, start_iso: { type: 'string' }, end_iso: { type: 'string' }, notes: { type: 'string', maxLength: 1000 } }, ['title', 'start_iso', 'end_iso']),
  },
  {
    name: 'add_note',
    description: 'Write a note in Apple Notes. Only when the owner asked for one; the Mac asks the owner first.',
    inputSchema: obj({ title: { type: 'string', maxLength: 200 }, body: { type: 'string', maxLength: 8000 } }, ['title', 'body']),
  },
  {
    name: SHOW_TOOL,
    description: 'Finish: what SkimpCode says and shows the owner. say = the answer in one short sentence (at most 25 words). note = an optional caveat, shown small. figures = up to 4 key numbers, each copied from a tool result. table = the index (0-based, in call order) of a records_query whose rows answer the question, and the columns to show from it (at most 5, the name first), in the order the owner should read the rows.',
    inputSchema: obj({
      say: { type: 'string', maxLength: 240 },
      note: { type: 'string', maxLength: 200 },
      figures: { type: 'array', maxItems: 4, items: obj({ label: { type: 'string', maxLength: 40 }, value: { type: 'string', maxLength: 40 } }, ['label', 'value']) },
      table: obj({ query: { type: 'integer', minimum: 0 }, title: { type: 'string', maxLength: 60 }, columns: { type: 'array', maxItems: 5, items: { type: 'string', maxLength: 63 } } }, ['query']),
    }, ['say']),
  },
];

/** Hard limits main enforces on every ask; the renderer's loop stays well inside them. */
export const THINK_LIMITS = {
  /** Model turns for one question. */
  turns: 8,
  /** Characters in the whole conversation sent for one turn. */
  chars: 120_000,
  /** Characters of one tool result. */
  resultChars: 8_000,
  /** Characters of the owner's question. */
  questionChars: 1_000,
} as const;

/** One tool call the model proposed. Untrusted: the renderer validates its input before running anything. */
export interface ThinkCall {
  readonly id: string;
  readonly tool: string;
  readonly input: unknown;
}

/** The conversation so far, in the renderer's words. Main adds the system prompt and the tools itself. */
export type ThinkMessage =
  | { readonly role: 'user'; readonly content: string }
  | { readonly role: 'assistant'; readonly content: string; readonly calls: readonly ThinkCall[] }
  | { readonly role: 'tool'; readonly results: readonly { readonly id: string; readonly tool: string; readonly ok: boolean; readonly content: string }[] };

export interface ThinkAsk {
  readonly messages: readonly ThinkMessage[];
  /** The owner's IANA zone, so "tomorrow" is their tomorrow. */
  readonly timeZone?: string;
}

export type ThinkReply =
  | { readonly ok: true; readonly text: string; readonly calls: readonly ThinkCall[] }
  /** `code`: the gateway's refusal (AI_LIMIT_CHAT: this month's AI is used), so Morf says it instead of guessing. */
  | { readonly ok: false; readonly reason: string; readonly code?: string };

/**
 * Out of this month's AI (AI_LIMIT_CHAT): the packs the owner can add, by price in dollars, and the account page that
 * opens that pack's checkout (apps/site/lib/billing/credit-packs.ts, app/account/page.tsx `?pack=`).
 */
export const AI_PACK_PRICES = [10, 20, 50, 100] as const;
export const addAiUrl = (usd: (typeof AI_PACK_PRICES)[number]): string => `https://trymorf.com/account?pack=credit_${usd}#credit`;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isString = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;

function parseCall(raw: unknown): ThinkCall | null {
  if (!isRecord(raw) || !isString(raw.id, 100) || !isString(raw.tool, 40)) return null;
  return { id: raw.id, tool: raw.tool, input: raw.input ?? {} };
}

function parseMessage(raw: unknown): ThinkMessage | null {
  if (!isRecord(raw)) return null;
  if (raw.role === 'user') return isString(raw.content, THINK_LIMITS.chars) ? { role: 'user', content: raw.content } : null;
  if (raw.role === 'assistant') {
    if (!isString(raw.content, THINK_LIMITS.chars) || !Array.isArray(raw.calls) || raw.calls.length > 12) return null;
    const calls = raw.calls.map(parseCall);
    return calls.every((c): c is ThinkCall => c !== null) ? { role: 'assistant', content: raw.content, calls } : null;
  }
  if (raw.role === 'tool') {
    if (!Array.isArray(raw.results) || raw.results.length === 0 || raw.results.length > 12) return null;
    const results = raw.results.map((r) => (isRecord(r) && isString(r.id, 100) && isString(r.tool, 40) && typeof r.ok === 'boolean' && isString(r.content, THINK_LIMITS.resultChars)
      ? { id: r.id, tool: r.tool, ok: r.ok, content: r.content }
      : null));
    return results.every((r) => r !== null) ? { role: 'tool', results: results as { id: string; tool: string; ok: boolean; content: string }[] } : null;
  }
  return null;
}

/**
 * What main accepts from a renderer: a conversation that starts with the owner's question, alternates the way a tool
 * conversation does, stays under the limits, and names only offered tools. Anything else is null and main refuses it.
 */
export function parseThinkAsk(raw: unknown): ThinkAsk | null {
  if (!isRecord(raw) || !Array.isArray(raw.messages) || raw.messages.length === 0) return null;
  const messages = raw.messages.map(parseMessage);
  if (!messages.every((m): m is ThinkMessage => m !== null)) return null;
  const first = messages[0]!;
  if (first.role !== 'user' || !first.content.trim() || first.content.length > THINK_LIMITS.questionChars) return null;
  if (messages.filter((m) => m.role === 'assistant').length >= THINK_LIMITS.turns) return null;
  let chars = 0;
  for (const m of messages) chars += m.role === 'tool' ? m.results.reduce((n, r) => n + r.content.length, 0) : m.content.length;
  if (chars > THINK_LIMITS.chars) return null;
  const offered = new Set<string>(THINK_TOOL_NAMES);
  for (const m of messages) if (m.role === 'assistant' && m.calls.some((c) => !offered.has(c.tool))) return null;
  const timeZone = isString(raw.timeZone, 64) ? raw.timeZone : undefined;
  return { messages, ...(timeZone ? { timeZone } : {}) };
}
