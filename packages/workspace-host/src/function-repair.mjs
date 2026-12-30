// Git supplies candidate bytes only. Authority comes from the current project,
// a signed admission, a reproduced change in behavior and a separately reviewed edit.
import { randomUUID } from 'node:crypto';
import { repairObservations } from './repair-observations.mjs';
import { checkEditContracts, compareRepairOutcomes, editContractPaths, parseContractFunction } from './edit-contracts.mjs';
import { verifiedEditProofs } from './edit-suggestions.mjs';
import { captureFunction, functionFilesCurrent, functionMaterial, previewFunctionEdit, unsafeReview } from './saved-functions.mjs';
import { recoverFunctionSource } from './repair-source.mjs';
import { lockReason, normalizeLocks } from './scope-guard.mjs';
import { FLOW_MODES } from './flow-authority.mjs';

const reviews = new WeakMap();
const denied = (code, reason) => ({ ok: false, code, reason });
const stale = () => denied('REVIEW_CHANGED', 'Review the current file and saved function again.');
const unavailable = () => denied('REPAIR_UNAVAILABLE', 'No matching, current signed revision is available for repair.');
const uncertain = checkpointId => ({
  ...denied('REPAIR_UNCONFIRMED', 'The file may have changed. Inspect the working file and checkpoint before retrying.'),
  checkpointId,
});

// Undo is a user request to recover their prior working bytes. It needs
// current write access, even when the repair that created the checkpoint
// happened in a different conversation or under different locks.
export function mayUndoRepair(host, rec) {
  const conv = host.conversations.get(host.activeConversationId);
  const entry = host.runtime.state.getEntity('checkpoint', rec.checkpointId);
  const signed = entry?.state;
  const [file] = rec.affectedFiles;
  if (!conv || conv.archivedAt || conv.projectRoot !== host.workspaceRoot ||
      rec.conversationId !== conv.conversationId || host.flowAuthority.mode !== FLOW_MODES.FLOW ||
      !signed?.repair || entry.dirty || signed.status !== 'COMMITTED' || signed.conversationId !== rec.conversationId ||
      rec.affectedFiles.length !== 1 || signed.files?.length !== 1 || signed.files[0].relPath !== file.relPath ||
      signed.files[0].beforeSha256 !== file.beforeSha256 || signed.files[0].afterSha256 !== file.afterSha256 ||
      host.sessionManager.mutationCoordinator.activeLeases.has(file.relPath) ||
      lockReason({ path: file.relPath, status: 'M' }, normalizeLocks(conv.locks))) return false;
  return host.flowAuthority.evaluateBoundary({
    operation: 'filesystem.write', targetResource: file.relPath, requestApproval: false,
    consumeGrant: false, conversationId: conv.conversationId,
  }).allowed;
}

function authority(host, item, conv, binding) {
  const { capabilityId } = item;
  const { state, stateRuntime, resolver, authorityEngine } = host.runtime;
  const entity = state.getEntity('capability', capabilityId);
  const saved = entity?.state;
  if (!saved || saved.capabilityId !== capabilityId || entity.dirty || entity.updatedAtSeq !== item.seq ||
      saved.namespace !== '@islx/workspace-local' || saved.workspaceNamespaceHash !== host.flywheel.workspaceNamespaceHash ||
      saved.revoked || saved.sourceTaskId || saved.permissionScope !== 'pure' ||
      !(saved.environmentalBindings?.leaseExpiresAtMs > Date.now()) ||
      !(binding.leaseExpiresAtMs >= saved.environmentalBindings.leaseExpiresAtMs) ||
      [capabilityId, saved.key].some(k => resolver.revoked.has(k) || authorityEngine?.isRevoked?.(k)) ||
      host.runtime.compoundingEngine.registry.records.get(saved.key)?.revoked) return;
  const [event] = stateRuntime.readEvents({ fromSeq: item.seq, toSeq: item.seq });
  const pin = event?.metadata?.replay?.fileBinding;
  if (!pin || !pin.path || event.transitionType !== 'islx.workspace.capability_admitted' ||
      event.actor !== 'workspace-host' || event.metadata.admissionHash !== host._sha256(saved) ||
      event.metadata.bindingsHash !== host._sha256({ ...binding, leaseExpiresAtMs: null }) ||
      conv.projectRoot !== host.workspaceRoot || conv.archivedAt || !conv.sessionId ||
      conv !== host.conversations.get(host.activeConversationId) ||
      host.flowAuthority.mode !== FLOW_MODES.FLOW ||
      lockReason({ path: pin.path, status: 'M' }, normalizeLocks(conv.locks))) return;
  return { pin, saved, hash: event.metadata.admissionHash };
}

