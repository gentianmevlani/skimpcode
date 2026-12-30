import { useMemo, useState, type FormEvent } from 'react';
import { Box, Cpu, Layers, Play, Search, ShieldCheck, Sparkles, Workflow, Zap } from 'lucide-react';
import {
  ASSURANCE_CLASS_LABELS,
  assuranceToneClass,
  mapAssuranceTierToClass,
  type Meridian3dReport,
  type PermissionScope,
  type WorkspaceHostClient,
  type WorkspaceSnapshot,
} from './workspaceClient';

type PackFilterId =
  | 'all'
  | 'growth-intelligence'
  | 'ability-pack-vibecheck'
  | 'ability-pack-3d-studio'
  | 'exo-skills'
  | 'workspace-crystallized';

const PACK_FILTERS: readonly { readonly id: PackFilterId; readonly label: string }[] = [
  { id: 'all', label: 'All Capabilities' },
  { id: 'workspace-crystallized', label: 'Crystallized' },
  { id: 'growth-intelligence', label: 'Growth' },
  { id: 'ability-pack-vibecheck', label: 'VibeCheck' },
  { id: 'ability-pack-3d-studio', label: '3D Studio' },
  { id: 'exo-skills', label: 'Exo Skills' },
];

export function CapabilitiesSurface({
  client,
  snapshot,
  onRunInStage,
}: {
  readonly client: WorkspaceHostClient;
  readonly snapshot: WorkspaceSnapshot;
  readonly onRunInStage: () => void;
}) {
  const [probeIntent, setProbeIntent] = useState('Compute deterministic SLA credit');
  const [probeScope, setProbeScope] = useState<PermissionScope>('read_only');
  const [filterText, setFilterText] = useState('');
  const [packFilter, setPackFilter] = useState<PackFilterId>('all');

  const [meridianBrand, setMeridianBrand] = useState('Meridian Precision');
  const [meridianPreset, setMeridianPreset] = useState<Meridian3dReport['preset']>('obsidian-gold');
  const [meridianBusy, setMeridianBusy] = useState(false);
  const [skillBusyId, setSkillBusyId] = useState<string | null>(null);

  const [newCapId, setNewCapId] = useState('workspace.clearing_fee_bps');
  const [newTitle, setNewTitle] = useState('Compute clearing fee basis points in cents');
  const [newJs, setNewJs] = useState(
    '({ amountCents = 100000, bps = 25 }) => ({ feeCents: Math.floor((Number(amountCents) * Number(bps)) / 10000) })',
  );
  const [promoMsg, setPromoMsg] = useState<string | null>(null);
  const [promoErr, setPromoErr] = useState<string | null>(null);

  const probeResult = useMemo(
    () => client.resolveIntentPreview(probeIntent, { callerScope: probeScope }),
    [client, probeIntent, probeScope, snapshot],
  );

  const exoSkills = useMemo(
    () => snapshot.capabilities.filter((c) => c.packId === 'exo-skills'),
    [snapshot.capabilities],
  );

  const filteredCaps = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    return snapshot.capabilities.filter((c) => {
      if (packFilter !== 'all' && c.packId !== packFilter) return false;
      if (!q) return true;
      return (
        c.capabilityId.toLowerCase().includes(q) ||
        c.title.toLowerCase().includes(q) ||
        (c.packId ?? '').toLowerCase().includes(q) ||
        c.domainFacets.some((d) => d.toLowerCase().includes(q))
      );
    });
  }, [filterText, packFilter, snapshot.capabilities]);

  const handleRunSkill = async (skillId: string) => {
    setSkillBusyId(skillId);
    try {
      await client.runExoSkill(skillId);
    } finally {
      setSkillBusyId(null);
    }
  };

  const handleBuildMeridian = async (e: FormEvent) => {
    e.preventDefault();
    setMeridianBusy(true);
    try {
      await client.generateMeridian3dLanding({ brandName: meridianBrand, preset: meridianPreset });
    } finally {
      setMeridianBusy(false);
    }
  };

  const handlePromote = async (e: FormEvent) => {
    e.preventDefault();
    setPromoErr(null);
    setPromoMsg(null);
    const res = await client.crystallizeFromTask({
      capabilityId: newCapId,
      title: newTitle,
      candidateJs: newJs,
    });
    if (!res.ok) {
      setPromoErr(res.error ?? 'Failed 12-step admission pipeline.');
      return;
    }
    setPromoMsg(
      `Admitted ${res.capability?.key} (${ASSURANCE_CLASS_LABELS[res.capability?.assuranceClass ?? 'BOUNDED_VERIFICATION']}) into @islx/capability-resolver.`,
    );
  };

  return (
    <div className="islx-ws-page">
      <header className="page-head">
        <div>
          <h1>Capabilities</h1>
        </div>
        <div className="page-head__actions">
          <button
            type="button"
            className="islx-ws-mini-btn"
            onClick={() => client.toggleSentinelDrift()}
          >
            {snapshot.sentinel.valid ? 'Simulate drift' : 'Restore sentinel'}
          </button>
        </div>
      </header>

      <div className="grid grid--2">
        <section className="plate">
          <div className="plate__head">
            <h2>
              <Search size={13} strokeWidth={1.7} aria-hidden="true" /> Resolution probe
            </h2>
            <span className={`islx-ws-badge ${probeResult.ok ? 'is-hit' : 'is-review'}`}>
              {probeResult.decision}
            </span>
          </div>

          <div className="stack islx-ws-tabular">
            <label className="field">
              <span>Intent</span>
              <input
                className="input"
                value={probeIntent}
                onChange={(e) => setProbeIntent(e.target.value)}
                placeholder="Describe an intent"
              />
            </label>

            <label className="field">
              <span>Scope</span>
              <select
                className="select"
                value={probeScope}
                onChange={(e) => setProbeScope(e.target.value as PermissionScope)}
              >
                <option value="pure">pure</option>
                <option value="read_only">read_only</option>
                <option value="workspace_write">workspace_write</option>
                <option value="approval_gated">approval_gated</option>
                <option value="privileged">privileged</option>
              </select>
            </label>

            <dl className="kv">
              <dt>Resolution Code</dt>
              <dd className="islx-ws-mono">{probeResult.code}</dd>
              <dt>Matched Capability</dt>
              <dd className="islx-ws-mono">{probeResult.capability?.key ?? 'abstained'}</dd>
              <dt>Confidence / Margin</dt>
              <dd className="islx-ws-mono">
                {probeResult.confidence} / margin {probeResult.contrastiveMargin} ({probeResult.latencyMs} ms)
              </dd>
              <dt>6-Axis Sentinel</dt>
              <dd className="islx-ws-mono">
                {probeResult.sentinelFresh ? 'Fresh (0 invalidated axes)' : `Invalidated (${snapshot.sentinel.code})`}
              </dd>
            </dl>

            {probeResult.reason ? <p className="notice">{probeResult.reason}</p> : null}
          </div>
        </section>

        <section className="plate">
          <div className="plate__head">
            <h2>
              <Sparkles size={13} strokeWidth={1.7} aria-hidden="true" /> Admit a capability
            </h2>
            <span className="islx-ws-mono islx-ws-muted islx-ws-tabular" style={{ fontSize: 11 }}>
              {snapshot.crystallizationQueue.length} queued
            </span>
          </div>

          <form className="stack" onSubmit={(e) => void handlePromote(e)}>
            <label className="field">
              <span>Capability ID</span>
              <input className="input islx-ws-mono" value={newCapId} onChange={(e) => setNewCapId(e.target.value)} />
            </label>
            <label className="field">
              <span>Title</span>
              <input className="input" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} />
            </label>
            <label className="field">
              <span>Function</span>
              <textarea
                className="textarea islx-ws-mono"
                rows={3}
                value={newJs}
                onChange={(e) => setNewJs(e.target.value)}
              />
            </label>
            {promoErr ? <p className="error">{promoErr}</p> : null}
            {promoMsg ? <p className="notice">{promoMsg}</p> : null}
            <div className="row">
              <button type="submit" className="islx-stage-btn is-ember">
                <Zap size={12} strokeWidth={1.75} aria-hidden="true" /> Verify and admit
              </button>
              <button type="button" className="islx-stage-btn" onClick={onRunInStage}>
                Run in Stage
              </button>
            </div>
          </form>
        </section>
      </div>

      {/* Registered Capabilities & Cross-Model Provenance */}
      <section className="plate">
        <div className="plate__head">
          <h2>
            <Layers size={13} strokeWidth={1.7} aria-hidden="true" /> Registry ({filteredCaps.length})
          </h2>
          <input
            type="search"
            className="islx-ws-field-input"
            style={{ maxWidth: 240 }}
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Filter"
            aria-label="Filter capabilities"
          />
        </div>

        <div className="islx-ws-pack-tabs" role="tablist" aria-label="Filter by ability pack">
          {PACK_FILTERS.map((pack) => (
            <button
              key={pack.id}
              type="button"
              role="tab"
              aria-selected={packFilter === pack.id}
              className={`islx-ws-chip-btn ${packFilter === pack.id ? 'is-active' : ''}`}
              onClick={() => setPackFilter(pack.id)}
            >
              {pack.label}
            </button>
          ))}
        </div>

        <div className="islx-cap-grid islx-ws-tabular">
          {filteredCaps.map((cap) => {
            const cls = cap.assuranceClass ?? mapAssuranceTierToClass(cap.assuranceTier);
            return (
              <article key={cap.key} className="islx-cap-card">
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <strong className="islx-ws-mono">{cap.capabilityId}</strong>
                  <span className="islx-ws-pill">{cap.version}</span>
                </div>
                <div className="islx-cap-card__title">{cap.title}</div>
                <p className="islx-cap-card__desc">{cap.summary}</p>
                <div className="row" style={{ gap: 6, marginTop: 4 }}>
                  <span className={`islx-stage-assurance-pill ${assuranceToneClass(cls)}`}>
                    <ShieldCheck size={10} strokeWidth={1.75} aria-hidden="true" />
                    {ASSURANCE_CLASS_LABELS[cls]}
                  </span>
                  <span className="chip">
                    <Cpu size={10} strokeWidth={1.7} aria-hidden="true" /> {cap.permissionScope}
                  </span>
                  {cap.packId ? <span className="chip">{cap.packId}</span> : null}
                </div>
                {cap.provenance || cap.wasmSha256 ? (
                  <div className="islx-cap-card__prov islx-ws-mono">
                    {cap.provenance ? (
                      <span>
                        origin: {cap.provenance.originModelId} · reuses: {cap.provenance.reuseCount} (cross-model:{' '}
                        {cap.provenance.crossModelReuseCount})
                      </span>
                    ) : null}
                    {cap.wasmSha256 ? <span>wasm sha256:{cap.wasmSha256.slice(0, 14)}...</span> : null}
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      </section>

      <div className="grid grid--2">
        <section className="plate">
          <div className="plate__head">
            <h2>
              <Workflow size={13} strokeWidth={1.7} aria-hidden="true" /> Exo skills ({exoSkills.length})
            </h2>
          </div>

          <div className="islx-ws-queue islx-ws-tabular">
            {exoSkills.map((skill) => (
              <div key={skill.key} className="islx-ws-queue-item">
                <div>
                  <strong>{skill.title.replace(/^Exo Skill:\s*/i, '')}</strong>
                  <div className="islx-ws-mono islx-ws-muted" style={{ fontSize: 11 }}>
                    {skill.capabilityId} · {skill.assuranceTier}
                  </div>
                </div>
                <button
                  type="button"
                  className="islx-ws-mini-btn"
                  disabled={skillBusyId === skill.capabilityId}
                  onClick={() => void handleRunSkill(skill.capabilityId)}
                >
                  <Play size={10} strokeWidth={1.8} aria-hidden="true" />{' '}
                  {skillBusyId === skill.capabilityId ? 'Running...' : 'Run'}
                </button>
              </div>
            ))}
          </div>
        </section>

        <section className="plate">
          <div className="plate__head">
            <h2>
              <Box size={13} strokeWidth={1.7} aria-hidden="true" /> Meridian 3D gate
            </h2>
            {snapshot.latestMeridianReport ? (
              <span className="islx-ws-badge is-hit">{snapshot.latestMeridianReport.shipGateDecision}</span>
            ) : (
              <span className="chip">Ready</span>
            )}
          </div>

          <form className="stack" onSubmit={(e) => void handleBuildMeridian(e)}>
            <div className="row" style={{ gap: 8 }}>
              <label className="field" style={{ flex: 1 }}>
                <span>Product Name</span>
                <input
                  className="input"
                  value={meridianBrand}
                  onChange={(e) => setMeridianBrand(e.target.value)}
                />
              </label>
              <label className="field" style={{ flex: 1 }}>
                <span>Preset</span>
                <select
                  className="select"
                  value={meridianPreset}
                  onChange={(e) => setMeridianPreset(e.target.value as Meridian3dReport['preset'])}
                >
                  <option value="obsidian-gold">obsidian-gold</option>
                  <option value="cobalt-glass">cobalt-glass</option>
                  <option value="alabaster-architect">alabaster-architect</option>
                </select>
              </label>
            </div>
            <button type="submit" className="islx-stage-btn" disabled={meridianBusy}>
              <Zap size={12} strokeWidth={1.7} aria-hidden="true" />{' '}
              {meridianBusy ? 'Validating 3D Budget...' : 'Validate Meridian Scene'}
            </button>
          </form>
        </section>
      </div>
    </div>
  );
}
