import { useCallback, useEffect, useRef, useState } from 'react';
import type { HooksView, WorkspaceCommand } from '../../../shared/lifecycle-hooks.mjs';
import { islxDesktop } from './desktop';
import { errText, type V4Ctx } from './model';
import { Btn, PanelHead } from './ui';

const countOf = (n: number) => `${n} command${n === 1 ? '' : 's'}`;

/** What to tell the user when a project opens, or '' when its commands are allowed or it has none. */
export function hookNotice({ project, user }: HooksView): string {
  if (user.problem) return `Cannot start a turn: ${user.problem}`;
  if (project.problems.length) return `Cannot use this project's hooks: ${project.problems[0]}`;
  return project.trusted ? '' : `This project has ${countOf(project.count)} of its own, switched off. See Permissions, Agent hooks.`;
}

/** Says so once when a project's own commands are switched off, and again when they change. */
export function useHookNotice(root: string, ready: boolean, toast: V4Ctx['toast']): void {
  const last = useRef('');
  useEffect(() => {
    const hooks = islxDesktop()?.hooks;
    if (!hooks || !ready) return;
    const check = () => void hooks('list').then((view) => {
      const text = hookNotice(view);
      const key = JSON.stringify([view.root, text, view.project.commands.map((c) => c.hash)]);
      if (text && key !== last.current) toast(text);
      last.current = key;
    }, (error: unknown) => toast(`Could not read this project's hooks: ${errText(error)}`, 'error'));
    check();
    window.addEventListener('focus', check); // a pull or an editor may have changed them
    return () => window.removeEventListener('focus', check);
  }, [root, ready, toast]);
}

const Commands = ({ of }: { readonly of: readonly WorkspaceCommand[] }) => (
  <>
    {of.map((c) => (
      <div key={c.hash} className="hook-command">
        <small>{c.name} · {c.source}</small>
        <pre className="ca-snippet">{c.command}</pre>
      </div>
    ))}
  </>
);
const Problem = ({ text }: { readonly text: string }) => <p className="amber-text" role="alert">Cannot use {text}</p>;

export function HooksList({ view: { project, user }, busy, act }: {
  readonly view: HooksView;
  readonly busy: boolean;
  readonly act: (op: 'trust' | 'untrust') => void;
}) {
  const { count, commands, problems, trusted } = project;
  return (
    <>
      <div className="panel" data-testid="project-hooks">
        <PanelHead title="This project's own commands">
          {trusted && count ? <Btn cls="small" disabled={busy} testId="hooks-untrust" onClick={() => act('untrust')}>Switch off</Btn> : null}
          {!trusted && !problems.length ? <Btn cls="small primary" disabled={busy} testId="hooks-trust" onClick={() => act('trust')}>Review and allow</Btn> : null}
        </PanelHead>
        <div className="panel-body">
          {problems.map((text) => <Problem key={text} text={text} />)}
          {count ? (
            <p className="muted">
              {trusted
                ? `${countOf(count)}, allowed. SkimpCode asks again if they change.`
                : `${countOf(count)}, switched off. They came with the project and can run on this computer.`}
            </p>
          ) : problems.length ? null : <p className="muted">This project has no commands of its own.</p>}
          <Commands of={commands} />
        </div>
      </div>
      <div className="panel" data-testid="user-hooks">
        <PanelHead title="Your own hooks" />
        <div className="panel-body">
          {user.problem ? <Problem text={user.problem} /> : null}
          {user.commands.length || user.problem ? null : (
            <p className="muted">None. Commands in ~/.skimpcode/hooks.json run in every project, for example before each message.</p>
          )}
          <Commands of={user.commands} />
        </div>
      </div>
    </>
  );
}

/** Permissions › Agent hooks: what runs in this project besides the agents themselves. */
export function HooksPanel({ ctx }: { readonly ctx: V4Ctx }) {
  const root = ctx.snap.project.repoPath;
  const [view, setView] = useState<HooksView | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const run = useCallback(async (op: 'list' | 'trust' | 'untrust') => {
    const hooks = islxDesktop()?.hooks;
    if (!hooks) return;
    setBusy(true);
    try {
      setView(await hooks(op));
      setError('');
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => { void run('list'); }, [run, root]);
  if (!islxDesktop()?.hooks) return null; // only the desktop app runs hooks
  return (
    <>
      {error ? <p className="amber-text" role="alert">{error}</p> : null}
      {view ? <HooksList view={view} busy={busy} act={(op) => void run(op)} /> : error ? null : <div className="panel empty" role="status">Reading hooks…</div>}
    </>
  );
}