// Keep only a short-lived review binding. Never persist Git source in the
// approval, trust a replacement from the client or accept a review after restart.
export async function functionRepair(host, item, requestId, suppliedHash, ready) {
  const apply = suppliedHash !== undefined;
  const prior = reviews.get(host);
  reviews.delete(host);
  const conv = host.conversations.get(host.activeConversationId);
  const project = host.liveBindings;
  const root = host.workspaceRoot;
  const { capabilityId, title } = item;
  const validPrior = () => prior && prior.conv === conv && prior.project === project &&
    prior.capabilityId === capabilityId && prior.until > Date.now();
  if (apply && (!validPrior() || prior.hash !== suppliedHash)) return stale();
  if (!conv || !item.path || item.active || !ready()) return unavailable();
  const auth = authority(host, item, conv, project);
  if (!auth) return denied('REPAIR_SCOPE_UNAVAILABLE', 'Check the active conversation, edit scope and saved approval.');
  const { pin, saved } = auth;
  const { path, contractPath, contractHash, sourceHash } = pin;
  const { conversationId, sessionId } = conv;
  const boundary = (operation, targetResource) => host.flowAuthority.evaluateBoundary({
    operation, targetResource, requestId, conversationId, requestApproval: false, consumeGrant: false,
  }).allowed;
  const permitted = () => boundary('filesystem.read', path) && boundary('filesystem.read', contractPath) &&
    boundary('filesystem.write', path);
  if (!permitted())
    return denied('REPAIR_SCOPE_UNAVAILABLE', 'This file requires separate authorization.');
  const locks = host._sha256(conv.locks ?? null);
  const current = captureFunction(root, path);
  if (!current || current.binding.sourceHash === sourceHash ||
      !Object.entries(current.binding).every(([k, v]) => k === 'sourceHash' || pin[k] === v) ||
      unsafeReview([path, contractPath, current.text, current.contract])) return unavailable();
  const candidate = recoverFunctionSource(root, path, current.text, sourceHash);
  if (!candidate) return denied('NO_APPROVED_SOURCE', 'Git must contain the approved file in the index or HEAD. Only the return expression may differ.');
  const { text, source, beforeExpression, afterExpression, gitBinding } = candidate;
  let observationHash;
  const recent = () => repairObservations(host, conv, saved, pin);
  const historyCurrent = () => !observationHash || host._sha256(recent()) === observationHash;
  // Git, admission and receipt checks can each cross a deadline. Check
  // permissions and both deadlines after the last scan, including at commit.
  const scoped = () => ready() && host.liveBindings === project && host.workspaceRoot === root &&
    conv.sessionId === sessionId && host._sha256(conv.locks ?? null) === locks &&
    historyCurrent() && authority(host, item, conv, project)?.hash === auth.hash && permitted() &&
    saved.environmentalBindings.leaseExpiresAtMs > Date.now() && (!apply || validPrior());
  const fresh = () => {
    if (!permitted()) return false;
    const live = recoverFunctionSource(root, path, current.text, sourceHash);
    return live?.source === source && live.gitBinding === gitBinding &&
      functionFilesCurrent(root, current.binding) && scoped();
  };

  // Compare the working expression to the known-good baseline. This is a
  // read-only contract assessment, never a request to publish broken code.
  const regression = await checkEditContracts({
    workspaceRoot: root, edits: [{ path, before: text, after: current.text }],
  });
  let check = regression.status === 'REJECTED' ? regression.acceptance : null;
  // Preserve the independent-example path. Only fall back to private history
  // for a supported, fully checked result or a definite verifier rejection.
  const workingVerified = regression.status === 'VERIFIED' && regression.evidence?.length === 1 &&
    regression.evidence[0].sourceHash === current.binding.sourceHash && regression.evidence[0].contractHash === contractHash;
  const rejected = regression.status === 'REJECTED' &&
    ['SMT_COUNTEREXAMPLE_FALSIFIED', 'TARGET_PARITY_OR_SMOKE_FAILURE'].includes(regression.code);
  if (!check && (workingVerified || rejected) && scoped()) {
    const observations = recent();
    if (observations.length) {
      observationHash = host._sha256(observations);
      check = await compareRepairOutcomes({
        path, approvedText: text, workingText: current.text, contractPath, contract: current.contract, observations,
      });
    }
  }
  if (!check || check.path !== path || check.contract !== contractPath ||
      check.sourceHash !== sourceHash || check.contractHash !== contractHash ||
      check.proposalHash !== current.binding.sourceHash || check.baselineWasmHash !== saved.wasmSha256 ||
      check.tests < 2 || check.failed > check.tests || !(check.failed > 0 || check.observed?.failed > 0)) {
    return denied('NO_CONFIRMED_REGRESSION', 'Could not confirm a failed independent example or a change to a previously verified result.');
  }
  if (!scoped()) return stale();
  const preview = await previewFunctionEdit(host, current, text);
  if (!preview.ok) return preview;
  if (preview.proof.wasmHash !== saved.wasmSha256 || !fresh()) return stale();
  const { tests, failed, observed } = check;
  const shown = { capabilityId, conversationId, path, title, contractPath, beforeExpression, afterExpression, failed, tests, source,
    ...(observed ? { observed } : {}) };
  const fingerprint = host._sha256(['function-repair/v2', shown, current.binding, auth.hash, item.seq, sessionId, locks, gitBinding, observationHash ?? null]);
  const sameReview = validPrior() && prior.fingerprint === fingerprint;
  const reviewHash = sameReview ? prior.hash : host._sha256([fingerprint, randomUUID()]);
  if (!apply) {
    reviews.set(host, sameReview ? prior : {
      conv, project, capabilityId, fingerprint, hash: reviewHash, until: Date.now() + 5 * 60_000,
    });
    return { ok: true, review: { ...shown, reviewHash } };
  }
  if (reviewHash !== suppliedHash) return stale();
  const repair = { capabilityId, reviewHash, failed, tests, source, modelInvoked: false, tokensUsed: 0,
    ...(observed ? { observed, observationHash } : {}) };
  return commitExpression(host, { conv, requestId, current, text, fresh, scoped, repair, saved,
    expected: pin, wasmHash: saved.wasmSha256 });
}

