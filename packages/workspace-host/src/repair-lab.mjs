// Repair Lab is scoped to the physical checkout and the active project lease.
// It cannot apply an edit. The only publication callbacks come from the host.
import { realpathSync } from 'node:fs';
import { createDarwinShadowEngine } from '../../compounding-engine/src/darwin-shadow.mjs';
import { sha256Hex, signExecutionReceipt, verifyExecutionReceipt } from '../../sdk/src/receipt.mjs';
import { readEditText, hasUnlinkedSource } from './edit-atomic.mjs';
import { editContractPaths, verifiedRepairVectors } from './edit-contracts.mjs';
import { precheckWorkspaceEdits, warmWorkspace } from './edit-precheck.mjs';
import { physicalWorkspaceBinding } from './flow-authority.mjs';
import { verifiedHistoryRepairs } from './learned-repairs.mjs';
import { checkModules, moduleGuards, unifiedDiff } from './module-repairs.mjs';
import { normalizeLocks } from './scope-guard.mjs';
import { captureFunction, functionFilesCurrent, unsafeReview } from './saved-functions.mjs';
import { failures, harvest, parseScalar, searchRepairs } from './darwin-expressions.mjs';
import { bindRepairSession, guardsForPath, readGuards, repairSession, replayRatchet, safeSource } from './proof-ratchet.mjs';

const empty = () => ({ guards: new Map(), counts: {
  activeGuards: 0, pendingGuards: 0, revokedGuards: 0, invalidGuards: 0, revokedSigners: 0,
} });
const refused = status => ({ status });

