// A learned repair is a signed index into a checked publication, not a
// capability or a permission to write. Keep source and vectors in the checkout.
import { captureFunction, functionFilesCurrent, functionMaterial, unsafeReview } from './saved-functions.mjs';
import {
  editContractPaths,
  matchesRepairExamples,
  parseContractFunction,
  proveRepair,
} from './edit-contracts.mjs';
import { digest } from './edit-versions.mjs';
import { physicalWorkspaceBinding } from './flow-authority.mjs';
import { blob, lockReason, TEST_FILE } from './scope-guard.mjs';
import { created } from './function-history.mjs';

const schema = 'islx.repair-pattern/v1';
const sessionKey = (host, conv) => host._sha256([conv.conversationId, conv.sessionId]);
const maxProbes = 3;
const smallModel = /(?:^|[-.:/])(?:mini|nano|haiku|flash|lite|instant|small|tiny)(?:$|[-.:/])/i;

export function isTeacher(provider, model) {
  if (typeof model !== 'string' || smallModel.test(model)) return false;
  switch (provider) {
    case 'codex':
      return /^(?:openai\/)?gpt-[56](?:[.-][a-z0-9.]+)*$/i.test(model);
    case 'claude-code':
      return /^(?:claude-)?(?:sonnet|opus)(?:[-.][a-z0-9]+)*$/i.test(model);
    case 'gemini-cli':
      return /^gemini-[\d.]+-pro(?:-[\w-]+)?$/i.test(model);
    case 'openrouter':
      return /^(?:openai\/gpt-[56]|anthropic\/claude-(?:opus|sonnet)|google\/gemini-[\d.]+-pro)(?:[.-][a-z0-9.]+)*$/i.test(
        model,
      );
    default:
      return false;
  }
}

export function canLearnFromLibrary(provider, model) {
  if (!model || model === 'auto' || isTeacher(provider, model)) return false;
  if (['openrouter', 'cerebras', 'ollama'].includes(provider)) return true;
  return ['codex', 'claude-code', 'gemini-cli'].includes(provider) && smallModel.test(model);
}

function validPath(path) {
  return (
    typeof path === 'string' &&
    path.length <= 320 &&
    /^(?:[\w.-]+\/)*[\w.-]+\.[cm]?[jt]s$/i.test(path) &&
    !path.split('/').some((segment) => ['.', '..', 'node_modules', '.git'].includes(segment)) &&
    !TEST_FILE.test(path)
  );
}

