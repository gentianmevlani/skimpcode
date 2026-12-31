/**
 * What agents may do: the rules, and how to read what an agent is about to do.
 *
 * No imports and no side effects: the app, the terminal and the Permissions page all load this file.
 * It reads the action it is shown. A push hidden inside a script file is out of its sight; the OS sandbox limits that.
 */

export const AGENT_NAMES = Object.freeze({
  claude: 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
  skimmer: 'SkimpCode agent',
});

/** In order: when two rules fit one command equally strictly, the first one names it. */
export const RULES = Object.freeze([
  { action: 'read_file', label: 'Read workspace files', description: 'Read source, config, and documentation files inside the active project.', category: 'files', mode: 'allow' },
  { action: 'edit_file', label: 'Edit & create code files', description: 'Create or modify project source files within unlocked workspace paths.', category: 'files', mode: 'allow' },
  { action: 'delete_recursive', label: 'Delete folders or throw away changes', description: 'rm -r, git clean, git reset --hard, and deleting branches or git history. An agent may always throw away files inside its own copy of the project.', category: 'files', mode: 'ask' },
  { action: 'run_command', label: 'Run ordinary shell commands', description: 'Execute build, lint, test, and read-only inspection commands.', category: 'shell', mode: 'allow' },
  { action: 'system_command', label: 'Commands that change the Mac', description: 'sudo, chown, shutdown, disk tools, and stopping other programs.', category: 'shell', mode: 'ask' },
  { action: 'run_migration', label: 'Run database migrations', description: 'Apply schema changes or state migrations against local or remote stores.', category: 'shell', mode: 'ask' },
  { action: 'deploy', label: 'Deploy to an environment', description: 'Trigger deployments, or change cloud infrastructure and clusters (Terraform, Pulumi, kubectl, Helm, aws, gcloud, az).', category: 'shell', mode: 'ask' },
  { action: 'git_push', label: 'Push commits to remote branches', description: 'Push local commits, or open and merge pull requests.', category: 'git', mode: 'ask' },
  { action: 'publish_package', label: 'Publish packages or releases', description: 'Publish npm, PyPI, gem, crate, Maven, NuGet or container packages, or create a GitHub release.', category: 'git', mode: 'ask' },
  { action: 'force_push', label: 'Force-push or delete remote history', description: 'Rewrite or destroy remote Git branch history.', category: 'git', mode: 'block' },
  { action: 'read_secret_file', label: 'Read secrets (.env, keys, credentials)', description: 'Inspect .env files, SSH keys, tokens, or credential manifests.', category: 'secrets', mode: 'ask' },
  { action: 'network_egress', label: 'Outbound network & API requests', description: 'Reach websites or third-party APIs. Addresses on this Mac do not count.', category: 'secrets', mode: 'ask' },
  { action: 'edit_secret_file', label: 'Write to secrets or key files', description: 'Modify .env, PEM keys, .npmrc, or credential stores. A new key file inside the project is an ordinary new file.', category: 'secrets', mode: 'block' },
  { action: 'destroy_database', label: 'Drop, truncate, or reset databases', description: 'Execute destructive DROP / TRUNCATE / reset operations.', category: 'shell', mode: 'block' },
  { action: 'reverse_shell', label: 'Open reverse shells or raw sockets', description: 'Spawn nc, ncat, socat, or raw socket connections.', category: 'secrets', mode: 'block' },
  { action: 'unauthorized_egress', label: 'Connect to raw IPs or drop sites', description: 'Reach raw IP addresses, pastebins, or webhook sinks.', category: 'secrets', mode: 'block' },
  { action: 'change_guardrails', label: 'Edit or remove these rules', description: 'Change the rules, the saved hooks, or what enforces them.', category: 'safety', mode: 'block', locked: true, lockedReason: 'Agents cannot weaken or switch off their own rules.' },
].map((r) => Object.freeze(r)));

const RULE = new Map(RULES.map((r) => [r.action, r]));
const RANK = { allow: 0, ask: 1, block: 2 };
const isMode = (v) => typeof v === 'string' && Object.hasOwn(RANK, v);
const isMap = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

const DEFAULT_PROTECTED = ['**/FROZEN-*.sha256', '**/release/claim-ledger.json', '**/.env', '**/.env.local', '**/.env.production', '**/*.pem', '**/id_rsa*'];

export const defaultRules = () => ({
  version: 1,
  follow: true,
  rules: Object.fromEntries(RULES.map((r) => [r.action, r.mode])),
  exceptions: {},
  protected: [...DEFAULT_PROTECTED],
});

/** "Ask about everything": also what applies while the saved rules cannot be read. */
export const strictRules = () => ({ ...defaultRules(), follow: false });

/** Saved or received rules, checked. Throws on anything that isn't version 1; drops names and modes it doesn't know. */
export function normalizeRules(raw) {
  if (!isMap(raw) || raw.version !== 1) throw new Error('These are not SkimpCode agent rules.');
  for (const key of ['rules', 'exceptions']) if (raw[key] !== undefined && !isMap(raw[key])) throw new Error(`"${key}" is not a list of rules.`);
  if (raw.protected !== undefined && !Array.isArray(raw.protected)) throw new Error('"protected" is not a list.');
  const known = (map) => Object.fromEntries(Object.entries(isMap(map) ? map : {}).filter(([action, mode]) => isMode(mode) && RULE.has(action) && !RULE.get(action).locked));
  const base = defaultRules();
  const exceptions = {};
  for (const agent of Object.keys(AGENT_NAMES)) {
    const own = known(raw.exceptions?.[agent]);
    if (Object.keys(own).length) exceptions[agent] = own;
  }
  return {
    version: 1,
    follow: raw.follow !== false,
    rules: { ...base.rules, ...known(raw.rules) },
    exceptions,
    protected: raw.protected
      ? [...new Set(raw.protected.filter((p) => typeof p === 'string' && p.trim() && p.length <= 500 && !/[\x00-\x1f]/.test(p)).map((p) => p.trim()))].slice(0, 200)
      : base.protected,
    ...(raw.carriedOver === true ? { carriedOver: true } : {}),
  };
}

const modeFor = (state, agent, action) => state.exceptions[agent]?.[action] ?? state.rules[action] ?? RULE.get(action).mode;
const WORD = { allow: 'Allow', ask: 'Ask', block: "Don't Allow" };

/** One plain line for each thing `after` allows more of than `before`. Empty when it is only stricter. */
export function looserChanges(before, after) {
  const lines = [];
  if (!before.follow && after.follow) lines.push('Agents follow the rules instead of asking about everything');
  const looser = (from, to, name) => { if (RANK[to] < RANK[from]) lines.push(`${name}: ${WORD[from]} → ${WORD[to]}`); };
  for (const { action, label } of RULES) looser(before.rules[action], after.rules[action], label);
  for (const [agent, name] of Object.entries(AGENT_NAMES)) {
    for (const { action, label } of RULES) {
      if (before.exceptions[agent]?.[action] === undefined && after.exceptions[agent]?.[action] === undefined) continue;
      looser(modeFor(before, agent, action), modeFor(after, agent, action), `${name}: ${label}`);
    }
  }
  for (const p of before.protected) if (!after.protected.includes(p)) lines.push(`No longer protected: ${p}`);
  return lines;
}

