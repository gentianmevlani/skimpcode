import { useCallback, useEffect, useState } from 'react';
import type { Answer } from '../../shared/answers';
import { ago, bridge, Empty, ErrorLine, PageHead, Plate, Verdict } from '../ui';

/** The questions an owner keeps asking, answered from records. No model writes any of this. */
export function Questions() {
  const [answers, setAnswers] = useState<Answer[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setBusy(true);
    try { setAnswers(await bridge().answers()); setError(null); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  }, []);
  useEffect(() => { void load(); }, [load]);
  // What applies to every answer is said once.
  const common = answers?.length ? answers[0]!.limits.filter(l => answers.every(a => a.limits.includes(l))) : [];
  return (
    <div className="page">
      <PageHead title="Questions" lede="Answered from sealed receipts, journals, Git and the last observation of this Mac. Each answer lists what it rests on and what it did not look at.">
        <button className="btn" disabled={busy} onClick={() => void load()}>{busy ? 'Reading…' : 'Refresh'}</button>
      </PageHead>
      <ErrorLine error={error} />
      {common.map(l => <p key={l} className="notice">{l}</p>)}
      {!answers && busy ? <p className="muted" role="status">Reading your records…</p> : null}
      {answers?.map(a => (
        <Plate key={a.id} title={a.question}>
          <p className="answer selectable" data-answer={a.id}>{a.answer}</p>
          {a.facts.length ? <details className="answer__facts"><summary>{a.facts.length === 1 ? 'What this rests on' : `${a.facts.length} things this rests on`}</summary>
            <table className="table selectable"><tbody>{a.facts.map((f, i) => <tr key={i}><td>{f.tone ? <Verdict tone={f.tone}>{f.tone === 'ok' ? 'Good' : f.tone === 'wait' ? 'Open' : 'Problem'}</Verdict> : null}</td><td>{f.text}<div className="muted small">{f.source}</div></td><td className="dim" style={{ whiteSpace: 'nowrap' }}>{f.at ? ago(f.at) : ''}</td></tr>)}</tbody></table></details> : null}
          {a.limits.filter(l => !common.includes(l)).map(l => <p key={l} className="muted small">{l}</p>)}
        </Plate>
      ))}
      {answers && !answers.length ? <Empty title="Nothing to answer yet" /> : null}
    </div>
  );
}
