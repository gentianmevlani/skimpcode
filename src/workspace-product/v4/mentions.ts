/**
 * Composer @-mentions: files, folders, and two live sources (@diff, @terminal) whose text is
 * attached to the prompt when it is sent. Files and folders go out as their path; the agent reads them.
 */

export interface MentionOption { readonly id: string; readonly token: string; readonly title: string; readonly summary: string }

export const SPECIAL_MENTIONS: readonly MentionOption[] = [
  { id: 'diff', token: '@diff', title: 'Changes', summary: 'Uncommitted changes in this project (git diff)' },
  { id: 'terminal', token: '@terminal', title: 'Terminal', summary: 'Recent output of the open terminal' },
  { id: 'codebase', token: '@codebase', title: 'Codebase', summary: 'Code closest to your message (search by meaning)' },
];

/** Subsequence score: lower is better, null when `q` is not a subsequence of `s`. Basename hits and contiguous runs rank first. */
export function fuzzyScore(path: string, q: string): number | null {
  if (!q) return path.length;
  const s = path.toLowerCase();
  const base = s.slice(s.lastIndexOf('/', s.length - 2) + 1);
  if (base.startsWith(q)) return base.length - 1000;
  const sub = s.indexOf(q);
  if (sub >= 0) return sub + s.length - (base.includes(q) ? 500 : 0);
  let i = 0, gaps = 0, last = -1;
  for (const ch of q) {
    const at = s.indexOf(ch, i);
    if (at < 0) return null;
    if (last >= 0 && at !== last + 1) gaps++;
    last = at;
    i = at + 1;
  }
  return 1000 + gaps * 50 + s.length;
}

/** Folders implied by a file list, each with a trailing slash. */
export function foldersOf(files: readonly string[]): string[] {
  const out = new Set<string>();
  for (const f of files) {
    let at = f.indexOf('/');
    while (at > 0) { out.add(f.slice(0, at + 1)); at = f.indexOf('/', at + 1); }
  }
  return [...out];
}

export function mentionOptions(files: readonly string[], folders: readonly string[], query: string, limit = 12): MentionOption[] {
  const q = query.toLowerCase();
  const specials = SPECIAL_MENTIONS.filter(m => m.id.startsWith(q));
  const ranked = [...folders, ...files]
    .map(path => ({ path, score: fuzzyScore(path, q) }))
    .filter((r): r is { path: string; score: number } => r.score !== null)
    .sort((a, b) => a.score - b.score)
    .slice(0, limit - specials.length)
    .map(({ path }) => {
      const name = path.endsWith('/') ? path.slice(0, -1) : path;
      return { id: path, token: '@' + path, title: (name.split('/').pop() || name) + (path.endsWith('/') ? '/' : ''), summary: path };
    });
  return [...specials, ...ranked];
}

const hasToken = (prompt: string, id: string) => new RegExp(`(^|\\s)@${id}(?=\\s|$|[.,;:!?)])`).test(prompt);

export const wantsMention = (prompt: string): { diff: boolean; terminal: boolean; codebase: boolean } =>
  ({ diff: hasToken(prompt, 'diff'), terminal: hasToken(prompt, 'terminal'), codebase: hasToken(prompt, 'codebase') });

/** Appends the text behind @diff / @terminal to the prompt, capped so one mention cannot flood the turn. */
export function attachMentions(prompt: string, sources: { readonly diff?: string | null; readonly terminal?: string | null; readonly codebase?: readonly { path: string; start: number; end: number; text: string }[] | null }, cap = 60_000): string {
  const blocks: string[] = [];
  if (sources.codebase != null) {
    const body = sources.codebase.map(h => `<chunk file="${h.path}" lines="${h.start}-${h.end}">\n${h.text}\n</chunk>`).join('\n').slice(0, cap);
    blocks.push(`<codebase>\n${body || '(no index yet: build one in Search → Meaning)'}\n</codebase>`);
  }
  if (sources.diff != null) blocks.push(`<diff>\n${sources.diff.trim().slice(0, cap) || '(no uncommitted changes)'}\n</diff>`);
  if (sources.terminal != null) blocks.push(`<terminal>\n${sources.terminal.trim().slice(-cap) || '(terminal is empty)'}\n</terminal>`);
  return blocks.length ? `${prompt}\n\n${blocks.join('\n\n')}` : prompt;
}
