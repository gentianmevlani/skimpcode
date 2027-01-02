/* Measured usage and separately labelled estimates of avoided tokens. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { isSourceCheckedAnswer, type ConversationThread, type ConversationTurn, type PlanLimit, type PlanUsage } from '../workspaceClient';
import { conversationXray, usd } from './cost-xray';
import { islxDesktop } from './desktop';
import { verifiedTurnSavings } from './home/usage-insights';
import { showComposerMenu } from './ui';

export function compactTokens(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(n);
}

const windowName = (l: PlanLimit) => (l.windowMinutes >= 10080 ? 'weekly' : `${Math.round(l.windowMinutes / 60)}-hour`);
const resets = (l: PlanLimit) =>
  l.resetsAt ? new Date(l.resetsAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : 'unknown';

const clampPct = (n: number) => Math.max(0, Math.min(100, Math.round(n)));

/** Known model context windows used only when a provider omits `contextWindow` on a turn or before turn 1. */
export function knownContextWindow(providerId: string, modelId?: string | null): number | null {
  const m = (modelId ?? '').toLowerCase();
  if (providerId === 'gemini-cli' || providerId === 'gemini' || providerId === 'skimmer' || providerId === 'bloody-skimmer' || /gemini-4/.test(m)) return 1_000_000;
  if (providerId === 'claude-code' || /claude/.test(m)) return 200_000;
  if (providerId === 'codex' || /gpt-6|gpt-5/.test(m)) return 272_000;
  if (providerId === 'cerebras' || /gpt-oss|qwen-3/.test(m)) return 131_072;
  if (/grok-4\.(?:3|20)/.test(m)) return 1_000_000;
  if (providerId === 'grok' || /grok-4/.test(m)) return 500_000;
  if (providerId === 'openrouter') return 128_000;
  return null;
}

/** Crisp SVG donut gauge (outer ring = primary/used %, optional inner ring = secondary window). */
export function UsageDonut({
  percent,
  secondaryPercent,
  size = 18,
  tone = 'normal',
}: {
  readonly percent: number;
  readonly secondaryPercent?: number | null;
  readonly size?: number;
  readonly tone?: 'normal' | 'high' | 'full';
}) {
  const p = clampPct(percent);
  const dual = typeof secondaryPercent === 'number' && Number.isFinite(secondaryPercent);
  const p2 = dual ? clampPct(secondaryPercent) : 0;
  const r1 = dual ? 9.2 : 8.6;
  const sw1 = dual ? 2.8 : 3.2;
  const c1 = 2 * Math.PI * r1;
  const off1 = c1 * (1 - p / 100);
  const r2 = 5.3;
  const sw2 = 2.3;
  const c2 = 2 * Math.PI * r2;
  const off2 = c2 * (1 - p2 / 100);
  return (
    <svg
      className={`usage-donut tone-${tone}`}
      data-testid="usage-donut"
      data-percent={p}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <circle className="usage-donut-track" cx="12" cy="12" r={r1} fill="none" strokeWidth={sw1} />
      {p > 0 ? (
        <circle
          className="usage-donut-fill"
          cx="12"
          cy="12"
          r={r1}
          fill="none"
          strokeWidth={sw1}
          strokeLinecap="round"
          strokeDasharray={c1.toFixed(2)}
          strokeDashoffset={off1.toFixed(2)}
          transform="rotate(-90 12 12)"
        />
      ) : null}
      {dual ? (
        <>
          <circle className="usage-donut-track secondary" cx="12" cy="12" r={r2} fill="none" strokeWidth={sw2} />
          {p2 > 0 ? (
            <circle
              className="usage-donut-fill secondary"
              cx="12"
              cy="12"
              r={r2}
              fill="none"
              strokeWidth={sw2}
              strokeLinecap="round"
              strokeDasharray={c2.toFixed(2)}
              strokeDashoffset={off2.toFixed(2)}
              transform="rotate(-90 12 12)"
            />
          ) : null}
        </>
      ) : null}
    </svg>
  );
}

