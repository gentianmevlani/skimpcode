/**
 * SkimpCode 5-Domain Specification, Compiler, Dual-SMT Assurance & Forge Panels (`islx-commercial/ui/IslxStudioPanels.tsx`).
 *
 * Mounted directly inside the unified SkimpCode + Jargonaut desktop shell so every formal verification,
 * 0-token multi-target codegen, permanent surface forge, and Autonomous Collective capability lives
 * side-by-side with Jargonaut's Agent Workspace, Cortex, Shadow Mode, System Care, and Vault.
 */
import { RepairLabPanel } from '../../src/workspace-product/v4/repair-lab';
import { islxDesktop } from '../../src/workspace-product/v4/desktop';
import { useState } from 'react';
import { ControlledWidgetBody, DecisionBadge } from './SurfaceWidgets';
import type {
  AssuranceTier,
  DecisionInspectionReport,
  DesktopPresentationMode,
  LivingEnvironmentSnapshot,
  MultiTargetBuildReport,
  StudioDomain,
  SurfaceWidgetSpec,
} from '../../islx/shared/types';

export interface IslxStudioPanelsProps {
  readonly domain: StudioDomain;
  readonly snapshot: LivingEnvironmentSnapshot;
  readonly builtinMap: Readonly<Record<string, SurfaceWidgetSpec>>;
  readonly specDraft: string;
  readonly setSpecDraft: (next: string) => void;
  readonly decisionReport: DecisionInspectionReport | null;
  readonly setDecisionReport: (next: DecisionInspectionReport | null) => void;
  readonly statusBanner: string | null;
  readonly setStatusBanner: (next: string | null) => void;
  readonly setSnapshot: (next: LivingEnvironmentSnapshot) => void;
  readonly onSelectDomain: (next: StudioDomain) => void;
  readonly onRunGate: (tier: AssuranceTier, customSpec?: string) => Promise<void>;
  readonly onSetMode: (mode: DesktopPresentationMode, domain?: StudioDomain) => void;
}