export function requestedRepair(prompt) {
  if (!/\b(?:fix|repair|correct|restore|debug|resolve|patch)\b/i.test(prompt)) return;
  const paths = new Set(
    [
      ...prompt.matchAll(/(?:^|[\s@('"‘“\x60])((?:[\w.-]+\/)*[\w.-]+\.[cm]?[jt]s)(?=$|[\s.,;:'"’”)\x60])/gi),
    ].map((m) => m[1].replace(/^\.\//, '')),
  );
  if (paths.size === 1 && validPath([...paths][0])) return [...paths][0];
}

function allowed(context, binding) {
  return (
    validPath(binding.path) &&
    !lockReason({ path: binding.path, status: 'M' }, context.locks) &&
    context.canRead(binding.path) &&
    context.canRead(binding.contractPath)
  );
}

// Match parameter position and operator structure, never names or prompt words.
// The new contract decides whether a constant or formula can transfer.
function shape(fn, names) {
  const { ts, params, expression } = fn;
  let nodes = 0;
  function render(n) {
    if (++nodes > 64) throw Error('Expression too large');
    if (ts.isIdentifier(n)) {
      const i = params.indexOf(n.text);
      if (i < 0) throw Error('Free variable');
      return names ? names[i] : '$' + i;
    }
    if (
      ts.isNumericLiteral(n) &&
      /^(?:0|[1-9]\d*)$/.test(n.getText()) &&
      Number.isSafeInteger(Number(n.text))
    )
      return names ? n.getText() : '#';
    if (ts.isParenthesizedExpression(n)) return render(n.expression);
    if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.MinusToken)
      return '(-' + render(n.operand) + ')';
    if (ts.isBinaryExpression(n) && ['+', '-', '*'].includes(n.operatorToken.getText()))
      return '(' + render(n.left) + ' ' + n.operatorToken.getText() + ' ' + render(n.right) + ')';
    throw Error('Unsupported repair expression');
  }
  return render(expression);
}

const patternKey = (host, fn) => host._sha256([schema, fn.params.length, shape(fn)]);
const outputKey = (host, fn) =>
  host._sha256([
    schema,
    fn.params.length,
    shape(
      fn,
      fn.params.map((_, i) => '$' + i),
    ),
  ]);

// Preserve an explicitly named baseline outside Git. In a Git checkout the
// existing pre-turn tree also covers files discovered by the agent itself.
export function beforeRepair(host, context) {
  try {
    const path = context.path;
    if (!validPath(path) || lockReason({ path, status: 'M' }, context.locks) || !context.canRead(path))
      return;
    for (const file of editContractPaths(path)) if (!context.canRead(file)) return;
    const original = captureFunction(host.workspaceRoot, path);
    if (original && allowed(context, original.binding)) return original;
  } catch {
    /* Missing, protected or ambiguous inputs remain ineligible. */
  }
}

export async function captureRepair(host, context, result, edits, review) {
  try {
    const { root, actor, conv, provider, original } = context;
    if (
      edits.length !== 1 ||
      !result.modelInvoked ||
      result.providerId !== provider ||
      !isTeacher(provider, result.modelId) ||
      result.taintedContext ||
      result.status !== 'EXECUTED' ||
      !result.ok ||
      !context.active() ||
      result.toolCalls?.some((c) => c.ok === false)
    )
      return;
    const [binding] = edits;
    if (!allowed(context, binding)) return;
    const { path, contractPath } = binding;
    const native = result.verification?.nativeEdits;
    if (native?.targets?.length && result.checkpoint?.affectedFiles?.length) return;
    const targets = native?.targets ?? result.checkpoint?.affectedFiles;
    if (
      targets?.length !== 1 ||
      targets[0].afterSha256 !== binding.sourceHash ||
      (native && (!native.ok || native.unconfirmed || native.rejected !== native.repaired))
    )
      return;
    const current = captureFunction(root, path);
    if (!current || !functionFilesCurrent(root, binding)) return;
    let before;
    if (context.tree) {
      if (review?.before !== context.tree || review.files !== 1 || review.overlapped) return;
      const [prev, spec] = await Promise.all([
        blob(root, context.tree, path),
        blob(root, context.tree, contractPath),
      ]);
      if (prev.length > 24000 || digest(spec) !== binding.contractHash) return;
      before = prev.toString('utf8');
    } else if (
      original &&
      original.binding.path === path &&
      original.binding.contractPath === contractPath &&
      original.binding.contractHash === binding.contractHash &&
      original.binding.settingsHash === binding.settingsHash
    ) {
      before = original.text;
    }
    if (
      !before ||
      digest(before) !== targets[0].beforeSha256 ||
      unsafeReview([before, current.text, current.contract])
    )
      return;
    const from = parseContractFunction(path, before);
    const to = parseContractFunction(path, current.text);
    const input = patternKey(host, from),
      output = outputKey(host, to);
    const proof = await proveRepair({
      path,
      before,
      after: current.text,
      contractPath,
      contract: current.contract,
    });
    if (
      !context.active() ||
      !allowed(context, binding) ||
      !functionFilesCurrent(root, binding) ||
      proof.sourceHash !== binding.sourceHash ||
      proof.contractHash !== binding.contractHash ||
      proof.wasmHash !== binding.wasmHash ||
      proof.independentTests !== binding.independentTests
    )
      return;
    return {
      schema,
      input,
      output,
      session: sessionKey(host, conv),
      actorHash: host._sha256(actor),
      beforeHash: digest(before),
      failedBefore: proof.failedBefore,
      tests: proof.independentTests,
    };
  } catch {
    return undefined;
  }
}

// Reconstruct from signed creation events. Rollback, conversation retirement,
// scope changes and dirty entities remove their contribution immediately.
function* library(host, context, input) {
  const { state, stateRuntime } = host.runtime;
  const ledger = state.verifyLedger();
  if (
    !ledger.valid ||
    ledger.signaturesVerified !== ledger.lastSeq ||
    ledger.lastSeq !== stateRuntime.seq ||
    ledger.lastEventHash !== stateRuntime.lastEventHash
  )
    return;
  const workspace = physicalWorkspaceBinding(context.root);
  const seen = new Set();
  // readEvents loads the ledger even with a sequence filter. Walk it once
  // so ordinary chat traffic cannot evict a useful, still-current repair.
  for (const event of stateRuntime.readEvents().reverse()) {
    if (event.transitionType === 'STATE_ROLLBACK') break;
    if (event.transitionType !== 'ENTITY_UPSERT' || event.actor !== context.actor) continue;
    const delta = Object.values(event.deltas).find((d) => d.entityType === 'turn');
    if (delta?.action !== 'create') continue;
    // Filter signed creation deltas before cloning and hashing turn entities.
    // Only the checked live entity below can supply evidence.
    if (!delta.ops.some((op) => op.op === 'set_root' && op.value?.learnedRepair?.input === input)) continue;
    const turn = created(host, event, 'turn', delta.entityId);
    const record = turn?.learnedRepair;
    if (
      record?.schema !== schema ||
      record.input !== input ||
      seen.has(record.output) ||
      record.actorHash !== host._sha256(context.actor)
    )
      continue;
    const conv = host.conversations.get(turn.conversationId);
    const receipt = turn.editReceipt;
    const core = receipt?.core;
    if (
      !conv ||
      conv.archivedAt ||
      conv.projectRoot !== context.root ||
      sessionKey(host, conv) !== record.session ||
      state.getEntity('retired_observations', record.session) ||
      turn.status !== 'EXECUTED' ||
      turn.lifecycleState !== 'COMPLETED' ||
      !core ||
      !host._checkLocalReceipt(receipt).valid ||
      !core.ok ||
      core.status !== 'EXECUTED' ||
      core.code !== 'INTERACTIVE_TURN_COMPLETED' ||
      core.workspaceNamespaceHash !== host.flywheel.workspaceNamespaceHash ||
      core.turnId !== delta.entityId ||
      core.requestId !== turn.requestId ||
      core.conversationId !== turn.conversationId ||
      !isTeacher(core.providerId, core.modelId) ||
      core.learnedRepairSha256 !== host._sha256(record) ||
      turn.editedFunctions?.length !== 1 ||
      core.editedFunctionsSha256 !== host._sha256(turn.editedFunctions)
    )
      continue;
    const [binding] = turn.editedFunctions;
    if (
      binding.workspace !== workspace ||
      !allowed(context, binding) ||
      !functionFilesCurrent(context.root, binding)
    )
      continue;
    seen.add(record.output);
    yield { binding, record, receipt };
  }
}

// Both the provider and the local lab reconstruct candidates from the same
// signed turns. Keep their provenance and the freshness check in the host.
export async function verifiedHistoryRepairs(host, context, signal) {
  try {
    const { root, path, original } = context;
    if (
      !original ||
      !context.active() ||
      signal?.aborted ||
      !allowed(context, original.binding) ||
      unsafeReview([original.text, original.contract])
    )
      return;
    const fn = parseContractFunction(path, original.text);
    const target = fn.expression.getText();
    if (!/^[\w ()*+\t-]{1,180}$/.test(target) || original.text.split(target).length !== 2) return;
    const input = patternKey(host, fn);
    const examples = functionMaterial(original)?.admission.independentTestVectors;
    if (!examples || examples.length > 128 || matchesRepairExamples(fn, examples)) return;
    const candidates = [];
    const head = host.runtime.stateRuntime.lastEventHash;
    const choices = [];
    let scanned = 0;
    for (const { binding, record, receipt } of library(host, context, input)) {
      if (++scanned > 64) return;
      if (!context.active() || signal?.aborted) return;
      const teacher = captureFunction(root, binding.path);
      const solved = parseContractFunction(binding.path, teacher.text);
      if (outputKey(host, solved) !== record.output || solved.params.length !== fn.params.length) continue;
      if (!matchesRepairExamples(solved, examples)) continue;
      if (candidates.length >= maxProbes) return;
      candidates.push(binding);
      const replacement = shape(solved, fn.params);
      if (replacement.length > 320) continue;
      const after = fn.prefix + replacement + fn.suffix;
      if (after === original.text) continue;
      let proof;
      try {
        proof = await proveRepair(
          {
            path,
            before: original.text,
            after,
            contractPath: original.binding.contractPath,
            contract: original.contract,
          },
          signal,
        );
      } catch {
        continue;
      }
      choices.push({
        lesson: 'learned-' + record.output.slice(0, 12),
        target,
        replacement,
        scope: fn.fnName,
        line: fn.prefix.split('\n').length,
        sourceReceipt: receipt.receiptId,
        tests: proof.independentTests,
        sourceHash: proof.sourceHash,
      });
    }
    if (!choices.length) return;
    function current() {
      try {
        if (!context.active() || signal?.aborted || head !== host.runtime.stateRuntime.lastEventHash ||
            !allowed(context, original.binding) || !functionFilesCurrent(root, original.binding) ||
            candidates.some(binding => !allowed(context, binding) || !functionFilesCurrent(root, binding))) return false;
        // An archive or a permission change can suppress a lesson even
        // without changing the ledger head while a proof is running.
        const needed = new Set(choices.map(c => c.sourceReceipt));
        for (const { receipt } of library(host, context, input)) {
          needed.delete(receipt.receiptId);
          if (!needed.size) return true;
        }
      } catch { /* Lost access or damaged provenance. */ }
      return false;
    }
    if (current()) return { choices, current };
  } catch {
    return undefined;
  }
}

// A provider must see at most one unambiguous, independently proven edit.
export async function learnedRepairChoice(host, context, signal) {
  const review = await verifiedHistoryRepairs(host, context, signal);
  if (review?.choices.length === 1) return review.choices[0];
}
