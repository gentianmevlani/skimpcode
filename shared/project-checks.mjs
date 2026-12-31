/**
 * Checks a change with the project's own checks, so that whoever made the change does not also grade it.
 *
 * What to run comes from the project as it was before the change. Everything runs in a fresh copy inside the OS sandbox:
 * without internet or keys, and unable to write anywhere but there and in temporary folders. A check that fails runs
 * without the change too, to see whose fault that is. One that passes runs again with the tests and their settings as they
 * were, if the change edited those.
 */
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { blob, diffTrees, git, snapshotTree, TEST_FILE } from '../packages/workspace-host/src/scope-guard.mjs';
import { detectSandboxBackend, wrapSpawnWithSandbox } from './command-sandbox.mjs';
import { clipOutput, runTree } from './process-tree.mjs';
import { readFailures, summarizeFailures } from './test-failures.mjs';

const CHECK_TIMEOUT_MS = 10 * 60_000;
const COPY_TIMEOUT_MS = 5 * 60_000;
/** Enough for every failed test of a large suite to be read before the output is shortened. */
const MAX_OUTPUT = 5_000_000;

/** Scripts in package.json that check something, in the order they run: the quick ones first. */
const SCRIPTS = [['typecheck', 'typecheck'], ['typecheck', 'type-check'], ['typecheck', 'check-types'], ['lint', 'lint'], ['test', 'test'], ['build', 'build']];
const NAMES = { typecheck: 'the type check', lint: 'lint', test: 'tests', build: 'the build' };
const MANAGERS = [['pnpm-lock.yaml', 'pnpm'], ['bun.lock', 'bun'], ['bun.lockb', 'bun'], ['yarn.lock', 'yarn'], ['package-lock.json', 'npm']];

/** Files that say which packages a project needs. */
const PACKAGES = /(^|\/)(pnpm-lock\.yaml|bun\.lockb?|yarn\.lock|package-lock\.json|npm-shrinkwrap\.json|Cargo\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|requirements[^/]*\.txt|go\.sum|Gemfile\.lock)$/;
/** Files that decide what a check looks at and how strict it is. */
const SETTINGS = /(^|\/)((vite|vitest|jest|playwright|cypress|karma|ava|babel|eslint|stylelint|prettier|biome)(\.[\w-]+)*\.([cm]?[jt]s|jsonc?|ya?ml|toml)|\.(eslintrc|eslintignore|mocharc|nycrc|c8rc|stylelintrc|prettierrc|babelrc|swcrc)(\.\w+)*|[tj]sconfig[^/]*\.json|pytest\.ini|tox\.ini|setup\.cfg|pyproject\.toml|conftest\.py|\.coveragerc|mypy\.ini|ruff\.toml|[Mm]akefile|\.rspec|\.golangci\.(ya?ml|toml|json))$/;
/** The same, inside package.json. */
const SETTINGS_FIELDS = ['jest', 'mocha', 'ava', 'nyc', 'c8', 'eslintConfig', 'eslintIgnore', 'babel'];

/** Caches that tools keep in node_modules. The copy gets its own, since it cannot write to the project's. */
const CACHES = /^\.(cache|vite.*|tmp|temp|turbo|parcel-cache|babel.*|pnpm-store)$/;
/** What a check sees of the environment: where things are, never a key or a password. */
const PLACES = /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LC_\w+|TZ|GOPATH|GOROOT|BUN_INSTALL|(?!NODE_PATH$)[A-Z]\w*_(HOME|ROOT|DIR|PREFIX|PATH|BIN))$/;

/**
 * The checks a project has. `files` are the paths in its repository, `read` gives the text of one, and `folder` is where
 * in the repository the project is, ending in a slash.
 */
