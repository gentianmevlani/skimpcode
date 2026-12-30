// Cross-project lessons for islx_crystallize_js.
//
// A declined attempt becomes a lesson only once its capability is promoted in the same session, and only from the
// attempt that came next: if that next attempt was promoted, or was declined for a different reason, the change between
// the two got past the failure. A ledger file outside any one workspace (--lessons <file>) carries the lessons to later
// projects, where they are shown in the crystallize tool description and next to a matching decline.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const SCHEMA = 'islx.lessons/v1';
// Contract and proof failures are guardrails (how to state what holds); everything else is a dead end in the code.
const GUARDRAIL_CODES = new Set(['DUAL_SMT_FAILED', 'PROOF_INCONCLUSIVE', 'IMPLEMENTATION_PROOF_UNSUPPORTED']);
const clip = (s, n) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));

export function lessonKey(code, reason = '') {
  const construct = /Unsupported construct ([A-Z_]+)/.exec(String(reason))?.[1] || null;
  return { key: construct ? `${code}:${construct}` : String(code), kind: GUARDRAIL_CODES.has(code) ? 'guardrail' : 'dead_end', construct };
}

function contractLines(c) {
  if (typeof c === 'string') return c.split('\n');
  if (!c || typeof c !== 'object') return [];
  return ['preconditions', 'postconditions', 'entityInvariants'].flatMap((k) =>
    (Array.isArray(c[k]) ? c[k] : []).map((s) => `${k.slice(0, -1)}: ${s}`),
  );
}

// One line per code line and per contract clause, whitespace-trimmed so re-indentation is not a change.
export const attemptLines = ({ agentJsCode = '', normativeContract = null } = {}) =>
  [...String(agentJsCode).split('\n'), ...contractLines(normativeContract)].map((l) => l.trim()).filter(Boolean);

export function lineDiff(a, b) {
  const n = a.length;
  const m = b.length;
  const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const removed = [];
  const added = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) (i++, j++);
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) removed.push(a[i++]);
    else added.push(b[j++]);
  }
  return { removed: [...removed, ...a.slice(i)], added: [...added, ...b.slice(j)] };
}

export function makeLesson(declined, next, promotedCap = null) {
  const { removed, added } = lineDiff(attemptLines(declined), attemptLines(next));
  if (!removed.length && !added.length) return null; // resubmitted unchanged (e.g. a timeout): nothing was learned
  return {
    ...lessonKey(declined.code, declined.reason),
    code: declined.code,
    message: clip(declined.reason || '', 240),
    before: removed.slice(0, 4).map((l) => clip(l, 160)),
    after: added.slice(0, 4).map((l) => clip(l, 160)),
    evidence: promotedCap,
  };
}

// attempts: one capability's crystallize calls in this session, oldest first, ending with the promoted one.
export function lessonsFromAttempts(attempts) {
  const last = attempts.at(-1);
  if (!last?.promoted) return [];
  const cap = last.version ? `${last.capId}@${last.version}` : last.capId;
  const out = [];
  for (let i = 0; i < attempts.length - 1; i++) {
    const d = attempts[i];
    const next = attempts[i + 1];
    if (d.promoted || !d.code || (!next.promoted && next.code === d.code)) continue;
    const lesson = makeLesson(d, next, cap);
    if (lesson) out.push(lesson);
  }
  return out;
}

export function readLedger(path) {
  if (!path || !existsSync(path)) return { schema: SCHEMA, lessons: [] };
  try {
    const l = JSON.parse(readFileSync(path, 'utf8'));
    return Array.isArray(l?.lessons) ? l : { schema: SCHEMA, lessons: [] };
  } catch {
    return { schema: SCHEMA, lessons: [] };
  }
}

// One entry per failure key: `seen` counts verified recoveries; the example kept is the smallest change.
export function mergeLessons(ledger, lessons) {
  const byKey = new Map(ledger.lessons.map((l) => [l.key, l]));
  for (const l of lessons) {
    const prev = byKey.get(l.key);
    if (!prev) {
      byKey.set(l.key, { key: l.key, kind: l.kind, code: l.code, construct: l.construct, message: l.message, before: l.before, after: l.after, seen: 1, evidence: [l.evidence].filter(Boolean) });
      continue;
    }
    const smaller = l.before.length + l.after.length < prev.before.length + prev.after.length;
    byKey.set(l.key, {
      ...prev,
      ...(smaller ? { message: l.message, before: l.before, after: l.after } : {}),
      seen: prev.seen + 1,
      evidence: [...prev.evidence, l.evidence].filter(Boolean).slice(-5),
    });
  }
  return { schema: SCHEMA, lessons: [...byKey.values()].sort((a, b) => b.seen - a.seen || a.key.localeCompare(b.key)) };
}

export function appendLessons(path, lessons) {
  if (!path || !lessons.length) return;
  const merged = mergeLessons(readLedger(path), lessons);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(merged, null, 1)}\n`);
  renameSync(tmp, path);
}

const renderOne = (l) =>
  `- ${l.code}${l.construct ? ` ${l.construct}` : ''} (${l.kind === 'guardrail' ? 'contract/proof guardrail' : 'dead end'}, recovered ${l.seen}x). ` +
  `Declined: ${l.before.map((s) => `\`${s}\``).join(' / ') || '(nothing removed)'} → proven: ${l.after.map((s) => `\`${s}\``).join(' / ') || '(nothing added)'}`;

export function renderLessons(ledger, { max = 6, maxChars = 1600 } = {}) {
  if (!ledger?.lessons?.length) return '';
  let out = 'Verified lessons from earlier projects (each: a declined attempt, then the change after which it proved). Write the proven form first time:';
  for (const l of ledger.lessons.slice(0, max)) {
    const line = `\n${renderOne(l)}`;
    if (out.length + line.length > maxChars) break;
    out += line;
  }
  return out;
}

export const lessonsFor = (ledger, code, reason = '') => {
  const { key } = lessonKey(code, reason);
  return (ledger?.lessons || []).filter((l) => l.key === key).slice(0, 2);
};

export const renderMatching = (lessons) => (lessons.length ? `\nVerified fix for this failure from an earlier project:\n${lessons.map(renderOne).join('\n')}` : '');