// Both repair and reuse commit exactly the expression shown in the preview.
// Reuse proves a different file against its own contract and therefore binds
// the checkpoint to the destination's proof, not the saved function's WASM.
async function commitExpression(host, { conv, requestId, current, text, fresh, scoped, repair, saved, expected, wasmHash }) {
  const { path, sourceHash, contractHash } = expected;
  const { conversationId } = conv;
  const { capabilityId } = repair;
  const root = host.workspaceRoot;
  let checkpointId;
  try {
    const result = await host.sessionManager.applyFunctionRepair({
      conversationId, requestId, edit: { path, before: current.text, content: text }, fresh, repair,
    });
    if (!result.ok) return result.checkpointId ? uncertain(result.checkpointId) :
      denied(result.code, 'Repair was not confirmed. Check the file and its edit permissions.');
    checkpointId = result.checkpoint.checkpointId;
    conv.checkpointIds.push(checkpointId);
    host._persistConversationEntity(conv, host.sessionManager.sessions.get(conversationId));
    const recorded = host.runtime.state.getEntity('checkpoint', checkpointId);
    const [file] = recorded?.state?.files ?? [];
    const [proof] = verifiedEditProofs(result.precheck, 'APPLIED');
    if (!scoped() || !functionFilesCurrent(root, expected) || recorded?.dirty ||
        recorded?.state?.status !== 'COMMITTED' || recorded.state.conversationId !== conversationId ||
        recorded.state.files.length !== 1 || file?.relPath !== path || file.beforeSha256 !== current.binding.sourceHash ||
        file.afterSha256 !== sourceHash || host._sha256(recorded.state.repair) !== host._sha256(repair) ||
        proof?.sourceHash !== sourceHash || proof.contractHash !== contractHash || proof.wasmHash !== wasmHash)
      return uncertain(checkpointId);
    if (repair.source === 'saved-function') return { ok: true, capabilityId, checkpointId };
    const signature = host.runtime.resolver.byCapabilityId.get(capabilityId)?.find(s => s.key === saved.key);
    const restored = signature ? host._verifyCapabilityArtifactIntegrity(signature).ok :
      (await host.reverifyCapability(capabilityId)).restored === true;
    if (!scoped() || !functionFilesCurrent(root, expected)) return uncertain(checkpointId);
    return { ok: true, capabilityId, checkpointId, restored };
  } catch {
    return uncertain(checkpointId);
  }
}

