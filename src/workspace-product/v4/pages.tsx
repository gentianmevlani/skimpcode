import { lazy, Suspense, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  type ConnectedAgentId,
  type FlowPolicyMode,
  type VolitionCommandCheckResult,
  type VolitionRuleCategory,
  type VolitionRuleMode,
} from '../workspaceClient';
import { HooksPanel } from './hooks-panel';
import { POLICY_LABEL, errText, type V4Ctx } from './model';
import { islxDesktop } from './desktop';
import { forgetProject, knownProjects, projectOf, removedProjects } from './projects';
import { Btn, Icon, PanelHead, Tag, ago, clock, downloadText } from './ui';
import { ViewHeader, ViewTabs } from './workspace-views';
import { ApprovalCard } from './work';

const MyBusinessPage = lazy(() => import('./my-business').then((m) => ({ default: m.MyBusinessPage })));

/** Search asks the Workspaces page to open with My Business showing. */
let businessNext = false;
export const requestBusiness = () => { businessNext = true; };

const titleCase = (s: string): string => s.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

/* ---------------- Observatory ---------------- */


export function ConnectedAgentsMatrix({ ctx }: { readonly ctx: V4Ctx }) {
  const { client } = ctx;
  const agentsState = client.getConnectedAgentsState();
  const [inspectedAgent, setInspectedAgent] = useState<ConnectedAgentId | null>(null);

  const bundlePreview = inspectedAgent ? client.getAgentHookBundlePreview(inspectedAgent) : null;
  return (
    <div className="panel ca-panel" data-testid="connected-agents-matrix">
      <div className="ca-head">
        <div>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <strong>Agent hooks</strong>
          </div>
          <p className="muted tiny" style={{ margin: '4px 0 0' }}>
            Hooks make agents outside SkimpCode follow the same rules. These are examples to copy. SkimpCode cannot tell yet whether they are installed.
          </p>
        </div>
      </div>

      <div className="ca-grid">
        {agentsState.channels.map((ch) => {
          const isInspecting = inspectedAgent === ch.id;
          return (
            <div
              key={ch.id}
              className="ca-card is-warn"
              data-testid={`agent-channel-${ch.id}`}
            >
              <div className="row between" style={{ alignItems: 'flex-start' }}>
                <div>
                  <div className="ca-title">{ch.label}</div>
                  <div className="tiny dim">{ch.surface}</div>
                </div>
              </div>

              <p className="ca-note">{ch.note}</p>

              <div className="ca-files">
                {ch.configFiles.slice(0, 2).map((f) => (
                  <code key={f}>{f}</code>
                ))}
              </div>

              <div className="ca-foot">
                <div className="row" style={{ gap: 5 }}>
                  <button
                    type="button"
                    className={`btn small ${isInspecting ? 'active' : ''}`}
                    data-testid={`inspect-agent-${ch.id}`}
                    onClick={() => setInspectedAgent(isInspecting ? null : ch.id)}
                  >
                    {isInspecting ? 'Hide setup' : 'Show setup'}
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {bundlePreview && inspectedAgent ? (
        <div className="ca-drawer" data-testid="agent-hook-preview">
          <div className="row between" style={{ flexWrap: 'wrap', gap: 8 }}>
            <span className="mono tiny">
              <strong>{bundlePreview.configPath}</strong> in Terminal:
            </span>
            <code className="ca-cmd">{bundlePreview.cliCommand}</code>
          </div>
          <pre className="ca-snippet">{bundlePreview.snippet}</pre>
        </div>
      ) : null}

    </div>
  );
}

/* ---------------- Authority (WholeStack Volition Rules + Locked Paths + Dry-Run) ---------------- */

const POLICY_ROWS: readonly { readonly id: FlowPolicyMode; readonly name: string; readonly desc: string }[] = [
  { id: 'flow', name: 'Follow the rules', desc: 'Agents do what the rules below allow, and ask about the rest.' },
  { id: 'strict', name: 'Ask about everything', desc: 'Agents ask before every change, command and outside action.' },
];

const VOLITION_CATEGORIES: readonly { readonly id: 'all' | VolitionRuleCategory; readonly label: string }[] = [
  { id: 'all', label: 'All Rules' },
  { id: 'files', label: 'Files & Code' },
  { id: 'shell', label: 'Shell & Deploy' },
  { id: 'git', label: 'Git & Releases' },
  { id: 'secrets', label: 'Secrets & Network' },
  { id: 'safety', label: 'Safety Systems' },
];

const RULE_MODES: readonly { readonly id: VolitionRuleMode; readonly label: string }[] = [
  { id: 'allow', label: 'Allow' },
  { id: 'ask', label: 'Ask' },
  { id: 'block', label: "Don't Allow" },
];

export function AuthorityPage({ ctx }: { readonly ctx: V4Ctx }) {
  const { snap, client } = ctx;
  const volition = client.getVolitionState();
  const pending = snap.pendingApprovals.length;
  const [section, setSection] = useState<'rules' | 'paths' | 'queue' | 'audit' | 'hooks'>(pending ? 'queue' : 'rules');
  const [cat, setCat] = useState<'all' | VolitionRuleCategory>('all');
  const [newGlob, setNewGlob] = useState('');
  const [dryInput, setDryInput] = useState('');
  const [dryCheck, setDryCheck] = useState<VolitionCommandCheckResult | null>(null);

  const visibleRules = useMemo(
    () => volition.rules.filter((r) => cat === 'all' || r.category === cat),
    [volition.rules, cat],
  );

  const audit = useMemo(
    () =>
      [
        ...volition.audit.map((v) => ({
          key: v.id,
          decision: v.decision,
          resource: v.resource,
          actor: v.actor,
          time: v.time,
        })),
        ...snap.approvalHistory.map((a) => ({
          key: a.approvalId,
          decision: a.status === 'APPROVED' ? 'Approved' : a.status === 'REJECTED' ? 'Denied' : titleCase(a.status.toLowerCase()),
          resource: a.affectedResource ?? a.capabilityKey,
          actor: a.kind === 'REFLEX' ? 'Reflex' : 'Owner',
          time: a.decidedAt ?? a.createdAt,
        })),
        ...snap.rollbackHistory.map((r) => ({
          key: r.rollbackId,
          decision: 'Rolled back',
          resource: r.restoredFiles.map((f) => f.relPath).join(', ') || r.checkpointId,
          actor: 'Owner',
          time: r.rolledBackAt,
        })),
      ].sort((a, b) => (a.time < b.time ? 1 : -1)),
    [volition.audit, snap.approvalHistory, snap.rollbackHistory],
  );

  /** Shows what the app decided. It asks the user before it loosens anything, so "nothing changed" is a normal answer. */
  const change = (work: Promise<boolean>, done: string) => work.then(
    (changed) => {
      if (dryInput.trim()) setDryCheck(client.evaluateVolitionCommand(dryInput));
      ctx.toast(changed ? done : 'The rules were not changed.');
    },
    (e: unknown) => ctx.toast(`The rules were not changed: ${errText(e)}`),
  );

  const setPolicy = (mode: FlowPolicyMode) => {
    if (mode !== snap.flowPolicy) void change(client.setFlowPolicy(mode), mode === 'flow' ? 'Agents now follow the rules.' : 'Agents now ask about everything.');
  };

  const handleAddGlob = async (e: FormEvent) => {
    e.preventDefault();
    if (!newGlob.trim()) return;
    const res = await client.addProtectedGlob(newGlob);
    if (!res.ok) {
      ctx.toast(res.error ?? 'Could not lock path');
      return;
    }
    const added = newGlob.trim();
    setNewGlob('');
    if (dryInput.trim()) setDryCheck(client.evaluateVolitionCommand(dryInput));
    ctx.toast(`Protected “${added}”.`);
  };

  const handleDryRun = (e?: FormEvent, sample?: string) => {
    e?.preventDefault();
    const target = (sample ?? dryInput).trim();
    if (!target) return;
    if (sample !== undefined) setDryInput(sample);
    setDryCheck(client.evaluateVolitionCommand(target));
  };

  return (
    <div className="page authority-page">
      <ViewHeader title="Permissions" project={snap.project.name} actions={
        pending && section !== 'queue' ? <Btn cls="primary" onClick={() => setSection('queue')}>Review approvals ({pending})</Btn> : null
      }>What agents may do in this project, and what waits for you.</ViewHeader>
      <ViewTabs label="Permissions" prefix="authority" current={section} select={setSection} items={[
        ['rules', 'Rules'], ['paths', 'Protected files'], ['queue', pending ? `Approvals (${pending})` : 'Approvals'],
        ['audit', 'History'], ['hooks', 'Agent hooks'],
      ] as const} />
      <div role="tabpanel" aria-label="Permission settings">
        {volition.problem ? <p role="alert">{volition.problem}</p> : null}
        {section === 'rules' && <>
          <div className="vol-postures" role="group" aria-label="How much agents may do alone">
            {POLICY_ROWS.map((p) => (
              <button key={p.id} type="button" aria-pressed={snap.flowPolicy === p.id} onClick={() => setPolicy(p.id)}>
                <b>{p.name}</b><small>{p.desc}</small>
              </button>
            ))}
            <select
              className="v4-csel-native"
              data-testid="flow-mode-select"
              aria-hidden="true"
              tabIndex={-1}
              value={snap.flowPolicy}
              onChange={(e) => setPolicy(e.target.value as FlowPolicyMode)}
            >
              {POLICY_ROWS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="panel vol-panel" data-testid="volition-rules-panel">
            <div className="vol-toolbar">
              <h2>Rules</h2>
              <select className="v4-input" aria-label="Rule category" value={cat}
                onChange={e => setCat(e.target.value as typeof cat)}>
                {VOLITION_CATEGORIES.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
              </select>
            </div>

            <div className="vol-rule-list" role="list">
              {visibleRules.map((row) => (
                <div key={row.action} role="listitem" className={`vol-rule-row ${row.locked ? 'is-locked' : ''}`} data-testid={`volition-row-${row.action}`}>
                  <div className="vol-rule-copy">
                    <div className="vol-rule-title">
                      <strong title={row.action}>{row.label}</strong>
                      {row.locked ? (
                        <Tag tone="accent">
                          <Icon name="lock" /> Locked
                        </Tag>
                      ) : null}
                    </div>
                    <p>{row.description}</p>
                    {row.lockedReason ? <small className="dim">{row.lockedReason}</small> : null}
                  </div>

                  <label className={`permission-choice ${row.mode}`}>
                    <select value={row.mode} aria-label={`Permission for ${row.label}`} disabled={row.locked}
                      onChange={(event) => {
                        const mode = event.target.value as VolitionRuleMode;
                        void change(client.setVolitionRuleMode(row.action, mode), `${row.label} → ${RULE_MODES.find((m) => m.id === mode)!.label}`);
                      }}>
                      {RULE_MODES.map(mode => <option key={mode.id} value={mode.id}>{mode.label}</option>)}
                    </select>
                  </label>
                </div>
              ))}
            </div>
          </div>

          <details className="view-more">
            <summary>Change every rule at once</summary>
            <div className="view-actions">
              <Btn
                icon="check"
                testId="volition-allow-all-btn"
                disabled={volition.rules.every((r) => r.locked || r.mode === 'allow')}
                onClick={() => void change(client.allowAllRules(), 'Every rule is set to Allow, except the locked one.')}
              >
                Allow all
              </Btn>
              <Btn
                icon="reset"
                testId="volition-reset-btn"
                onClick={() => void change(client.resetVolitionRules(), 'Rules and protected files are back to their defaults.')}
              >
                Reset defaults
              </Btn>
            </div>
          </details>
        </>}
        {section === 'paths' && (
          <div className="panel" data-testid="volition-locked-paths">
            <PanelHead title="Protected files"><span /></PanelHead>
            <div className="panel-body">
              <p className="muted smalltext" style={{ marginTop: 0 }}>
                Agents must ask you before they change or delete any of these.
              </p>
              <form className="vol-lock-form" onSubmit={(e) => void handleAddGlob(e)}>
                <input
                  type="text"
                  className="mono"
                  value={newGlob}
                  onChange={(e) => setNewGlob(e.target.value)}
                  placeholder="A file or folder, for example src/payments/**"
                  aria-label="File or folder to protect"
                  data-testid="lock-path-input"
                />
                <button type="submit" className="btn small primary" disabled={!newGlob.trim()} data-testid="lock-path-btn">
                  <Icon name="lock" /> Protect
                </button>
              </form>
              <div className="vol-glob-list">
                {snap.protectedGlobs.length === 0 ? <span className="tiny dim">Nothing is protected yet.</span> : null}
                {snap.protectedGlobs.map((g) => (
                  <span key={g} className="vol-glob-chip mono">
                    <Icon name="lock" />
                    <span>{g}</span>
                    <button
                      type="button"
                      aria-label={`Unlock ${g}`}
                      title={`Unlock ${g}`}
                      onClick={() => void change(client.removeProtectedGlob(g), `“${g}” is no longer protected.`)}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>

              <div className="divider" />

              <span className="field-label">Try a command to see what the rules would say</span>
              <form className="vol-lock-form" onSubmit={(e) => handleDryRun(e)} data-testid="volition-dryrun">
                <input
                  type="text"
                  className="mono"
                  value={dryInput}
                  onChange={(e) => setDryInput(e.target.value)}
                  placeholder="For example git push --force origin main"
                  aria-label="Command to try"
                  data-testid="volition-test-input"
                />
                <button type="submit" className="btn small" disabled={!dryInput.trim()} data-testid="volition-test-btn">
                  Try it
                </button>
              </form>
              <div className="vol-samples">
                {['pnpm test', 'git push origin main', 'git push --force', 'cat .env.production', 'rm .env.production'].map((s) => (
                  <button key={s} type="button" className="vol-sample-chip mono" onClick={() => handleDryRun(undefined, s)}>
                    {s}
                  </button>
                ))}
              </div>
              {dryCheck ? (
                <div className={`vol-dry-result is-${dryCheck.verdict}`} data-testid="volition-test-result">
                  <div className="row between">
                    <strong>
                      {dryCheck.verdict === 'allow' ? 'Allowed' : dryCheck.verdict === 'ask' ? 'Asks you first' : 'Not allowed'}
                    </strong>
                    <code className="mono tiny">{dryCheck.matchedAction}</code>
                  </div>
                  <p>{dryCheck.summary}</p>
                </div>
              ) : null}
            </div>
          </div>

        )}
        {section === 'queue' && (
          <div className="panel">
            <PanelHead title="Waiting for you"><span /></PanelHead>
            {snap.pendingApprovals.length === 0 ? (
              <div className="empty">No actions are waiting for approval.</div>
            ) : (
              snap.pendingApprovals.map((a) => <ApprovalCard key={a.approvalId} ctx={ctx} approvalId={a.approvalId} />)
            )}
          </div>
        )}
        {section === 'hooks' && <>
          <HooksPanel ctx={ctx} />
          <ConnectedAgentsMatrix ctx={ctx} />
        </>}
        {section === 'audit' && <>
          <div className="view-actions">
            <Btn
              icon="download"
              onClick={() =>
                downloadText(
                  `islx-volition-audit-${snap.project.name}.json`,
                  JSON.stringify(
                    {
                      flowPolicy: snap.flowPolicy,
                      volitionRules: volition.rules,
                      protectedGlobs: snap.protectedGlobs,
                      audit,
                    },
                    null,
                    2,
                  ),
                )
              }
            >
              Export audit
            </Btn>
          </div>
          <div className="panel table-wrap">
            {audit.length === 0 ? (
              <div className="empty">No decisions recorded yet.</div>
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Decision</th>
                    <th>What</th>
                    <th>Who</th>
                    <th>Time</th>
                  </tr>
                </thead>
                <tbody>
                  {audit.slice(0, 40).map((a) => (
                    <tr key={a.key}>
                      <td>
                        <Tag
                          tone={
                            /Allow|Approved/i.test(a.decision)
                              ? 'green'
                              : /Block|Don't Allow|Denied/i.test(a.decision)
                                ? 'accent'
                                : 'amber'
                          }
                        >
                          {a.decision}
                        </Tag>
                      </td>
                      <td className="mono">{a.resource}</td>
                      <td>{a.actor}</td>
                      <td className="dim">
                        {clock(a.time)} · {ago(a.time)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>}
      </div>
    </div>
  );
}

/* ---------------- Workspaces ---------------- */

/** Kept while the app is open: coming back from a project shows the same search. */
let lastFilter = '';

export function WorkspacesPage({ ctx }: { readonly ctx: V4Ctx }) {
  const { snap, client } = ctx;
  const root = snap.project.repoPath;
  const [filter, setFilter] = useState(lastFilter);
  useEffect(() => { lastFilter = filter; }, [filter]);
  /** Projects whose folder was not there when opened. */
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set());
  const [forgotten, setForgotten] = useState(0);
  const [business, setBusiness] = useState(() => { const next = businessNext; businessNext = false; return next; });
  const nameOf = (p: string) => (p === root ? snap.project.name : p.split(/[\\/]/).filter(Boolean).pop() ?? p);
  const projects = useMemo(() => {
    const known = knownProjects();
    const byPath = new Map(known.map((p) => [p.repoPath, p]));
    const removed = removedProjects();
    const paths = [root, ...known.map((p) => p.repoPath), ...snap.conversations.map((c) => projectOf(c, root))].filter((p) => p && p !== '/' && (p === root || !removed.has(p)));
    return [...new Set(paths)].map((p) => {
      const threads = snap.conversations
        .filter((c) => projectOf(c, root) === p && !c.archivedAt)
        .sort((a, b) => (b.updatedAt > a.updatedAt ? 1 : b.updatedAt < a.updatedAt ? -1 : 0));
      const last = [threads[0]?.updatedAt, byPath.get(p)?.lastOpened].filter(Boolean).sort().pop() ?? '';
      return { repoPath: p, branch: p === root ? snap.project.branch : byPath.get(p)?.branch ?? '', threads, last };
    }).sort((a, b) => (a.repoPath === root ? -1 : b.repoPath === root ? 1 : a.last < b.last ? 1 : -1));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snap.conversations, root, snap.project.branch, forgotten]);
  const open = (p: string) => ctx.openProject(p, () => setMissing((was) => new Set(was).add(p)));
  const forget = (p: string) => { forgetProject(p); setForgotten((n) => n + 1); };
  const locate = async (p: string) => {
    const found = await islxDesktop()?.pickFolder(p.slice(0, p.lastIndexOf('/')) || '/');
    if (found && await ctx.openProject(found)) forget(p);
  };
  const term = filter.trim().toLowerCase();
  const visible = term
    ? projects.filter(({ repoPath, branch }) => [nameOf(repoPath), repoPath, branch].some((s) => s.toLowerCase().includes(term)))
    : projects;
  const openThread = async (p: string, conversationId: string) => {
    try {
      if (p !== root && !await open(p)) return;
      await client.switchConversation(conversationId);
      ctx.go('work');
    } catch (err) {
      ctx.toast(errText(err));
    }
  };

  if (business) {
    return (
      <div className="page workspaces-page ws-list-page ws-business">
        <ViewHeader title="My Business" actions={
          <Btn icon="folder" onClick={() => setBusiness(false)} testId="ws-back-projects">All projects</Btn>
        }>Customers, jobs and money in one place. Records stay on this Mac.</ViewHeader>
        <Suspense fallback={<p className="muted">Opening your business…</p>}>
          <MyBusinessPage inPanel />
        </Suspense>
      </div>
    );
  }

  return (
    <div className="page workspaces-page ws-list-page">
      <ViewHeader title="Projects" actions={<>
        <Btn icon="folder" onClick={() => ctx.modal({ kind: 'new-workspace', source: 'local' })}>Open folder</Btn>
        <Btn icon="plus" cls="primary" onClick={() => ctx.modal({ kind: 'new-workspace' })} testId="new-workspace-btn">
          New workspace
        </Btn>
      </>}>Your project folders and their latest conversations.</ViewHeader>
      {projects.length > 4 || filter ? (
        <label className="search-input project-filter">
          <Icon name="search" />
          <input type="search" aria-label="Find projects" placeholder="Find by name, path or branch"
            value={filter} onChange={(e) => setFilter(e.target.value)} />
        </label>
      ) : null}
      {!visible.length && (
        <div className="empty" role="status">
          {term ? `No projects match “${filter.trim()}”.` : 'Open a folder or create a workspace to get started.'}
          {term && <button type="button" className="btn" onClick={() => setFilter('')}>Clear search</button>}
        </div>
      )}
      <ul className="ws-grid" role="list">
        {visible.map((w) => {
          const current = w.repoPath === root;
          const openIt = () => (current ? ctx.go('work') : void open(w.repoPath).then((opened) => { if (opened) ctx.go('work'); }, (err: unknown) => ctx.toast(errText(err))));
          return (
            <li key={w.repoPath} className={`ws-card ${current ? 'current' : ''}`} data-testid="workspace-card">
              <button type="button" className="ws-card-main" title={w.repoPath} onClick={openIt}>
                <span className="ws-card-top">
                  <span className="ws-card-ico"><Icon name="folder" /></span>
                  {current ? <span className="ws-current">Open</span> : null}
                  <span className="ws-when">{w.last ? (ago(w.last) === 'now' ? 'just now' : `${ago(w.last)} ago`) : ''}</span>
                </span>
                <span className="ws-name">{nameOf(w.repoPath)}</span>
                {w.repoPath !== '.' ? <span className="ws-path mono"><bdi dir="ltr">{w.repoPath.replace(/^\/Users\/[^/]+/, '~')}</bdi></span> : null}
                <span className="ws-meta">
                  {w.branch ? <span className="ws-branch" title={w.branch}><Icon name="git" /> {w.branch}</span> : null}
                  <span className="ws-count">{w.threads.length} {w.threads.length === 1 ? 'conversation' : 'conversations'}</span>
                </span>
              </button>
              {missing.has(w.repoPath) ? (
                <div className="ws-missing" role="alert">
                  <p>This folder is not there. It may have been moved or renamed. Nothing was deleted.</p>
                  <Btn cls="small" icon="folder" onClick={() => void locate(w.repoPath).catch((err: unknown) => ctx.toast(errText(err), 'error'))}>Locate folder…</Btn>
                  <Btn cls="small" onClick={() => forget(w.repoPath)}>Remove from list</Btn>
                </div>
              ) : w.threads.length ? (
                <ul className="ws-threads" role="list">
                  {w.threads.slice(0, 2).map((c) => (
                    <li key={c.conversationId}>
                      <button type="button" className="ws-thread" onClick={() => void openThread(w.repoPath, c.conversationId)}>
                        <Icon name="work" />
                        <span className="ws-thread-title">{c.title || 'Untitled conversation'}</span>
                        <span className="ws-when">{ago(c.updatedAt)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="ws-empty">No conversations yet.</p>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
