import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, expect, it } from 'vitest';
import { createRailway, type RailwayRun } from '../electron/railway-deploy';

let dir: string; let root: string;
let calls: { args: string[]; cwd: string; stdin?: string; env?: Record<string, string> }[];
let answers: Record<string, string | Error>;
const run: RailwayRun = async (cmd, args, opts) => {
  calls.push({ args: [cmd, ...args], cwd: opts.cwd, stdin: opts.stdin, env: opts.env });
  const key = Object.keys(answers).find((k) => [cmd, ...args].join(' ').includes(k));
  const a = key ? answers[key]! : '{}';
  if (a instanceof Error) throw a;
  return a;
};
const railway = () => createRailway({ dir: join(dir, 'state'), run, bin: () => 'railway' });
const file = (name: string, text = '') => { mkdirSync(join(root, name, '..'), { recursive: true }); writeFileSync(join(root, name), text); };
const said = () => calls.map((c) => c.args.join(' '));
const go = { workspace: 'w1', name: 'shop', database: true, settings: [] as string[] };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'railway-')); root = join(dir, 'shop'); mkdirSync(root); calls = [];
  answers = {
    whoami: '{"name":null,"email":"a@b.c","workspaces":[{"id":"w1","name":"Ana"}]}', 'init ': '{"id":"p1","name":"shop"}',
    'domain ': '{"domain":"https://shop-production.up.railway.app"}', 'up ': '{"deploymentId":"d1","logsUrl":"https://railway.com/x"}',
    'deployment list': '[{"id":"d1","status":"SUCCESS"}]', 'variable list': '{"DATABASE_PUBLIC_URL":"postgresql://postgres:pw@h:1/railway"}',
  };
  file('package.json', '{"dependencies":{"pg":"8"}}'); file('index.js', 'serve()'); file('.gitignore', 'node_modules\n.env.local\n');
  file('.env.local', 'STRIPE_KEY=sk_secret\nDATABASE_URL=postgres://localhost/x\n'); file('.env', 'TOKEN=t_secret\n'); file('node_modules/pg/index.js'); file('key.pem', 'k');
});

it('says what a project needs, by name only', async () => {
  const s = await railway().status(root);
  expect(s).toMatchObject({ installed: true, workspaces: [{ id: 'w1', name: 'Ana' }], needs: { database: true, settings: ['STRIPE_KEY', 'TOKEN'] }, site: null });
  expect(JSON.stringify(s)).not.toMatch(/secret/);
});

it('uploads a copy without secrets or installed packages, and leaves the project alone', async () => {
  await railway().deploy(root, go);
  const up = calls.find((c) => c.args[1] === 'up')!;
  expect(up.cwd.startsWith(join(dir, 'state'))).toBe(true);
  expect(readFileSync(join(up.cwd, 'index.js'), 'utf8')).toBe('serve()');
  for (const f of ['.env', '.env.local', 'node_modules', 'key.pem']) expect(existsSync(join(up.cwd, f)), f).toBe(false);
  // Every command runs from the copy, so a project already linked to something live is never touched.
  expect(calls.filter((c) => c.args[0] === 'railway' && c.args[1] !== 'whoami').every((c) => c.cwd === up.cwd)).toBe(true);
});

it('makes the project, database, app and address once, then only uploads', async () => {
  const r = railway();
  const site = await r.deploy(root, go);
  expect(site).toMatchObject({ projectId: 'p1', url: 'https://shop-production.up.railway.app' });
  const first = said();
  expect(first.findIndex((s) => s.includes('add --database postgres'))).toBeLessThan(first.findIndex((s) => s.includes(' up ')));
  calls = [];
  await r.deploy(root, go);
  expect(said().filter((s) => / (init|add|domain) /.test(s))).toEqual([]);
  expect(said().some((s) => s.includes('up --detach'))).toBe(true);
});

it('picks up where a failed deploy stopped, without making things twice', async () => {
  answers['domain '] = new Error('timed out');
  const r = railway();
  await expect(r.deploy(root, go)).rejects.toThrow('timed out');
  answers['domain '] = '{"domain":"https://shop-production.up.railway.app"}'; calls = [];
  await r.deploy(root, go);
  expect(said().filter((s) => / (init|add) /.test(s))).toEqual([]);
});

