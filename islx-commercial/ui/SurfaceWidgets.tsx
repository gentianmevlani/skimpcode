/**
 * Controlled React Surface Component Registry (`islx/ui/SurfaceWidgets.tsx`).
 *
 * Every desktop widget renders strictly through these audited components with explicit
 * data-port provenance banners—never executing untrusted HTML or `<script>` strings.
 */
import { useState } from 'react';
import type {
  AssuranceTier,
  LivingEnvironmentSnapshot,
  ReleaseDecision,
  StudioDomain,
  SurfaceWidgetSpec,
} from '../../islx/shared/types';

export function DecisionBadge({ decision }: { readonly decision: ReleaseDecision }) {
  const cls =
    decision === 'SHIP'
      ? 'islx-badge islx-badge--ship'
      : decision === 'REVIEW'
        ? 'islx-badge islx-badge--review'
        : 'islx-badge islx-badge--noship';
  return <span className={cls}>{decision}</span>;
}

const fmtBytes = (n: number | null): string => {
  if (n === null || !Number.isFinite(n)) return '—';
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.round(n / 1024)} KB`;
};

export interface WidgetRendererProps {
  readonly spec: SurfaceWidgetSpec;
  readonly snapshot: LivingEnvironmentSnapshot;
  readonly onRunGate: (tier: AssuranceTier) => void;
  readonly onExpandStudio: (domain: StudioDomain) => void;
  readonly onMountForged: (id: string) => void;
  readonly onOpenEditor: (path: string) => void;
}

export function ProvenanceLine({ spec, snapshot }: { readonly spec: SurfaceWidgetSpec; readonly snapshot: LivingEnvironmentSnapshot }) {
  const label: Record<SurfaceWidgetSpec['dataPort'], string> = {
    'cortex.overview': 'Live · Cortex deterministic observer',
    'agents.live': 'Live · Claude Code & Codex transcripts',
    'repo.onboarding': `Live · ${snapshot.primaryRepo?.repoName ?? 'Git'} AST & VibeCheck`,
    'gate.latest': `Live · Receipt ${snapshot.verification.latestReceiptId?.slice(0, 12) ?? 'unsealed'}`,
    'forge.catalog': 'Live · Local Ed25519 Forge registry',
    'economics.ledger': 'Live · Measured local execution ledger',
    'hygiene.storage': 'Live · Volume & Git worktree statfs',
    'notes.local': 'Local · Workspace scratchpad',
  };
  return <div className="islx-widget__provenance">{label[spec.dataPort]}</div>;
}

export function ControlledWidgetBody({
  spec,
  snapshot,
  onRunGate,
  onExpandStudio,
  onMountForged,
  onOpenEditor,
}: WidgetRendererProps) {
  const [noteText, setNoteText] = useState<string>(
    typeof spec.config?.initialBody === 'string' ? spec.config.initialBody : 'Capture architectural invariants or session reminders here.',
  );

  switch (spec.kind) {
    case 'active-agents': {
      const sessions = snapshot.agents.sessions.slice(0, 3);
      const tasks = snapshot.orchestration?.tasks.slice(0, 2) ?? [];
      return (
        <>
          <div className="islx-row">
            <span>
              <strong>{snapshot.agents.activeCount}</strong> active · <strong>{tasks.length}</strong> governed worktrees
            </span>
            <button className="islx-btn islx-btn--xs" onClick={() => onExpandStudio('build')}>
              Orchestrate
            </button>
          </div>
          {tasks.map((t) => (
            <div className="islx-list-item" key={t.taskId}>
              <div className="islx-row">
                <strong>{t.title}</strong>
                <DecisionBadge decision={t.gateDecision} />
              </div>
              <div className="islx-mono islx-muted">
                {t.status} · {t.branch} · {t.changedFiles.length} file(s)
              </div>
            </div>
          ))}
          {sessions.length === 0 && tasks.length === 0 ? (
            <div className="islx-muted">No recent Claude Code or Codex sessions observed on this Mac.</div>
          ) : (
            sessions.map((s) => (
              <div className="islx-list-item" key={s.provider + s.id}>
                <div className="islx-row">
                  <strong>{s.provider}</strong>
                  <span className={`islx-badge ${s.status === 'active' ? 'islx-badge--ship' : ''}`}>{s.status}</span>
                </div>
                <div className="islx-mono islx-muted">{s.cwd ?? `session ${s.id}`}</div>
              </div>
            ))
          )}
        </>
      );
    }

    case 'repo-assurance': {
      const repo = snapshot.primaryRepo;
      if (!repo) return <div className="islx-muted">No repository connected.</div>;
      return (
        <>
          <div className="islx-row">
            <div>
              <strong>{repo.repoName}</strong>{' '}
              <span className="islx-mono islx-muted">({repo.branch ?? 'detached'})</span>
            </div>
            <DecisionBadge decision={snapshot.verification.latestDecision} />
          </div>
          <div className="islx-row islx-muted" style={{ fontSize: '11.5px' }}>
            <span>{repo.architecture.language.value} ({repo.architecture.language.provenance})</span>
            <span>{repo.graphSummary.files} files · {repo.findings.blockingCount} blockers</span>
          </div>
          <div className="islx-list-item islx-selectable">
            <div style={{ fontWeight: 600, fontSize: '12px' }}>{repo.recommendedNextAction.title}</div>
            <div className="islx-muted" style={{ fontSize: '11.5px' }}>{repo.recommendedNextAction.rationale}</div>
          </div>
          <div className="islx-row">
            <button className="islx-btn islx-btn--xs" onClick={() => onOpenEditor(repo.repoRoot)}>
              Open in Editor
            </button>
            <button className="islx-btn islx-btn--xs islx-btn--primary" onClick={() => onExpandStudio('verify')}>
              Inspect Gate
            </button>
          </div>
        </>
      );
    }

    case 'verification-matrix': {
      const gate = snapshot.latestGate;
      return (
        <>
          <div className="islx-row">
            <span>
              <strong>{snapshot.verification.satisfiedCount}/{snapshot.verification.totalCount}</strong> obligations satisfied
            </span>
            <DecisionBadge decision={snapshot.verification.latestDecision} />
          </div>
          <div className="islx-row" style={{ gap: 6 }}>
            {(['fast', 'verified', 'critical'] as const).map((t) => (
              <button
                key={t}
                className="islx-btn islx-btn--xs"
                aria-pressed={gate?.tier === t}
                onClick={() => onRunGate(t)}
              >
                Run {t.toUpperCase()}
              </button>
            ))}
          </div>
          {(gate?.obligations ?? []).slice(0, 4).map((ob) => (
            <div className="islx-list-item" key={ob.id}>
              <div className="islx-row">
                <span style={{ fontWeight: 500 }}>{ob.title}</span>
                <span className={`islx-badge ${ob.passed ? 'islx-badge--ship' : 'islx-badge--noship'}`}>
                  {ob.epistemic}
                </span>
              </div>
              <div className="islx-muted" style={{ fontSize: '11px' }}>{ob.detail}</div>
            </div>
          ))}
        </>
      );
    }

    case 'cortex-briefing': {
      return (
        <>
          <div className="islx-row">
            <span>
              <strong>{snapshot.cortex.attentionCount}</strong> evidence-backed item(s)
            </span>
            <button className="islx-btn islx-btn--xs" onClick={() => onExpandStudio('overview')}>
              Full Briefing
            </button>
          </div>
          {snapshot.cortex.items.length === 0 ? (
            <div className="islx-list-item">
              <strong>Environment clean</strong>
              <span className="islx-muted">All observed branches and gates are consistent.</span>
            </div>
          ) : (
            snapshot.cortex.items.map((item) => (
              <div className="islx-list-item" key={item.id}>
                <div className="islx-row">
                  <strong>{item.title}</strong>
                  <span className="islx-badge">{item.provenance}</span>
                </div>
                <div className="islx-muted" style={{ fontSize: '11.5px' }}>{item.detail}</div>
              </div>
            ))
          )}
        </>
      );
    }

    case 'forge-library': {
      return (
        <>
          <div className="islx-row">
            <span>
              <strong>{snapshot.forge.totalCapabilities}</strong> verified packages ·{' '}
              <strong>{snapshot.forge.forgedSurfaces.length}</strong> saved surfaces
            </span>
            <button className="islx-btn islx-btn--xs" onClick={() => onExpandStudio('forge')}>
              Open Forge
            </button>
          </div>
          {snapshot.forge.forgedSurfaces.slice(0, 2).map((surf) => (
            <div className="islx-list-item" key={surf.id}>
              <div className="islx-row">
                <strong>{surf.title}</strong>
                <button className="islx-btn islx-btn--xs" onClick={() => onMountForged(surf.id)}>
                  Reopen (0 tok)
                </button>
              </div>
              <div className="islx-mono islx-muted">islx-surface/v1 · {surf.envelopeSha256.slice(0, 12)}…</div>
            </div>
          ))}
          {snapshot.forge.builtInCapabilities.slice(0, 2).map((cap) => (
            <div className="islx-list-item" key={cap.id}>
              <div className="islx-row">
                <strong>{cap.title}</strong>
                <span className="islx-badge">{cap.kind} · 0 tok</span>
              </div>
              <div className="islx-muted" style={{ fontSize: '11px' }}>{cap.summary}</div>
            </div>
          ))}
        </>
      );
    }

    case 'token-economics': {
      const extSnap = snapshot as LivingEnvironmentSnapshot & {
        runtimeIdentity?: string;
        intelligenceLedger?: {
          totalCapabilityExecutions: number;
          modelCallsAvoided: number;
          savings: { actualBilledSavingsUsd: number; netEstimatedApiEquivalentSavingsUsd: number };
        };
      };
      const ledger = extSnap.intelligenceLedger;
      return (
        <>
          <div className="islx-row">
            <div>
              <div className="islx-muted" style={{ fontSize: '11px' }}>Capability Runs</div>
              <div style={{ fontSize: '20px', fontWeight: 700 }} data-ledger-cap-runs="true">
                {ledger ? ledger.totalCapabilityExecutions : snapshot.economics.forgeZeroTokenRuns}
              </div>
            </div>
            <div>
              <div className="islx-muted" style={{ fontSize: '11px' }}>Calls Avoided</div>
              <div style={{ fontSize: '20px', fontWeight: 700 }} data-ledger-calls-avoided="true">
                {ledger ? ledger.modelCallsAvoided : 0}
              </div>
            </div>
            <div>
              <div className="islx-muted" style={{ fontSize: '11px' }}>Billed / Net API Eq</div>
              <div style={{ fontSize: '15px', fontWeight: 700 }} data-ledger-savings="true">
                ${(ledger?.savings.actualBilledSavingsUsd ?? 0).toFixed(2)} / ${(ledger?.savings.netEstimatedApiEquivalentSavingsUsd ?? 0).toFixed(3)}
              </div>
            </div>
          </div>
          <div className="islx-muted" style={{ fontSize: '11px' }}>
            {extSnap.runtimeIdentity ?? 'islx-commercial-rc'} · Subscription CLI runs report $0.00 billed savings; API-equivalent net deducts all verification cost.
          </div>
        </>
      );
    }

    case 'dev-hygiene': {
      return (
        <>
          <div className="islx-row">
            <div>
              <div className="islx-muted" style={{ fontSize: '11px' }}>Available Volume</div>
              <div style={{ fontSize: '20px', fontWeight: 650 }}>{fmtBytes(snapshot.system.freeBytes)}</div>
            </div>
            <div>
              <div className="islx-muted" style={{ fontSize: '11px' }}>Git Worktrees</div>
              <div style={{ fontSize: '20px', fontWeight: 650 }}>{snapshot.system.worktreeCount}</div>
            </div>
          </div>
          <div className="islx-muted" style={{ fontSize: '11.5px' }}>
            Scans are strictly read-only. Worktree & build-cache cleanup runs only behind owner-approved staging in Projects.
          </div>
        </>
      );
    }

    case 'spec-decisions': {
      const cands = snapshot.primaryRepo?.candidateRequirements ?? [];
      return (
        <>
          <div className="islx-row">
            <span>
              <strong>{cands.length}</strong> absorbed module draft(s)
            </span>
            <button className="islx-btn islx-btn--xs" onClick={() => onExpandStudio('build')}>
              Sign Decisions
            </button>
          </div>
          {cands.length === 0 ? (
            <div className="islx-muted">Connect a TS/Python/Rust repo to extract candidate .islx specifications.</div>
          ) : (
            cands.map((c) => (
              <div className="islx-list-item" key={c.sourceFile}>
                <div className="islx-row">
                  <strong className="islx-mono">{c.sourceFile}</strong>
                  <span className="islx-badge">{c.unresolvedHazards.length} hazards</span>
                </div>
                {c.unresolvedHazards[0] ? (
                  <div className="islx-muted" style={{ fontSize: '11px' }}>
                    Blocking decision: <span className="islx-mono">{c.unresolvedHazards[0].id}</span>
                  </div>
                ) : (
                  <div className="islx-muted" style={{ fontSize: '11px' }}>Archetype: {c.archetype}</div>
                )}
              </div>
            ))
          )}
        </>
      );
    }

    case 'lens-diff': {
      const md = snapshot.latestGate?.lensMarkdown;
      return (
        <>
          <div className="islx-row">
            <span>Semantic Behavioral Summary</span>
            <button className="islx-btn islx-btn--xs" onClick={() => onExpandStudio('verify')}>
              Full Lens
            </button>
          </div>
          <pre
            className="islx-mono islx-selectable"
            style={{
              margin: 0,
              padding: 10,
              borderRadius: 10,
              background: 'rgba(0,0,0,0.28)',
              whiteSpace: 'pre-wrap',
              fontSize: '11px',
              maxHeight: 170,
              overflowY: 'auto',
            }}
          >
            {md || 'Run VERIFIED or CRITICAL assurance with an .islx specification to render the compressed Behavioral Lens.'}
          </pre>
        </>
      );
    }

    case 'markdown-note': {
      return (
        <textarea
          value={noteText}
          onChange={(e) => setNoteText(e.target.value)}
          aria-label="Engineering Notes"
          style={{
            width: '100%',
            flex: 1,
            resize: 'none',
            border: '1px solid var(--islx-border)',
            borderRadius: 10,
            padding: 10,
            background: 'var(--islx-surface-subtle)',
            color: 'var(--islx-ink)',
            fontFamily: 'var(--islx-font-sans)',
            fontSize: '12.5px',
          }}
        />
      );
    }
  }
}
