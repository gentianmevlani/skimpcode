/* The rules in the app: the saved file, the gate every agent asks, and the questions the user answers.
 *
 * A window can only make a question appear. The yes comes from the native dialog, or from the paired phone for one
 * step at a time; loosening a rule takes the dialog. */
import { basename, join } from 'node:path';
import {
  AGENT_NAMES, defaultRules, looserChanges, normalizeRules, strictest, type RuleDecision, type RuleMode, type RulesState,
} from '../shared/agent-rules.mjs';
import { createRulesGate, type GateAnswer, type GateRun, type RulesGate } from '../shared/agent-rules-gate.mjs';
import { openRules, rulesDir } from '../shared/agent-rules-store.mjs';
import { approvalSummary, describeRule, suggestRule, type AgentApprovals, type ApprovalRule } from './agent-approvals.js';
import type { TouchOwner } from './owner-touch.js';
import type { RemoteCompanionServer } from './remote-companion.js';
import type { ToolApprover } from './workspace-browser-bridge.js';

/** Shows a native question and gives the number of the button pressed. The last button always means no. */
export type AskNative = (question: {
  readonly message: string;
  readonly detail: string;
  readonly buttons: string[];
  /** Closes the question when something else answered it. */
  readonly signal?: AbortSignal;
}) => Promise<number>;

export interface RulesView {
  readonly state: RulesState;
  /** Why the saved rules can't be used, in plain words. */
  readonly problem: string | null;
  /** What the user allowed until SkimpCode quits. */
  readonly granted: readonly ApprovalRule[];
}

export interface AgentControl {
  readonly gate: RulesGate;
  /** An agent's own permission prompt, or a SkimpCode tool that needs a yes. */
  approve(request: Parameters<ToolApprover>[0], root: string, hookCheck: () => Promise<{ readonly allowed: boolean; readonly reason?: string }>): Promise<boolean>;
  view(): RulesView;
  /** Stricter rules take effect at once. Loosening one asks the user first; after a no nothing changes. */
  change(next: unknown): Promise<RulesView>;
  /** What the old page had saved. It never took effect, so only what is stricter is kept, and only the first time. */
  carryOver(old: { readonly modes?: unknown; readonly protected?: unknown }): RulesView;
  close(): void;
}

const ASK_MS = 600_000;
/** What fits in a question on a small screen with its buttons in view. */
const SHOWN = 1_500;
const MAX_LINES = 30;
/** A permission until SkimpCode quits never covers these: each one is asked about. */
const ASK_EACH_TIME = new Set(['locked_path', 'read_secret_file', 'edit_secret_file']);
/** The old page's starting list. Nobody chose these, and as real rules they would ask in almost every job. */
const OLD_DEFAULT_PROTECTED = new Set(['**/*.test.*', '**/tests/**', '**/FROZEN-*.sha256', '**/release/claim-ledger.json']);

