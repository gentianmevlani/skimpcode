import { isUtf8 } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { isSensitivePath } from '../../authority/src/sandbox-runner.mjs';

// These invariants also apply to callers outside the session manager. A caller
// must still authorize every operation before starting its edit transaction.
const protectedPath =
  /(?:^|\/)(?:\.git(?:\/|$)|\.shipgate-mcp-store(?:\/|$)|\.wholestack\/policy\.json$|\.claude\/settings|FROZEN-[^/]+\.sha256$|vendor\/VENDOR\.sha256$|release\/claim-ledger\.json$)/i;
const credential =
  /(?:^|\/)(?:\.git-credentials|\.pypirc|\.docker\/config\.json|\.kube\/config|[^/]*\.(?:pem|key|p12|pfx|keystore)|credentials(?:\.json)?|secrets?\.(?:json|ya?ml|toml))$/i;

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

const unsafe = () => fail('UNSAFE_PATH', 'Edit requires an unprotected, unlinked file inside the workspace.');
const stale = () => fail('STALE', 'Workspace changed during validation. Read the current files and retry.');
const binary = () => fail('BINARY_FILE', 'Edits require UTF-8 text without NUL bytes.');
const stat = (path) => fs.lstatSync(path, { bigint: true, throwIfNoEntry: false });
const identity = (s) => (s ? [s.dev, s.ino].join(':') : null);
const version = (s) => (s ? [identity(s), s.mode, s.size, s.mtimeNs, s.ctimeNs, s.nlink].join(':') : null);

export function isProtectedEditPath(path) {
  return isSensitivePath(path) || credential.test(path) || protectedPath.test(path);
}

function target(root, path) {
  if (
    typeof path !== 'string' ||
    !path.trim() ||
    /[\\:\x00-\x1f]/.test(path) ||
    path.split('/').some((segment) => !segment || /[. ]$/.test(segment)) ||
    path.split('/').includes('node_modules') ||
    isProtectedEditPath(path)
  )
    unsafe();
  return join(root, path);
}

function workspace(root) {
  if (!isAbsolute(root) || !stat(resolve(root))?.isDirectory()) unsafe();
  return fs.realpathSync.native(resolve(root));
}

// Bind each existing directory to its inode, including the checkout itself.
// Directory mtimes are unsuitable because writing a sibling temp changes them.
function inspectParents(root, path, dirs, create = null) {
  let parent = root;
  const parts = path.split('/');
  for (let i = 0; i < parts.length; i++) {
    if (i) parent = join(parent, parts[i - 1]);
    let entry = stat(parent);
    if (entry && !entry.isDirectory()) unsafe();
    if (dirs.has(parent) && dirs.get(parent) !== identity(entry)) stale();
    if (!entry && create) {
      fs.mkdirSync(parent, { mode: 0o700 });
      entry = stat(parent);
      if (!entry?.isDirectory()) unsafe();
      create.push(parent);
    }
    dirs.set(parent, identity(entry));
  }
}

function snapshot(path) {
  const entry = stat(path);
  if (!entry) return { text: null, version: null };
  if (!entry.isFile() || entry.nlink !== 1n) unsafe();
  const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stamp = version(entry);
    if (version(fs.fstatSync(fd, { bigint: true })) !== stamp) stale();
    const bytes = fs.readFileSync(fd);
    if (version(stat(path)) !== stamp) stale();
    if (bytes.includes(0) || !isUtf8(bytes)) binary();
    return { text: bytes.toString('utf8'), version: stamp, id: identity(entry), mode: Number(entry.mode & 0o777n) };
  } finally {
    fs.closeSync(fd);
  }
}

// Check eligibility for a read-only query without loading editor buffers
// on the main thread. Reject linked directories before probing their children.
export function hasUnlinkedSource(root, path) {
  const abs = target(root, path);
  inspectParents(root, path, new Map());
  const entry = stat(abs);
  if (!entry) return false;
  if (!entry.isFile() || entry.nlink !== 1n) unsafe();
  return true;
}

export function readEditText(workspaceRoot, path) {
  const root = workspace(workspaceRoot);
  const abs = target(root, path);
  inspectParents(root, path, new Map());
  return snapshot(abs).text;
}

function stage(abs, text, mode = 0o600) {
  const path = join(dirname(abs), `.skimp-${randomUUID()}.tmp`);
  const fd = fs.openSync(path, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, text);
    fs.fchmodSync(fd, mode);
    const entry = fs.fstatSync(fd, { bigint: true });
    return { path, id: identity(entry), version: version(entry) };
  } catch (error) {
    try {
      if (identity(stat(path)) === identity(fs.fstatSync(fd, { bigint: true }))) fs.unlinkSync(path);
    } catch {
      /* Leave an unidentifiable or replaced file alone. */
    }
    throw error;
  } finally {
    fs.closeSync(fd);
  }
}

