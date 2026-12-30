/**
 * `@islx/mcp` — Public Entrypoint for Dual-Framed SkimpCode MCP Server.
 */

export {
  DEFAULT_PROTOCOL_VERSION,
  SERVER_CAPABILITIES,
  SERVER_INFO,
  SUPPORTED_PROTOCOL_VERSIONS,
  createIslxMcpServer,
  drainFramedMessages,
  encodeResponse,
  handleMcpRequest,
  startStdioMcpServer,
} from './server.mjs';

export {
  BENCHMARKS_ENTRYPOINT,
  DEFAULT_REPO_ROOT,
  GROWTH_PACK_PATH,
  MCP_TOOL_DEFINITIONS,
  MCP_TOOLSETS,
  MULTIMODAL_ENTRYPOINT,
  SDK_ENTRYPOINT,
  callMcpTool,
  createMcpRuntimeContext,
  hasMcpTool,
  readCtxRuleVersions,
  routeBeforeModel,
  verifyCtxReceipt,
  loadMcpToolsets,
  parseMcpToolsets,
} from './tools.mjs';

export {
  LIFECYCLE_STATES,
  clearCapabilityQuarantine,
  coordinateStoreRepair,
  inspectStoreLifecycle,
  markCapabilityQuarantined,
} from './lifecycle.mjs';

export { derivePolicyIndexingForCapability, mergePolicyVocabulary } from './policy-indexer.mjs';

export {
  EXECUTION_TIERS,
  authorizeSemanticProposal,
  compileStoreSchemaMatchers,
  localSemanticProposer,
  routeWithTiers,
} from './semantic-proposer.mjs';

export {
  TARIFF_ANSWER_JSON_SCHEMA,
  buildTier2FallbackEnvelope,
  countRedundantRoutingCalls,
  parseStructuredAnswer,
} from './structured-output.mjs';

export {
  COMPACT_GRAMMAR_PATH,
  MCP_PROMPTS,
  MCP_RESOURCES,
  getMcpPrompt,
  readMcpResource,
} from './resources-and-prompts.mjs';
