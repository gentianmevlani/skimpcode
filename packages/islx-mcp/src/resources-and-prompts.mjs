/**
 * 5 Live MCP Resources & 4 Guided MCP Workflow Prompts (`@islx/mcp/resources`).
 */

import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_REPO_ROOT, createMcpRuntimeContext } from './tools.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const COMPACT_GRAMMAR_PATH = resolve(DEFAULT_REPO_ROOT, 'docs/ISLX-COMPACT-GRAMMAR-CARD.md');
const LOCAL_COMPACT_GRAMMAR_PATH = resolve(HERE, 'compact-grammar-card.md');

function isDatalessFile(p) {
  try {
    const st = lstatSync(p);
    return st.isFile() && st.size > 0 && st.blocks === 0;
  } catch {
    return false;
  }
}

export const MCP_RESOURCES = Object.freeze([
  {
    uri: 'islx://runtime/status',
    name: 'SkimpCode Live Runtime Status',
    description: 'Live @islx/sdk subsystem bindings, capability counts, and state root hash.',
    mimeType: 'application/json',
  },
  {
    uri: 'islx://capabilities/catalog',
    name: 'SkimpCode Capability Catalog',
    description: 'Compact structured semantic signatures, typed I/O ports, and permission scopes.',
    mimeType: 'application/json',
  },
  {
    uri: 'islx://state/timeline',
    name: 'SkimpCode State Runtime Timeline',
    description: 'Hash-chained event ledger, entities, and cryptographic verification status.',
    mimeType: 'application/json',
  },
  {
    uri: 'islx://authority/sentinel',
    name: 'SkimpCode 6-Axis Sentinel Bindings',
    description: 'Live 6-axis workspace Sentinel bindings and authority ledger integrity.',
    mimeType: 'application/json',
  },
  {
    uri: 'islx://spec/compact-grammar',
    name: 'SkimpCode Compact Grammar Card',
    description: 'Authoritative .islx syntax & pass@1 authoring reference card.',
    mimeType: 'text/markdown',
  },
  {
    uri: 'islx://ecosystem/packs',
    name: 'SkimpCode First-Party Ecosystem Packs',
    description: 'Live inventory of Growth, VibeCheck, Meridian 3D Studio, and Exo Reflexes packs, skills, and capability IDs.',
    mimeType: 'application/json',
  },
  {
    uri: 'islx://reflexes/active',
    name: 'SkimpCode Active State Reflexes',
    description: 'Live event-driven reflex rules, execution logs, suppressed runs, and pending Ed25519 approvals.',
    mimeType: 'application/json',
  },
]);

export async function readMcpResource(uri, ctx = null) {
  const activeCtx = ctx || (await createMcpRuntimeContext());
  const { runtime } = activeCtx;

  switch (uri) {
    case 'islx://runtime/status': {
      const payload = {
        apiVersion: runtime.apiVersion,
        workspaceRoot: runtime.workspaceRoot,
        subsystems: runtime.subsystems,
        capabilities: runtime.capabilities.size(),
        stateSeq: runtime.stateRuntime.seq,
        rootStateHash: runtime.stateRuntime.getRootStateHash(),
      };
      return { uri, mimeType: 'application/json', text: JSON.stringify(payload, null, 2) };
    }

    case 'islx://capabilities/catalog': {
      const catalog = runtime.resolver.exportDiscoveryCatalog({ maxPermissionScope: 'privileged' });
      return { uri, mimeType: 'application/json', text: JSON.stringify({ count: catalog.length, catalog }, null, 2) };
    }

    case 'islx://state/timeline': {
      const events = typeof runtime.stateRuntime.readEvents === 'function' ? runtime.stateRuntime.readEvents() : [];
      const payload = {
        seq: runtime.stateRuntime.seq,
        rootStateHash: runtime.stateRuntime.getRootStateHash(),
        ledger: runtime.state.verifyLedger(),
        events,
      };
      return { uri, mimeType: 'application/json', text: JSON.stringify(payload, null, 2) };
    }

    case 'islx://authority/sentinel': {
      const liveBindings = runtime.authorityEngine.captureWorkspaceBindings();
      const check = runtime.authority.checkSentinel({
        expectedBindings: activeCtx.sentinelPinned,
        liveBindings,
      });
      const ledger = runtime.authority.verifyLedgerIntegrity();
      return {
        uri,
        mimeType: 'application/json',
        text: JSON.stringify({ sentinel: check, liveBindings, ledger }, null, 2),
      };
    }

    case 'islx://spec/compact-grammar': {
      const grammarPath =
        existsSync(COMPACT_GRAMMAR_PATH) && !isDatalessFile(COMPACT_GRAMMAR_PATH)
          ? COMPACT_GRAMMAR_PATH
          : LOCAL_COMPACT_GRAMMAR_PATH;
      if (!existsSync(grammarPath)) {
        throw new Error(`Compact grammar reference not found at ${COMPACT_GRAMMAR_PATH}`);
      }
      return {
        uri,
        mimeType: 'text/markdown',
        text: readFileSync(grammarPath, 'utf8'),
      };
    }

    case 'islx://ecosystem/packs': {
      const inventory =
        typeof runtime.ecosystem?.getInventory === 'function' ? runtime.ecosystem.getInventory() : null;
      return {
        uri,
        mimeType: 'application/json',
        text: JSON.stringify(inventory || { ok: false, packs: {} }, null, 2),
      };
    }

    case 'islx://reflexes/active': {
      const hasReflexes = Boolean(runtime.reflexes && typeof runtime.reflexes.list === 'function');
      const payload = hasReflexes
        ? {
            subscribed: runtime.reflexes.isSubscribed(),
            rules: runtime.reflexes.list(),
            executions: runtime.reflexes.executions(),
            suppressed: runtime.reflexes.suppressed(),
            pendingApprovals: runtime.reflexes.pendingApprovals(),
            approvals: runtime.reflexes.approvals(),
          }
        : { subscribed: false, rules: [], executions: [], suppressed: [], pendingApprovals: [], approvals: [] };
      return {
        uri,
        mimeType: 'application/json',
        text: JSON.stringify(payload, null, 2),
      };
    }

    default:
      return null;
  }
}

