import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Receipt } from '../shared/morf-migration.js';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const object = (x: unknown): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x);
const validId = (id: string) => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
const max = 64 * 1024 * 1024;

function canonical(x: unknown): string {
  if (Array.isArray(x)) return '[' + x.map(canonical).join(',') + ']';
  if (object(x)) return '{' + Object.keys(x).sort().map(k => JSON.stringify(k) + ':' + canonical(x[k])).join(',') + '}';
  return JSON.stringify(x);
}

export function parseTransfer(text: string, user?: string) {
  if (Buffer.byteLength(text) > max) throw Error('Choose a transfer under 64 MiB.');
  let data;
  try { data = JSON.parse(text); } catch { throw Error('Choose a readable Morf JSON transfer.'); }
  const p = data?.payload;
  const backup = data?.format === 'morf-business-backup' && data.version === 2;
  if ((!backup && !(data?.format === 'skimpcode-morf' && data.version === 1)) ||
      !object(p) || !object(p.tables) || typeof p.tenantId !== 'string' || !p.tenantId ||
      typeof p.createdAt !== 'string' || !Number.isFinite(Date.parse(p.createdAt)) ||
      (!backup && (!object(p.desktop) || typeof p.scope !== 'string' || !p.scope))) throw Error('Choose a SkimpCode transfer or Morf v2 business backup.');
  if (sha(backup ? canonical(p) : JSON.stringify(p)) !== data.checksum) throw Error('Checksum mismatch. Export the business again.');
  if (p.accountBinding !== null && (!user || p.accountBinding !== sha('morf-business-account:' + user)))
    throw Error('Connect the Morf account that exported this business.');
  const counts: Receipt['counts'] = [];
  for (const [name, rows] of Object.entries(p.tables)) {
    if (!/^[a-z0-9_][a-z0-9_.-]{0,119}$/i.test(name) || !Array.isArray(rows) ||
        rows.some(row => !object(row) || (row.organization_id != null && row.organization_id !== p.tenantId))) {
      throw Error('Invalid table or mixed organizations. Export each business separately.');
    }
    counts.push([name, rows.length]);
  }
  const desktop = backup ? {} : p.desktop;
  const receipt: Receipt = {
    id: sha(text), name: typeof p.name === 'string' ? p.name.slice(0,100) : p.tenantId.slice(0,100),
    created: p.createdAt, counts, desktop: Object.keys(desktop), backup,
    redactions: Number.isSafeInteger(p.redactions) ? p.redactions : 0,
    omitted: Array.isArray(p.omittedColumns) ? p.omittedColumns.length : 0,
  };
  return { receipt, tables: p.tables, desktop };
}

// Snapshots are immutable. A single atomic rename publishes one complete, verified business.
export class MorfArchive {
  constructor(private root: string) {}
  private dir(user?: string) { return join(this.root, user ? sha('account:' + user) : 'offline'); }
  private file(id: string, user?: string) {
    if (!validId(id)) throw Error('Invalid import receipt.');
    return join(this.dir(user), id + '.json');
  }
  async preview(path: string, user?: string) {
    const info = await stat(path);
    if (!info.isFile() || info.size > max) throw Error('Choose a JSON file up to 64 MiB.');
    const text = await readFile(path, 'utf8');
    return { text, receipt: parseTransfer(text, user).receipt };
  }
  async import(text: string, id: string, user?: string) {
    if (parseTransfer(text, user).receipt.id !== id) throw Error('Preview changed. Select the file again.');
    const file = this.file(id, user);
    await mkdir(this.dir(user), { recursive: true, mode: 0o700 });
    const existing = await readFile(file, 'utf8').catch(err => {
      if (err.code === 'ENOENT') return null;
      throw err;
    });
    if (existing !== null && sha(existing) === id) return 'Already imported. No changes made.';
    const tmp = file + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(tmp, text, { flag: 'wx', mode: 0o600, flush: true });
      if (sha(await readFile(tmp, 'utf8')) !== id) throw Error('Transfer verification failed.');
      await rename(tmp, file);
    } finally { await rm(tmp, { force: true }); }
    if (existing !== null) return 'Restored the damaged copy from its verified original.';
    return 'Verified and imported. The original file is unchanged.';
  }
  private async load(id: string, user?: string) {
    const text = await readFile(this.file(id, user), 'utf8');
    if (sha(text) !== id) throw Error('Stored transfer failed verification. Keep your original file.');
    return parseTransfer(text, user);
  }
  async list(user?: string, damaged: string[] = []) {
    const files = await readdir(this.dir(user)).catch(err => {
      if (err.code === 'ENOENT') return [];
      throw err;
    });
    const receipts: Receipt[] = [];
    for (const file of files) {
      if (!/^[a-f0-9]{64}\.json$/.test(file)) continue;
      const id = file.slice(0,64);
      try {
        receipts.push((await this.load(id, user)).receipt);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
        if ((err as NodeJS.ErrnoException).code) throw err;
        damaged.push(id);
      }
    }
    return receipts.sort((a,b) => b.created.localeCompare(a.created));
  }
  async read(id: string, table: string, offset: number, user?: string) {
    const { tables, desktop } = await this.load(id, user);
    const source = table.startsWith('desktop:') ? desktop : tables;
    const key = table.replace(/^desktop:/, '');
    if (!Object.hasOwn(source,key) || !Number.isSafeInteger(offset) || offset < 0) throw Error('Invalid record selection.');
    const rows = Array.isArray(source[key]) ? source[key] : [source[key]];
    return { total: rows.length, rows: rows.slice(offset, offset + 20).map((r: unknown) => typeof r === 'string' ? r : JSON.stringify(r, null, 2)) };
  }
  async undo(id: string, user?: string) {
    await this.load(id, user);
    await rm(this.file(id, user));
  }
}
