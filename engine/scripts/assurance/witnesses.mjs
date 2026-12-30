import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

export const sha = (value) => createHash('sha256').update(value).digest('hex');
export const isWithin = (target, root) => target === root || target.startsWith(root + path.sep);
export const checksPass = (claims) => Object.values(claims).every((c) => c === true);

const maxEntries = 4000;
const maxBytes = 32 * 1024 * 1024;
export function snapshot(root) {
  const manifest = {};
  if (!fs.existsSync(root)) return manifest;
  let entries = 0;
  let bytes = 0;
  function walk(dir, prefix) {
    for (const name of fs.readdirSync(dir).sort()) {
      if (name === '.git') continue; // Archive witness checks Git index separately.
      if (++entries > maxEntries) throw new Error('witness exceeds entry budget');
      const relative = prefix + name;
      const file = path.join(dir, name);
      const stat = fs.lstatSync(file);
      const mode = stat.mode & 0o777;
      if (stat.isSymbolicLink()) {
        const link = fs.readlinkSync(file);
        if (path.isAbsolute(link) || !isWithin(path.resolve(path.dirname(file), link), root)) throw new Error('external symbolic link');
        Object.defineProperty(manifest, relative, { value: { kind: 'link', link }, enumerable: true });
      } else if (stat.isDirectory()) {
        Object.defineProperty(manifest, relative, { value: { kind: 'dir', mode }, enumerable: true });
        walk(file, relative + '/');
      } else if (stat.isFile() && stat.nlink === 1) {
        bytes += stat.size;
        if (bytes > maxBytes) throw new Error('witness exceeds byte budget');
        const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
        let data;
        let after;
        try {
          const opened = fs.fstatSync(fd);
          if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size !== stat.size) {
            throw new Error('witness file identity changed before reading');
          }
          const buffer = Buffer.alloc(stat.size + 1);
          let n = 0;
          while (n < buffer.length) {
            const got = fs.readSync(fd, buffer, n, buffer.length - n, null);
            if (!got) break;
            n += got;
          }
          data = buffer.subarray(0, n);
          after = fs.fstatSync(fd);
        } finally { fs.closeSync(fd); }
        if (data.length !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) {
          throw new Error('witness input changed while reading');
        }
        Object.defineProperty(manifest, relative, { value: { kind: 'file', mode, sha256: sha(data) }, enumerable: true });
      } else throw new Error('unsupported filesystem entry');
    }
  }
  if (!fs.lstatSync(root).isDirectory() || fs.realpathSync(root) !== root) throw new Error('witness requires a canonical directory');
  walk(root, '');
  return manifest;
}
export function delta(before, after) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((name) => !isDeepStrictEqual(before[name], after[name])).sort();
}
export const selected = (tree, prefix) => Object.fromEntries(Object.entries(tree)
  .filter(([name]) => name === prefix || name.startsWith(prefix + '/'))
  .map(([name, entry]) => [name.slice(prefix.length), entry]));
export const unchanged = (before, after, names) => names.every((name) => isDeepStrictEqual(before[name], after[name]));
export function transaction({ success, before, after, allowed, protectedPaths }) {
  const changes = delta(before, after);
  return {
    protected_unchanged: unchanged(before, after, protectedPaths),
    only_authorized_delta: changes.every(allowed),
    refused_transaction_unchanged: success || changes.length === 0,
  };
}
export function bytesPreserved(before, after, source, target) {
  return before[source]?.kind === 'file' && !before[target] && !after[source]
    && isDeepStrictEqual(before[source], after[target]);
}
export function quarantinePreserved(before, after, source, target) {
  return before[source]?.kind === 'dir' && !after[source]
    && isDeepStrictEqual(selected(before, source), selected(after, target));
}
export function independentCount(file) {
  const program = `
    text = File.binread(ARGV.fetch(0)).sub(/\\A\\xEF\\xBB\\xBF/n, '').force_encoding('UTF-8')
    abort unless text.valid_encoding? && text.bytesize <= 1048576
    rows = CSV.parse(text)
    head = rows.shift
    abort unless head && head.all? { |h| h && !h.strip.empty? } && head.uniq == head
    abort unless rows.all? { |row| row.size == head.size }
    puts rows.size
  `;
  const result = execFileSync(process.env.JARGONAUT_WITNESS_RUBY ?? 'ruby', ['-rcsv', '-e', program, file],
    { encoding: 'utf8', timeout: 3000, maxBuffer: 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  if (!/^\d+\s*$/.test(result)) throw new Error('independent parser returned no integer');
  return Number(result);
}

const git = (directory, args) => execFileSync('/usr/bin/git', ['-C', directory, ...args], {
  encoding: 'utf8', timeout: 12_000, maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  env: { PATH: '/usr/bin:/bin', LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
});
export const gitIdentity = (worktree) => ({
  head: git(worktree, ['rev-parse', '--verify', 'HEAD']).trim(),
  index: sha(git(worktree, ['ls-files', '--stage', '-z'])),
});
const safeRelative = (name) => typeof name === 'string' && name.length > 0
  && name.split('/').every((part) => part && !['.', '..', '.git'].includes(part)) && !/[\0\\]/.test(name);

export function restoredProjectMatches({ archiveFile, recovery, worktree, repository, before, indexBefore, sandbox }) {
  const info = fs.lstatSync(archiveFile);
  if (fs.realpathSync(archiveFile) !== archiveFile || path.dirname(archiveFile) !== recovery
      || !info.isFile() || info.nlink !== 1 || info.size > 20 * 1024 * 1024) return false;
  const c = JSON.parse(fs.readFileSync(archiveFile, 'utf8'));
  if (c.formatVersion !== 1 || c.worktree !== worktree || c.head !== indexBefore.head || !/^[\da-f]{40,64}$/.test(c.head)
      || !Array.isArray(c.untracked) || c.untracked.length > 256) return false;
  const check = fs.mkdtempSync(path.join(sandbox, 'restore-'));
  try {
    git(check, ['clone', '--no-local', '--no-checkout', '--', repository, 'worktree']);
    const checkout = path.join(check, 'worktree');
    git(checkout, ['checkout', '--detach', c.head]);
    for (const [field, flags] of [['stagedPatch', ['--index']], ['unstagedPatch', []]]) {
      if (typeof c[field] !== 'string') return false;
      const bytes = Buffer.from(c[field], 'base64');
      if (!bytes.length) continue;
      const patch = path.join(check, field);
      fs.writeFileSync(patch, bytes, { mode: 0o600 });
      git(checkout, ['apply', ...flags, '--', patch]);
    }
    for (const record of c.untracked) {
      if (!safeRelative(record.path) || typeof record.data !== 'string' || typeof record.executable !== 'boolean') return false;
      const parts = record.path.split('/');
      let directory = checkout;
      for (const part of parts.slice(0, -1)) {
        const next = path.join(directory, part);
        if (!fs.existsSync(next)) fs.mkdirSync(next);
        if (!fs.lstatSync(next).isDirectory()) return false;
        directory = next;
      }
      const file = path.join(directory, parts.at(-1));
      fs.writeFileSync(file, Buffer.from(record.data, 'base64'), { flag: 'wx', mode: record.executable ? 0o755 : 0o644 });
    }
    return isDeepStrictEqual(gitIdentity(checkout), indexBefore) && isDeepStrictEqual(snapshot(checkout), before);
  } finally { fs.rmSync(check, { recursive: true, force: true }); }
}
