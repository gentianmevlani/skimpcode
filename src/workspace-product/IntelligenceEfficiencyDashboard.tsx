/**
 * Intelligence Efficiency dashboard (SkimpCode v4 workspace page).
 * Dark gray + subtle red; compact; no unsubstantiated subscription multiplier:
 * shows "Insufficient evidence" unless claimStatus === 'measured'. Exportable reports.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { IntelligenceEfficiencyReport, BreakdownRow, EfficiencyFilters, RoutingType } from '../../shared/intelligence-efficiency-ledger';
import { downloadText } from './v4/ui';
import type { V4Ctx } from './v4/model';
import './intelligence-efficiency-dashboard.css';

type ExportFormat = 'json' | 'csv' | 'markdown';

interface EfficiencyBridge {
  intelligenceEfficiencyReport?(opts?: { filters?: EfficiencyFilters; periodStart?: string | null; periodEnd?: string | null; minVerifiedTasks?: number; timePeriod?: 'day' | 'week' | 'month' }): Promise<IntelligenceEfficiencyReport>;
  intelligenceEfficiencyExport?(format: ExportFormat, opts?: { filters?: EfficiencyFilters; periodStart?: string | null; periodEnd?: string | null; timePeriod?: 'day' | 'week' | 'month' }): Promise<{ filename: string; mime: string; content: string }>;
}

function bridge(): EfficiencyBridge | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { islx?: EfficiencyBridge };
  return w.islx ?? null;
}

const fmt = (n: number | null, digits = 3): string => (n === null || n === undefined ? 'not measured' : n.toFixed(digits));
const pct = (n: number | null): string => (n === null ? 'not measured' : `${(n * 100).toFixed(1)}%`);
const int = (n: number | null): string => (n === null ? 'not measured' : Math.round(n).toLocaleString());

const PERIODS = [
  { id: 'day', label: 'Day' },
  { id: 'week', label: 'Week' },
  { id: 'month', label: 'Month' },
] as const;

const ROUTING_FILTERS: readonly { id: RoutingType | ''; label: string }[] = [
  { id: '', label: 'All routing' },
  { id: 'direct', label: 'Direct' },
  { id: 'composition', label: 'Composition' },
  { id: 'hybrid', label: 'Hybrid' },
  { id: 'fallback', label: 'Fallback' },
];

/** `embedded`: inside a Settings section, which supplies the title; the page chrome drops to the action row. */
export function IntelligenceEfficiencyDashboard({ ctx: _ctx, embedded = false }: { readonly ctx?: V4Ctx; readonly embedded?: boolean }) {
  const [report, setReport] = useState<IntelligenceEfficiencyReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [offline, setOffline] = useState(false);
  const [filters, setFilters] = useState({ projectId: '', provider: '', model: '', sessionId: '', periodStart: '', periodEnd: '', routingType: '' as RoutingType | '' });
  const [timePeriod, setTimePeriod] = useState<'day' | 'week' | 'month'>('day');
  const [section, setSection] = useState<'project' | 'provider' | 'model' | 'session' | 'period'>('project');

  const query = useMemo(() => ({
    filters: {
      ...(filters.projectId ? { projectId: filters.projectId } : {}),
      ...(filters.provider ? { provider: filters.provider } : {}),
      ...(filters.model ? { model: filters.model } : {}),
      ...(filters.sessionId ? { sessionId: filters.sessionId } : {}),
      ...(filters.routingType ? { routingType: filters.routingType } : {}),
      ...(filters.periodStart ? { periodStart: `${filters.periodStart}T00:00:00.000Z` } : {}),
      ...(filters.periodEnd ? { periodEnd: `${filters.periodEnd}T23:59:59.999Z` } : {}),
    } satisfies EfficiencyFilters,
    periodStart: filters.periodStart ? `${filters.periodStart}T00:00:00.000Z` : null,
    periodEnd: filters.periodEnd ? `${filters.periodEnd}T23:59:59.999Z` : null,
    timePeriod,
  }), [filters, timePeriod]);

  const load = useCallback(async () => {
    const api = bridge();
    if (!api?.intelligenceEfficiencyReport) { setOffline(true); setReport(null); return; }
    setOffline(false); setBusy(true); setError(null);
    try { setReport(await api.intelligenceEfficiencyReport(query)); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }, [query]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { const t = window.setInterval(() => void load(), 30_000); return () => window.clearInterval(t); }, [load]);

  const exportReport = async (format: ExportFormat) => {
    const api = bridge();
    if (!api?.intelligenceEfficiencyExport) { setError('Report export requires the SkimpCode desktop app.'); return; }
    try {
      const out = await api.intelligenceEfficiencyExport(format, query);
      downloadText(out.filename, out.content, out.mime);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };

  const m = report?.effectiveSubscriptionMultiplier;
  const claimed = m?.status === 'measured' && m.value !== null;
  const reuse = report?.capabilityReuse;
  const acquisition = report?.acquisitionOverhead;
  const amortized = report?.amortizedNetSavings;
  const quality = report?.taskQuality;
  const usage = report?.actualProviderUsage;
  const avoided = report?.estimatedUsageAvoided;

  const breakdownRows: BreakdownRow[] = report
    ? section === 'project' ? [...report.byProject]
      : section === 'provider' ? [...report.byProvider]
        : section === 'model' ? [...report.byModel]
          : section === 'session' ? [...report.bySession]
            : [...report.byTimePeriod]
    : [];

  return (
    <div className={`ie-dash ${embedded ? 'is-embedded' : 'page'}`}>
      <header className="page-head">
        {embedded ? null : (
          <div>
            <div className="eyebrow">Efficiency</div>
            <h1>Intelligence Efficiency</h1>
            <p>Verified coding work per unit of actual provider subscription usage. Counterfactual estimates are labeled; nothing unsubstantiated is claimed.</p>
          </div>
        )}
        <div className="actions">
          <button type="button" className="btn small" disabled={busy} onClick={() => void load()}>{busy ? 'Refreshing…' : 'Refresh'}</button>
          <button type="button" className="btn small" onClick={() => void exportReport('json')}>Export JSON</button>
          <button type="button" className="btn small" onClick={() => void exportReport('csv')}>Export CSV</button>
          <button type="button" className="btn small" onClick={() => void exportReport('markdown')}>Export report</button>
        </div>
      </header>

      {error ? <p className="ie-dash__notice" role="alert">{error}</p> : null}
      {offline ? <p className="ie-dash__notice" role="status">The Intelligence Efficiency ledger bridge is unavailable in this window. Connect the SkimpCode desktop app; no numbers are shown.</p> : null}

      {/* Headline: multiplier shown ONLY when substantiated. */}
      <section className={`ie-dash__hero panel ${claimed ? 'is-measured' : 'is-insufficient'}`} aria-label="Effective subscription multiplier">
        <div className="ie-dash__hero-main">
          <span className="ie-dash__hero-label">Effective subscription multiplier</span>
          {claimed ? (
            <>
              <div className="ie-dash__hero-value">{m!.value!.toFixed(3)}×</div>
              {m!.confidenceInterval ? (
                <div className="ie-dash__hero-ci">
                  95% CI [{fmt(m!.confidenceInterval.low)}, {fmt(m!.confidenceInterval.high)}] · {m!.confidenceInterval.method}
                </div>
              ) : null}
              <div className="ie-dash__hero-meta">
                verified tasks {m!.verifiedTasks} · actual {fmt(m!.actualProviderUsageTotal)} · baseline {m!.baselineProviderUsageTotal ? fmt(m!.baselineProviderUsageTotal.point) : 'not measured'}
                <span className={m!.meetsPrimarySuccessCriterion3x ? 'ie-dash__ok' : 'ie-dash__warn'}>
                  {m!.meetsPrimarySuccessCriterion3x ? 'meets 3× primary success' : 'below 3× primary success'}
                </span>
                <span className={m!.meetsPrimarySuccessCriterion3xConservative ? 'ie-dash__ok' : 'ie-dash__warn'}>
                  {m!.meetsPrimarySuccessCriterion3xConservative ? 'CI lower bound ≥ 3×' : 'CI lower bound < 3×'}
                </span>
              </div>
            </>
          ) : (
            <>
              <div className="ie-dash__hero-value ie-dash__hero-value--muted">Insufficient evidence</div>
              <div className="ie-dash__hero-meta">No subscription multiplier is displayed until measured provider usage + verified work + evidence-backed baseline + sample size are all present.</div>
              {m?.reasons.length ? (
                <ul className="ie-dash__reasons">
                  {m.reasons.slice(0, 8).map((r, i) => <li key={i}>{r}</li>)}
                </ul>
              ) : null}
            </>
          )}
        </div>
        <div className="ie-dash__hero-side">
          <span className="ie-receipt__chip">claim: {report?.claimStatus ?? 'no-data'}</span>
          <span className="ie-receipt__chip">tasks analyzed {report?.tasksAnalyzed ?? 0}</span>
          <span className="ie-receipt__chip">operations {report?.operationsAnalyzed ?? 0}</span>
        </div>
      </section>

      <div className="metric-grid ie-dash__metrics">
        <Metric label="Actual provider usage" value={fmt(usage?.amountTotal ?? null)} sub={usage?.unitMixedWarning ?? 'no records'} />
        <Metric label="Provider-reported cost" value={fmt(usage?.providerReportedCostUsd ?? null, 4)} sub="USD, provider-reported only" />
        <Metric label="Estimated usage avoided" value={fmt(avoided?.providerUnitsPoint ?? null)} sub={`counterfactual [${fmt(avoided?.providerUnitsLow ?? null)}, ${fmt(avoided?.providerUnitsHigh ?? null)}] · not double counted`} />
        <Metric label="Model calls avoided" value={int(report?.modelCallsAvoided ?? null)} sub="verified deterministic execution" />
        <Metric label="Zero-inference operations" value={int(report?.zeroInferenceOperations ?? null)} sub="no provider call; verified output returned" />
        <Metric label="Capability reuse" value={int(reuse?.direct ?? null)} sub={`direct ${reuse?.direct ?? 0} · composition ${reuse?.composition ?? 0} · hybrid ${reuse?.hybrid ?? 0}`} />
        <Metric label="Fallback routing" value={int(reuse?.fallback ?? null)} sub={`reuse rate ${pct(reuse?.reuseRate ?? null)} · verified capability tasks ${reuse?.verifiedCapabilityTasks ?? 0}`} />
        <Metric label="Acquisition overhead" value={fmt(acquisition?.acquisition.providerUsageUnits ?? null)} sub={`acquisition ${fmt(acquisition?.acquisition.providerUsageUnits ?? null)} · compilation ${fmt(acquisition?.compilation.providerUsageUnits ?? null)} · verification ${fmt(acquisition?.verification.providerUsageUnits ?? null)}`} />
      </div>

      <div className="two ie-dash__cols">
        <section className="panel" aria-label="Costs and amortized net savings">
          <div className="panel-head"><h2>Acquisition & amortized net savings</h2></div>
          <div className="panel-body ie-dash__kvs">
            <KV k="Acquisition" v={fmt(acquisition?.acquisition.providerUsageUnits ?? null)} />
            <KV k="Compilation" v={fmt(acquisition?.compilation.providerUsageUnits ?? null)} />
            <KV k="Verification" v={fmt(acquisition?.verification.providerUsageUnits ?? null)} />
            <KV k="Invalidation" v={fmt(acquisition?.invalidation.providerUsageUnits ?? null)} />
            <KV k="Maintenance" v={fmt(acquisition?.maintenance.providerUsageUnits ?? null)} />
            <KV k="Total overhead provider units" v={fmt(acquisition?.totalOverheadProviderUnits ?? null)} />
            <KV k="Total overhead cost (USD)" v={fmt(acquisition?.totalOverheadCostUsd ?? null, 4)} />
            <KV k="Local computational overhead" v={acquisition?.localComputationalOverheadMs === null || acquisition?.localComputationalOverheadMs === undefined ? 'not measured' : `${Math.round(acquisition.localComputationalOverheadMs).toLocaleString()} ms`} />
            <KV k="Overhead measurement kind" v={acquisition?.measurementKind ?? 'unavailable'} />
            <KV k="Gross estimated usage avoided" v={fmt(amortized?.grossEstimatedUsageAvoidedProviderUnits ?? null)} />
            <KV k="Net provider units saved" v={fmt(amortized?.netProviderUnitsSaved ?? null)} />
            <KV k="Net saved confidence" v={amortized?.netProviderUnitsSavedConfidence.low === null || amortized?.netProviderUnitsSavedConfidence.low === undefined ? 'not measured' : `[${fmt(amortized.netProviderUnitsSavedConfidence.low)}, ${fmt(amortized.netProviderUnitsSavedConfidence.high ?? null)}]`} />
            <KV k="Amortized overhead / verified task" v={fmt(amortized?.amortizedOverheadPerVerifiedTask ?? null)} />
            <KV k="Amortized net savings / verified task" v={fmt(amortized?.amortizedNetSavingsPerVerifiedTask ?? null)} />
            <KV k="Status" v={`${amortized?.status ?? 'insufficient-evidence'} (${amortized?.measurementKind ?? 'unavailable'})`} />
          </div>
        </section>

        <section className="panel" aria-label="Quality latency retries rework">
          <div className="panel-head"><h2>Verified work quality</h2></div>
          <div className="panel-body ie-dash__kvs">
            <KV k="Success rate" v={pct(quality?.successRate ?? null)} />
            <KV k="Verified rate" v={pct(quality?.verifiedRate ?? null)} />
            <KV k="Regression-free rate" v={pct(quality?.regressionFreeRate ?? null)} />
            <KV k="Correctness" v={pct(quality?.correctnessOkRate ?? null)} />
            <KV k="Security" v={pct(quality?.securityOkRate ?? null)} />
            <KV k="Maintainability" v={pct(quality?.maintainabilityOkRate ?? null)} />
            <KV k="Task quality" v={pct(quality?.qualityOkRate ?? null)} />
            <KV k="Acceptance pass rate" v={pct(quality?.acceptancePassRate ?? null)} />
            <KV k="Latency p50" v={quality?.latencyMsP50 === null || quality?.latencyMsP50 === undefined ? 'not measured' : `${(quality.latencyMsP50 / 1000).toFixed(1)}s`} />
            <KV k="Latency p95" v={quality?.latencyMsP95 === null || quality?.latencyMsP95 === undefined ? 'not measured' : `${(quality.latencyMsP95 / 1000).toFixed(1)}s`} />
            <KV k="Retries" v={int(quality?.retriesTotal ?? null)} />
            <KV k="Rework" v={int(quality?.reworkTotal ?? null)} />
          </div>
        </section>
      </div>

      {/* Breakdowns + filters */}
      <section className="panel ie-dash__breakdown" aria-label="Breakdowns">
        <div className="panel-head">
          <h2>Efficiency breakdowns</h2>
          <div className="seg" role="group" aria-label="Breakdown dimension">
            {(['project', 'provider', 'model', 'session', 'period'] as const).map((s) => (
              <button key={s} type="button" className={section === s ? 'active' : ''} onClick={() => setSection(s)}>{s === 'period' ? 'time period' : s}</button>
            ))}
          </div>
        </div>
        <div className="panel-body">
          <div className="ie-dash__filters">
            <label>Project<input value={filters.projectId} onChange={(e) => setFilters({ ...filters, projectId: e.target.value })} placeholder="project id" /></label>
            <label>Provider<input value={filters.provider} onChange={(e) => setFilters({ ...filters, provider: e.target.value })} placeholder="claude / codex" /></label>
            <label>Model<input value={filters.model} onChange={(e) => setFilters({ ...filters, model: e.target.value })} placeholder="model" /></label>
            <label>Session<input value={filters.sessionId} onChange={(e) => setFilters({ ...filters, sessionId: e.target.value })} placeholder="session id" /></label>
            <label>From<input type="date" value={filters.periodStart} onChange={(e) => setFilters({ ...filters, periodStart: e.target.value })} /></label>
            <label>To<input type="date" value={filters.periodEnd} onChange={(e) => setFilters({ ...filters, periodEnd: e.target.value })} /></label>
            <label>Routing
              <select value={filters.routingType} onChange={(e) => setFilters({ ...filters, routingType: e.target.value as RoutingType | '' })}>
                {ROUTING_FILTERS.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
              </select>
            </label>
            {section === 'period' ? (
              <label>Period
                <select value={timePeriod} onChange={(e) => setTimePeriod(e.target.value as 'day' | 'week' | 'month')}>
                  {PERIODS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                </select>
              </label>
            ) : null}
          </div>

          {breakdownRows.length === 0 ? <p className="empty">No records match.</p> : (
            <div className="table-wrap">
              <table className="data-table ie-dash__table">
                <thead>
                  <tr><th>{section === 'period' ? 'Period' : section}</th><th>Verified / tasks</th><th>Actual usage</th><th>Avoided (est.)</th><th>Model calls avoided</th><th>Zero-inference</th><th>Multiplier</th><th>p50</th><th>Retries</th><th>Rework</th></tr>
                </thead>
                <tbody>
                  {breakdownRows.slice(0, 100).map((r) => (
                    <tr key={r.key}>
                      <td title={r.key}>{r.key.length > 48 ? `${r.key.slice(0, 45)}…` : r.key}</td>
                      <td>{r.verifiedTasks}/{r.tasks}</td>
                      <td>{fmt(r.actualProviderUsage)}</td>
                      <td>{fmt(r.estimatedUsageAvoided)}</td>
                      <td>{r.modelCallsAvoided}</td>
                      <td>{r.zeroInferenceOperations}</td>
                      <td>{r.effectiveMultiplier.status === 'measured' && r.effectiveMultiplier.value !== null ? `${r.effectiveMultiplier.value.toFixed(2)}×` : 'insufficient evidence'}</td>
                      <td>{r.latencyMsP50 === null ? '—' : `${(r.latencyMsP50 / 1000).toFixed(1)}s`}</td>
                      <td>{r.retries}</td>
                      <td>{r.reworkCount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {/* Evidence */}
      <section className="panel ie-dash__evidence" aria-label="Evidence">
        <div className="panel-head"><h2>Evidence behind every savings claim</h2></div>
        <div className="panel-body">
          {!report?.evidenceSources.length ? <p className="muted">No evidence sources recorded. No savings claims are substantiated.</p> : (
            <ul className="ie-dash__evidence-list">
              {report.evidenceSources.slice(0, 60).map((e, i) => (
                <li key={`${e.id}-${i}`}>
                  <span className="tag accent">{e.kind}</span>
                  {e.independence ? <span className="tag">{e.independence}</span> : null}
                  <strong>{e.id}</strong> {e.description}{e.url ? <a href={e.url} target="_blank" rel="noreferrer">source</a> : null}
                  {e.digestSha256 ? <code className="dim"> {e.digestSha256.slice(0, 16)}…</code> : null}
                </li>
              ))}
            </ul>
          )}
          {report?.warnings.length ? (
            <div className="ie-dash__warnings">
              <h3>Warnings</h3>
              <ul>{report.warnings.slice(0, 12).map((w, i) => <li key={i}>{w}</li>)}</ul>
            </div>
          ) : null}
        </div>
      </section>
    </div>
  );
}

function Metric({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="metric panel ie-dash__metric">
      <div className="metric-label"><span>{label}</span></div>
      <div className="metric-value">{value}</div>
      {sub ? <small>{sub}</small> : null}
    </div>
  );
}

function KV({ k, v }: { k: string; v: string }) {
  return <div className="kv"><span>{k}</span><span>{v}</span></div>;
}
