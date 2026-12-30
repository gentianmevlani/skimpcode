import { dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { parseCallerQuery } from './caller-query.mjs';
import { readEditText, warmWorkspace, precheckWorkspaceEdits } from './edit-precheck.mjs';
import { editContractPaths, matchesSourceResult, parseContractFunction } from './edit-contracts.mjs';
import { legacySymbolPrefix, matchesTitleQuestion, parseFunctionCall, parseTitleQuestion } from './function-calls.mjs';
import { digest } from './edit-versions.mjs';
import { publicationProofs } from './edit-suggestions.mjs';
import { inspectUntrustedContentForInjection, physicalWorkspaceBinding } from './flow-authority.mjs';

const error = (code, reason) => ({ ok: false, code, reason });
const changed = () =>
  error('SAVED_FUNCTION_CHANGED', 'Source, contract or project settings changed. Review the function again.');
const unsupported = () =>
  error(
    'UNSUPPORTED_FUNCTION',
    'Choose a standalone integer function with one JSON contract and at least two distinct independent examples.',
  );
const hash = (data) => digest(JSON.stringify(data));

function dependencies(path) {
  const inputs = [];
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    for (const name of [
      'tsconfig.json',
      'jsconfig.json',
      'package.json',
      'package-lock.json',
      'pnpm-lock.yaml',
      'yarn.lock',
    ])
      inputs.push(join(dir, name).replaceAll('\\', '/'));
    if (dir === '.' || dir === dirname(dir)) return inputs;
  }
}

export function captureFunction(root, path) {
  const workspace = physicalWorkspaceBinding(root);
  if (!workspace) return null;
  const text = readEditText(root, path);
  if (!text || text.length > 24000) return null;
  const matches = [];
  for (const name of editContractPaths(path)) {
    const contract = readEditText(root, name);
    if (contract !== null) matches.push({ path: name, contract });
  }
  if (matches.length !== 1 || !/\.(islx|contract)\.json$/i.test(matches[0].path) || matches[0].contract.length > 64000)
    return null;
  const { path: contractPath, contract } = matches[0];
  const settingsHash = hash(dependencies(path).map((name) => [name, digest(readEditText(root, name))]));
  return {
    text,
    contract,
    binding: { workspace, path, contractPath, sourceHash: digest(text), contractHash: digest(contract), settingsHash },
  };
}

// Compare the actual result with the original restricted source, independently
// of Wasm lowering. Never import or execute workspace JavaScript.
export function checkSavedAnswer(root, binding, inputs, output) {
  try {
    const source = readEditText(root, binding.path);
    if (source == null || digest(source) !== binding.sourceHash) return false;
    return matchesSourceResult(parseContractFunction(binding.path, source), inputs, output);
  } catch {
    return false;
  }
}

export function functionFilesCurrent(root, binding) {
  try {
    const observed = captureFunction(root, binding.path);
    return !!observed && Object.entries(observed.binding).every(([key, value]) => binding[key] === value);
  } catch {
    return false;
  }
}

// Use the restricted arithmetic AST after ISLX checked the original source.
// The generated function is input to the existing independent admission pipeline.
export function functionMaterial(captured) {
  const { path } = captured.binding;
  const fn = parseContractFunction(path, captured.text);
  const { ts, params, fnName } = fn;
  const expression = ts
    .createPrinter({ removeComments: true })
    .printNode(ts.EmitHint.Expression, fn.expression, fn.expression.getSourceFile());
  const candidateJs = 'function ' + fnName + '(' + params.join(', ') + ') { return ' + expression + '; }';
  const spec = JSON.parse(captured.contract);
  const contract = spec.normativeContract;
  if (
    !Array.isArray(contract?.preconditions) ||
    !Array.isArray(contract.postconditions) ||
    !contract.preconditions.length ||
    !contract.postconditions.length ||
    !Array.isArray(spec.independentTestVectors)
  )
    return null;
  const examples = spec.independentTestVectors.map((v) => ({
    args: v.args ?? params.map((p) => v.inputs[p]),
    expected: v.expected,
  }));
  if (new Set(examples.map((v) => JSON.stringify(v.args))).size < 2) return null;
  return {
    params,
    expression,
    fnName,
    admission: { candidateJs, normativeContract: contract, independentTestVectors: examples },
  };
}

