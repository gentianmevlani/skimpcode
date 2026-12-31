// Shared by the renderer and host. Syntax alone never grants file access.
const command = /^\/(?<kind>callers|definition|references|affected-tests)[ \t]+(?:(?<path>[^#\s]+)#)?(?<symbol>[A-Za-z_$][\w$]*)$/i;
// Capture even malformed paths, including whitespace. Validation below must
// refuse these locally instead of forwarding a private path to a provider.
const question = /^(?<kind>who[ \t]+calls|who[ \t]+references|which[ \t]+tests[ \t]+reference)[ \t]+(?<symbol>[A-Za-z_$][\w$]*)(?:[ \t]+from\b[ \t]*(?<path>[\s\S]*?))?\??$/i;
const definition = /^where[ \t]+is[ \t]+(?<symbol>[A-Za-z_$][\w$]*)[ \t]+defined(?:[ \t]+in\b[ \t]*(?<path>[\s\S]*?))?\??$/i;

export function sourcePath(path) {
  return typeof path === 'string' && path.length <= 512 && /\.(?:tsx?|mts|cts)$/i.test(path) &&
    path.split('/').every(part =>
      /^(?:[\w-]|@[A-Za-z0-9_-]|\([A-Za-z0-9_-]+\)|\[(?:\.{3})?[A-Za-z0-9_-]+\]|\[\[\.{3}[A-Za-z0-9_-]+\]\])[\w.()[\]@-]*$/.test(part) &&
      !/^node_modules$/i.test(part));
}

/** Reserve explicit commands even when malformed or embedded in another request. */
export function parseCallerQuery(prompt) {
  if (typeof prompt !== 'string') return null;
  const text = prompt.trim().replace(/^\[Execution Mode:[^\]\r\n]+\]\s*/i, '');
  const explicit = /(?:^|\s)\/(?:callers|definition|references|affected-tests)(?![\w/-])/i.test(text);
  const match = explicit ? command.exec(text) : question.exec(text) ?? definition.exec(text);
  if (!match) return explicit ? { valid: false } : null;
  const { symbol, path = null } = match.groups;
  if (!explicit && path === null && /^(?:me|you|him|her|them|us|this|that|it|what|whom)$/i.test(symbol)) return null;
  if (symbol.length > 128 || (path !== null && !sourcePath(path))) return { valid: false };
  const kind = (match.groups.kind ?? 'definition').toLowerCase();
  const mode = kind.endsWith('calls') || kind === 'callers' ? 'callers'
    : kind.endsWith('references') ? 'references' : kind === 'definition' ? kind : 'affected-tests';
  return { valid: true, symbol, path, ...(mode !== 'callers' && { mode }) };
}
