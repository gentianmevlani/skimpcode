import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { functionRepairScope, type CombinationReview, type ConversationTurn, type DirectCapabilityRunResult,
  type FunctionRepairReview, type FunctionReuseReview, type FunctionReview, type FunctionSuggestions, type SavedFunction } from '../workspaceClient';
import { legacySymbolPrefix } from '../../../packages/workspace-host/src/function-calls.mjs';
import { insightsFrom } from './home/usage-insights';
import { errText, type V4Ctx } from './model';
import { Icon, Tag } from './ui';
import { compactTokens } from './usage-meter';

type Action = (label: string, fn: () => Promise<void>) => Promise<void>;
type Edit = FunctionSuggestions['edits'][number];
type Library = FunctionSuggestions & { items: readonly SavedFunction[]; suggestionsError?: string };
export type SavedTarget = { scope: string; selection: string };

// Remount the panel even if a project was reopened at the same path. Learned
// proposals belong to this particular conversation and workspace session.
function scope({ project, activeConversationId, conversations, streamEpoch }: V4Ctx['snap']) {
  const chat = conversations.find((c) => c.conversationId === activeConversationId);
  return JSON.stringify([project.repoPath, project.projectId, project.openedAt, streamEpoch,
    activeConversationId, chat?.sessionId, chat?.archivedAt]);
}

function hasSuggestion(list: FunctionSuggestions, selection: string) {
  return list.edits.some((e) => 'edit:' + e.path === selection) ||
    list.combinations.some((c) => 'pair:' + c.proposalId === selection);
}

/** A transcript hint has no approval authority. Recheck the live host on click. */
export function SavedReviewLink({ ctx, turn }: { ctx: V4Ctx; turn: ConversationTurn }) {
  const { client, snap } = ctx;
  const workspace = scope(snap);
  const selection = (turn.functionSuggestion === 'edit' ? 'edit:' : 'pair:') + turn.functionSuggestionRef;
  const active = snap.capabilities.filter((c) => c.capabilityId.startsWith('workspace.')).map((c) => c.key);
  const key = JSON.stringify([workspace, selection, turn.turnId, active]);
  const [visible, setVisible] = useState('');
  const [checking, setChecking] = useState(false);
  const current = useRef('');
  useEffect(() => {
    let mounted = true;
    current.current = key;
    setChecking(false);
    void client.listFunctionSuggestions().then((list) => {
      if (mounted) setVisible(hasSuggestion(list, selection) ? key : '');
    }, () => { if (mounted) setVisible(''); });
    return () => { mounted = false; current.current = ''; };
  }, [client, key, selection]);

  if (visible !== key) return null;
  const open = async () => {
    setChecking(true);
    try {
      const list = await client.listFunctionSuggestions();
      if (current.current !== key) return;
      if (scope(client.getSnapshot()) !== workspace || !hasSuggestion(list, selection)) {
        setVisible('');
        return;
      }
      ctx.modal({ kind: 'abilities', saved: { scope: workspace, selection } });
    } catch {
      if (current.current === key) setVisible('');
    } finally {
      if (current.current === key) setChecking(false);
    }
  };
  return <button type="button" className="v4-link" disabled={checking} onClick={open}>Review in Saved</button>;
}

function recentUse(item: SavedFunction | undefined, now: number) {
  return item?.active && item.expiresAtMs > now ? item.recentUse : undefined;
}

async function loadLibrary(client: V4Ctx['client']): Promise<Library> {
  // The saved list has separate evidence and can still be used when discovery
  // fails. Discard any old suggestions instead of keeping stale controls.
  const [items, suggestions] = await Promise.all([
    client.listSavedFunctions(),
    client.listFunctionSuggestions().catch(() => ({
      edits: [], combinations: [], suggestionsError: 'Suggestions are unavailable. Reopen Saved to check again.',
    })),
  ]);
  // Order only this panel. Other consumers still see the host's admission
  // order, and an explicit selection always wins over history.
  const now = Date.now();
  const rank = (item: SavedFunction) => recentUse(item, now)?.rank ?? Number.MAX_SAFE_INTEGER;
  return { items: [...items].sort((a, b) => rank(a) - rank(b)), ...suggestions };
}

