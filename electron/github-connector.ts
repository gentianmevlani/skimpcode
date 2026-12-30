/**
 * GitHub connector for opening workspaces: who is signed in, the repositories they can reach, and
 * cloning one. The token comes from a Keychain-encrypted key saved in Settings, else the GitHub CLI's
 * own sign-in (`gh auth token`), else GITHUB_TOKEN when env keys are allowed. It never reaches the
 * renderer and is not written into the clone's git config.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { githubContributions, type Contributions } from '../shared/contributions.js';

const run = promisify(execFile);
const GH_BINS = ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', 'gh'];
const FULL_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;

export type GithubTokenSource = 'stored' | 'gh-cli' | 'env' | 'none';

export interface GithubRepo {
  readonly fullName: string;
  readonly name: string;
  readonly owner: string;
  readonly private: boolean;
  readonly fork: boolean;
  readonly archived: boolean;
  readonly description: string;
  readonly defaultBranch: string;
  readonly pushedAt: string | null;
}

export interface GithubStatus {
  readonly connected: boolean;
  readonly source: GithubTokenSource;
  readonly login?: string;
  readonly name?: string;
  readonly reason?: string;
  /** The last year's daily totals, as on their GitHub profile. Missing when GitHub would not say. */
  readonly contributions?: Contributions;
}

export function createGithubConnector(opts: {
  /** The saved (or env) token, as the desktop services read every other key. */
  readonly readToken: () => { readonly key: string | null; readonly source: 'stored' | 'env' | 'none' };
  /** Disposable test state must not pick up the owner's GitHub CLI sign-in. */
  readonly allowGhCli: boolean;
}) {
  let ghCache: { at: number; token: string | null } | null = null;
  let repoCache: { at: number; key: string; repos: readonly GithubRepo[] } | null = null;

  const ghCliToken = async (): Promise<string | null> => {
    if (!opts.allowGhCli) return null;
    if (ghCache && Date.now() - ghCache.at < 60_000) return ghCache.token;
    let token: string | null = null;
    for (const bin of GH_BINS) {
      try {
        const { stdout } = await run(bin, ['auth', 'token', '--hostname', 'github.com'], { timeout: 5_000 });
        const t = stdout.trim();
        if (/^[A-Za-z0-9_]{20,255}$/.test(t)) {
          token = t;
          break;
        }
      } catch {
        /* not installed here, or not signed in */
      }
    }
    ghCache = { at: Date.now(), token };
    return token;
  };

  const token = async (): Promise<{ key: string | null; source: GithubTokenSource }> => {
    const saved = opts.readToken();
    if (saved.source === 'stored' && saved.key) return { key: saved.key, source: 'stored' };
    const gh = await ghCliToken();
    if (gh) return { key: gh, source: 'gh-cli' };
    return saved.key ? { key: saved.key, source: 'env' } : { key: null, source: 'none' };
  };

  const api = async <T>(path: string, key: string): Promise<T> => {
    const res = await fetch(`https://api.github.com${path}`, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'ISLX-Desktop' },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 401) throw new Error('GitHub rejected the token. Sign in again or save a new token.');
    if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
    return (await res.json()) as T;
  };

  const contributions = async (key: string): Promise<Contributions | undefined> => {
    const res = await fetch('https://api.github.com/graphql', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'User-Agent': 'ISLX-Desktop' },
      body: JSON.stringify({ query: '{viewer{contributionsCollection{contributionCalendar{weeks{contributionDays{date contributionCount}}}}}}' }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return undefined;
    const answer = (await res.json()) as { data?: { viewer?: { contributionsCollection?: { contributionCalendar?: unknown } } } };
    return githubContributions(answer.data?.viewer?.contributionsCollection?.contributionCalendar);
  };

  const status = async (force = false): Promise<GithubStatus> => {
    if (force) ghCache = null;
    const t = await token();
    if (!t.key) return { connected: false, source: 'none' };
    try {
      const [me, year] = await Promise.all([api<{ login?: string; name?: string | null }>('/user', t.key), contributions(t.key).catch(() => undefined)]);
      return { connected: true, source: t.source, login: String(me.login ?? ''), name: me.name ? String(me.name) : undefined, ...(year && { contributions: year }) };
    } catch (err) {
      return { connected: false, source: t.source, reason: err instanceof Error ? err.message : String(err) };
    }
  };

  // ponytail: first 300 repositories by last push; add server-side search if someone has more and misses one.
  const repos = async (force = false): Promise<{ ok: true; repos: readonly GithubRepo[] } | { ok: false; reason: string }> => {
    const t = await token();
    if (!t.key) return { ok: false, reason: 'Connect GitHub first.' };
    if (!force && repoCache && repoCache.key === t.source && Date.now() - repoCache.at < 120_000) return { ok: true, repos: repoCache.repos };
    try {
      const out: GithubRepo[] = [];
      for (let page = 1; page <= 3; page += 1) {
        const rows = await api<Array<Record<string, unknown>>>(`/user/repos?per_page=100&page=${page}&sort=pushed&affiliation=owner,collaborator,organization_member`, t.key);
        for (const r of rows) {
          const fullName = String(r.full_name ?? '');
          if (!FULL_NAME.test(fullName)) continue;
          out.push({
            fullName,
            name: String(r.name ?? fullName.split('/')[1]),
            owner: fullName.split('/')[0]!,
            private: r.private === true,
            fork: r.fork === true,
            archived: r.archived === true,
            description: String(r.description ?? '').slice(0, 200),
            defaultBranch: String(r.default_branch ?? 'main'),
            pushedAt: typeof r.pushed_at === 'string' ? r.pushed_at : null,
          });
        }
        if (rows.length < 100) break;
      }
      repoCache = { at: Date.now(), key: t.source, repos: out };
      return { ok: true, repos: out };
    } catch (err) {
      return { ok: false, reason: err instanceof Error ? err.message : String(err) };
    }
  };

  /** Clones `owner/repo` into `parent/<repo>`; an existing clone there is reused. */
  const clone = async (rawFullName: unknown, parent: string): Promise<{ ok: true; root: string; existed: boolean } | { ok: false; reason: string }> => {
    const fullName = typeof rawFullName === 'string' ? rawFullName.trim() : '';
    if (!FULL_NAME.test(fullName)) return { ok: false, reason: 'That is not a GitHub repository name.' };
    const dest = join(parent, fullName.split('/')[1]!);
    if (existsSync(dest)) {
      return existsSync(join(dest, '.git')) ? { ok: true, root: dest, existed: true } : { ok: false, reason: `${dest} already exists and is not a Git repository.` };
    }
    const t = await token();
    // Per-command auth header: git keeps nothing of the token in the new repository's config.
    const auth = t.key ? ['-c', `http.https://github.com/.extraheader=AUTHORIZATION: basic ${Buffer.from(`x-access-token:${t.key}`).toString('base64')}`] : [];
    try {
      await run('git', [...auth, 'clone', '--quiet', '--', `https://github.com/${fullName}.git`, dest], {
        timeout: 15 * 60_000,
        maxBuffer: 8 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      });
      return { ok: true, root: dest, existed: false };
    } catch (err) {
      const msg = (err as { stderr?: string }).stderr?.trim() || (err instanceof Error ? err.message : String(err));
      return { ok: false, reason: `Clone failed: ${msg.split('\n').slice(-2).join(' ').replace(/AUTHORIZATION: basic \S+/g, 'AUTHORIZATION: ***')}` };
    }
  };

  return { status, repos, clone, token };
}
