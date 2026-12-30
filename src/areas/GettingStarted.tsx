import type { Nav, PageId } from '../App';
import { useGuide } from '../guide';
import { useEngine } from '../ui';

interface Step { title: string; why: string; done: boolean; page: PageId; cta: string }

/** First-run path, computed from real engine state. Each step links to the page that completes it. */
export function GettingStarted({ nav, observed }: { nav: Nav; observed: boolean }) {
  const { on } = useGuide();
  const state = useEngine<{ scope: unknown | null }>('state');
  const scans = useEngine<unknown[]>('scan.history');
  const tx = useEngine<{ records: unknown[] }>('tx.list');
  const shadow = useEngine<unknown[]>('shadow.list');
  const steps: Step[] = [
    { title: 'Approve a folder', why: 'Tell Jargonaut which folder it may read, and mark anything it must never touch.', done: !!state.data?.scope, page: 'care', cta: 'Open Scope & storage' },
    { title: 'Run a read-only scan', why: 'Count files, worktrees and caches. Reading only: nothing is changed.', done: (scans.data?.length ?? 0) > 0, page: 'care', cta: 'Open Scope & storage' },
    { title: 'Observe your computer', why: 'Find agent sessions, worktrees and storage so the briefing can suggest work.', done: observed, page: 'inventory', cta: 'Open Computer' },
    { title: 'Try a staged operation', why: 'Organize one file safely: private copy, check, your approval, then publish. You can roll back.', done: (tx.data?.records.length ?? 0) > 0, page: 'shadow', cta: 'Open Staged operations' },
    { title: 'Let an agent work in a shadow clone', why: 'Claude Code edits a private copy; you review what it changed before anything reaches your project.', done: (shadow.data?.length ?? 0) > 0, page: 'agentShadow', cta: 'Open Agent shadow' },
  ];
  const done = steps.filter(s => s.done).length;
  if (!on || state.loading) return null;
  const next = steps.findIndex(s => !s.done);
  const r = 22, c = 2 * Math.PI * r;
  return (
    <section className="plate onboard" aria-label="Getting started">
      <div className="onboard__head">
        <svg viewBox="0 0 56 56" width="56" height="56" aria-hidden="true">
          <circle cx="28" cy="28" r={r} className="onboard__track" />
          <circle cx="28" cy="28" r={r} className="onboard__ring" strokeDasharray={`${(done / steps.length) * c} ${c}`} transform="rotate(-90 28 28)" />
          <text x="28" y="32" textAnchor="middle" className="onboard__count">{done}/{steps.length}</text>
        </svg>
        <div>
          <h2>{done === steps.length ? 'You have tried every part of Jargonaut' : 'Getting started'}</h2>
          <p className="plate__sub" style={{ margin: 0 }}>{done === steps.length ? 'Turn the guide off from the top bar whenever you like.' : 'Five short steps, in order. Each one is safe to try: nothing changes without your approval.'}</p>
        </div>
      </div>
      <ol className="onboard__steps">
        {steps.map((s, i) => (
          <li key={s.title} className="onboard__step" data-state={s.done ? 'done' : i === next ? 'next' : 'todo'}>
            <span className="onboard__mark" aria-hidden="true">{s.done ? '✓' : i + 1}</span>
            <div className="onboard__text"><strong>{s.title}</strong><span>{s.why}</span></div>
            {!s.done && i === next ? <button className="btn btn--primary btn--small" onClick={() => nav.go(s.page)} title={s.cta}>Start this step</button>
              : <span className="onboard__status">{s.done ? 'Done' : 'Later'}</span>}
          </li>
        ))}
      </ol>
    </section>
  );
}
