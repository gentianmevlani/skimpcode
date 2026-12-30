// Read the ISLX v1 behavior-guard interchange format. Pin a verified snapshot
// at opt-in. The editable index and unsigned skill files convey no authority.
import { createPublicKey, verify } from 'node:crypto';
import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalJson } from '../../sdk/src/receipt.mjs';
import { hasUnlinkedSource, isProtectedEditPath, readEditText } from './edit-atomic.mjs';
import { failures, parseScalar, scalar } from './darwin-expressions.mjs';

export const safeSource = path => typeof path === 'string' && path.length <= 320 &&
  /^(?:[\w.-]+\/)*[\w.-]+\.[cm]?[jt]s$/i.test(path) && !isProtectedEditPath(path) &&
  !path.split('/').some(p => p.endsWith('.') || p === 'node_modules' || p === '.islx');

const idPattern = /^g_[a-f0-9]{12}$/;
const invalid = () => { throw Error('INVALID_GUARDS'); };
const tags = new Map([['undefined', undefined], ['NaN', NaN], ['-0', -0], ['Infinity', Infinity], ['-Infinity', -Infinity]]);
function primitive(value) {
  if (scalar(value) && (typeof value !== 'number' || (Number.isFinite(value) && !Object.is(value, -0)))) return value;
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 1 || !tags.has(value.__darwinTag)) invalid();
  return tags.get(value.__darwinTag);
}

// Keep special values encoded until they enter the guest. JSON.stringify
// alone would drop undefined fields and turn non-finite values into null.
function validateData(value, depth = 0) {
  if (depth > 16) invalid();
  if (!value || typeof value !== 'object' || Object.hasOwn(value, '__darwinTag')) {
    primitive(value);
    return;
  }
  if (Object.hasOwn(value, '__proto__') || Object.keys(value).length > 512) invalid();
  for (const child of Object.values(value)) validateData(child, depth + 1);
}

function moduleSpec({ file, exportName, deps, repairGroup, keyId }) {
  if (repairGroup === undefined) {
    if (deps !== undefined && (!Array.isArray(deps) || deps.length)) invalid();
    return null;
  }
  if (typeof repairGroup !== 'string' || !/^[\w.-]{1,64}$/.test(repairGroup) ||
      !/^[a-zA-Z_$][\w$]*$/.test(exportName) || !Array.isArray(deps) || deps.length > 95) invalid();
  const files = [file, ...deps];
  if (/\.d\.ts$/i.test(file) ||
      files.some(p => !safeSource(p) || /(^|[./_-])(?:__tests__|tests?|spec|fixtures?|mocks?)([./_-]|$)/i.test(p)) ||
      new Set(files.map(p => p.toLowerCase())).size !== files.length) invalid();
  return { file, deps, group: JSON.stringify([keyId, repairGroup]) };
}

// Do not bypass a pinned path through a differently cased name on APFS.
export function guardsForPath(guards, path) {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return guards.get(path) ?? [];
  const matches = [];
  for (const [name, items] of guards) if (name.toLowerCase() === path.toLowerCase()) matches.push(...items);
  return matches;
}

