/** Carrying a chat on when its plan runs out: the setting and the lines in the chat (electron/plan-takeover.ts does the work). */
import { useEffect, useState } from 'react';
import { DEFAULT_TAKEOVER_ORDER, TAKEOVER_PLANS, TAKEOVER_STEP, takeoverLabel, type TakeoverPlan, type TakeoverView } from '../../../shared/plan-takeover';
import type { ConversationTurn } from '../workspaceClient';
import { islxDesktop } from './desktop';
import { errText, type V4Ctx } from './model';
import { Btn, Row, Switch } from './ui';

export function usePlanTakeover(): TakeoverView | null {
  const [view, setView] = useState<TakeoverView | null>(null);
  useEffect(() => {
    const desk = islxDesktop();
    let pending = true;
    const unsubscribe = desk?.onPlanTakeover?.(next => { pending = false; setView(next); });
    void desk?.planTakeover?.('state').then(next => { if (pending) setView(next); }, () => undefined);
    return () => { pending = false; unsubscribe?.(); };
  }, []);
  return view;
}

const act = (ctx: V4Ctx, op: 'settings' | 'wait' | 'cancel', payload: Record<string, unknown>) =>
  void islxDesktop()?.planTakeover?.(op, payload).catch((err) => ctx.toast(errText(err)));

/** "6:50 AM", with the day when it is not today. */
export function resetLabel(at: number, now = new Date()): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === now.toDateString() ? time : `${d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}, ${time}`;
}

/** Why this turn runs on a different plan than the one before it. */
export function PlanChangeLine({ turn }: { readonly turn: ConversationTurn }) {
  const prefix = `${TAKEOVER_STEP}(`;
  const change = turn.steps.find(s => s.label.startsWith(prefix));
  const account = turn.steps.findLast(s => s.label.startsWith('Account(Switched to '));
  const parts = [change?.label.slice(prefix.length, -1), account?.label.slice('Account('.length, -1)].filter(Boolean);
  return parts.length ? <p className="route-change" role="status" data-testid="plan-change">{parts.join(' · ')}</p> : null;
}

export function TakeoverNotice({ ctx, conversationId, turnId }: { readonly ctx: V4Ctx; readonly conversationId: string; readonly turnId: string }) {
  const stop = usePlanTakeover()?.stops[conversationId];
  if (stop?.turnId !== turnId) return null;
  const { at, plan, waiting } = stop;
  return (
    <div className="limit-switch" role="status" data-testid="plan-takeover">
      {at === null ? <span>No plan on your list can take over right now, and none says when it resets.</span>
        : waiting ? <>
          <span>Waiting for {takeoverLabel(plan)} to reset, {resetLabel(at)}. This chat then continues by itself while SkimpCode is open.</span>
          <Btn cls="small" onClick={() => act(ctx, 'cancel', { conversationId })}>Cancel</Btn>
        </> : <>
          <span>No plan on your list has usage left. {takeoverLabel(plan)} resets first, {resetLabel(at)}.</span>
          <Btn cls="small" onClick={() => act(ctx, 'wait', { conversationId })}>{at <= Date.now() ? 'Continue now' : 'Continue then'}</Btn>
        </>}
    </div>
  );
}

function planName(id: TakeoverPlan) {
  const plan = TAKEOVER_PLANS.find(p => p.id === id);
  if (!plan) return takeoverLabel(id);
  if ('local' in plan) return `${plan.label} · Local (Apple silicon · $0)`;
  if (!('api' in plan)) return takeoverLabel(id);
  return plan.label + ' · API · ' + plan.modelId + (id === 'grok' ? ' via xAI or OpenRouter' : '');
}

export function PlanTakeoverRows({ ctx }: { readonly ctx: V4Ctx }) {
  const view = usePlanTakeover();
  const order = view?.order ?? [];
  const set = (next: readonly TakeoverPlan[]) => act(ctx, 'settings', { order: next });
  const swap = (i: number, j: number) => { const next = [...order]; [next[i], next[j]] = [next[j]!, next[i]!]; set(next); };
  const toggleEnabled = () => {
    const nextEnabled = !view?.enabled;
    act(
      ctx,
      'settings',
      nextEnabled && order.length === 0 ? { enabled: true, order: DEFAULT_TAKEOVER_ORDER } : { enabled: nextEnabled },
    );
  };
  return (
    <>
      <Row label="Carry on when a plan runs out" desc="Auto-switch tries your other logins first unless you pin one. Only providers you add below can take over. They receive recent chat history and project context. API charges may apply.">
        <Switch on={view?.enabled === true} label="Carry on when a plan runs out" disabled={!view} onToggle={toggleEnabled} />
      </Row>
      {view?.enabled ? (
        <Row label="Plans that may take over" desc={order.length ? 'Tried from top to bottom.' : 'Add at least one plan, or nothing will take over.'}>
          <div className="v4-account-list" data-testid="takeover-plans">
            {order.map((id, i) => (
              <span key={id} className="v4-inline-actions">
                <span>{i + 1}. {planName(id)}</span>
                <Btn cls="small" disabled={i === 0} title={`Move ${takeoverLabel(id)} up`} onClick={() => swap(i, i - 1)}>Up</Btn>
                <Btn cls="small" disabled={i === order.length - 1} title={`Move ${takeoverLabel(id)} down`} onClick={() => swap(i, i + 1)}>Down</Btn>
                <Btn cls="small" title={`Remove ${takeoverLabel(id)}`} onClick={() => set(order.filter((p) => p !== id))}>Remove</Btn>
              </span>
            ))}
            {TAKEOVER_PLANS.filter((p) => !order.includes(p.id)).map((p) => (
              <span key={p.id} className="v4-inline-actions"><Btn cls="small" onClick={() => set([...order, p.id])}>Add {planName(p.id)}</Btn></span>
            ))}
            {order.length < TAKEOVER_PLANS.length ? (
              <span className="v4-inline-actions">
                <Btn cls="small" onClick={() => set([...order, ...DEFAULT_TAKEOVER_ORDER.filter((id) => !order.includes(id))])}>Add all backups</Btn>
              </span>
            ) : null}
          </div>
        </Row>
      ) : null}
    </>
  );
}