/** Preserve integer text until submission so a rounded or empty number never reaches the resolver. */
export function IntegerRun({ ctx, capabilityId, params, disabled, action, onRun }: {
  ctx: V4Ctx;
  capabilityId: string;
  params: readonly string[];
  disabled: boolean;
  action: Action;
  onRun?: () => Promise<void>;
}) {
  const [result, setResult] = useState<DirectCapabilityRunResult | null>(null);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setResult(null);
    const fields = new FormData(event.currentTarget);
    void action('Running', async () => {
      const inputs = Object.fromEntries(params.map((name) => {
        const raw = String(fields.get(name) ?? '').trim();
        if (!/^-?\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
          throw new Error(`Enter a safe integer for ${name}.`);
        }
        return [name, Number(raw)];
      }));
      const run = await ctx.client.invokeCapabilityDirect(capabilityId, inputs);
      if (!run.ok || !run.receiptId || !run.receiptHash) {
        const error = (run.output as { error?: string } | null)?.error;
        throw new Error(error || 'The host could not verify this run.');
      }
      setResult(run);
      await onRun?.();
    });
  };
  return (
    <form className="ab-function" onSubmit={submit} autoComplete="off" onInput={() => setResult(null)}>
      {params.map((name) => (
        <label key={name}>
          {name}
          <input className="v4-input mono" name={name} required placeholder="Integer" disabled={disabled} />
        </label>
      ))}
      <button className="btn primary" type="submit" disabled={disabled}><Icon name="play" /> Test run</button>
      {result && (
        <div role="status">
          <Tag tone="green">Verified run</Tag> <span className="tiny muted">{result.latencyMs} ms · 0 model tokens</span>
          <pre className="mono">{JSON.stringify(result.output, null, 2)}</pre>
          <details>
            <summary>Receipt</summary>
            <dl className="ab-facts">
              <dt>ID</dt><dd className="mono">{result.receiptId}</dd>
              <dt>Hash</dt><dd className="mono">{result.receiptHash}</dd>
            </dl>
          </details>
        </div>
      )}
    </form>
  );
}

// Names and order come from the host's review or saved records. Displaying a
// template does not authorize execution. The host checks again on every call.
function LocalCall({ entry, items }: {
  entry: FunctionReview | CombinationReview | SavedFunction;
  items: readonly SavedFunction[];
}) {
  const now = Date.now();
  const reviewing = 'reviewHash' in entry;
  const parts = 'parts' in entry ? entry.parts : undefined;
  const sources = parts
    ? parts.map((id) => items.find((item) => item.capabilityId === id))
    : ['params' in entry ? entry : undefined];
  const params = 'params' in entry ? entry.params : ['x'];
  const identifier = /^[A-Za-z_]\w*$/;
  if (!params.length || params.length > (parts ? 1 : 8) || new Set(params).size !== params.length ||
      params.some((name) => !identifier.test(name) || ['__proto__', 'constructor', 'prototype'].includes(name))) {
    return null;
  }
  let template = params.map((name) => '<' + name + '>').join(', ');
  let missingName = false;
  let ambiguous = parts && items.some((item) => item.capabilityId !== entry.capabilityId && item.expiresAtMs > now &&
    item.parts?.[0] === parts[0] && item.parts[1] === parts[1]);
  let inactive = 'active' in entry && (!entry.active || entry.expiresAtMs <= now);
  for (const source of sources) {
    if (!source) return <p className="ab-summary">A saved step is missing. This chat shortcut is unavailable.</p>;
    inactive ||= 'active' in source && (!source.active || source.expiresAtMs <= now);
    if (parts && source.params.length !== 1) return null;
    if (!source.path || !source.symbol || !identifier.test(source.symbol)) {
      missingName = true;
      continue;
    }
    const prefix = source.symbol.toLowerCase().slice(0, 36);
    ambiguous ||= items.some((item) => item.capabilityId !== source.capabilityId && item.expiresAtMs > now &&
      (item.symbol === source.symbol || (!item.symbol && legacySymbolPrefix(item.capabilityId) === prefix)));
    template = source.symbol + '(' + template + ')';
  }
  if (inactive) return <p className="ab-summary">This function needs verification before use in chat.</p>;

  // The signed title can still be unique when a source name is missing or shared.
  const byName = !missingName && !ambiguous;
  const byTitle = !items.some((item) => item.capabilityId !== entry.capabilityId && item.expiresAtMs > now &&
    item.title.toLowerCase() === entry.title.toLowerCase());
  const values = params.length === 1 ? '<' + params[0] + '>' : params.map((name) => name + '=<' + name + '>').join(' and ');
  return (
    <div className="ab-summary">
      {(byName || byTitle) && <>
        <dl className="ab-facts">
          {byName && <>
            <dt>{reviewing ? 'Chat after saving' : 'Use in chat'}</dt>
            <dd><code>/local {template}</code></dd>
          </>}
          {byTitle && <>
            <dt>{reviewing ? 'Ask after saving' : 'Ask by title'}</dt>
            <dd><code>What is {entry.title} for {values}?</code></dd>
          </>}
        </dl>
        Replace each placeholder with an integer.
        {byName && <> <code>/local</code> keeps the request on this device even if the check fails.</>}
      </>}
      {missingName ? <p>No source name is available for a function call.</p> : ambiguous &&
        <p><code>{template}</code> matches more than one function.</p>}
      {!byTitle && <p>More than one saved function has this title. Select the exact saved entry instead.</p>}
    </div>
  );
}

