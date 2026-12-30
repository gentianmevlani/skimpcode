// A worker only reads snapshots. The parent owns authority, deadlines and every disk mutation.
import { parentPort, workerData } from 'node:worker_threads';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';
import { lstatSync, realpathSync, readFileSync, readdirSync } from 'node:fs';
import { isProtectedEditPath, readEditText } from './edit-atomic.mjs';
import { stamp, current, digest, listing } from './edit-versions.mjs';
import { createCallerIndex } from './caller-index.mjs';
import { sourcePath } from './caller-query.mjs';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const lib = dirname(realpathSync(require.resolve('typescript')));
const root = workerData.root;
// Keep the extra compiler pass off small files and broad replacements.
// Both thresholds are lengths in TypeScript's UTF-16 coordinates.
const MIN_REGION_FILE = 64 * 1024;
const MAX_REGION_CHANGE = 4096;
const inside = (base, path) => path === base || path.startsWith(base + sep);
const fail = (code, reason) => {
  throw Object.assign(new Error(reason), { code });
};
const local = (path) => inside(root, path) && !path.includes(sep + 'node_modules' + sep);
const language = (file) => /\.[cm]?[jt]sx?$/i.test(file);
const message = (d) =>
  ts
    .flattenDiagnosticMessageText(d.messageText, ' ')
    .split(root + sep)
    .join('')
    .slice(0, 500);
const pathOf = (file) => relative(root, file).split(sep).join('/');
// Named declarations survive unrelated insertions. Anonymous siblings, such
// as two blocks declaring the same local, also need a lexical identity.
function diagnosticIdentity(sf, path, d, ordinals) {
  const names = [];
  const scope = [];
  let node = ts.getTokenAtPosition(sf, d.start ?? 0);
  while (node && node !== sf) {
    if (node.name && ts.isIdentifier(node.name)) names.push([node.kind, node.name.text]);
    else if (node.parent && !ts.isVariableStatement(node) && !ts.isVariableDeclarationList(node)) {
      // Include the path through expressions too. Two callbacks can each
      // be the first argument of a different call to the same function.
      if (!ordinals.has(node)) {
        const counts = new Map();
        ts.forEachChild(node.parent, sibling => {
          const index = counts.get(sibling.kind) ?? 0;
          ordinals.set(sibling, index);
          counts.set(sibling.kind, index + 1);
        });
      }
      scope.push([node.kind, ordinals.get(node)]);
    }
    node = node.parent;
  }
  const anchor = sf.text.slice(d.start, (d.start ?? 0) + (d.length ?? 0));
  const key = JSON.stringify([path, d.code, ts.flattenDiagnosticMessageText(d.messageText, ' '), names, anchor]);
  return { key, scope: JSON.stringify(scope), start: d.start ?? 0 };
}

let project;
let nextVersion = 0;
let nextView = 0;
let revision = 0;
let lastCheck;
let startup;

// A live worker can spend longer than the stall limit loading a large graph
// under contention. Report actual input and compiler work, never a heartbeat.
function advanced() {
  if (!startup) return;
  const now = performance.now();
  if (++startup.done === 1 || now - startup.sent >= 500) {
    startup.sent = now;
    parentPort.postMessage({ id: startup.id, progress: startup.done });
  }
}

// A completed alternative can be revisited after another proposal. Keep
// hashes only, scoped to the precise baseline object. A publication, new
// project or changed root set establishes a different baseline.
const alternatives = new WeakMap();
const MAX_ALTERNATIVES = 8;
const prepared = new WeakMap();
const constants = new WeakMap();

function rememberAlternative(baseline, key, after) {
  // A digest alone suffices only when adopting the overlay would keep the
  // entire source set and every existing diagnostic (including location).
  if (after.errors.length !== baseline.errors.length ||
      after.sources.size !== baseline.sources.size ||
      after.errors.some((d, i) => {
        const old = baseline.errors[i];
        return d.key !== old.key || d.scope !== old.scope || d.start !== old.start ||
          d.line !== old.line || d.column !== old.column;
      })) return;
  for (const file of after.sources) if (!baseline.sources.has(file)) return;
  let keys = alternatives.get(baseline);
  if (!keys) alternatives.set(baseline, keys = new Set());
  keys.delete(key);
  keys.add(key);
  if (keys.size > MAX_ALTERNATIVES) keys.delete(keys.values().next().value);
}

// TypeScript may ask for the change since any still-live snapshot, including
// a rejected overlay. Diff the actual UTF-16 strings, never the last edit list.
function changedRange(prior, text) {
  if (prior === text) return ts.unchangedTextChangeRange;
  const limit = Math.min(text.length, prior.length);
  let start = 0;
  let suffix = 0;
  while (start < limit && prior.charCodeAt(start) === text.charCodeAt(start)) start++;
  while (
    suffix < limit - start &&
    prior.charCodeAt(prior.length - 1 - suffix) === text.charCodeAt(text.length - 1 - suffix)
  ) suffix++;
  return ts.createTextChangeRange(
    ts.createTextSpan(start, prior.length - start - suffix),
    text.length - start - suffix,
  );
}

