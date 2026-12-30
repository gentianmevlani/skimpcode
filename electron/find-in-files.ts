import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';

export interface FileHit { readonly path: string; readonly line: number; readonly text: string; readonly idx: number }

const RG = ['/opt/homebrew/bin/rg', '/usr/local/bin/rg', '/usr/bin/rg'];

/** `path:line:text` lines from rg or git grep, grouped hits capped per file and overall. */
export function parseHits(out: string, query: string, perFile = 20, total = 500): FileHit[] {
  const hits: FileHit[] = [];
  const counts = new Map<string, number>();
  const q = query.toLowerCase();
  for (const raw of out.split('\n')) {
    const m = /^(.+?):(\d+):(.*)$/.exec(raw);
    if (!m) continue;
    const path = m[1]!.replace(/^\.\//, '');
    const n = counts.get(path) ?? 0;
    if (n >= perFile) continue;
    counts.set(path, n + 1);
    const text = m[3]!.slice(0, 400);
    hits.push({ path, line: Number(m[2]), text, idx: Math.max(0, text.toLowerCase().indexOf(q)) });
    if (hits.length >= total) break;
  }
  return hits;
}

/** Literal, case-insensitive search of the whole project (gitignored files skipped). */
export function findInFiles(root: string, query: string, rg = RG.find(p => existsSync(p)) ?? null): Promise<FileHit[]> {
  const q = query.slice(0, 200);
  if (q.trim().length < 2) return Promise.resolve([]);
  const [bin, args] = rg
    ? [rg, ['-n', '--no-heading', '--color', 'never', '-F', '-i', '--max-columns', '400', '--max-count', '20', '--max-filesize', '2M', '--', q, '.']]
    : ['git', ['grep', '-n', '-I', '-F', '-i', '--untracked', '--max-count', '20', '-e', q]];
  return new Promise((resolve, reject) => {
    const run = (argv: string[]) => execFile(bin, argv, { cwd: root, maxBuffer: 16 * 1024 * 1024, timeout: 15_000 }, (err, stdout) => {
      // Exit 128 from git: this folder is not a git repository.
      if (!rg && (err as { code?: unknown } | null)?.code === 128 && argv.includes('--untracked')) {
        return run(argv.flatMap((a) => (a === '--untracked' ? ['--no-index', '--exclude-standard'] : [a])));
      }
      // Exit 1 means no matches for both tools.
      if (err && (err as { code?: unknown }).code !== 1) return reject(new Error('Search failed.'));
      resolve(parseHits(stdout, q));
    });
    run(args);
  });
}
