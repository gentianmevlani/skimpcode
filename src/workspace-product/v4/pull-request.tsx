import { useCallback, useEffect, useState } from 'react';
import { errText, type V4Ctx } from './model';
import { ModalHead } from './workspace-views';

interface PrCheck { readonly name: string; readonly state: 'pass' | 'fail' | 'pending' | 'skipped'; readonly url: string | null }
interface PrStatus {
  readonly branch: string;
  readonly defaultBranch: string;
  readonly uncommitted: number;
  readonly hasRemote: boolean;
  readonly gh: boolean;
  readonly pr: null | {
    readonly number: number; readonly url: string; readonly title: string; readonly state: string;
    readonly isDraft: boolean; readonly reviewDecision: string; readonly checks: readonly PrCheck[];
  };
}

const pr = () => window.islx?.pr;
const DECISION: Record<string, string> = { APPROVED: 'Approved', CHANGES_REQUESTED: 'Changes requested', REVIEW_REQUIRED: 'Review required' };

/** The open project's pull request: open one from this branch, watch its checks, and have the agent review it. */
export function PullRequestPanel({ ctx }: { readonly ctx: V4Ctx }) {
  const [status, setStatus] = useState<PrStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [draft, setDraft] = useState(false);
  const [busy, setBusy] = useState<'' | 'create' | 'review' | 'post' | 'refresh'>('');
  const [review, setReview] = useState<{ text: string; pr: number | null } | null>(null);

  const refresh = useCallback(async () => {
    const api = pr();
    if (!api) { setError('Pull requests need the SkimpCode desktop app.'); return; }
    setBusy('refresh');
    try {
      const s = await api('status') as PrStatus;
      setStatus(s);
      setError(null);
      if (!s.pr && s.hasRemote) {
        const d = await api('draft') as { title: string; body: string };
        setTitle(t => t || d.title);
        setBody(b => b || d.body);
      }
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy('');
    }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  const create = async () => {
    setBusy('create');
    try {
      const out = await pr()!('create', { title, body, draft }) as { url: string } | null;
      if (out?.url) ctx.toast('Pull request opened.');
      await refresh();
    } catch (err) {
      ctx.toast(`Not opened: ${errText(err)}`);
    } finally {
      setBusy('');
    }
  };
  const runReview = async (lane: 'claude' | 'codex') => {
    setBusy('review');
    setReview(null);
    try {
      setReview(await pr()!('review', { lane }) as { text: string; pr: number | null });
    } catch (err) {
      ctx.toast(`Review failed: ${errText(err)}`);
    } finally {
      setBusy('');
    }
  };
  const post = async () => {
    if (!review?.pr) return;
    setBusy('post');
    try {
      if (await pr()!('post', { number: review.pr, body: review.text })) ctx.toast(`Review posted on #${review.pr}.`);
    } catch (err) {
      ctx.toast(`Not posted: ${errText(err)}`);
    } finally {
      setBusy('');
    }
  };
  const fixChecks = (failed: readonly PrCheck[]) => {
    ctx.draft(`These CI checks fail on the pull request:\n${failed.map(c => `- ${c.name}${c.url ? ` (${c.url})` : ''}`).join('\n')}\n\nFind out why from the logs (gh run view --log-failed) and fix them.`);
    ctx.modal(null);
  };
  const fixReview = () => {
    if (!review) return;
    ctx.draft(`Fix these review findings:\n\n${review.text}`);
    ctx.modal(null);
  };

  const p = status?.pr ?? null;
  const failed = p?.checks.filter(c => c.state === 'fail') ?? [];
  return (
    <div className="v4-pr" data-testid="pull-request-panel">
      <ModalHead title="Pull request" close={() => ctx.modal(null)}>
        {status ? <>{status.branch} → {status.defaultBranch}{status.uncommitted ? ` · ${status.uncommitted} uncommitted` : ''}</> : null}
      </ModalHead>
      {error ? <p className="v4-pr-error">{error}</p> : null}
      {status && !status.gh ? <p className="v4-pr-error">Install the GitHub CLI (<code>brew install gh</code>) and run <code>gh auth login</code>.</p> : null}
      {status && status.gh && !status.hasRemote ? <p className="v4-pr-error">This project has no GitHub remote (origin).</p> : null}
      {!status && !error ? <p className="muted">Reading the branch…</p> : null}

      {status && status.hasRemote && !p ? (
        <form className="v4-pr-form" onSubmit={(e) => { e.preventDefault(); void create(); }}>
          <label className="form-field">
            <span>Title</span>
            <input value={title} onChange={e => setTitle(e.target.value)} maxLength={200} data-testid="pr-title" />
          </label>
          <label className="form-field">
            <span>Description</span>
            <textarea value={body} onChange={e => setBody(e.target.value)} rows={8} data-testid="pr-body" />
          </label>
          <div className="row v4-pr-actions">
            <label className="v4-pr-check"><input type="checkbox" checked={draft} onChange={e => setDraft(e.target.checked)} /> Draft</label>
            <button type="submit" className="btn primary" disabled={!title.trim() || Boolean(busy)} data-testid="pr-create">
              {busy === 'create' ? 'Opening…' : 'Open pull request…'}
            </button>
          </div>
        </form>
      ) : null}

      {p ? (
        <div className="v4-pr-open">
          <a className="v4-pr-title" href={p.url} target="_blank" rel="noreferrer">#{p.number} {p.title}</a>
          <div className="v4-pr-tags">
            <span className="tag">{p.isDraft ? 'Draft' : p.state.toLowerCase()}</span>
            {DECISION[p.reviewDecision] ? <span className={`tag ${p.reviewDecision === 'APPROVED' ? 'green' : ''}`}>{DECISION[p.reviewDecision]}</span> : null}
          </div>
          <div className="v4-pr-checks" data-testid="pr-checks">
            {p.checks.length ? p.checks.map(c => (
              <div key={`${c.name}-${c.url}`} className={`v4-pr-check-row is-${c.state}`}>
                <span className="v4-pr-dot" aria-hidden="true" />
                {c.url ? <a href={c.url} target="_blank" rel="noreferrer">{c.name}</a> : <span>{c.name}</span>}
                <span className="muted">{c.state}</span>
              </div>
            )) : <p className="muted">No checks reported yet.</p>}
          </div>
          <div className="row v4-pr-actions">
            <button type="button" className="btn small" disabled={Boolean(busy)} onClick={() => void refresh()}>{busy === 'refresh' ? 'Refreshing…' : 'Refresh'}</button>
            {failed.length ? <button type="button" className="btn small" onClick={() => fixChecks(failed)}>Fix failing checks</button> : null}
          </div>
        </div>
      ) : null}

      {status?.hasRemote ? (
        <div className="v4-pr-review">
          <div className="row v4-pr-actions">
            <span className="muted">Review the {p ? 'PR' : 'branch'} diff on your plan:</span>
            <button type="button" className="btn small" disabled={Boolean(busy)} onClick={() => void runReview('claude')} data-testid="pr-review-claude">Claude</button>
            <button type="button" className="btn small" disabled={Boolean(busy)} onClick={() => void runReview('codex')}>Codex</button>
          </div>
          {busy === 'review' ? <p className="muted">Reviewing the diff…</p> : null}
          {review ? (
            <>
              <pre className="v4-pr-review-text" data-testid="pr-review-text">{review.text}</pre>
              <div className="row v4-pr-actions">
                <button type="button" className="btn small" onClick={fixReview}>Fix these</button>
                {review.pr ? <button type="button" className="btn small primary" disabled={Boolean(busy)} onClick={() => void post()}>{busy === 'post' ? 'Posting…' : `Post on #${review.pr}…`}</button> : null}
              </div>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
