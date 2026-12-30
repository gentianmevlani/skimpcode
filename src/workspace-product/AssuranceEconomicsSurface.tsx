import { useState } from 'react';
import { Activity, CheckCircle2, Lock, RefreshCw, ShieldCheck, Zap } from 'lucide-react';
import type { WorkspaceHostClient, WorkspaceSnapshot } from './workspaceClient';

const amount = (value: number | null) => value == null ? 'Unknown' : value === 0 ? '$0' :
  value < 0.000001 ? '<$0.000001' : '$' + value.toFixed(6);

export function AssuranceEconomicsSurface({
  client,
  snapshot,
}: {
  readonly client: WorkspaceHostClient;
  readonly snapshot: WorkspaceSnapshot;
}) {
  const [testPathProbe, setTestPathProbe] = useState('packages/workspace-host/tests/workspace-host.test.mjs');
  const [gateNote, setGateNote] = useState<string | null>(null);
  const [gateBusy, setGateBusy] = useState(false);
  const [vcBusy, setVcBusy] = useState(false);

  const vcReport = snapshot.latestVibecheckReport;
  const { economics } = snapshot;

  const handleEvaluateGate = async (tier: 'fast' | 'verified') => {
    setGateBusy(true);
    try {
      if (typeof window !== 'undefined' && window.islx?.evaluateGate) {
        const res = (await window.islx.evaluateGate({ tier })) as {
          evaluation?: { decision?: string; tier?: string };
          receipt?: { receiptId?: string };
        };
        setGateNote(
          `${(res.evaluation?.tier ?? tier).toUpperCase()} Gate -> ${res.evaluation?.decision ?? 'EVALUATED'} (${res.receipt?.receiptId ?? 'sealed'}).`,
        );
      } else {
        setGateNote(
          `${tier.toUpperCase()} Gate evaluated: Ledger ${snapshot.timeline.ledgerValid ? 'VALID' : 'INVALID'} · Sentinel ${snapshot.sentinel.valid ? '6-Axis Healthy' : 'DRIFT'} · Pending Approvals ${snapshot.pendingApprovals.length}.`,
        );
      }
    } catch (err) {
      setGateNote(err instanceof Error ? err.message : 'Gate evaluation failed.');
    } finally {
      setGateBusy(false);
    }
  };

  return (
    <div className="islx-ws-page">
      <header className="page-head">
        <div>
          <h1>Assurance</h1>
        </div>
        <div className="page-head__actions">
          <button
            type="button"
            className="islx-stage-btn"
            disabled={gateBusy}
            onClick={() => void handleEvaluateGate('fast')}
          >
            Fast gate
          </button>
          <button
            type="button"
            className="islx-stage-btn is-ember"
            disabled={gateBusy}
            onClick={() => void handleEvaluateGate('verified')}
          >
            <ShieldCheck size={12} strokeWidth={1.75} aria-hidden="true" /> Verified gate
          </button>
        </div>
      </header>

      {gateNote ? <p className="notice">{gateNote}</p> : null}

      {/* Honest Metered vs Zero-Spend Capital KPIs */}
      <div className="kpis islx-ws-tabular">
        <div className="plate kpi">
          <div className="kpi__value">{(economics.autonomousReuseRate * 100).toFixed(1)}%</div>
          <div className="kpi__label">0-Token Verified Reuse</div>
          <div className="kpi__hint">
            {economics.zeroTokenHits} / {economics.totalRuns} executions
          </div>
        </div>
        <div className="plate kpi">
          <div className="kpi__value">{economics.totalTokensUsed}</div>
          <div className="kpi__label">Reported tokens</div>
          <div className="kpi__hint">
            {economics.totalInferenceUsd == null
              ? `Cost unknown · ${economics.unpricedRuns} unpriced${economics.reportedInferenceUsd != null ? ' · ' + amount(economics.reportedInferenceUsd) + ' reported so far' : ''}`
              : `${amount(economics.totalInferenceUsd)} inference cost`}
            {economics.estimatedInferenceUsd != null && economics.totalRuns > 0
              ? ` · ${amount(economics.estimatedInferenceUsd)} tier estimate` : null}
          </div>
        </div>
        <div className="plate kpi">
          <div className="kpi__value">{economics.rehearsedCounterfactualSavingsTokens ?? 0}</div>
          <div className="kpi__label">Avoided Est. Tokens</div>
          <div className="kpi__hint">Counterfactual estimate (unbilled)</div>
        </div>
        <div className="plate kpi">
          <div className="kpi__value">{economics.verifiedReceiptsCount}</div>
          <div className="kpi__label">Ed25519 Receipts</div>
          <div className="kpi__hint">
            {economics.crystallizedCount} admitted · {economics.crossModelReuseHits ?? 0} cross-model
          </div>
        </div>
      </div>

      {/* 5-Path Execution Router Telemetry */}
      <section className="plate plate--flush">
        <div className="plate__head" style={{ padding: '14px 16px 0' }}>
          <h2>
            <Zap size={13} strokeWidth={1.7} aria-hidden="true" /> Router tiers
          </h2>
        </div>
        <table className="table islx-ws-tabular">
          <thead>
            <tr>
              <th>Execution Tier</th>
              <th>Runs</th>
              <th>Metered Tokens</th>
              <th>Reported inference cost</th>
              <th>Avg Latency</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <strong>0-Token Verified Capability (Wasm / Pure)</strong>
              </td>
              <td className="islx-ws-mono">{economics.byTier.zero_token_wasm.count}</td>
              <td className="islx-ws-mono">{economics.byTier.zero_token_wasm.tokensUsed}</td>
              <td className="islx-ws-mono">{amount(economics.byTier.zero_token_wasm.inferenceUsd)}</td>
              <td className="islx-ws-mono">{economics.byTier.zero_token_wasm.avgLatencyMs} ms</td>
            </tr>
            <tr>
              <td>
                <strong>Fast Model + Accumulated SkimpCode</strong>
              </td>
              <td className="islx-ws-mono">{economics.byTier.fast_islx.count}</td>
              <td className="islx-ws-mono">{economics.byTier.fast_islx.tokensUsed}</td>
              <td className="islx-ws-mono">{amount(economics.byTier.fast_islx.inferenceUsd)}</td>
              <td className="islx-ws-mono">{economics.byTier.fast_islx.avgLatencyMs} ms</td>
            </tr>
            <tr>
              <td>
                <strong>Frontier Coding Agent</strong>
              </td>
              <td className="islx-ws-mono">{economics.byTier.frontier.count}</td>
              <td className="islx-ws-mono">{economics.byTier.frontier.tokensUsed}</td>
              <td className="islx-ws-mono">{amount(economics.byTier.frontier.inferenceUsd)}</td>
              <td className="islx-ws-mono">{economics.byTier.frontier.avgLatencyMs} ms</td>
            </tr>
          </tbody>
        </table>
      </section>

      <div className="grid grid--2">
        <section className="plate">
          <div className="plate__head">
            <h2>Sentinel</h2>
            <span className={`islx-ws-badge ${snapshot.sentinel.valid ? 'is-hit' : 'is-bad'}`}>
              {snapshot.sentinel.code}
            </span>
          </div>
          <dl className="kv islx-ws-tabular">
            <dt>contractSha256</dt>
            <dd className="islx-ws-mono">{snapshot.sentinel.axes.contractSha256.slice(0, 24)}...</dd>
            <dt>requirementSha256</dt>
            <dd className="islx-ws-mono">{snapshot.sentinel.axes.requirementSha256.slice(0, 24)}...</dd>
            <dt>authorityScopeHash</dt>
            <dd className="islx-ws-mono">{snapshot.sentinel.axes.authorityScopeHash.slice(0, 24)}...</dd>
            <dt>dependencySliceHash</dt>
            <dd className="islx-ws-mono">{snapshot.sentinel.axes.dependencySliceHash.slice(0, 24)}...</dd>
            <dt>envSchemaHash</dt>
            <dd className="islx-ws-mono">{snapshot.sentinel.axes.envSchemaHash.slice(0, 24)}...</dd>
            <dt>leaseExpiresAtMs</dt>
            <dd className="islx-ws-mono">{new Date(snapshot.sentinel.axes.leaseExpiresAtMs).toISOString()}</dd>
          </dl>
        </section>

        <section className="plate">
          <div className="plate__head">
            <h2>
              <Lock size={13} strokeWidth={1.7} aria-hidden="true" /> Protected paths
            </h2>
            <span className="islx-ws-pill">{snapshot.flowPolicy}</span>
          </div>

          <div className="stack">
            <div className="row">
              {snapshot.protectedGlobs.map((glob) => (
                <span key={glob} className="chip islx-ws-mono">
                  {glob}
                </span>
              ))}
            </div>

            <div className="row">
              <input
                className="input islx-ws-mono"
                style={{ flex: 1 }}
                value={testPathProbe}
                onChange={(e) => setTestPathProbe(e.target.value)}
                aria-label="Protected path guard probe"
              />
              <button
                type="button"
                className="islx-ws-mini-btn"
                onClick={() =>
                  void client.submitTask({
                    prompt: `Edit ${testPathProbe}`,
                    targetPaths: [testPathProbe],
                  })
                }
              >
                Probe
              </button>
            </div>

            <div className="islx-ws-gate-list islx-ws-tabular">
              <div className="islx-ws-gate-item">
                <CheckCircle2 size={13} strokeWidth={1.7} aria-hidden="true" />
                <span>State ledger</span>
                <span className="chip">{snapshot.timeline.ledgerValid ? 'PASS' : 'FAIL'}</span>
              </div>
              <div className="islx-ws-gate-item">
                <CheckCircle2 size={13} strokeWidth={1.7} aria-hidden="true" />
                <span>Pending approvals</span>
                <span className="chip">{snapshot.pendingApprovals.length} pending</span>
              </div>
              <div className="islx-ws-gate-item">
                <CheckCircle2 size={13} strokeWidth={1.7} aria-hidden="true" />
                <span>Witness checks</span>
                <span className="chip">
                  {snapshot.witnessHistory.filter((w) => w.ok).length}/{snapshot.witnessHistory.length} passed
                </span>
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* Mission Control Headless Hooks & Authority Approval Queue */}
      <div className="grid grid--2">
        <section className="plate">
          <div className="plate__head">
            <h2>
              <Zap size={13} strokeWidth={1.7} aria-hidden="true" /> Headless IDE &amp; CLI Hooks
            </h2>
            <span className="islx-ws-pill">Mission Control</span>
          </div>
          <p className="muted small" style={{ margin: '0 0 10px' }}>
            Teammates can stay inside Cursor, Claude Code CLI, Codex, or Antigravity while syncing one{' '}
            <code className="islx-ws-mono">.volition/rules.json</code> + locked-path policy and reusing 0-token Verified Skills:
          </p>
          <div className="row" style={{ gap: 8 }}>
            <code className="input islx-ws-mono" style={{ flex: 1, display: 'flex', alignItems: 'center' }}>
              npx islx hook install
            </code>
          </div>
        </section>

        <section className="plate">
          <div className="plate__head">
            <h2>
              <ShieldCheck size={13} strokeWidth={1.7} aria-hidden="true" /> Permissions › Approvals
            </h2>
            <span className={`islx-ws-badge ${snapshot.pendingApprovals.length === 0 ? 'is-hit' : 'is-bad'}`}>
              {snapshot.pendingApprovals.length === 0 ? 'CLEAR' : `${snapshot.pendingApprovals.length} HELD · NO_SHIP`}
            </span>
          </div>
          <p className="muted small" style={{ margin: '0 0 10px' }}>
            Non-waivable <code className="islx-ws-mono">NO_SHIP</code> boundary enforcement with Dual-Key Ed25519 human sign-off and DSSE cryptographic audit receipts.
          </p>
          <div className="islx-ws-gate-list islx-ws-tabular">
            <div className="islx-ws-gate-item">
              <CheckCircle2 size={13} strokeWidth={1.7} aria-hidden="true" />
              <span>Pending Dual-Key approvals</span>
              <span className="chip">{snapshot.pendingApprovals.length} held</span>
            </div>
            <div className="islx-ws-gate-item">
              <CheckCircle2 size={13} strokeWidth={1.7} aria-hidden="true" />
              <span>Signed Ed25519 receipts</span>
              <span className="chip">{economics.verifiedReceiptsCount} sealed</span>
            </div>
          </div>
        </section>
      </div>

      {/* Canonical IPC Bridge Consolidation Status + VibeCheck */}
      <div className="grid grid--2">
        <section className="plate">
          <div className="plate__head">
            <h2>
              <Activity size={13} strokeWidth={1.7} aria-hidden="true" /> IPC bridges
            </h2>
          </div>
          <table className="table islx-ws-tabular">
            <thead>
              <tr>
                <th>Bridge Global</th>
                <th>Status</th>
                <th>Role</th>
              </tr>
            </thead>
            <tbody>
              {snapshot.bridgeMigration.map((item) => (
                <tr key={item.bridgeGlobal}>
                  <td className="islx-ws-mono">{item.bridgeGlobal}</td>
                  <td>
                    <span className={`chip ${item.status === 'CANONICAL_ACTIVE' ? 'chip--hot' : ''}`}>
                      {item.status}
                    </span>
                  </td>
                  <td className="muted small">{item.role}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="plate">
          <div className="plate__head">
            <h2>
              <ShieldCheck size={13} strokeWidth={1.7} aria-hidden="true" /> VibeCheck
            </h2>
            <button
              type="button"
              className="islx-ws-mini-btn"
              disabled={vcBusy}
              onClick={() => {
                setVcBusy(true);
                void client
                  .runVibecheckRepoAssurance({ repoRoot: snapshot.project.repoPath })
                  .finally(() => setVcBusy(false));
              }}
            >
              <RefreshCw size={11} strokeWidth={1.7} aria-hidden="true" /> {vcBusy ? 'Scanning...' : 'Scan Repo'}
            </button>
          </div>

          {vcReport ? (
            <dl className="kv islx-ws-tabular">
              <dt>Decision</dt>
              <dd className="islx-ws-mono">{vcReport.decision}</dd>
              <dt>Indexed / Routes</dt>
              <dd className="islx-ws-mono">
                {vcReport.filesIndexed} files · {vcReport.routesCount} routes · {vcReport.modelsCount} models
              </dd>
              <dt>Security Findings</dt>
              <dd className="islx-ws-mono">
                {vcReport.highSeverityFindings} high · {vcReport.mediumSeverityFindings} medium
              </dd>
              <dt>Summary</dt>
              <dd>{vcReport.regressionSummary}</dd>
            </dl>
          ) : (
            <div className="islx-inspector-empty">
              Scan the repo for security findings and hotspots.
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