export function boundFunctionMaterial(root, binding) {
  try {
    const snapshot = captureFunction(root, binding.path);
    if (!snapshot || !Object.entries(snapshot.binding).every(([k, v]) => binding[k] === v)) return null;
    return functionMaterial(snapshot)?.admission ?? null;
  } catch {
    return null;
  }
}

const revisionId = (root, fnName, binding) =>
  'workspace.' + fnName.toLowerCase().slice(0, 36) + '.' + hash([root, binding.path, binding]).slice(0, 16);
const suggestionTitle = (name) => ('Run ' + name).slice(0, 90);
const maxSuggestions = 16;

// Discovery is only an invitation to review. Bind it to a checked publication,
// without copying the source or example values into the signed turn.
export function editedFunctionCandidates(host, interactiveRes) {
  const candidates = [];
  for (const proof of publicationProofs(interactiveRes)) {
    if (candidates.length >= maxSuggestions) break;
    try {
      const captured = captureFunction(host.workspaceRoot, proof.path);
      if (!captured) continue;
      const { binding, text, contract } = captured;
      if (
        proof.sourceHash !== binding.sourceHash ||
        proof.contractHash !== binding.contractHash ||
        proof.contract !== binding.contractPath
      )
        continue;
      const fn = functionMaterial(captured);
      if (!fn || fn.admission.independentTestVectors.length !== proof.independentTests) continue;
      const title = suggestionTitle(fn.fnName);
      if (unsafeReview([title, binding.path, binding.contractPath, text, contract])) continue;
      const { tier, obligations, expressionParityTests, independentTests, wasmHash } = proof;
      candidates.push({ ...binding, title, tier, obligations, expressionParityTests, independentTests, wasmHash });
    } catch {
      // A file changed or no longer supports review. Do not affect the edit.
    }
  }
  return candidates;
}

// Caller supplies records from signed workspace turns, newest first. Check
// current inputs again and suppress a revision even after it was forgotten.
export function currentFunctionSuggestions(host, candidates) {
  const suggestions = [];
  const seen = new Set();
  for (const record of candidates) {
    if (suggestions.length >= maxSuggestions) break;
    try {
      if (seen.has(record.path)) continue;
      const captured = captureFunction(host.workspaceRoot, record.path);
      if (!captured || !Object.entries(captured.binding).every(([key, value]) => record[key] === value)) continue;
      const fn = functionMaterial(captured);
      if (
        !fn ||
        fn.admission.independentTestVectors.length !== record.independentTests ||
        record.title !== suggestionTitle(fn.fnName)
      )
        continue;
      const base = revisionId(host.workspaceRoot, fn.fnName, captured.binding);
      if (host.runtime.state.getEntity('capability', base)) continue;
      const { path, title, contractPath } = record;
      seen.add(path);
      suggestions.push({ path, title, contractPath });
    } catch {
      // Changed, unavailable and unsupported inputs are not suggestions.
    }
  }
  return suggestions;
}

export function unsafeReview(fields) {
  // The inspector bounds each sample to 32k. Scan long sidecars in
  // overlapping windows so padding cannot hide trailing instructions.
  const value = fields.join('\n');
  for (let start = 0; start < value.length; start += 30000) {
    if (inspectUntrustedContentForInjection(value.slice(start, start + 32000), 'local-function').injectionDetected)
      return true;
  }
  return false;
}

