// "Auto (by task)": picks the agent's model for each turn from how hard the task looks, so quick questions
// run on the small model and only risky or sprawling work pays for the largest. Uses the same local classifier
// as the smart router (no model call): L1 quick/read-only, L2 ordinary edit, L3 multi-step, L4 critical.
import { classifyTaskForSmartRouting, type ComplexityLevel } from '../shared/smart-model-router.js';

export const AUTO_MODEL = 'auto';

const TIERS: Readonly<Record<string, Readonly<Record<ComplexityLevel, { readonly model: string; readonly label: string }>>>> = {
  'claude-code': {
    L1: { model: 'claude-haiku-5-5', label: 'Haiku 5.5' },
    L2: { model: 'claude-sonnet-5-6', label: 'Sonnet 5.6' },
    L3: { model: 'claude-sonnet-5-6', label: 'Sonnet 5.6' },
    L4: { model: 'claude-opus-5-6', label: 'Opus 5.6' },
  },
  codex: {
    L1: { model: 'gpt-6-luna', label: 'GPT-6-Luna' },
    L2: { model: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' },
    L3: { model: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' },
    L4: { model: 'gpt-6.3-astra', label: 'GPT-6.3-Astra' },
  },
};

const LEVEL_WORDS: Readonly<Record<ComplexityLevel, string>> = {
  L1: 'quick or read-only',
  L2: 'ordinary edit',
  L3: 'multi-step work',
  L4: 'risky or wide-reaching',
};

/** The name we show for a model id, or the id itself when we have none. */
export function modelLabel(providerId: string, model: string): string {
  return Object.values(TIERS[providerId] ?? {}).find((t) => t.model === model)?.label ?? model;
}

export function supportsAutoModel(providerId: string): boolean {
  return Object.hasOwn(TIERS, providerId);
}

export interface ModelPick {
  readonly model: string;
  readonly label: string;
  readonly level: ComplexityLevel;
  /** Raised or calibrated thinking effort; null keeps the model's own default. */
  readonly effort: 'low' | 'medium' | 'high' | 'xhigh' | null;
  readonly why: string;
  /** The user or host selected an exact level, so a cached thread cannot change it. */
  readonly fixedLevel?: boolean;
}

const RANK: Readonly<Record<ComplexityLevel, number>> = { L1: 0, L2: 1, L3: 2, L4: 3 };

// A conversation keeps the model its agent thread started on: switching models mid-thread throws away the prompt
// cache (cached input costs a tenth). It only moves up, when a later message needs a bigger model.
// ponytail: in memory, so a restart re-picks; persist next to the account state if that shows up in costs.
const MAX_THREADS = 500;
const threadLevel = new Map<string, ComplexityLevel>();

export function stickToThread(providerId: string, thread: string | null | undefined, pick: ModelPick): ModelPick {
  const tiers = TIERS[providerId];
  const held = thread ? threadLevel.get(thread) : undefined;
  if (!tiers || !held || pick.fixedLevel || RANK[held] <= RANK[pick.level]) return pick;
  const tier = tiers[held];
  return { ...pick, ...tier, level: held, why: `kept for this conversation (${LEVEL_WORDS[held]})` };
}

export function rememberThread(thread: string | null | undefined, level: ComplexityLevel): void {
  if (!thread) return;
  threadLevel.delete(thread);
  threadLevel.set(thread, level);
  if (threadLevel.size > MAX_THREADS) {
    const oldest = threadLevel.keys().next().value;
    if (oldest !== undefined) threadLevel.delete(oldest);
  }
}

export interface RepairEvidence {
  readonly code: string;
  readonly rejected: number;
  readonly previousModel: string;
  readonly regressionCount?: number;
  readonly diagnostics?: readonly { path: string; code: number; line: number; column: number }[];
}

// The host supplies evidence only for a user-initiated retry of the same task.
// Never derive rejection counts or status from the prompt or model output.
export function pickModel(
  providerId: string,
  request: string,
  opts: { readonly verification?: RepairEvidence; readonly historyTurns?: number } = {},
): ModelPick | null {
  if (!supportsAutoModel(providerId)) return null;
  const tiers = TIERS[providerId]!;
  const c = classifyTaskForSmartRouting({ prompt: request, historyTurns: opts.historyTurns });
  if (c.explicitOverride) {
    const level = c.explicitOverride === 'frontier' ? 'L4' : 'L1';
    return { ...tiers[level], level, effort: null, fixedLevel: true, why: 'explicit user choice' };
  }

  const evidence = opts.verification;
  if (evidence?.code === 'REPAIR_LIMIT' && evidence.rejected === 3 &&
      (evidence.regressionCount === undefined || (Number.isSafeInteger(evidence.regressionCount) &&
        evidence.regressionCount > 0 && evidence.regressionCount <= evidence.rejected))) {
    const levels = Object.keys(RANK) as ComplexityLevel[];
    const previous = levels.find(level => tiers[level].model === evidence.previousModel);
    if (previous) {
      // Adjacent levels can use the same model. Advance one distinct model,
      // staying with the selected provider even at its highest tier.
      const next = levels.find(level => RANK[level] > RANK[previous] && tiers[level].model !== evidence.previousModel);
      const level = next ?? previous;
      return {
        ...tiers[level], level, effort: 'high', fixedLevel: true,
        why: `${evidence.rejected} edits rejected by verification on ${tiers[previous].label}${next ? '' : ' (highest model)'}` +
          (evidence.regressionCount ? ` · ${evidence.regressionCount} broke saved examples` : ''),
      };
    }
  }

  const level = c.complexity;
  return {
    ...tiers[level], level, effort: null,
    why: `${LEVEL_WORDS[level]}${c.signals[0] ? `: ${c.signals[0].detail}` : ''}`,
  };
}

