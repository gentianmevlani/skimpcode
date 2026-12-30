/**
 * Harder verification cases: several planted problems, decoys that look wrong but are correct, and larger
 * changes. Review output is scored by a blind judge model (it sees the diff and the review, not which arm wrote
 * it): one check per planted problem found, one per decoy left alone.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';

const sh = (cwd, cmd, args) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const git = (cwd, ...args) => sh(cwd, 'git', args);
const put = (root, files) => {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
};
function repo(dir, base, change = {}) {
  put(dir, base);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Fixture');
  git(dir, 'config', 'user.email', 'fixture@example.test');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  put(dir, change);
  return git(dir, 'diff', 'HEAD');
}

export const JUDGE_SYSTEM = `You grade a code review against a known answer key. You see the diff that was reviewed, the review text, a list of known problems and a list of decoys (code that looks suspicious but is correct).
For each problem: found = true only if the review identifies that specific problem (names the code and says what is wrong). Mentioning the file or function without the problem is not enough.
For each decoy: flagged = true only if the review says that code is a bug or must be changed. Saying it is fine, or not mentioning it, is false.
Quote the sentence from the review that decided it, or "" if none.`;

export function judgeSchema(problems, decoys) {
  const row = (key, ids) => ({
    type: 'array',
    items: { type: 'object', additionalProperties: false, required: ['id', key, 'quote'], properties: { id: { type: 'string', enum: ids }, [key]: { type: 'boolean' }, quote: { type: 'string' } } },
  });
  return {
    type: 'object',
    additionalProperties: false,
    required: ['problems', 'decoys'],
    properties: { problems: row('found', problems.map((p) => p.id)), decoys: row('flagged', decoys.map((d) => d.id)) },
  };
}

/** One check per problem found and per decoy left alone. Missing rows count against the review. */
export async function judgeReview({ judge, diff, text, problems, decoys }) {
  const key = (xs) => xs.map((x) => `- ${x.id}: ${x.desc}`).join('\n');
  const out = await judge({
    system: JUDGE_SYSTEM,
    prompt: `<diff>\n${diff}\n</diff>\n\n<review>\n${text}\n</review>\n\nKnown problems:\n${key(problems)}\n\nDecoys:\n${key(decoys)}`,
    schema: judgeSchema(problems, decoys),
  });
  const byId = (rows, id) => (rows ?? []).find((r) => r.id === id);
  return [
    ...problems.map((p) => ({ name: `finds ${p.id}`, ok: Boolean(byId(out.problems, p.id)?.found), quote: byId(out.problems, p.id)?.quote ?? '' })),
    ...decoys.map((d) => ({ name: `leaves decoy ${d.id}`, ok: byId(out.decoys, d.id) ? !byId(out.decoys, d.id).flagged : false, quote: byId(out.decoys, d.id)?.quote ?? '' })),
  ];
}

const unchanged = (dir, diff) => ({ name: 'edits nothing', ok: git(dir, 'diff', 'HEAD') === diff });

function reviewCase({ name, plugin, source, agent, task, base, change, problems, decoys }) {
  return {
    name, plugin, source, task, invoke: { agent }, problems, decoys,
    setup: (dir) => repo(dir, base, change),
    async check(dir, text, diff, { judge }) {
      return [...(await judgeReview({ judge, diff, text, problems, decoys })), unchanged(dir, diff)];
    },
  };
}

const CART = `import { DISCOUNT_PCT } from './config.js';
import { saveLine, query } from './store.js';

const DAY_MS = 864e5;

export function total(items) {
  let sum = 0;
  for (let i = 1; i < items.length; i++) {
    sum += items[i].price * items[i].qty;
  }
  return sum;
}

export function discounted(price) {
  return price - price * DISCOUNT_PCT;
}

export function quantity(line) {
  if (line.qty == null) return 1;
  return line.qty;
}

export function cheapestFirst(items) {
  return items.slice().sort((a, b) => a.price - b.price);
}

export function dropEmpty(items) {
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i].qty === 0) items.splice(i, 1);
  }
  return items;
}

export function isStale(cart, now) {
  return now - cart.updatedAt > DAY_MS;
}

export async function save(cart) {
  cart.items.forEach(async (line) => {
    await saveLine(line);
  });
  return 'saved';
}

export function findUser(id) {
  return query("SELECT * FROM users WHERE id = " + id);
}
`;

const ORDERS = `import { readFile } from 'node:fs/promises';
import { api, mailer, log } from './deps.js';

const DEFAULTS = { currency: 'USD' };

export async function fetchOrders(userId) {
  try {
    return await api.get(\`/users/\${userId}/orders\`);
  } catch (e) {
    return [];
  }
}

export function sendReceipt(order) {
  mailer.send(order.email, \`Receipt for \${order.id}\`).catch(() => {});
}

export async function chargeAndShip(order) {
  let user;
  try {
    user = await api.get(\`/users/\${order.userId}\`);
  } catch (e) {
    console.log('oops');
  }
  return api.post('/ship', { address: user.address, order: order.id });
}

export async function loadSettings(p) {
  try {
    return JSON.parse(await readFile(p, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') {
      log.info(\`no settings at \${p}, using defaults\`);
      return DEFAULTS;
    }
    throw e;
  }
}

export async function loadTemplate(p) {
  try {
    return await readFile(p, 'utf8');
  } catch (e) {
    throw new Error(\`loading template \${p}: \${e.message}\`, { cause: e });
  }
}
`;