function Review({ ctx, disabled, action, saved, edit, items }: {
  ctx: V4Ctx; disabled: boolean; action: Action; saved: (id: string) => Promise<void>;
  edit?: Edit;
  items: readonly SavedFunction[];
}) {
  const [title, setTitle] = useState(edit?.title ?? '');
  const [path, setPath] = useState(edit?.path ?? '');
  const [review, setReview] = useState<FunctionReview | null>(null);
  if (!review) {
    return (
      <form className="ab-function" autoComplete="off" onSubmit={(event) => {
        event.preventDefault();
        void action('Checking contract', async () => setReview(await ctx.client.reviewFunction(path.trim(), title.trim())));
      }}>
        <h3>{edit ? 'Review an edited function' : 'Save a local function'}</h3>
        {edit && edit.path === path ? (
          <p>A recent edit passed checks against <code>{edit.contractPath}</code>. Review the current source and contract before saving.</p>
        ) : (
          <p>Choose a JS or TS file with one integer function, an ISLX contract and at least two distinct independent examples.</p>
        )}
        <label>Title
          <input className="v4-input" required minLength={3} maxLength={90} disabled={disabled} value={title} placeholder="Double cents" onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label>Source file in this project
          <input className="v4-input mono" required maxLength={320} disabled={disabled} value={path} placeholder="src/cents.ts" onChange={(e) => setPath(e.target.value)} />
        </label>
        {!edit && <p>For example, pair <code>src/cents.ts</code> with <code>src/cents.islx.json</code> or <code>src/cents.contract.json</code>.</p>}
        <button className="btn primary" disabled={disabled || !title.trim() || !path.trim()}>Review function</button>
      </form>
    );
  }
  const openFile = (file: string) => (
    <button type="button" className="mono" disabled={disabled} onClick={() => {
      void action('Opening file', async () => {
        await ctx.openFileIn(ctx.snap.project.repoPath, file);
        ctx.modal(null);
      });
    }}>{file}</button>
  );
  return (
    <div className="ab-function">
      <h3>{review.title}</h3>
      <dl className="ab-facts">
        <dt>Source</dt><dd>{openFile(review.path)}</dd>
        <dt>Contract</dt><dd>{openFile(review.contractPath)}</dd>
        <dt>Inputs</dt><dd className="mono">{review.params.join(', ')}</dd>
        <dt>Returns</dt><dd className="mono">{review.expression}</dd>
        <dt>Requires</dt><dd className="mono">{review.preconditions.join('\n')}</dd>
        <dt>Ensures</dt><dd className="mono">{review.postconditions.join('\n')}</dd>
      </dl>
      <LocalCall entry={review} items={items} />
      <details open>
        <summary>Independent examples ({review.examples.length})</summary>
        <ol className="mono">
          {review.examples.map(({ args, expected }, i) => (
            <li key={i}>{review.params.map((name, j) => name + '=' + args[j]).join(', ')} → {expected}</li>
          ))}
        </ol>
      </details>
      <p>Saving allows local reuse in this project for inputs covered by the contract. Only save examples you can keep in the local ledger.</p>
      <div className="ab-actions">
        <button type="button" className="btn primary" disabled={disabled} onClick={() => void action('Saving', async () => {
          await ctx.client.saveFunction(review);
          await saved(review.capabilityId);
        })}>Save function</button>
        <button type="button" className="btn" disabled={disabled} onClick={() => setReview(null)}>Back</button>
      </div>
    </div>
  );
}

