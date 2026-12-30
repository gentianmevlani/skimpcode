/**
 * ISL Behavioral Contract Compiler & Minimum-Permission Derivation Engine.
 *
 * Uses WholeStack `isl-core` (`parseIslDomain`) and enforces Jargonaut's closed host-owned
 * predicate vocabulary. Neither a user prompt nor a synthesis model can invent an unchecked
 * predicate or request broader permissions than the contract + static code require.
 */
import { parse as parseIslDomain } from '../packages/core/vendor/isl-parser/index.mjs';

export const ALLOWED_PRECONDITIONS = new Set([
  'scope_bound',
  'owner_approved',
  'no_active_agent_session',
  'offline_reinstall_proven',
  'checkpoint_verified_first',
]);

export const ALLOWED_POSTCONDITIONS = new Set([
  'restored_project_matches',
  'quarantine_recoverable',
  'selected_content_preserved',
  'logical_count_matches',
  'report_citations_verified',
  'staged_files_verified',
]);

export const ALLOWED_INVARIANTS = new Set([
  'protected_unchanged',
  'only_authorized_delta',
  'refused_transaction_unchanged',
  'git_history_unchanged',
  'no_credential_access',
]);

export const ALLOWED_PRIMITIVES = new Set(['archive', 'organize', 'quarantine', 'stage_write']);

/** Mandatory ISL postconditions required whenever a mutating primitive is requested. */
const PRIMITIVE_REQUIRED_POST = {
  archive: 'restored_project_matches',
  quarantine: 'quarantine_recoverable',
  organize: 'selected_content_preserved',
  stage_write: 'staged_files_verified',
};

