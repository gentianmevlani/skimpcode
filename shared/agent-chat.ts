/** Public chat controls. Credentials and raw provider configuration never cross this boundary. */
export type ChatProvider = 'claude' | 'codex' | 'devin' | 'droid';
export const WORKSPACE_AGENTS = {
  codex: { id: 'ext:codex', name: 'Codex', runtime: 'codex' },
  claude: { id: 'ext:claude', name: 'Claude', runtime: 'claude-code' },
  google: { id: 'ext:gemini', name: 'Gemini', runtime: 'antigravity' },
  grok: { id: 'ext:grok', name: 'Grok', runtime: 'grok-build' },
  cerebras: { id: 'ext:cerebras', name: 'Cerebras', runtime: 'cerebras' },
  openrouter: { id: 'ext:openrouter', name: 'OpenRouter', runtime: 'openrouter' },
} as const;
export type WorkspaceProvider = keyof typeof WORKSPACE_AGENTS;
export function isWorkspaceProvider(value: unknown): value is WorkspaceProvider {
  return typeof value === 'string' && Object.hasOwn(WORKSPACE_AGENTS, value);
}
export type ModelSelection = { readonly model?: string; readonly reasoningEffort?: string };
type ChatControlProvider = ChatProvider | WorkspaceProvider;
export interface ChatModel { readonly id: string; readonly name: string; readonly efforts: readonly string[]; readonly defaultEffort: string | null; readonly isDefault: boolean; }
export interface ChatQuotaWindow { readonly label: string; readonly usedPercent: number; readonly resetsAt: number | null; }
export interface ChatCapabilities { readonly provider: ChatControlProvider; readonly models: readonly ChatModel[]; readonly limits: readonly ChatQuotaWindow[]; readonly checkedAt: string; readonly error: string | null; readonly limitsError: string | null; }
export interface ChatExtension { readonly id: string; readonly name: string; readonly description: string; readonly kind: 'plugin' | 'skill' | 'connector'; readonly installed: boolean; readonly enabled: boolean; }
export interface ChatExtensions { readonly items: readonly ChatExtension[]; readonly errors: readonly string[]; }
export type AgentChatRequest =
  | { readonly op: 'capabilities'; readonly provider: ChatControlProvider; readonly root?: string | null; readonly refresh?: boolean }
  | { readonly op: 'sessions'; readonly provider: ChatProvider; readonly offset?: number; readonly root?: string | null }
  | { readonly op: 'session'; readonly provider: ChatProvider; readonly id: string; readonly root?: string | null }
  | { readonly op: 'extensions'; readonly provider: ChatProvider; readonly kind: ChatExtension['kind']; readonly root?: string | null }
  | { readonly op: 'install-plugin'; readonly provider: ChatProvider; readonly id: string; readonly root?: string | null }
  | { readonly op: 'login-connector'; readonly provider: ChatProvider; readonly name: string; readonly root?: string | null }
  | { readonly op: 'add-skill'; readonly provider: ChatProvider; readonly root?: string | null }
  | { readonly op: 'add-connector'; readonly provider: ChatProvider; readonly name: string; readonly url: string; readonly root?: string | null }
  /** Open Terminal in `root` running the owner's own CLI, with `prompt` as its first message: the agent itself, with its own tools, outside Jargonaut's harness. */
  | { readonly op: 'handoff'; readonly provider: ChatProvider; readonly prompt: string; readonly root?: string | null }
  /** Open the owner's terminal in `root` (or the session's own folder) with the provider's CLI resuming `id` (a history id from `sessions`, or 'last'); `fork` opens it as a new parallel session. */
  | { readonly op: 'resume'; readonly provider: ChatProvider; readonly id: string; readonly fork?: boolean; readonly root?: string | null };
export type AgentChatResponse = ChatCapabilities | ChatExtensions | import('./agent-sessions.js').AgentSessionPage | import('./agent-sessions.js').ImportedAgentSession | { readonly ok: boolean; readonly message: string };
export interface AgentChatBridge { agentChat(request: AgentChatRequest): Promise<AgentChatResponse>; }
