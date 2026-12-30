import { useRef, useState, type ReactElement } from 'react';

import { centsToMajor } from '../../data/money';
import { formatUsdCents } from '../../data/money-format';
import type { LocalStore } from '../../data/store-plan';
import { analyzeBusinessGraph, type MoneyFinderResult } from '../../os/money-finder';
import { ingestFromLocalStore, readBusinessGraph, type BusinessGraph } from '../../os/reconstruction';

export function AdaptiveOsWorkspace({
  store,
  asOfDate = new Date().toISOString().slice(0, 10),
  onRequestUpgrade,
}: {
  store: LocalStore;
  asOfDate?: string;
  onRequestUpgrade?: () => void;
}): ReactElement {
  const running = useRef(false);
  const [result, setResult] = useState<{ graph: BusinessGraph; findings: MoneyFinderResult } | null>(null);
  const [status, setStatus] = useState<'idle' | 'running' | 'done' | 'error'>('idle');

  const runDiagnostic = async () => {
    if (running.current) return;
    running.current = true;
    setResult(null);
    setStatus('running');
    try {
      await ingestFromLocalStore(store);
      const graph = await readBusinessGraph(store);
      const findings = await analyzeBusinessGraph(graph, { asOfDate });
      setResult({ graph, findings });
      setStatus('done');
    } catch {
      setStatus('error');
    } finally {
      running.current = false;
    }
  };

  return (
    <section aria-labelledby="os-heading" className="morf-os-workspace">
      <header>
        <h2 id="os-heading">Money leak</h2>
        <p>Finds money you earned and never collected, from the records on this Mac.</p>
        <button type="button" disabled={status === 'running'} onClick={() => void runDiagnostic()}>
          {status === 'running' ? 'Looking…' : 'Find leaks'}
        </button>
      </header>

      {status === 'error' ? <p role="alert">SkimpCode could not read your records. Try running it again.</p> : null}
      {result ? (
        <>
          <p role="status">
            Checked {result.graph.entities.length} business records. Found {result.findings.confirmed.length}{' '}
            opportunities and {result.findings.needsReview.length} additional items that need review.
          </p>
          <section aria-labelledby="os-finder-heading">
            <h3 id="os-finder-heading">Potential opportunities</h3>
            {result.findings.confirmed.length === 0 ? <p>No opportunities found in the records checked.</p> : (
              <ul>
                {result.findings.confirmed.map((finding) => (
                  <li key={finding.id}>
                    <strong>{finding.title}</strong> · {finding.currency === 'USD' ? formatUsdCents(finding.amountCents) : `${centsToMajor(finding.amountCents)} ${finding.currency}`}
                    <p>{finding.summary}</p>
                  </li>
                ))}
              </ul>
            )}
            {result.findings.needsReview.length ? (
              <>
                <h4>Needs review</h4>
                <ul>
                  {result.findings.needsReview.map((finding) => <li key={finding.id}>{finding.title} · {finding.summary}</li>)}
                </ul>
              </>
            ) : null}
          </section>
          <details>
            <summary>Records checked and source limitations</summary>
            <p>Open source conflicts: {result.graph.conflicts.filter((conflict) => conflict.status === 'open').length}</p>
            <ul>{result.graph.unsupportedLimitations.map((note) => <li key={note}>{note}</li>)}</ul>
          </details>
        </>
      ) : null}
      {onRequestUpgrade ? <button type="button" onClick={onRequestUpgrade}>View paid plans</button> : null}
    </section>
  );
}