export async function previewFunctionEdit(host, { binding, text }, after) {
  const root = host.workspaceRoot;
  const { path } = binding;
  const project = host.liveBindings;
  const active = () => host.workspaceRoot === root && host.liveBindings === project && project?.leaseExpiresAtMs > Date.now();
  const expired = () => error('PROJECT_EXPIRED', 'Reopen this project before reviewing the function.');
  const pending = () => error('DIAGNOSTICS_PENDING', 'Language checks are still pending. Retry the function review shortly.');
  let warm = await warmWorkspace(root, [path]);
  if (warm.code === 'LANGUAGE_UNAVAILABLE') {
    await wait(50);
    if (!active()) return expired();
    if (!functionFilesCurrent(root, binding)) return changed();
    warm = await warmWorkspace(root, [path]);
  }
  if (warm.status === 'PENDING') return pending();
  if (warm.status !== 'READY')
    return error(warm.code || 'LANGUAGE_UNAVAILABLE', warm.reason || 'Language checks are unavailable.');
  if (!active()) return expired();

  // Rewarming discards late worker results. Poll only the original read-only
  // proposal, keeping the 100 ms deadline and fresh proof on each request.
  const proposal = { workspaceRoot: root, edits: [{ path, before: text, after }] };
  const deadline = performance.now() + 2000;
  let checked = await precheckWorkspaceEdits(proposal);
  for (let i = 0; checked.code === 'DIAGNOSTICS_PENDING' && i < 16 && performance.now() + 150 < deadline; i++) {
    await wait(50);
    if (!active()) return expired();
    if (!functionFilesCurrent(root, binding)) return changed();
    checked = await precheckWorkspaceEdits(proposal);
  }
  if (checked.code === 'DIAGNOSTICS_PENDING') return pending();
  if (!checked.ok) return error(checked.code, checked.reason);
  if (!active()) return expired();
  const proof = checked.evidence?.[0];
  if (checked.contracts === 'BOUNDED_VERIFIED') {
    return error(
      'CONTRACT_PROOF_UNAVAILABLE',
      'Saving a verified function requires both Z3 and cvc5 solvers on this Mac. Bounded checks passed, but formal proof could not run without both solvers.',
    );
  }
  if (
    checked.language !== 'NO_NEW_ERRORS' ||
    checked.evidence.length !== 1 ||
    proof?.tier !== 'PROVEN_DUAL_SMT' ||
    proof.path !== path ||
    proof.sourceHash !== digest(after) ||
    proof.contractHash !== binding.contractHash ||
    proof.contract !== binding.contractPath ||
    !proof.expressionParityTests ||
    !proof.independentTests
  )
    return unsupported();
  if (!functionFilesCurrent(root, binding)) return changed();
  return { ok: true, proof };
}