function publish(abs, temp, existing) {
  if (!temp) return fs.unlinkSync(abs);
  if (version(stat(temp.path)) !== temp.version) stale();
  if (existing) return fs.renameSync(temp.path, abs);
  // Unlike rename, a link cannot overwrite a file that appeared after checking.
  try {
    fs.linkSync(temp.path, abs);
  } catch (error) {
    if (error.code === 'EEXIST') stale();
    throw error;
  }
  try {
    fs.unlinkSync(temp.path);
  } catch (error) {
    // The new destination is already visible. Undo the exclusive creation
    // before propagating the failure, provided it is still our link.
    try {
      if (identity(stat(abs)) !== temp.id) stale();
      fs.unlinkSync(abs);
    } catch {
      fail('ROLLBACK_CONFLICT', 'Could not safely undo file creation. Inspect the workspace.');
    }
    throw error;
  }
}

export function guardEdits(workspaceRoot, edits) {
  if (!Array.isArray(edits) || !edits.length) fail('INVALID_EDIT', 'An edit batch must contain at least one file.');
  const root = workspace(workspaceRoot);
  const dirs = new Map();
  const targets = new Set();
  const files = new Set();
  const batch = edits.map((edit) => {
    const { path, before, after } = edit ?? {};
    const abs = target(root, path);
    for (const text of [before, after]) {
      if (text === null) continue;
      if (typeof text !== 'string') fail('INVALID_EDIT', 'Each edit requires before and after text or null.');
      if (text.includes('\0') || !text.isWellFormed()) binary();
    }
    inspectParents(root, path, dirs);
    const original = snapshot(abs);
    if (targets.has(abs) || (original.id && files.has(original.id))) fail('INVALID_EDIT', 'Duplicate edit target.');
    targets.add(abs);
    files.add(original.id);
    if (original.text !== before) stale();
    return { path, abs, original, after };
  });
  if ([...dirs.keys()].some((dir) => targets.has(dir)))
    fail('INVALID_EDIT', 'An edit target cannot also be a directory.');

  function validate(item) {
    inspectParents(root, item.path, dirs);
    const current = snapshot(item.abs);
    if (current.version !== item.original.version || current.text !== item.original.text) stale();
  }

  let used = false;
  return {
    commit(check = () => {}) {
      if (used) stale();
      used = true;
      const created = [];
      const applied = [];
      const changed = batch.filter((item) => item.original.text !== item.after);
      try {
        for (const item of batch) validate(item);
        for (const item of changed) {
          if (item.after === null) continue;
          inspectParents(root, item.path, dirs, created);
          item.temp = stage(item.abs, item.after, item.original.mode);
        }
        if (check([...created])?.then) fail('INVALID_EDIT', 'The final edit check must be synchronous.');
        for (const item of batch) validate(item);
        for (const item of changed) {
          inspectParents(root, item.path, dirs);
          if (version(stat(item.abs)) !== item.original.version) stale();
          publish(item.abs, item.temp, item.original.text !== null);
          applied.push(item);
          const installed = stat(item.abs);
          if (identity(installed) !== (item.temp?.id ?? null)) stale();
          if (installed && Number(installed.mode & 0o777n) !== (item.original.mode ?? 0o600)) stale();
          item.installed = version(installed);
        }
        // A later write can race with another editor of an earlier target.
        for (const item of batch) {
          inspectParents(root, item.path, dirs);
          const expected = item.installed === undefined ? item.original.version : item.installed;
          const current = snapshot(item.abs);
          if (current.version !== expected || current.text !== item.after) stale();
        }
      } catch (error) {
        const conflicts = [];
        for (const item of applied.reverse()) {
          try {
            inspectParents(root, item.path, dirs);
            const current = snapshot(item.abs);
            if (current.version !== item.installed || current.text !== item.after) stale();
            const { text, mode } = item.original;
            item.temp = text === null ? null : stage(item.abs, text, mode);
            if (version(stat(item.abs)) !== item.installed) stale();
            publish(item.abs, item.temp, item.after !== null);
          } catch {
            conflicts.push(item.path);
          }
        }
        if (conflicts.length)
          fail('ROLLBACK_CONFLICT', `Could not safely restore ${conflicts.join(', ')}. Inspect the workspace.`);
        throw error;
      } finally {
        for (const { path, temp } of changed) {
          if (!temp) continue;
          try {
            inspectParents(root, path, dirs);
            if (identity(stat(temp.path)) === temp.id) fs.unlinkSync(temp.path);
          } catch {
            /* Never follow a replaced parent to clean up a temp. */
          }
        }
        for (const dir of created.reverse()) {
          try {
            if (identity(stat(dir)) === dirs.get(dir)) fs.rmdirSync(dir);
          } catch {
            /* Leave nonempty or concurrently changed directories in place. */
          }
        }
      }
    },
  };
}
