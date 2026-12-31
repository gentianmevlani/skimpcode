/* Pure helpers behind the composer's paste, history and "send failure to chat" conveniences. */

const EXT = 'tsx?|jsx?|mjs|cjs|mts|cts|py|rs|go|sol|islx?|json|sql|css|scss|html|vue|svelte|md|rb|java|kt|swift|yml|yaml|toml|sh|zsh|prisma|graphql';
const FILE_LOC = new RegExp(`(?:^|[\\s("'\`:/])((?:\\.{0,2}\\/)?(?:(?:[\\w@.-]+|\\[+[\\w@.-]+\\]+|\\([\\w@.-]+\\))\\/)*[\\w.-]+\\.(?:${EXT}))(?::(\\d+)(?::\\d+)?|\\((\\d+),\\d+\\))`, 'g');
const PY_LOC = /File\s+"([^"\n]+?\.py)",\s+line\s+(\d+)/g;

function normalizeFileRef(rawPath: string, line: string, base: string): string | null {
  let path = rawPath.replace(/^\/*\.\//, ''); // ./a.ts, and webpack-internal:///./a.ts
  if (base && path.startsWith(`${base}/`)) path = path.slice(base.length + 1);
  if (
    path.startsWith('/') ||
    path.split('/').includes('..') ||
    /(?:^|\/)(?:node_modules|site-packages|dist-packages)\//.test(path)
  ) return null;
  return `${path}:${line}`;
}

/**
 * File references in pasted text (`src/a.ts:142:9`, `pkg/b.tsx(48,12)`, `./c.py:3`, `File "a.py", line 42`), as `path:line`, each once,
 * in order. Frames under node_modules / site-packages, absolute paths outside `root`, and external http(s) URLs are dropped.
 * `header` is the first line that is not a stack frame (or the trailing exception line for Python tracebacks).
 */
export function extractFileRefs(text: string, root = ''): { readonly refs: readonly string[]; readonly header: string } {
  const base = root.replace(/\/+$/, '');
  // Drop external http(s) URLs before scanning so CDN frames never become bogus local file refs.
  const scannable = text.replace(/https?:\/\/[^\s)"'`]+/gi, ' ');
  const found: Array<{ index: number; ref: string }> = [];
  for (const m of scannable.matchAll(FILE_LOC)) {
    const ref = normalizeFileRef(m[1]!, m[2] ?? m[3]!, base);
    if (ref) found.push({ index: m.index ?? 0, ref });
  }
  for (const m of scannable.matchAll(PY_LOC)) {
    const ref = normalizeFileRef(m[1]!, m[2]!, base);
    if (ref) found.push({ index: m.index ?? 0, ref });
  }
  found.sort((a, b) => a.index - b.index);
  const refs: string[] = [];
  for (const item of found) {
    if (!refs.includes(item.ref)) refs.push(item.ref);
  }
  const trimmedLines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const isTraceback = /^Traceback \(most recent call last\):/i.test(trimmedLines[0] ?? '');
  const pyError = isTraceback
    ? [...trimmedLines].reverse().find((l) => /^[A-Z][\w.]*(?:Error|Exception|Warning|Interrupt|Exit)(?::|\b)/.test(l))
    : undefined;
  const header = pyError ?? trimmedLines.find((l) => !/^at\s|^File "|^\d+\s*\|/.test(l)) ?? '';
  return { refs, header };
}

/**
 * A multi-line paste that names files becomes the error's first line plus @references, so the agent opens the
 * right lines instead of reading a wall of stack frames. Short pastes, or ones that name no files, paste as-is.
 */
export function smartPaste(text: string, root = ''): string | null {
  if (text.split(/\r?\n/).filter((l) => l.trim()).length < 3) return null;
  const { refs, header } = extractFileRefs(text, root);
  if (!refs.length) return null;
  const head = header.length > 200 ? `${header.slice(0, 200)}…` : header;
  return `${head ? `${head} ` : ''}${refs.slice(0, 8).map((r) => `@${r}`).join(' ')} `;
}

// eslint-disable-next-line no-control-regex
const ANSI = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g;
const FAILURE = /^\s*(?:FAIL\b|✕|×|❯ .*\.test\.)|error\s+TS\d+:|error\[E\d+\]|Traceback \(most recent call last\)|AssertionError|\b(?:Type|Reference|Syntax|Range|URI|Eval|Aggregate|Import|ModuleNotFound|Attribute|Key|Value|Index|ZeroDivision|Runtime|Permission|FileNotFound|Name)Error:|Cannot find module\b|\b(?:ENOENT|EACCES|EADDRINUSE|ECONNREFUSED)\b|\bpanic:|panicked at|ERR_PNPM_|npm ERR!|^\s*Error:|\berror:/i;
const PASSING = /^\s*(?:PASS\b|✓|✔|Compiling\s|Downloading\s)/;

/**
 * The useful part of a failed command's output: ANSI and passing-test noise removed, starting two lines before the
 * first failure marker (or the tail when there is none), at most `max` lines.
 */
export function failureSpan(output: readonly string[], max = 45): { readonly title: string; readonly log: string; readonly omitted: number } {
  const limit = Math.max(1, max);
  const lines = output.map((l) => l.replace(ANSI, '').replace(/\r/g, '')).filter((l) => !PASSING.test(l));
  const hit = lines.findIndex((l) => FAILURE.test(l));
  const start = hit >= 0 ? Math.max(0, hit - 2) : Math.max(0, lines.length - limit);
  const slice = lines.slice(start, start + limit);
  const hitLine = hit >= 0 ? lines[hit]! : '';
  const pyException = /^Traceback \(most recent call last\):/i.test(hitLine.trim())
    ? [...slice].reverse().find((l) => /^\s*[A-Z][\w.]*(?:Error|Exception|Interrupt|Exit)(?::|\s*$)/.test(l))
    : undefined;
  const title = (pyException ?? (hit >= 0 ? hitLine : slice.find((l) => l.trim()) ?? '')).trim().slice(0, 110);
  return { title, log: slice.join('\n').trim(), omitted: lines.length - slice.length };
}

const HISTORY_KEY = 'islx:prompt-history';
const HISTORY_MAX = 50;

/** Sent prompts, newest first. */
export function readPromptHistory(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function rememberPrompt(prompt: string): void {
  const p = prompt.trim();
  if (!p) return;
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify([p, ...readPromptHistory().filter((x) => x !== p)].slice(0, HISTORY_MAX)));
  } catch { /* storage full or blocked: history is a convenience */ }
}

/** Unsent words outlive a quit, like everything else someone made. */
const draftKey = (conversationId: string) => `islx:draft:${conversationId}`;
const draftAtKey = (conversationId: string) => `islx:draft-at:${conversationId}`;

export function readDraft(conversationId: string | undefined): string {
  if (!conversationId) return '';
  try { return localStorage.getItem(draftKey(conversationId)) ?? ''; } catch { return ''; }
}

/** When the unsent words were kept, if that was before this launch. */
export function draftFrom(conversationId: string | undefined, launched = performance.timeOrigin): string {
  if (!conversationId) return '';
  let at = 0;
  try { at = Number(localStorage.getItem(draftAtKey(conversationId))); } catch { /* see rememberPrompt */ }
  if (!at || at >= launched) return '';
  return new Date(at).toLocaleString(undefined, { ...(new Date(at).toDateString() !== new Date().toDateString() && { month: 'short', day: 'numeric' }), hour: 'numeric', minute: '2-digit' });
}

export function saveDraft(conversationId: string | undefined, text: string): void {
  if (!conversationId) return;
  try {
    if (text) {
      // Leaving a conversation saves its words again: only a change moves the time.
      if (localStorage.getItem(draftKey(conversationId)) !== text) localStorage.setItem(draftAtKey(conversationId), String(Date.now()));
      localStorage.setItem(draftKey(conversationId), text);
    } else {
      localStorage.removeItem(draftKey(conversationId));
      localStorage.removeItem(draftAtKey(conversationId));
    }
    // The browser part of the app keeps this in memory for a while: write it to disk now, so a crash cannot take it.
    (window as { islx?: { keepSaved?: () => void } }).islx?.keepSaved?.();
  } catch { /* see rememberPrompt */ }
}