export async function reviewFunction(host, { path, title }, expected = null) {
  const root = host.workspaceRoot;
  if (
    typeof path !== 'string' ||
    path.length > 320 ||
    !/\.[cm]?[jt]s$/i.test(path) ||
    typeof title !== 'string' ||
    title.trim().length < 3 ||
    title.length > 90 ||
    /[\r\n\0={}:]|^\s*\//.test(title)
  )
    return error('INVALID_FUNCTION_REQUEST', 'Provide a descriptive title and a workspace-relative JS or TS file.');
  title = title.trim();
  try {
    const captured = captureFunction(root, path);
    if (!captured) return expected ? changed() : unsupported();
    const { text, contract, binding } = captured;
    if (expected && !Object.entries(binding).every(([k, v]) => expected[k] === v)) return changed();
    if (unsafeReview([title, path, binding.contractPath, text, contract]))
      return error('TAINTED_FUNCTION', 'Review the source and contract for unsafe instructions.');
    const preview = await previewFunctionEdit(host, captured, text);
    if (!preview.ok) return preview;
    const data = functionMaterial(captured);
    if (!data) return unsupported();
    if (!functionFilesCurrent(root, binding)) return changed();
    const { params, expression, fnName, admission } = data;
    // Expiry requires a fresh review, never an extension of old evidence.
    // Derive the next revision only from unrevoked, expired signed records.
    const base = revisionId(root, fnName, binding);
    const idFor = (n) => (n ? base + '.r' + n : base);
    let generation = expected?.generation ?? 0;
    if (!expected) {
      for (;;) {
        const previous = host.runtime.state.getEntity('capability', idFor(generation));
        if (
          !previous ||
          previous.dirty ||
          previous.state.revoked ||
          !(previous.state.environmentalBindings?.leaseExpiresAtMs <= Date.now())
        )
          break;
        const seq = previous.updatedAtSeq;
        const [event] = host.runtime.stateRuntime.readEvents({ fromSeq: seq, toSeq: seq });
        if (
          event?.transitionType !== 'islx.workspace.capability_admitted' ||
          event.actor !== 'workspace-host' ||
          !event.metadata.replay?.fileBinding ||
          event.metadata.admissionHash !== host._sha256(previous.state)
        )
          break;
        generation++;
      }
    }
    const capabilityId = idFor(generation);
    const { preconditions, postconditions } = admission.normativeContract;
    const review = {
      path,
      title,
      symbol: fnName,
      capabilityId,
      params,
      expression,
      contractPath: binding.contractPath,
      preconditions,
      postconditions,
      examples: admission.independentTestVectors,
      reviewHash: hash([root, title, binding, admission, capabilityId]),
    };
    return { ok: true, review, binding: { ...binding, symbol: fnName, params, generation }, admission };
  } catch {
    return unsupported();
  }
}

// Look up the signed admission event, never a saved renderer snapshot. Keep
// source, example values and provenance out of the list sent to the renderer.
export function savedRecords(host) {
  return host.runtime.state
    .listEntities({ entityType: 'capability' })
    .flatMap((entity) => {
      const saved = entity.state;
      if (
        !saved?.capabilityId ||
        entity.dirty ||
        saved.revoked ||
        saved.permissionScope !== 'pure' ||
        saved.workspaceNamespaceHash !== host.flywheel.workspaceNamespaceHash ||
        saved.namespace !== '@islx/workspace-local'
      )
        return [];
      const seq = entity.updatedAtSeq;
      const [event] = host.runtime.stateRuntime.readEvents({ fromSeq: seq, toSeq: seq });
      const replay = event?.metadata?.replay;
      if (
        !replay ||
        event.transitionType !== 'islx.workspace.capability_admitted' ||
        event.actor !== 'workspace-host' ||
        host._sha256(saved) !== event.metadata.admissionHash
      )
        return [];
      const { capabilityId, title, environmentalBindings } = saved;
      const sig = host.runtime.resolver.byCapabilityId.get(capabilityId)?.find((s) => s.key === saved.key);
      const active = Boolean(
        sig && environmentalBindings.leaseExpiresAtMs > Date.now() && host._verifyCapabilityArtifactIntegrity(sig).ok,
      );
      let params = replay.fileBinding?.params ?? sig?.typedInputs?.map((p) => p.name);
      if (!params && saved.sourceTaskId) {
        const task = host.runtime.state.getEntity('task', saved.sourceTaskId);
        const match = task?.state?.candidateJs?.match(/function\s+\w+\s*\(([^)]*)\)/);
        if (match)
          params = match[1]
            .split(',')
            .map((s) => s.trim())
            .filter((s) => /^[A-Za-z_]\w*$/.test(s));
      }
      return [
        {
          seq,
          item: {
            capabilityId,
            title,
            ...(saved.symbol ? { symbol: saved.symbol } : {}),
            params: params ?? (replay.pins ? ['x'] : []),
            ...(replay.pins ? { parts: replay.pins.map((pin) => pin.id) } : {}),
            path: replay.fileBinding?.path ?? null,
            active,
            expiresAtMs: environmentalBindings.leaseExpiresAtMs,
          },
        },
      ];
    })
    .sort((a, b) => a.seq - b.seq)
    .map((r) => r.item);
}

