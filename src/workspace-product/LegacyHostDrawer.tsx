import { X } from 'lucide-react';
import type { Draft, Nav, PageId } from '../App';
import { AgentShadow } from '../areas/AgentShadow';
import { Cleanup } from '../areas/Cleanup';
import { Briefing, Inventory } from '../areas/Cortex';
import { Forge } from '../areas/Forge';
import { Missions, Sessions } from '../areas/MissionControl';
import { Questions } from '../areas/Questions';
import { ShadowMode } from '../areas/ShadowMode';
import { Care } from '../areas/SystemCare';
import { Vault } from '../areas/Vault';
import { PageBoundary } from '../ui';
import { IslxStudioPanels } from '../../islx-commercial/ui/IslxStudioPanels';
import type {
  AssuranceTier,
  DecisionInspectionReport,
  DesktopPresentationMode,
  LivingEnvironmentSnapshot,
  StudioDomain,
  SurfaceWidgetSpec,
} from '../../islx/shared/types';

export type LegacyHostToolId =
  | Exclude<PageId, 'workspace' | 'plans'>
  | 'islx-overview'
  | 'islx-build'
  | 'islx-verify'
  | 'islx-forge'
  | 'islx-projects';

const LEGACY_TOOL_ITEMS: readonly { readonly id: LegacyHostToolId; readonly label: string }[] = [
  { id: 'islx-overview', label: 'Collective Studio' },
  { id: 'islx-build', label: 'Specs & 5-Target' },
  { id: 'islx-verify', label: 'SMT Gate' },
  { id: 'islx-forge', label: 'Surface Forge' },
  { id: 'islx-projects', label: 'Repo Assurance' },
  { id: 'missions', label: 'Agent Missions' },
  { id: 'sessions', label: 'Sessions' },
  { id: 'briefing', label: 'Cortex Briefing' },
  { id: 'questions', label: 'Questions' },
  { id: 'inventory', label: 'Computer' },
  { id: 'forge', label: 'Host Abilities' },
  { id: 'shadow', label: 'Shadow Mode' },
  { id: 'agentShadow', label: 'Agent Shadow' },
  { id: 'care', label: 'Scope & Storage' },
  { id: 'cleanup', label: 'Cache Cleanup' },
  { id: 'vault', label: 'Vault' },
];

function studioDomainOf(id: LegacyHostToolId): StudioDomain | null {
  switch (id) {
    case 'islx-overview':
      return 'overview';
    case 'islx-build':
      return 'build';
    case 'islx-verify':
      return 'verify';
    case 'islx-forge':
      return 'forge';
    case 'islx-projects':
      return 'projects';
    default:
      return null;
  }
}

export function LegacyHostDrawer({
  open,
  activeTool,
  onSelectTool,
  onClose,
  nav,
  draft,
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
}: {
  readonly open: boolean;
  readonly activeTool: LegacyHostToolId;
  readonly onSelectTool: (id: LegacyHostToolId) => void;
  readonly onClose: () => void;
  readonly nav: Nav;
  readonly draft: Draft | null;
  readonly snapshot: LivingEnvironmentSnapshot | null;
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
}) {
  if (!open) return null;
  const activeDomain = studioDomainOf(activeTool);

  return (
    <div className="islx-ws-drawer-backdrop" role="dialog" aria-modal="true" aria-label="Legacy Host Tools">
      <div className="islx-ws-drawer">
        <header className="islx-ws-drawer__head">
          <div>
            <strong>Legacy Host &amp; Diagnostic Tools</strong>
            <span className="islx-ws-muted" style={{ marginLeft: 10, fontSize: 12 }}>
              Secondary host utilities retained for backward compatibility
            </span>
          </div>
          <button type="button" className="btn btn--small" onClick={onClose}>
            <X size={13} aria-hidden="true" /> Close
          </button>
        </header>

        <div className="islx-ws-drawer__tabs">
          {LEGACY_TOOL_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              className="islx-ws-chip-btn"
              aria-pressed={activeTool === item.id}
              onClick={() => onSelectTool(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="islx-ws-drawer__body">
          <PageBoundary key={activeTool}>
            {activeTool === 'missions' ? <Missions /> : null}
            {activeTool === 'sessions' ? <Sessions /> : null}
            {activeTool === 'briefing' ? <Briefing nav={nav} /> : null}
            {activeTool === 'questions' ? <Questions /> : null}
            {activeTool === 'inventory' ? <Inventory /> : null}
            {activeTool === 'forge' ? <Forge nav={nav} /> : null}
            {activeTool === 'shadow' ? <ShadowMode draft={draft} /> : null}
            {activeTool === 'agentShadow' ? <AgentShadow /> : null}
            {activeTool === 'care' ? <Care /> : null}
            {activeTool === 'cleanup' ? <Cleanup nav={nav} /> : null}
            {activeTool === 'vault' ? <Vault /> : null}
            {activeDomain ? (
              snapshot ? (
                <IslxStudioPanels
                  domain={activeDomain}
                  snapshot={snapshot}
                  builtinMap={builtinMap}
                  specDraft={specDraft}
                  setSpecDraft={setSpecDraft}
                  decisionReport={decisionReport}
                  setDecisionReport={setDecisionReport}
                  statusBanner={statusBanner}
                  setStatusBanner={setStatusBanner}
                  setSnapshot={setSnapshot}
                  onSelectDomain={onSelectDomain}
                  onRunGate={onRunGate}
                  onSetMode={onSetMode}
                />
              ) : (
                <p className="muted">Connect inside SkimpCode Electron host to load live Living Desktop snapshot panels.</p>
              )
            ) : null}
          </PageBoundary>
        </div>
      </div>
    </div>
  );
}