// A mutable local declared as "string | null" or "number | null" is
// narrowed by its initializer. Changing null to a primitive can break later
// uses, even in a different function. Check that change with the *whole*
// builder when a large file opens. Only the value of a widened literal can
// subsequently vary. Keep the exact surrounding bytes and type fixed.
function prepareLocals(p, file) {
  if (!p.baseline.sources.has(file) || p.baseline.errors.length || p.extraRoots.size) return;
  const before = p.readFile(file);
  if (!before || before.length < MIN_REGION_FILE || !/\.ts$/.test(file) || /\.d\.ts$/.test(file) ||
      /@ts-(?:ignore|expect-error|nocheck)/i.test(before)) return;
  let entries = prepared.get(p.baseline);
  if (!entries) prepared.set(p.baseline, entries = new Map());
  if (entries.has(file) || entries.size >= 2) return;
  const candidates = [], nullable = [];
  entries.set(file, candidates);
  const sf = ts.createSourceFile(file, before, ts.ScriptTarget.Latest, true);
  if (!ts.isExternalModule(sf) || sf.parseDiagnostics.length) return;
  function visit(node) {
    if (candidates.length >= 128) return;
    if (ts.isVariableStatement(node) && !node.modifiers && ts.isBlock(node.parent) &&
        (node.declarationList.flags & ts.NodeFlags.Let) && node.declarationList.declarations.length === 1) {
      const d = node.declarationList.declarations[0];
      // Ordinary, already widened primitive locals need no extra compiler run.
      const numeric = d.initializer && ts.isNumericLiteral(d.initializer);
      if (ts.isIdentifier(d.name) && d.initializer && (numeric || ts.isStringLiteral(d.initializer)) &&
          (!d.type || d.type.kind === (numeric ? ts.SyntaxKind.NumberKeyword : ts.SyntaxKind.StringKeyword))) {
        const start = d.initializer.getStart(sf), end = d.initializer.end;
        if (plainValue(before.slice(start, end), numeric)) candidates.push({ start, end, numeric });
      }
      if (nullable.length < 6 && ts.isIdentifier(d.name) && d.initializer?.kind === ts.SyntaxKind.NullKeyword &&
          d.type && ts.isUnionTypeNode(d.type) && d.type.types.length === 2 &&
          d.type.types.some(t => ts.isLiteralTypeNode(t) && t.literal.kind === ts.SyntaxKind.NullKeyword)) {
        const numeric = d.type.types.some(t => t.kind === ts.SyntaxKind.NumberKeyword);
        if (numeric || d.type.types.some(t => t.kind === ts.SyntaxKind.StringKeyword))
          nullable.push({ start: d.initializer.getStart(sf), end: d.initializer.end, numeric });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  for (const candidate of nullable) {
    const { start, end, numeric } = candidate;
    const after = before.slice(0, start) + (numeric ? '1' : '"x"') + before.slice(end);
    const edits = [{ path: pathOf(file), before, after }];
    try {
      p.update(edits, true);
      const checked = p.diagnostics([file]);
      if (!checked.errors.length && checked.sources.size === p.baseline.sources.size &&
          [...checked.sources].every(f => p.baseline.sources.has(f))) candidates.push(candidate);
    } finally {
      p.update(edits, false);
    }
  }
}

function plainValue(text, numeric) {
  if (text.length > MAX_REGION_CHANGE) return false;
  return numeric ? /^(?:0|[1-9][0-9]{0,14})$/.test(text) : /^(?:"[\w ./-]*"|'[\w ./-]*')$/.test(text);
}

function preparedLocal(p, edit) {
  if (edit.before === edit.after) return false;
  const candidates = prepared.get(p.baseline)?.get(join(root, edit.path));
  if (!candidates?.length) return false;
  const { span } = changedRange(edit.before, edit.after);
  const c = candidates.find(c => c.start <= span.start && c.end >= span.start + span.length);
  if (!c) return false;
  const end = c.end + edit.after.length - edit.before.length;
  return end > c.start && plainValue(edit.after.slice(c.start, end), c.numeric);
}

// After TypeScript checks a closed declaration, a new value of its exact
// primitive type cannot affect another statement. Reuse neither a name
// change nor an expression. No document or result is stored here.
function constantKey(edit) {
  const size = edit.after.length - edit.before.length;
  if (size <= 0 || size > MAX_REGION_CHANGE || !edit.after.startsWith(edit.before)) return;
  const match = /^(\r?\n[ \t]*const [a-zA-Z][a-zA-Z0-9_]*: *(number|string) *= *)([^;]+)(;\s*)$/.exec(
    edit.after.slice(edit.before.length));
  if (match && plainValue(match[3], match[2] === 'number'))
    return digest(JSON.stringify([edit.path, match[1], match[4]]));
}

// A new, private binding in an external module cannot change the meaning
// of existing statements if it captures no names and reads no other value.
// Require a complete statement at EOF. Check the addition in its actual
// program below, with the original file's binding and compiler options.
function independentConstant(sf, edit, options) {
  if (options.noUnusedLocals || options.allowUnreachableCode === false ||
      options.declaration || options.composite || options.outFile ||
      !(options.target >= ts.ScriptTarget.ES2015) || !ts.isExternalModule(sf) || sf.scriptKind !== ts.ScriptKind.TS ||
      sf.commentDirectives?.length || sf.text.length - edit.before.length > MAX_REGION_CHANGE ||
      !sf.text.startsWith(edit.before) || !/^\r?\n/.test(sf.text.slice(edit.before.length))) return;
  const statement = sf.statements.at(-1);
  if (!statement || !ts.isVariableStatement(statement) || statement.modifiers ||
      statement.getStart(sf) < edit.before.length || statement.pos > edit.before.length ||
      !/^\s*$/.test(sf.text.slice(edit.before.length, statement.getStart(sf))) ||
      !/^\s*$/.test(sf.text.slice(statement.end)) ||
      statement.declarationList.flags !== ts.NodeFlags.Const || statement.declarationList.declarations.length !== 1) return;
  const [d] = statement.declarationList.declarations;
  if (!ts.isIdentifier(d.name) || !d.type || !d.initializer ||
      ![ts.SyntaxKind.StringKeyword, ts.SyntaxKind.NumberKeyword, ts.SyntaxKind.BooleanKeyword].includes(d.type.kind) ||
      ![ts.SyntaxKind.NumericLiteral, ts.SyntaxKind.StringLiteral, ts.SyntaxKind.TrueKeyword,
        ts.SyntaxKind.FalseKeyword].includes(d.initializer.kind)) return;
  // Check decoded identifiers too. A unicode escape can refer to the new
  // name without containing its spelling. Leave compiler helper names alone.
  const name = d.name.text;
  if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(name) || ts.stringToToken(name) !== undefined ||
      ['eval', 'arguments', 'exports', 'require', 'module'].includes(name) || edit.before.includes(name)) return;
  const references = n => (ts.isIdentifier(n) && n.text === name) || ts.forEachChild(n, references);
  if (sf.statements.some(n => n !== statement && references(n))) return;
  return statement;
}

function snapshotOf(text) {
  const snapshot = ts.ScriptSnapshot.fromString(text);
  snapshot.getChangeRange = (old) => {
    const prior = old.getText(0, old.getLength());
    return changedRange(prior, text);
  };
  return snapshot;
}

// Record all files involved in resolution, including missing modules. Never load a
// project's TS installation, compiler plugins or scripts into the worker.
function makeProject(config, view = { files: new Map(), directories: new Map(), id: ++nextView }) {
  const { files, directories } = view;
  const documents = new Map(), changes = new Map();
  const versions = new Map();
  const ancestors = new Map();
  function clearAncestors() {
    for (const parent of ancestors.values()) parent.dispose();
    ancestors.clear();
  }
  // All version-map mutations go through this function. A worker may omit
  // the maps only when the parent has exactly this immutable copy already.
  function record(table, path, value) {
    if (table.has(path) && table.get(path) === value) return;
    table.set(path, value);
    view.id = ++nextView;
  }
  const observe = (input) => {
    const file = resolve(root, input);
    if (!inside(root, file) && !inside(lib, file)) return undefined;
    if (!files.has(file)) {
      const version = stamp(file);
      if (version !== null) {
        const real = realpathSync(file);
        if (!inside(root, real) && !inside(lib, real))
          fail('EXTERNAL_SOURCE', 'A project input resolves outside the workspace.');
      }
      record(files, file, version);
    }
    return files.get(file);
  };
  const fileExists = (input) => {
    const file = resolve(root, input);
    if (changes.has(file)) return changes.get(file) !== null;
    const version = observe(file);
    return Boolean(version && !version.startsWith('d:'));
  };
  const readFile = (input) => {
    const file = resolve(root, input);
    if (changes.has(file)) return changes.get(file) ?? undefined;
    if (!fileExists(file)) return undefined;
    if (!documents.has(file)) {
      // A resolution probe can predate this first read by many turns.
      const real = realpathSync(file);
      if (!inside(root, real) && !inside(lib, real))
        fail('EXTERNAL_SOURCE', 'A project input resolves outside the workspace.');
      if (inside(root, file) && (isProtectedEditPath(pathOf(file)) || isProtectedEditPath(pathOf(real))))
        fail('PROTECTED_SOURCE', 'Project requires a protected input.');
      if (files.get(file) !== stamp(file)) fail('STALE', 'A source changed before being read.');
      const text = readFileSync(file, 'utf8');
      if (files.get(file) !== stamp(file)) fail('STALE', 'A source changed while being read.');
      documents.set(file, text);
      versions.set(file, ++nextVersion);
      advanced();
    }
    return documents.get(file);
  };
  const directoryExists = (input) => {
    const dir = resolve(root, input);
    if (observe(dir)?.startsWith('d:')) return true;
    for (const [file, text] of changes) if (text !== null && inside(dir, file)) return true;
    return false;
  };
  function entries(dir) {
    dir = resolve(root, dir);
    const result = { files: [], directories: [] };
    if (!observe(dir)?.startsWith('d:')) return result;
    const names = listing(dir);
    if (directories.has(dir) && directories.get(dir) !== names)
      fail('STALE', 'A project directory changed during type checking.');
    record(directories, dir, names);
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      if (item.isDirectory()) result.directories.push(item.name);
      else if (item.isFile()) result.files.push(item.name);
      else if (item.isSymbolicLink() && language(item.name))
        fail('SYMLINK_SOURCE', 'Symlinked project sources need manual verification.');
    }
    return result;
  }
  // Match include/exclude patterns against the proposed tree without staging
  // new files or mutating the recorded directory listings.
  function proposedEntries(dir) {
    const result = entries(dir);
    dir = resolve(root, dir);
    for (const [file, text] of changes) {
      if (!inside(dir, file)) continue;
      const [name, child] = relative(dir, file).split(sep);
      if (child) {
        if (text !== null && !result.directories.includes(name)) result.directories.push(name);
      } else if (text === null) result.files = result.files.filter((entry) => entry !== name);
      else if (!result.files.includes(name)) result.files.push(name);
    }
    return result;
  }
  const host = {
    useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
    fileExists,
    directoryExists,
    readFile,
    getCurrentDirectory: () => root,
    getDirectories: (path) => entries(path).directories,
    realpath: (path) => (observe(path) ? realpathSync(resolve(root, path)) : path),
    readDirectory: (dir, ext, excludes, includes, depth) =>
      ts.matchFiles(dir, ext, excludes, includes, ts.sys.useCaseSensitiveFileNames, root, depth, proposedEntries, (p) => p),
  };
  const base = config ? dirname(config) : root;
  let json = {
    compilerOptions: {
      strict: true,
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'Bundler',
      allowJs: true,
      checkJs: true,
      types: [],
      skipLibCheck: true,
    },
    exclude: ['node_modules', '.git', 'dist', 'build', 'coverage'],
  };
  if (config) {
    const parsed = ts.readConfigFile(config, readFile);
    if (parsed.error) fail('CONFIG_ERROR', message(parsed.error));
    json = parsed.config;
  }
  function parseProject() {
    const parsed = ts.parseJsonConfigFileContent(structuredClone(json), host, base, undefined, config);
    const error = parsed.errors.find((d) => d.category === ts.DiagnosticCategory.Error && d.code !== 18003);
    if (error) fail('CONFIG_ERROR', message(error));
    return parsed;
  }
  const parsed = parseProject();
  if (parsed.projectReferences?.length || parsed.options.noCheck)
    fail('UNSUPPORTED_PROJECT', 'Project references or disabled type checking require a separate build.');
  const configInputs = new Set(documents.keys());
  const options = { ...parsed.options, noEmit: true, assumeChangesOnlyAffectDirectDependencies: false };
  const roots = new Set(parsed.fileNames.map((p) => resolve(p)));
  const hadConfiguredFiles = roots.size > 0;
  const required = new Set((parsed.raw.files ?? []).map((p) => resolve(base, p)));
  if ([...roots].some((f) => !inside(root, f)))
    fail('EXTERNAL_SOURCE', 'The configuration includes files outside the workspace.');
  // An empty project still needs its standard library warm before the first file.
  if (!options.noLib && ![...roots].some(fileExists)) {
    for (const name of options.lib ?? [ts.getDefaultLibFileName(options)]) roots.add(join(lib, name));
  }
  let topology = false;
  let configuredRoots;
  const snapshots = new Map();
  const serviceHost = {
    ...host,
    createHash: digest,
    useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
    getDefaultLibFileName: (opts) => ts.getDefaultLibFilePath(opts),
    getCompilationSettings: () => options,
    getScriptFileNames: () => (configuredRoots ?? [...roots]).filter(fileExists),
    getScriptVersion: (f) => {
      if (!versions.has(f)) f = resolve(root, f);
      if (!versions.has(f)) readFile(f);
      return String(versions.get(f) ?? 0);
    },
    getScriptSnapshot: (f) => {
      if (!versions.has(f)) f = resolve(root, f);
      const previous = snapshots.get(f);
      if (previous && previous.version === versions.get(f)) return previous.snapshot;
      const text = readFile(f);
      if (text === undefined) return undefined;
      const snapshot = snapshotOf(text);
      snapshots.set(f, { version: versions.get(f), snapshot });
      return snapshot;
    },
    getProjectVersion: () => String(revision),
    hasInvalidatedResolutions: (path) => topology && local(path),
  };
  const service = ts.createLanguageService(serviceHost);
  const lookup = createCallerIndex(ts, (file) => {
    if (!local(file)) return;
    const path = pathOf(file);
    const safe = sourcePath(path) && !isProtectedEditPath(path) && realpathSync(file) === file &&
      lstatSync(file).nlink === 1;
    return { path, safe };
  });
  function update(edits, overlay) {
    let rootsMayChange = false;
    for (const edit of edits) {
      const file = join(root, edit.path);
      if (overlay) changes.set(file, edit.after);
      else {
        changes.delete(file);
        snapshots.delete(file);
      }
      if ((language(file) || /\.json$/i.test(file)) && (edit.before === null || edit.after === null)) {
        topology = true;
        rootsMayChange = true;
      }
      versions.set(file, ++nextVersion);
    }
    revision++;
    return rootsMayChange;
  }
  function localErrors(diagnostics) {
    const all = [];
    const ordinals = new WeakMap();
    for (const d of diagnostics) {
      if (d.category !== ts.DiagnosticCategory.Error) continue;
      const sf = d.file;
      if (!sf) fail('CONFIG_ERROR', message(d));
      if (!local(sf.fileName)) continue;
      const path = pathOf(sf.fileName);
      const { line, character } = sf.getLineAndCharacterOfPosition(d.start ?? 0);
      all.push({
        path,
        code: d.code,
        line: line + 1,
        column: character + 1,
        message: message(d),
        ...diagnosticIdentity(sf, path, d, ordinals),
      });
    }
    return all;
  }

  // A clean region alone proves nothing. Reuse existing statements only
  // with a closed, non-capturing declaration and complete statement coverage.
  // Always size this range against the baseline, not a rejected overlay.
  function checkChange(program, edit) {
    if (!edit || edit.before === null || edit.after === null ||
        (edit.before.length < MIN_REGION_FILE && !constantKey(edit)) ||
        edit.before === edit.after || !/\.[cm]?tsx?$/i.test(edit.path)) return;
    const file = join(root, edit.path);
    const sf = program.getSourceFile(file);
    if (!sf || sf.isDeclarationFile || sf.checkJsDirective?.enabled === false || sf.text !== edit.after ||
        !instance.baseline.sources.has(file)) return;
    const syntax = program.getSyntacticDiagnostics(sf);
    if (syntax.length) {
      const rejected = newErrors(instance.baseline, { errors: localErrors(syntax) }, [edit]);
      // Existing parse errors make a partial semantic check ambiguous.
      return rejected.length ? { rejected, diagnosticScope: 'syntax' } : undefined;
    }
    if (typeof service.getRegionSemanticDiagnostics !== 'function') return;
    const { span, newLength } = changedRange(edit.before, edit.after);
    if (!newLength || Math.max(span.length, newLength) > MAX_REGION_CHANGE) return;
    const result = service.getRegionSemanticDiagnostics(file, [{ pos: span.start, end: span.start + newLength }]);
    if (!result?.spans?.length) return;
    if (!result.diagnostics.length && !instance.baseline.errors.length) {
      const isolated = independentConstant(sf, edit, options);
      if (isolated && result.spans.some(s => s.start <= isolated.getStart(sf) && s.start + s.length >= isolated.end) &&
          !program.getGlobalDiagnostics().length) {
        return { errors: [], sources: instance.baseline.sources, diagnosticReuse: 'unchanged-statements' };
      }
    }
    if (!result.diagnostics.length) return;
    const errors = localErrors(result.diagnostics.filter(d => d.file === sf && result.spans.some(
      range => d.start >= range.start && d.start < range.start + range.length,
    )));
    const rejected = newErrors(instance.baseline, { errors }, [edit]);
    if (rejected.length) return { rejected, diagnosticScope: 'region' };
  }

  let builder;
  function diagnostics(targets, edit) {
    const program = service.getProgram();
    advanced();
    topology = false;
    if (!program) fail('NO_PROGRAM', 'TypeScript could not load this project.');
    const projectError = [...program.getOptionsDiagnostics(), ...program.getGlobalDiagnostics()].find(
      (d) => d.category === ts.DiagnosticCategory.Error,
    );
    if (projectError) fail('CONFIG_ERROR', message(projectError));
    const early = checkChange(program, edit);
    if (early) return early;

    // Reuse the compiler's own affected-file and signature tracking. Request all
    // diagnostics, including those from transitive importers of a changed module.
    // Prime declaration signatures during warmup. The initial builder alone
    // would use file versions and invalidate importers on the first private edit.
    // A .d.ts can omit private member types (observable through indexed
    // access) or entire @internal exports. Invalidate consumers whenever
    // TypeScript recomputes a lossy signature, even if its text is identical.
    const generation = revision;
    const signatureHost = {
      ...serviceHost,
      createHash: text => options.stripInternal || /\bprivate\b/.test(text)
        ? generation + ':' + digest(text) : digest(text),
    };
    if (!builder) {
      const initial = ts.createSemanticDiagnosticsBuilderProgram(program, signatureHost);
      builder = ts.createSemanticDiagnosticsBuilderProgram(program, signatureHost, initial, []);
    } else {
      builder = ts.createSemanticDiagnosticsBuilderProgram(program, signatureHost, builder);
    }
    // The builder drains this same queue in getSemanticDiagnostics(). Keep
    // its final all-file read, including reused diagnostics. An outFile
    // project can return a single whole-program result, so leave it alone.
    if (startup && !options.outFile) {
      while (builder.getSemanticDiagnosticsOfNextAffectedFile()) advanced();
    }
    const diagnostics = [...program.getSyntacticDiagnostics(), ...builder.getSemanticDiagnostics()];
    // A project that emits declarations must be able to describe its exports.
    // Match TypeScript's pre-emit checks even though the overlay writes nothing.
    if (options.declaration || options.composite) {
      for (const diagnostic of program.getDeclarationDiagnostics()) diagnostics.push(diagnostic);
    }
    const all = localErrors(ts.sortAndDeduplicateDiagnostics(diagnostics));
    // Resolving a newly used global (for example IterableIterator) can create
    // fileless errors during region checks or builder signature computation.
    // The builder may omit those from the returned per-file diagnostics.
    const globalError = program.getGlobalDiagnostics().find(d => d.category === ts.DiagnosticCategory.Error);
    if (globalError) fail('CONFIG_ERROR', message(globalError));
    for (const file of targets) {
      if (!fileExists(file)) continue;
      const sf = program.getSourceFile(file);
      if (!sf || sf.checkJsDirective?.enabled === false)
        fail('UNCHECKED_SOURCE', 'A proposed file is outside the checked program or disables checking.');
    }
    return { errors: all, sources: new Set(program.getSourceFiles().map((sf) => sf.fileName)) };
  }
  const instance = {
    config,
    view,
    record,
    roots,
    extraRoots: new Set(),
    readFile,
    update,
    diagnostics,
    callers: (query) => lookup(service.getProgram(), query),
    proposedRoots(targets) {
      // Adding thing.ts can hide thing.tsx. Deleting thing.ts can expose it.
      // Ask TypeScript to apply extension priority to the proposed tree.
      const files = parseProject().fileNames;
      if (config && hadConfiguredFiles && !files.length)
        fail('EMPTY_PROJECT', 'Removing every configured source requires a separate build.');
      const extra = targets.filter(file => fileExists(file) && !files.includes(file));
      return { files, extra };
    },
    diagnosticsForRoots(files, targets) {
      configuredRoots = files;
      revision++;
      try {
        return diagnostics(targets);
      } finally {
        configuredRoots = undefined;
        revision++;
      }
    },
    versions,
    options,
    configInputs,
    required,
    ancestors,
    dispose() {
      clearAncestors();
      service.dispose();
    },
    sync(edits, after, fromHost = false) {
      clearAncestors();
      // Only publish an overlay as the next baseline after the parent confirms disk commit.
      for (const { path, before, after: text } of edits) {
        if (before === null || text === null) return false;
        const file = join(root, path);
        const version = stamp(file);
        if (!version || readEditText(root, path) !== text || version !== stamp(file)) return false;
        record(files, file, version);
        documents.set(file, text);
        versions.set(file, ++nextVersion);
      }
      revision++;
      instance.baseline = after;
      instance.configured = after.configured ?? after;
      // Host publication already checked the inputs. Native adoption happens
      // outside that transaction and must validate every other input here.
      return fromHost || current(view);
    },
  };
  return instance;
}

function nearestConfig(file, probes) {
  for (let dir = dirname(file); inside(root, dir); dir = dirname(dir)) {
    for (const name of ['tsconfig.json', 'jsconfig.json']) {
      const config = join(dir, name);
      const version = stamp(config);
      probes.set(config, version);
      if (version) return config;
    }
    if (dir === root) break;
  }
  return null;
}

// An enclosing project can import a nested source, even when it excludes
// that folder from its own root list. Keep its configured program in this
// worker. Sharing the version map includes parent inputs in every final
// freshness check, including on an exact repeat or a native publication.
function enclosingConfigs(config, probes) {
  const parents = [];
  while (config && dirname(config) !== root) {
    config = nearestConfig(join(dirname(dirname(config)), 'index.ts'), probes);
    if (config) parents.push(config);
  }
  return parents;
}

function checkAncestor(p, edits) {
  for (const edit of edits) {
    const file = join(root, edit.path);
    if (p.configInputs.has(file)) fail('CONFIG_EDIT', 'An inherited configuration requires an independent build.');
    if (p.required.has(file) && edit.after === null)
      fail('REQUIRED_FILE', 'A file required by the project would be missing.');
    if ((p.readFile(file) ?? null) !== edit.before) fail('STALE', 'An enclosing project has a different input.');
  }
  try {
    const changedRoots = p.update(edits, true);
    const after = changedRoots ? p.diagnosticsForRoots(p.proposedRoots([]).files, []) : p.diagnostics([]);
    return newErrors(p.baseline, after, edits);
  } finally {
    p.update(edits, false);
  }
}
function reset() {
  project?.dispose();
  project = undefined;
  lastCheck = undefined;
}
// An overlay on already loaded documents can use the immutable snapshot
// speculatively. Validate the entire view after diagnostics before returning
// either answer. A changed dependency then yields STALE, never an approval.
// Rebuild upfront for topology changes, warmup or native publication.
function canOverlay(p, edits) {
  if (!edits.length || !p.baseline) return false;
  const unchanged = (path) => {
    const file = resolve(root, path);
    return p.view.files.has(file) && p.view.files.get(file) === stamp(file);
  };
  return edits.every(({ path, before, after }) =>
    before !== null && after !== null && p.baseline.sources.has(resolve(root, path)) && unchanged(path),
  ) && (!lastCheck || lastCheck.edits.every(({ path }) => unchanged(path)));
}

function newErrors(before, after, edits) {
  if (!after.errors.length) return [];
  // Outside the replaced span, compare exact positions in the original
  // document. A new sibling can shift an old error without changing it.
  // Inside the replacement, use lexical identity rather than offsets.
  const ranges = new Map();
  if (before.errors.length) {
    for (const { path, before: original, after: proposed } of edits) {
      if (original !== null && proposed !== null && original !== proposed)
        ranges.set(path, changedRange(original, proposed));
    }
  }
  function identity(d, proposed) {
    const range = ranges.get(d.path);
    let start = d.start;
    if (range && start >= range.span.start) {
      const length = proposed ? range.newLength : range.span.length;
      if (start < range.span.start + length) return d.scope + ':' + d.key;
      if (proposed) start += range.span.length - range.newLength;
    }
    return start + ':' + d.key;
  }
  const baseline = new Map();
  for (const d of before.errors) {
    const key = identity(d, false);
    baseline.set(key, (baseline.get(key) ?? 0) + 1);
  }
  const diagnostics = [];
  for (const d of after.errors) {
    const location = identity(d, true);
    const count = baseline.get(location) ?? 0;
    if (count) baseline.set(location, count - 1);
    else {
      const { key, scope, start, ...visible } = d;
      diagnostics.push(visible);
    }
  }
  return diagnostics;
}

function check(id, paths, edits, query, prepare = true) {
  const inputs = paths.filter((p) => language(p) || /\.json$/i.test(p)).map((path) => resolve(root, path));
  const requested = inputs.filter(language);
  const probes = new Map();
  const configs = new Set(
    (inputs.length ? inputs : [join(root, 'index.ts')]).map((file) => nearestConfig(file, probes)),
  );
  if (configs.size !== 1) fail('MULTIPLE_PROJECTS', 'A patch crosses TypeScript configurations.');
  const [config] = configs;
  const ancestors = query ? [] : enclosingConfigs(config, probes);
  if (project && config !== project.config) reset();
  if (project && !canOverlay(project, edits) && !current(project.view)) {
    // A CLI may have applied a previously checked buffer itself. Reuse it only
    // after exact readback and validation of every other version.
    if (!lastCheck || !project.sync(lastCheck.edits, lastCheck.after)) reset();
    lastCheck = undefined;
  }
  const warm = Boolean(project);
  project ??= makeProject(config);
  const p = project;
  for (const [file, version] of probes) {
    if (p.view.files.has(file) && p.view.files.get(file) !== version) fail('STALE', 'Project configuration changed.');
    p.record(p.view.files, file, version);
  }
  for (const file of requested) {
    if (/\.[cm]?jsx?$/i.test(file) && !p.options.checkJs)
      fail('UNCHECKED_JS', 'The selected project does not enable checkJs.');
  }
  // A configured root often imports the file opened in the editor. Resolve
  // that graph first. Supplementary files are scoped to the current request:
  // their ambient declarations must never leak into another proposal.
  if ([...p.extraRoots].some((file) => query || !requested.includes(file))) {
    for (const file of p.extraRoots) p.roots.delete(file);
    p.extraRoots.clear();
    p.baseline = undefined;
    lastCheck = undefined;
    revision++;
  }
  p.baseline ??= p.diagnostics([]);
  if (!p.extraRoots.size) p.configured = p.baseline;
  // A declaration path selects a project. It must never add a file that the
  // configured graph didn't check, even if a previous edit opened it.
  if (query) return {
    ...p.callers(query), warm, revision, baselineErrors: p.baseline.errors.length, view: p.view,
  };
  for (const parent of ancestors) {
    if (p.ancestors.has(parent)) continue;
    const enclosing = makeProject(parent, p.view);
    p.ancestors.set(parent, enclosing);
    enclosing.baseline = enclosing.diagnostics([]);
  }
  const additional = requested.filter((file) => !p.roots.has(file) && !p.baseline.sources.has(file));
  if (additional.length) {
    for (const file of additional) {
      p.roots.add(file);
      p.extraRoots.add(file);
    }
    lastCheck = undefined;
    revision++;
    p.baseline = p.diagnostics(requested);
  }
  const baseVersions = {};
  for (const edit of edits) {
    const file = resolve(root, edit.path);
    if (p.configInputs.has(file)) fail('CONFIG_EDIT', 'An inherited configuration requires an independent build.');
    if (p.required.has(file) && edit.after === null)
      fail('REQUIRED_FILE', 'A file required by the project would be missing.');
    if (p.options.skipLibCheck && /\.d\.[cm]?ts$/i.test(file))
      fail('UNCHECKED_DECLARATION', 'This project skips declaration checking.');
    if ((p.readFile(file) ?? null) !== edit.before) fail('STALE', 'An edit no longer matches its input document.');
    baseVersions[edit.path] = p.versions.get(file) ?? 0;
  }
  if (!edits.length) {
    if (prepare) {
      try {
        for (const file of requested) prepareLocals(p, file);
      } catch {
        // Optional preparation cannot poison the active compiler or make a
        // healthy project unavailable. Rebuild the real baseline once.
        reset();
        return check(id, paths, edits, query, false);
      }
    }
    return { status: 'READY', warm, baselineErrors: p.baseline.errors.length, revision, view: p.view };
  }
  const key = !p.extraRoots.size && edits.every(e =>
    e.before !== null && e.after !== null && p.baseline.sources.has(resolve(root, e.path)))
    ? digest(JSON.stringify(edits)) : undefined;
  const reused = key && alternatives.get(p.baseline)?.has(key);
  const localReuse = key && !reused && edits.length === 1 && preparedLocal(p, edits[0]);
  const addition = key && !reused && edits.length === 1 && constantKey(edits[0]);
  const constantReuse = addition && constants.get(p.baseline)?.has(addition);
  let after, proposedVersions, diagnostics;
  let baseline = p.baseline;
  let checkedFiles = p.roots.size;
  try {
    const rootsMayChange = p.update(edits, true);
    const proposed = rootsMayChange || p.extraRoots.size ? p.proposedRoots(requested) : undefined;
    // Preserve fresh versions and the normal commit handshake on a hit.
    // The parent always revalidates the complete view and runs contracts.
    if (reused || localReuse || constantReuse) after = { sources: p.baseline.sources, errors: p.baseline.errors };
    else if (proposed) {
      const files = proposed.files.concat(proposed.extra);
      checkedFiles = files.length;
      // A previously excluded editor buffer may now be a configured root.
      // Its errors were absent from the original configured project.
      if (!proposed.extra.length) baseline = p.configured;
      after = p.diagnosticsForRoots(files, requested);
    } else after = p.diagnostics(requested, edits.length === 1 ? edits[0] : undefined);
    diagnostics = after.rejected ?? newErrors(baseline, after, edits);
    if (!diagnostics.length && proposed?.extra.length && proposed.files.length) {
      // An explicitly opened, excluded script must never supply declarations
      // that make the configured project look clean.
      after.configured = p.diagnosticsForRoots(proposed.files, []);
      diagnostics = newErrors(p.configured, after.configured, edits);
      if (diagnostics.length) baseline = p.configured;
    }
    proposedVersions = Object.fromEntries(edits.map((e) => [e.path, p.versions.get(join(root, e.path))]));
  } finally {
    p.update(edits, false);
  }
  for (const parent of p.ancestors.values()) {
    if (diagnostics.length) break;
    diagnostics = checkAncestor(parent, edits);
    if (diagnostics.length) baseline = parent.baseline;
  }
  const status = diagnostics.length ? 'REJECTED' : 'CHECKED';
  if (addition && status === 'CHECKED' && after.diagnosticReuse === 'unchanged-statements') {
    let keys = constants.get(p.baseline);
    if (!keys) constants.set(p.baseline, keys = new Set());
    if (keys.size < MAX_ALTERNATIVES) keys.add(addition);
  }
  if (key && status === 'CHECKED') rememberAlternative(p.baseline, key, after);
  // These are provisional. Only the parent can confirm freshness against
  // the returned view, issue evidence or authorize a write.
  lastCheck = diagnostics.length ? undefined : { id, edits, after };
  return {
    status,
    warm,
    revision,
    baseVersions,
    proposedVersions,
    ...(reused ? { diagnosticReuse: 'alternative' } : {}),
    ...(localReuse || constantReuse ? { diagnosticReuse: 'initializer' } : {}),
    ...(after.diagnosticReuse ? { diagnosticReuse: after.diagnosticReuse } : {}),
    ...(after.diagnosticScope ? { diagnosticScope: after.diagnosticScope } : {}),
    diagnostics: diagnostics.slice(0, 12),
    count: diagnostics.length,
    baselineErrors: baseline.errors.length,
    checkedFiles,
    view: p.view,
  };
}
parentPort.on('message', ({ id, op, paths, edits, viewId, query }) => {
  try {
    if (op === 'invalidate') return reset();
    if (op === 'sync') {
      if (project && lastCheck?.id === id && !project.sync(lastCheck.edits, lastCheck.after, true)) reset();
      lastCheck = undefined;
      return;
    }
    const start = performance.now();
    if (op === 'check' && !edits.length) startup = { id, done: 0, sent: start };
    if (op === 'callers' && (!query || edits.length || (query.path !== null && !sourcePath(query.path))))
      fail('INVALID_QUERY', 'Caller lookup requires a symbol and optional relative TypeScript path.');
    const result = op === 'callers' ? check(id, query.path ? [query.path] : [], [], query) : check(id, paths, edits);
    if (result.view && result.view.id === viewId) {
      result.viewId = viewId;
      delete result.view;
    }
    parentPort.postMessage({ id, ...result, workerMs: performance.now() - start });
  } catch (error) {
    reset();
    if (op !== 'sync')
      parentPort.postMessage({
        id,
        status: error.code === 'STALE' ? 'STALE' : 'UNVERIFIED',
        code: error.code || 'LANGUAGE_ERROR',
        reason: error.code ? error.message.split(root).join('.') : 'Could not check project diagnostics.',
      });
  } finally {
    startup = undefined;
  }
});