const bindingFailure = (code, reason) => ({ issue: { code, reason } });
const unavailable = () =>
  bindingFailure('LOCAL_FUNCTION_UNAVAILABLE', 'No matching saved function is available. Check Abilities → Saved.');
const ambiguous = () => bindingFailure(
  'AMBIGUOUS_LOCAL_FUNCTION',
  'More than one saved function matches. Select the exact entry in Abilities → Saved.',
);

function conflictingCall(request) {
  if (request.capabilityId != null || request.expectedCapabilityId != null || request.inputs != null)
    return bindingFailure('CONFLICTING_CAPABILITY', 'Send only the function call, without another selection or input list.');
  if (
    request.proposedEdits?.length ||
    request.proposedDeletions?.length ||
    request.proposedCommand ||
    request.proposedEgressUrl ||
    request.externalSideEffects?.length ||
    request.executionMode === 'isolated' ||
    request.candidateCapability ||
    request.subCapabilityId ||
    request.customRunner ||
    request.manualEdit ||
    request.targetPaths?.length ||
    request.fileRefs?.length ||
    request.taintedContext
  )
    return bindingFailure('CONFLICTING_REQUEST', 'Run saved functions separately from other operations.');
}

// Only the active manifest and matching typed signature can name inputs.
// Renderer field order, prose word order and the display title cannot.
function bindArguments(host, capabilityId, args, symbol = null, title = null) {
  const signed = host.runtime.state.getEntity('capability', capabilityId);
  const signature = host.runtime.resolver.byCapabilityId.get(capabilityId)?.find((s) => s.key === signed?.state.key);
  if (!signature || (title && signature.title !== title)) return unavailable();
  const record = host.runtime.compoundingEngine.registry.records.get(signature.key);
  if (symbol && record?.manifest?.fnName !== symbol) return unavailable();
  const params = record?.manifest?.params;
  if (!Array.isArray(params) || !params.length || params.length > 8 || new Set(params).size !== params.length ||
      params.length !== signature.typedInputs?.length || params.some((key, i) =>
        key !== signature.typedInputs[i].name || ['__proto__', 'constructor', 'prototype'].includes(key))) return unavailable();
  const values = Array.isArray(args) ? args : typeof args === 'number' ? [args] : null;
  if (values ? params.length !== values.length :
      Object.keys(args).length !== params.length || params.some(key => !Object.hasOwn(args, key))) {
    return bindingFailure('INVALID_FUNCTION_INPUT', 'Provide one integer for each saved parameter, using its exact name.');
  }
  const inputs = Object.fromEntries(params.map((key, i) => [key, values ? values[i] : args[key]]));
  return { capabilityId, strictLocal: true, inputs };
}

function bindTitleQuestion(host, request, prompt, records) {
  const question = parseTitleQuestion(prompt);
  const exact = question ? records.filter(({ state }) =>
    typeof state.title === 'string' && state.title.toLowerCase() === question.title.toLowerCase()) : [];
  if (!exact.length && !question?.reserved && !records.some(({ state }) => matchesTitleQuestion(prompt, state.title))) {
    return null;
  }
  const conflict = conflictingCall(request);
  if (conflict) return conflict;
  if (!question || question.args === null)
    return bindingFailure('INVALID_FUNCTION_INPUT', 'Use one integer or name each input, for example row=3 and col=5.');
  const now = Date.now();
  const live = exact.filter(({ state }) => !state.revoked && state.environmentalBindings?.leaseExpiresAtMs > now);
  if (live.length > 1) return ambiguous();
  const entry = live[0];
  if (!entry || entry.dirty || entry.entityId !== entry.state.capabilityId) return unavailable();
  return bindArguments(host, entry.entityId, question.args, null, entry.state.title);
}