export function compileIslContract(islText, { expectedDomain, expectedBehavior, requestedPrimitives = [], risk = 'readOnly' } = {}) {
  const parsed = parseIslDomain(islText);
  if (!parsed.success || !parsed.domain) {
    return {
      ok: false,
      errors: [`ISL syntax error: ${(parsed.errors ?? []).map((e) => e.message).join('; ') || 'failed to parse domain'}`],
    };
  }

  const domain = parsed.domain;
  const errors = [];
  if (expectedDomain && domain.name?.name !== expectedDomain) {
    errors.push(`ISL domain "${domain.name?.name}" does not match expected "${expectedDomain}".`);
  }
  if (!domain.version?.value) {
    errors.push('ISL domain must declare an explicit version.');
  }

  // Validate EffectScope entity permissions: agents can NEVER hold write/delete without owner!
  const scopeEntity = domain.entities?.find((e) => e.name?.name === 'EffectScope');
  const rules = scopeEntity?.permissions?.rules ?? [];
  const normalizedPerms = rules.map((r) => [
    r.action,
    Boolean(r.allow?.owner),
    (r.allow?.roles ?? []).map((x) => x.name),
  ]);
  for (const [action, ownerAllowed, roles] of normalizedPerms) {
    if ((action === 'write' || action === 'delete') && (!ownerAllowed || roles.includes('agent'))) {
      errors.push(`ISL entity permission violation: "${action}" may only be granted to owner, never agent.`);
    }
  }
  if (normalizedPerms.length === 0) {
    errors.push('ISL domain must declare entity EffectScope with explicit read/write/delete permissions.');
  }

  const behavior = expectedBehavior
    ? domain.behaviors?.find((b) => b.name?.name === expectedBehavior)
    : domain.behaviors?.[0];
  if (!behavior) {
    errors.push(`ISL behavior "${expectedBehavior ?? '<first>'}" not found in domain.`);
    return { ok: false, errors };
  }

  const idNames = (nodes) => (nodes ?? []).map((n) => (n.kind === 'Identifier' ? n.name : String(n.name ?? '')));
  const preconditions = idNames(behavior.preconditions);
  const postBlock = behavior.postconditions?.find((p) => p.condition === 'success');
  const postconditions = idNames(postBlock?.predicates);
  const invariants = idNames(behavior.invariants);

  if (!preconditions.includes('scope_bound')) {
    errors.push('Every Ability contract must require precondition `scope_bound`.');
  }
  const mutates = requestedPrimitives.length > 0 || risk !== 'readOnly';
  if (mutates && !preconditions.includes('owner_approved')) {
    errors.push('Every mutating Ability contract must require precondition `owner_approved`.');
  }
  if (risk === 'irreversible' || risk === 'externalSideEffect') {
    errors.push(`V1 Forge refuses risk class "${risk}": no V1 publication authority exists for irreversible or external side effects.`);
  }

  for (const p of preconditions) {
    if (!ALLOWED_PRECONDITIONS.has(p)) errors.push(`Unknown or unverified ISL precondition "${p}".`);
  }
  if (postconditions.length === 0) {
    errors.push('Every Ability contract must declare at least one `success implies { ... }` postcondition.');
  }
  for (const p of postconditions) {
    if (!ALLOWED_POSTCONDITIONS.has(p)) errors.push(`Unknown or unverified ISL postcondition "${p}".`);
  }
  for (const inv of invariants) {
    if (!ALLOWED_INVARIANTS.has(inv)) errors.push(`Unknown or unverified ISL invariant "${inv}".`);
  }

  for (const reqInv of ['only_authorized_delta', 'refused_transaction_unchanged']) {
    if (!invariants.includes(reqInv)) {
      errors.push(`Missing mandatory safety invariant "${reqInv}".`);
    }
  }
  if (mutates && !invariants.includes('protected_unchanged')) {
    errors.push('Mutating abilities must declare invariant `protected_unchanged`.');
  }

  for (const prim of requestedPrimitives) {
    if (!ALLOWED_PRIMITIVES.has(prim)) {
      errors.push(`Unsupported native primitive "${prim}".`);
      continue;
    }
    const mustHave = PRIMITIVE_REQUIRED_POST[prim];
    if (mustHave && !postconditions.includes(mustHave)) {
      errors.push(`Primitive "${prim}" requires ISL postcondition "${mustHave}".`);
    }
  }

  if (requestedPrimitives.includes('quarantine') && requestedPrimitives.includes('archive')) {
    if (!preconditions.includes('checkpoint_verified_first')) {
      errors.push('Abilities combining `archive` and `quarantine` must enforce `checkpoint_verified_first`.');
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    compiled: errors.length === 0
      ? {
          domain: domain.name.name,
          version: domain.version.value,
          behavior: behavior.name.name,
          mutates,
          risk,
          preconditions,
          postconditions,
          invariants,
        }
      : null,
  };
}

/**
 * Derives the strict minimum permission manifest from:
 *   1. Static AST analysis of `ability.mjs`
 *   2. Compiled ISL contract
 *   3. Declared Cortex/Exo/Volition primitives
 * Refuses any requested permission that exceeds what is strictly needed or violates V1 boundaries.
 */
export function deriveMinimumPermissions({
  staticReport,
  compiledContract,
  requestedPrimitives = [],
  requestedExoQueries = false,
  requestedCortexInventory = false,
  requestedExtraGrants = [],
}) {
  const errors = [];
  if (!staticReport?.ok) errors.push('Cannot derive permissions for a module failing static security guard.');
  if (!compiledContract) errors.push('Cannot derive permissions without a compiled ISL contract.');
  if (requestedExtraGrants.length > 0) {
    errors.push(`Self-granted or extra permissions refused: ${requestedExtraGrants.join(', ')}`);
  }
  if (errors.length > 0) return { ok: false, errors, manifest: null };

  const primitives = [...new Set(requestedPrimitives)].sort();
  const manifest = {
    schema: 'jargonaut.minimum-permissions/v1',
    sandbox: {
      engine: 'macos-seatbelt-v1',
      allowReadScopeRoot: Boolean(staticReport.capabilities.readsFs || primitives.length > 0 || requestedExoQueries),
      allowWriteScratchOnly: true,
      allowLiveFilesystemWrite: false, // Live mutations ONLY happen through host Volition staged primitives
      allowNetwork: false,
      allowProcessFork: false,
      allowProcessExec: ['pinned-node-binary-only'],
      allowMachLookup: false,
      denyProtectedPaths: true,
      denyDotEnvAndCredentials: ['.env', '.ssh', '.aws', '.gnupg', 'Library/Keychains'],
    },
    hostCapabilities: {
      cortexInventoryRead: Boolean(requestedCortexInventory),
      exoDeterministicKernel: Boolean(requestedExoQueries),
      volitionStagedPrimitives: primitives,
      requiresOwnerApproval: compiledContract.mutates,
      targetAuthorityChannel: 'authenticated-native-xpc',
    },
    invariantsEnforced: compiledContract.invariants,
  };

  return { ok: true, errors: [], manifest };
}
