export declare const DEFAULT_PROTOCOL_VERSION = '2025-03-26';
export declare const SUPPORTED_PROTOCOL_VERSIONS: readonly ['2025-03-26', '2024-11-05'];

export declare const SERVER_INFO: {
  readonly name: 'islx-mcp';
  readonly version: string;
  readonly apiVersion: string;
};

export declare const SERVER_CAPABILITIES: {
  readonly tools: { readonly listChanged: false };
  readonly resources: { readonly subscribe: false; readonly listChanged: false };
  readonly prompts: { readonly listChanged: false };
};

export declare const DEFAULT_REPO_ROOT: string;
export declare const SDK_ENTRYPOINT: string;
export declare const GROWTH_PACK_PATH: string;
export declare const MULTIMODAL_ENTRYPOINT: string;
export declare const BENCHMARKS_ENTRYPOINT: string;
export declare const COMPACT_GRAMMAR_PATH: string;

export type WireFraming = 'ndjson' | 'lsp';

export interface FramedMessage {
  readonly framing: WireFraming;
  readonly rawText: string;
}

export interface McpToolAnnotations {
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly idempotentHint: boolean;
}

export interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly annotations: McpToolAnnotations;
  readonly inputSchema: Record<string, unknown>;
}

export interface McpToolResult {
  readonly content: readonly { readonly type: 'text'; readonly text: string }[];
  readonly structuredContent: Record<string, unknown>;
  readonly isError?: boolean;
}

export interface McpResourceDefinition {
  readonly uri: string;
  readonly name: string;
  readonly description: string;
  readonly mimeType: string;
}

export interface McpResourceContent {
  readonly uri: string;
  readonly mimeType: string;
  readonly text: string;
}

export interface McpPromptArgument {
  readonly name: string;
  readonly description: string;
  readonly required: boolean;
}

export interface McpPromptDefinition {
  readonly name: string;
  readonly description: string;
  readonly arguments: readonly McpPromptArgument[];
}

export interface McpPromptResult {
  readonly description: string;
  readonly messages: readonly {
    readonly role: 'user' | 'assistant';
    readonly content: { readonly type: 'text'; readonly text: string };
  }[];
}

export interface McpRuntimeContext {
  readonly sdk: Record<string, unknown>;
  readonly runtime: Record<string, unknown>;
  readonly workspaceRoot: string;
  readonly islxDir?: string | null;
  readonly sentinelPinned: Record<string, unknown>;
}

export declare const MCP_TOOL_DEFINITIONS: readonly McpToolDefinition[];
export declare const MCP_RESOURCES: readonly McpResourceDefinition[];
export declare const MCP_PROMPTS: readonly McpPromptDefinition[];

export declare function hasMcpTool(name: string): boolean;

/** Opt-in tool groups; `compiler` adds check/prove/build/absorb from packages/mcp. */
export declare const MCP_TOOLSETS: Readonly<Record<'compiler', readonly string[]>>;
export declare function parseMcpToolsets(raw: string | readonly string[] | null | undefined): string[];
export interface McpExtraTools {
  readonly definitions: readonly McpToolDefinition[];
  has: (name: string) => boolean;
  call: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
}
export declare function loadMcpToolsets(
  toolsets?: string | readonly string[],
  opts?: { workspaceRoot?: string },
): Promise<McpExtraTools | null>;
export declare function createMcpRuntimeContext(opts?: {
  workspaceRoot?: string;
  stateDir?: string | null;
  /** Used when no .islx/ workspace is found and stateDir is null; keeps capabilities across restarts. */
  fallbackStateDir?: string | null;
  signingKeyPair?: Record<string, unknown> | null;
  runtime?: Record<string, unknown> | null;
}): Promise<McpRuntimeContext>;

export declare function callMcpTool(
  name: string,
  args?: Record<string, unknown>,
  ctx?: McpRuntimeContext | null,
): Promise<McpToolResult>;

/** Zero Trip: run a raw request from stored capabilities with no model call, or return routed: false to hand it to the model. */
export declare function routeBeforeModel(
  request: string,
  opts?: { ctx?: McpRuntimeContext | null; ruleVersions?: Record<string, unknown> | null },
): Promise<{
  routed: boolean;
  executed: boolean;
  path: 'zero_model' | 'discovery_needed';
  decision: string;
  code: string;
  reason: string | null;
  capabilityId?: string;
  inputs?: Record<string, unknown>;
  result?: unknown;
  gates: Record<string, boolean>;
  [key: string]: unknown;
}>;

export declare function readMcpResource(
  uri: string,
  ctx?: McpRuntimeContext | null,
): Promise<McpResourceContent | null>;

export declare function getMcpPrompt(
  name: string,
  args?: Record<string, unknown>,
): McpPromptResult | null;

export declare function encodeResponse(payload: unknown, framing?: WireFraming): string;
export declare function drainFramedMessages(
  buffer: Buffer,
  opts?: { flushRemainder?: boolean; maxFrameBytes?: number },
): { readonly frames: FramedMessage[]; readonly remaining: Buffer };

