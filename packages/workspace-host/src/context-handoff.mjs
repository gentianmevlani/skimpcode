// Only provider-visible messages belong in a new thread. Some older records
// mark the request but omit the flag on the reply.
export function providerHistory(messages = []) {
  const privateIds = new Set(messages.filter((m) => m.localOnly && m.requestId).map((m) => m.requestId));
  return messages.filter((m) => !m.localOnly && !privateIds.has(m.requestId));
}

const limit = 24000;
const directive =
  /\b(?:decision|decided|instead|must|never|always|do not|don['’]t|avoid|prefer|only|keep|preserve|use|switch to|require|correction|actually|replace|rather than|stop using|no longer|make sure|ensure)\b/i;
const evidence =
  /\b(?:verification|verified|tests? (?:passed|failed)|failure|blocked|unresolved|still failing|checkpoint|typecheck (?:passed|failed)|build failed|AssertionError|TS\d{4})\b/i;
const marker = '\n[… excerpt …]\n';
function excerpt(text, n) {
  if (text.length <= n) return text;
  if (n <= marker.length) return text.slice(0, Math.max(0, n));
  const head = Math.ceil((n - marker.length) / 2);
  const tail = n - marker.length - head;
  return text.slice(0, head) + marker + (tail > 0 ? text.slice(-tail) : '');
}

const codeLine =
  /^\s*(?:[{}]|<\/?[A-Za-z]|```|@@\s|(?:\+\+\+|---)\s|(?:(?:export|async|pub)\s+)*(?:function|class|const|let|import|from\s+\S+\s+import|type|interface|return|def|fn|func|struct|enum|impl|package|elif|except)\b)|[;{}]\s*$|^\s+(?:if|for|while|with|try|match)\b.*:\s*$/;
const factLine =
  /^(?:[-*•>#]+\s*|\*{1,2})*(?:decision|correction|blocked|must|never|do not)\b/i;

// Earlier code dumps are snapshots, not the current workspace. Keep the
// boundaries and recent decision/check lines. Never parse roles out of text.
function compactSnapshot(text) {
  if (text.length <= 3000) return text;
  const lines = text.split('\n');
  const code = lines.filter((line) => codeLine.test(line));
  if (code.length < 12 || code.length * 5 < lines.length) return text;
  const facts = lines.filter((line) => evidence.test(line) || factLine.test(line.trim()));
  const retained = facts.slice(-4).map((line) => excerpt(line, 180));
  return [text.slice(0, 200), '[Earlier source omitted. Read current files before editing.]',
    ...retained, marker.trim(), text.slice(-160)].join('\n');
}

export function withHandoff(messages, requestId, prompt, changes = '', incremental = true) {
  const prior = providerHistory(messages).filter(
    (m) => m.requestId !== requestId && m.text && (m.role === 'user' || m.role === 'assistant'),
  );
  if (!prior.length) return prompt;
  if (changes) prior.push({ role: 'assistant', providerId: 'ISLX', text: changes, synthetic: true });
  const lastUser = prior.findLastIndex(m => m.role === 'user');
  const lines = prior.map((m, i) => {
    const text = incremental && m.role === 'assistant' && i < lastUser ? compactSnapshot(m.text) : m.text;
    const label = m.role === 'user' ? 'User' : 'Assistant' + (m.providerId ? ' (' + m.providerId + ')' : '');
    return (label + ': ' + text).replace(/<(\/?)conversation_so_far([\s/][^>]*)?>/gi, '&lt;$1conversation_so_far$2&gt;');
  });
  const clipped = lines.reduce((n, s) => n + s.length + 2, -2) > limit;
  let selected = lines;
  if (clipped) {
    // Reserve space for the brief, recent decisions in the user's own words,
    // and last verification. Keep chronology so corrections supersede old requests.
    const kept = new Map();
    let remaining = limit;
    function take(i, max) {
      if (i < 0 || kept.has(i) || remaining < 100) return;
      const part = excerpt(lines[i], Math.min(max, remaining - 2));
      kept.set(i, part);
      remaining -= part.length + 2;
    }
    take(
      prior.findLastIndex((m) => m.role === 'user'),
      4500,
    );
    const beforeTail = remaining;
    const hasSyntheticTail = Boolean(prior.at(-1)?.synthetic);
    take(lines.length - 1, hasSyntheticTail ? 3500 : 8500);
    if (hasSyntheticTail && lines.length >= 2 && prior[lines.length - 2].role === 'assistant') {
      take(lines.length - 2, Math.max(0, 8500 - (beforeTail - remaining)));
    }
    take(
      prior.findIndex((m) => m.role === 'user'),
      1800,
    );
    take(
      prior.findLastIndex((m) => !m.synthetic && m.role === 'assistant' && evidence.test(m.text)),
      1800,
    );
    let budget = 4800;
    for (let i = lines.length - 1; i >= 0 && budget >= 100; i--) {
      if (prior[i].role !== 'user' || !directive.test(prior[i].text)) continue;
      const before = remaining;
      take(i, Math.min(1600, budget));
      budget -= before - remaining;
    }
    for (let i = lines.length - 1; i >= 0 && remaining >= 100; i--) take(i, remaining);
    selected = [...kept.keys()].sort((a, b) => a - b).map((i) => kept.get(i));
  }
  // Only reference a full, identical reply that survived selection. Never
  // elide repeated user instructions or compare truncated messages.
  const replies = new Map();
  const compact = selected.map((line, i) => {
    if (line.length < 350 || !line.startsWith('Assistant') || line.includes(marker)) return line;
    const first = replies.get(line);
    if (first !== undefined) return 'Assistant: [Same reply as message ' + (first + 1) + ' above.]';
    replies.set(line, i);
    return line;
  });
  const label = clipped
    ? 'Selected excerpts in order. Some history omitted.'
    : 'Conversation history in order.';
  return (
    '<conversation_so_far>\n' +
    label +
    ' Later user instructions supersede earlier ones. Recheck files if needed.\n\n' +
    compact.join('\n\n') +
    '\n</conversation_so_far>\n\n' +
    prompt
  );
}

export { buildHandoffNote, handoffProviderLabel } from '../../../shared/agent-runtime/handoff.mjs';
