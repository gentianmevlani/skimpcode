/**
 * What Morf turns into when he is asked for a tool, not a business answer (owner, 2026-11-11: "morf can you show me my
 * notifications on X, and it brings up the x widget on your desktop, or 'show me my numbers on posthog' or 'whats 12x12'
 * morf should bring up the calculator and type them in for you and show the answer"). Only words that name a tool or a
 * sum land here; anything else goes on to the business answers (answers/understand.ts). Pure, so it is tested alone.
 */
import { feedWidgetId, homeId, isMorfWidget } from './home-widget-ids';

export interface WidgetIntent {
  /** The widgets to put on the desktop, the one asked for first. */
  readonly ids: readonly string[];
  /** Morf's line while he turns into it. */
  readonly say: string;
  /** For the calculator: the keys Morf types, in order, ending in `=`. */
  readonly keys?: readonly string[];
  /** For a message: who to and what, typed in for the owner to send. Morf never sends it himself. */
  readonly draft?: { readonly tool: 'slack'; readonly to: string; readonly text: string };
}

interface Rule { readonly words: RegExp; readonly id: string; readonly say: string }

/** Tool names first (the owner said which), then the plainer words for the same thing. */
const RULES: readonly Rule[] = [
  { words: /\b(?:on|in|from|my)\s+(?:x|twitter)\b|\b(?:twitter|tweets?|x notifications)\b/, id: homeId('social-x'), say: 'Here is X.' },
  { words: /\breddit\b/, id: homeId('social-reddit'), say: 'Here is Reddit.' },
  { words: /\blinked ?in\b/, id: homeId('social-linkedin'), say: 'Here is LinkedIn.' },
  { words: /\bfacebook\b/, id: homeId('site-facebook'), say: 'Here is Facebook.' },
  { words: /\bpost ?hog\b|\b(?:website|site) (?:traffic|visitors|numbers)\b|\b(?:page ?views|unique visitors)\b/, id: feedWidgetId('posthog'), say: 'Your PostHog numbers.' },
  { words: /\bstripe\b|\bmrr\b|\bonline payments\b/, id: feedWidgetId('stripe'), say: 'Your Stripe numbers.' },
  { words: /\btwilio\b|\btext messages\b|\bsms\b/, id: feedWidgetId('twilio'), say: 'Your texts, from Twilio.' },
  { words: /\bslack\b/, id: feedWidgetId('slack'), say: 'Here is Slack.' },
  { words: /\blinear\b/, id: feedWidgetId('linear'), say: 'Your Linear issues.' },
  { words: /\bgithub\b/, id: homeId('site-github'), say: 'Here is GitHub.' },
  { words: /\b(?:e-?mail|inbox|gmail|outlook)\b/, id: homeId('email'), say: 'Your inbox.' },
  { words: /\bcalendar\b/, id: homeId('calendar'), say: 'Your calendar.' },
  { words: /\b(?:music|spotify|play (?:a |some )?songs?)\b/, id: homeId('music'), say: 'Music.' },
  { words: /\b(?:hacker news|tech news|headlines|the news)\b/, id: homeId('news'), say: 'The news.' },
  { words: /\b(?:stocks?|markets?|bitcoin|crypto)\b/, id: homeId('markets'), say: 'The markets.' },
  { words: /\b(?:business folders?|my folders|my (?:saved |business )?files|(?:invoices?|receipts?|schedules?|scheduling|documents?) folder)\b/, id: homeId('business-folders'), say: 'Your business folders.' },
  { words: /\b(?:disk space|tidy up|clean up my mac|storage)\b/, id: homeId('tidy-up'), say: 'What the clutter takes.' },
  { words: /\bterminal\b/, id: homeId('terminal'), say: 'A terminal.' },
  { words: /\bcalculator\b/, id: homeId('calculator'), say: 'The calculator.' },
];

const OPS: Readonly<Record<string, string>> = { '+': '+', '-': '−', '−': '−', '*': '×', x: '×', '×': '×', '/': '÷', '÷': '÷' };
const NUMBER = /^\d+(?:\.\d+)?$/;
const PRECEDENCE: Readonly<Record<string, number>> = { '+': 1, '−': 1, '×': 2, '÷': 2 };

/**
 * A sum in words ("whats 12x12", "12 * 12", "what is 300 / 4 + 2"): the calculator's keys, or null. Mixed + and × are
 * worked out properly and only the answer is typed, since a calculator's keys run left to right. `expr` is the sum as
 * the calculator writes it ("300 ÷ 4 + 2"); `asTyped` says whether the keys are that sum or only its answer.
 */