function Steps({ parts, items }: { parts: readonly string[]; items: readonly SavedFunction[] }) {
  return (
    <ol className="ab-parts" aria-label="Functions in execution order">
      {parts.map((id) => (
        <li key={id}>
          <b>{items.find((item) => item.capabilityId === id)?.title ?? 'Unavailable function'}</b>
          <code>{id}</code>
        </li>
      ))}
    </ol>
  );
}

function Combination({ review, items, disabled, onSave }: {
  review: CombinationReview; items: readonly SavedFunction[]; disabled: boolean; onSave: () => void;
}) {
  const ready = review.parts.every((id) => items.some((item) => item.capabilityId === id && item.active && item.expiresAtMs > Date.now()));
  return (
    <div className="ab-function">
      <h3>{review.title}</h3>
      <p>In this conversation, you passed the first result into the second function. SkimpCode can recover completed pairs after reopening this chat. Review the order and examples before saving.</p>
      <Steps parts={review.parts} items={items} />
      <LocalCall entry={review} items={items} />
      <dl className="ab-facts">
        <dt>Requires</dt><dd className="mono">{review.preconditions.join('\n')}</dd>
        <dt>Ensures</dt><dd className="mono">{review.postconditions.join('\n')}</dd>
      </dl>
      <details open>
        <summary>Observed examples ({review.examples.length})</summary>
        <ol className="mono">
          {review.examples.map(({ args, expected }) => <li key={args[0]}>x={args[0]} → {expected}</li>)}
        </ol>
      </details>
      <p>ISLX checks both orders and proves the proposed rule over the full input range before saving. The examples and rule stay in this project’s local ledger.</p>
      {!ready && <p role="alert">Verify both functions before saving this combination.</p>}
      <button type="button" className="btn primary" disabled={disabled || !ready} onClick={onSave}>Verify and save</button>
    </div>
  );
}

export function SavedFunctions({ ctx, target }: { ctx: V4Ctx; target?: SavedTarget }) {
  const workspace = scope(ctx.snap);
  return <ProjectFunctions key={workspace} ctx={ctx} initial={target?.scope === workspace ? target.selection : undefined} />;
}

function RepairPreview({ review, disabled, cancel, apply }: {
  review: FunctionRepairReview; disabled: boolean; cancel: () => void; apply: () => void;
}) {
  const { observed, failed, tests } = review;
  return (
    <div className="ab-function" role="group" aria-label="Review repair">
      <h3>Restore the approved expression</h3>
      <p>The current calculation {failed ? `failed ${failed} of` : 'passed all'} {tests} independent examples from <code>{review.contractPath}</code>.</p>
      {observed && (observed.failed ? (
        <p>
          Results changed for {observed.tests === 1 ? 'the previously verified call' : `${observed.failed} of ${observed.tests} previously verified calls`} in this chat.
          {' '}Check whether this change was intentional before restoring the earlier behavior.
        </p>
      ) : (
        <p>The calculation matched {observed.tests === 1 ? 'the previously verified call' : `all ${observed.tests} previously verified calls`} in this chat.</p>
      ))}
      <dl className="ab-facts">
        <dt>Current</dt><dd className="mono">{review.beforeExpression}</dd>
        <dt>From Git {review.source}</dt><dd className="mono">{review.afterExpression}</dd>
      </dl>
      <p>This repair changes only <code>{review.path}</code> in your working tree. It won’t stage or commit any changes.</p>
      {review.source === 'HEAD' && <p><strong>The staged version differs.</strong> Your next commit will use the staged version unless you update it.</p>}
      <div className="ab-actions">
        <button type="button" className="btn primary" disabled={disabled} onClick={apply}>Apply repair</button>
        <button type="button" className="btn" disabled={disabled} onClick={cancel}>Cancel</button>
      </div>
    </div>
  );
}