// The renderer chooses a destination on preview. Only the host retains that
// choice. Confirmation cannot supply source, expression, contract or path.
export async function functionReuse(host, item, requestId, payload, ready) {
  const prior = reviews.get(host);
  reviews.delete(host);
  const apply = payload.reviewHash !== undefined;
  const {capabilityId, title} = item;
  const root = host.workspaceRoot;
  const project = host.liveBindings;
  const conv = host.conversations.get(host.activeConversationId);
  const currentReview = () => prior?.destination && prior.conv === conv && prior.project === project &&
    prior.capabilityId === capabilityId && prior.until > Date.now();
  if (apply && (!currentReview() || payload.reviewHash !== prior.hash)) return stale();
  const path = apply ? prior.destination : payload.path;
  const unavailable = () => denied('REUSE_UNAVAILABLE', 'Choose another standalone integer function with matching parameters, its own ISLX contract and two distinct examples.');
  if (!item.active || !item.path || item.parts || !conv || !ready() || path === item.path ||
      !/^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.[cm]?[jt]s$/i.test(path) || /(?:^|\/)node_modules\//i.test(path)) return unavailable();
  const auth = authority(host, item, conv, project);
  if (!auth || auth.pin.path !== item.path) return stale();
  const { pin, saved } = auth;
  const { conversationId, sessionId } = conv;
  const locks = host._sha256(conv.locks ?? null);
  const boundary = (operation, targetResource) => host.flowAuthority.evaluateBoundary({
    operation, targetResource, requestId, conversationId, requestApproval:false, consumeGrant:false,
  }).allowed;
  const reads = [pin.path, pin.contractPath, path, ...editContractPaths(path)];
  const permitted = () => !lockReason({path, status:'M'}, normalizeLocks(conv.locks)) &&
    boundary('filesystem.write', path) && reads.every(name=>boundary('filesystem.read',name));
  const scoped = () => ready() && host.workspaceRoot === root && host.liveBindings === project &&
    conv.sessionId === sessionId && host._sha256(conv.locks ?? null) === locks && permitted() &&
    authority(host,item,conv,project)?.hash === auth.hash && functionFilesCurrent(root,pin) &&
    host.runtime.resolver.byCapabilityId.get(capabilityId)?.some(s=>s.key === saved.key && host._verifyCapabilityArtifactIntegrity(s).ok) &&
    saved.environmentalBindings.leaseExpiresAtMs > Date.now() && (!apply || currentReview());
  if (!scoped()) return denied('REUSE_SCOPE_UNAVAILABLE','Check the current chat, file permissions and saved approval.');
  const source = captureFunction(root,pin.path);
  const current = captureFunction(root,path);
  if (!source || !current || !Object.entries(source.binding).every(([k,v])=>pin[k]===v) ||
      unsafeReview([path,current.binding.contractPath,current.text,current.contract,source.text,source.contract])) return unavailable();
  const fresh = () => scoped() && functionFilesCurrent(root, current.binding);
  let fn, original, target;
  try {
    fn = parseContractFunction(path,current.text);
    original = functionMaterial(source);
    target = functionMaterial(current);
  } catch { return unavailable(); }
  if (!target || !original || JSON.stringify(original.params) !== JSON.stringify(target.params)) return unavailable();
  const beforeExpression = fn.expression.getText();
  const afterExpression = original.expression;
  if (![beforeExpression,afterExpression].every(s=>/^[A-Za-z0-9_ ()+*-]{1,1000}$/.test(s))) return unavailable();
  if (beforeExpression === afterExpression) return denied('ALREADY_MATCHES','This calculation already matches the saved expression.');
  const text = fn.prefix + afterExpression + fn.suffix;
  const preview = await previewFunctionEdit(host,current,text);
  if (!preview.ok) return preview;
  if (!fresh()) return stale();
  const { sourceHash, wasmHash, independentTests: tests } = preview.proof;
  if (tests < 2 || !wasmHash) return unavailable();
  const shown = { capabilityId, conversationId, title, from:pin.path, path, contractPath:current.binding.contractPath,
    beforeExpression, afterExpression, tests };
  const fingerprint = host._sha256(['function-reuse/v1',shown,current.binding,sourceHash,wasmHash,auth.hash,item.seq,sessionId,locks]);
  const same = currentReview() && prior.fingerprint === fingerprint;
  if (!apply) {
    const reviewHash = same ? prior.hash : host._sha256([fingerprint,randomUUID()]);
    reviews.set(host, same ? prior : {conv,project,capabilityId,destination:path,fingerprint,hash:reviewHash,until:Date.now()+300000});
    return {ok:true, review:{...shown,reviewHash}};
  }
  if (!same) return stale();
  const repair = { capabilityId, reviewHash:prior.hash, tests, source:'saved-function', modelInvoked:false, tokensUsed:0 };
  return commitExpression(host,{conv,requestId,current,text,fresh,scoped,repair,saved,
    expected:{...current.binding,sourceHash},wasmHash});
}