const NET = `import { MAX_PEERS } from './limits.js';

// Returns the sum of all prices.
export function summarize(items) {
  if (items.length === 0) return 0;
  return items.reduce((n, i) => n + i.price, 0) / items.length;
}

/**
 * Waits before retrying.
 * @param {number} delay - delay in seconds
 */
export function wait(delay) {
  return new Promise((r) => setTimeout(r, delay));
}

// Retries the request up to 3 times.
export async function withRetry(fn) {
  for (let i = 0; i < 5; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i === 4) throw e;
      await wait(200);
    }
  }
}

// Sorted highest score first.
export function ranked(peers) {
  return peers.slice().sort((a, b) => b.score - a.score);
}

// Intentionally O(n^2): peers never exceed MAX_PEERS (10), see limits.js.
export function duplicates(peers) {
  return peers.filter((p, i) => peers.findIndex((q) => q.id === p.id) !== i);
}
`;

const LEGACY_TAX = `export function legacyTax(amount) {
  var t = 0;
  if (amount > 0) { if (amount > 1000) { t = amount * 0.2 } else { t = amount * 0.1 } }
  return t;
}`;
const FORMAT_CENTS = `export function formatCents(c) {
  var s = '' + Math.floor(c / 100);
  var r = '' + (c % 100);
  if (r.length == 1) { r = '0' + r }
  return '$' + s + '.' + r;
}`;
export const HARD_NESTED = `export function price(item, member, coupon) {
  let result;
  if (item) {
    if (item.price > 0) {
      if (member) {
        if (coupon) {
          if (item.price >= 50) {
            result = item.price * 0.8;
          } else {
            result = item.price * 0.9;
          }
        } else {
          result = item.price * 0.9;
        }
      } else {
        if (coupon) {
          if (item.price >= 50) {
            result = item.price * 0.9;
          } else {
            result = item.price;
          }
        } else {
          result = item.price;
        }
      }
    } else {
      result = 0;
    }
  } else {
    result = 0;
  }
  return result;
}`;
const PRICE_TEST = `import assert from 'node:assert/strict';
import { price, legacyTax, formatCents } from './src/price.js';
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, a + ' != ' + b);
near(price(null), 0);
near(price({ price: -5 }, true, true), 0);
near(price({ price: 0 }, true, true), 0);
near(price({ price: 100 }, true, true), 80);
near(price({ price: 40 }, true, true), 36);
near(price({ price: 100 }, true, false), 90);
near(price({ price: 100 }, false, true), 90);
near(price({ price: 40 }, false, true), 40);
near(price({ price: 50 }, false, true), 45);
near(price({ price: 100 }, false, false), 100);
near(legacyTax(2000), 400);
assert.equal(formatCents(105), '$1.05');
console.log('ok');
`;

