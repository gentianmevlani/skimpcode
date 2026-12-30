/* Pure helpers behind the composer's paste, history and "send failure to chat" conveniences. */

const FILE_LOC = /(?:^|[\s("'`:/])((?:\.{0,2}\/)?(?:[\w@.-]+\/)*[\w.-]+\.(?:tsx?|jsx?|mjs|cjs|py|rs|go|sol|islx?|json|sql|css|md|rb|java|kt|swift))(?::(\d+)(?::\d+)?|\((\d+),\d+\))/g;

/**
 * File references in pasted text (`src/a.ts:142:9`, `pkg/b.tsx(48,12)`, `./c.py:3`), as `path:line`, each once,
 * in order. Frames under node_modules, absolute paths outside `root`, and URLs' hosts are dropped.
 * `header` is the first line that is not a stack frame (the error message itself).
 */
export function extractFileRefs(text: string, root = ''): { readonly refs: readonly string[]; readonly header: string } {
  const refs: string[] = [];
  const base = root.replace(/\/+$/, '');
  for (const m of text.matchAll(FILE_LOC)) {
    let path = m[1]!.replace(/^\/*\.\//, ''); // ./a.ts, and webpack-internal:///./a.ts
    if (base && path.startsWith(`${base}/`)) path = path.slice(base.length + 1);
    if (path.startsWith('/') || path.startsWith('../') || path.includes('node_modules/')) continue;
    const ref = `${path}:${m[2] ?? m[3]}`;
    if (!refs.includes(ref)) refs.push(ref);
  }
  const header = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !/^at\s|^File "|^\d+\s*\|/.test(l)) ?? '';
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
const FAILURE = /^\s*(?:FAIL\b|✕|×|❯ .*\.test\.)|error\s+TS\d+:|error\[E\d+\]|Traceback \(most recent call last\)|AssertionError|\bpanic:|panicked at|ERR_PNPM_|npm ERR!|^\s*Error:|\berror:/i;
const PASSING = /^\s*(?:PASS\b|✓|✔|Compiling\s|Downloading\s)/;

/**
 * The useful part of a failed command's output: ANSI and passing-test noise removed, starting two lines before the
 * first failure marker (or the tail when there is none), at most `max` lines.
 */
export function failureSpan(output: readonly string[], max = 45): { readonly title: string; readonly log: string; readonly omitted: number } {
  const lines = output.map((l) => l.replace(ANSI, '').replace(/\r/g, '')).filter((l) => !PASSING.test(l));
  const hit = lines.findIndex((l) => FAILURE.test(l));
  const start = hit >= 0 ? Math.max(0, hit - 2) : Math.max(0, lines.length - max);
  const slice = lines.slice(start, start + max);
  return { title: (hit >= 0 ? lines[hit]! : slice.find((l) => l.trim()) ?? '').trim().slice(0, 110), log: slice.join('\n').trim(), omitted: lines.length - slice.length };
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
  let at = 0;
  try { at = Number(localStorage.getItem(draftAtKey(conversationId ?? ''))); } catch { /* see rememberPrompt */ }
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