function ReuseCalculation({ctx, item, action, disabled, onApplied}: {
  ctx: V4Ctx; item: SavedFunction; action: Action; disabled: boolean;
  onApplied: (notice: string) => Promise<void>;
}) {
  const [path, setPath] = useState('');
  const [review, setReview] = useState<FunctionReuseReview | null>(null);
  const scope = functionRepairScope(ctx.snap);
  return (
    <details className="ab-reuse" onToggle={e => { if (!e.currentTarget.open) setReview(null); }}>
      <summary>Use in another file</summary>
      {!review ? (
        <form className="ab-function" autoComplete="off" onSubmit={event => {
          event.preventDefault();
          void action('Checking destination', async () => {
            const next = await ctx.client.reviewFunctionReuse(item.capabilityId, path.trim());
            if (next.from !== item.path || next.title !== item.title || scope !== functionRepairScope(ctx.client.getSnapshot()))
              throw new Error('The selection changed. Preview the calculation again.');
            setReview(next);
          });
        }}>
          <p>Choose a standalone function with matching inputs and its own ISLX contract. Preview checks the calculation locally.</p>
          <label>Destination file
            <input className="v4-input mono" required maxLength={320} value={path} disabled={disabled}
              spellCheck={false} placeholder="src/refund.ts" onChange={e => setPath(e.target.value)} />
          </label>
          <button type="submit" className="btn" disabled={disabled || !path.trim() || path.trim() === item.path}>Preview change</button>
        </form>
      ) : (
        <div className="ab-function" role="group" aria-label="Review calculation">
          <p role="status">ISLX verified <code>{review.path}</code> against <code>{review.contractPath}</code>. All {review.tests} examples passed.</p>
          <dl className="ab-facts">
            <dt>Current</dt><dd className="mono">{review.beforeExpression}</dd>
            <dt>Proposed</dt><dd className="mono">{review.afterExpression}</dd>
          </dl>
          <p>Only the return expression changes. You can undo it from the checkpoint.</p>
          <div className="ab-actions">
            <button type="button" className="btn primary" disabled={disabled} onClick={() => {
              void action('Verifying and applying', async () => {
                setReview(null);
                const checkpoint = await ctx.client.applyFunctionReuse(review);
                setPath('');
                await onApplied('Updated ' + review.path + ' locally. Checkpoint ' + checkpoint);
              });
            }}>Apply change</button>
            <button type="button" className="btn" disabled={disabled} onClick={() => setReview(null)}>Cancel</button>
          </div>
        </div>
      )}
    </details>
  );
}