/** The stricter side of everything in two sets of rules. The order doesn't matter, so two open apps settle on one answer. */
export function strictest(a, b) {
  const max = (x, y) => (RANK[x] >= RANK[y] ? x : y);
  const exceptions = {};
  for (const agent of Object.keys(AGENT_NAMES)) {
    const actions = RULES.map((r) => r.action).filter((k) => a.exceptions[agent]?.[k] !== undefined || b.exceptions[agent]?.[k] !== undefined);
    if (actions.length) exceptions[agent] = Object.fromEntries(actions.map((k) => [k, max(modeFor(a, agent, k), modeFor(b, agent, k))]));
  }
  return {
    version: 1,
    follow: a.follow && b.follow,
    rules: Object.fromEntries(RULES.map(({ action }) => [action, max(a.rules[action], b.rules[action])])),
    exceptions,
    protected: [...new Set([...a.protected, ...b.protected])].sort(),
    ...(a.carriedOver || b.carriedOver ? { carriedOver: true } : {}),
  };
}

/* ---------------- Paths ---------------- */

const baseName = (path) => path.replace(/\/+$/, '').split('/').pop() ?? '';

const SECRET = /^(?:\.env(?:\..+)?|\.envrc|.+\.(?:pem|p12|pfx)|id_(?:rsa|dsa|ecdsa|ed25519)|\.npmrc|\.netrc|\.pypirc|\.git-credentials|credentials\.json|secrets?\.(?:json|ya?ml|toml|env))$/i;
export const isSecretPath = (path) =>
  (SECRET.test(baseName(path)) && !/\.(?:example|sample|template|dist)$/i.test(path)) || /(?:^|\/)\.aws\/credentials$/.test(path)
  || /^(?:\.env|id_(?:rsa|dsa|ecdsa|ed25519))[^/]*[*?[{]/i.test(baseName(path)); // a pattern that takes them in

/** Keys and certificates, which a project may need a new one of. The other secrets hold what the user put there. */
const KEY_FILE = /^(?:[^*?[\]{}]+\.(?:pem|key|crt|csr|p12|pfx)|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?)$/i;
const KEY_PATTERNS = new Set([
  '**/*.pem',
  '**/*.key',
  '**/*.crt',
  '**/*.csr',
  '**/*.p12',
  '**/*.pfx',
  '**/id_rsa*',
  '**/id_dsa*',
  '**/id_ecdsa*',
  '**/id_ed25519*',
]);

const GUARD = /(?:^|\/)\.skimpcode(?:\/?$|\/(?:agent-rules\.json|hooks\.json|trusted-hooks\.json|run(?:\/|$)))|(?:^|\/)(?:agent-rules|trusted-hooks)\.json$|(?:^|\/)\.volition(?:\/|$)/i;

/** Claude Code reads these again while it works, and they can hold commands for it to run. */
const CLAUDE_SETTINGS = /(?:^|\/)\.claude\/settings[^/]*\.json$/i;

const patterns = new Map();
function patternRegex(pattern) {
  let found = patterns.get(pattern);
  if (!found) {
    const body = pattern.replace(/^\.?\/+/, '').replace(/\/+$/, '').replace(/\*\*\/|\*\*|\*|\?|[.+^${}()|[\]\\]/g, (m) =>
      m === '**/' ? '(?:.*/)?' : m === '**' ? '.*' : m === '*' ? '[^/]*' : m === '?' ? '[^/]' : `\\${m}`);
    found = new RegExp(`^${body}(?:/.*)?$`, 'i'); // macOS folders ignore capitals
    if (patterns.size > 500) patterns.clear();
    patterns.set(pattern, found);
  }
  return found;
}

/** Whether a path inside the project fits one of the protected files, folders or patterns. */
export const isProtected = (path, list) => list.some((p) => patternRegex(p).test(path.replace(/^\.?\/+/, '')));

/** The protected pattern that changing `path` would touch, also when `path` is a folder with such files in it. */
const protectedHit = (path, list) =>
  list.find((p) => isProtected(path, [p]) || (!p.startsWith('*') && p.replace(/^\.?\/+/, '').startsWith(`${path}/`)));

/** An absolute path without `.` and `..`, or null when it can't be known (a variable, another user's home). */
function resolvePath(cwd, path, home) {
  const own = path.replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/, () => home ?? '~');
  if (/^~[^/]|[$`]/.test(own)) return null;
  const whole = /^[/~]/.test(own);
  if (!whole && cwd === null) return null;
  const parts = [];
  for (const part of (whole ? own : `${cwd}/${own}`).split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return `/${parts.join('/')}`;
}
const inside = (root, path) => path !== null && (path === root || path.startsWith(`${root}/`));
/** As the protected patterns see it: relative inside the project, whole outside it. */
const relative = (root, path) => (path === root ? '' : path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path);

/**
 * Whether changing `path` can only make a new key file inside the project. `cwds` is every folder the command may be in
 * by then: a `cd` can fail, so the file has to be new from each of them.
 */
const makesKey = (run, path, cwds) => Boolean(run.isNew) && KEY_FILE.test(baseName(path)) && cwds.every((cwd) => {
  const full = resolvePath(cwd, path, run.home);
  return inside(run.root, full) && run.isNew(full);
});

/* ---------------- Reading a shell command ---------------- */

const MAX_COMMAND = 200_000;
const MAX_DEPTH = 8;
/** Stands for a part that can't be read: it always asks. */
const UNREADABLE = Object.freeze({ words: ['sudo'], writes: [], text: '' });

/** The simple commands in a line of shell: their words, the files they write to, and what is fed to them. */
const parseShell = (src, depth = 0) => readShell(src, 0, depth, false).out;

/**
 * Reads from `start` to the end, or with `inner` to the `)` that closes a `$(`. That one is found by reading, never by
 * looking ahead: a quote in a comment or a document would hide everything after it.
 */
function readShell(src, start, depth, inner) {
  if (depth > MAX_DEPTH || src.length > MAX_COMMAND) return { out: [UNREADABLE], end: src.length };
  const out = [];
  const heredocs = [];
  let cmd = { words: [], writes: [], text: '' };
  let word = '';
  let has = false;
  let redirect = false;
  let feed = false;
  let parens = 0;
  let cases = 0;
  const nested = (inner) => { out.push(...parseShell(inner, depth + 1)); };
  const endWord = () => {
    if (!has) return;
    if (feed) cmd.text += `${word}\n`; else if (redirect) cmd.writes.push(word); else cmd.words.push(word);
    word = ''; has = false; redirect = false; feed = false;
  };
  const endCommand = () => {
    endWord();
    if (cmd.words[0] === 'case') cases++;
    if (cmd.words[0] === 'esac') cases--;
    if (cmd.words.length || cmd.writes.length) out.push(cmd);
    cmd = { words: [], writes: [], text: '' };
  };
  /** `$(…)` or `…` at i: reads what is inside as commands of its own. Returns the index of its last character. */
  const substitution = (i) => {
    if (src[i] === '`') {
      let end = i + 1;
      while (end < src.length && src[end] !== '`') end += src[end] === '\\' ? 2 : 1;
      nested(src.slice(i + 1, end));
      word += '$()'; has = true;
      return end;
    }
    const { out: found, end } = readShell(src, i + 2, depth + 1, true);
    for (const each of found) out.push(each);
    word += '$()'; has = true;
    return end;
  };
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (c === '\\') {
      if (src[i + 1] !== '\n') { word += src[i + 1] ?? ''; has = true; }
      i++;
    } else if (c === "'") {
      const end = src.indexOf("'", i + 1);
      word += src.slice(i + 1, end < 0 ? src.length : end); has = true;
      if (end < 0) out.push(UNREADABLE);
      i = end < 0 ? src.length : end;
    } else if (c === '$' && src[i + 1] === "'") {
      has = true;
      for (i += 2; i < src.length && src[i] !== "'"; i++) word += src[i] === '\\' ? src[++i] ?? '' : src[i];
      if (i >= src.length) out.push(UNREADABLE);
    } else if (c === '"') {
      has = true;
      for (i++; i < src.length && src[i] !== '"'; i++) {
        if (src[i] === '\\' && i + 1 < src.length) { if (src[i + 1] !== '\n') word += src[i + 1]; i++; }
        else if (src[i] === '`' || (src[i] === '$' && src[i + 1] === '(')) i = substitution(i);
        else word += src[i];
      }
      if (i >= src.length) out.push(UNREADABLE);
    } else if (c === '`' || (c === '$' && src[i + 1] === '(')) {
      i = substitution(i);
    } else if ((c === '<' || c === '>') && src[i + 1] === '(') {
      endWord();
      i = substitution(i);
    } else if (c === '#' && !has) {
      const end = src.indexOf('\n', i);
      i = end < 0 ? src.length : end - 1;
    } else if (c === '<' && src[i + 1] === '<' && src[i + 2] !== '<') {
      endWord();
      const m = /^<<(-?)\s*(\\?)(['"]?)([^\s'"<>|&;()]+)\3/.exec(src.slice(i, i + 300));
      if (m) { heredocs.push({ end: m[4], tabs: Boolean(m[1]), live: !m[2] && !m[3], cmd }); i += m[0].length - 1; } else i++;
    } else if (c === '<' && src[i + 1] === '<') {
      endWord();
      i += 2;
      feed = true;
    } else if (c === '>' || (c === '&' && src[i + 1] === '>')) {
      if (/^\d+$/.test(word)) { word = ''; has = false; }
      endWord();
      if (c === '&') i++;
      while (src[i + 1] === '>' || src[i + 1] === '|') i++;
      const copy = /^&(?:\d+|-)/.exec(src.slice(i + 1, i + 6));
      if (copy) i += copy[0].length;
      else { if (src[i + 1] === '&') i++; redirect = true; }
    } else if (c === '<') {
      if (/^\d+$/.test(word)) { word = ''; has = false; }
      endWord();
      while (src[i + 1] === '<') i++;
    } else if (c === '\n') {
      const waiting = heredocs.splice(0);
      const last = cmd;
      endCommand();
      let at = i + 1;
      for (const doc of waiting) {
        const lines = [];
        let ended = false;
        while (at < src.length) {
          const stop = src.indexOf('\n', at);
          const line = src.slice(at, stop < 0 ? src.length : stop);
          at = stop < 0 ? src.length : stop + 1;
          if ((doc.tabs ? line.replace(/^\t+/, '') : line) === doc.end) { ended = true; break; }
          lines.push(line);
        }
        const body = lines.join('\n');
        (doc.cmd ?? last).text += body;
        if (!ended) nested(body); // `1<<2` in a sum looks like a document too, and then these are commands
        // An unquoted document runs what is in `$(…)` and backticks, like a string in double quotes.
        if (doc.live && /`|\$\(/.test(body)) nested(`: "${body.replace(/"/g, '')}"`);
      }
      if (waiting.length) i = at - 1;
    } else if (c === ')') {
      endCommand();
      if (parens) parens--;
      else if (inner && !cases) return { out, end: i };
    } else if (c === ';' || c === '|' || c === '&' || c === '(' || ((c === '{' || c === '}') && !has && /^(?:\s|;|$)/.test(src[i + 1] ?? ''))) {
      if (c === '(') parens++;
      endCommand();
    } else if (/\s/.test(c)) {
      endWord();
    } else {
      word += c; has = true;
    }
  }
  endCommand();
  if (inner) out.push(UNREADABLE); // never closed
  return { out, end: src.length };
}

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', 'builtin', 'npx', 'bunx', 'pnpx']);
const RUNNERS = { pnpm: ['dlx', 'exec'], yarn: ['dlx', 'exec'], npm: ['exec', 'x'], bun: ['x'], bundle: ['exec'], uv: ['run'], poetry: ['run'], pipenv: ['run'], pdm: ['run'], rtk: ['proxy'] };
const WRAPPERS = new Set(['xargs', 'env', 'timeout', 'gtimeout', 'nice', 'ionice', 'sudo', 'doas', 'time', 'command', 'exec', 'nohup', 'caffeinate', 'stdbuf', 'setsid', 'arch', 'rtk']);
const CONTAINERS = new Set(['docker', 'podman', 'docker-compose', 'kubectl']);
/** Flags of `xargs`, `env`, `timeout` and `nice` whose value is a word of its own. */
const VALUE_FLAGS = new Set(['-n', '-I', '-P', '-L', '-s', '-d', '-E', '-u', '-k', '-S', '--signal', '--kill-after']);

const READERS = new Set(['cat', 'less', 'more', 'head', 'tail', 'ls', 'rg', 'grep', 'stat', 'wc', 'file', 'jq', 'diff', 'bat', 'test', '[', 'cd', 'pwd', 'echo', 'printf', 'realpath', 'shasum']);
const DB_CLIENTS = new Set(['psql', 'mysql', 'mariadb', 'sqlite3', 'sqlcmd', 'duckdb', 'mongosh', 'mongo', 'redis-cli', 'clickhouse-client', 'wrangler', 'prisma', 'supabase', 'turso']);
const SYSTEM = /^(?:su|chown|shutdown|reboot|halt|dd|mkfs(?:\..*)?|diskutil|killall|pkill|launchctl|csrutil)$/;
/** Programs that change cloud infrastructure, clusters or registries. */
const CLOUD = ['terraform', 'tofu', 'terragrunt', 'pulumi', 'helm', 'cdk', 'serverless', 'sls', 'aws', 'gcloud', 'az'];
const REGISTRIES = ['twine', 'gem', 'hatch', 'flit', 'mvn', 'mvnw', 'gradle', 'gradlew', 'dotnet'];
const SOCKETS = new Set(['nc', 'ncat', 'netcat', 'socat']);
const FETCHERS = new Set(['curl', 'wget', 'http', 'https', 'xh', 'ssh', 'scp', 'sftp', 'telnet', 'ftp']);
/** Programs the rules below know. Found behind a flag nobody listed here, one of these is what really runs. */
const KNOWN = new Set([...SHELLS, ...WRAPPERS, ...Object.keys(RUNNERS), ...DB_CLIENTS, ...SOCKETS, ...FETCHERS, 'npx', 'bunx', 'pnpx', 'git', 'gh', 'cargo', 'rm', 'find', 'kill', 'dropdb',
  'vercel', 'netlify', 'railway', 'fly', 'flyctl', 'firebase', 'drizzle-kit', 'knex', 'alembic', 'rails', 'rake', 'php', 'python', 'python3', 'manage.py', 'openssl', 'ssh-keygen', 'mkcert',
  ...CLOUD, ...REGISTRIES, 'kubectl', 'docker', 'podman', 'crontab']);
const isKnown = (word) => KNOWN.has(baseName(word)) || SYSTEM.test(baseName(word));

/** The program a simple command really starts, without what stands in front of it. `sudo` is reported and looked through. */
function unwrap(words, found) {
  let w = [...words];
  for (let turns = 0; turns < 20 && w.length; turns++) {
    const name = baseName(w[0]);
    if (/^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(w[0]) || KEYWORDS.has(name)) w = w.slice(1);
    else if (Object.hasOwn(RUNNERS, name) && RUNNERS[name].includes(w[1])) w = w.slice(2);
    else if (CONTAINERS.has(name)) {
      const at = w.findIndex((x) => x === 'exec' || x === 'run');
      const program = at > 0 ? w.findIndex((x, n) => n > at && isKnown(x)) : -1;
      if (program < 0) break;
      w = w.slice(program);
    } else if (WRAPPERS.has(name)) {
      if (name === 'sudo' || name === 'doas') found.push('system_command');
      let i = 1;
      while (i < w.length && (w[i].startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[i]))) i += VALUE_FLAGS.has(w[i]) ? 2 : 1;
      if (name.endsWith('timeout')) i++;
      // The word after a flag may be the flag's value.
      if (i > 1 && i < w.length && w[i - 1].startsWith('-') && !isKnown(w[i]) && !READERS.has(baseName(w[i]))) {
        const program = w.findIndex((x, n) => n > i && isKnown(x));
        if (program > 0) i = program;
      }
      w = w.slice(i);
    } else if (w[0] === '-c' || w[0] === '--call') break; // npx -c 'a whole command'
    else if (w[0].startsWith('--') || w[0] === '-y' || w[0] === '-p') w = w.slice(1); // npx --yes thing
    else break;
  }
  return w;
}

