/* The review tools that used to sit in Settings. */
import { useMemo, useState } from 'react';
import { IntelligenceEfficiencyDashboard } from '../IntelligenceEfficiencyDashboard';
import { ArenaPanel } from './arena';
import { islxDesktop } from './desktop';
import { insightsFrom } from './home/usage-insights';
import type { V4Ctx } from './model';
import { ObservatoryPage } from './observatory';
import { RepairLabPanel } from './repair-lab';
import { Btn, Metric } from './ui';
import { compactTokens } from './usage-meter';
import { ViewHeader, ViewTabs } from './workspace-views';

const TABS = [
  ['runs', 'Run history'],
  ['efficiency', 'Efficiency'],
  ['arena', 'Arena'],
  ['repairs', 'Repairs'],
] as const;
type Tab = (typeof TABS)[number][0];

export function InsightsPage({ ctx }: { readonly ctx: V4Ctx }) {
  const [tab, setTab] = useState<Tab>('runs');
  const { project, conversations, capabilities } = ctx.snap;
  const intel = useMemo(() => {
    const repoPath = project.repoPath;
    const scoped = repoPath
      ? conversations.filter((c) => !c.projectRoot || c.projectRoot === repoPath)
      : conversations;
    return insightsFrom(scoped, Date.now(), capabilities);
  }, [project.repoPath, conversations, capabilities]);

  const savedBreakdown = [
    intel.localReuseTokensSaved > 0 ? `~${compactTokens(intel.localReuseTokensSaved)} local reuse` : null,
    intel.freshThreadTokensSaved > 0 ? `~${compactTokens(intel.freshThreadTokensSaved)} fresh handoffs` : null,
  ].filter(Boolean).join(' · ');

  const rescueBreakdown = [
    intel.accountRotations > 0 ? `${intel.accountRotations} login ${intel.accountRotations === 1 ? 'switch' : 'switches'}` : null,
    intel.providerTakeovers > 0 ? `${intel.providerTakeovers} plan ${intel.providerTakeovers === 1 ? 'handoff' : 'handoffs'}` : null,
  ].filter(Boolean).join(' · ');

  return (
    <div className="page insights-page" data-testid="insights-page">
      <ViewHeader
        title="Insights"
        project={project.name || undefined}
        actions={
          <Btn icon="box" onClick={() => ctx.modal({ kind: 'abilities' })} testId="insights-open-saved">
            Saved functions
          </Btn>
        }
      >
        What your agents did in this project, and what it used.
      </ViewHeader>
      {/* Only what this project has: a new one starts with no figures, not four zeros. */}
      {intel.provenFunctionsOwned || intel.sourceCheckedAnswers || intel.verifiedReuseRuns || intel.tokensSaved || intel.seamlessRescues ? <section className="metric-grid" aria-label="Saved so far" data-testid="owned-intelligence-strip" style={{ marginBottom: 18 }}>
        <Metric
          name="Owned functions"
          value={String(intel.provenFunctionsOwned)}
          foot={
            intel.provenFunctionsOwned > 0
              ? `${intel.verifiedCapabilitiesOwned > intel.provenFunctionsOwned ? `${intel.verifiedCapabilitiesOwned} verified total · ` : ''}Portable across all providers`
              : 'Functions you save show up here'
          }
          icon="box"
          cls={intel.provenFunctionsOwned > 0 ? 'green' : ''}
        />
        <Metric
          name="Source-checked answers"
          value={String(intel.sourceCheckedAnswers)}
          foot={
            intel.sourceCheckedAnswers > 0
              ? `${intel.distinctSourceCheckedReceipts} distinct ${intel.distinctSourceCheckedReceipts === 1 ? 'receipt' : 'receipts'} · 0 model tokens${intel.providersProtectedAcross > 1 ? ` · ${intel.providersProtectedAcross} providers` : ''}`
              : intel.verifiedReuseRuns > 0
                ? `${intel.verifiedReuseRuns} verified 0-token ${intel.verifiedReuseRuns === 1 ? 'run' : 'runs'}`
                : 'Answered from your code without a model'
          }
          icon="authority"
          cls={intel.sourceCheckedAnswers > 0 ? 'green' : ''}
        />
        <Metric
          name="Tokens saved"
          value={intel.tokensSaved > 0 ? `~${compactTokens(intel.tokensSaved)}` : '0'}
          foot={savedBreakdown || 'Counted when saved work is used again'}
          icon="bolt"
          cls={intel.tokensSaved > 0 ? 'green' : ''}
        />
        <Metric
          name="Kept going"
          value={String(intel.seamlessRescues)}
          foot={rescueBreakdown || 'Times another plan took over when one ran out'}
          icon="refresh"
          cls={intel.seamlessRescues > 0 ? 'green' : ''}
        />
      </section> : null}
      <ViewTabs label="Insights" prefix="insights" items={TABS} current={tab} select={setTab} />
      <div role="tabpanel" aria-label={TABS.find(([id]) => id === tab)?.[1]} className="insights-body">
        {tab === 'runs' ? <ObservatoryPage ctx={ctx} embedded /> : null}
        {tab === 'efficiency' ? <IntelligenceEfficiencyDashboard ctx={ctx} embedded /> : null}
        {tab === 'arena' ? <ArenaPanel /> : null}
        {tab === 'repairs' ? (
          <RepairLabPanel key={ctx.snap.project.repoPath + ctx.snap.project.openedAt} project={ctx.snap.project.repoPath} bridge={islxDesktop()} files={ctx.snap.repoFiles} />
        ) : null}
      </div>
    </div>
  );
}
