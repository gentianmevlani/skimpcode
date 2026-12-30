// Shared by the composer and the host. Recognizing syntax never authorizes
// execution. The host resolves names against its own approved workspace records.
const callStart = /^[A-Za-z_]\w*\s*\(/;
const direct = /^([A-Za-z_]\w*)[ \t]*\(([^()]*)\)$/;
const nested = /^([A-Za-z_]\w*)[ \t]*\([ \t]*([A-Za-z_]\w*)[ \t]*\(([^()]*)\)[ \t]*\)$/;
const decimal = /^[ \t]*(?:0|-?[1-9][0-9]*)[ \t]*$/;

/**
 * A null result leaves ordinary conversation alone. Null args preserve the
 * names of malformed calls so that known local inputs never need a model.
 * A /local request stays reserved even if the name is unknown or missing.
 */
export function parseFunctionCall(prompt) {
  if (typeof prompt !== 'string') return null;
  const text = prompt.trim().replace(/^\[Execution Mode:[^\]\r\n]+\]\s*/i, '');
  const reserved = /(?:^|\s)\/local(?![\w/-])/i.test(text);
  let call = text;
  const malformed = () => ({
    reserved,
    names: Array.from(call.matchAll(/\b([A-Za-z_]\w*)\s*\(/g), (m) => m[1]).reverse(),
    args: null,
  });
  if (reserved) {
    if (!/^\/local\s/i.test(text)) return malformed();
    call = text.slice('/local'.length).trimStart();
  } else if (!callStart.test(text)) {
    const prefix = /^(what\s+is|what\s+does|evaluate|calculate)\s+/i.exec(text);
    if (!prefix) return null;
    call = text.slice(prefix[0].length).replace(/\?$/, '').trimEnd();
    if (!callStart.test(call)) return null;
    if (/does$/i.test(prefix[1])) {
      if (!/\sreturn$/i.test(call)) return malformed();
      call = call.slice(0, -'return'.length).trimEnd();
    }
  }
  if (/[\r\n\u2028\u2029]/.test(text)) return malformed();
  const single = direct.exec(call);
  const pair = single ? null : nested.exec(call);
  if (!single && !pair) return malformed();
  const names = single ? [single[1]] : [pair[2], pair[1]];
  // Match the verifier's eight-parameter bound without allocating a field
  // for every comma in a large pasted argument list.
  const fields = (single ? single[2] : pair[3]).split(',', 9);
  if (fields.length > (single ? 8 : 1) || !fields.every((s) => decimal.test(s))) return malformed();
  const args = fields.map(Number);
  if (!args.every(Number.isSafeInteger)) return malformed();
  return { reserved, names, args };
}

// Earlier approvals stored only the lowercased first 36 characters in the ID.
// A possible collision can withhold a shortcut, never authorize execution.
export function legacySymbolPrefix(capabilityId) {
  return /^workspace\.([a-z_]\w{0,35})\.[0-9a-f]{16}(?:\.r\d+)?$/.exec(capabilityId)?.[1] ?? null;
}

// A title is user-chosen text, never a regular expression or a source
// identifier. Split at the final "for" so titles can themselves contain it.
function titleBody(prompt) {
  if (typeof prompt !== 'string') return;
  const text = prompt.trim().replace(/^\[Execution Mode:[^\]\r\n]+\]\s*/i, '');
  const prefix = /^(what\s+is|calculate|evaluate|\/local)\s+/i.exec(text);
  if (!prefix) return;
  const body = text.slice(prefix[0].length).replace(/\?$/, '').trimEnd();
  return { text, body, reserved: prefix[1].toLowerCase() === '/local' };
}

const namedInteger = /^([A-Za-z_]\w*)[ \t]*=[ \t]*(0|-?[1-9][0-9]*)$/;
function titleArguments(text) {
  if (decimal.test(text)) return Number.isSafeInteger(Number(text)) ? Number(text) : null;
  const fields = text.split(/,|(?<=\s)and(?=\s)(?!\s*=)/i, 9);
  if (fields.length > 8) return null;
  const args = {};
  for (const field of fields) {
    const pair = namedInteger.exec(field.trim());
    if (!pair || Object.hasOwn(args, pair[1]) || ['__proto__', 'constructor', 'prototype'].includes(pair[1])) return null;
    const value = Number(pair[2]);
    if (!Number.isSafeInteger(value)) return null;
    args[pair[1]] = value;
  }
  return args;
}

// Only recognize value-shaped questions here. "What is this for?" and
// ordinary nonnumeric prose do not need a private draft. A known title gets
// the stricter privacy check below even for an incomplete or malformed value.
export function parseTitleQuestion(prompt) {
  const parts = titleBody(prompt);
  if (!parts) return null;
  const { body, reserved, text } = parts;
  let split = -1;
  // Also identify malformed separators such as "for731" and "forx=7".
  // They can veto disclosure but cannot authorize execution.
  for (const m of body.matchAll(/\sfor(?=\W|\d|[A-Za-z_]\w*\s*[=:])/gi)) split = m.index;
  if (split < 1) return null;
  const title = body.slice(0, split).trim();
  const values = body.slice(split + 4).trim();
  if (!title || (!reserved && !/^(?:[-+.]|\W*\d|[A-Za-z_]\w*\s*[=:])/.test(values))) return null;
  const invalid = !/\s/.test(body[split + 4]) || /[\r\n\u2028\u2029\0]/.test(text) ||
    title.length > 512 || values.length > 1024;
  return { reserved, title, args: invalid ? null : titleArguments(values) };
}

// A recognizable, malformed local request must stay local. Reserve a chain
// starting with a saved parent even before its exact combination is approved.
// This broader check can only prevent disclosure. It never selects a function.
export function matchesTitleQuestion(prompt, title) {
  if (typeof title !== 'string' || !title) return false;
  const parts = titleBody(prompt);
  if (!parts) return false;
  const body = parts.body.toLowerCase().replace(/\s+/g, ' ');
  const name = title.toLowerCase().replace(/\s+/g, ' ');
  if (!body.startsWith(name)) return false;
  const suffix = body.slice(name.length);
  return /^ (?:then .+ )?for(?=\b|\d|[a-z_]\w*\s*[=:])/.test(suffix);
}