/** "1,848,333 tokens · 98% cached": cached input costs a fraction of new input, so the share matters. */
export function TokenCount({ metered, cached }: { readonly metered: number; readonly cached: number }) {
  const safeCached = Math.min(Math.max(0, cached), Math.max(0, metered));
  const pct = metered > 0 && safeCached > 0 ? Math.min(100, Math.round((safeCached / metered) * 100)) : 0;
  return (
    <span title={safeCached > 0 ? `${safeCached.toLocaleString()} read from the agent's prompt cache, ${(metered - safeCached).toLocaleString()} new input and output` : undefined}>
      · {metered.toLocaleString()} tokens{pct > 0 ? ` · ${pct}% cached` : ''}
    </span>
  );
}

/** Footer usage: tokens, the move in the plan's short window during the turn, and any saving. */
export function TurnUsage({ turn }: { readonly turn: ConversationTurn }) {
  const metered = turn.capital?.meteredTokens ?? 0;
  const after = turn.planUsage?.limits.find((l) => l.id === 'primary');
  const before = turn.planUsageBefore?.limits.find((l) => l.id === 'primary');
  const moved = after && before && after.resetsAt === before.resetsAt ? after.usedPercent - before.usedPercent : null;
  const saved = verifiedTurnSavings(turn);
  const cost = turn.usage?.costUsd ?? null;
  return (
    <>
      {metered > 0 ? <TokenCount metered={metered} cached={turn.capital?.cachedTokens ?? 0} /> : null}
      {cost !== null ? <span title="API-equivalent cost of this turn, as the agent reported it" data-testid="turn-cost">· {usd(cost)}</span> : null}
      {moved !== null && after ? (
        <span
          title={`Your ${windowName(after)} limit went from ${before!.usedPercent}% to ${after.usedPercent}% during this turn (it counts any other use of this account at the same time).`}
        >
          · {moved > 0 ? `+${moved}` : moved}% of {windowName(after)} limit
        </span>
      ) : null}
      {saved ? (
        <span
          className="green"
          data-testid="turn-savings"
          title={
            saved.reason === 'fresh-thread'
              ? `Estimated by comparing each of ${saved.calls} measured inputs with the previous context of ${saved.fromContext?.toLocaleString()} tokens.`
              : saved.reason === 'islx-answered'
                ? `SkimpCode answered this without calling the agent. Agent turns in this workspace have cost a median of ${saved.tokens.toLocaleString()} tokens (last ${saved.basedOn ?? 0}).`
                : undefined
          }
        >
          · saved ~{compactTokens(saved.tokens)}
          {saved.reason === 'fresh-thread' ? ' (fresh thread)' : saved.reason === 'islx-answered' ? ' (no agent call)' : ''}
        </span>
      ) : null}
    </>
  );
}

/** Keep the result visible without opening the execution receipt. Cache reads are still metered. */
export function TurnBenefit({ turn }: { readonly turn: ConversationTurn }) {
  if (!turn.completedAt || turn.error) return null;
  const saved = verifiedTurnSavings(turn);
  if (isSourceCheckedAnswer(turn)) {
    return <span className="turn-benefit" data-testid="source-checked"
      title="Two solvers checked the contract. SkimpCode also evaluated the reviewed source on this input and matched the Wasm result at run time.">
      ISLX · Contract and source checked · 0 model tokens{saved ? ` · ~${compactTokens(saved.tokens)} saved` : ''}
    </span>;
  }
  if (saved) {
    const local = saved.reason === 'islx-answered';
    return (
      <span className="turn-benefit" data-testid="turn-benefit" title={local
        ? `Estimated from the median of ${saved.basedOn ?? 0} measured agent turns in this workspace.`
        : 'Estimated from the previous context size and each measured call after the handoff.'}>
        {local ? 'Answered locally' : 'Fresh context'} · ~{compactTokens(saved.tokens)} tokens saved
      </span>
    );
  }
  if (turn.inspection) return <span className="turn-benefit">Checked locally · 0 model tokens</span>;
  const cached = Math.min(turn.capital?.cachedTokens ?? 0, turn.capital?.meteredTokens ?? 0);
  return cached > 0 ? (
    <span className="turn-benefit" title="Provider-reported cache reads are included in metered usage.">
      {compactTokens(cached)} tokens read from cache
    </span>
  ) : null;
}

