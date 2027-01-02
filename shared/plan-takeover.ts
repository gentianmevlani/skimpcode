/** Which plans may carry a chat on when another runs out of usage. Only agents that can do the same work are here. */
export const TAKEOVER_PLANS = [
  { id: 'skimmer', label: 'Agent SKIM1.0', modelId: 'auto' },
  { id: 'claude-code', label: 'Claude Code', modelId: 'auto' },
  { id: 'codex', label: 'Codex', modelId: 'auto' },
  { id: 'gemini-cli', label: 'Antigravity', modelId: 'gemini-4-neon' },
  { id: 'tokenpass', label: 'Vercel Token Pass', modelId: 'zai/glm-5.3', api: true },
  { id: 'openrouter', label: 'OpenRouter', modelId: 'z-ai/glm-5.3:free', api: true },
  { id: 'groq', label: 'Groq', modelId: 'llama-3.3-70b-versatile', api: true },
  { id: 'fireworks', label: 'Fireworks', modelId: 'accounts/fireworks/models/deepseek-v3p1', api: true },
  { id: 'cerebras', label: 'Cerebras', modelId: 'gpt-oss-120b', api: true },
  { id: 'together', label: 'Together AI', modelId: 'meta-llama/Llama-3.3-70B-Instruct-Turbo', api: true },
  { id: 'deepseek', label: 'DeepSeek', modelId: 'deepseek-chat', api: true },
  { id: 'google', label: 'Gemini API', modelId: 'gemini-2.5-pro', api: true },
  { id: 'openai', label: 'OpenAI API', modelId: 'gpt-5.2', api: true },
  { id: 'anthropic', label: 'Anthropic API', modelId: 'claude-sonnet-4-6', api: true },
  { id: 'grok', label: 'Grok', modelId: 'grok-4.7', api: true },
  { id: 'ollama', label: 'Ollama', modelId: 'auto', local: true },
] as const;
export type TakeoverPlan = (typeof TAKEOVER_PLANS)[number]['id'];

/** Default waterfall when turning auto-takeover on: subscriptions first, Token Pass & fast/free APIs next, metered APIs, then local Ollama. */
export const DEFAULT_TAKEOVER_ORDER: readonly TakeoverPlan[] = [
  'skimmer',
  'claude-code',
  'codex',
  'gemini-cli',
  'tokenpass',
  'openrouter',
  'groq',
  'fireworks',
  'cerebras',
  'together',
  'deepseek',
  'google',
  'openai',
  'anthropic',
  'grok',
  'ollama',
];

const EXTRA_LABELS: Readonly<Record<string, string>> = {
  'bloody-skimmer': 'Bloody SKIM1.0',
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
