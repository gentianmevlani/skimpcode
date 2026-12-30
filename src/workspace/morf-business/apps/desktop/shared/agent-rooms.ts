/**
 * Agent rooms beyond Morf: Claude and Codex on the owner's own plans, and OpenRouter models on
 * the owner's OpenRouter key. Each room runs the same governed harness (ISL, Volition, ShipGate);
 * only the model differs. Several rooms can run at once in one repository: each run's writes are
 * held until ShipGate says SHIP, then written only if the files are still what it verified.
 */
import type { AgentRoomProvider } from './hub-api.js';

export interface OpenWeightModel {
  /** The OpenRouter model slug (GET https://openrouter.ai/api/v1/models). */
  readonly slug: string;
  readonly name: string;
  readonly maker: string;
  readonly free?: boolean;
}

/** The very best open weights, verified tool-capable against OpenRouter's public catalog on
 * 2026-11-02: the owner wants the top tier only (owner, 2026-11-02) — Kimi K3.1 Pro, GLM 5.3,
 * Gemini 4 Argon, Muse Wonder, and the other flagship open models; no Flash/Spark variants and
 * no free-tier endpoints. Catalog: https://openrouter.ai/api/v1/models. Selection never changes
 * a saved billing route.
 */
export const OPEN_WEIGHT_MODELS: readonly OpenWeightModel[] = [
  { slug: 'moonshotai/kimi-k3.1-pro', name: 'Kimi K3.1 Pro', maker: 'Moonshot AI' },
  { slug: 'z-ai/glm-5.3', name: 'GLM 5.3', maker: 'Z.ai' },
  { slug: 'google/gemini-4-argon', name: 'Gemini 4 Argon', maker: 'Google' },
  { slug: 'meta/muse-wonder', name: 'Muse Wonder', maker: 'Meta' },
  { slug: 'deepseek/deepseek-v4.1-flash-1017', name: 'DeepSeek V4.1 Flash', maker: 'DeepSeek' },
  { slug: 'minimax/minimax-m3.1-flash', name: 'MiniMax M3.1 Flash', maker: 'MiniMax' },
  { slug: 'xiaomi/mimo-v2.6-pro', name: 'MiMo-V2.6-Pro', maker: 'Xiaomi' },
  { slug: 'tencent/hy4-preview', name: 'Tencent Hy4 preview', maker: 'Tencent' },
];

/** Only a listed model can run in a room: a renderer cannot name any other OpenRouter model. */
export function isOpenWeightModel(value: unknown): value is string {
  return typeof value === 'string' && OPEN_WEIGHT_MODELS.some((m) => m.slug === value);
}

/** One room's lane: its runs take one message at a time, and its output streams under this tag. */
export function agentRoomLane(provider: AgentRoomProvider, model?: string | null): string {
  return provider === 'openrouter' ? `openrouter:${model ?? ''}` : provider;
}