/** The newest plan reading any turn recorded for this agent. */
export function latestPlan(threads: readonly ConversationThread[], providerId: string, accountId?: string): PlanUsage | null {
  let best: PlanUsage | null = null;
  for (const c of threads) for (const t of c.turns) {
    const p = t.planUsage;
    if (p && p.providerId === providerId && (!accountId || (p.accountId ?? 'default') === accountId) && (!best || p.observedAt > best.observedAt)) best = p;
  }
  return best;
}

/** Work SkimpCode got out of the plan over the last week: (used + saved) / used. */
export function weeklyMultiplier(threads: readonly ConversationThread[], now = Date.now()): number | null {
  let used = 0;
  let saved = 0;
  for (const c of threads) for (const t of c.turns) {
    if (now - Date.parse(t.createdAt) > 7 * 864e5) continue;
    used += t.capital?.meteredTokens ?? 0;
    saved += verifiedTurnSavings(t)?.tokens ?? 0;
  }
  return used > 0 && saved > 0 ? (used + saved) / used : null;
}

/** Bottom-right donut gauge in the conversation window: live provider/model quota when reported, else context fill. */
export function PlanMeter({
  threads,
  thread,
  providerId,
  modelId,
  label,
}: {
  readonly threads: readonly ConversationThread[];
  readonly thread?: ConversationThread;
  readonly providerId: string;
  readonly modelId?: string;
  readonly label: string;
}) {
  const [livePlan, setLivePlan] = useState<PlanUsage | null>(null);
  const [open, setOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const anchorRef = useRef<HTMLSpanElement>(null);

  const completedTurns = thread?.turns.filter((t) => Boolean(t.completedAt)).length ?? 0;

  const pinned = modelId?.startsWith('login:') ? modelId.slice(6) : undefined;
  const recent = thread && providerId === 'codex' ? latestPlan([thread], providerId) : null;
  const accountId = providerId === 'codex' ? pinned ?? recent?.accountId ?? 'default' : undefined;
  const quotaModel = accountId && accountId !== 'default' ? 'login:' + accountId : modelId;
  const fetchLive = useCallback((force = false) => {
    const fn = islxDesktop()?.providerUsage;
    if (!fn) return;
    if (force) setRefreshing(true);
    let alive = true;
    void fn(providerId, quotaModel ?? null, force)
      .then((res) => { if (alive) setLivePlan(res && res.limits.length ? res : null); })
      .catch(() => undefined)
      .finally(() => { if (alive && force) setRefreshing(false); });
    return () => { alive = false; };
  }, [providerId, quotaModel]);

  useEffect(() => {
    setLivePlan(null);
    return fetchLive(false);
  }, [fetchLive, completedTurns]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!anchorRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const recorded = latestPlan(threads, providerId, accountId);
  const matching = livePlan?.providerId === providerId && (!accountId || (livePlan.accountId ?? 'default') === accountId) ? livePlan : null;
  const plan = matching && recorded
    ? (matching.observedAt >= recorded.observedAt ? matching : recorded)
    : (matching ?? recorded);

  const xray = thread ? conversationXray(thread) : null;
  const ctxTokens = xray?.context?.tokens ?? 0;
  const ctxWindow = xray?.context?.window ?? knownContextWindow(providerId, modelId);
  const ctxPct = ctxWindow && ctxTokens > 0 ? Math.min(100, Math.round((ctxTokens / ctxWindow) * 100)) : 0;

  // Backwards-compatible null when neither plan usage nor an active model/thread was provided.
  if (!plan && !thread && !modelId) return null;

  const x = weeklyMultiplier(threads);
  const checkedInThread = thread ? new Set(thread.turns.filter(isSourceCheckedAnswer).map((t) => t.receiptId)).size : 0;

  if (plan) {
    const primary = plan.limits.find((l) => l.id === 'primary') ?? plan.limits[0]!;
    const secondary = plan.limits.find((l) => l.id === 'secondary') ?? null;
    const top = Math.max(...plan.limits.map((l) => l.usedPercent));
    const tone: 'normal' | 'high' | 'full' = top >= 95 ? 'full' : top >= 80 ? 'high' : 'normal';
    const ringPct = primary.usedPercent;
    const tooltip = [
      ...plan.limits.map((l) => `${windowName(l)} limit ${l.usedPercent}% used (${Math.max(0, 100 - l.usedPercent)}% left), resets ${resets(l)}`),
      `as of ${new Date(plan.observedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
      ...(x ? ['SkimpCode multiplier: tokens used plus tokens it saved, over tokens used, this week'] : []),
    ].join('\n');
    return (
      <span ref={anchorRef} className="plan-meter-wrap">
        <button
          type="button"
          className={`plan-meter${top >= 95 ? ' full' : top >= 80 ? ' high' : ''}`}
          data-testid="plan-meter"
          aria-expanded={open}
          title={tooltip}
          onClick={() => setOpen((v) => !v)}
        >
          <UsageDonut percent={ringPct} secondaryPercent={secondary?.usedPercent ?? null} size={18} tone={tone} />
          {label}
          {plan.plan && providerId !== 'skimmer' && providerId !== 'bloody-skimmer' ? ` ${plan.plan.charAt(0).toUpperCase()}${plan.plan.slice(1)}` : ''}
          {plan.limits.map((l) => ` · ${l.windowMinutes >= 10080 ? 'week' : `${Math.round(l.windowMinutes / 60)}h`} ${l.usedPercent}%`).join('')}
          {x ? ` · ${x.toFixed(1)}× via SkimpCode` : ''}
        </button>
        {open ? (
          <div ref={showComposerMenu} className="plan-meter-pop" role="dialog" aria-label={`${label} usage`} data-testid="plan-meter-popover">
            <div className="plan-meter-pop__head">
              <div className="plan-meter-pop__ring">
                <UsageDonut percent={ringPct} secondaryPercent={secondary?.usedPercent ?? null} size={46} tone={tone} />
                <span className="plan-meter-pop__pct">{ringPct}%</span>
              </div>
              <div className="plan-meter-pop__title">
                <strong>{label}{plan.plan && providerId !== 'skimmer' && providerId !== 'bloody-skimmer' ? ` ${plan.plan.charAt(0).toUpperCase()}${plan.plan.slice(1)}` : ''}</strong>
                <small>{providerId !== 'skimmer' && providerId !== 'bloody-skimmer' && modelId && modelId !== 'default' && modelId !== 'auto' ? modelId : 'Account quota'}</small>
              </div>
              {islxDesktop()?.providerUsage ? (
                <button
                  type="button"
                  className="plan-meter-pop__refresh"
                  disabled={refreshing}
                  onClick={() => fetchLive(true)}
                >
                  {refreshing ? '…' : 'Refresh'}
                </button>
              ) : null}
            </div>
            <div className="plan-meter-pop__rows">
              {plan.limits.map((l) => (
                <div key={l.id} className="plan-meter-pop__row">
                  <div className="plan-meter-pop__row-head">
                    <span>{windowName(l)} limit</span>
                    <strong>{l.usedPercent}% used · {Math.max(0, 100 - l.usedPercent)}% left</strong>
                  </div>
                  <div className="plan-meter-pop__bar">
                    <i
                      className={l.usedPercent >= 95 ? 'full' : l.usedPercent >= 80 ? 'high' : ''}
                      style={{ width: `${clampPct(l.usedPercent)}%` }}
                    />
                  </div>
                  <small>Resets {resets(l)}</small>
                </div>
              ))}
              {ctxTokens > 0 ? (
                <div className="plan-meter-pop__meta">
                  <span>Thread context</span>
                  <strong>{compactTokens(ctxTokens)}{ctxWindow ? ` / ${compactTokens(ctxWindow)} (${ctxPct}%)` : ''}</strong>
                </div>
              ) : null}
              {checkedInThread > 0 ? (
                <div className="plan-meter-pop__meta">
                  <span>Source-checked local</span>
                  <strong>{checkedInThread} · 0 tokens</strong>
                </div>
              ) : null}
              {x ? (
                <div className="plan-meter-pop__meta">
                  <span>Weekly SkimpCode multiplier</span>
                  <strong>{x.toFixed(1)}×</strong>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </span>
    );
  }

  // Fallback for providers without a CLI quota API (Claude Code, Cerebras, OpenRouter, Ollama, Local): context window donut.
  const tone: 'normal' | 'high' | 'full' = ctxPct >= 95 ? 'full' : ctxPct >= 70 ? 'high' : 'normal';
  const totalTokens = xray ? xray.totals.input + xray.totals.cacheRead + xray.totals.cacheWrite + xray.totals.output : 0;
  const summaryText = providerId === 'local-intelligent'
    ? `${label} · 0 tokens`
    : ctxWindow
      ? `${label} · ${ctxPct}% ctx`
      : totalTokens > 0
        ? `${label} · ${compactTokens(totalTokens)}`
        : `${label} · 0%`;
  const tooltip = [
    `${label}${providerId !== 'skimmer' && providerId !== 'bloody-skimmer' && modelId && modelId !== 'default' && modelId !== 'auto' ? ` (${modelId})` : ''}`,
    ctxWindow
      ? `Context window: ${compactTokens(ctxTokens)} / ${compactTokens(ctxWindow)} (${ctxPct}% used)`
      : totalTokens > 0
        ? `Session tokens: ${totalTokens.toLocaleString()}`
        : 'Ready · no usage yet in this thread',
    ...(xray && xray.totals.pricedTurns > 0 ? [`Reported cost: ${usd(xray.totals.costUsd)}`] : []),
  ].join('\n');

  return (
    <span ref={anchorRef} className="plan-meter-wrap">
      <button
        type="button"
        className={`plan-meter${tone === 'full' ? ' full' : tone === 'high' ? ' high' : ''}`}
        data-testid="plan-meter"
        aria-expanded={open}
        title={tooltip}
        onClick={() => setOpen((v) => !v)}
      >
        <UsageDonut percent={ctxPct} size={18} tone={tone} />
        {summaryText}
      </button>
      {open ? (
        <div className="plan-meter-pop" role="dialog" aria-label={`${label} usage`} data-testid="plan-meter-popover">
          <div className="plan-meter-pop__head">
            <div className="plan-meter-pop__ring">
              <UsageDonut percent={ctxPct} size={46} tone={tone} />
              <span className="plan-meter-pop__pct">{ctxPct}%</span>
            </div>
            <div className="plan-meter-pop__title">
              <strong>{label}</strong>
              <small>{providerId !== 'skimmer' && providerId !== 'bloody-skimmer' && modelId && modelId !== 'default' && modelId !== 'auto' ? modelId : 'Context usage'}</small>
            </div>
          </div>
          <div className="plan-meter-pop__rows">
            <div className="plan-meter-pop__row">
              <div className="plan-meter-pop__row-head">
                <span>Context window</span>
                <strong>{compactTokens(ctxTokens)}{ctxWindow ? ` / ${compactTokens(ctxWindow)}` : ''}</strong>
              </div>
              <div className="plan-meter-pop__bar">
                <i className={tone === 'full' ? 'full' : tone === 'high' ? 'high' : ''} style={{ width: `${ctxPct}%` }} />
              </div>
              <small>
                {ctxWindow
                  ? `${Math.max(0, 100 - ctxPct)}% remaining in context`
                  : ctxTokens > 0 || totalTokens > 0
                    ? 'Window size not reported by this provider'
                    : 'No model tokens used yet'}
              </small>
            </div>
            {totalTokens > 0 ? (
              <div className="plan-meter-pop__meta">
                <span>Total thread tokens</span>
                <strong>{compactTokens(totalTokens)}</strong>
              </div>
            ) : null}
            {checkedInThread > 0 ? (
              <div className="plan-meter-pop__meta">
                <span>Source-checked local</span>
                <strong>{checkedInThread} · 0 tokens</strong>
              </div>
            ) : null}
            {x ? (
              <div className="plan-meter-pop__meta">
                <span>Weekly SkimpCode multiplier</span>
                <strong>{x.toFixed(1)}×</strong>
              </div>
            ) : null}
            {xray && xray.totals.pricedTurns > 0 ? (
              <div className="plan-meter-pop__meta">
                <span>Reported cost</span>
                <strong>{usd(xray.totals.costUsd)}</strong>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </span>
  );
}