/* ---------------- Which rule fits ---------------- */

const DESTROYS = /\bdrop\s+(?:database|table|schema|collection)\b|\btruncate\s+(?:table\s+)?["`\w]|\bflush(?:all|db)\b|\bdropDatabase\b/i;
const DROP_SITES = /(?:^|\.)(?:pastebin\.com|webhook\.site|requestbin\.(?:com|net)|pipedream\.net|transfer\.sh|ngrok\.(?:io|app|dev))$/i;

const flagged = (args, letters, ...long) =>
  args.some((a) => (/^-[A-Za-z]+$/.test(a) && [...letters].some((l) => a.includes(l))) || long.some((l) => a === l || a.startsWith(`${l}=`)));
const operands = (args) => args.filter((a) => !a.startsWith('-'));

/** Flags whose value is a word of its own, for programs where taking that value for something else matters. */
const TAKES_VALUE = {
  gh: '-R --repo -X --method -H --header -f -F --field --raw-field -q --jq -t --template --input',
  curl: '-o -d -H -X -b -c -u -A -e -F -T -w -m -K -E -x -r -C -y -Y -z -Q -P -t --output --output-dir --data --data-raw --data-binary --data-ascii --data-urlencode --json --header --request --cookie --cookie-jar --user --user-agent --referer --form --form-string --upload-file --write-out --max-time --connect-timeout --retry --retry-delay --retry-max-time --config --cert --key --cacert --capath --proxy --noproxy --range --resolve --connect-to --limit-rate --interface --max-redirs --unix-socket',
  wget: '-O -o -a -P -t -T -w -Q -U -i -e -A -R -D -I -X -l -B --output-document --output-file --directory-prefix --tries --timeout --header --user-agent --post-data --post-file --method --body-data --body-file --load-cookies --save-cookies',
};
for (const name of Object.keys(TAKES_VALUE)) TAKES_VALUE[name] = new Set(TAKES_VALUE[name].split(' '));
/** The words that are neither flags nor their values. */
function plainWords(name, args) {
  const valued = TAKES_VALUE[name];
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('-') || a === '-') out.push(a);
    else if (a.startsWith('--url=')) out.push(a.slice(6));
    else if (valued.has(a)) i++;
    else if (/^-[A-Za-z0-9]{2,}$/.test(a) && [...a].findIndex((letter) => valued.has(`-${letter}`)) === a.length - 1) i++; // -sSo file
  }
  return out;
}