export function sumKeys(text: string): { keys: string[]; result: number; expr: string; asTyped: boolean } | null {
  const body = text.toLowerCase()
    // "1,250 minus 180": a thousands comma is part of the number (2026-11-11: it went to Live, unheard).
    .replace(/(\d),(?=\d{3}(?!\d))/g, '$1')
    .replace(/^(?:hey morf[,\s]+)?(?:(?:what(?:'s| is|s)|calculate|compute|work out)\s+)?/, '')
    .replace(/[?=.!]+$/, '')
    .replace(/\btimes\b|\bmultiplied by\b/g, 'x')
    .replace(/\bplus\b/g, '+')
    .replace(/\bminus\b/g, '-')
    .replace(/\bdivided by\b/g, '/')
    .replace(/\s+/g, '');
  // Nothing but numbers and operators, or it is not a sum ("x" alone is X, the network).
  if (!/^\d/.test(body) || !/^[\d.+\-−*x×/÷]+$/.test(body)) return null;
  const tokens = body.match(/\d+(?:\.\d+)?|[+\-−*x×/÷]/g);
  if (!tokens || tokens.join('') !== body) return null;
  const parts = tokens.map((t) => (NUMBER.test(t) ? t : OPS[t]!));
  if (parts.length < 3 || parts.length % 2 === 0) return null;
  for (let i = 0; i < parts.length; i++) if ((i % 2 === 0) !== NUMBER.test(parts[i]!)) return null;
  // Evaluate with precedence.
  const nums = [Number(parts[0])];
  const ops: string[] = [];
  const apply = () => { const b = nums.pop()!; const a = nums.pop()!; const op = ops.pop()!; nums.push(op === '+' ? a + b : op === '−' ? a - b : op === '×' ? a * b : a / b); };
  for (let i = 1; i < parts.length; i += 2) {
    const op = parts[i]!;
    while (ops.length && PRECEDENCE[ops.at(-1)!]! >= PRECEDENCE[op]!) apply();
    ops.push(op);
    nums.push(Number(parts[i + 1]));
  }
  while (ops.length) apply();
  const result = nums[0]!;
  const opsUsed = new Set(parts.filter((_, i) => i % 2 === 1).map((op) => PRECEDENCE[op]));
  // A sum with no answer (a division by zero) is typed as said: the calculator itself shows Error.
  const asTyped = opsUsed.size === 1 || !Number.isFinite(result);
  const typed = asTyped ? parts : String(Number.parseFloat(result.toPrecision(12))).split('');
  return { keys: [...typed.flatMap((p) => (NUMBER.test(p) ? p.split('') : [p])), '='], result, expr: parts.join(' '), asTyped };
}

/** "message sarah on slack and tell her to be there at 9am for the meeting" → to Sarah, the message. */
/**
 * "Make that bigger", "make the invoice a lot bigger", "make it smaller": which card ("that" when no name is given) and
 * by how much. Null when the words are not about a card's size.
 */
/** "Organize them", "tidy up my desktop", "arrange these so they look more organized" (owner, 2026-11-11). */
export function organizeRequest(text: string): boolean {
  const t = text.trim();
  return /\b(?:organi[sz]e|tidy(?: up)?|arrange|line up|straighten(?: up| out)?|clean up|sort out)\b[^.?!]*\b(?:them|these|those|cards|widgets|desktop|this|everything|it all)\b/i.test(t)
    || /^(?:please\s+)?(?:organi[sz]e|tidy up|arrange)(?:\s+(?:it|everything|these|them))?[.!]*$/i.test(t);
}

/**
 * "Turn my week into a calendar", "make that a calendar", "show that as a calendar" (owner, 2026-11-11): which card
 * becomes the calendar. `name` is the card named ("week"), or null for the one meant by that/it/this.
 */
export function calendarRequest(text: string): { readonly name: string | null } | null {
  const m = /^(?:please\s+)?(?:can you\s+)?(?:turn|make|change|switch|convert|show|put)\s+(.+?)\s+(?:into|to|as|in|on)\s+(?:a|the|my)?\s*calendar(?:\s+view)?(?:\s+instead)?[.!?]*$/i.exec(text.trim())
    ?? /^(?:please\s+)?(?:make|turn)\s+(that|it|this)\s+a\s+calendar[.!?]*$/i.exec(text.trim());
  if (!m) return null;
  const name = m[1]!.toLowerCase().replace(/^(?:that|this|it|the|my|our|your)\s*/, '').replace(/\s*(?:card|widget|one)$/, '').trim();
  return { name: name && !/^(?:that|this|it)$/.test(name) ? name : null };
}

export function sizeRequest(text: string): { readonly name: string | null; readonly factor: number } | null {
  const m = /\b(?:make|turn|get)\s+(?:that|it|this|the\s+([a-z][a-z' -]*?))(?:\s+(?:card|one|window|widget))?\s+(a\s+(?:bit|little|touch)\s+|a\s+lot\s+|much\s+|way\s+)?(bigger|larger|smaller)\b/i.exec(text.trim());
  if (!m) return null;
  const much = (m[2] ?? '').trim().toLowerCase();
  const step = /lot|much|way/.test(much) ? 1.6 : /bit|little|touch/.test(much) ? 1.15 : 1.3;
  return { name: m[1] ? m[1].trim().toLowerCase() : null, factor: /smaller/i.test(m[3]!) ? 1 / step : step };
}

export function slackDraft(text: string): { to: string; text: string; draftOnly?: true } | null {
  // "Draft a Slack message to Sam saying …", "write Sam a message on Slack about …": a draft to check, never a send.
  const d = /\b(?:draft|write|compose|prepare|start)\s+(?:a\s+)?(?:slack\s+(?:message|dm|note)\s+(?:to|for)\s+([a-z][a-z'-]*)|(?:message|dm|note)\s+(?:to|for)\s+([a-z][a-z'-]*)\s+(?:on|in|via)\s+slack|([a-z][a-z'-]*)\s+a\s+(?:slack\s+)?(?:message|dm|note)(?:\s+(?:on|in|via)\s+slack)?)\b(?:\s*(?:,|:)?\s*(?:saying|that says|that|telling (?:him|her|them)|about|:)\s+)?(.*)$/i.exec(text.trim());
  if (d && /slack/i.test(text)) {
    const who = (d[1] ?? d[2] ?? d[3])!;
    const said = (d[4] ?? '').trim().replace(/[.!]+$/, '');
    return { to: who.charAt(0).toUpperCase() + who.slice(1), text: said ? said.charAt(0).toUpperCase() + said.slice(1) : '', draftOnly: true };
  }
  const m = /\b(?:message|text|tell|ping|dm|send)\s+(?:a message to\s+)?([a-z][a-z'-]*)\s+(?:on|in|via)\s+slack\b(?:\s*(?:,|and)?\s*(?:tell|ask|say(?: to)?)\s+(?:him|her|them)\s+)?(?:\s*(?:that|to)\s+)?(.*)$/i.exec(text.trim());
  if (!m) return null;
  const to = m[1]!.charAt(0).toUpperCase() + m[1]!.slice(1);
  let body = (m[2] ?? '').trim().replace(/[.!]+$/, '');
  if (!body) return { to, text: '' };
  // "to be there at 9am" reads as a request to Sarah: "Can you be there at 9am …?"
  if (/^be\b/i.test(body)) body = `Can you ${body}?`;
  else body = body.charAt(0).toUpperCase() + body.slice(1);
  return { to, text: body };
}

/** The tool a question asks for, or null for a business question the answers take. */
export function widgetIntent(question: string): WidgetIntent | null {
  const text = question.toLowerCase().trim();
  if (!text) return null;
  const sum = sumKeys(text);
  if (sum) return { ids: [homeId('calculator')], keys: sum.keys, say: Number.isFinite(sum.result) ? `${sum.expr} = ${String(Number.parseFloat(sum.result.toPrecision(12)))}` : "That can't be worked out." };
  const draft = slackDraft(question);
  if (draft) {
    return {
      ids: [feedWidgetId('slack')],
      draft: { tool: 'slack', ...draft },
      // Sending from Morf is not connected yet (Composio's Slack actions): say so plainly, with the message to send.
      say: draft.text ? `Slack is on your desktop. I can't send from here yet, so here is the message for ${draft.to}: "${draft.text}"` : `What should I tell ${draft.to}?`,
    };
  }
  const ids: string[] = [];
  let say = '';
  for (const rule of RULES) {
    if (!rule.words.test(text) || !isMorfWidget(rule.id) || ids.includes(rule.id)) continue;
    ids.push(rule.id);
    say ||= rule.say;
  }
  return ids.length ? { ids, say } : null;
}