function ProjectFunctions({ ctx, initial }: { ctx: V4Ctx; initial?: string }) {
  const [{ items, edits, combinations, suggestionsError }, setLibrary] = useState<Library>({ items: [], edits: [], combinations: [] });
  const [selection, setSelection] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>('Loading');
  const [problem, setProblem] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [repair, setRepair] = useState<FunctionRepairReview | null>(null);
  const [notice, setNotice] = useState('');
  const repairScope = functionRepairScope(ctx.snap);
  useEffect(() => setRepair(null), [repairScope]);
  const { client } = ctx;
  const selected = items.find((item) => 'saved:' + item.capabilityId === selection);
  const now = Date.now();
  const activeOwnedCount = items.filter((item) => item.active && item.expiresAtMs > now).length;
  const projectIntel = useMemo(() => {
    const repoPath = ctx.snap.project?.repoPath;
    const threads = ctx.snap.conversations ?? [];
    const scoped = repoPath ? threads.filter((c) => !c.projectRoot || c.projectRoot === repoPath) : threads;
    return insightsFrom(scoped, Date.now(), ctx.snap.capabilities ?? []);
  }, [ctx.snap.project?.repoPath, ctx.snap.conversations, ctx.snap.capabilities]);
  const recent = recentUse(selected, now);
  const edit = edits.find((item) => 'edit:' + item.path === selection);
  const combination = combinations.find((item) => 'pair:' + item.proposalId === selection);
  const disabled = busy !== null;
  const action: Action = async (label, fn) => {
    if (disabled) return;
    if (scope(client.getSnapshot()) !== scope(ctx.snap)) {
      setProblem('The project or conversation changed. Reopen Saved to review it.');
      return;
    }
    setBusy(label);
    setProblem('');
    try { await fn(); } catch (e) { setProblem(errText(e)); }
    finally { setBusy(null); }
  };
  const select = (id: string | null) => {
    setSelection(id);
    setProblem('');
    setConfirm(false);
    setRepair(null);
    setNotice('');
  };
  const reload = async (id: string | null) => {
    const next = await loadLibrary(client);
    setLibrary(next);
    const chosen = id ?? next.items[0]?.capabilityId;
    select(chosen ? 'saved:' + chosen : null);
  };
  useEffect(() => {
    let active = true;
    void loadLibrary(client).then((next) => {
      if (active) {
        setLibrary(next);
        if (initial && !hasSuggestion(next, initial)) {
          setProblem('This suggestion is no longer available.');
          setSelection(null);
        } else {
          setSelection(initial ?? (next.items[0] ? 'saved:' + next.items[0].capabilityId : null));
        }
      }
    }, (e) => { if (active) setProblem(errText(e)); }).finally(() => { if (active) setBusy(null); });
    return () => { active = false; };
  }, [client, initial]);

  return (
    <div className="ab-body ab-saved" role="tabpanel" aria-label="Saved functions">
      <div className="ab-list">
        <button type="button" className={`ab-row ${!selection ? 'active' : ''}`} disabled={disabled} onClick={() => select(null)}>
          <span className="ab-ico"><Icon name="plus" /></span>
          <b>Add function</b>
        </button>
        {suggestionsError && <p className="ab-summary" role="alert">{suggestionsError}</p>}
        <div aria-live="polite">
          {!!(edits.length + combinations.length) && <h3 className="ab-group">Suggested for review ({edits.length + combinations.length})</h3>}
        </div>
        {combinations.map((pair) => (
          <button type="button" key={pair.proposalId} className={`ab-row ${pair === combination ? 'active' : ''}`}
            aria-pressed={pair === combination} disabled={disabled} onClick={() => select('pair:' + pair.proposalId)}>
            <span className="ab-ico pipeline"><Icon name="spark" /></span>
            <span className="stretch"><b>{pair.title}</b><small>Combination · {pair.examples.length} observations</small></span>
          </button>
        ))}
        {edits.map((file) => (
          <button type="button" key={file.path} className={`ab-row ${file === edit ? 'active' : ''}`}
            aria-pressed={file === edit} disabled={disabled} onClick={() => select('edit:' + file.path)}>
            <span className="ab-ico"><Icon name="create" /></span>
            <span className="stretch"><b>{file.title}</b><small>Edited · {file.path}</small></span>
          </button>
        ))}
        {items.length > 0 && <h3 className="ab-group">Saved in this project</h3>}
        {activeOwnedCount > 0 ? (
          <p className="ab-summary" data-testid="saved-owned-summary">
            {activeOwnedCount} active proven {activeOwnedCount === 1 ? 'function' : 'functions'} · 0 model tokens across every provider
            {projectIntel.sourceCheckedAnswers > 0
              ? ` · ${projectIntel.distinctSourceCheckedReceipts} source-checked ${projectIntel.distinctSourceCheckedReceipts === 1 ? 'answer' : 'answers'}`
              : ''}
            {projectIntel.localReuseTokensSaved > 0 ? ` · ~${compactTokens(projectIntel.localReuseTokensSaved)} saved` : ''}
          </p>
        ) : !items.length && !edits.length && !combinations.length && !busy ? (
          <p className="ab-summary" data-testid="saved-owned-empty">
            Approved functions compile to proven local WebAssembly and answer across every provider at 0 model tokens.
          </p>
        ) : null}
        {items.map((item) => {
          const { capabilityId, title, active, path, parts } = item;
          const expired = item.expiresAtMs <= now;
          const calls = recentUse(item, now)?.verifiedCalls;
          return (
            <button type="button" key={capabilityId} className={`ab-row ${item === selected ? 'active' : ''}`}
              aria-pressed={item === selected} disabled={disabled} onClick={() => select('saved:' + capabilityId)}>
              <span className={parts ? 'ab-ico pipeline' : 'ab-ico skill'}><Icon name={parts ? 'spark' : 'box'} /></span>
              <span className="stretch">
                <b>{title}</b><small>{path || capabilityId}</small>
                {calls && <small>{calls} recent {calls === 1 ? 'run' : 'runs'} in this chat</small>}
              </span>
              <span className={`ab-state ${active && !expired ? 'on' : ''}`}>
                {expired ? 'Expired' : active ? 'Active' : 'Needs verification'}
              </span>
            </button>
          );
        })}
      </div>
      <aside className="ab-detail" key={selection}>
        {combination ? (
          <Combination review={combination} items={items} disabled={disabled} onSave={() => void action('Verifying combination', async () => {
            await client.saveCombination(combination);
            await reload(combination.capabilityId);
          })} />
        ) : selected ? (
          <>
            <h3>{selected.title}</h3>
            <p className="ab-summary mono">{selected.path ?? selected.capabilityId}</p>
            {selected.active && selected.expiresAtMs > now && (
              <p className="ab-summary" data-testid="saved-proven-badge">
                <Tag tone="green">{selected.parts ? 'Proven combination · Wasm' : 'Formally proven · Wasm'}</Tag>{' '}
                <span className="tiny muted">0 model tokens · portable across every provider</span>
              </p>
            )}
            {recent && <details className="ab-summary">
              <summary>
                {recent.verifiedCalls} verified local {recent.verifiedCalls === 1 ? 'run' : 'runs'} with{' '}
                {recent.distinctInputs} distinct input {recent.distinctInputs === 1 ? 'set' : 'sets'} in this chat
              </summary>
              Each run used zero model tokens. Counts cover up to 256 recent turns within the last 4,096 project events.
              A rollback starts a new count.
            </details>}
            {selected.parts && <Steps parts={selected.parts} items={items} />}
            <LocalCall entry={selected} items={items} />
            <p className="tiny muted">Expires {new Date(selected.expiresAtMs).toLocaleString()}</p>
            {selected.expiresAtMs <= now ? (
              <p>{selected.parts ? 'This proof expired. Review the original functions before combining them again.' : 'This proof expired. Reopen the project and use Add function to review the source again.'}</p>
            ) : selected.active ? (
              <IntegerRun ctx={ctx} action={action} disabled={disabled} capabilityId={selected.capabilityId} params={selected.params}
                onRun={() => reload(selected.capabilityId)} />
            ) : repair && repairScope ? (
              <RepairPreview review={repair} disabled={disabled} cancel={() => setRepair(null)}
                apply={() => void action('Rechecking repair', async () => {
                  setRepair(null);
                  const result = await client.applyFunctionRepair(repair);
                  await reload(selected.capabilityId);
                  setNotice((result.restored ? 'File repaired and function verified.' : 'File repaired. Choose Verify again before using this function.') +
                    ' Checkpoint ' + result.checkpointId);
                })} />
            ) : (
              <div className="ab-function">
                <p>Check the saved proof and inputs before running this function again.</p>
                <button type="button" className="btn primary" disabled={disabled} onClick={() => void action('Verifying', async () => {
                  await client.reverifyFunction(selected.capabilityId);
                  await reload(selected.capabilityId);
                })}>Verify again</button>
                {selected.path && !selected.parts && repairScope && !confirm && <>
                  <p>Compare the current calculation with the approved expression in Git. Preview checks independent examples and eligible verified calls in this chat without editing the file.</p>
                  <button type="button" className="btn" disabled={disabled} onClick={() => void action('Checking for a repair', async () => {
                    const review = await client.reviewFunctionRepair(selected.capabilityId);
                    if (review.title !== selected.title || review.path !== selected.path ||
                        review.capabilityId !== selected.capabilityId || repairScope !== functionRepairScope(client.getSnapshot())) {
                      throw new Error('The selected function or chat changed. Reopen Saved to review it.');
                    }
                    setNotice('');
                    setRepair(review);
                  })}>Preview repair</button>
                </>}
              </div>
            )}
            {selected.active && selected.path && !selected.parts && selected.expiresAtMs > now && repairScope && !confirm &&
              <ReuseCalculation key={repairScope} ctx={ctx} item={selected} action={action} disabled={disabled}
                onApplied={async message => { await reload(selected.capabilityId); setNotice(message); }} />}
            {notice && <p role="status" className="ab-summary">{notice}</p>}
            {!repair && (confirm ? (
              <div className="ab-function" role="group" aria-label="Confirm removal">
                <p>Forget {selected.title}? This revokes reuse in this project. Earlier records stay in the local ledger.</p>
                <div className="ab-actions">
                  <button type="button" className="btn" disabled={disabled} onClick={() => setConfirm(false)}>Cancel</button>
                  <button type="button" className="btn" disabled={disabled} onClick={() => void action('Revoking', async () => {
                    await client.forgetFunction(selected.capabilityId);
                    await reload(null);
                  })}>Confirm forget</button>
                </div>
              </div>
            ) : (
              <button type="button" className="btn" disabled={disabled} onClick={() => setConfirm(true)}>Forget function</button>
            ))}
          </>
        ) : <Review ctx={ctx} disabled={disabled} action={action} saved={reload} edit={edit} items={items} />}
        {busy && <p role="status" className="ab-summary">{busy}…</p>}
        {problem && <p role="alert" className="ab-summary">{problem}</p>}
      </aside>
    </div>
  );
}
