// Include identity and change time. A rewrite can preserve both file size and mtime.
import { statSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

export function stamp(file) {
  const s = statSync(file, { bigint: true, throwIfNoEntry: false });
  if (!s) return null;
  if (s.isDirectory()) return 'd:' + s.dev + ':' + s.ino;
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':');
}

export const listed = (name, directory) =>
  !['.git', 'node_modules'].includes(name) && (directory || /\.(?:[cm]?[jt]sx?|json)$/i.test(name));

export function listing(dir, created = []) {
  return readdirSync(dir, { withFileTypes: true })
    .filter(
      (e) =>
        !created.includes(join(dir, e.name)) &&
        listed(e.name, e.isDirectory()),
    )
    .map((e) => e.name)
    .sort()
    .join('\0');
}

export const digest = (text) => (text === null ? null : createHash('sha256').update(text).digest('hex'));

export function current({ files, directories }, created = []) {
  for (const [file, expected] of files) {
    const actual = stamp(file);
    if (actual === expected) continue;
    if (expected === null && actual?.startsWith('d:') && created.includes(file)) continue;
    return false;
  }
  for (const dir of created) if (listing(dir, created)) return false;
  for (const [dir, expected] of directories) if (listing(dir, created) !== expected) return false;
  return true;
}
