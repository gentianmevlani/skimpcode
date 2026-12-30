/**
 * Ability 1: `vibecheck.code_graph` (`deterministic`, `read_only`)
 *
 * Indexes a repository's modules, imports, exported symbols, test files, and content/blob
 * fingerprint while skipping `node_modules`, `.git`, and `dist*`.
 */
import { sha256Hex } from '../pack-schema.mjs';
import {
  classifyTestFiles,
  isIgnoredDirName,
  walkRepositoryFiles,
} from '../repo-walk.mjs';
import { getVibecheckVendor } from '../vendor-bridge.mjs';

function moduleBucketForPath(relPath) {
  if (!relPath.includes('/')) return '(root)';
  const parts = relPath.split('/');
  if (parts[0] === 'src' || parts[0] === 'app' || parts[0] === 'packages') {
    return parts.slice(0, Math.min(2, parts.length - 1 || 1)).join('/');
  }
  return parts[0];
}

function isFilteredOutPath(relPath, extraIgnoreSet) {
  const segments = String(relPath || '').split('/');
  return segments.slice(0, -1).some((seg) => isIgnoredDirName(seg, extraIgnoreSet));
}

export async function runVibecheckCodeGraph(input = {}) {
  const {
    repoRoot,
    ignoreDirs = [],
    include,
    exclude = [],
    entries,
    aliases,
  } = input;

  const walked = walkRepositoryFiles(repoRoot, { ignoreDirs });
  const extraIgnoreSet = new Set(ignoreDirs);
  const vc = await getVibecheckVendor();

  const mergedExclude = [
    '**/node_modules/**',
    '**/.git/**',
    '**/dist/**',
    '**/dist-*/**',
    '**/dist_*/**',
    '**/.next/**',
    '**/build/**',
    '**/coverage/**',
    '**/.turbo/**',
    ...ignoreDirs.map((d) => `**/${d}/**`),
    ...exclude,
  ];

  const graph = await vc.buildCodeGraph({
    projectRoot: walked.root,
    outputPath: null,
    ...(include ? { include } : {}),
    exclude: mergedExclude,
    ...(entries ? { entries } : {}),
    ...(aliases ? { aliases } : {}),
  });

  const rawSummary = vc.summarizeCodeGraph(graph);

  const fanInBySymbolId = new Map();
  for (const edge of graph.edges || []) {
    fanInBySymbolId.set(edge.target, (fanInBySymbolId.get(edge.target) || 0) + 1);
  }

  const files = (graph.files || [])
    .filter((f) => !isFilteredOutPath(f.path, extraIgnoreSet))
    .map((f) => ({
      path: f.path,
      language: f.language,
      sha256: walked.fingerprint.files[f.path] || f.sha256,
      size: f.size,
      imports: (f.imports || [])
        .map((imp) => ({
          specifier: imp.specifier,
          resolvedPath: imp.resolvedPath ?? null,
          names: [...(imp.names || [])].sort(),
          dynamic: Boolean(imp.dynamic),
          line: imp.line ?? 1,
        }))
        .sort((a, b) => a.line - b.line || a.specifier.localeCompare(b.specifier)),
      exports: [...(f.exports || [])].sort(),
      symbolCount: (f.symbols || []).length,
    }))
    .sort((a, b) => a.path.localeCompare(b.path));

  const imports = [];
  const unresolvedImports = [];
  for (const f of files) {
    for (const imp of f.imports) {
      const isLocal = imp.specifier.startsWith('./') || imp.specifier.startsWith('../') || imp.specifier.startsWith('/');
      const resolved = Boolean(imp.resolvedPath);
      const rec = {
        from: f.path,
        to: imp.resolvedPath,
        specifier: imp.specifier,
        names: imp.names,
        dynamic: imp.dynamic,
        line: imp.line,
        isLocal,
        resolved,
      };
      imports.push(rec);
      if (isLocal && !resolved) {
        unresolvedImports.push(rec);
      }
    }
  }

  const exportedSymbols = (graph.symbols || [])
    .filter((s) => s.exported && !isFilteredOutPath(s.file, extraIgnoreSet))
    .map((s) => ({
      id: s.id,
      name: s.name,
      kind: String(s.kind),
      file: s.file,
      line: Array.isArray(s.range) ? s.range[0] : 1,
      fanIn: fanInBySymbolId.get(s.id) || 0,
    }))
    .sort((a, b) => b.fanIn - a.fanIn || a.file.localeCompare(b.file) || a.line - b.line || a.name.localeCompare(b.name));

  const moduleMap = new Map();
  for (const f of files) {
    const id = moduleBucketForPath(f.path);
    const mod = moduleMap.get(id) || { id, files: 0, symbols: 0, exports: 0, filePaths: [] };
    mod.files += 1;
    mod.symbols += f.symbolCount;
    mod.exports += f.exports.length;
    mod.filePaths.push(f.path);
    moduleMap.set(id, mod);
  }
  const modules = [...moduleMap.values()]
    .map((m) => ({ ...m, filePaths: m.filePaths.sort() }))
    .sort((a, b) => a.id.localeCompare(b.id));

  const testFiles = classifyTestFiles(walked.files);
  const roots = (graph.roots || [])
    .filter((r) => !isFilteredOutPath(r.file, extraIgnoreSet))
    .map((r) => ({ id: r.id, kind: r.kind, label: r.label, file: r.file, source: r.source }))
    .sort((a, b) => a.file.localeCompare(b.file) || a.id.localeCompare(b.id));

  const coreOutput = {
    repoRoot: walked.root,
    vendorEngineMode: vc.vendorEngineMode || 'vendored',
    fingerprint: walked.fingerprint,
    modules,
    files,
    imports,
    unresolvedImports,
    exportedSymbols,
    testFiles,
    roots,
    reachability: {
      reachableFileCount: rawSummary.reachable?.files ?? 0,
      reachableSymbolCount: rawSummary.reachable?.symbols ?? 0,
      unreachableFiles: (rawSummary.unreachableFiles || [])
        .map((u) => u.path)
        .filter((p) => !isFilteredOutPath(p, extraIgnoreSet))
        .sort(),
      unknownCount: rawSummary.unknownCount ?? 0,
    },
    summary: {
      files: files.length,
      totalRepoFiles: walked.files.length,
      symbols: (graph.symbols || []).filter((s) => !isFilteredOutPath(s.file, extraIgnoreSet)).length,
      exportedSymbols: exportedSymbols.length,
      edges: rawSummary.edges || { imports: imports.length, references: 0, calls: 0, routeWires: 0, cliWires: 0 },
      unresolvedImportCount: unresolvedImports.length,
      parseErrors: (graph.meta?.errors || []).map((e) => ({
        file: e.file,
        line: e.line ?? null,
        message: e.message,
      })),
    },
    tokensUsed: 0,
    inferenceCalls: 0,
  };

  const evidenceHash = sha256Hex(coreOutput);
  const output = {
    ...coreOutput,
    evidenceHash,
  };

  Object.defineProperty(output, '_rawGraph', {
    value: graph,
    enumerable: false,
    configurable: true,
  });

  return output;
}
