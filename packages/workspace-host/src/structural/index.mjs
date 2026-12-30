import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createCapabilityResolver, sha256Hex } from '../../../capability-resolver/src/index.mjs';
import { snapshotTree, diffTrees, blob, TEST_FILE } from '../scope-guard.mjs';
import { physicalWorkspaceBinding } from '../flow-authority.mjs';
import { compile, inspect, extract, check } from './extract.mjs';
import { inspectModule, extractGraph } from './graph.mjs';
import { groundIntent } from './ground.mjs';
import { synthesize } from './synthesize.mjs';
import { discoverInvariants, checkInvariants } from './invariants.mjs';
import { learnRepairPatterns, planRepair } from './repair.mjs';
import { verifyProperties } from './properties.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const tier = 'STRUCTURAL_TESTED';
const kind = 'structural_protocol';
const cost = n => Number.isSafeInteger(n) && n >= 0;
const fail = code => ({ ok: false, code });

function validLedger(host) {
  const ledger = host.runtime.state.verifyLedger();
  return ledger.valid && ledger.signaturesVerified === ledger.lastSeq &&
    ledger.lastSeq === host.runtime.stateRuntime.seq && ledger.lastEventHash === host.runtime.stateRuntime.lastEventHash;
}

async function capture({ host, conversationId, turnId, suites }) {
  const root = host.workspaceRoot;
  const binding = physicalWorkspaceBinding(root);
  const conv = host.conversations.get(conversationId);
  const turn = conv?.turns.find(t => t.turnId === turnId);
  const review = turn?.review;
  check(binding && conv?.projectRoot === root && !conv.archivedAt && review?.workspaceBinding === binding &&
    !review.overlapped && turn.status === 'EXECUTED' && validLedger(host), 'UNVERIFIED_TURN');
  const tree = await snapshotTree(root);
  check(tree && tree === review.after && /^[a-f0-9]{40,64}$/.test(review.before), 'STALE_TREE');
  check(suites?.length && suites.every(s => typeof s === 'string' && s.trim()), 'MISSING_SUITE');
  const receipts = suites.map(command => {
    const receipt = turn.receipts?.findLast(r => r.commandSha256 === digest(command));
    check(receipt?.passed && receipt.matchesTurn && receipt.tree === tree && receipt.workspaceBinding === binding, 'UNVERIFIED_SUITE');
    const { attestation, ...fields } = receipt;
    check(host._checkLocalReceipt(attestation).valid &&
      attestation.core.reviewHash === host._reviewBinding(conv, turn, fields).reviewHash, 'UNVERIFIED_SUITE');
    return attestation.receiptId;
  });
  const changes = await diffTrees(root, review.before, tree);
  check(!changes.some(c => TEST_FILE.test(c.path)), 'TEST_CHANGED');
  const paths = changes.filter(c => c.status !== 'D' && /(?<!\.d)\.ts$/.test(c.path)).map(c => c.path);
  check(paths.length, 'NO_TYPESCRIPT_DIFF');
  const entries = execFileSync('git', ['ls-tree', '-rz', tree], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  const files = Object.create(null);
  for (const entry of entries) {
    const [mode, path, ...rest] = entry.split('\t');
    check(!rest.length && /^100(?:644|755) blob /.test(mode) && path && !path.includes('\\') && !path.split('/').some(s => !s || s === '.' || s === '..' || s === '.git'), 'UNSUPPORTED_TREE');
    if (path.endsWith('.ts')) files[path] = (await blob(root, tree, path)).toString('utf8');
  }
  check(!Object.hasOwn(files, 'islx-protocol.ts'), 'CORE_PATH_CONFLICT');
  return { host, root, paths, files, suites, proof: { binding, tree, receipts, commands: suites.map(digest), turnId, conversationId,
    requirements: host._sha256({ ...host.liveBindings, leaseExpiresAtMs: null }) } };
}

// Suite execution is provided only by the trusted host. No command from a
// renderer, project manifest or generated candidate is evaluated here.
async function runSnapshot(project, command, files, emitted, runSuite) {
  const cwd = mkdtempSync(join(tmpdir(), 'islx-protocol-'));
  try {
    for (const [dir, map] of [['src', files], ['out', emitted]]) {
      for (const [path, text] of Object.entries(map)) {
        const file = join(cwd, dir, path);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, text, { flag: 'wx' });
      }
    }
    return await runSuite({ cwd, command, root: project.root, tree: project.proof.tree });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

async function replay(project, files, emitted, runSuite) {
  const runs = [];
  for (const command of project.suites) {
    const result = await runSnapshot(project, command, files, emitted, runSuite);
    if (result?.ok !== true || result.code !== 0 || result.timedOut || result.error ||
        !Number.isSafeInteger(result.passed) || result.passed < 1 || typeof result.suiteHash !== 'string' || !/^[a-f0-9]{64}$/.test(result.suiteHash)) {
      throw Object.assign(new Error('SUITE_FAILED'), { code: 'SUITE_FAILED',
        counterexample: { commandHash: digest(command), test: result?.failedTest ?? null, input: result?.counterexample ?? null } });
    }
    runs.push({ commandHash: digest(command), passed: result.passed, suiteHash: result.suiteHash });
  }
  return runs;
}

// Trusted host only. The compiler owns program admission and differential
// checks. The host binds the proposed edit to a reviewed workspace snapshot
// and reruns the protected suite without publishing any workspace changes.
export async function proposeKnowledgeRepair({ project, path, symbol, compiler, id, checks, runSuite } = {}) {
  try {
    check(typeof runSuite === 'function', 'MISSING_TARGET_SUITE');
    check(typeof compiler?.emitTransform === 'function' && typeof compiler.execute === 'function' &&
      typeof id === 'string' && id &&
      Array.isArray(checks) && checks.length >= 2, 'INVALID_KNOWLEDGE_REQUEST');
    const target = { ...project, suites: [...project.suites] };
    const examples = structuredClone(checks);
    const checksHash = sha256Hex(examples);
    const snapshot = await capture(target);
    const lease = () => check(target.host.liveBindings?.leaseExpiresAtMs > Date.now() &&
      target.host._sha256({ ...target.host.liveBindings, leaseExpiresAtMs: null }) === snapshot.proof.requirements,
      'STALE_ADMISSION');
    lease();
    check(snapshot.paths.includes(path), 'NOT_CHANGED_SOURCE');
    const source = snapshot.files[path];
    const original = compile(snapshot.files);
    const emit = () => compiler.emitTransform(id, { source, symbol, checks: structuredClone(examples) });
    const candidate = structuredClone(emit());
    const { text, edit, evidence } = candidate;
    check(typeof text === 'string' && text !== source && Number.isSafeInteger(edit.start) &&
      Number.isSafeInteger(edit.end) && edit.start >= 0 && edit.start <= edit.end && edit.end <= source.length &&
      typeof edit.after === 'string' && edit.before === source.slice(edit.start, edit.end) &&
      text === source.slice(0, edit.start) + edit.after + source.slice(edit.end), 'INVALID_TRANSFORM');
    check(evidence.beforeHash === digest(source) && evidence.afterHash === digest(text) &&
      evidence.checksHash === checksHash && evidence.passed === examples.length &&
      Number.isSafeInteger(evidence.baselineFailures) && evidence.baselineFailures > 0 &&
      evidence.baselineFailures <= examples.length, 'INVALID_TRANSFORM_EVIDENCE');
    const files = { ...snapshot.files, [path]: text };
    const proposed = compile(files);
    const guardedRun = request => {
      lease();
      // A previous suite command may have revoked the program. Check the
      // live compiler before starting another command on the snapshot.
      compiler.execute(id, examples[0].input);
      return runSuite(request);
    };
    const baseline = await replay(snapshot, snapshot.files, original.emitted, guardedRun);
    const suites = await replay(snapshot, files, proposed.emitted, guardedRun);
    check(sha256Hex(baseline) === sha256Hex(suites), 'SUITE_DRIFT');
    // All child checks finish before recapturing the target. Recheck local
    // authority and the admitted program synchronously after the last await.
    check(sha256Hex(emit()) === sha256Hex(candidate), 'TRANSFORM_DRIFT');
    const confirmed = await capture(target);
    const proofHash = sha256Hex(snapshot.proof);
    check(sha256Hex(confirmed.proof) === proofHash, 'STALE_ADMISSION');
    check(sha256Hex(compiler.execute(id, examples[0].input).output) === sha256Hex(examples[0].output),
      'TRANSFORM_DRIFT');
    lease();
    return { ok: true, tier: 'KNOWLEDGE_REPAIR_TESTED', id, path, symbol, text, edit,
      evidence: { ...evidence, proofHash, tree: snapshot.proof.tree, suites } };
  } catch (error) {
    return fail(error.code ?? 'KNOWLEDGE_REPAIR_FAILED');
  }
}

// One explicitly trusted project set per library. Its resolver is separate from
// the executable resolver: this tier may propose a patch, never invoke a port.
export function createStructuralLibrary({ projects, runSuite, requirement, verificationTokens = 0 }) {
  check(projects?.length && typeof runSuite === 'function' && typeof requirement === 'function' &&
    cost(verificationTokens), 'INVALID_CONFIGURATION');
  const sources = projects.map(p => ({ ...p, suites: [...p.suites] }));
  const host = sources[0].host;
  const hash = value => host._sha256(value);
  const { state } = host.runtime;
  const owner = physicalWorkspaceBinding(host.workspaceRoot);
  const read = id => {
    const entity = state.getEntity(kind, id);
    if (!entity) return null;
    const seq = entity.updatedAtSeq;
    const [event] = host.runtime.stateRuntime.readEvents({ fromSeq: seq, toSeq: seq });
    check(!entity.dirty && validLedger(host) && event?.transitionType === 'islx.structural.record' &&
      event.metadata?.recordHash === hash(entity.state) && entity.state.owner === owner, 'INVALID_STRUCTURAL_EVIDENCE');
    return structuredClone(entity.state);
  };
  function write(record) {
    check(validLedger(host) && physicalWorkspaceBinding(host.workspaceRoot) === owner, 'STALE_WORKSPACE');
    const id = record.id;
    const result = state.applyTransition({
      transitionType: 'islx.structural.record', actor: 'workspace-host', assuranceTier: 'OBSERVED',
      targets: [[kind, id]], metadata: { recordHash: hash(record) },
      mutateFn: (_, ctx) => ctx.setState(kind, id, structuredClone(record)),
    });
    check(result.ok && result.receiptSignature && hash(read(id)) === hash(record), 'UNCONFIRMED_ADMISSION');
  }
  async function current(record) {
    if (hash(requirement()) !== record.requirement || sources.length !== record.proofs.length) return false;
    for (const [index, source] of sources.entries()) {
      const proof = record.proofs[index];
      const h = source.host;
      if (proof.turnId !== source.turnId || proof.conversationId !== source.conversationId ||
          hash(source.suites.map(digest)) !== hash(proof.commands) ||
          physicalWorkspaceBinding(h.workspaceRoot) !== proof.binding || !validLedger(h) ||
          !(h.liveBindings?.leaseExpiresAtMs > Date.now()) || proof.requirements !== hash({ ...h.liveBindings, leaseExpiresAtMs: null }) ||
          await snapshotTree(h.workspaceRoot) !== proof.tree) return false;
    }
    return record.expires > Date.now() && hash(requirement()) === record.requirement;
  }
  function boundary(record, constraint, counterexample) {
    const rejected = { ...record, status: 'blocked', boundary: { constraint, counterexample } };
    write(rejected);
    return { ...fail(constraint), id: record.id, boundary: rejected.boundary };
  }
  function identityFor(proofs, revision) {
    return { owner, inputs: proofs.map(({ binding, tree }) => ({ binding, tree }))
      .sort((a, b) => a.binding.localeCompare(b.binding)), requirement: hash(revision) };
  }
  // A new orchestration has no prior implementation to compare against.
  // Require an independent red/green test and label it separately.
  async function compose({ declaration, intent, suiteHash, runTarget } = {}) {
    try {
      check(typeof runTarget === 'function' && typeof suiteHash === 'string' &&
        /^[a-f0-9]{64}$/.test(suiteHash), 'MISSING_TARGET_SUITE');
      const proofs = (await Promise.all(sources.map(capture))).map(p => p.proof);
      const id = 'structural.' + hash(identityFor(proofs, requirement()));
      const record = read(id);
      check(record?.status === 'active' && record.discover, 'NOT_ACTIVE');
      check(await current(record), 'STALE_ADMISSION');
      check((intent === undefined) !== (declaration === undefined), 'INVALID_GOAL');
      const inferred = intent === undefined ? undefined : groundIntent(record, intent);
      const plan = synthesize(record, inferred?.declaration ?? declaration, inferred?.binding);
      if (inferred) check(hash(plan.stages) === hash(inferred.stages), 'GROUNDING_MISMATCH');
      const key = hash({ source: plan.source, suiteHash, core: digest(record.core) });
      const prior = record.plans?.[key];
      check(!prior?.boundary, 'KNOWN_BOUNDARY');
      const project = { root: host.workspaceRoot, suites: ['test workflow'], proof: proofs[0] };
      const control = { ...plan.files, 'workflow.ts': plan.stub };
      const test = await runSnapshot(project, project.suites[0], control, compile(control).emitted, runTarget);
      check(test?.ok === false && test.code === 1 && !test.error && !test.timedOut &&
        test.suiteHash === suiteHash && typeof test.failedTest === 'string' && test.failedTest.trim(),
        'INVALID_NEGATIVE_CONTROL');
      let evidence, failure;
      try {
        [evidence] = await replay(project, plan.files, plan.emitted, async request => {
          const result = await runTarget(request);
          check(result?.suiteHash === suiteHash, 'SUITE_DRIFT');
          check(!result.error && !result.timedOut &&
            ((result.ok === true && result.code === 0 && Number.isSafeInteger(result.passed) && result.passed > 0) ||
             (result.ok === false && result.code === 1 && typeof result.failedTest === 'string' && result.failedTest.trim())),
            'INVALID_TARGET_REPORT');
          return result;
        });
      } catch (error) {
        if (error.code !== 'SUITE_FAILED') throw error;
        failure = { constraint: error.code, counterexample: error.counterexample };
      }
      check(await current(record), 'STALE_ADMISSION');
      const latest = read(id);
      check(latest?.status === 'active' && latest.core === record.core, 'NOT_ACTIVE');
      check(!latest.plans?.[key]?.boundary, 'KNOWN_BOUNDARY');
      const entry = { suiteHash, controlFailure: test.failedTest, sourceHash: digest(plan.source), stages: plan.stages,
        ...(failure ? { boundary: failure } : { evidence }) };
      if (latest.plans?.[key] && !failure) check(hash(latest.plans[key]) === hash(entry), 'SUITE_DRIFT');
      if (!latest.plans?.[key] || failure) {
        latest.plans = { ...latest.plans, [key]: entry };
        write(latest);
      }
      if (failure) return { ...fail(failure.constraint), boundary: failure, id };
      return { ok: true, tier: 'COMPOSITION_TESTED', id, planId: key, files: plan.files,
        stages: plan.stages, expanded: plan.expanded, evidence, ...(inferred ? { inferred } : {}) };
    } catch (error) {
      return fail(error.code ?? 'COMPOSITION_FAILED');
    }
  }
  async function admit({ intent, preconditions, symbols } = {}, discover = false) {
    let record;
    try {
      if (discover) {
        intent = 'Shared TypeScript protocol';
        preconditions = ['Arguments must satisfy the inferred TypeScript data and port interfaces.'];
      }
      check(intent?.trim() && preconditions?.length && preconditions.every(s => typeof s === 'string' && s.trim()), 'MISSING_CONTRACT');
      preconditions = structuredClone(preconditions);
      symbols = structuredClone(symbols);
      const snapshots = await Promise.all(sources.map(capture));
      const proofs = snapshots.map(p => p.proof);
      check(new Set(proofs.map(p => p.binding)).size === proofs.length, 'DUPLICATE_PROJECT');
      const revision = requirement();
      check(typeof revision === 'string' && revision.trim(), 'MISSING_REQUIREMENT');
      // A changed label, suite order or optional symbol hint cannot unquarantine
      // the same inputs. This subset accepts only one selection per module.
      const identity = identityFor(proofs, revision);
      const id = 'structural.' + hash(identity);
      const prior = read(id);
      if (prior) return { ...fail(prior.status === 'blocked' ? 'KNOWN_BOUNDARY' : 'ALREADY_RECORDED'), id };
      record = { ...identity, proofs, discover, intent, preconditions, id, tier, expires: Math.min(...sources.map(p => p.host.liveBindings.leaseExpiresAtMs)) };
      const parts = [], modules = [], baseline = [];
      for (const [i, project] of snapshots.entries()) {
        const { program, emitted } = compile(project.files);
        project.emitted = emitted;
        for (const path of project.paths) {
          if (discover) {
            const module = inspectModule(program, path, i);
            modules.push(module);
            parts.push(...module.stages);
            continue;
          }
          const sf = program.getSourceFile('/project/' + path);
          check(sf.statements.length === 1, 'UNSUPPORTED_PROTOCOL_MODULE');
          const candidates = sf.statements.filter(n => n.name && n.body && n.parameters);
          const name = symbols?.[i]?.[path] ?? (candidates.length === 1 && candidates[0].name.text);
          check(typeof name === 'string', 'AMBIGUOUS_FUNCTION');
          parts.push({ ...inspect(program, path, name), project: i });
        }
      }
      const { signature, core, wrappers, savedTokens, holes, graph = [], vocabulary = [], comparisons = [], groups = [] } = discover ? extractGraph(modules, { behavioral: true }) : extract(parts);
      if (discover) {
        const operations = new Set(parts.flatMap(p => p.inputs.flatMap(input => Object.keys(input.ports ?? {}))));
        check(operations.size, 'NO_PROTOCOL_PORTS');
        record.intent = 'Coordinate ' + [...operations].join(' and ');
        record.preconditions = [...preconditions, ...graph.map(stage => stage.signature)];
      }
      const properties = [];
      for (const [i, project] of snapshots.entries()) {
        baseline.push(await replay(project, project.files, project.emitted, runSuite));
        const rewritten = { ...project.files, 'islx-protocol.ts': core };
        for (const [j, part] of (discover ? modules : parts).entries()) {
          if (part.project === i) rewritten[part.path] = wrappers[j].text;
        }
        const { emitted } = compile(rewritten);
        const after = await replay(project, rewritten, emitted, runSuite);
        check(hash(after) === hash(baseline[i]), 'SUITE_DRIFT');
        for (const part of parts.filter(p => p.project === i)) {
          const required = vocabulary.flatMap(role => {
            if (role.project === i && role.path === part.path && role.symbol === part.symbol)
              return [role.index + '.' + role.local];
            if (i === 0 && part.path === modules[0].path && part.name === role.stage)
              return [role.index + '.' + role.operation];
            return [];
          });
          const comparison = comparisons.find(c => c.part === part);
          properties.push({ path: part.path, symbol: part.symbol,
            ...(comparison ? { project: i, referenceStage: comparison.base.name, candidatesTested: comparison.candidatesTested } : {}),
            ...verifyProperties(part, core, rewritten[part.path], 601, required, comparison?.base) });
        }
      }
      const invariants = discoverInvariants(groups);
      const repairPatterns = learnRepairPatterns(groups, invariants);
      check(await current(record) && !read(id), 'STALE_ADMISSION');
      const admitted = { ...record, status: 'active', signature, core, savedTokens, holes, baseline, properties,
        graph, vocabulary, invariants, repairPatterns, sites: wrappers.map(({ path, symbol, project, text }, i) => ({
          path, symbol: symbol ?? parts[i].symbol, project: project ?? parts[i].project, rewritten: text,
        })),
        utility: { verificationTokens, resolverTokens: 0, savedTokens: 0, reuses: 0, net: -verificationTokens } };
      write(admitted);
      return { ok: true, id, tier, signature, savedTokens, properties, graph, vocabulary, invariants, repairPatterns, intent: record.intent };
    } catch (error) {
      const code = error.code ?? 'STRUCTURAL_CHECK_FAILED';
      if (record && !read(record.id) && await current(record)) {
        return boundary(record, code, error.counterexample ?? { diagnostic: error.diagnostic ?? null, proofs: record.proofs });
      }
      return fail(code);
    }
  }
  // Audit checked source in a separate project without admitting or changing
  // the target. A violation is evidence about that snapshot, not a revocation
  // of the training projects or a claim that the business rule is universal.
  async function audit(id, { project, path, symbol } = {}) {
    try {
      const record = read(id);
      check(record?.status === 'active', 'NOT_ACTIVE');
      check(record.invariants?.length, 'NO_MATCHING_INVARIANTS');
      check(await current(record), 'STALE_ADMISSION');
      const target = { ...project, suites: [...project.suites] };
      const snapshot = await capture(target);
      const { proof } = snapshot;
      check(!record.proofs.some(p => p.binding === proof.binding), 'TRAINING_PROJECT');
      check(snapshot.paths.includes(path), 'NOT_CHANGED_SOURCE');
      const { program } = compile(snapshot.files);
      const part = inspectModule(program, path, 0).stages.find(s => s.symbol === symbol);
      check(part, 'UNKNOWN_TARGET');
      const report = checkInvariants(record.invariants, part);
      const auditId = hash({ id, proof, path, symbol });
      const confirmed = await capture(target);
      check(hash(confirmed.proof) === hash(proof) && await current(record) &&
        target.host.liveBindings.leaseExpiresAtMs > Date.now(), 'STALE_ADMISSION');
      const latest = read(id);
      check(latest?.status === 'active' && hash(latest.invariants) === hash(record.invariants), 'NOT_ACTIVE');
      const entry = { proof, path, symbol, ...report };
      if (latest.audits?.[auditId]) {
        check(hash(latest.audits[auditId]) === hash(entry), 'AUDIT_DRIFT');
      } else {
        write({ ...latest, audits: { ...latest.audits, [auditId]: entry } });
      }
      return { ok: report.status === 'CONSISTENT', code: report.status, auditId, ...report };
    } catch (error) {
      return fail(error.code ?? 'AUDIT_FAILED');
    }
  }
  async function repair(id, { project, auditId, runSuite: runTarget } = {}) {
    try {
      const record = read(id);
      check(record?.status === 'active', 'NOT_ACTIVE');
      const audit = record.audits?.[auditId];
      check(audit && auditId === hash({ id, proof: audit.proof, path: audit.path, symbol: audit.symbol }), 'UNKNOWN_AUDIT');
      check(typeof runTarget === 'function', 'MISSING_TARGET_SUITE');
      check(await current(record), 'STALE_ADMISSION');
      const target = { ...project, suites: [...project.suites] };
      const snapshot = await capture(target);
      check(hash(snapshot.proof) === hash(audit.proof) && target.host.liveBindings.leaseExpiresAtMs > Date.now(),
        'STALE_AUDIT');
      const original = compile(snapshot.files);
      const { symbol, recipe, patternId, text, edit, proposed, differential, steps } =
        planRepair(record, audit, snapshot.files, original, hash);
      const files = { ...snapshot.files, [audit.path]: text };
      const baseline = await replay(snapshot, snapshot.files, original.emitted, runTarget);
      const after = await replay(snapshot, files, proposed.emitted, runTarget);
      check(hash(baseline) === hash(after), 'SUITE_DRIFT');
      const confirmed = await capture(target);
      check(hash(confirmed.proof) === hash(audit.proof) && await current(record) &&
        target.host.liveBindings.leaseExpiresAtMs > Date.now(), 'STALE_ADMISSION');
      const latest = read(id);
      check(latest?.status === 'active' && hash(latest.audits?.[auditId]) === hash(audit), 'NOT_ACTIVE');
      const evidence = { auditId, symbol, ...(steps ? { steps } : {}), beforeHash: digest(snapshot.files[audit.path]),
        afterHash: digest(text), differential, suites: after };
      const prior = latest.repairs?.[patternId];
      if (prior?.checks[auditId]) {
        check(hash(prior.checks[auditId]) === hash(evidence), 'REPAIR_DRIFT');
      } else {
        const retained = { recipe, checks: { ...prior?.checks, [auditId]: evidence } };
        write({ ...latest, repairs: { ...latest.repairs, [patternId]: retained } });
      }
      return { ok: true, tier: 'REPAIR_TESTED', patternId, reused: Boolean(record.repairs?.[patternId]),
        path: audit.path, edit, text, evidence };
    } catch (error) {
      return fail(error.code ?? 'REPAIR_FAILED');
    }
  }
  async function resolve(id, intent) {
    const record = read(id);
    if (!record || record.status !== 'active') return fail('NOT_ACTIVE');
    const fresh = await current(record);
    const latest = read(id);
    if (latest?.status !== 'active') return fail('NOT_ACTIVE');
    if (!fresh) return boundary(latest, 'REQUIREMENT_OR_TREE_DRIFT', { currentRequirement: hash(requirement()) });
    const resolver = createCapabilityResolver();
    resolver.register({ capabilityId: id, title: record.intent, triggerPhrases: [record.intent],
      summary: record.signature, permissionScope: 'propose_only', executionMode: 'adapter',
      assuranceTier: tier, preconditions: record.preconditions });
    const match = resolver.resolve({ intent, authority: { scope: 'propose_only', maxScope: 'propose_only' } });
    if (match.capability?.capabilityId !== id || read(id)?.status !== 'active') return fail('INTENT_MISMATCH');
    return { ok: true, tier, id, core: record.core, sites: record.sites, signature: record.signature, preconditions: record.preconditions };
  }
  function recordReuse(id, { savedTokens, resolverTokens }) {
    const record = read(id);
    check(record?.status === 'active' && cost(savedTokens) && cost(resolverTokens), 'INVALID_UTILITY');
    const u = record.utility;
    u.savedTokens += savedTokens;
    u.resolverTokens += resolverTokens;
    u.reuses++;
    u.net = u.savedTokens - u.resolverTokens - u.verificationTokens;
    check([u.savedTokens, u.resolverTokens, u.net].every(Number.isSafeInteger), 'INVALID_UTILITY');
    if (u.reuses >= 3 && u.net <= 0) record.status = 'demoted';
    write(record);
    return u;
  }
  function revoke(id, constraint, counterexample) {
    const record = read(id);
    check(record?.status === 'active' && typeof constraint === 'string' && constraint.trim() && counterexample != null, 'MISSING_BOUNDARY');
    return boundary(record, constraint, counterexample);
  }
  function revokeStage(id, stageId, constraint, counterexample) {
    const record = read(id);
    check(record?.status === 'active' && record.graph.some(stage => stage.id === stageId), 'UNKNOWN_STAGE');
    check(typeof constraint === 'string' && constraint.trim() && counterexample != null, 'MISSING_BOUNDARY');
    const affected = new Set([stageId]);
    // Stages are stored in dependency order. The unit is published atomically.
    for (const stage of record.graph) {
      if (stage.dependencies.some(dep => affected.has(dep))) affected.add(stage.id);
    }
    return boundary(record, constraint, { stageId, affected: [...affected], counterexample });
  }
  return { audit, repair, compose, revokeStage, admit: request => admit(request), discover: () => admit({}, true), resolve, recordReuse, revoke, read };
}
