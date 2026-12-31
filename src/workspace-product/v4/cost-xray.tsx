/* Context X-Ray: what a conversation has cost and how full its context is. Only numbers the agent reported. */
import type { ConversationThread, ConversationTurn, TurnTokenUsage } from '../workspaceClient';
import { isVerifiedReuseTurn } from '../workspaceClient';
import { agentPhase } from './tool-activity';
import { compactTokens, knownContextWindow } from './usage-meter';

export interface XrayTotals {
  readonly input: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly output: number;
  /** Sum over turns whose agent reported a cost. */
  readonly costUsd: number;
  readonly pricedTurns: number;
  readonly measuredTurns: number;
}

export interface XrayTurn {
  readonly turn: ConversationTurn;
  readonly usage: TurnTokenUsage;
  /** How much bigger this turn's largest prompt was than the previous measured turn's. */
  readonly growth: number | null;
}

export interface Xray {
  readonly local: { readonly inspections: number; readonly runs: number };
  readonly totals: XrayTotals;
  readonly turns: readonly XrayTurn[];
  /** Share of all prompt input tokens served from prompt cache (0-100), or null if no prompt input was measured. */
  readonly cacheHitPct: number | null;
  /** The latest measured turn's context fill. */
  readonly context: { readonly tokens: number; readonly window: number | null; readonly pct: number | null } | null;
}

export function conversationXray(thread: Partial<Pick<ConversationThread, 'turns' | 'providerId' | 'modelId'>> | null | undefined): Xray {
  const totals = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, costUsd: 0, pricedTurns: 0, measuredTurns: 0 };
  const turns: XrayTurn[] = [];
  const local = { inspections: 0, runs: 0 };
  let prev: number | null = null;
  for (const turn of thread?.turns ?? []) {
    if (turn.inspection && turn.receiptVerified && turn.lifecycleState === 'COMPLETED') local.inspections++;
    else if (isVerifiedReuseTurn(turn)) local.runs++;
    const usage = turn.usage;
    if (!usage) continue;
    totals.input += usage.input;
    totals.cacheRead += usage.cacheRead;
    totals.cacheWrite += usage.cacheWrite;
    totals.output += usage.output;
    totals.measuredTurns += 1;
    if (usage.costUsd !== null) {
      totals.costUsd += usage.costUsd;
      totals.pricedTurns += 1;
    }
    turns.push({ turn, usage, growth: usage.contextTokens !== null && prev !== null ? usage.contextTokens - prev : null });
    if (usage.contextTokens !== null) prev = usage.contextTokens;
  }
  const last = [...turns].reverse().find((t) => t.usage.contextTokens !== null);
  const tokens = last?.usage.contextTokens ?? 0;
  const lastProvider = last?.turn.providerId ?? thread?.providerId ?? '';
  const lastModel = last?.turn.capital?.executedModelId ?? (lastProvider === thread?.providerId ? thread?.modelId : null);
  const window = last?.usage.contextWindow ?? (lastProvider ? knownContextWindow(lastProvider, lastModel) : null);
  const totalPromptInput = totals.input + totals.cacheRead + totals.cacheWrite;
  const cacheHitPct = totalPromptInput > 0 && totals.cacheRead > 0 ? Math.min(100, Math.round((totals.cacheRead / totalPromptInput) * 100)) : null;
  return {
    local,
    totals,
    turns,
    cacheHitPct,
    context: last ? { tokens, window, pct: window ? Math.min(100, Math.round((tokens / window) * 100)) : null } : null,
  };
}

export const usd = (n: number): string => (n >= 100 ? `$${n.toFixed(0)}` : n >= 0.01 ? `$${n.toFixed(2)}` : n > 0 ? '<$0.01' : '$0');

/** Above this, each call re-sends a lot and older detail starts to blur: worth a fresh thread with a handoff. */
export const CONTEXT_WARN_PCT = 70;