// Resolve code-shaped requests from reviewed declarations only. A title,
// partial name, or similar expression cannot supply an argument mapping.
// A binding here is still subject to resolver, admission and execution checks.
function bindFunctionCall(host, request, call, records) {
  const names = new Set(call.names.map((name) => name.toLowerCase()));
  const legacyPrefixes = new Set([...names].map((name) => name.slice(0, 36)));
  // Reserve previously approved names even if the lease expired or the
  // function was forgotten. Pre-symbol file IDs can veto disclosure only.
  if (
    !call.reserved &&
    !records.some(({ state }) => {
      if (typeof state.symbol === 'string' && names.has(state.symbol.toLowerCase())) return true;
      return !state.symbol && legacyPrefixes.has(legacySymbolPrefix(state.capabilityId));
    })
  )
    return null;
  if (!call.args)
    return bindingFailure('INVALID_FUNCTION_INPUT', 'Use a saved function name and integer arguments, for example double(21).');
  const conflict = conflictingCall(request);
  if (conflict) return conflict;

  const now = Date.now();
  const available = records.filter(
    ({ state }) => !state.revoked && state.environmentalBindings?.leaseExpiresAtMs > now,
  );
  const parts = [];
  for (const name of call.names) {
    const matches = available.filter(({ state }) => state.symbol === name);
    if (
      matches.length > 1 ||
      (matches.length &&
        available.some(
          ({ state }) => !state.symbol && legacySymbolPrefix(state.capabilityId) === name.toLowerCase().slice(0, 36),
        ))
    )
      return ambiguous();
    if (!matches.length || matches[0].dirty || matches[0].entityId !== matches[0].state.capabilityId)
      return unavailable();
    parts.push(matches[0].state.capabilityId);
  }
  let capabilityId = parts[0];
  if (parts.length === 2) {
    const matches = available.filter(
      ({ state }) => state.orderedParts?.length === 2 && state.orderedParts.every((id, index) => id === parts[index]),
    );
    if (matches.length > 1) return ambiguous();
    if (!matches.length || matches[0].dirty || matches[0].entityId !== matches[0].state.capabilityId)
      return bindingFailure(
        'UNAPPROVED_COMBINATION',
        'No saved combination matches that order. Review the steps in Abilities → Saved.',
      );
    capabilityId = matches[0].state.capabilityId;
  }
  return bindArguments(host, capabilityId, call.args, parts.length === 1 ? call.names[0] : null);
}