export function readGuards(root, canRead) {
  const guards = new Map();
  const counts = { activeGuards: 0, pendingGuards: 0, revokedGuards: 0, invalidGuards: 0, revokedSigners: 0 };
  let budget = 4 * 1024 * 1024;
  function read(path) {
    if (!canRead(path)) invalid();
    const size = lstatSync(join(root, path)).size;
    if (size > 128 * 1024 || (budget -= size) < 0) invalid();
    return JSON.parse(readEditText(root, path));
  }
  function list(dir) {
    const path = '.islx/ratchet/' + dir;
    if (!canRead(path)) invalid();
    // Check all parents, including the directory itself, before listing.
    hasUnlinkedSource(root, path + '/index.json');
    if (!lstatSync(join(root, path), { throwIfNoEntry: false })) return [];
    const names = readdirSync(join(root, path)).filter(f => f.endsWith('.json') && f !== 'index.json');
    if (names.length > 512) invalid();
    return names.map(name => path + '/' + name);
  }
  try {
    const files = list('guards');
    if (!files.length) return { guards, counts };
    const trust = '.islx/trusted-keys.json';
    if (!hasUnlinkedSource(root, trust)) invalid();
    const keys = new Map();
    for (const { keyId, publicKeyPem, revokedAt } of read(trust).keys) {
      if (typeof keyId !== 'string' || keys.has(keyId) || !publicKeyPem?.startsWith('-----BEGIN PUBLIC KEY-----')) invalid();
      const key = createPublicKey(publicKeyPem);
      if (key.asymmetricKeyType !== 'ed25519') invalid();
      keys.set(keyId, { key, revokedAt });
    }
    function signed(path) {
      const { signature, ...body } = read(path);
      const signer = keys.get(body.keyId);
      if (!signer || typeof signature !== 'string' ||
          !verify(null, Buffer.from(canonicalJson(body)), signer.key, Buffer.from(signature, 'base64'))) invalid();
      return { body, signer };
    }
    const revoked = new Set();
    for (const path of list('revocations')) {
      const { body, signer } = signed(path);
      if (!idPattern.test(body.guardId) || !path.endsWith('/' + body.guardId + '.json')) invalid();
      if (!signer.revokedAt) revoked.add(body.guardId);
    }
    for (const path of files) {
      const { body, signer } = signed(path);
      const { id, file, exportName, status } = body;
      if (body.schema !== 'islx.behavior-guard/v1' || !idPattern.test(id) || !path.endsWith('/' + id + '.json') ||
          !safeSource(file) || typeof exportName !== 'string' || !['active','pending','revoked'].includes(status)) invalid();
      if (revoked.has(id) || status === 'revoked') { counts.revokedGuards++; continue; }
      if (status === 'pending') { counts.pendingGuards++; continue; }
      if (signer.revokedAt) counts.revokedSigners++;
      const spec = moduleSpec(body);
      if (!Array.isArray(body.probes) || !body.probes.length || body.probes.length > 64) invalid();
      const probes = body.probes.map(({ args, expected }) => {
        if (!Array.isArray(args) || !args.length || args.length > 8 ||
            !expected || !Object.hasOwn(expected, 'value') || Object.keys(expected).length !== 1) invalid();
        if (!spec) return { args: args.map(primitive), expected: primitive(expected.value) };
        validateData(args);
        validateData(expected.value);
        return { args, expected: expected.value };
      });
      if (!guards.has(file)) guards.set(file, []);
      guards.get(file).push({ id, exportName, probes, ...spec });
      counts.activeGuards++;
    }
  } catch {
    // A bad signature can hide the intended path. Never enforce a partial set.
    counts.invalidGuards++;
    counts.activeGuards = 0;
    guards.clear();
  }
  return { guards, counts };
}

export function replayRatchet(guards, edits) {
  for (const { path, after } of edits) {
    if (/^\.islx\/(?:trusted-keys\.json|ratchet(?:\/|$))/i.test(path)) return 'RATCHET_REVIEW_REQUIRED';
    // Signed module guards are replayed as one overlay by the session.
    const obligations = guardsForPath(guards, path).filter(g => !g.group);
    if (!obligations?.length) continue;
    if (after === null) return 'GUARD_TARGET_MISSING';
    try {
      const unit = parseScalar(path, after);
      for (const guard of obligations) {
        if (unit.name !== guard.exportName) return 'GUARD_TARGET_MISSING';
        if (failures(unit, guard.probes).length) return 'RATCHET_REGRESSION';
      }
    } catch { return 'RATCHET_UNVERIFIED'; }
  }
}

// All providers share the host's canonical-root edit transaction. No renderer
// or tool argument can install a verifier or choose a different root here.
const sessions = new Map();
export const repairSession = root => sessions.get(root);
export function bindRepairSession(root, session) {
  if (sessions.get(root) !== session) sessions.get(root)?.close();
  sessions.set(root, session);
}
export function closeRepairSession(root) {
  sessions.get(root)?.close();
  sessions.delete(root);
}
