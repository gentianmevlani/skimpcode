/**
 * The owner's routines in a maker: Morf's offer after watching once ("Want me to do this next time?"), and one button
 * per kept routine. A routine with inputs asks for them in place (the customer, …) before it runs.
 */
import { useState } from 'react';

import type { RoutinesApi } from './use-routines';
import type { Routine, RunReport } from './routines';
import './routines.css';

const pretty = (name: string, values: Readonly<Record<string, string>> = {}) =>
  name.replace(/\{([a-z][a-z0-9_]*)\}/gi, (_w, key: string) => values[key] || '…');

export function RoutineShelf({ api }: { api: RoutinesApi }) {
  const [name, setName] = useState('');
  const [asking, setAsking] = useState<Routine | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [report, setReport] = useState<RunReport | null>(null);

  const start = async (routine: Routine, given: Record<string, string>) => {
    setReport(null);
    if (routine.inputs.some((i) => !given[i.id]?.trim())) { setAsking(routine); setValues(given); return; }
    setAsking(null);
    setReport(await api.run(routine, given));
  };

  if (!api.offer && !api.routines.length && !report && !api.problem) return null;
  return (
    <section className="rt-shelf" aria-label="Your routines">
      {api.offer ? (
        <div className="rt-offer" role="status">
          <p><b>I watched how you did that.</b> Want me to do it for you next time?</p>
          <p className="rt-steps">{api.offer.steps.length} steps{api.offer.inputs.length ? ` · asks for ${api.offer.inputs.map((i) => i.label.toLowerCase()).join(', ')}` : ''}</p>
          <input className="rt-name" aria-label="Name this routine" placeholder={pretty(api.offer.name)} value={name} onChange={(e) => setName(e.target.value)} />
          <div className="rt-row">
            <button type="button" className="btn btn--sm btn--primary" onClick={() => { api.keep(name); setName(''); }}>Keep doing it this way</button>
            <button type="button" className="btn btn--sm" onClick={api.dismiss}>No thanks</button>
          </div>
        </div>
      ) : null}
      {api.routines.length ? (
        <ul className="rt-list" aria-label="Routines">
          {api.routines.map((r) => (
            <li key={r.id}>
              <button type="button" className="rt-run" disabled={api.running} title={`${r.steps.length} steps · run ${r.runs} time${r.runs === 1 ? '' : 's'}`} onClick={() => void start(r, {})}>▶ {pretty(r.name)}</button>
              <button type="button" className="rt-x" aria-label={`Forget ${pretty(r.name)}`} onClick={() => api.remove(r.id)}>×</button>
            </li>
          ))}
        </ul>
      ) : null}
      {asking ? (
        <form className="rt-ask" onSubmit={(e) => { e.preventDefault(); void start(asking, values); }}>
          {asking.inputs.map((input) => (
            <label key={input.id}>{input.label}<input autoFocus value={values[input.id] ?? ''} placeholder={input.example} onChange={(e) => setValues((v) => ({ ...v, [input.id]: e.target.value }))} /></label>
          ))}
          <button type="submit" className="btn btn--sm btn--primary" disabled={api.running}>Go</button>
          <button type="button" className="btn btn--sm" onClick={() => setAsking(null)}>Cancel</button>
        </form>
      ) : null}
      {api.running ? <p role="status" className="rt-note">SkimpCode is doing it…</p> : null}
      {api.problem ? <p role="alert" className="rt-note">{api.problem}</p> : null}
      {report ? (
        <div role={report.ok ? 'status' : 'alert'} className={`rt-report${report.ok ? '' : ' rt-report--stopped'}`}>
          <b>{report.ok ? 'Done' : 'Stopped'}</b>
          {report.said.length ? <ul>{report.said.map((s, i) => <li key={i}>{s}</li>)}</ul> : null}
          {report.stopped ? <p>{report.stopped}</p> : null}
        </div>
      ) : null}
    </section>
  );
}