export async function findChecks(files, read, folder = '') {
  const all = new Set(files);
  const has = (name) => all.has(folder + name);
  const checks = [];
  if (has('package.json')) {
    let scripts;
    try {
      scripts = JSON.parse(await read(`${folder}package.json`)).scripts ?? {};
    } catch (err) {
      throw new Error(`${folder}package.json cannot be read: ${err.message}`);
    }
    // The lockfile of a workspace is at its top.
    let manager;
    for (let dir = folder; ; dir = dir.replace(/[^/]+\/$/, '')) {
      manager = MANAGERS.find(([lock]) => all.has(dir + lock))?.[1];
      if (manager || !dir) break;
    }
    for (const [kind, name] of SCRIPTS) {
      const runs = scripts[name];
      // npm init writes a test script that only says there are no tests.
      if (typeof runs !== 'string' || runs.includes('no test specified') || checks.some((c) => c.kind === kind)) continue;
      checks.push({ kind, command: `${manager ?? 'npm'} run ${name}`, runs });
    }
  }
  if (has('Cargo.toml')) checks.push({ kind: 'test', command: 'cargo test' });
  // `go vet` compiles every package and its tests and flags suspicious code; `go test` then runs them.
  if (has('go.mod')) checks.push({ kind: 'lint', command: 'go vet ./...' }, { kind: 'test', command: 'go test ./...' });
  const inFolder = (pattern) => files.some((file) => file.startsWith(folder) && pattern.test(file.slice(folder.length)));
  if (has('Gemfile')) {
    if (inFolder(/^spec\/(?:.*\/)?[^/]*_spec\.rb$/)) checks.push({ kind: 'test', command: 'bundle exec rspec' });
    else if (has('Rakefile') && inFolder(/^test\/(?:.*\/)?(?:test_[^/]*|[^/]*_test)\.rb$/)) checks.push({ kind: 'test', command: 'bundle exec rake test' });
  }
  if (['pyproject.toml', 'setup.py', 'setup.cfg', 'pytest.ini', 'tox.ini', 'conftest.py', 'requirements.txt'].some(has)
    && files.some((file) => file.startsWith(folder) && /(^|\/)(test_[^/]*|[^/]*_test)\.py$/.test(file))) {
    checks.push({ kind: 'test', command: 'python3 -m pytest' });
  }
  if (!checks.some((c) => c.kind === 'test') && has('Makefile') && /^test\s*:(?!=)/m.test(await read(`${folder}Makefile`))) {
    checks.push({ kind: 'test', command: 'make test' });
  }
  return checks;
}