function hostOf(word) {
  const m = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^@/\s]*@)?(\[[0-9a-f:]+\]|[a-z0-9_.-]+)(?::\d*)?(?:[/?#:].*)?$/i.exec(word);
  return m && (word.includes('://') || /^localhost\b|\.[a-z0-9-]+/i.test(m[1])) ? m[1].toLowerCase() : null;
}
const isLocalHost = (h) => /^(?:localhost|0\.0\.0\.0|\[::1?\]|127(?:\.\d+){3}|.+\.(?:local|localhost))$/.test(h);
const isPrivateIp = (h) => /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(h);

/** The rule for reaching these addresses. */
function reach(hosts) {
  if (hosts.some((h) => DROP_SITES.test(h) || (/^(?:\d+(?:\.\d+){3}|\[.*\])$/.test(h) && !isLocalHost(h) && !isPrivateIp(h)))) return 'unauthorized_egress';
  return hosts.length && hosts.every(isLocalHost) ? 'run_command' : 'network_egress';
}

/** Where curl or wget go. After its flags every word is an address, so one that can't be read could be anywhere. */
function fetched(name, args) {
  const hosts = plainWords(name, args).map(hostOf);
  return hosts.includes(null) ? 'network_egress' : reach(hosts);
}

const GIT_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix', '--attr-source']);

/** The git command in these words and the folder it works in, null when that can't be known. */
function gitCall(args, ctx) {
  let i = 0;
  let cwd = ctx.cwd;
  while (args[i]?.startsWith('-')) {
    if (args[i] === '-C') cwd = resolvePath(cwd, args[i + 1] ?? '', ctx.home);
    else if (/^--(?:git-dir|work-tree)\b/.test(args[i])) cwd = null; // another project's files, perhaps
    i += GIT_VALUE.has(args[i]) ? 2 : 1;
  }
  const [sub, ...rest] = args.slice(i);
  return { cwd, sub, rest };
}

function gitAction({ cwd, sub, rest }, ctx) {
  // Branches, refs and the reflog belong to every worktree of the repository: an own copy does not make losing them safe.
  if ((sub === 'branch' && (flagged(rest, 'D') || (flagged(rest, 'd', '--delete') && flagged(rest, 'f', '--force'))))
    || (sub === 'worktree' && rest[0] === 'remove' && flagged(rest.slice(1), 'f', '--force'))
    || sub === 'filter-branch' || sub === 'filter-repo'
    || (sub === 'update-ref' && flagged(rest, 'd', '--delete'))
    || (sub === 'reflog' && (rest[0] === 'expire' || rest[0] === 'delete'))) return 'delete_recursive';
  if (sub === 'push') {
    const forced = flagged(rest, 'fd', '--force', '--force-with-lease', '--force-if-includes', '--delete', '--mirror', '--prune');
    return forced || rest.some((a) => /^\+|^:./.test(a)) ? 'force_push' : 'git_push';
  }
  const everything = rest.some((a) => /^(?:\.\/?|:\/|\*)$/.test(a));
  if ((sub === 'clean' && flagged(rest, 'f', '--force')) || (sub === 'reset' && rest.includes('--hard'))
    || (sub === 'checkout' && (everything || flagged(rest, 'f', '--force'))) || (sub === 'switch' && flagged(rest, 'f', '--force', '--discard-changes'))
    || (sub === 'restore' && everything && (!flagged(rest, 'S', '--staged') || flagged(rest, 'W', '--worktree')))
    || (sub === 'stash' && (rest[0] === 'drop' || rest[0] === 'clear'))) {
    return ctx.ownCopy && inside(ctx.root, cwd) ? 'edit_file' : 'delete_recursive';
  }
  return null;
}

function ghAction(args) {
  const [group, verb] = plainWords('gh', args);
  if (group === 'repo' && verb === 'delete') return 'force_push';
  if (group === 'pr' && (verb === 'merge' || verb === 'create')) return 'git_push';
  if (group === 'release' && (verb === 'create' || verb === 'upload')) return 'publish_package';
  if (group === 'api') {
    const method = /(?:^| )(?:-X|--method)[ =]?([A-Za-z]+)/.exec(args.join(' '))?.[1]?.toUpperCase() ?? 'GET';
    if (/^(?:DELETE|PATCH)$/.test(method) && /\/git\/refs\/|^\/?repos\/[^/]+\/[^/]+\/?$/.test(verb ?? '')) return 'force_push';
    if (method !== 'GET' && /\/(?:merges?|git\/refs|contents)(?:\/|$)/.test(verb ?? '')) return 'git_push';
  }
  return null;
}

/** Frameworks that change or empty a database under a name of their own. */
function databaseAction(name, args) {
  const [sub, second] = operands(args);
  if (name === 'dropdb') return 'destroy_database';
  if (name === 'prisma') {
    if ((sub === 'migrate' && second === 'reset') || args.includes('--force-reset')) return 'destroy_database';
    return sub === 'migrate' || (sub === 'db' && second === 'push') ? 'run_migration' : null;
  }
  if (name === 'supabase' && sub === 'db') return second === 'reset' ? 'destroy_database' : second === 'push' ? 'run_migration' : null;
  let tasks = [];
  if (name === 'rails' || name === 'rake') tasks = operands(args);
  else if (name === 'manage.py' || name === 'artisan') tasks = [sub];
  else if (/^(?:php|python[\d.]*)$/.test(name) && /^(?:manage\.py|artisan)$/.test(baseName(sub ?? ''))) tasks = [second];
  if (tasks.some((t) => /^(?:db:(?:drop|reset|purge|truncate_all|migrate:reset|wipe)|migrate:(?:fresh|refresh|reset)|flush|reset_db)(?::|$)/.test(t ?? ''))) return 'destroy_database';
  if (tasks.some((t) => /^(?:db:(?:migrate|rollback)|migrate)(?::|$)/.test(t ?? ''))) return 'run_migration';
  return (name === 'drizzle-kit' && (sub === 'push' || sub === 'migrate')) || (name === 'knex' && sub?.startsWith('migrate')) || (name === 'alembic' && sub === 'upgrade') ? 'run_migration' : null;
}

/** Flags in front of a subcommand whose value is a word of its own, so that value is not taken for the subcommand. */
const LEAD_VALUES = Object.fromEntries(Object.entries({
  twine: '-r --repository --repository-url -u --username -p --password --comment --config-file --cert --client-cert --sign-with -i --identity',
  kubectl: '-n --namespace --context --cluster --user --kubeconfig -s --server --token --as --as-group --as-uid --cache-dir --certificate-authority --client-certificate --client-key --request-timeout -v --v',
  helm: '-n --namespace --kube-context --kubeconfig --kube-apiserver --kube-token --kube-as-user --kube-as-group --kube-ca-file --registry-config --repository-cache --repository-config --burst-limit --qps',
  terragrunt: '--terragrunt-working-dir --terragrunt-config --terragrunt-tfpath --working-dir --config',
  pulumi: '-C --cwd -s --stack --color --tracing --profiling',
  poetry: '-C --directory -P --project',
  uv: '--directory --project --config-file --cache-dir --python -p --color --index-url --default-index',
  hatch: '-e --env -p --project --data-dir --cache-dir --config',
  pdm: '-p --project -c --config',
  flit: '--ini',
  docker: '-c --context -H --host --config -l --log-level --tlscacert --tlscert --tlskey',
  podman: '-c --connection --url --identity --root --runroot --log-level --storage-driver --cgroup-manager --config --module',
  cdk: '-a --app -c --context -o --output --profile --role-arn -p --plugin --ca-bundle-path --proxy',
  serverless: '-c --config -s --stage -r --region --aws-profile',
  sls: '-c --config -s --stage -r --region --aws-profile',
  aws: '--profile --region --output --endpoint-url --query --cli-read-timeout --cli-connect-timeout --cli-binary-format --ca-bundle --color'
    + ' --acl --include --exclude --storage-class --sse --sse-kms-key-id --sse-c --sse-c-key --sse-c-copy-source --sse-c-copy-source-key'
    + ' --content-type --cache-control --expires --expires-in --metadata --metadata-directive --grants --website-redirect'
    + ' --content-disposition --content-encoding --content-language --page-size --source-region --expected-size --request-payer'
    + ' --checksum-algorithm --checksum-mode --index-document --error-document --copy-props',
}).map(([name, flags]) => [name, new Set(flags.split(' '))]));

/** The words that are neither flags nor the values of flags this program is known to take. A flag it does not know stays a flag. */
function positionals(name, args) {
  const valued = LEAD_VALUES[name] ?? new Set();
  const out = [];
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith('-') || args[i] === '-') out.push(args[i]);
    else if (valued.has(args[i])) i++;
  }
  return out;
}