/** The header chip: "$0.42 · 38% context". Null until a turn reports usage. */
export function XrayChip({ thread, open, onToggle }: { readonly thread: ConversationThread | undefined; readonly open: boolean; readonly onToggle: () => void }) {
  const x = conversationXray(thread);
  const local = x.local.inspections + x.local.runs;
  if (!x.totals.measuredTurns && !local) return null;
  const pct = x.context?.pct ?? null;
  const parts = [
    !x.totals.measuredTurns
      ? local + (local === 1 ? ' local turn' : ' local turns')
      : x.totals.pricedTurns === x.totals.measuredTurns
        ? usd(x.totals.costUsd)
        : x.totals.pricedTurns > 0
          ? `${usd(x.totals.costUsd)}+`
          : compactTokens(x.totals.input + x.totals.cacheRead + x.totals.cacheWrite + x.totals.output) + ' tokens',
    pct !== null ? `${pct}% context` : x.context ? `${compactTokens(x.context.tokens)} context` : null,
  ].filter(Boolean);
  return (
    <button
      type="button"
      className={`v4-xray-chip${open ? ' active' : ''}${pct !== null && pct >= CONTEXT_WARN_PCT ? ' warn' : ''}`}
      title="Context X-Ray: cost, tokens and context fill for this conversation"
      aria-label="Context X-Ray"
      aria-expanded={open}
      aria-controls="v4-xray"
      data-testid="xray-chip"
      onClick={onToggle}
    >
      {parts.join(' · ')}
    </button>
  );
}

const KINDS = [
  { key: 'input', label: 'New input', hint: 'Prompt tokens the model read fresh: your message, tool results, files.' },
  { key: 'cacheWrite', label: 'Cache write', hint: 'Context stored in the prompt cache for the next call (priced a little above new input).' },
  { key: 'cacheRead', label: 'Cache read', hint: 'Context re-read from the prompt cache on each call (priced far below new input).' },
  { key: 'output', label: 'Output', hint: 'What the model wrote, thinking and tool calls included (the priciest kind).' },
] as const;

function toolsOf(turn: ConversationTurn): string {
  const names = turn.steps.filter((s) => s.kind === 'tool' && s.label !== 'Thought').map((s) => agentPhase(s.label) ?? s.label);
  const counts = new Map<string, number>();
  for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
  return [...counts].map(([n, c]) => (c > 1 ? `${n} ×${c}` : n)).join(', ');
}