export function IslxStudioPanels({
  domain,
  snapshot,
  builtinMap,
  specDraft,
  setSpecDraft,
  decisionReport,
  setDecisionReport,
  statusBanner,
  setStatusBanner,
  setSnapshot,
  onSelectDomain,
  onRunGate,
  onSetMode,
}: IslxStudioPanelsProps) {
  const [offlineCheckMsg, setOfflineCheckMsg] = useState<string | null>(null);
  const [buildReport, setBuildReport] = useState<MultiTargetBuildReport | null>(null);
  const [selectedPreviewTarget, setSelectedPreviewTarget] = useState<string>('typescript');
  const repo = snapshot.primaryRepo;

  return (
    <div className="islx-selectable" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {statusBanner ? <div className="islx-card" style={{ padding: '10px 14px' }}>{statusBanner}</div> : null}

      {domain === 'overview' ? (
        <div className="islx-studio-grid">
          <section className="islx-card">
            <strong>Cortex Standing Intelligence</strong>
            <ControlledWidgetBody
              spec={builtinMap['builtin:cortex-briefing']!}
              snapshot={snapshot}
              onRunGate={(t) => void onRunGate(t)}
              onExpandStudio={onSelectDomain}
              onMountForged={(id) => void window.islx?.mountForgedSurface(id)}
              onOpenEditor={(p) => void window.islx?.openInEditor(p)}
            />
          </section>
          <section className="islx-card">
            <strong>Engineering Economics & Intelligence Ledger</strong>
            <ControlledWidgetBody
              spec={builtinMap['builtin:token-economics']!}
              snapshot={snapshot}
              onRunGate={(t) => void onRunGate(t)}
              onExpandStudio={onSelectDomain}
              onMountForged={(id) => void window.islx?.mountForgedSurface(id)}
              onOpenEditor={(p) => void window.islx?.openInEditor(p)}
            />
          </section>

          {repo && <section className="islx-card v4" style={{ gridColumn: '1 / -1' }}>
            <strong>Repair Lab</strong>
            <RepairLabPanel key={repo.repoRoot} project={repo.repoRoot} bridge={islxDesktop()} />
          </section>}
        </div>
      ) : null}

      {domain === 'build' ? (
        <div className="islx-studio-grid">
          <section className="islx-card">
            <div className="islx-row">
              <strong>Specification & Structural Decision Cards (.islx)</strong>
              <span className={`islx-badge ${decisionReport?.authorized ? 'islx-badge--ship' : 'islx-badge--review'}`}>
                {decisionReport?.authorized ? 'Approved · Owner-Signed' : 'Inferred · Unapproved'}
              </span>
            </div>
            <div className="islx-row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <span className="islx-muted" style={{ fontSize: 11.5 }}>Reference blueprints:</span>
              {(['wasm-kernel', 'ledger', 'codec', 'kv', 'vm'] as const).map((tpl) => (
                <button
                  key={tpl}
                  type="button"
                  className="islx-btn islx-btn--xs"
                  data-load-template={tpl}
                  onClick={() =>
                    void window.islx?.loadReferenceSpec(tpl).then((src) => {
                      const text = String(src ?? '');
                      setSpecDraft(text);
                      setBuildReport(null);
                      void window.islx?.inspectDecisions(text).then((r) => setDecisionReport(r as DecisionInspectionReport));
                    })
                  }
                >
                  Load {tpl.toUpperCase()}
                </button>
              ))}
              <button
                type="button"
                className="islx-btn islx-btn--xs"
                onClick={() =>
                  void window.islx?.inspectDecisions(specDraft).then((r) => setDecisionReport(r as DecisionInspectionReport))
                }
              >
                Inspect Hazards
              </button>
            </div>
            <textarea
              value={specDraft}
              onChange={(e) => setSpecDraft(e.target.value)}
              placeholder="domain PaymentService { ... }"
              className="islx-mono"
              style={{
                minHeight: 165,
                padding: 12,
                borderRadius: 10,
                background: 'rgba(0,0,0,0.35)',
                color: '#f8fafc',
                border: '1px solid rgba(255,255,255,0.12)',
              }}
            />

            {decisionReport?.cards.map((card) => (
              <div className="islx-list-item" key={card.id} data-decision-card={card.id}>
                <div className="islx-row">
                  <strong>{card.title}</strong>
                  <span
                    className={`islx-badge ${
                      card.approvalStatus === 'owner-signed'
                        ? 'islx-badge--ship'
                        : card.approvalStatus === 'signature-replay-rejected'
                          ? 'islx-badge--noship'
                          : 'islx-badge--review'
                    }`}
                  >
                    {card.approvalStatus}
                  </span>
                </div>
                <div className="islx-muted" style={{ fontSize: 11.5 }}>{card.reason}</div>
                <div className="islx-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  {card.options.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      className="islx-btn islx-btn--xs"
                      data-approve-option={`${card.id}:${opt}`}
                      aria-pressed={card.selectedChoice === opt && card.approvalStatus === 'owner-signed'}
                      onClick={() =>
                        void window.islx
                          ?.approveDecision({ specSource: specDraft, decisionId: card.id, choice: opt })
                          .then((res) => {
                            const r = res as {
                              inspection: DecisionInspectionReport;
                              snapshot: LivingEnvironmentSnapshot;
                            };
                            setDecisionReport(r.inspection);
                            setSnapshot(r.snapshot);
                            setStatusBanner(`Signed Ed25519 owner approval for "${card.id}" → ${opt}.`);
                          })
                      }
                    >
                      {card.selectedChoice === opt && card.approvalStatus === 'owner-signed' ? `✓ ${opt}` : `Sign: ${opt}`}
                    </button>
                  ))}
                </div>
              </div>
            ))}

            <div className="islx-row" style={{ flexWrap: 'wrap', gap: 8 }}>
              <button
                type="button"
                className="islx-btn"
                onClick={() => repo && void window.islx?.openInEditor(repo.repoRoot)}
              >
                Open in Cursor / VS Code
              </button>
              <button
                type="button"
                className="islx-btn"
                data-compile-targets="true"
                onClick={() =>
                  void window.islx?.compileMultiTarget({ specSource: specDraft }).then((res) => {
                    const r = res as { build: MultiTargetBuildReport; snapshot: LivingEnvironmentSnapshot };
                    setBuildReport(r.build);
                    setSnapshot(r.snapshot);
                    setStatusBanner(
                      r.build.ok
                        ? `Compiled ${r.build.targets.length} verified targets (TS · Py · Rust · Wasm · EVM) with 0 LLM tokens.`
                        : `Build blocked: ${r.build.errors[0] ?? 'Resolve structural hazards first.'}`,
                    );
                  })
                }
              >
                Compile 5 Targets (0 Tokens)
              </button>
              <button
                type="button"
                className="islx-btn islx-btn--primary"
                onClick={() => {
                  onSelectDomain('verify');
                  void onRunGate('verified', specDraft);
                }}
              >
                Verify Spec & Challenger
              </button>
            </div>

            {buildReport ? (
              <div className="islx-list-item" data-build-report={buildReport.ok ? 'ok' : 'blocked'}>
                <div className="islx-row">
                  <strong>Zero-Token Multi-Target Output ({buildReport.domain})</strong>
                  <span className={`islx-badge ${buildReport.ok ? 'islx-badge--ship' : 'islx-badge--noship'}`}>
                    {buildReport.ok
                      ? `${buildReport.targets.filter((t) => t.ok).length}/${buildReport.targets.length} TARGETS VALID`
                      : 'BLOCKED'}
                  </span>
                </div>
                {buildReport.errors.length > 0 ? (
                  <div className="islx-muted" style={{ fontSize: 11.5 }}>{buildReport.errors.join(' · ')}</div>
                ) : (
                  <>
                    <div className="islx-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                      {buildReport.targets.map((art) => (
                        <button
                          key={art.target}
                          type="button"
                          className="islx-btn islx-btn--xs"
                          aria-pressed={selectedPreviewTarget === art.target}
                          onClick={() => setSelectedPreviewTarget(art.target)}
                        >
                          {art.fileName} ({art.compileMs}ms)
                        </button>
                      ))}
                    </div>
                    {(() => {
                      const activeArt =
                        buildReport.targets.find((t) => t.target === selectedPreviewTarget) ?? buildReport.targets[0];
                      return activeArt ? (
                        <pre
                          className="islx-mono"
                          style={{
                            margin: 0,
                            padding: 10,
                            borderRadius: 8,
                            background: 'rgba(0,0,0,0.4)',
                            fontSize: 11,
                            maxHeight: 160,
                            overflowY: 'auto',
                            whiteSpace: 'pre-wrap',
                          }}
                        >
                          {activeArt.preview}
                        </pre>
                      ) : null;
                    })()}
                  </>
                )}
              </div>
            ) : null}
          </section>

        </div>
      ) : null}

      {domain === 'verify' ? (
        <div className="islx-studio-grid">
          <section className="islx-card">
            <strong>Graduated Assurance Gate (FAST · VERIFIED · CRITICAL)</strong>
            <ControlledWidgetBody
              spec={builtinMap['builtin:verification-matrix']!}
              snapshot={snapshot}
              onRunGate={(t) => void onRunGate(t, specDraft || undefined)}
              onExpandStudio={onSelectDomain}
              onMountForged={(id) => void window.islx?.mountForgedSurface(id)}
              onOpenEditor={(p) => void window.islx?.openInEditor(p)}
            />
          </section>
          <section className="islx-card">
            <strong>Tamper-Evident DSSE Receipts (Offline Verifiable)</strong>
            {offlineCheckMsg ? <div className="islx-badge islx-badge--ship">{offlineCheckMsg}</div> : null}
            {snapshot.receipts.slice(0, 5).map((r) => (
              <div className="islx-list-item" key={r.receiptId}>
                <div className="islx-row">
                  <span className="islx-mono">{r.receiptId}</span>
                  <DecisionBadge decision={r.payload.decision} />
                </div>
                <div className="islx-row">
                  <span className="islx-muted" style={{ fontSize: 11 }}>
                    seq #{r.chain.seq} · tier {r.payload.tier.toUpperCase()} · {r.payload.elapsedMs}ms
                  </span>
                  <button
                    type="button"
                    className="islx-btn islx-btn--xs"
                    onClick={() =>
                      void window.islx?.verifyReceiptOffline(r).then((res) => {
                        const v = res as { valid: boolean; reasons: string[] };
                        setOfflineCheckMsg(`${r.receiptId}: ${v.valid ? 'VALID' : 'INVALID'} (${v.reasons[0] ?? ''})`);
                      })
                    }
                  >
                    Verify Offline
                  </button>
                </div>
              </div>
            ))}
          </section>
        </div>
      ) : null}

      {domain === 'forge' ? (
        <div className="islx-studio-grid">
          <section className="islx-card">
            <strong>Permanent Forged Surfaces & Verified Packages</strong>
            <ControlledWidgetBody
              spec={builtinMap['builtin:forge-library']!}
              snapshot={snapshot}
              onRunGate={(t) => void onRunGate(t)}
              onExpandStudio={onSelectDomain}
              onMountForged={(id) => {
                void window.islx?.mountForgedSurface(id).then((s) => {
                  setSnapshot(s as LivingEnvironmentSnapshot);
                  onSetMode('living');
                });
              }}
              onOpenEditor={(p) => void window.islx?.openInEditor(p)}
            />
          </section>
        </div>
      ) : null}

      {domain === 'projects' ? (
        <div className="islx-studio-grid">
          <section className="islx-card">
            <strong>Connected Repository Onboarding Evidence</strong>
            {repo ? (
              <>
                <div className="islx-row">
                  <strong>{repo.repoRoot}</strong>
                  <span className="islx-badge islx-badge--ship">
                    Working tree untouched: {String(repo.workingTreeUnchanged)}
                  </span>
                </div>
                <div className="islx-muted" style={{ fontSize: 12 }}>
                  Measured onboarding time: {repo.timingsMs.total}ms (Git {repo.timingsMs.gitSnapshot}ms · Graph{' '}
                  {repo.timingsMs.codeGraph}ms · Integrity {repo.timingsMs.integrityScan}ms · Absorb{' '}
                  {repo.timingsMs.candidateAbsorb}ms)
                </div>
                {repo.findings.items.slice(0, 6).map((f, idx) => (
                  <div className="islx-list-item" key={f.fingerprint + idx}>
                    <div className="islx-row">
                      <span className="islx-mono">{f.file}:{f.line}</span>
                      <span className={`islx-badge ${f.blocking ? 'islx-badge--noship' : ''}`}>
                        {f.ruleId} · {f.severity}
                      </span>
                    </div>
                    <div className="islx-muted" style={{ fontSize: 11.5 }}>{f.message}</div>
                  </div>
                ))}
              </>
            ) : null}
          </section>
          <section className="islx-card">
            <strong>Developer Environment Hygiene</strong>
            <ControlledWidgetBody
              spec={builtinMap['builtin:dev-hygiene']!}
              snapshot={snapshot}
              onRunGate={(t) => void onRunGate(t)}
              onExpandStudio={onSelectDomain}
              onMountForged={(id) => void window.islx?.mountForgedSurface(id)}
              onOpenEditor={(p) => void window.islx?.openInEditor(p)}
            />
          </section>
        </div>
      ) : null}
    </div>
  );
}
