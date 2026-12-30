/**
 * Deterministic Repository Walker & Content Fingerprint Utilities.
 *
 * Skips `node_modules`, `.git`, `dist*`, build caches, and iCloud dataless stubs without
 * spawning external processes or mutating the repository.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, posix, relative, resolve } from 'node:path';
import { AbilityContractError } from './security.mjs';

export const DEFAULT_IGNORE_DIRS = Object.freeze([
  'node_modules',
  '.git',
  '.claude',
  'dist',
  '.next',
  'build',
  'coverage',
  '.turbo',
  '.cache',
  '.islx',
]);

export const SOURCE_FILE_RE = /\.(?:[cm]?[jt]sx?)$/;
export const TEST_FILE_RE = /(?:\.|-|_)(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)__tests__\/|(?:^|\/)tests?\/.+\.[cm]?[jt]sx?$/;

export function isIgnoredDirName(name, extraIgnoreSet = null) {
  if (!name) return false;
  if (name === 'node_modules' || name === '.git' || name === '.claude' || name === '.next' || name === 'coverage' || name === '.turbo') {
    return true;
  }
  if (name === 'dist' || name.startsWith('dist-') || name.startsWith('dist_')) {
    return true;
  }
  if (extraIgnoreSet && extraIgnoreSet.has(name)) return true;
  return false;
}

export function isDatalessFile(statObj) {
  return Boolean(statObj && statObj.size > 0 && statObj.blocks === 0);
}

export function toPosixRel(root, absOrRel) {
  const abs = resolve(root, absOrRel);
  return relative(root, abs).split('\\').join('/');
}

/** The disk root, the home folder and every folder above it. */
function isHomeOrAbove(abs) {
  const real = realpathSync.native(abs);
  if (dirname(real) === real) return true;
  const home = homedir();
  if (!existsSync(home)) return false;
  for (let dir = realpathSync.native(home); ; dir = dirname(dir)) {
    if (dir === real) return true;
    if (dirname(dir) === dir) return false;
  }
}

/**
 * Validates that `repoRoot` exists and is a readable directory, returning its canonical resolved path.
 */
export function assertValidRepoRoot(repoRoot) {
  if (!repoRoot || typeof repoRoot !== 'string' || !repoRoot.trim()) {
    throw new AbilityContractError('PRECONDITION_FAILED', 'repoRoot must be a non-empty directory path.');
  }
  const abs = resolve(repoRoot);
  if (!existsSync(abs)) {
    throw new AbilityContractError('PRECONDITION_FAILED', `repoRoot does not exist: ${abs}`, { repoRoot: abs });
  }
  const st = statSync(abs);
  if (!st.isDirectory()) {
    throw new AbilityContractError('PRECONDITION_FAILED', `repoRoot is not a directory: ${abs}`, { repoRoot: abs });
  }
  if (isHomeOrAbove(abs)) {
    throw new AbilityContractError('PRECONDITION_FAILED', `repoRoot is too broad to index, open a project folder: ${abs}`, { repoRoot: abs });
  }
  return abs;
}

function readGitHeadRef(root) {
  try {
    const headPath = join(root, '.git', 'HEAD');
    if (!existsSync(headPath) || isDatalessFile(statSync(headPath))) return null;
    const raw = readFileSync(headPath, 'utf8').trim();
    if (!raw.startsWith('ref:')) return raw || null;
    const refRel = raw.slice(4).trim();
    const refPath = join(root, '.git', refRel);
    if (existsSync(refPath) && !isDatalessFile(statSync(refPath))) return readFileSync(refPath, 'utf8').trim() || null;
    return refRel;
  } catch {
    return null;
  }
}

/**
 * Deterministically walks `repoRoot`, skipping ignored/dist* directories and dataless stubs,
 * returning sorted repo-relative POSIX paths and a content-addressed SHA-256 fingerprint.
 */
export function walkRepositoryFiles(repoRoot, { ignoreDirs = [], maxFileBytes = 1024 * 1024 } = {}) {
  const root = assertValidRepoRoot(repoRoot);
  const extraIgnoreSet = new Set(ignoreDirs);
  const files = [];
  const fileHashes = {};
  const skippedFiles = [];
  const ignoredDirNames = new Set();

  function visit(dirAbs) {
    const entries = readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (isIgnoredDirName(entry.name, extraIgnoreSet)) {
          ignoredDirNames.add(entry.name);
          continue;
        }
        visit(join(dirAbs, entry.name));
        continue;
      }
      if (!entry.isFile()) continue;
      const full = join(dirAbs, entry.name);
      const rel = relative(root, full).split('\\').join('/');
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (isDatalessFile(st)) {
        skippedFiles.push({ path: rel, reason: 'dataless_stub' });
        continue;
      }
      if (st.size > maxFileBytes) {
        skippedFiles.push({ path: rel, reason: 'exceeds_max_file_bytes' });
        continue;
      }
      try {
        const buf = readFileSync(full);
        const digest = createHash('sha256').update(buf).digest('hex');
        files.push(rel);
        fileHashes[rel] = digest;
      } catch {
        skippedFiles.push({ path: rel, reason: 'unreadable' });
      }
    }
  }

  visit(root);
  files.sort();
  const sortedHashes = {};
  for (const f of files) sortedHashes[f] = fileHashes[f];

  const head = readGitHeadRef(root);
  const treeInput = files.map((p) => `${p}\0${sortedHashes[p]}`).join('\n');
  const tree = createHash('sha256').update(treeInput).digest('hex');

  return {
    root,
    files,
    skippedFiles,
    ignoredDirNames: [...ignoredDirNames].sort(),
    fingerprint: {
      head,
      tree,
      fileCount: files.length,
      files: sortedHashes,
    },
  };
}

export function classifyTestFiles(files) {
  return files.filter((f) => TEST_FILE_RE.test(f)).sort();
}

export function stemBasename(filePath) {
  return posix.basename(filePath).replace(/\.(?:test|spec)\.[cm]?[jt]sx?$|\.[cm]?[jt]sx?$/i, '').toLowerCase();
}