it('sends only the settings that were ticked, and never on the command line', async () => {
  await railway().deploy(root, { ...go, settings: ['STRIPE_KEY'] });
  expect(calls.find((c) => c.args.includes('STRIPE_KEY'))!.stdin).toBe('sk_secret');
  expect(said().join('\n')).not.toMatch(/secret/);
  expect(calls.some((c) => c.stdin === 't_secret')).toBe(false);
});

it('gives an app with row-level security its restricted database user before it goes up', async () => {
  file('scripts/local-db.mjs'); file('scripts/migrate.mjs'); file('.env.example', 'SESSION_SECRET=""\n');
  // Nothing is made on Railway when the app cannot prepare its database yet.
  await expect(railway().deploy(root, go)).rejects.toThrow(/Run project once/);
  expect(calls).toEqual([]);
  file('node_modules/postgres/package.json');
  await railway().deploy(root, go);
  const prepared = calls.findIndex((c) => c.cwd === root);
  expect(calls[prepared]!.args[0]).toBe(process.execPath);
  expect(calls[prepared]!.env!.ELECTRON_RUN_AS_NODE).toBe('1');
  expect(calls[prepared]!.env!.SERVICE_DATABASE_URL).toContain('postgres:pw@');
  expect(prepared).toBeLessThan(calls.findIndex((c) => c.args[1] === 'up'));
  const url = calls.find((c) => c.args.includes('DATABASE_URL') && c.stdin)!;
  expect(url.stdin).toMatch(/^postgresql:\/\/app_runtime:[a-f0-9]{48}@\$\{\{Postgres\.RAILWAY_PRIVATE_DOMAIN\}\}/);
  expect(calls.find((c) => c.args.includes('SESSION_SECRET'))!.stdin!.length).toBeGreaterThanOrEqual(32);
  expect(said().join('\n')).not.toContain(url.stdin!.split(':')[2]!.split('@')[0]!);
});

it('reports a failed build with its log', async () => {
  const r = railway();
  await r.deploy(root, go);
  answers['deployment list'] = '[{"id":"d1","status":"FAILED"}]'; answers['logs '] = 'npm ERR! missing script: start';
  expect(await r.status(root)).toMatchObject({ site: { state: 'failed', log: expect.stringContaining('missing script') } });
});

it('says so when the Railway tool or a sign-in is missing', async () => {
  expect(await createRailway({ dir, run, bin: () => null }).status(root)).toMatchObject({ installed: false });
  answers.whoami = new Error('Unauthorized. Please login');
  expect(await railway().status(root)).toMatchObject({ installed: true, workspaces: null });
});

it('adds the owner’s domain and says what to enter where it was bought', async () => {
  const r = railway();
  await expect(r.addDomain(root, 'shop.com')).rejects.toThrow(/online first/);
  await r.deploy(root, go);
  for (const bad of ['-rf.com', 'shop', 'https://shop.com', 'a b.com', '--help.com']) await expect(r.addDomain(root, bad), bad).rejects.toThrow(/domain/);
  calls = [];
  answers = {
    'domain list': '{"domains":[{"domain":"shop-production.up.railway.app","type":"service","syncStatus":"ACTIVE"},{"domain":"www.shop.com","type":"custom","syncStatus":"CREATING"}]}',
    'domain status': '{"domain":{"domain":"www.shop.com","type":"custom","dnsRecords":[{"recordType":"CNAME","name":"www","fqdn":"www.shop.com","requiredValue":"x1.up.railway.app","currentValue":"","status":"REQUIRES_UPDATE"}],"verification":{"verified":false,"dnsHost":"_railway-verify.www","token":"railway-verify=abc"}}}',
  };
  expect(await r.addDomain(root, ' WWW.Shop.com ')).toEqual([
    { domain: 'shop-production.up.railway.app', own: false, ready: true, records: [] },
    { domain: 'www.shop.com', own: true, ready: false, records: [{ type: 'CNAME', name: 'www', value: 'x1.up.railway.app', done: false }, { type: 'TXT', name: '_railway-verify.www', value: 'railway-verify=abc', done: false }] },
  ]);
  expect(said()[0]).toContain('domain www.shop.com --service app');
  expect(said().join()).not.toMatch(/delete/);
});

it('reads the running app’s log', async () => {
  const r = railway();
  expect(await r.logs(root)).toBe('');
  await r.deploy(root, go);
  answers['logs '] = '\u001b[32mready\u001b[0m on 3000\n';
  expect(await r.logs(root)).toBe('ready on 3000');
  expect(said().at(-1)).toContain('logs d1 --deployment');
});
