/**
 * Puts the open project online on the owner's own Railway account, through Railway's command line tool and its sign-in.
 *
 * What is uploaded is a copy made here, for two reasons: secrets and installed packages never leave the Mac, and the
 * Railway link belongs to the copy, so a project the owner already linked to something live is never deployed over.
 * Nothing here deletes anything on Railway.
 */
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { agentEnv } from '../agent-hub/runtimes/env.js';
import { searchDirs } from '../agent-hub/runtimes/probe.js';
import type { RailwayDomain, RailwaySite, RailwayStatus } from '../shared/tools.js';

export type RailwayRun = (cmd: string, args: readonly string[], opts: { readonly cwd: string; readonly stdin?: string; readonly env?: Record<string, string>; readonly timeout?: number; readonly browser?: boolean }) => Promise<string>;

const APP = 'app';
const DATABASE = 'Postgres';
const PRIVATE = /(^|\/)(node_modules|\.git|\.next|\.data|\.skimpcode)(\/|$)|(^|\/)\.env(?!\.example$)[^/]*$|\.(pem|key|p12)$/;
/** Set for the copy on Railway by this file, or meant only for this Mac. */
const OWN = /^(DATABASE_URL|SERVICE_DATABASE_URL|SESSION_SECRET|PORT|NODE_ENV|HOSTNAME|ALLOW_DEV_AUTH|DEV_.+|PG.+|POSTGRES.*|DB_.+|RAILWAY_.+)$/;
const DATABASE_PACKAGES = ['pg', 'postgres', 'drizzle-orm', '@prisma/client', 'knex', 'typeorm', 'sequelize', 'kysely'];

/** Applies the schema and makes the user the app runs as, which row-level security applies to. Railway's own user bypasses it. */
const PREPARE = `
import postgres from 'postgres';
import { spawnSync } from 'node:child_process';
import { ensureAppRuntimeRole } from './scripts/local-db.mjs';
const url = process.env.SERVICE_DATABASE_URL;
for (let left = 30; ; left -= 1) {
  const sql = postgres(url, { max: 1, connect_timeout: 5, onnotice() {} });
  try { await sql\`select 1\`; await sql.end(); break; } catch (error) { await sql.end({ timeout: 1 }).catch(() => {}); if (!left) throw error; await new Promise((r) => setTimeout(r, 3000)); }
}
const { status } = spawnSync(process.execPath, ['scripts/migrate.mjs'], { stdio: 'inherit' });
if (status) process.exit(status);
const sql = postgres(url, { max: 1, onnotice() {} });
await ensureAppRuntimeRole(sql, process.cwd(), process.env.APP_RUNTIME_PASSWORD);
await sql.end();
`;

const env = (extra: Record<string, string> = {}) => ({ ...agentEnv(process.env, { extraPath: [...searchDirs(), dirname(process.execPath)] }), ...extra });