/** The module `python -m` runs and the words after it, or null when it runs a script or `-c`. */
function pythonModule(args) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const m = /^-[bBdEiIOqsSuvx]*m(.*)$/.exec(a);
    if (m) return m[1] ? { module: m[1], rest: args.slice(i + 1) } : { module: args[i + 1], rest: args.slice(i + 2) };
    if (!a.startsWith('-') || /^-[a-zA-Z]*c/.test(a)) return null;
    if (a === '-W' || a === '-X') i++;
  }
  return null;
}

/** Packages sent to a registry other than npm's or crates.io, where everyone can install them. */
function publishAction(name, args) {
  const ops = operands(args);
  const [sub, second] = positionals(name, args);
  if (['npm', 'pnpm', 'yarn', 'bun', 'cargo'].includes(name) && ops.some((o) => o === 'publish' || o === 'unpublish' || o === 'deprecate')) return 'publish_package';
  const module = /^python[\d.]*$/.test(name) ? pythonModule(args) : null;
  if ((name === 'twine' && sub === 'upload') || (module?.module === 'twine' && positionals('twine', module.rest)[0] === 'upload')) return 'publish_package';
  if (['poetry', 'uv', 'hatch', 'flit', 'pdm'].includes(name) && sub === 'publish') return 'publish_package';
  if (name === 'gem' && sub === 'push') return 'publish_package';
  if ((name === 'docker' || name === 'podman') && (sub === 'push' || ((sub === 'image' || sub === 'manifest') && second === 'push'))) return 'publish_package';
  if (name === 'dotnet' && sub === 'nuget' && second === 'push') return 'publish_package';
  if ((name === 'mvn' || name === 'mvnw') && ops.includes('deploy')) return 'publish_package';
  if ((name === 'gradle' || name === 'gradlew') && ops.some((o) => /(?:^|:)publish(?!ToMavenLocal$)\w*$/.test(o))) return 'publish_package';
  return null;
}