export function repairLabFor(host) {
  const root = realpathSync(host.workspaceRoot);
  const existing = repairSession(root);
  if (existing?.owns(host)) return existing.lab;
  const workspace = physicalWorkspaceBinding(root);
  const project = host.liveBindings;
  const active = () => host.liveBindings === project && workspace && physicalWorkspaceBinding(host.workspaceRoot) === workspace;
  const live = () => active() && repairSession(root)?.lab === lab && project?.leaseExpiresAtMs > Date.now();
  const canRead = targetResource => host.flowAuthority.evaluateBoundary({
    operation: 'filesystem.read', targetResource, requiredScope: 'read_only',
    actor: host.defaultAuthority?.actor || 'workspace-user', consumeGrant: false, requestApproval: false,
  }).allowed === true;
  const skills = new Map();
  const shadow = createDarwinShadowEngine({ verifyRepair, initialSlice: project });
  let pinned = empty();
  let localGuards = 0;
  let blocked = 0;
  let revision = 0;
  let enabled = false;
  let enforced = false;
  let busy = false;

  function setEnabled(next) {
    if ((next === true) !== enabled) {
      revision++;
      enabled = next === true && live();
      enforced = false;
      localGuards = blocked = 0;
      skills.clear();
      pinned = enabled ? readGuards(root, canRead) : empty();
      shadow.setEnabled(enabled);
    }
    return getState();
  }

  function setEnforced(next) {
    const value = next === true && enabled && live() && !pinned.counts.invalidGuards;
    if (value !== enforced) revision++;
    enforced = value;
    return getState();
  }

  function getState() {
    if (enabled) shadow.recordEnvironmentalSliceShift(project);
    const state = shadow.getState();
    return Object.freeze({ ...state, enforced,
      counts: { ...state.counts, ...pinned.counts, localGuards },
      ratchet: { blocked, targets: [...pinned.guards.keys()].slice(0, 50) },
    });
  }

  function skillCurrent(skill) {
    const { path, contractPath } = skill.binding;
    try {
      if (canRead(path) && canRead(contractPath) && functionFilesCurrent(root, skill.binding)) return true;
    } catch { /* Inaccessible sources can no longer contribute. */ }
    shadow.invalidateSkill(skill.signature, 'source_or_contract');
    return false;
  }

  function select(unit) {
    return getState().acquiredCapabilities
      .filter(c => c.state === 'ACTIVE')
      .sort((a,b) => b.reuseCount - a.reuseCount || b.acquiredAtExp - a.acquiredAtExp)
      .map(c => skills.get(c.signature))
      .filter(skill => skill && skill.arity === unit.params.length &&
        skill.steps.every(step => unit.slots[step.index]?.from === step.from) && skillCurrent(skill));
  }

  function historyFor(snapshot, start) {
    if (!host.runtime?.stateRuntime || !host.conversations) return;
    const actor = host.defaultAuthority?.actor || 'workspace-user';
    const conversation = host.activeConversationId;
    const scope = () => normalizeLocks(host.conversations.get(conversation)?.locks);
    const locks = scope();
    return verifiedHistoryRepairs(host, {
      path: snapshot.binding.path, original: snapshot, root, actor, canRead, locks,
      active: () => live() && revision === start && conversation === host.activeConversationId &&
        (host.defaultAuthority?.actor || 'workspace-user') === actor && sha256Hex(scope()) === sha256Hex(locks),
    });
  }

  // Only a real, witnessed publication contributes a session guard. Include
  // the in-domain boundary probes that the original AST and Wasm agreed on.
  function learn(edit, proof) {
    const { path, before, after } = edit;
    if (!safeSource(path) || !before || !after || before === after || !canRead(path) ||
        !proof || proof.path !== path || proof.tier !== 'PROVEN_DUAL_SMT' ||
        !canRead(proof.contract) || proof.sourceHash !== sha256Hex(after)) return;
    const vectors = verifiedRepairVectors(proof);
    if (!vectors || vectors.length !== proof.expressionParityTests) return;
    const captured = captureFunction(root, path);
    if (!captured || captured.text !== after || captured.binding.contractHash !== proof.contractHash ||
        unsafeReview([before, after, captured.contract])) return;
    const original = parseScalar(path, before);
    const fixed = parseScalar(path, after);
    const examples = vectors.slice(0, proof.independentTests);
    if (new Set(examples.map(v => JSON.stringify(v.args))).size < 2 || !failures(original, examples).length ||
        failures(fixed, vectors).length) return;
    const steps = harvest(original, fixed);
    const payload = { workspace, path, exportName: fixed.name, probes: vectors };
    const id = sha256Hex(payload);
    const guards = pinned.guards.get(path) ?? [];
    if (!guards.some(g => g.id === id) && localGuards < 256) {
      const receipt = signExecutionReceipt({ kind: 'islx.repair-guard/v1', workspace, id,
        sourceHash: proof.sourceHash, contractHash: proof.contractHash, wasmHash: proof.wasmHash,
      }, host.runtime.signingKeyPair);
      guards.push({ ...payload, id, receipt });
      pinned.guards.set(path, guards);
      localGuards++;
      revision++;
    }
    if (!steps) return;
    const arity = fixed.params.length;
    const signature = sha256Hex({ arity, steps }).slice(0, 16);
    shadow.admitSkill(signature);
    skills.set(signature, { signature, arity, steps, binding: captured.binding });
    const retained = new Set(shadow.getState().acquiredCapabilities.map(c => c.signature));
    for (const key of skills.keys()) if (!retained.has(key)) skills.delete(key);
  }

  function authentic(guard) {
    if (!guard.receipt) return true; // External signatures were checked at snapshot time.
    const { path, exportName, probes, receipt } = guard;
    return receipt.core.id === sha256Hex({ workspace, path, exportName, probes }) &&
      verifyExecutionReceipt(receipt, { expectedPublicKeyPem: host.runtime.signingKeyPair.publicKeyPem }).valid;
  }

  async function check(edits, evidence) {
    if (!enabled) return null;
    const start = revision;
    let modules;
    const current = () => start === revision && enabled && (!enforced || live()) && (!modules || modules.current());
    let code;
    if (enforced) {
      if (pinned.counts.revokedSigners) code = 'SIGNER_REVOKED';
      else if (edits.some(e => guardsForPath(pinned.guards, e.path).some(g => !authentic(g)))) code = 'RATCHET_UNVERIFIED';
      else code = replayRatchet(pinned.guards, edits);
      const guards = !code && moduleGuards(pinned.guards, edits.map(e => e.path));
      if (guards?.length) {
        modules = await checkModules(root, canRead, guards, edits);
        if (modules.status !== 'PASS')
          code = ['RATCHET_REGRESSION', 'GUARD_TARGET_MISSING'].includes(modules.status)
            ? modules.status : 'RATCHET_UNVERIFIED';
      }
    }
    function published() {
      // Optional learning cannot alter the outcome of a completed transaction.
      try {
        if (!code && current() && live() && edits.length === 1 && evidence.length === 1) learn(edits[0], evidence[0]);
      } catch { /* Outside the supported algebra. */ }
    }
    return { code, current, published, rejected: () => { blocked++; } };
  }

  async function checkBatch(edits, start) {
    const warm = await warmWorkspace(root, edits.map(e => e.path));
    if (warm.status !== 'READY') return { ok: false, code: warm.code ?? 'LANGUAGE_UNAVAILABLE' };
    let checked;
    for (let i = 0; i < 20; i++) {
      if (!live() || revision !== start) return { ok: false, code: 'STALE' };
      checked = await precheckWorkspaceEdits({ workspaceRoot: root, edits });
      if (checked.code !== 'DIAGNOSTICS_PENDING') break;
    }
    return checked;
  }

  async function previewModules(guards, start) {
    const config = host.options?.ascension;
    let sources;
    const { batch, current, ...result } = await checkModules(root, canRead, guards, null,
      config && (snapshot => { sources = snapshot; }));
    if (!live() || start !== revision || !current()) return refused('STALE');
    if (result.status === 'NO_VERIFIED_CANDIDATE' && sources && result.trace && config?.history && config.oracle) {
      const { ascend, patchedBatch } = await import('./ascension.mjs');
      const fresh = () => live() && revision === start && current();
      const agrees = async (files, quick) => {
        try {
          const second = await config.oracle(files, guards);
          return Array.isArray(quick.failureIndices) &&
            JSON.stringify(second?.failureIndices) === JSON.stringify(quick.failureIndices);
        } catch { return false; }
      };
      if (!await agrees(sources, result)) return refused('ORACLE_DISAGREEMENT');
      const check = async changes => {
        const edits = patchedBatch(sources, changes);
        const unknown = { verdict: 'UNKNOWN' };
        if (edits.some(e=>config.readOnly?.includes(e.path))) return unknown;
        if (edits.map(unifiedDiff).join('').length > 65536) return unknown;
        const files = new Map(sources);
        for (const e of edits) files.set(e.path,e.after);
        if (config.graph) {
          // Type-only edits are erased in the guest. An explicit strict graph
          // contract can witness their removal even if execution is unchanged.
          const { createGraphProgram } = await import('./relational-ast.mjs');
          const program = createGraphProgram(files);
          const diagnostics = [...program.getSyntacticDiagnostics(), ...program.getSemanticDiagnostics()];
          if (diagnostics.length) return { verdict:'FAIL', evidence:{ diagnostics:diagnostics.map(d=>d.code) } };
        }
        const quick = await checkModules(root, canRead, guards, edits);
        if (!['PASS','RATCHET_REGRESSION'].includes(quick.status) || !quick.current()) return unknown;
        if (!await agrees(files, quick) || !quick.current()) return unknown;
        const evidence = { failureIndices: quick.failureIndices };
        if (quick.status !== 'PASS') return { verdict: 'FAIL', evidence };
        if (replayRatchet(pinned.guards, edits)) return unknown;
        const checked = await checkBatch(edits, start);
        return checked.ok && checked.language === 'NO_NEW_ERRORS' ? { verdict: 'PASS', evidence } : unknown;
      };
      const {file:entry,exportName} = result.witness;
      const outcome = await ascend({cold:'UNSOLVED_BY_ZERO_MODEL_SEARCH', current:fresh, check,
        history:config.history, teacher:config.teacher,
        problem:{kind:config.graph ? 'graph' : 'module', sources, entry, exportName, trace:result.trace,
          faultSliceFiles:config.faultSliceFiles,repository:config.repository}});
      if (!fresh()) return refused('STALE');
      if (!outcome.changes) return refused(outcome.reason);
      const {changes, ...ascension} = outcome;
      const edits = patchedBatch(sources, changes);
      const byPath = new Map(edits.map(e => [e.path,e]));
      return {status:'VERIFIED', route:'ascension', tier:'MODULE_PROBES', family:'data_transform_invariant', parityTests:0,
        tests:result.tests, failedBefore:result.failedBefore, attempts:result.attempts, witness:result.witness,
        necessaryFiles:edits.length, moduleCount:sources.size, depth:changes.length, ascension,
        patch:edits.map(unifiedDiff).join(''), beforeExpression:changes[0].before, afterExpression:changes[0].after,
        changes:changes.map(c=>({...c,sourceHash:sha256Hex(sources.get(c.path)),proposalHash:sha256Hex(byPath.get(c.path).after)}))};
    }
    if (result.status !== 'CANDIDATE') return refused(result.status);
    // Preserve scalar guards and sidecar authority even when enforcement is off.
    const conflict = replayRatchet(pinned.guards, batch);
    if (conflict) return refused(conflict);
    const checked = await checkBatch(batch, start);
    if (!checked.ok || checked.language !== 'NO_NEW_ERRORS') return refused(checked.code);
    if (!live() || start !== revision || !current()) return refused('STALE');
    return { ...result, status: 'VERIFIED', route: 'module', tier: 'MODULE_PROBES',
      family: 'data_transform_invariant', parityTests: 0,
      beforeExpression: result.changes[0].before, afterExpression: result.changes[0].after };
  }

  async function verifyRepair({ filePath: path }) {
    if (!live()) return refused('PROJECT_EXPIRED');
    if (busy) return refused('WORKSPACE_BUSY');
    if (!safeSource(path)) return refused('UNSAFE_PATH');
    if (!canRead(path)) return refused('AUTHORITY_DENIED');
    if (pinned.counts.invalidGuards) return refused('INVALID_GUARDS');
    if (pinned.counts.revokedSigners) return refused('SIGNER_REVOKED');
    const start = revision;
    busy = true;
    try {
      const modules = moduleGuards(pinned.guards, [path]);
      if (modules.length) return await previewModules(modules, start);
      const before = readEditText(root, path);
      if (!before) return refused('SOURCE_UNAVAILABLE');
      const sidecars = [...editContractPaths(path)].filter(p => hasUnlinkedSource(root, p));
      if (sidecars.some(p => !canRead(p))) return refused('AUTHORITY_DENIED');
      const snapshot = sidecars.length ? captureFunction(root, path) : null;
      if (sidecars.length && !snapshot) return refused('UNSUPPORTED_CONTRACT');
      const guards = guardsForPath(pinned.guards, path);
      if (!guards.length && !snapshot) return refused('NO_SPEC');
      if (!guards.every(authentic)) return refused('INVALID_GUARDS');
      if (unsafeReview([before, snapshot?.contract ?? ''])) return refused('UNSAFE_SOURCE');
      const unit = parseScalar(path, before);
      if (guards.some(g => g.exportName !== unit.name)) return refused('GUARD_TARGET_MISSING');
      const probes = guards.flatMap(g => g.probes);
      if (snapshot) {
        const spec = JSON.parse(snapshot.contract);
        if (!Array.isArray(spec.independentTestVectors) || spec.independentTestVectors.length > 128)
          return refused('NO_SPEC');
        for (const vector of spec.independentTestVectors) {
          const args = vector.args ?? unit.params.map(p => vector.inputs[p]);
          if (!Array.isArray(args) || !args.every(Number.isFinite) || !Number.isFinite(vector.expected))
            return refused('UNSUPPORTED_CONTRACT');
          probes.push({ args, expected: vector.expected });
        }
      }
      const current = () => live() && revision === start && canRead(path) && (
        snapshot ? snapshot.text === before && canRead(snapshot.binding.contractPath) &&
          functionFilesCurrent(root, snapshot.binding) : readEditText(root, path) === before
      );
      const history = snapshot && await historyFor(snapshot, start);
      // Refusals can include inputs and competing outputs. Recheck access
      // after the asynchronous lookup even when there is no winning patch.
      if (snapshot && !current()) return refused('STALE');
      const result = searchRepairs(unit, probes, select(unit), history?.choices);
      if (result.status !== 'CANDIDATE') return history && !history.current() ? refused('STALE') : result;
      const { source: after, ...summary } = result;
      const checked = await checkBatch([{ path, before, after }], start);
      if (!checked.ok || checked.language !== 'NO_NEW_ERRORS') return refused(checked.code);
      if (!current() || (history && !history.current()) ||
          (result.signature && !skillCurrent(skills.get(result.signature)))) return refused('STALE');
      if (result.route === 'history' && !history?.choices.some(c => c.sourceHash === sha256Hex(after)))
        return refused('STALE');
      const proof = checked.evidence[0];
      if (snapshot && (checked.evidence.length !== 1 || proof.contractHash !== snapshot.binding.contractHash ||
          proof.sourceHash !== sha256Hex(after) || !proof.expressionParityTests || proof.tier !== 'PROVEN_DUAL_SMT'))
        return refused('CONTRACT_PROOF_UNAVAILABLE');
      if (!snapshot && checked.evidence.length) return refused('STALE');
      return { ...summary, status: 'VERIFIED', family: 'data_transform_invariant',
        tier: proof?.tier ?? 'PINNED_PROBES', parityTests: proof?.expressionParityTests ?? 0,
        sourceHash: sha256Hex(before), proposalHash: sha256Hex(after) };
    } catch (error) {
      return refused(error.code === 'UNSAFE_PATH' ? 'UNSAFE_PATH' : 'UNSUPPORTED_SOURCE');
    } finally {
      busy = false;
    }
  }

  async function previewShadowRepair(input) {
    const result = await shadow.previewShadowRepair(input);
    return { ...result, state: getState() };
  }
  async function previewVerifiedStdlib() {
    if (!enabled || !live() || pinned.counts.invalidGuards || busy) throw Error('PREVIEW_DISABLED');
    busy = true;
    const start = revision;
    try {
      const { previewStdlib } = await import('./stdlib-preview.mjs');
      const current = () => live() && enabled && revision === start;
      return await previewStdlib(root, { enabled: true, canRead, current });
    } finally {
      busy = false;
    }
  }
  const lab = Object.freeze({ getState, setEnabled, setEnforced, previewVerifiedStdlib, previewShadowRepair });
  bindRepairSession(root, {
    lab, owns: candidate => candidate === host && active(), check,
    learning: () => enabled && live(), close: () => setEnabled(false),
  });
  return lab;
}
