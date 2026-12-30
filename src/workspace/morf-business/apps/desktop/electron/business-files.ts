/**
 * The business's own folders (shared/business-files.ts), on disk: `<base>/<scope>/<Folder>`, base being Morf's data
 * folder. Only plain files directly inside one of its folders (the built-ins and the owner's own) are listed, opened or dragged; a path is checked by
 * its real location, so a link or `..` never reaches outside. Dropped files are copied in under a free name, as Finder
 * names a copy ("Invoice 2.pdf"), never over a file already there.
 */
import { watch, type FSWatcher } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';

import { BUSINESS_FOLDERS, isBusinessFolderId, isBusinessScope, ownFolderId, ownFolderName, type AddResult, type BusinessFile, type BusinessFolder, type BusinessFolderId, type BusinessFolderList } from '../shared/business-files.js';

/** A business's folders on disk: the scope with its colon made safe for a folder name. */
export function businessRoot(base: string, scope: string): string | null {
  return isBusinessScope(scope) ? join(base, scope.replace(':', '-')) : null;
}

export function folderPath(base: string, scope: string, folder: BusinessFolderId): string | null {
  const root = businessRoot(base, scope);
  if (!root || !isBusinessFolderId(folder)) return null;
  // One of the owner's own: a folder of that name directly in the business's folder (ownFolderName keeps it there).
  if (folder.startsWith('own:')) return join(root, folder.slice(4));
  const spec = BUSINESS_FOLDERS.find((f) => f.id === folder);
  return spec ? join(root, spec.name) : null;
}