export declare function handleMcpRequest(
  request: Record<string, unknown>,
  opts?: {
    ctx?: McpRuntimeContext | null;
    callTimeoutMs?: number;
    toolExecutor?: typeof callMcpTool;
    toolNames?: readonly string[] | null;
    extraTools?: McpExtraTools | null;
  },
): Promise<Record<string, unknown> | null>;

export declare function createIslxMcpServer(opts?: {
  workspaceRoot?: string;
  stateDir?: string | null;
  /** Used when no .islx/ workspace is found and stateDir is null; keeps capabilities across restarts. */
  fallbackStateDir?: string | null;
  signingKeyPair?: Record<string, unknown> | null;
  runtime?: Record<string, unknown> | null;
  callTimeoutMs?: number;
  toolNames?: readonly string[] | null;
  /** Opt-in tool groups to add, e.g. ['compiler']. */
  toolsets?: string | readonly string[];
}): {
  readonly serverInfo: typeof SERVER_INFO;
  readonly capabilities: typeof SERVER_CAPABILITIES;
  readonly supportedProtocolVersions: typeof SUPPORTED_PROTOCOL_VERSIONS;
  readonly tools: typeof MCP_TOOL_DEFINITIONS;
  readonly resources: typeof MCP_RESOURCES;
  readonly prompts: typeof MCP_PROMPTS;
  handleRequest: (request: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
  startStdio: (stdioOpts?: Record<string, unknown>) => {
    readonly done: Promise<void>;
    stop: () => void;
  };
};

export declare function startStdioMcpServer(opts?: {
  stdin?: NodeJS.ReadableStream;
  stdout?: NodeJS.WritableStream;
  stderr?: NodeJS.WritableStream;
  redirectConsoleLog?: boolean;
  callTimeoutMs?: number;
  maxFrameBytes?: number;
  workspaceRoot?: string;
  stateDir?: string | null;
  /** Used when no .islx/ workspace is found and stateDir is null; keeps capabilities across restarts. */
  fallbackStateDir?: string | null;
  signingKeyPair?: Record<string, unknown> | null;
  runtime?: Record<string, unknown> | null;
  toolExecutor?: typeof callMcpTool;
  toolNames?: readonly string[] | null;
  /** Opt-in tool groups to add, e.g. ['compiler']. */
  toolsets?: string | readonly string[];
}): {
  readonly done: Promise<void>;
  stop: () => void;
};

export declare function readCtxRuleVersions(ctx: McpRuntimeContext): Record<string, string> | null;
export declare function verifyCtxReceipt(ctx: McpRuntimeContext, sig: Record<string, unknown>): boolean;

export declare const LIFECYCLE_STATES: {
  readonly ACTIVE: 'ACTIVE';
  readonly REPAIR_REQUIRED: 'REPAIR_REQUIRED';
  readonly QUARANTINED: 'QUARANTINED';
};
export declare function inspectStoreLifecycle(ctx: McpRuntimeContext): Record<string, unknown>;
export declare function markCapabilityQuarantined(
  ctx: McpRuntimeContext,
  capId: string,
  reason?: string,
): Record<string, unknown>;
export declare function clearCapabilityQuarantine(
  ctx: McpRuntimeContext,
  capId: string,
): Record<string, unknown>;
export declare function coordinateStoreRepair(
  ctx: McpRuntimeContext,
  opts?: Record<string, unknown>,
): Promise<Record<string, unknown>>;

export declare function derivePolicyIndexingForCapability(opts?: Record<string, unknown>): Promise<{
  triggerPhrases: string[];
  domainFacets: string[];
  excludedConcepts: string[];
  inputCues: Record<string, unknown> | null;
  blockedStems?: string[];
}>;

export declare function mergePolicyVocabulary(
  declared?: { triggerPhrases?: string[]; domainFacets?: string[]; excludedConcepts?: string[] },
  policyIdx?: { triggerPhrases?: string[]; domainFacets?: string[]; excludedConcepts?: string[]; blockedStems?: string[] },
): Promise<{ triggerPhrases: string[]; domainFacets: string[]; excludedConcepts: string[] }>;

export declare const EXECUTION_TIERS: {
  readonly TIER_0: 'tier0_deterministic';
  readonly TIER_1: 'tier1_semantic';
  readonly TIER_2: 'tier2_fallback';
};
export declare function compileStoreSchemaMatchers(
  ctx: McpRuntimeContext,
): Promise<Record<string, unknown>>;
export declare function localSemanticProposer(
  request: string,
  ctx: McpRuntimeContext,
): Promise<Record<string, unknown> | null>;
export declare function authorizeSemanticProposal(
  opts?: Record<string, unknown>,
): Promise<Record<string, unknown>>;
export declare function routeWithTiers(
  request: string,
  opts?: Record<string, unknown>,
): Promise<Record<string, unknown>>;

export declare const TARIFF_ANSWER_JSON_SCHEMA: Record<string, unknown>;
export declare function parseStructuredAnswer(
  rawOutput: unknown,
  opts?: Record<string, unknown>,
): { ok: boolean; code: string; answer: number | null; unit?: string; reason?: string };
export declare function buildTier2FallbackEnvelope(
  opts?: Record<string, unknown>,
): Record<string, unknown>;
export declare function countRedundantRoutingCalls(
  toolCalls?: readonly Record<string, unknown>[],
): number;