// Exact saved titles and /workspace.* commands have local semantics even when
// verification failed. Their inputs must never become a remote fallback prompt.
export function bindLocalRequest(host, request, prompt) {
  const fail = (code, reason) => ({ issue: { code, reason } });
  const caller = parseCallerQuery(prompt);
  if (caller) {
    if (!caller.valid) return fail('INVALID_CALLER_QUERY', 'Use /callers, /definition, /references or /affected-tests with a name or src/file.ts#name.');
    const conflict = conflictingCall(request);
    if (conflict || request.toolOutputs?.length)
      return fail(conflict?.issue.code ?? 'CONFLICTING_REQUEST', 'Run caller lookup separately from other operations.');
    return {};
  }
  const conflict = () => fail('CONFLICTING_CAPABILITY', 'Choose one local function.');
  const slash = prompt.match(/^\/(workspace\.[^\s]*)(?:\s+([\s\S]*))?$/i);
  if (!slash && /(?:^|\s)\/workspace\./i.test(prompt)) return conflict();
  let id = request.capabilityId ?? request.expectedCapabilityId ?? slash?.[1];
  if (
    id != null &&
    (typeof id !== 'string' ||
      !id.trim() ||
      (slash && id !== slash[1]) ||
      (request.expectedCapabilityId != null && request.expectedCapabilityId !== id))
  )
    return conflict();
  let rest = slash?.[2] ?? '';
  if (!slash) {
    // Titles pin identity, never authority. Keep expired and revoked names
    // local too, even if no live implementation can accept this request.
    const title = prompt.split(/\s+(?=[A-Za-z_]\w*\s*[=:]|\{)/, 1)[0];
    const records = host.runtime.state
      .listEntities({ entityType: 'capability' })
      .filter(
        ({ state: saved }) =>
          saved?.namespace === '@islx/workspace-local' &&
          saved.permissionScope === 'pure' &&
          saved.workspaceNamespaceHash === host.flywheel.workspaceNamespaceHash,
      );
    const call = parseFunctionCall(prompt);
    const matches = records.filter(({ state: saved }) => saved.title?.toLowerCase() === title.toLowerCase());
    const question = bindTitleQuestion(host, request, prompt, records);
    if (question) return matches.length ? conflict() : question;
    if (call) {
      const bound = bindFunctionCall(host, request, call, records);
      if (bound) return matches.length ? conflict() : bound;
    }
    if (!id && !matches.length) return {};
    if (!id) {
      const live = matches.filter(
        (e) => !e.state.revoked && e.state.environmentalBindings?.leaseExpiresAtMs > Date.now(),
      );
      if (live.length > 1)
        return fail('AMBIGUOUS_LOCAL_FUNCTION', 'Multiple saved functions share this title. Select one in Abilities.');
      id = (live[0] ?? matches[0]).state.capabilityId;
    } else if (matches.length && !matches.some((e) => e.state.capabilityId === id)) return conflict();
    if (matches.length || (typeof id === 'string' && id.startsWith('workspace.')))
      rest = prompt.slice(title.length).trim();
  }
  if (
    request.proposedEdits?.length ||
    request.proposedDeletions?.length ||
    request.proposedCommand ||
    request.proposedEgressUrl
  )
    return fail('CONFLICTING_REQUEST', 'Submit repository changes separately from a local function call.');
  const entity = host.runtime.state.getEntity('capability', id);
  const isLocal = entity?.state?.namespace === '@islx/workspace-local' && entity.state.permissionScope === 'pure';
  if (!slash && !isLocal) return { capabilityId: id, inputs: request.inputs };
  const inputs = { ...request.inputs };
  const invalid = () => fail('INVALID_FUNCTION_INPUT', 'Use each named integer input once, for example x=7.');
  if (request.inputs != null && (typeof request.inputs !== 'object' || Array.isArray(request.inputs))) return invalid();
  const bindings = new Set();
  if (rest.startsWith('{')) {
    // Accept a flat list of integer pairs only. JSON.parse on a whole object
    // would silently discard earlier duplicate keys.
    if (!/^\{\s*"[a-zA-Z_]\w*"\s*:\s*-?\d+(?:\s*,\s*"[a-zA-Z_]\w*"\s*:\s*-?\d+)*\s*\}$/.test(rest)) return invalid();
    rest = rest.slice(1, -1).replaceAll('"', '').trim();
  }
  while (rest) {
    const kv = rest.match(/^([a-zA-Z_]\w*)\s*[:=]\s*(-?\d+)(?:\s*,\s*|\s+|$)/);
    if (!kv) return invalid();
    const [, key, value] = kv;
    const n = Number(value);
    if (
      !Number.isSafeInteger(n) ||
      bindings.has(key) ||
      ['__proto__', 'constructor', 'prototype'].includes(key) ||
      (Object.hasOwn(inputs, key) && inputs[key] !== n)
    )
      return invalid();
    bindings.add(key);
    inputs[key] = n;
    rest = rest.slice(kv[0].length);
  }
  if (isLocal) {
    const sig = host.runtime.resolver.byCapabilityId.get(id)?.find((s) => s.key === entity.state.key);
    const names = sig?.typedInputs?.map((p) => p.name);
    if (
      names &&
      (Object.keys(inputs).length !== names.length ||
        names.some((k) => !Object.hasOwn(inputs, k) || !Number.isSafeInteger(inputs[k])))
    )
      return invalid();
  }
  return { capabilityId: id, inputs: Object.keys(inputs).length ? inputs : request.inputs, strictLocal: isLocal };
}