/** The repository a project is in, and how to read versions of it. */
async function openProject(root) {
  let lines;
  try {
    lines = String(await git(root, ['rev-parse', '--show-toplevel', '--show-object-format', '--git-path', 'objects', '--git-path', 'shallow', '--show-prefix'])).split('\n');
  } catch (err) {
    throw new Error(`Changes can only be checked in a git repository with a commit: ${String(err.stderr ?? err.message).trim()}`);
  }
  const [top, format, objects, shallow, folder] = lines;
  const resolveRev = async (rev, type) => {
    try {
      return String(await git(top, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${rev}^{${type}}`])).trim();
    } catch {
      throw new Error(rev === 'HEAD' ? 'Make a first commit, so there is something to compare a change with.' : `There is no version of this project called "${rev}".`);
    }
  };
  return {
    top, format, folder,
    objects: resolve(root, objects),
    shallow: resolve(root, shallow),
    commit: (rev) => resolveRev(rev, 'commit'),
    async version(rev) {
      const tree = await resolveRev(rev, 'tree');
      const files = String(await git(top, ['ls-tree', '-r', '--name-only', '-z', tree])).split('\0').filter(Boolean);
      return { tree, files, read: async (path) => String(await blob(top, tree, path)) };
    },
  };
}

/** The checks of a project as it was last saved in git, or in another version. A change to it is checked with these. */
export async function plannedChecks(root, version = 'HEAD') {
  const project = await openProject(root);
  const { files, read } = await project.version(version);
  return findChecks(files, read, project.folder);
}

/** The files as they are now, saved in git or not, as a git tree. */
export async function currentTree(root) {
  const tree = await snapshotTree((await openProject(root)).top);
  if (!tree) throw new Error('Git cannot read the files as they are now.');
  return tree;
}

/** What a commit would save now, as a git tree. Null while files still have conflicts: git does not commit those either. */
export const stagedTree = async (root) => {
  try { return String(await git(await projectTop(root), ['write-tree'])).trim(); } catch { return null; }
};

/** The top folder of the repository a project is in, by its real path. */
export const projectTop = async (root) => realpathSync((await openProject(root)).top);

/** The commit a project is at, or the one that `rev` names. */
export const currentCommit = async (root, rev = 'HEAD') => (await openProject(root)).commit(rev);

/** The files a change touched whose path matches, with their text before and after. One that is not there is empty. */
export async function changedText(root, base, candidate, pattern) {
  const project = await openProject(root);
  const [before, after] = [await project.version(await project.commit(base)), await project.version(candidate)];
  const changes = (await diffTrees(project.top, before.tree, after.tree)).filter((c) => pattern.test(c.path));
  return Promise.all(changes.map(async ({ status, path }) => ({
    path, before: status === 'A' ? '' : await before.read(path), after: status === 'D' ? '' : await after.read(path),
  })));
}

/** Names a repository on this computer, the same for all its worktrees. */
export const projectId = async (root) => realpathSync((await openProject(root)).objects);

/** Files that tools write. They say nothing about what someone tried. */
const GENERATED = /(^|\/)([^/]*[-.]lock(b|\.json|\.ya?ml)?|[^/]*\.(snap|map|min\.js))$/i;
/** The name in a line that starts a function, class or constant. Only at the left edge, which is where git looks too. */
const NAMED = /^(?:(?:export|default|declare|async|public|private|static|abstract|final|open|internal|pub(?:\([^)]*\))?)\s+)*(?:function\s*\*?|class|def|func|fn|const|let|var|interface|type|struct|enum|trait|impl)\s+([\p{L}_$][\p{L}\p{N}_$]*)/u;

/**
 * What a change writes and removes, by the function or class it is in. Null when that is more than `max` places.
 * ponytail: goes by the lines at the left edge, so a method counts as its class. A parser for each language if that is too coarse.
 */
export async function changedPlaces(root, base, candidate, max) {
  const project = await openProject(root);
  const before = await project.commit(base);
  const changes = (await diffTrees(project.top, before, candidate)).filter((c) => !GENERATED.test(c.path));
  if (changes.length > max) return null;
  const places = new Map();
  for (const { path } of changes) {
    const patch = String(await git(project.top, ['diff-tree', '-p', '-U0', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color', before, candidate, '--', `:(top,literal)${path}`]));
    const names = { '-': '', '+': '' };
    let started = false;
    for (const line of patch.split('\n')) {
      const hunk = /^@@ [^@]* @@ ?(.*)/.exec(line);
      if (hunk) {
        started = true;
        names['-'] = names['+'] = NAMED.exec(hunk[1])?.[1] ?? '';
      }
      const sign = line[0];
      if (hunk || !started || !(sign in names)) continue;
      const text = line.slice(1);
      names[sign] = NAMED.exec(text)?.[1] ?? names[sign];
      if (!text.trim()) continue;
      const key = JSON.stringify([path, names[sign]]);
      const place = places.get(key) ?? { path, name: names[sign], added: [], removed: [] };
      places.set(key, place);
      place[sign === '+' ? 'added' : 'removed'].push(text);
    }
  }
  return places.size > max ? null : [...places.values()];
}

/** package.json with the scripts and settings it had before, or null when the change left those alone. New scripts stay. */
function earlierSettings(now, before) {
  const merged = { ...now, scripts: { ...now.scripts, ...before.scripts } };
  for (const field of SETTINGS_FIELDS) merged[field] = before[field];
  return isDeepStrictEqual(JSON.parse(JSON.stringify(merged)), { scripts: {}, ...now }) ? null : merged;
}

/** What to undo to run the earlier tests the earlier way, and which of it is an edit rather than something new. */
async function editedRules(before, after, changes) {
  const undo = changes.filter((c) => TEST_FILE.test(c.path) || SETTINGS.test(c.path));
  const edited = undo.filter((c) => c.status !== 'A' || !TEST_FILE.test(c.path)).map((c) => c.path);
  const manifests = [];
  for (const { status, path } of changes) {
    if (status !== 'M' || basename(path) !== 'package.json') continue;
    let earlier;
    try {
      earlier = earlierSettings(JSON.parse(await after.read(path)), JSON.parse(await before.read(path)));
    } catch {
      continue; // Not JSON any more, and then the checks themselves say so.
    }
    if (!earlier) continue;
    manifests.push({ path, text: `${JSON.stringify(earlier, null, 2)}\n` });
    edited.push(path);
  }
  return { undo, manifests, edited };
}

/**
 * Gives a copy the packages the project has installed: a link for each. Links within the project are made anew in the
 * copy, because those lead to the project's own packages, and the ones to test are in the copy.
 */
function linkPackages(from, to, inCopy) {
  rmSync(to, { recursive: true, force: true }); // The change may have a link here. It must not be followed.
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (CACHES.test(entry.name)) continue;
    const source = join(from, entry.name);
    const target = join(to, entry.name);
    if (entry.isDirectory() && (entry.name === '.bin' || entry.name.startsWith('@'))) linkPackages(source, target, inCopy);
    else symlinkSync(entry.isSymbolicLink() ? inCopy(resolve(from, readlinkSync(source))) : source, target);
  }
}

/** The project in one version, in a new folder in `box` that has a git history of its own. */
async function makeCopy(box, project, base, { tree, files }, earlier, signal) {
  const copy = join(await mkdtemp(join(box, 'copy-')), basename(project.top));
  const run = (...args) => git(copy, ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], undefined, { timeout: COPY_TIMEOUT_MS, signal });
  mkdirSync(copy);
  await run('init', '-q', '--template=', `--object-format=${project.format}`);
  mkdirSync(join(copy, '.git/objects/info'), { recursive: true });
  writeFileSync(join(copy, '.git/objects/info/alternates'), `${project.objects}\n`);
  if (existsSync(project.shallow)) copyFileSync(project.shallow, join(copy, '.git/shallow'));
  await run('read-tree', tree);
  await run('checkout-index', '-qafu');
  await run('update-ref', '--no-deref', 'HEAD', base);

  if (earlier) {
    // Only what this version has is touched here, so its folders are real ones. The change may have put a link in the place
    // of a folder it removed, and git knows not to follow that.
    for (const { status, path } of earlier.undo) if (status === 'A') rmSync(join(copy, path));
    const back = earlier.undo.filter((c) => c.status !== 'A').map((c) => c.path);
    if (back.length) await run('--literal-pathspecs', 'checkout', '-q', base, '--', ...back);
    for (const { path, text } of earlier.manifests) {
      rmSync(join(copy, path)); // The file itself can be a link too.
      writeFileSync(join(copy, path), text);
    }
  }

  for (const file of files) {
    if (basename(file) !== 'package.json') continue;
    const packages = join(dirname(file), 'node_modules');
    if (!existsSync(join(project.top, packages))) continue;
    // node_modules can be a link itself. Its own links are then about the folder it is really in.
    const real = realpathSync(join(project.top, packages));
    const home = real.endsWith(sep + packages) ? real.slice(0, -packages.length - 1) : dirname(real);
    linkPackages(real, join(copy, packages), (target) => (target.startsWith(home + sep) ? join(copy, relative(home, target)) : target));
  }
  for (const venv of ['.venv', 'venv'].map((name) => project.folder + name)) {
    if (!existsSync(join(project.top, venv))) continue;
    rmSync(join(copy, venv), { recursive: true, force: true });
    symlinkSync(realpathSync(join(project.top, venv)), join(copy, venv));
  }
  return join(copy, project.folder);
}

/**
 * Runs a command in the sandbox, where only `box` and temporary folders can be written, and ends everything it started.
 * What the user is doing goes first.
 */
function runInBox(shellCommand, { cwd, box, temp }, project, { timeoutMs, signal }) {
  const { command, args } = wrapSpawnWithSandbox('nice', ['/bin/sh', '-c', shellCommand], {
    workspaceRoot: box, extraWritePaths: [temp], cwd, allowLocalhost: true, readOnlyPaths: [project.top, project.objects],
  });
  return runTree(command, args, {
    cwd, signal, timeoutMs, stopRest: true, maxOutput: MAX_OUTPUT,
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([name]) => PLACES.test(name))),
      TMPDIR: temp,
      PATH: [join(cwd, '.venv/bin'), join(cwd, 'venv/bin'), process.env.PATH].join(':'),
      // Before an installed package that points at the project itself.
      PYTHONPATH: [join(cwd, 'src'), cwd].join(':'),
      CI: 'true',
      NO_COLOR: '1',
      TERM: 'dumb',
      CARGO_NET_OFFLINE: 'true',
      // Go keeps its build cache in the home folder, which the sandbox cannot write, and must not fetch modules or toolchains.
      GOCACHE: join(temp, 'go-build'),
      GOFLAGS: '-mod=readonly',
      GOPROXY: 'off',
      GOTOOLCHAIN: 'local',
      // The sandbox hides ~/.ssh and ~/.gnupg, so git cannot sign the commits that tests make.
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'commit.gpgSign', GIT_CONFIG_VALUE_0: 'false',
      GIT_CONFIG_KEY_1: 'tag.gpgSign', GIT_CONFIG_VALUE_1: 'false',
      // The sandbox hides ~/.npmrc, which can hold a login. And pnpm must not install anything before it runs a script.
      npm_config_userconfig: '/dev/null',
      npm_config_verify_deps_before_run: 'false',
      pnpm_config_verify_deps_before_run: 'false',
    },
  });
}

const nameOf = (check) => NAMES[check.kind] ?? `\`${check.command}\``;
const span = (ms) => (ms < 120_000 ? `${ms / 1000} seconds` : `${Math.round(ms / 60_000)} minutes`);
const list = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]);

/** What came out of it, for a person: "Tests fail with this change and pass without it." */
function explain(checks, edited, own, timeoutMs, fixes) {
  const say = (status, one, many) => {
    const names = [...new Set(checks.filter((c) => c.status === status).map(nameOf))];
    if (!names.length) return '';
    const text = `${list(names)} ${names.length > 1 || names[0] === NAMES.test ? many : one}`;
    return text[0].toUpperCase() + text.slice(1);
  };
  const broken = own
    ? say('broken', 'fails, and this change brought it itself.', 'fail, and this change brought them itself.')
    : fixes ? say('broken', 'fails with this change.', 'fail with this change.')
    : say('broken', 'fails with this change and passes without it.', 'fail with this change and pass without it.');
  const without = `${broken ? 'without it' : 'without this change'} too, so that says nothing about it.`;
  const late = `within ${span(timeoutMs)} without this change either, so that says nothing about it.`;
  const unstable = 'failed once and then passed, so';
  const edits = `only with this change's own edits to ${list(edited.length > 3 ? [...edited.slice(0, 3), `${edited.length - 3} more`] : edited)}. Look at those before you trust it.`;
  return [
    broken,
    say('already-broken', `fails ${without}`, `fail ${without}`),
    say('too-slow', `does not finish ${late}`, `do not finish ${late}`),
    say('unstable', `${unstable} it cannot be relied on.`, `${unstable} they cannot be relied on.`),
    own
      ? say('passed-as-edited', 'passes, but this change brought it itself: the project had no checks before it.', 'pass, but this change brought them itself: the project had no checks before it.')
      : say('passed-as-edited', `passes ${edits}`, `pass ${edits}`),
    say('fixed', 'fails without this change and passes with it.', 'fail without this change and pass with it.'),
    checks.every((c) => c.status === 'passed') && (fixes
      ? say('passed', 'passes, but it passed without this change too, so it does not show the failure.', 'pass, but they passed without this change too, so they do not show the failure.')
      : say('passed', 'passes.', 'pass.')),
  ].filter(Boolean).join(' ');
}

async function check({ root, base, candidate, checks: asked, fixes = false, timeoutMs = CHECK_TIMEOUT_MS, signal, onProgress }) {
  const started = Date.now();
  signal?.throwIfAborted();
  const project = await openProject(root);
  const commit = await project.commit(base);
  const now = candidate ?? await currentTree(root);
  const [before, after] = [await project.version(commit), await project.version(now)];
  const result = (verdict, reason, checks = [], edited = []) => ({ verdict, reason, base: commit, candidate: after.tree, checks, edited, durationMs: Date.now() - started });

  const changes = await diffTrees(project.top, before.tree, after.tree);
  if (!changes.length) return result('blocked', 'There are no changes to check.');
  let planned = asked ?? await findChecks(before.files, before.read, project.folder);
  const own = !planned.length;
  if (own) planned = await findChecks(after.files, after.read, project.folder);
  if (!planned.length) return result('blocked', 'This project has no checks to run. Add a typecheck, lint, test or build script to package.json.');
  const blocked = (reason) => result('blocked', reason, planned.map((c) => ({ ...c, status: 'not-run' })));
  const sandbox = detectSandboxBackend();
  if (!sandbox.available) return blocked(`Checks only run inside the OS sandbox. ${sandbox.reason}`);
  // The copy borrows the packages that are installed, so those have to be the ones this change was made for.
  for (const { path } of changes.filter((c) => PACKAGES.test(c.path))) {
    const here = join(project.top, path);
    const installed = existsSync(here) ? readFileSync(here, 'utf8') : null;
    if (installed !== (after.files.includes(path) ? await after.read(path) : null)) {
      return blocked(`This change needs other packages than the ones installed in this project (${path} changed). Install them, then check again.`);
    }
  }

  try {
    const box = await newFolder(join(tmpdir(), 'skimpcode-check-'));
    // Inside another sandbox, such as an agent's, it does not. Every check would fail then, with and without the change.
    const start = await runInBox('exit 0', { cwd: box, box, temp: box }, project, { timeoutMs, signal });
    signal?.throwIfAborted();
    if (!start.ok) return blocked(`Checks only run inside the OS sandbox, which does not start here: ${(start.error ?? start.output).trim()}`);

    /** Runs some of the checks in a fresh copy, and gives each its result. */
    const run = async (checks, version, how = '', earlier) => {
      const cwd = await makeCopy(box, project, commit, version, earlier, signal);
      // Tests put sockets in the temporary folder, and the path of one can only have about 100 characters.
      const temp = await newFolder('/tmp/skimpcode-');
      const results = new Map();
      for (const c of checks) {
        signal?.throwIfAborted();
        onProgress?.(`Running ${nameOf(c)}${how}`);
        const r = await runInBox(c.command, { cwd, box, temp }, project, { timeoutMs, signal });
        signal?.throwIfAborted();
        const stopped = r.timedOut ? `\nStopped after ${span(timeoutMs)}.` : '';
        results.set(c, {
          ok: r.ok, late: r.timedOut, durationMs: r.durationMs, output: `${clipOutput(r.output)}${r.error ?? ''}${stopped}`.trim(),
          found: r.ok ? [] : readFailures(r.output, cwd),
        });
      }
      return results;
    };

    const first = await run(planned, after);
    const outcome = new Map(planned.map((c) => [c, { status: own ? 'passed-as-edited' : 'passed', ...first.get(c) }]));
    const failed = planned.filter((c) => !first.get(c).ok);
    const without = failed.length && !own ? await run(failed, before, ' without the change') : new Map();
    const suspects = failed.filter((c) => own || (fixes ? !without.get(c).late : without.get(c).ok));
    for (const c of failed) {
      const { late, output: baselineOutput } = without.get(c) ?? {};
      outcome.set(c, { ...first.get(c), ...(late ? { status: 'too-slow' } : { status: 'already-broken', baselineOutput }) });
    }
    const second = suspects.length ? await run(suspects, after, ' a second time') : new Map();
    for (const [c, r] of second) outcome.set(c, r.ok ? { ...first.get(c), status: 'unstable' } : { ...r, status: 'broken' });

    // A build cannot be told to look away, so only the others run again.
    const rules = own ? { edited: [] } : await editedRules(before, after, changes);
    const lenient = planned.filter((c) => c.kind !== 'build' && outcome.get(c).status === 'passed');
    if (rules.edited.length && lenient.length) {
      for (const [c, r] of await run(lenient, after, ' the earlier way', rules)) if (!r.ok) outcome.set(c, { ...r, status: 'passed-as-edited' });
    }

    // Twice, because one that fails only now and then shows nothing.
    const passed = fixes && !own ? planned.filter((c) => outcome.get(c).status === 'passed') : [];
    const once = passed.length ? await run(passed, before, ' without the change') : new Map();
    const red = passed.filter((c) => !once.get(c).ok && !once.get(c).late);
    const twice = red.length ? await run(red, before, ' without the change again') : new Map();
    for (const c of red) outcome.get(c).status = twice.get(c).ok ? 'unstable' : 'fixed';

    const checks = planned.map((c) => {
      const { ok: _ok, late: _late, found, ...rest } = outcome.get(c);
      const failures = summarizeFailures(found, without.get(c)?.found);
      return { ...c, ...rest, ...(failures ? { failures } : {}) };
    });
    const verdict = checks.some((c) => c.status === 'broken') ? 'fail' : checks.every((c) => c.status === 'passed' || c.status === 'fixed') && (!fixes || checks.some((c) => c.status === 'fixed')) ? 'pass' : 'inconclusive';
    return result(verdict, explain(checks, rules.edited, own, timeoutMs, fixes), checks, rules.edited);
  } finally {
    await Promise.all([...folders].map(discard));
  }
}

/** The folders in use. Whoever ends the program without waiting, such as a second Ctrl-C, leaves none of them behind. */
const folders = new Set();
async function newFolder(start) {
  const folder = realpathSync(await mkdtemp(start));
  folders.add(folder);
  return folder;
}
const REMOVE = { recursive: true, force: true, maxRetries: 3 };
/** Nothing in a folder that a check made read-only can be removed until this. It does not follow links. */
const unlock = (folder) => ['chmod', ['-R', 'u+rwX', folder]];
async function discard(folder) {
  try {
    await rm(folder, REMOVE).catch(async () => {
      await runTree(...unlock(folder), { timeoutMs: COPY_TIMEOUT_MS });
      await rm(folder, REMOVE);
    });
  } finally {
    folders.delete(folder);
  }
}
process.once('exit', () => {
  for (const folder of folders) {
    spawnSync(...unlock(folder));
    rmSync(folder, REMOVE);
  }
});

let last = Promise.resolve();
/**
 * Judges `candidate` (a commit or tree, or the files as they are now) against the commit `base`. One change at a time,
 * since each can keep the computer busy; `signal` also ends the wait for that.
 */
export function checkChange(options) {
  const { signal } = options;
  const turn = last;
  const mine = Promise.race([turn, signal && !signal.aborted ? once(signal, 'abort') : turn]).then(() => check(options));
  last = Promise.allSettled([turn, mine]);
  return mine;
}