/** The owner's own folders on disk: every folder in the business's folder that is not a built-in, by name. */
async function ownFolders(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((e) => e.isDirectory() && ownFolderName(e.name) === e.name)
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

/** Makes a folder of the owner's own; its id, or null for a name that is refused. A folder already there is kept as it is. */
export async function createOwnFolder(base: string, scope: string, raw: unknown): Promise<BusinessFolderId | null> {
  const root = businessRoot(base, scope);
  const name = ownFolderName(raw);
  if (!root || !name) return null;
  try {
    await ensureFolders(base, scope);
    // The same name in another case is the same folder to Finder: that one is used.
    const same = (await ownFolders(root)).find((n) => n.toLowerCase() === name.toLowerCase());
    if (same) return ownFolderId(same);
    await mkdir(join(root, name));
    return ownFolderId(name);
  } catch {
    return null;
  }
}

/** Makes the built-in folders if they are not there yet. */
export async function ensureFolders(base: string, scope: string): Promise<boolean> {
  const root = businessRoot(base, scope);
  if (!root) return false;
  await Promise.all(BUSINESS_FOLDERS.map((f) => mkdir(join(root, f.name), { recursive: true })));
  return true;
}

export async function listBusinessFiles(base: string, scope: string, icon: (path: string) => Promise<string | null> = async () => null): Promise<BusinessFolderList> {
  try {
    if (!(await ensureFolders(base, scope))) return { ok: false, reason: 'unavailable' };
    const root = businessRoot(base, scope)!;
    const specs: { id: BusinessFolderId; name: string }[] = [...BUSINESS_FOLDERS, ...(await ownFolders(root)).map((name) => ({ id: ownFolderId(name), name }))];
    const folders = await Promise.all(specs.map(async (spec): Promise<BusinessFolder> => {
      const dir = folderPath(base, scope, spec.id)!;
      const entries = await readdir(dir, { withFileTypes: true });
      const files = (await Promise.all(entries
        .filter((e) => e.isFile() && !e.name.startsWith('.'))
        .map(async (e): Promise<BusinessFile | null> => {
          const path = join(dir, e.name);
          try {
            const s = await stat(path);
            return { name: e.name, path, size: s.size, modified: s.mtimeMs, icon: await icon(path).catch(() => null) };
          } catch { return null; }
        })))
        .filter((f): f is BusinessFile => f !== null)
        .sort((a, b) => b.modified - a.modified || a.name.localeCompare(b.name));
      return { id: spec.id, name: spec.name, path: dir, files };
    }));
    return { ok: true, folders };
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
}

/** True when `path` is a plain file directly inside one of this business's four folders. */
export async function isBusinessFile(base: string, scope: string, path: string): Promise<boolean> {
  const root = businessRoot(base, scope);
  if (!root || typeof path !== 'string') return false;
  try {
    const info = await lstat(path);
    if (!info.isFile()) return false;
    const [real, realRoot] = await Promise.all([realpath(path), realpath(root)]);
    const parent = dirname(real);
    // Directly inside one of the business's folders: a built-in or one of the owner's own (both sit right under its root).
    return dirname(parent) === realRoot && (BUSINESS_FOLDERS.some((f) => parent === join(realRoot, f.name)) || ownFolderName(basename(parent)) === basename(parent));
  } catch {
    return false;
  }
}

/** A name not taken in `dir`: the name itself, else "Name 2.ext", "Name 3.ext" … as Finder names copies. */
export async function freeName(dir: string, name: string): Promise<string> {
  const taken = new Set((await readdir(dir).catch(() => [] as string[])).map((n) => n.toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  const ext = extname(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  for (let n = 2; n < 10_000; n++) {
    const next = `${stem} ${n}${ext}`;
    if (!taken.has(next.toLowerCase())) return next;
  }
  return `${stem} ${Date.now()}${ext}`;
}

/** A file name Finder accepts, from words Morf chose: no slashes or colons, not hidden, not empty. */
export function safeFileName(name: string): string | null {
  const cleaned = basename(name.replace(/[/:\\\u0000-\u001f]/g, '-')).replace(/^\.+/, '').trim().slice(0, 120);
  return cleaned ? cleaned : null;
}

/** Copies plain files into a folder. Folders, links and anything unreadable are skipped. */
export async function addFiles(base: string, scope: string, folder: BusinessFolderId, sources: readonly string[]): Promise<AddResult> {
  const dir = isBusinessFolderId(folder) ? folderPath(base, scope, folder) : null;
  if (!dir) return { added: 0, skipped: sources.length };
  await ensureFolders(base, scope);
  let added = 0;
  let skipped = 0;
  for (const source of sources) {
    try {
      if (typeof source !== 'string' || !source || !(await lstat(source)).isFile()) { skipped++; continue; }
      const name = safeFileName(basename(source));
      if (!name) { skipped++; continue; }
      await copyFile(source, join(dir, await freeName(dir, name)));
      added++;
    } catch {
      skipped++;
    }
  }
  return { added, skipped };
}

/** Writes a file Morf made into a folder; resolves to the name it was saved under, or null. */
export async function saveText(base: string, scope: string, folder: BusinessFolderId, fileName: string, text: string): Promise<string | null> {
  const dir = isBusinessFolderId(folder) ? folderPath(base, scope, folder) : null;
  const name = safeFileName(fileName);
  if (!dir || !name) return null;
  try {
    await ensureFolders(base, scope);
    const free = await freeName(dir, name);
    await writeFile(join(dir, free), text, { flag: 'wx' });
    return free;
  } catch {
    return null;
  }
}

/** Writes bytes (a photo from the owner's iPhone, electron/phone-inbox.ts) into a folder; the name it was saved under, or null. */
export async function saveBytes(base: string, scope: string, folder: BusinessFolderId, fileName: string, bytes: Uint8Array): Promise<string | null> {
  const dir = isBusinessFolderId(folder) ? folderPath(base, scope, folder) : null;
  const name = safeFileName(fileName);
  if (!dir || !name || bytes.byteLength === 0) return null;
  try {
    await ensureFolders(base, scope);
    const free = await freeName(dir, name);
    await writeFile(join(dir, free), bytes, { flag: 'wx' });
    return free;
  } catch {
    return null;
  }
}

/** Calls `onChange` (settled) whenever anything under `base` changes. */
export function watchBusinessFiles(base: string, onChange: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let watcher: FSWatcher | null = null;
  try {
    watcher = watch(base, { recursive: true }, () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(onChange, 250);
    });
  } catch { /* nothing to watch yet: the page reads again after its own writes */ }
  return () => { if (timer) clearTimeout(timer); watcher?.close(); };
}