export const MCP_PROMPTS = Object.freeze([
  {
    name: 'islx-execute-verified',
    description: 'Resolve, execute at 0 model tokens, and verify the Ed25519 receipt for a goal.',
    arguments: [
      { name: 'intent', description: 'Goal or intent to resolve and execute.', required: true },
      { name: 'domain', description: 'Optional domain host or facet.', required: false },
      { name: 'scope', description: 'Permission scope (default read_only).', required: false },
    ],
  },
  {
    name: 'islx-crystallize-function',
    description: 'Lower, Dual-SMT prove, and Wasm-compile a deterministic JS function with an independent contract.',
    arguments: [
      { name: 'capabilityId', description: 'Target capabilityId.', required: true },
      { name: 'jsSource', description: 'Deterministic JS function source.', required: false },
      { name: 'contractHint', description: 'Preconditions/postconditions summary.', required: false },
    ],
  },
  {
    name: 'islx-witness-ui',
    description: 'Run the multimodal lifecycle against a simulated in-memory page and verify its witness receipt.',
    arguments: [
      { name: 'goal', description: 'UI or 3D spatial actuation goal.', required: true },
      { name: 'targetSelector', description: 'Target DOM selector or spatial entity.', required: false },
      { name: 'origin', description: 'Target origin URL.', required: false },
    ],
  },
  {
    name: 'islx-audit-state-replay',
    description: 'Audit @islx/state-runtime ledger integrity and verify bit-exact deterministic state replay.',
    arguments: [
      { name: 'fromSeq', description: 'Optional starting sequence number.', required: false },
      { name: 'toSeq', description: 'Optional ending sequence number.', required: false },
    ],
  },
]);

const PROMPT_BY_NAME = new Map(MCP_PROMPTS.map((p) => [p.name, p]));

export function getMcpPrompt(name, args = {}) {
  const spec = PROMPT_BY_NAME.get(name);
  if (!spec) return null;

  switch (name) {
    case 'islx-execute-verified': {
      const intent = args.intent || 'calculate net margin';
      const domain = args.domain || null;
      const scope = args.scope || 'read_only';
      return {
        description: spec.description,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Execute the intent "${intent}" safely via SkimpCode:`,
                `1. Call \`islx_resolve\` with intent="${intent}"${domain ? `, domain="${domain}"` : ''}, scope="${scope}" to inspect confidence, contrastive margin, and DAG waves.`,
                '2. If it resolved to a capability, call `islx_execute` with the same parameters plus the `inputs` that capability needs. If it abstained, say so instead of guessing.',
                `3. Call \`islx_verify_receipt\` on the returned \`receipt\` to prove Ed25519 authenticity offline.`,
                `4. Summarize the verified output, token count (0 tok when deterministic), and state event sequence.`,
              ].join('\n'),
            },
          },
        ],
      };
    }

    case 'islx-crystallize-function': {
      const capId = args.capabilityId || 'math.clamp_nonneg';
      const jsSource = args.jsSource || 'function clampNonNeg(x) { if (x < 0) return 0; return x; }';
      const hint = args.contractHint || 'preconditions: ["input.x >= -1000"], postconditions: ["result.value >= 0"]';
      return {
        description: spec.description,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Crystallize JS function into a Dual-SMT-proved Wasm capability "${capId}":`,
                `1. Read \`islx://spec/compact-grammar\` if authoring an ISL domain contract.`,
                `2. Call \`islx_crystallize_js\` with capId="${capId}", agentJsCode=${JSON.stringify(jsSource)}, and an independent \`normativeContract\` (${hint}).`,
                `3. Execute the newly promoted capability via \`islx_execute\` with capabilityId="${capId}" to verify 0-token Wasm reuse.`,
              ].join('\n'),
            },
          },
        ],
      };
    }

    case 'islx-witness-ui': {
      const goal = args.goal || 'Click submit button';
      const selector = args.targetSelector || '#submit-btn';
      const origin = args.origin || 'https://app.islx.local/workspace';
      return {
        description: spec.description,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Run a SIMULATED multimodal actuation for "${goal}" (in-memory page; no real browser or app is touched):`,
                `1. Call \`islx_multimodal_witness\` with goal="${goal}", targetSelector="${selector}", pageUrl="${origin}".`,
                `2. Call \`islx_verify_receipt\` on the returned \`witnessReceipt\`.`,
                '3. Report the lifecycle stages and the receipt check, and state clearly that this was a simulation, not an action on a real page.',
              ].join('\n'),
            },
          },
        ],
      };
    }

    case 'islx-audit-state-replay': {
      const fromSeq = args.fromSeq ? Number(args.fromSeq) : 1;
      const toSeqText = args.toSeq ? `, toSeq=${Number(args.toSeq)}` : '';
      return {
        description: spec.description,
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: [
                `Audit SkimpCode state & authority integrity:`,
                `1. Call \`islx_state_query\` to inspect live entities, hash-chained events, and Ed25519 ledger verification.`,
                `2. Call \`islx_state_replay\` with fromSeq=${fromSeq}${toSeqText} to prove \`replayedRootStateHash === liveRootStateHash\`.`,
                `3. Call \`islx_authority_gate\` with action="check_sentinel" and action="verify_ledger".`,
              ].join('\n'),
            },
          },
        ],
      };
    }

    default:
      return null;
  }
}
