// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT); type-checked in Morf, not here.
/**
 * Agent context compression: which engine shrinks what is SENT to the model (never what the harness,
 * the loop or the change card reads), and the per-call stats it reports.
 *
 *   - 'morf'     — agent-compact.ts only (the default and the behavior before Headroom existed).
 *   - 'headroom' — Headroom compresses older tool results; the newest result, skill reads and
 *                  ShipGate repair fields keep Jargonaut's rules. Any Headroom failure sends the request
 *                  Morf-compacted instead.
 *   - 'both'     — Jargonaut compactor first, Headroom second, same fallback.
 */
export const AGENT_COMPRESSION_MODES = ['morf', 'headroom', 'both'] as const;
export type AgentCompressionMode = (typeof AGENT_COMPRESSION_MODES)[number];

/** Settings key (owned by the Settings UI; see docs/handoff/lane-H-needs-settings-ui.md). */
export const AGENT_COMPRESSION_SETTING_KEY = 'agentCompression';
export const DEFAULT_AGENT_COMPRESSION: AgentCompressionMode = 'morf';

export function isAgentCompressionMode(value: unknown): value is AgentCompressionMode {
  return typeof value === 'string' && (AGENT_COMPRESSION_MODES as readonly string[]).includes(value);
}

/** Unknown or missing values fall back to the default: a bad setting never changes behavior. */
export function agentCompressionMode(value: unknown): AgentCompressionMode {
  return isAgentCompressionMode(value) ? value : DEFAULT_AGENT_COMPRESSION;
}

/**
 * One model call. Token counts are the deterministic estimate ceil(utf8 bytes / 4) of the messages
 * the loop built (before) and the messages actually sent (after) — not provider-billed tokens.
 * Duration and counts only, never content.
 */
export interface AgentCompressionTurnStats {
  readonly mode: AgentCompressionMode;
  readonly tokensBefore: number;
  readonly tokensAfter: number;
  /** tokensAfter / tokensBefore (1 when nothing was built). */
  readonly ratio: number;
  /** Time spent compressing this call, excluding the model call. */
  readonly ms: number;
  /** Which engine actually produced the sent messages. 'morf-fallback' = Headroom was asked and failed. */
  readonly engine: 'morf' | 'headroom' | 'both' | 'morf-fallback';
  /** Older tool results Headroom replaced this call (0 for 'morf'). */
  readonly headroomResults: number;
  /** Short reason when engine is 'morf-fallback'. Never message content. */
  readonly fallbackReason?: string;
}

export type AgentCompressionStatsListener = (stats: AgentCompressionTurnStats) => void;
