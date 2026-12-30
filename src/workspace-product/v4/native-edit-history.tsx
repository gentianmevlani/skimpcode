import type { NativeEditHistory } from '../workspaceClient';
import { PanelHead, Tag } from './ui';
import './native-edit-history.css';

type Run = NativeEditHistory['runs'][number];
const TOOLS: Record<Run['protocol'], string> = {
  apply_patch: 'apply_patch', edit: 'Edit', write: 'Write', multi_edit: 'MultiEdit', mixed: 'Mixed tools', other: 'Other',
};

// Every turn stays in its group, including stopped and unverified edits.
// A partial token or cost report cannot stand in for the group's total.
export function groupTurns(runs: readonly Run[]) {
  const groups = new Map<string, Pick<Run, 'providerId' | 'modelId' | 'protocol'> & {
    turns: number; published: number; repaired: number; stopped: number; unverified: number;
    rejected: number; typeRejections: number; contractRejections: number;
    tokensUsed: number | null; unpricedTurns: number; reportedInferenceUsd: number | null; inferenceUsd: number | null;
  }>();
  for (const r of runs) {
    const key = [r.providerId, r.modelId, r.protocol].join(' ');
    const group = groups.get(key) ?? {
      providerId: r.providerId, modelId: r.modelId, protocol: r.protocol,
      turns: 0, published: 0, repaired: 0, stopped: 0, unverified: 0, rejected: 0, typeRejections: 0, contractRejections: 0,
      tokensUsed: 0, unpricedTurns: 0, reportedInferenceUsd: null, inferenceUsd: null,
    };
    group.turns++;
    group[r.outcome]++;
    group.rejected += r.rejected;
    group.typeRejections += r.typeRejections;
    group.contractRejections += r.contractRejections;
    group.tokensUsed = group.tokensUsed === null || r.tokensUsed === null ? null : group.tokensUsed + r.tokensUsed;
    if (!Number.isSafeInteger(group.tokensUsed)) group.tokensUsed = null;
    if (r.inferenceUsd === null) group.unpricedTurns++;
    else group.reportedInferenceUsd = (group.reportedInferenceUsd ?? 0) + r.inferenceUsd;
    groups.set(key, group);
  }
  for (const g of groups.values()) {
    if (!Number.isFinite(g.reportedInferenceUsd)) g.reportedInferenceUsd = null;
    if (!g.unpricedTurns) g.inferenceUsd = g.reportedInferenceUsd;
  }
  return [...groups.values()].sort((a, b) => b.turns - a.turns);
}

function price(usd: number | null) {
  if (usd === null || !Number.isFinite(usd)) return 'Unknown';
  if (usd === 0) return '$0';
  if (usd < 0.000001) return '<$0.000001';
  return '$' + usd.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
}

export function NativeEdits({ history }: { readonly history?: NativeEditHistory }) {
  if (!history) return null;
  const { runs, limited, status } = history;
  const types = runs.reduce((n, r) => n + r.typeRejections, 0);
  const contracts = runs.reduce((n, r) => n + r.contractRejections, 0);
  return (
    <section className="panel ob-hero ob-edits" aria-label="Native edit outcomes">
      <PanelHead title="Native edit outcomes">
        {status === 'ready' && <Tag>{runs.length} {runs.length === 1 ? 'turn' : 'turns'}</Tag>}
      </PanelHead>
      {status === 'unavailable' ? (
        <div className="panel-body muted">Edit history could not be verified for this project.</div>
      ) : (
        <>
          {runs.length ? (
            <div className="table-wrap" tabIndex={0} role="region" aria-label="Model results">
              <table className="data-table" aria-label="Native edit turns by model and tool">
                <thead>
                  <tr>
                    {['Model and tool', 'Turns', 'No rejection', 'Repaired', 'Stopped', 'Unverified', 'Tokens', 'Reported cost'].map(label =>
                      <th key={label} scope="col">{label}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {groupTurns(runs).map(g => (
                    <tr key={[g.providerId, g.modelId, g.protocol].join(' ')}>
                      <th scope="row">
                        {g.modelId}<div className="tiny muted">{g.providerId === 'codex' ? 'Codex' : 'Claude Code'} · {TOOLS[g.protocol]}</div>
                      </th>
                      <td>{g.turns}</td><td>{g.published}</td><td>{g.repaired}</td><td>{g.stopped}</td><td>{g.unverified}</td>
                      <td>{g.tokensUsed === null ? 'Unknown' : g.tokensUsed.toLocaleString()}</td>
                      <td>{price(g.inferenceUsd)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          <div className="panel-body muted">
            {runs.length ? (
              <details>
                <summary>Rejected proposals · TypeScript {types} · Contract {contracts}</summary>
                The first two outcomes count checked writes that matched disk. Stopped turns reached three rejections.
                These checks do not establish functional correctness. Missing token or cost reports leave that total unknown.
              </details>
            ) : 'No recorded native edits in this period. '}
            {limited ? 'Partial history. Up to 256 recent turns were examined. ' : null}
            Only recorded edits from active chats in this project are included.
          </div>
        </>
      )}
    </section>
  );
}