export function createAgentControl({ dir = rulesDir(), approvals, askNative, touch = async () => true, phone, planning = () => false, committing, onChange, askMs = ASK_MS }: {
  readonly dir?: string;
  readonly approvals: AgentApprovals;
  readonly askNative: AskNative;
  /** Touch ID or the login password, after a yes in the dialog to change a protected file or to loosen the rules. The phone is no part of this Mac, so its yes stands. */
  readonly touch?: TouchOwner;
  readonly phone: () => RemoteCompanionServer | null;
  /** Whether this chat is in plan mode. */
  readonly planning?: (conversationId?: string) => boolean;
  /** Why an agent may not make a commit (electron/agent-checks.ts), or ''. */
  readonly committing?: Parameters<typeof createRulesGate>[0]['committing'];
  readonly onChange: () => void;
  readonly askMs?: number;
}): AgentControl {
  const store = openRules(dir, () => {
    void approvals.record({ tool: 'Rules', summary: 'Something other than SkimpCode loosened the saved rules. SkimpCode put the rules back.', decision: 'denied', by: 'rule' });
    onChange();
  });
  const view = (): RulesView => ({ state: store.get(), problem: store.problem(), granted: approvals.list() });

  /** Asks on the Mac and on the paired phone at once. The first answer closes both. */
  async function question(q: { message: string; before: readonly string[]; tool: string; input: Readonly<Record<string, unknown>>; decision?: RuleDecision }, stopped?: AbortSignal): Promise<GateAnswer> {
    const action = q.decision?.action || undefined;
    const input = { ...q.input };
    const wide = !action || !ASK_EACH_TIME.has(action);
    if (wide && approvals.covering(q.tool, input, action)) return 'allow';
    const suggested = wide ? suggestRule(q.tool, input) : null;
    const rule = suggested && (action ? { ...suggested, action } : suggested);

    const summary = approvalSummary(q.tool, input);
    const text = (typeof input.command === 'string' && input.command.trim()) || summary.slice(q.tool.length + 2);
    const shown = text.length > SHOWN ? `${text.slice(0, SHOWN)}\n… and ${text.length - SHOWN} more characters` : text;
    const deciding = q.decision?.what && !shown.includes(q.decision.what) ? `The part that needs your yes:\n${q.decision.what}` : '';
    const why = typeof input.description === 'string' ? input.description : '';
    const detail = [...q.before, why, deciding, shown].filter(Boolean).join('\n\n');

    const over = new AbortController();
    const signal = AbortSignal.any([over.signal, ...(stopped ? [stopped] : [])]);
    const buttons = rule ? ['Allow once', `Allow ${describeRule(rule)} until SkimpCode quits`, 'Deny'] : ['Allow once', 'Deny'];
    const companion = phone();
    const remote = companion?.status().running
      ? companion.registerApproval({ tool: q.tool, summary, detail, ...(rule ? { ruleDescription: describeRule(rule) } : {}) })
      : null;
    let timer: NodeJS.Timeout | undefined;
    try {
      const answer = await Promise.race([
        askNative({ message: q.message, detail, buttons, signal }).then(
          async (pressed) => {
            if (pressed === 0 && action === 'locked_path' && !await touch('let an agent change a protected file')) return 'deny';
            return pressed === 0 ? 'allow_once' : rule && pressed === 1 ? 'allow_session' : 'deny';
          }, () => 'deny'),
        ...(remote ? [remote.promise] : []),
        new Promise<'timeout'>((done) => { timer = setTimeout(() => done('timeout'), askMs); }),
        new Promise<'deny'>((done) => { stopped?.addEventListener('abort', () => done('deny'), { once: true }); }),
      ]);
      if (answer === 'allow_session' && rule) { approvals.allow(rule); onChange(); }
      return answer === 'deny' || answer === 'timeout' ? answer : 'allow';
    } finally {
      clearTimeout(timer);
      over.abort();
      remote?.cancel();
    }
  }

  const gate = createRulesGate({
    rules: store.get,
    dir: join(dir, 'run'),
    askMs,
    ...(committing ? { committing } : {}),
    ask: ({ run, tool, input, decision, signal }) => question({
      message: `${AGENT_NAMES[run.agent]} wants to: ${decision.label}`,
      before: [[run.title, basename(run.project ?? run.root)].filter(Boolean).join(' · '), decision.reason],
      tool, input, decision,
    }, signal),
    record: ({ run, tool, input, decision, outcome, by }) => void approvals.record({
      tool, summary: approvalSummary(tool, { ...input }), decision: outcome, by, agent: run.agent, action: decision.action, project: run.project ?? run.root,
    }),
  });

  let asking = false;
  return {
    gate,
    view,

    async approve({ tool, input, conversationId, fromClaude }, root, hookCheck) {
      const summary = approvalSummary(tool, input);
      const settle = async (decision: 'allowed' | 'denied', by: 'user' | 'rule' | 'timeout', note = '') => {
        await approvals.record({ tool, summary: `${summary}${note && ` [${note}]`}`, decision, by, project: root });
        return decision === 'allowed';
      };
      const hooks = await hookCheck();
      if (!hooks.allowed) return settle('denied', 'rule', hooks.reason || 'blocked by hook');
      const plans = planning(conversationId);
      if (fromClaude) {
        const run: GateRun = { agent: 'claude', root, mayAllow: true, planning: plans, ...(conversationId ? { conversationId } : {}) };
        const { verdict } = await gate.check(run, tool, input);
        if (verdict !== 'pass') return verdict === 'allow';
      }
      const answer = await question({ message: `The agent wants to use ${tool}`, before: [], tool, input });
      return settle(answer === 'allow' ? 'allowed' : 'denied', answer === 'timeout' ? 'timeout' : 'user');
    },

    async change(raw) {
      const next = normalizeRules(raw);
      let agreed = '';
      for (;;) {
        const lines = looserChanges(store.get(), next);
        if (lines.join('\n') === agreed) break; // nothing gets looser, or exactly what the user said yes to
        if (lines.length > MAX_LINES) throw new Error('Change fewer rules at once.');
        if (asking) throw new Error('SkimpCode is already asking about another change to the rules.');
        asking = true;
        try {
          const pressed = await askNative({ message: 'Let agents do more?', detail: lines.join('\n'), buttons: ['Change the rules', 'Cancel'] });
          if (pressed !== 0 || !await touch('let agents do more')) return view();
        } finally {
          asking = false;
        }
        agreed = lines.join('\n');
      }
      store.save({ ...next, ...(store.get().carriedOver ? { carriedOver: true as const } : {}) });
      if (agreed) await approvals.record({ tool: 'Rules', summary: agreed.replaceAll('\n', '; '), decision: 'allowed', by: 'user' });
      onChange();
      return view();
    },

    carryOver(old) {
      const now = store.get();
      if (now.carriedOver || store.problem()) return view();
      const modes = old.modes && typeof old.modes === 'object' ? (old.modes as Record<string, RuleMode>) : {};
      const paths = Array.isArray(old.protected) ? old.protected.filter((p) => !OLD_DEFAULT_PROTECTED.has(p as string)) : [];
      const before = normalizeRules({ ...defaultRules(), rules: { ...defaultRules().rules, ...modes }, protected: paths });
      store.save({ ...strictest(now, before), carriedOver: true });
      onChange();
      return view();
    },

    close() {
      gate.close();
      store.close();
    },
  };
}
