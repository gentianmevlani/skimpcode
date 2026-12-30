import { useEffect, useState } from 'react';
import { errText, type V4Ctx } from './model';
import { ModalHead } from './workspace-views';

type MemoryApi = (op: 'get' | 'add' | 'set' | 'context', value?: string) => Promise<unknown>;
export const memoryApi = () => (window as unknown as { islx?: { memory?: MemoryApi } }).islx?.memory;

/** `# note` on a single line saves to project memory instead of starting a turn. */
export const memoryNote = (prompt: string): string | null => {
  const m = prompt.match(/^#\s+(\S[^\n]*)$/);
  return m ? m[1]!.trim() : null;
};

/** Text typed but not saved, by project: closing the panel does not lose it. */
const unsaved = new Map<string, { readonly text: string; readonly base: string }>();

/** Edit the project's memory and see the rules every agent lane gets for this project. */
export function MemoryPanel({ ctx }: { readonly ctx: V4Ctx }) {
  const root = ctx.snap.project.repoPath;
  const [text, setText] = useState<string | null>(null);
  /** The file as it was when it was read, to notice a change made elsewhere. */
  const [base, setBase] = useState('');
  const [theirs, setTheirs] = useState<string | null>(null);
  const [file, setFile] = useState('.skimpcode/memory.md');
  const [context, setContext] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const api = memoryApi();
    if (!api) { setText(''); return; }
    void (api('get') as Promise<{ text: string; file: string }>).then((r) => {
      const kept = unsaved.get(root);
      setText(kept?.text ?? r.text); setBase(kept?.base ?? r.text); setFile(r.file);
    }, (e: unknown) => ctx.toast(errText(e), 'error'));
    void (api('context') as Promise<string>).then(setContext, () => setContext(''));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root]);
  const edit = (next: string, from = base) => { setText(next); setBase(from); if (next === from) unsaved.delete(root); else unsaved.set(root, { text: next, base: from }); };
  const save = async () => {
    setBusy(true);
    try {
      const now = (await memoryApi()!('get') as { text: string }).text;
      if (now !== base) { setTheirs(now); return; }
      const { text: saved } = await memoryApi()!('set', text ?? '') as { text: string };
      edit(saved, saved);
      setContext(await memoryApi()!('context') as string);
      ctx.toast('Memory saved.');
    } catch (err) { ctx.toast(`Not saved: ${errText(err)}`, 'error'); } finally { setBusy(false); }
  };
  return (
    <div className="v4-pr v4-memory" data-testid="memory-panel">
      <ModalHead title="Project memory" close={() => ctx.modal(null)}>
        {file} · every agent reads it each turn. Add a line from the prompt box with <code># note</code>.
      </ModalHead>
      <form className="v4-pr-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <textarea value={text ?? ''} onChange={(e) => edit(e.target.value)} rows={12} disabled={text === null || !memoryApi()} data-testid="memory-text" placeholder="- Use pnpm, not npm&#10;- Tests live next to the code" />
        {theirs !== null ? (
          <div role="alert">
            <p>{file} changed while you were editing. Nothing is saved yet. It now says:</p>
            <pre className="v4-pr-review-text">{theirs || '(empty)'}</pre>
            <div className="row v4-pr-actions">
              <button type="button" className="btn" onClick={() => { edit(theirs, theirs); setTheirs(null); }}>Use this one</button>
              <button type="button" className="btn" onClick={() => { edit(`${theirs.trimEnd()}\n${text ?? ''}`, theirs); setTheirs(null); }}>Keep both</button>
              <button type="button" className="btn" onClick={() => { edit(text ?? '', theirs); setTheirs(null); }}>Keep mine</button>
            </div>
          </div>
        ) : null}
        <div className="row v4-pr-actions">
          {text !== null && text !== base ? <span className="muted">Not saved yet</span> : null}
          <button type="submit" className="btn primary" disabled={busy || theirs !== null || text === null || !memoryApi()}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
      <details>
        <summary className="muted">What agents get for this project ({context ? `${Math.round(context.length / 100) / 10}k chars` : 'nothing yet'})</summary>
        <pre className="v4-pr-review-text">{context || 'No AGENTS.md, CLAUDE.md, GEMINI.md, Cursor rules or memory in this project.'}</pre>
      </details>
    </div>
  );
}
