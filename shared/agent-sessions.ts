import type { ChatProvider } from './agent-chat.js';

export interface AgentSessionMessage {
  readonly role: 'user' | 'bot';
  readonly text: string;
  readonly at: string;
}
export interface AgentSessionSummary {
  /** Opaque local identity. Never an arbitrary file path supplied by the renderer. */
  readonly id: string;
  readonly provider: ChatProvider;
  readonly title: string;
  readonly cwd: string | null;
  readonly updatedAt: string;
}
export interface AgentSessionPage {
  readonly sessions: readonly AgentSessionSummary[];
  readonly nextOffset: number | null;
  readonly errors: readonly string[];
}
export interface ImportedAgentSession extends AgentSessionSummary {
  readonly messages: readonly AgentSessionMessage[];
  readonly truncated: boolean;
}
