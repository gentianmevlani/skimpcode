import { useState } from 'react';
import pilot from '../../../benchmarks/arena/results.json';
import { downloadText } from './ui';
import './arena.css';

const nameOf = (key: string) => key === 'skimpcode' ? 'SkimpCode' : key === 'opencode' ? 'OpenCode' : key;
const seconds = (ms: number | null) => ms == null ? '—' : (ms / 1000).toFixed(2) + ' s';
const count = (n: number | null) => n == null ? '—' : Math.round(n).toLocaleString();
const difference = (n: number) => (n * 100).toFixed(1);
const filters = ['All tasks', 'Different outcomes', 'Both passed', 'Both missed'] as const;
type Filter = typeof filters[number];

export function ArenaPanel() {
  const [filter, setFilter] = useState<Filter>('All tasks');
  const [group, setGroup] = useState('all');
  const [unit, setUnit] = useState<'verified' | 'total'>('verified');
  const perPass = unit === 'verified';
  const pair = pilot.comparisons[0];
  const shown = pilot.tasks.filter(task => {
    if (group !== 'all' && task.group !== group) return false;
    const passes = task.attempts.filter(a => a.pass).length;
    return filter === 'All tasks' || (filter === 'Different outcomes' ? passes === 1 :
      filter === 'Both passed' ? passes === 2 : passes === 0);
  });

  return <div className="arena-panel">
    <div className="arena-tools">
      <strong>{pilot.tasks.length} TypeScript repairs · {pilot.model}</strong>
      <button type="button" className="btn small" onClick={() => downloadText('skimpcode-arena.json', JSON.stringify(pilot, null, 2))}>
        Download results
      </button>
    </div>
    <p>Local pilot with one attempt per agent and task. A pass requires a completed workflow, strict compilation and correct behavior on hidden inputs.</p>
    <div className="arena-tools">
      <label>Show usage <select value={unit} onChange={e=>setUnit(e.target.value === 'total' ? 'total' : 'verified')}>
        <option value="verified">Per verified completion</option><option value="total">All attempts</option>
      </select></label>
      <span>Dollar cost unmeasured</span>
    </div>
    <div className="arena-scroll">
      <table aria-label="Local benchmark results">
        <thead><tr><th>Agent</th><th>Passed</th><th>Tokens</th><th>Agent time</th></tr></thead>
        <tbody>{pilot.summary.map(row => <tr key={row.agent}>
          <th scope="row">{nameOf(row.agent)}</th>
          <td>{row.verified} / {row.attempts}</td>
          <td>{count(perPass ? row.tokensPerPass : row.tokens)}</td>
          <td>{seconds(perPass ? row.msPerPass : row.elapsedMs)}</td>
        </tr>)}</tbody>
      </table>
    </div>
    <p>Usage includes failed attempts. Agent time includes process startup and excludes grading. {pair.shared} tasks passed on both sides.</p>
    <details>
      <summary>Evidence and limits</summary>
      <p>SkimpCode alone passed {pair.taskWins} tasks. OpenCode alone passed {pair.taskLosses}. Estimated pass-rate difference was {difference(pair.delta)} percentage points
        (approximate 95% paired interval {difference(pair.interval95[0])} to {difference(pair.interval95[1])}).</p>
      <p>Both used the same local model with a six-request limit. SkimpCode used scoped edit recovery. OpenCode chose its own tool sequence. These synthetic tasks cover single-file edits. Codex, Claude Code, Cursor and Antigravity were outside this pilot.</p>
      <p>{pilot.openCode} · Seed {pilot.seed}</p>
      <p>Source seal <code>{pilot.seal}</code></p>
      <p>Evidence checksum <code>{pilot.evidenceHash}</code></p>
    </details>
    <div className="arena-tools">
      <label>Outcome <select value={filter} onChange={e=>setFilter(e.target.value as Filter)}>
        {filters.map(f=><option key={f}>{f}</option>)}
      </select></label>
      <label>Category <select value={group} onChange={e=>setGroup(e.target.value)}>
        <option value="all">All categories</option>
        {[...new Set(pilot.tasks.map(t=>t.group))].map(g=><option key={g}>{g}</option>)}
      </select></label>
      <span role="status">{shown.length} of {pilot.tasks.length} tasks</span>
    </div>
    <div className="arena-list">
      {shown.length===0 && <p>No tasks match both filters.</p>}
      {shown.map(task => <details key={task.id}>
        <summary>{task.id} · {task.attempts.map(a=>nameOf(a.agent)+' '+(a.pass?'passed':'missed')).join(' / ')}</summary>
        <p>{task.prompt}</p>
        <strong>Starting file</strong><pre>{task.starter}</pre>
        {task.attempts.map(a=><div key={a.index}>
          <strong>{nameOf(a.agent)} · {a.diagnosis}</strong>
          <p>{count(a.tokens)} tokens · {seconds(a.elapsedMs)} · {a.calls.map((c: {step?: string}) => c.step ?? 'stopped').join(' → ')}</p>
          <pre>{a.source ?? 'No in-scope file'}</pre>
        </div>)}
      </details>)}
    </div>
  </div>;
}