const realRun: RailwayRun = (cmd, args, { cwd, stdin, env: extra, timeout = 180_000, browser }) => new Promise((done, fail) => {
  const vars: NodeJS.ProcessEnv = env(extra);
  // With CI set, Railway will not open a browser to sign in.
  if (browser) delete vars.CI;
  const child = execFile(cmd, [...args], { cwd, timeout, maxBuffer: 16 * 1024 * 1024, env: vars }, (error, out, err) => {
    // The command itself is left out: only what the tool said is shown.
    if (error) fail(new Error((err.trim() || out.trim()).replace(/\u001b\[[\d;]*m/g, '').split('\n').slice(-6).join('\n').slice(0, 800) || 'Railway did not answer in time.'));
    else done(out);
  });
  child.stdin?.end(stdin ?? '');
});

interface Kept { projectId?: string; name?: string; url?: string; logsUrl?: string; deploymentId?: string; database?: boolean; app?: boolean; prepared?: boolean; at?: number }

export function createRailway({ dir, run = realRun, bin }: { readonly dir: string; readonly run?: RailwayRun; readonly bin?: () => string | null }) {
  const tools = join(dir, 'tool');
  const tool = bin ?? (() => [join(tools, 'node_modules/.bin'), join(homedir(), '.railway/bin'), ...searchDirs()].map((d) => join(d, 'railway')).find((p) => existsSync(p)) ?? null);
  const placeOf = (root: string) => join(dir, createHash('sha256').update(root).digest('hex').slice(0, 16));
  const read = (root: string): Kept => { try { return JSON.parse(readFileSync(join(placeOf(root), 'site.json'), 'utf8')) as Kept; } catch { return {}; } };
  const keep = (root: string, kept: Kept) => { mkdirSync(placeOf(root), { recursive: true }); writeFileSync(join(placeOf(root), 'site.json'), JSON.stringify(kept)); };
  const busy = new Map<string, string>();
  const railway = (cwd: string, args: readonly string[], more: { stdin?: string; timeout?: number; browser?: boolean } = {}) => {
    const cmd = tool();
    if (!cmd) throw new Error('Railway’s tool is not installed.');
    mkdirSync(cwd, { recursive: true });
    return run(cmd, args, { cwd, ...more });
  };

  /** The values of a project's own .env files. They stay in this process except for the ones the owner ticks. */
  const settings = (root: string): Map<string, string> => {
    const found = new Map<string, string>();
    for (const file of ['.env', '.env.local', '.env.production']) {
      if (!existsSync(join(root, file))) continue;
      for (const [, key, raw] of readFileSync(join(root, file), 'utf8').matchAll(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/gm)) {
        const value = raw!.trim().replace(/^(['"])(.*)\1$/, '$2');
        if (value && !OWN.test(key!)) found.set(key!, value);
      }
    }
    return found;
  };
  const needsDatabase = (root: string): boolean => {
    try {
      const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
      return DATABASE_PACKAGES.some((name) => pkg.dependencies?.[name]);
    } catch { return existsSync(join(root, 'requirements.txt')) && /psycopg|asyncpg|sqlalchemy/i.test(readFileSync(join(root, 'requirements.txt'), 'utf8')); }
  };

  /** The files git would commit, less anything private. A folder that is not a repository still has its .gitignore read. */
  const copy = async (root: string, into: string): Promise<void> => {
    const git = existsSync(join(root, '.git')) ? [] : [`--git-dir=${join(placeOf(root), 'scan.git')}`, `--work-tree=${root}`];
    const exec = promisify(execFile);
    if (git.length) await exec('git', ['init', '-q', '--bare', join(placeOf(root), 'scan.git')], { env: env() });
    const { stdout } = await exec('git', [...git, 'ls-files', '-coz', '--exclude-standard'], { cwd: root, maxBuffer: 64 * 1024 * 1024, env: env() });
    rmSync(into, { recursive: true, force: true });
    mkdirSync(into, { recursive: true });
    for (const file of new Set(stdout.split('\0'))) {
      if (!file || PRIVATE.test(file) || !lstatSync(join(root, file), { throwIfNoEntry: false })?.isFile()) continue;
      mkdirSync(dirname(join(into, file)), { recursive: true });
      copyFileSync(join(root, file), join(into, file));
    }
    if (!readdirSync(into).length) throw new Error('There are no files to put online in this project.');
  };

  const site = async (root: string): Promise<RailwaySite | null> => {
    const kept = read(root);
    if (!kept.projectId) return null;
    const base = { projectId: kept.projectId, name: kept.name ?? basename(root), url: kept.url, at: kept.at };
    if (!kept.deploymentId) return { ...base, state: 'stopped' };
    const cwd = join(placeOf(root), 'copy');
    const list = await railway(cwd, ['deployment', 'list', '--project', kept.projectId, '--service', APP, '--environment', 'production', '--limit', '5', '--json']);
    const status = (JSON.parse(list) as { id: string; status: string }[]).find((d) => d.id === kept.deploymentId)?.status ?? '';
    if (['SUCCESS', 'SLEEPING'].includes(status)) return { ...base, state: 'live' };
    if (!['FAILED', 'CRASHED'].includes(status)) return { ...base, state: ['REMOVED', 'SKIPPED'].includes(status) ? 'stopped' : 'building' };
    const log = await railway(cwd, ['logs', kept.deploymentId, status === 'FAILED' ? '--build' : '--deployment', '--project', kept.projectId, '--service', APP, '--environment', 'production', '--lines', '80']).catch(() => '');
    return { ...base, state: 'failed', log: log.replace(/\u001b\[[\d;]*m/g, '').slice(-6000) };
  };

  /** The arguments that name this project's app on Railway. */
  const app = (kept: Kept) => ['--service', APP, '--environment', 'production', '--project', kept.projectId!];
  const domains = async (root: string): Promise<RailwayDomain[]> => {
    const kept = read(root);
    if (!kept.app) return [];
    const cwd = join(placeOf(root), 'copy');
    const { domains: all } = JSON.parse(await railway(cwd, ['domain', 'list', ...app(kept), '--json'])) as { domains: { domain: string; type: string }[] };
    return Promise.all(all.map(async ({ domain, type }): Promise<RailwayDomain> => {
      if (type !== 'custom') return { domain, own: false, ready: true, records: [] };
      const { domain: more } = JSON.parse(await railway(cwd, ['domain', 'status', domain, ...app(kept), '--json'])) as { domain: { dnsRecords?: { recordType: string; name: string; fqdn: string; requiredValue: string; currentValue: string }[]; verification?: { verified: boolean; dnsHost?: string; token?: string } } };
      const records = (more.dnsRecords ?? []).map((d) => ({ type: d.recordType.replace(/^DNS_RECORD_TYPE_/, ''), name: d.name || '@', value: d.requiredValue, done: d.currentValue.replace(/\.$/, '') === d.requiredValue.replace(/\.$/, '') }));
      const { verified = true, dnsHost, token } = more.verification ?? {};
      if (dnsHost && token) records.push({ type: 'TXT', name: dnsHost, value: token, done: verified });
      return { domain, own: true, ready: verified && records.every((d) => d.done), records };
    }));
  };

  return {
    domains,
    async addDomain(root: string, wanted: string): Promise<RailwayDomain[]> {
      const domain = wanted.trim().toLowerCase();
      if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(domain)) throw new Error('Enter a domain like www.yourshop.com.');
      const kept = read(root);
      if (!kept.app) throw new Error('Put the project online first.');
      await railway(join(placeOf(root), 'copy'), ['domain', domain, ...app(kept), '--json']);
      return domains(root);
    },
    async logs(root: string): Promise<string> {
      const kept = read(root);
      if (!kept.deploymentId) return '';
      const out = await railway(join(placeOf(root), 'copy'), ['logs', kept.deploymentId, '--deployment', ...app(kept), '--lines', '300'], { timeout: 20_000 });
      return out.replace(/\u001b\[[\d;]*m/g, '').trim().slice(-60_000);
    },
    async status(root: string): Promise<RailwayStatus> {
      const needs = { database: needsDatabase(root), settings: [...settings(root).keys()].sort() };
      const doing = busy.get(root) ?? null;
      if (!tool()) return { installed: false, workspaces: null, needs, site: null, doing };
      const who = await railway(dir, ['whoami', '--json'], { timeout: 20_000 }).then((out) => JSON.parse(out) as { workspaces?: { id: string; name: string }[] }, () => null);
      if (!who) return { installed: true, workspaces: null, needs, site: null, doing };
      const workspaces = (who.workspaces ?? []).map(({ id, name }) => ({ id, name }));
      return doing ? { installed: true, workspaces, needs, site: null, doing } : { installed: true, workspaces, needs, site: await site(root), doing };
    },
    async install(): Promise<void> {
      mkdirSync(tools, { recursive: true });
      await run('npm', ['install', '--prefix', tools, '--no-audit', '--no-fund', '@railway/cli'], { cwd: tools, timeout: 300_000 });
    },
    /** Railway's own page in the browser. */
    async login(): Promise<void> { await railway(dir, ['login'], { timeout: 300_000, browser: true }); },

    async deploy(root: string, want: { readonly workspace: string; readonly name: string; readonly database: boolean; readonly settings: readonly string[] }): Promise<RailwaySite> {
      if (busy.has(root)) throw new Error('This project is already going online.');
      // An app with row-level security: its database is prepared from here, with the packages it is developed with.
      const restricted = want.database && ['scripts/local-db.mjs', 'scripts/migrate.mjs'].every((f) => existsSync(join(root, f)));
      if (restricted && !read(root).prepared && !existsSync(join(root, 'node_modules/postgres'))) throw new Error('Press Run project once first, so this app’s packages are installed.');
      const say = (what: string) => busy.set(root, what);
      say('Copying your project');
      try {
        const cwd = join(placeOf(root), 'copy');
        mkdirSync(placeOf(root), { recursive: true });
        await copy(root, cwd);
        const kept = read(root);
        // Kept after every step, so trying again after a failure never makes a second one of anything.
        const step = (made: Kept) => keep(root, Object.assign(kept, made));
        if (!kept.projectId) {
          say('Making a Railway project');
          const { id, name } = JSON.parse(await railway(cwd, ['init', '--name', want.name, '--workspace', want.workspace, '--json'])) as { id: string; name: string };
          step({ projectId: id, name });
        }
        const on = ['--project', kept.projectId!, '--environment', 'production'];
        const set = (key: string, value: string) => railway(cwd, ['variable', 'set', key, '--stdin', '--skip-deploys', '--service', APP, ...on], { stdin: value });
        if (want.database && !kept.database) {
          say('Adding a Postgres database');
          await railway(cwd, ['add', '--database', 'postgres', '--json']);
          step({ database: true });
        }
        if (!kept.app) {
          say('Adding your app');
          await railway(cwd, ['add', '--service', APP, '--json']);
          step({ app: true });
        }
        if (!kept.url) {
          say('Getting a web address');
          const out = await railway(cwd, ['domain', '--service', APP, ...on, '--json']);
          const url = /https:\/\/[\w.-]+/.exec(out)?.[0];
          if (!url) throw new Error('Railway gave no web address.');
          step({ url });
        }
        if (!kept.prepared) {
          const example = existsSync(join(root, '.env.example')) ? readFileSync(join(root, '.env.example'), 'utf8') : '';
          if (/^SESSION_SECRET=/m.test(example)) await set('SESSION_SECRET', randomBytes(32).toString('hex'));
          if (/^#?\s*NEXT_PUBLIC_APP_URL=/m.test(example)) await set('NEXT_PUBLIC_APP_URL', kept.url!);
          if (kept.database) {
            if (restricted) {
              say('Preparing the database');
              const password = randomBytes(24).toString('hex');
              const { DATABASE_PUBLIC_URL: owner } = JSON.parse(await railway(cwd, ['variable', 'list', '--service', DATABASE, ...on, '--json'])) as { DATABASE_PUBLIC_URL?: string };
              if (!owner) throw new Error('Railway’s database has no public address yet. Try again in a minute.');
              await run(process.execPath, ['--input-type=module', '-e', PREPARE], { cwd: root, env: { ELECTRON_RUN_AS_NODE: '1', SERVICE_DATABASE_URL: owner, APP_RUNTIME_PASSWORD: password }, timeout: 300_000 });
              await set('SERVICE_DATABASE_URL', `\${{${DATABASE}.DATABASE_URL}}`);
              await set('DATABASE_URL', `postgresql://app_runtime:${password}@\${{${DATABASE}.RAILWAY_PRIVATE_DOMAIN}}:5432/\${{${DATABASE}.PGDATABASE}}`);
            } else await set('DATABASE_URL', `\${{${DATABASE}.DATABASE_URL}}`);
          }
          step({ prepared: true });
        }
        const values = settings(root);
        for (const key of want.settings) if (values.has(key)) await set(key, values.get(key)!);
        say('Uploading');
        const up = JSON.parse(await railway(cwd, ['up', '--detach', '--json', '--service', APP, ...on], { timeout: 600_000 })) as { deploymentId: string; logsUrl?: string };
        step({ deploymentId: up.deploymentId, logsUrl: up.logsUrl, at: Date.now() });
        return { projectId: kept.projectId!, name: kept.name ?? want.name, url: kept.url, at: kept.at, state: 'building' };
      } finally { busy.delete(root); }
    },
  };
}
