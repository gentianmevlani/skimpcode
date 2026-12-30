import type { HubReceipt } from '../../../shared/agent-hub';

export function ReceiptViewer({ detail }: { readonly detail: HubReceipt }) {
  const { receipt, integrity } = detail;
  if (!integrity.ok) return (
    <section className="ah-receipt" aria-label="Execution receipt">
      <h3>Execution receipt</h3>
      <p className="ah-error" role="alert">Receipt integrity failed: {integrity.problem ?? 'Invalid receipt'}</p>
      <p>The recorded verdict and patch cannot be trusted.</p>
      <details><summary>Full receipt JSON</summary><pre>{JSON.stringify(receipt, null, 2)}</pre></details>
    </section>
  );
  const body = receipt.body;
  const shipgate = body.verification.shipgate.after;
  return (
    <section className="ah-receipt" aria-label="Execution receipt">
      <div className="ah-row"><h3>Execution receipt</h3><span className="ah-badge">{body.verdict.status}</span></div>
      <p>{body.task.objective}</p>
      <p className={integrity.ok ? 'ah-ok' : 'ah-error'} role={integrity.ok ? undefined : 'alert'}>{integrity.ok ? 'Receipt seal verified' : `Receipt integrity failed: ${integrity.problem ?? 'Invalid receipt'}`}</p>
      <dl className="ah-metrics">
        <div><dt>Reported cost</dt><dd>{body.usage.costUsd === null ? 'Unknown' : `$${body.usage.costUsd.toFixed(2)}`}</dd></div>
        <div><dt>Agent</dt><dd>{body.agent.name}</dd></div>
        <div><dt>Model</dt><dd>{body.agent.model ?? 'Not reported'}</dd></div>
        <div><dt>Changes</dt><dd>{body.changes.files.length} files · +{body.changes.added} / −{body.changes.removed}</dd></div>
      </dl>
      <ul>{[...body.verdict.reasons, ...body.verdict.limits].map((reason, index) => <li key={index}>{reason}</li>)}</ul>
      {body.execution.answer ? <details><summary>Agent answer</summary><pre>{body.execution.answer}</pre></details> : null}
      <h4>Verification</h4>
      <table><thead><tr><th>Check</th><th>Before</th><th>After</th></tr></thead><tbody>{body.verification.afterChecks.map(check => <tr key={check.id}><th>{check.id}</th><td>{body.verification.baselineChecks.find(before => before.id === check.id)?.status ?? 'Not run'}</td><td>{check.status}</td></tr>)}</tbody></table>
      {body.verification.acceptance.map((check, index) => <p key={index}>{check.description}: <strong>{check.status}</strong> · {check.detail}</p>)}
      <p>ShipGate: {shipgate.status === 'ran' ? shipgate.decision ?? 'No decision' : 'Unavailable'} · Coverage: {shipgate.coverage}. Requirement-level proof: {shipgate.requirementsEvaluated} requirements evaluated.</p>
      <p className="ah-hint">{shipgate.note}</p>
      {body.verification.preview ? <p>Preview: {body.verification.preview.pages.map(page => `${page.path} → ${page.status ?? 'No response'}`).join(' · ')}</p> : null}
      <h4>Volition governance</h4>
      <p>{body.authorization.coverage}</p>
      <p>{body.authorization.granted} granted · {body.authorization.denied} denied · {body.authorization.escalated} escalated. Journal chain: {body.authorization.journal.chainOk ? 'intact' : 'failed'}.</p>
      {body.authorization.deniedActions.length ? <details><summary>Flagged actions</summary><ul>{body.authorization.deniedActions.map((action, index) => <li key={index}>{action}</li>)}</ul></details> : null}
      <h4>Changed files</h4>
      <ul className="ah-files">{body.changes.files.map(file => <li key={file.path}><code>{file.path}</code><span>{file.status}</span></li>)}</ul>
      <p className={detail.patchIntegrity ? 'ah-ok' : 'ah-error'} role={detail.patchIntegrity ? undefined : 'alert'}>{detail.patchIntegrity ? 'Patch hash verified' : 'Patch missing or hash mismatch. Treat this patch as unverified.'}</p>
      <details><summary>Patch</summary><pre>{detail.patch ?? 'The stored patch is unavailable.'}</pre></details>
      <details><summary>Full receipt JSON</summary><pre>{JSON.stringify(receipt, null, 2)}</pre></details>
      <p className="ah-hash">Receipt hash <code>{receipt.bodyHash}</code></p>
    </section>
  );
}
