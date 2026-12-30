import { useEffect, useRef, useState } from 'react';
import { plural } from '../../../shared/vibecheck';
import { errText, type V4Ctx } from './model';
import { Icon } from './ui';

interface Hit { readonly path: string; readonly start: number; readonly end: number; readonly text: string; readonly score: number }
interface TextHit { readonly path: string; readonly line: number; readonly text: string; readonly idx: number }
interface Status { readonly built: boolean; readonly model?: string | null; readonly files?: number; readonly chunks?: number; readonly building?: boolean; readonly ollama?: readonly string[]; readonly openai?: boolean }
type Bridge = {
  findInFiles?: (query: string) => Promise<TextHit[]>;
  semantic?: (op: 'status' | 'search' | 'build', payload?: string) => Promise<unknown>;
  onSemanticProgress?: (fn: (done: number, total: number) => void) => () => void;
};
const bridge = () => (window as unknown as { islx?: Bridge }).islx;

const label = (model: string | null | undefined) =>
  !model ? 'keywords only' : model.startsWith('ollama:') ? `${model.slice(7)} (local)` : `${model.slice(7)} (OpenAI)`;

/** Search the project by meaning; builds the index on request. */
export function MeaningSearch({ query, openFile }: { readonly query: string; readonly openFile: (path: string, line?: number) => void }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [hits, setHits] = useState<readonly Hit[] | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = () => void (bridge()?.semantic?.('status') as Promise<Status> | undefined)?.then(setStatus, (e: unknown) => setError(errText(e)));
  useEffect(refresh, []);
  useEffect(() => bridge()?.onSemanticProgress?.((d, t) => setProgress(`Embedding ${d} of ${t} chunks…`)), []);

  useEffect(() => {
    const q = query.trim();
    if (!status?.built || q.length < 3) { setHits(null); return; }
    let live = true;
    const t = window.setTimeout(() => {
      void (bridge()!.semantic!('search', q) as Promise<Hit[] | null>).then((h) => { if (live) setHits(h ?? []); }, (e: unknown) => live && setError(errText(e)));
    }, 300);
    return () => { live = false; window.clearTimeout(t); };
  }, [query, status?.built, status?.model]);

  const build = async (choice: string) => {
    setError(null);
    setProgress('Reading files…');
    try { await bridge()!.semantic!('build', choice); } catch (e) { setError(errText(e)); }
    setProgress(null);
    refresh();
  };

  if (!bridge()?.semantic) return <div className="eng-side-empty">Search by meaning needs the desktop app.</div>;
  if (!status) return <div className="eng-side-empty">Loading…</div>;

  const choices = (
    <div className="eng-sem-build">
      {status.ollama?.map((m) => <button key={m} type="button" className="btn tiny" disabled={Boolean(progress)} onClick={() => void build(`ollama:${m}`)}>{m} (local)</button>)}
      {status.openai ? <button type="button" className="btn tiny" disabled={Boolean(progress)} onClick={() => void build('openai')}>OpenAI (sends code)</button> : null}
      <button type="button" className="btn tiny" disabled={Boolean(progress)} onClick={() => void build('keywords')}>Keywords only</button>
    </div>
  );

  return (
    <div className="eng-sem" data-testid="meaning-search">
      {status.built ? (
        <div className="eng-sem-meta">
          {plural(status.files ?? 0, 'file')} · {label(status.model)}
          <details><summary>Rebuild</summary>{choices}</details>
        </div>
      ) : (
        <div className="eng-side-empty">
          Build an index to search by meaning.
          {!status.ollama?.length ? <> For private search, install an embedding model: <code>ollama pull embeddinggemma</code></> : null}
          {choices}
        </div>
      )}
      {progress ? <div className="eng-sem-meta">{progress}</div> : null}
      {error ? <div className="eng-side-empty">{error}</div> : null}
      {hits && !hits.length ? <div className="eng-side-empty">Nothing close.</div> : null}
      {hits?.map((h) => (
        <button key={`${h.path}:${h.start}`} type="button" className="eng-search-hit eng-sem-hit" onClick={() => openFile(h.path, h.start)}>
          <span className="eng-search-file"><span className="stretch">{h.path}</span><span className="dim">{h.start}–{h.end}</span></span>
          <code>{h.text.split('\n').filter((l) => l.trim()).slice(0, 3).join('\n')}</code>
        </button>
      ))}
    </div>
  );
}

/** Every line in the project that holds these exact words, ignoring case. */
function TextSearch({ query, openFile }: { readonly query: string; readonly openFile: (path: string, line?: number) => void }) {
  const q = query.trim();
  const [found, setFound] = useState<{ readonly q: string; readonly hits: readonly TextHit[]; readonly error?: string } | null>(null);
  useEffect(() => {
    if (q.length < 2) { setFound(null); return; }
    let live = true;
    const t = window.setTimeout(() => {
      bridge()?.findInFiles?.(q).then((hits) => { if (live) setFound({ q, hits }); }, () => { if (live) setFound({ q, hits: [], error: 'Search failed.' }); });
    }, 200);
    return () => { live = false; window.clearTimeout(t); };
  }, [q]);

  if (!bridge()?.findInFiles) return <div className="eng-side-empty">Searching in files needs the desktop app.</div>;
  if (!found) return <div className="eng-side-empty">{q.length < 2 ? 'Type at least two letters.' : 'Searching…'}</div>;
  if (found.error) return <div className="eng-side-empty" role="alert">{found.error}</div>;
  if (!found.hits.length) return <div className="eng-side-empty" role="status">Nothing matches “{found.q}”.</div>;
  return found.hits.map((h) => (
    <button key={`${h.path}:${h.line}`} type="button" className="eng-search-hit eng-sem-hit" onClick={() => openFile(h.path, h.line)}>
      <span className="eng-search-file"><span className="stretch">{h.path}</span><span className="dim">{h.line}</span></span>
      <code>{h.text.slice(0, h.idx).trimStart()}<mark>{h.text.slice(h.idx, h.idx + found.q.length)}</mark>{h.text.slice(h.idx + found.q.length)}</code>
    </button>
  ));
}

/** Search what is inside the project's files: exact words, or by meaning. */
export function FindInFiles({ ctx }: { readonly ctx: V4Ctx }) {
  const [query, setQuery] = useState('');
  const [meaning, setMeaning] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const openFile = (path: string, line?: number) => {
    ctx.modal(null);
    void ctx.openFileIn(ctx.snap.project.repoPath, path, line);
  };
  const Results = meaning ? MeaningSearch : TextSearch;
  return (
    <>
      <h2 className="palette-title">Search in files</h2>
      <div className="palette-search">
        <label className="search-input">
          <Icon name="search" />
          <input ref={input} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={`Search inside the files in ${ctx.snap.project.name}`} aria-label="Search inside files" />
        </label>
        <div className="eng-sem-mode" role="group" aria-label="How to search">
          <button type="button" className={meaning ? '' : 'active'} aria-pressed={!meaning} onClick={() => setMeaning(false)}>Exact words</button>
          <button type="button" className={meaning ? 'active' : ''} aria-pressed={meaning} onClick={() => setMeaning(true)}>By meaning</button>
        </div>
      </div>
      <div className="palette-results" aria-label="Results" role="region"><Results query={query} openFile={openFile} /></div>
    </>
  );
}