/** The panel under the header: totals by kind, context fill, and each turn. */
export function XrayPanel({ thread, providerLabel, onFresh }: { readonly thread: ConversationThread | undefined; readonly providerLabel: (id: string) => string; readonly onFresh?: () => void }) {
  const x = conversationXray(thread);
  const all = x.totals.input + x.totals.cacheRead + x.totals.cacheWrite + x.totals.output;
  const unpriced = x.totals.measuredTurns - x.totals.pricedTurns;
  const grew = x.turns.filter((t) => (t.growth ?? 0) > 0).sort((a, b) => (b.growth ?? 0) - (a.growth ?? 0))[0];
  return (
    <section id="v4-xray" className="v4-xray" aria-label="Context X-Ray" data-testid="xray-panel">
      {x.local.inspections + x.local.runs > 0 && (
        <p className="v4-xray-note" data-testid="xray-local">
          {[
            x.local.inspections && x.local.inspections + (x.local.inspections === 1 ? ' code lookup' : ' code lookups'),
            x.local.runs && x.local.runs + (x.local.runs === 1 ? ' verified run' : ' verified runs'),
          ].filter(Boolean).join(' and ')} completed locally · 0 model tokens
        </p>
      )}
      {!x.totals.measuredTurns ? (
        !x.local.inspections && !x.local.runs ? <p className="v4-xray-note">No usage reported yet. It appears after the first agent turn.</p> : null
      ) : (
        <>
          <div className="v4-xray-head">
            <div>
              <strong>{x.totals.pricedTurns ? usd(x.totals.costUsd) : '—'}</strong>
              <small>
                {x.totals.pricedTurns ? 'API-equivalent cost, as the agent reported it' : 'This agent does not report cost'}
                {x.totals.pricedTurns && unpriced ? ` · ${unpriced} turn${unpriced === 1 ? '' : 's'} without a cost` : ''}
              </small>
            </div>
            <div>
              <strong>{compactTokens(all)}</strong>
              <small>
                tokens over {x.totals.measuredTurns} turn{x.totals.measuredTurns === 1 ? '' : 's'}
                {x.cacheHitPct !== null ? ` · ${x.cacheHitPct}% cache hit` : ''}
              </small>
            </div>
            {x.context ? (
              <div className={x.context.pct !== null && x.context.pct >= CONTEXT_WARN_PCT ? 'warn' : undefined}>
                <strong>{x.context.pct !== null ? `${x.context.pct}%` : compactTokens(x.context.tokens)}</strong>
                <small>
                  context{x.context.window ? ` · ${compactTokens(x.context.tokens)} of ${compactTokens(x.context.window)}` : ' in the last prompt'}
                </small>
              </div>
            ) : null}
          </div>
          <div className="v4-xray-bar" role="img" aria-label={KINDS.map((k) => `${k.label} ${x.totals[k.key].toLocaleString()}`).join(', ')}>
            {KINDS.map((k) => (x.totals[k.key] ? <span key={k.key} className={`k-${k.key}`} style={{ flexGrow: x.totals[k.key] }} title={`${k.label}: ${x.totals[k.key].toLocaleString()}`} /> : null))}
          </div>
          <ul className="v4-xray-legend">
            {KINDS.map((k) => (
              <li key={k.key} title={k.hint}>
                <i className={`k-${k.key}`} />
                {k.label} <b>{compactTokens(x.totals[k.key])}</b>
              </li>
            ))}
          </ul>
          {x.context?.pct !== null && x.context && x.context.pct >= CONTEXT_WARN_PCT ? (
            <p className="v4-xray-note warn">
              The context is {x.context.pct}% full: every call re-sends it, and older detail starts to blur.
              {onFresh ? (
                <>
                  {' '}
                  <button type="button" className="v4-link" onClick={onFresh}>Start a fresh conversation</button>
                </>
              ) : null}
            </p>
          ) : grew && grew.growth && grew.growth > 2000 ? (
            <p className="v4-xray-note">
              Context grew most on “{grew.turn.prompt.slice(0, 60) || 'a turn'}” (+{compactTokens(grew.growth)}){toolsOf(grew.turn) ? `: ${toolsOf(grew.turn)}` : ''}.
            </p>
          ) : null}
          <table className="v4-xray-turns">
            <thead>
              <tr>
                <th scope="col">Turn</th>
                <th scope="col">Agent</th>
                <th scope="col">Tokens</th>
                <th scope="col">Context</th>
                <th scope="col">Cost</th>
              </tr>
            </thead>
            <tbody>
              {x.turns.map(({ turn, usage, growth }) => (
                <tr key={turn.turnId}>
                  <td title={turn.prompt}>{turn.prompt.slice(0, 48) || '—'}</td>
                  <td>{providerLabel(turn.providerId ?? '')}</td>
                  <td title={`${usage.calls} model call${usage.calls === 1 ? '' : 's'}`}>{compactTokens(usage.input + usage.cacheRead + usage.cacheWrite + usage.output)}</td>
                  <td>
                    {usage.contextTokens !== null ? compactTokens(usage.contextTokens) : '—'}
                    {growth ? <small className={growth > 0 ? 'up' : 'down'}> {growth > 0 ? '+' : '−'}{compactTokens(Math.abs(growth))}</small> : null}
                  </td>
                  <td>{usage.costUsd !== null ? usd(usage.costUsd) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}