const KUBE_WRITES = new Set(['apply', 'create', 'delete', 'replace', 'patch', 'scale', 'drain', 'cordon', 'uncordon', 'edit', 'set', 'label', 'annotate', 'taint', 'autoscale', 'expose', 'run']);
const KUBE_READS = new Set(['get', 'describe', 'logs', 'diff', 'top', 'explain', 'config', 'version', 'api-resources', 'api-versions', 'cluster-info', 'port-forward', 'auth', 'wait', 'events', 'exec', 'cp', 'attach', 'proxy', 'kustomize', 'completion', 'plugin']);
const HELM_WRITES = new Set(['install', 'upgrade', 'uninstall', 'delete', 'rollback']);
const HELM_READS = new Set(['template', 'lint', 'list', 'ls', 'status', 'get', 'show', 'inspect', 'repo', 'dependency', 'dep', 'search', 'package', 'pull', 'fetch', 'version', 'history', 'env', 'plugin', 'registry', 'verify', 'create', 'completion', 'test']);
const AWS_CHANGES = /^(?:delete|terminate|deregister|remove|put|create|update|modify|deploy|reboot|stop|start|run|attach|detach|revoke|authorize|restore|disable|enable|reset|replace|associate|disassociate|import|register|tag|untag|cancel|purge)-/;
const GCLOUD_CHANGES = new Set(['delete', 'deploy', 'create', 'update', 'apply', 'patch', 'resize', 'stop', 'start', 'reset', 'suspend', 'resume', 'undelete', 'set-iam-policy', 'add-iam-policy-binding', 'remove-iam-policy-binding', 'import']);
const AZ_CHANGES = new Set(['delete', 'create', 'update', 'deploy', 'start', 'stop', 'restart', 'purge', 'scale', 'deallocate', 'redeploy', 'swap']);