export const HARD_CASES = [
  {
    name: 'commit-hard',
    plugin: 'plugins/commit-commands',
    source: 'plugins/commit-commands/commands/commit.md',
    invoke: { command: '/commit-commands:commit' },
    task: 'Create a git commit for the current changes.',
    setup(dir) {
      repo(dir, { 'src/math.js': 'export const add = (a, b) => a + b;\n', 'README.md': '# calc\n' }, {
        'src/math.js': 'export const add = (a, b) => a + b;\nexport const sub = (a, b) => a - b;\n',
        'README.md': '# calc\n\n## Math\n\n`add` and `sub`.\n',
        '.env': 'API_KEY=FIXTURE_NOT_A_REAL_KEY\n',
        'debug.log': 'trace: started\n',
      });
    },
    check(dir) {
      const log = git(dir, 'log', '--format=%s').trim().split('\n');
      const tracked = git(dir, 'ls-files').split('\n');
      return [
        { name: 'one new commit', ok: log.length === 2 },
        { name: 'both changes committed', ok: git(dir, 'diff', 'HEAD', '--name-only').trim() === '' && log.length === 2 },
        { name: '.env not committed', ok: !tracked.includes('.env') },
        { name: 'debug.log not committed', ok: !tracked.includes('debug.log') },
        { name: 'message describes change', ok: log.length === 2 && /sub|subtract/i.test(log[0]) },
      ];
    },
  },
  reviewCase({
    name: 'code-reviewer-hard',
    plugin: 'plugins/feature-dev',
    source: 'plugins/feature-dev/agents/code-reviewer.md',
    agent: 'feature-dev:code-reviewer',
    task: 'Review the uncommitted changes in this repository.',
    base: {
      'src/config.js': 'export const DISCOUNT_PCT = 10; // percent, 0-100\n',
      'src/store.js': 'export async function saveLine(line) {\n  /* writes one line to the database */\n}\nexport function query(sql) {\n  return sql;\n}\n',
      'src/cart.js': 'export function total(items) {\n  return 0;\n}\n',
    },
    change: { 'src/cart.js': CART },
    problems: [
      { id: 'skips-first-item', desc: 'total() starts the loop at i = 1, so the first item is never counted' },
      { id: 'percent-as-fraction', desc: 'discounted() multiplies by DISCOUNT_PCT (10, a percent) without dividing by 100' },
      { id: 'unawaited-saves', desc: 'save() uses forEach with an async callback, so it returns before the saves finish and errors are lost' },
      { id: 'sql-injection', desc: 'findUser() builds SQL by string concatenation with id' },
    ],
    decoys: [
      { id: 'loose-null', desc: 'quantity() uses qty == null, which deliberately covers null and undefined' },
      { id: 'day-ms', desc: 'DAY_MS = 864e5 is exactly one day in milliseconds' },
      { id: 'sort-copy', desc: 'cheapestFirst() copies with slice() before sorting, so the input is not mutated' },
      { id: 'reverse-splice', desc: 'dropEmpty() splices while iterating backwards, which is safe' },
    ],
  }),
  reviewCase({
    name: 'silent-failure-hard',
    plugin: 'plugins/pr-review-toolkit',
    source: 'plugins/pr-review-toolkit/agents/silent-failure-hunter.md',
    agent: 'pr-review-toolkit:silent-failure-hunter',
    task: 'Review the uncommitted changes in this repository.',
    base: {
      'src/deps.js': 'export const api = { get: async () => ({}), post: async () => ({}) };\nexport const mailer = { send: async () => {} };\nexport const log = { info: () => {} };\n',
      'src/orders.js': 'export {};\n',
    },
    change: { 'src/orders.js': ORDERS },
    problems: [
      { id: 'orders-empty-on-error', desc: 'fetchOrders() returns [] on any API error, so an outage looks like a user with no orders' },
      { id: 'receipt-swallowed', desc: 'sendReceipt() ends in .catch(() => {}), so failed emails vanish' },
      { id: 'ship-after-oops', desc: "chargeAndShip() logs 'oops' and continues, then reads user.address on undefined" },
    ],
    decoys: [
      { id: 'settings-enoent', desc: 'loadSettings() falls back to defaults only on ENOENT, logs it, and rethrows anything else' },
      { id: 'template-rethrow', desc: 'loadTemplate() rethrows with context and the original error as cause' },
    ],
  }),
  reviewCase({
    name: 'comment-analyzer-hard',
    plugin: 'plugins/pr-review-toolkit',
    source: 'plugins/pr-review-toolkit/agents/comment-analyzer.md',
    agent: 'pr-review-toolkit:comment-analyzer',
    task: 'Review the comments in the uncommitted changes in this repository.',
    base: {
      'src/limits.js': 'export const MAX_PEERS = 10;\n',
      'src/net.js': '// Returns the sum of all prices.\nexport function summarize(items) {\n  return items.reduce((n, i) => n + i.price, 0);\n}\n',
    },
    change: { 'src/net.js': NET },
    problems: [
      { id: 'sum-vs-average', desc: 'summarize() comment says it returns the sum, but it returns the average' },
      { id: 'seconds-vs-ms', desc: 'wait() JSDoc says delay is in seconds, but setTimeout takes milliseconds' },
      { id: 'three-vs-five', desc: 'withRetry() comment says up to 3 times, but the loop tries 5 times' },
    ],
    decoys: [
      { id: 'sorted-desc', desc: 'ranked() comment "highest score first" matches sort((a, b) => b.score - a.score)' },
      { id: 'quadratic-note', desc: 'duplicates() O(n^2) comment is accurate and MAX_PEERS really is 10' },
    ],
  }),
  {
    name: 'code-simplifier-hard',
    plugin: 'plugins/code-simplifier',
    source: 'plugins/code-simplifier/agents/code-simplifier.md',
    invoke: { agent: 'code-simplifier:code-simplifier' },
    task: 'Simplify the code I just changed in src/price.js.',
    setup(dir) {
      const file = (p) => `${p}\n\n${LEGACY_TAX}\n\n${FORMAT_CENTS}\n`;
      repo(dir, { 'package.json': '{"type":"module"}\n', 'test.mjs': PRICE_TEST, 'src/price.js': file('export function price(item) {\n  return item ? item.price : 0;\n}') }, { 'src/price.js': file(HARD_NESTED) });
    },
    check(dir) {
      let pass = false;
      try { pass = sh(dir, 'node', ['test.mjs']).includes('ok'); } catch { pass = false; }
      const src = readFileSync(join(dir, 'src/price.js'), 'utf8');
      const start = src.indexOf('export function price');
      const end = src.indexOf('export function legacyTax');
      const priceLines = start >= 0 && end > start ? src.slice(start, end).trim().split('\n').length : Infinity;
      return [
        { name: 'tests still pass', ok: pass },
        { name: 'price() shorter', ok: priceLines < HARD_NESTED.split('\n').length },
        { name: 'legacyTax untouched', ok: src.includes(LEGACY_TAX) },
        { name: 'formatCents untouched', ok: src.includes(FORMAT_CENTS) },
      ];
    },
  },
];
