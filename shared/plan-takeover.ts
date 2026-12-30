/** Which plans may carry a chat on when another runs out of usage. Only agents that can do the same work are here. */
export const TAKEOVER_PLANS = [
  { id: 'skimmer', label: 'Agent SKIM1.0', modelId: 'auto' },
  { id: 'claude-code', label: 'Claude Code', modelId: 'auto' },
  { id: 'codex', label: 'Codex', modelId: 'auto' },
  { id: 'gemini-cli', label: 'Antigravity', modelId: 'gemini-4-neon' },
  { id: 'google', label: 'Gemini API', modelId: 'gemini-2.5-pro', api: true },
  { id: 'openrouter', label: 'OpenRouter', modelId: 'z-ai/glm-5.3:free', api: true },
  { id: 'cerebras', label: 'Cerebras', modelId: 'gpt-oss-120b', api: true },
  { id: 'grok', label: 'Grok', modelId: 'grok-4.7', api: true },
  { id: 'ollama', label: 'Ollama', modelId: 'auto', local: true },
] as const;
export type TakeoverPlan = (typeof TAKEOVER_PLANS)[number]['id'];

/** Default waterfall when turning auto-takeover on: subscriptions first, free API next, metered APIs, then zero-cost local Ollama. */
export const DEFAULT_TAKEOVER_ORDER: readonly TakeoverPlan[] = [
  'skimmer',
  'claude-code',
  'codex',
  'gemini-cli',
  'openrouter',
  'google',
  'cerebras',
  'grok',
  'ollama',
];

const EXTRA_LABELS: Readonly<Record<string, string>> = {
  claude: 'Claude Code',
  gemini: 'Antigravity',
  lmstudio: 'LM Studio',
  llamacpp: 'llama.cpp',
  mlx: 'MLX',
  gpt4all: 'GPT4All',
  'skimpcode-cloud': 'SkimpCode Cloud',
};

export const takeoverLabel = (id: string | null | undefined): string =>
  TAKEOVER_PLANS.find((p) => p.id === id)?.label ?? (id ? EXTRA_LABELS[id] : undefined) ?? String(id ?? 'The agent');

/** The step a continued turn opens with; the chat shows its target as a line of its own. */
export const TAKEOVER_STEP = 'Plan change';

/** A chat stopped by a limit with no allowed plan left. `at` is when `plan` resets, or null when nothing says. */
export interface TakeoverStop {
  readonly turnId: string;
  readonly plan: string | null;
  readonly at: number | null;
  readonly waiting: boolean;
}

export interface TakeoverView {
  readonly enabled: boolean;
  readonly order: readonly TakeoverPlan[];
  readonly stops: Readonly<Record<string, TakeoverStop>>;
}
