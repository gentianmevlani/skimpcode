import type { RuntimeStatus } from '../../../agent-hub/runtimes/types';
import { hubAgentRunnable, hubTimeLimited } from '../../../shared/agent-hub';

export function AgentPicker({ agents, selected, disabled, onSelect, onRefresh }: {
  readonly agents: readonly RuntimeStatus[];
  readonly selected: string;
  readonly disabled: boolean;
  readonly onSelect: (id: string) => void;
  readonly onRefresh: () => void;
}) {
  const current = agents.find(agent => agent.id === selected);
  return (
    <div className="ah-field">
      <div className="ah-row"><label htmlFor="agent-hub-agent">Coding agent</label><button className="ah-link" type="button" disabled={disabled} onClick={onRefresh}>Refresh agents</button></div>
      <select id="agent-hub-agent" value={selected} disabled={disabled} onChange={event => onSelect(event.target.value)}>
        <option value="">Select an agent</option>
        {agents.map(agent => <option key={agent.id} value={agent.id} disabled={!hubAgentRunnable(agent)}>{agent.name} · {agent.executable ? hubTimeLimited(agent.id) ? 'Time-limited' : hubAgentRunnable(agent) ? 'Ready' : 'Not verified' : agent.state}</option>)}
      </select>
      {!agents.length ? <p className="ah-hint">No coding agents found. Install and sign in with your coding agent, then refresh.</p> : null}
      {current ? <p className="ah-hint">{current.detail} {current.auth.detail} · Governance: {current.governance}.</p> : <ul className="ah-agent-status">{agents.filter(agent => !hubAgentRunnable(agent)).map(agent => <li key={agent.id}>{agent.name}: {agent.detail}{agent.executable ? ' Not launched by Jargonaut: its confinement has not been verified.' : ''}</li>)}</ul>}
    </div>
  );
}
