// Native tools publish outside the host transaction. Keep the gap between a
// successful check and disk readback visible to other writers in this host.
import { basename, dirname, join } from 'node:path';
import { readEditText } from './edit-atomic.mjs';
import { current, digest, listed, stamp } from './edit-versions.mjs';

const pending = new Map();
const verified = new WeakMap();

export function awaitingPublication(root) {
  const batch = pending.get(root);
  if (!batch) return false;
  try {
    for (const [path, hash] of batch) if (digest(readEditText(root, path)) !== hash) return true;
  } catch {
    return true;
  }
  pending.delete(root);
  return false;
}

// A published file can appear or disappear in the directory snapshot.
// Adjust only that name, never adopt a fresh listing from disk.
function updateListing(directories, file, present, directory = false) {
  const dir = dirname(file);
  const name = basename(file);
  if (!directories.has(dir) || !listed(name, directory)) return;
  const names = new Set(directories.get(dir).split('\0').filter(Boolean));
  if (present) names.add(name);
  else names.delete(name);
  directories.set(dir, [...names].sort().join('\0'));
}

export function nativePublication(root) {
  const files = new Map();
  const directories = new Map();
  const sidecars = new Map();
  const targets = new Set();
  const repairs = new Map();
  let batch;
  let closed = false;

  function capture(edits, view, contracts, ratchet) {
    if (closed || awaitingPublication(root)) return false;
    const changes = edits.filter(e => e.before !== e.after);
    if (!changes.length) return true;
    const paths = new Set(changes.map(e => join(root, e.path)));
    // Rechecking every target supersedes its earlier contract proofs.
    // Only refresh the exact sidecar candidates checked again. Preserve
    // TypeScript inputs even if the new edit touches the very same source.
    if (targets.size && [...targets].every(path => paths.has(path))) {
      for (const { path, before } of contracts) {
        if (!sidecars.has(path)) continue;
        sidecars.set(path, digest(before));
        updateListing(directories, join(root, path), before !== null);
      }
    }
    // A dependency may have changed before it became an edit target.
    // Do not accept the resulting errors as part of a new baseline.
    if (targets.size && !matches()) return false;
    if (view) {
      for (const [path, version] of view.files)
        if (!targets.has(path) && !files.has(path)) files.set(path, version);
      for (const [dir, names] of view.directories)
        if (!directories.has(dir)) directories.set(dir, names);
    }
    for (const { path, before } of contracts)
      if (!sidecars.has(path)) sidecars.set(path, digest(before));
    for (const { path, before, after } of changes) {
      repairs.delete(path);
      if (ratchet) repairs.set(path, ratchet);
      const file = join(root, path);
      // The hook reads every target exactly, including deleted files.
      targets.add(file);
      files.delete(file);
      if (before === null) {
        const missing = [];
        for (let dir = dirname(file); dir !== root && !stamp(dir); dir = dirname(dir)) missing.push(dir);
        for (const dir of missing.reverse()) {
          files.delete(dir);
          if (!directories.has(dir)) directories.set(dir, '');
          updateListing(directories, dir, true, true);
        }
      }
      if (before === null || after === null) updateListing(directories, file, after !== null);
    }
    batch = changes.map(({ path, after }) => [path, digest(after)]);
    pending.set(root, batch);
    return true;
  }

  function matches() {
    try {
      for (const check of repairs.values()) if (!check.current()) return false;
      for (const [path, hash] of sidecars) if (digest(readEditText(root, path)) !== hash) return false;
      return current({ files, directories });
    } catch {
      return false;
    }
  }

  function release() {
    closed = true;
    if (pending.get(root) === batch) pending.delete(root);
  }

  function bind(report) {
    verified.set(report, () => {
      if (!matches()) return false;
      // The controller has now authenticated the report and checked disk.
      for (const check of new Set(repairs.values())) check.published();
      return true;
    });
  }

  return { capture, matches, release, bind };
}

// The design check opens the finished page, and a dev server writes its own
// build files then. Settle the project view first. The edited files themselves
// are still compared with disk at receipt time.
export function settlePublication(report) {
  const matches = verified.get(report);
  if (!matches) return;
  const ok = matches();
  verified.set(report, () => ok);
}

// The controller may await additional checks after the relay finishes.
// Keep the version maps private and revalidate once at receipt time.
export function consumePublication(report) {
  const matches = verified.get(report);
  verified.delete(report);
  return !!matches?.();
}