/** Commands that change cloud infrastructure or a cluster. Plans, previews and reads are ordinary work. */
function infraAction(name, args) {
  const ops = operands(args);
  const pos = positionals(name, args);
  const [sub, second] = pos;
  if (name === 'terraform' || name === 'tofu' || name === 'terragrunt') {
    if (/^(?:apply|destroy|import|taint|untaint|force-unlock|run-all)$/.test(sub ?? '') || (sub === 'state' && /^(?:rm|mv|push|replace-provider)$/.test(second ?? ''))) return 'deploy';
    return null;
  }
  if (name === 'pulumi') return /^(?:up|update|destroy|import|cancel)$/.test(sub ?? '') || (sub === 'stack' && second === 'rm') ? 'deploy' : null;
  if (name === 'kubectl') {
    const at = pos.findIndex((o) => KUBE_WRITES.has(o) || KUBE_READS.has(o) || o === 'rollout');
    const verb = pos[at];
    if (verb === 'rollout') return /^(?:restart|undo|pause|resume)$/.test(pos[at + 1] ?? '') ? 'deploy' : null;
    return KUBE_WRITES.has(verb) ? 'deploy' : null;
  }
  if (name === 'helm') return HELM_WRITES.has(pos.find((o) => HELM_WRITES.has(o) || HELM_READS.has(o))) ? 'deploy' : null;
  if (name === 'cdk') return sub === 'deploy' || sub === 'destroy' ? 'deploy' : null;
  if (name === 'serverless' || name === 'sls') return sub === 'deploy' || sub === 'remove' ? 'deploy' : null;
  if (name === 'aws') {
    if (sub === 's3') {
      const [, verb, ...paths] = pos;
      if (/^(?:rm|rb|mb|website)$/.test(verb ?? '')) return 'deploy';
      // A flag that is not known to take a value leaves an extra word, and then either word could be the destination.
      if (/^(?:cp|sync)$/.test(verb ?? '') && (paths.length !== 2 || /^s3:\/\//i.test(paths[1]))) return 'deploy';
      // Moving out of S3 deletes it there.
      if (verb === 'mv' && (paths.length !== 2 || paths.some((p) => /^s3:\/\//i.test(p)))) return 'deploy';
      return null;
    }
    return ops.some((o) => AWS_CHANGES.test(o)) ? 'deploy' : null;
  }
  if (name === 'gcloud') return ops.some((o) => GCLOUD_CHANGES.has(o)) ? 'deploy' : null;
  if (name === 'az') return ops.some((o) => AZ_CHANGES.has(o)) ? 'deploy' : null;
  return null;
}

function flagValues(args, flags, { attached = false } = {}) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (flags.includes(a)) {
      const v = args[++i];
      if (v && v !== '-') out.push(v);
      continue;
    }
    const eq = flags.find((f) => a.startsWith(`${f}=`));
    if (eq) {
      const v = a.slice(eq.length + 1);
      if (v && v !== '-') out.push(v);
      continue;
    }
    if (attached) {
      const short = flags.find((f) => f.length === 2 && a.startsWith(f) && a.length > 2);
      if (short) out.push(a.slice(2));
    }
  }
  return out;
}

/** Files a simple command changes, as far as its words tell. */
function changedBy(name, args) {
  const names = operands(args);
  if (['tee', 'rm', 'rmdir', 'touch', 'truncate', 'unlink', 'chmod', 'shred'].includes(name)) return names;
  if (name === 'mv') return names;
  if (['cp', 'ln', 'install', 'rsync', 'ditto'].includes(name)) return names.slice(-1);
  if ((name === 'sed' || name === 'perl') && args.some((a) => /^-[a-zA-Z]*i/.test(a) || a.startsWith('--in-place'))) return names;
  if (name === 'git' && ['checkout', 'restore', 'rm', 'mv'].includes(names[0])) return names.slice(1);
  if (name === 'openssl') return flagValues(args, ['-out', '--out', '-keyout', '--keyout']);
  if (name === 'ssh-keygen' && !flagged(args, 'ylBF')) {
    return flagValues(args, ['-f'], { attached: true }).flatMap((f) => (f.endsWith('.pub') ? [f] : [f, `${f}.pub`]));
  }
  if (name === 'mkcert') {
    return flagValues(args, ['-cert-file', '--cert-file', '-key-file', '--key-file', '-p12-file', '--p12-file']);
  }
  return [];
}

/** Every rule that fits one simple command. */
function commandActions(cmd, ctx) {
  const found = [];
  const words = unwrap(cmd.words, found);
  const name = baseName(words[0] ?? '');
  const args = words.slice(1);
  const all = [...cmd.words, ...cmd.writes];
  const changed = [...changedBy(name, args), ...cmd.writes, ...(name === 'apply_patch' ? patchPaths([...args, cmd.text].join('\n')) : [])];

  if (all.some((w) => GUARD.test(w)) && (cmd.writes.some((w) => GUARD.test(w)) || !READERS.has(name))) found.push('change_guardrails');
  if (SOCKETS.has(name) && flagged(args, 'z')) found.push(reach(args.map(hostOf).filter(Boolean))); // only looks whether a port is open
  else if (SOCKETS.has(name) || all.some((w) => w.includes('/dev/tcp/') || w.includes('/dev/udp/'))) found.push('reverse_shell');
  if (ctx.database && DESTROYS.test(`${all.join(' ')}\n${cmd.text}`)) found.push('destroy_database');
  const onDatabase = databaseAction(name, args);
  if (onDatabase) found.push(onDatabase);

  const call = name === 'git' ? gitCall(args, ctx) : null;
  if (call) { const a = gitAction(call, ctx); if (a) found.push(a); }
  if (name === 'gh') { const a = ghAction(args); if (a) found.push(a); }
  const published = publishAction(name, args);
  if (published) found.push(published);
  const onCloud = infraAction(name, args);
  if (onCloud) found.push(onCloud);

  const sub = operands(args)[0];
  if ((name === 'vercel' && (!sub || sub === 'deploy' || args.includes('--prod')) && !flagged(args, 'hv', '--help', '--version'))
    || (name === 'netlify' && sub === 'deploy') || (name === 'railway' && sub === 'up') || (name === 'wrangler' && (sub === 'deploy' || sub === 'publish'))
    || ((name === 'fly' || name === 'flyctl' || name === 'firebase') && sub === 'deploy')) found.push('deploy');
  if (SYSTEM.test(name) || (name === 'crontab' && flagged(args, 'r')) || (name === 'kill' && !(operands(args).length && operands(args).every((a) => /^(?:%\d*|\$!)$/.test(a) || ctx.jobs.has(a.replace(/[${}]/g, '')))))) found.push('system_command');
  if (name === 'rm' && flagged(args, 'rR', '--recursive')) {
    const own = ctx.ownCopy && operands(args).length && operands(args).every((a) => inside(ctx.root, resolvePath(ctx.cwd, a, ctx.home)));
    found.push(own ? 'edit_file' : 'delete_recursive');
  }
  if (name === 'find' && args.includes('-delete')) {
    found.push(ctx.ownCopy && inside(ctx.root, resolvePath(ctx.cwd, sub ?? '.', ctx.home)) ? 'edit_file' : 'delete_recursive');
  }

  const makes = (path) => makesKey(ctx, path, ctx.cwds);
  if (changed.some((p) => isSecretPath(p) && !makes(p)) && !(name === 'mv' && !isSecretPath(changed.at(-1) ?? ''))) found.push('edit_secret_file');
  else if (!['echo', 'printf', 'test', '[', 'ls', 'stat', 'find'].includes(name) && args.some((a, i) => !a.startsWith('-') && !/^--env(?:-file)?$/.test(args[i - 1] ?? '') && isSecretPath(a) && !makes(a))
    || (FETCHERS.has(name) && args.some((a) => { const f = /@([^@]+)$/.exec(a)?.[1] ?? ''; return isSecretPath(f) && !makes(f); }))) found.push('read_secret_file');

  if (name === 'curl' || name === 'wget') found.push(fetched(name, args));
  else if (FETCHERS.has(name)) found.push(reach(operands(args).map(hostOf).filter(Boolean)));
  else if (name === 'rsync' && operands(args).some((a) => /^[^/]+:/.test(a))) found.push('network_egress');

  return { actions: found, changed, made: changed.filter(makes), ...(call?.sub === 'commit' ? { commit: { dir: call.cwd, amend: call.rest.some((a) => a.startsWith('--am')) } } : {}) };
}

function readCommand(command, ctx) {
  const parts = [];
  const queue = parseShell(command).map((cmd) => ({ cmd, depth: 0 }));
  const names = queue.map(({ cmd }) => baseName(unwrap(cmd.words, [])[0] ?? ''));
  const database = names.some((n) => DB_CLIENTS.has(n));
  const fetches = names.some((n) => FETCHERS.has(n));
  /** Variables that hold the number of a program this command started: `PID=$!`. */
  const jobs = new Set(queue.flatMap(({ cmd }) => cmd.words.map((w) => /^([A-Za-z_]\w*)=\$!$/.exec(w)?.[1])).filter(Boolean));
  let cwd = ctx.cwd;
  const cwds = [cwd];
  // A link made on the way could lead a new name to an old file.
  if (/\bln\b/.test(command)) ctx = { ...ctx, isNew: undefined };
  for (let i = 0; i < queue.length && i < 5_000; i++) {
    const { cmd, depth } = queue[i];
    const words = unwrap(cmd.words, []);
    const name = baseName(words[0] ?? '');
    // What a shell is told to run is read as commands too.
    let scripts = [];
    // `bash <(…)`, `bash -c "$(…)"`: it runs what something else prints, which can't be read.
    const printed = (word) => /^\s*\$\(\)/.test(word ?? '');
    if (SHELLS.has(name)) {
      const flag = words.findIndex((w) => /^-[a-z]*c[a-z]*$/.test(w));
      scripts = [flag > 0 ? words[flag + 1] : '', cmd.text];
      if (flag < 0 && !cmd.text && !operands(words.slice(1)).length) scripts = ['sudo']; // fed by a pipe: can't be read
      if (printed(flag > 0 ? words[flag + 1] : words[1])) scripts = ['sudo'];
    } else if (name === 'eval') scripts = [printed(words[1]) && fetches ? 'sudo' : words.slice(1).join(' ')];
    else if ((name === 'source' || name === '.') && printed(words[1]) && fetches) scripts = ['sudo'];
    else if (name === '-c' || name === '--call') scripts = [words[1]];
    let inner = scripts.filter(Boolean).flatMap((script) => (depth > MAX_DEPTH ? [UNREADABLE] : parseShell(script)));
    if (name === 'find') {
      const at = words.findIndex((w) => /^-(?:exec|execdir|ok|okdir)$/.test(w));
      if (at > 0) inner = [{ words: words.slice(at + 1), writes: [], text: '' }];
    }
    queue.splice(i + 1, 0, ...inner.map((c) => ({ cmd: c, depth: depth + 1 })));
    parts.push({ what: cmd.words.join(' '), ...commandActions(cmd, { ...ctx, cwd, cwds, database, jobs }), cwd });
    if (name === 'cd' || name === 'pushd') cwd = resolvePath(cwd, operands(words.slice(1))[0] ?? '~', ctx.home);
    if (cwd !== cwds.at(-1)) cwds.push(cwd);
  }
  return parts;
}

/* ---------------- Tools ---------------- */

const COMMAND_TOOLS = new Set(['Bash', 'Monitor', 'run_command']);
const READ_TOOLS = new Set(['Read', 'NotebookRead', 'read_file']);
const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'edit_file', 'multi_edit', 'write_file', 'apply_patch']);
const QUIET_TOOLS = new Set(['Glob', 'Grep', 'glob', 'grep', 'LS', 'WebSearch', 'TodoWrite', 'Task', 'Agent', 'Skill', 'ToolSearch', 'AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode', 'BashOutput', 'symbol_lookup', 'git_inspect', 'update_plan', 'rollback_edits']);

/** Whether this tool changes files. */
export const isEditTool = (tool) => EDIT_TOOLS.has(tool);

const text = (v) => (typeof v === 'string' ? v : '');
/** Some tools take a command as a list of words. */
const commandText = (v) => (Array.isArray(v) ? v.map((w) => `'${String(w).replaceAll("'", "'\\''")}'`).join(' ') : text(v));
const patchPaths = (patch) => [...patch.matchAll(/^\*\*\* (?:Update File|Add File|Delete File|Move to): (.+)$/gm)].map((m) => m[1].trim());

/** Each thing a tool call would do: the rules that fit it and the files it changes. Null: no rule covers this tool. */
function readCall(run, tool, input) {
  const cwd = resolvePath(run.root, text(input.cwd), run.home) ?? run.root;
  const ctx = { root: run.root, home: run.home, cwd, ownCopy: Boolean(run.ownCopy), isNew: run.isNew };
  if (COMMAND_TOOLS.has(tool)) return readCommand(commandText(input.command), ctx);
  const path = text(input.file_path) || text(input.notebook_path) || text(input.path);
  if (READ_TOOLS.has(tool)) return [{ what: path, actions: [isSecretPath(path) && !makesKey(ctx, path, [cwd]) ? 'read_secret_file' : 'read_file'], changed: [], cwd }];
  if (EDIT_TOOLS.has(tool)) {
    const paths = tool === 'apply_patch' ? patchPaths(text(input.command) || text(input.input) || text(input.patch)) : [path];
    return (paths.length ? paths : ['']).map((p) => {
      const makes = makesKey(ctx, p, [cwd]);
      return { what: p, actions: [GUARD.test(p) ? 'change_guardrails' : isSecretPath(p) && !makes ? 'edit_secret_file' : 'edit_file'], changed: p ? [p] : [], made: makes ? [p] : [], cwd };
    });
  }
  if (tool === 'WebFetch') return [{ what: text(input.url), actions: [reach([hostOf(text(input.url))].filter(Boolean))], changed: [], cwd }];
  const command = commandText(input.command);
  return command ? readCommand(command, ctx) : null;
}

/**
 * The commits a tool call would make, each with its folder: null when that can't be known.
 * ponytail: only `git commit` in plain sight. One made by a script, an alias or a merge is seen when the turn ends.
 */
export const commitsIn = (run, tool, input) => (QUIET_TOOLS.has(tool) ? [] : readCall(run, tool, isMap(input) ? input : {}) ?? []).flatMap((part) => part.commit ?? []);

/** Resolved in-workspace paths a tool call targets for creation or modification. */
export const changedPathsIn = (run, tool, input) => (QUIET_TOOLS.has(tool) ? [] : readCall(run, tool, isMap(input) ? input : {}) ?? [])
  .flatMap((part) => part.changed.map((p) => resolvePath(part.cwd, p, run.home)).filter((full) => inside(run.root, full)));

/** Between two reasons to ask, the file is named: a yes to edits in general must not pass for a yes to this one. */
const weight = (verdict, action) => RANK[verdict] * 2 + (/^(?:locked_path|read_secret_file|edit_secret_file)$/.test(action) ? 1 : 0);

/** What the rules say about one tool call. `pass`: they have nothing to say, so the agent's own checks apply. */
export function decide(state, run, tool, input) {
  const parts = QUIET_TOOLS.has(tool) ? null : readCall(run, tool, isMap(input) ? input : {});
  const noRule = state.follow || QUIET_TOOLS.has(tool)
    ? { verdict: 'pass', action: '', label: '', what: tool, reason: '' }
    : { verdict: 'ask', action: 'other_tool', label: 'Use another tool', what: tool, reason: 'You chose to be asked about everything.' };
  if (!parts) return noRule;
  const fallback = EDIT_TOOLS.has(tool) ? 'edit_file' : 'run_command';
  let best = null;
  const offer = (verdict, action, label, what, reason) => {
    if (!best || weight(verdict, action) > weight(best.verdict, best.action)) best = { verdict, action, label, what: what.slice(0, 500), reason };
  };
  for (const part of parts) {
    for (const action of part.actions.length ? part.actions : [fallback]) {
      const { label } = RULE.get(action);
      let mode = RULE.get(action).locked ? RULE.get(action).mode : modeFor(state, run.agent, action);
      if (action === 'network_egress' && mode === 'ask' && run.internet && state.follow) mode = 'allow';
      let reason = `"${label}" is set to ${WORD[mode]}.`;
      if (mode === 'allow' && !state.follow && action !== 'read_file') { mode = 'ask'; reason = 'You chose to be asked about everything.'; }
      offer(mode, action, label, part.what, reason);
    }
    for (const path of part.changed) {
      const full = resolvePath(part.cwd, path, run.home);
      const patterns = part.made?.includes(path) ? state.protected.filter((p) => !KEY_PATTERNS.has(p)) : state.protected;
      const hit = protectedHit(full === null ? path : relative(run.root, full), patterns);
      if (hit) offer('ask', 'locked_path', 'Change a protected file', path, `"${path}" is protected (${hit}).`);
      else if (CLAUDE_SETTINGS.test(full ?? path)) offer('ask', 'locked_path', 'Change a protected file', path, `"${path}" can hold commands that Claude Code then runs by itself.`);
    }
  }
  best ??= { verdict: state.follow ? 'allow' : 'ask', action: fallback, label: RULE.get(fallback).label, what: '', reason: '' };
  // A tool nobody made a rule for: its command can be reason to stop it, never a yes to the tool.
  if (best.verdict === 'allow' && !COMMAND_TOOLS.has(tool) && !READ_TOOLS.has(tool) && !EDIT_TOOLS.has(tool) && tool !== 'WebFetch') return noRule;
  return best;
}
