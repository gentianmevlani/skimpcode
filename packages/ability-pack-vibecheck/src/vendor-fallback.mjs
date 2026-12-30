/**
 * Pure-Node Stdlib Fallback Implementation for `@wholestack/vibecheck`
 * (`src/vendor-fallback.mjs`).
 *
 * Used automatically (without blocking/hanging) when `vendor/@wholestack/vibecheck/index.mjs`
 * is an evicted iCloud dataless stub (`statSync().blocks === 0`) or absent in an isolated
 * package tarball. Provides deterministic code graph indexing, import/export resolution,
 * reverse-import impact analysis, static security/reliability scanning, and health scoring.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import {
  DEFAULT_IGNORE_DIRS,
  SOURCE_FILE_RE,
  TEST_FILE_RE,
  walkRepositoryFiles,
} from './repo-walk.mjs';

export const FALLBACK_VIBECHECK_ENGINES = Object.freeze([
  'security',
  'credentials',
  'error-handling',
  'incomplete-impl',
  'ghost-route',
  'config-hygiene',
]);

function detectLanguage(rel) {
  if (/\.tsx$/i.test(rel)) return 'tsx';
  if (/\.jsx$/i.test(rel)) return 'jsx';
  if (/\.m?ts$/i.test(rel) || /\.cts$/i.test(rel)) return 'typescript';
  if (/\.(?:m|c)?js$/i.test(rel)) return 'javascript';
  if (/\.json$/i.test(rel)) return 'json';
  if (/\.ya?ml$/i.test(rel)) return 'yaml';
  return 'unknown';
}

function lineNumberAt(text, idx) {
  let line = 1;
  for (let i = 0; i < idx && i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function parseImportNames(clause) {
  if (!clause) return [];
  const trimmed = clause.trim();
  const names = [];
  const namedMatch = /\{([\s\S]*?)\}/.exec(trimmed);
  if (namedMatch) {
    for (const part of namedMatch[1].split(',')) {
      const clean = part.trim().replace(/^type\s+/, '');
      if (!clean) continue;
      const orig = clean.split(/\s+as\s+/)[0]?.trim();
      if (orig) names.push(orig);
    }
  }
  const nsMatch = /\*\s+as\s+\w+/.exec(trimmed);
  if (nsMatch) names.push('*');
  const withoutNamedOrNs = trimmed.replace(/\{[\s\S]*?\}/g, '').replace(/\*\s+as\s+\w+/g, '').replace(/,/g, '').trim();
  if (withoutNamedOrNs && !withoutNamedOrNs.startsWith('type ')) {
    names.push('default');
  }
  return [...new Set(names)];
}

function resolveModulePath(root, fromRel, specifier, fileSet, aliases = {}) {
  let candidateBase = null;
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    candidateBase = posix.normalize(posix.join(posix.dirname(fromRel), specifier));
  } else {
    for (const [prefix, target] of Object.entries(aliases || {})) {
      if (specifier.startsWith(prefix)) {
        const rest = specifier.slice(prefix.length);
        candidateBase = posix.normalize(posix.join(target, rest));
        break;
      }
    }
  }
  if (!candidateBase) return null;

  const probeList = [
    candidateBase,
    `${candidateBase}.ts`,
    `${candidateBase}.tsx`,
    `${candidateBase}.js`,
    `${candidateBase}.mjs`,
    `${candidateBase}.cjs`,
    `${candidateBase}.jsx`,
    `${candidateBase}/index.ts`,
    `${candidateBase}/index.tsx`,
    `${candidateBase}/index.js`,
    `${candidateBase}/index.mjs`,
  ];

  // Also handle ESM `.js` imports pointing to `.ts`/`.tsx`
  if (candidateBase.endsWith('.js')) {
    const stem = candidateBase.slice(0, -3);
    probeList.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.mjs`);
  }

  for (const cand of probeList) {
    if (fileSet.has(cand) || existsSync(join(root, cand))) {
      return cand;
    }
  }
  return null;
}

function parseSourceImportsAndExports(rel, text, root, fileSet, aliases) {
  const imports = [];
  const symbols = [];
  const exports = [];

  // Static ES imports: import X from 'spec'; import 'spec';
  const staticImportRe = /^\s*import\s+(?:([\s\S]*?)\s+from\s+)?['"]([^'"]+)['"]/gm;
  for (const m of text.matchAll(staticImportRe)) {
    const clause = m[1] || '';
    const specifier = m[2];
    const line = lineNumberAt(text, m.index);
    const resolvedPath = resolveModulePath(root, rel, specifier, fileSet, aliases);
    imports.push({
      specifier,
      resolvedPath,
      names: parseImportNames(clause),
      dynamic: false,
      line,
    });
  }

  // Dynamic import('spec') and require('spec')
  const dynRe = /\b(?:import|require)\(\s*(['"])([^'"]+)\1\s*\)/g;
  for (const m of text.matchAll(dynRe)) {
    const specifier = m[2];
    const line = lineNumberAt(text, m.index);
    const resolvedPath = resolveModulePath(root, rel, specifier, fileSet, aliases);
    imports.push({
      specifier,
      resolvedPath,
      names: ['*'],
      dynamic: m[0].startsWith('import'),
      line,
    });
  }

  // Exported declarations
  const seenSyms = new Set();
  const addSym = (name, kind, line, exported) => {
    const id = seenSyms.has(`${rel}#${name}`) ? `${rel}#${name}:${line}` : `${rel}#${name}`;
    seenSyms.add(id);
    symbols.push({ id, name, kind, file: rel, range: [line, line], exported });
    if (exported) exports.push(id);
  };

  const exportDeclRe =
    /^\s*export\s+(?:default\s+)?(?:async\s+)?(function|class|const|let|var|type|interface|enum)\s+([A-Za-z_$][\w$]*)/gm;
  for (const m of text.matchAll(exportDeclRe)) {
    const rawKind = m[1];
    const kind = rawKind === 'let' || rawKind === 'var' ? 'variable' : rawKind;
    addSym(m[2], kind, lineNumberAt(text, m.index), true);
  }

  const exportListRe = /^\s*export\s*\{([^}]+)\}/gm;
  for (const m of text.matchAll(exportListRe)) {
    const line = lineNumberAt(text, m.index);
    for (const part of m[1].split(',')) {
      const clean = part.trim();
      if (!clean) continue;
      const exportedName = (clean.split(/\s+as\s+/)[1] || clean).trim();
      if (exportedName && !seenSyms.has(`${rel}#${exportedName}`)) {
        addSym(exportedName, 'const', line, true);
      }
    }
  }

  const topDeclRe = /^(?:async\s+)?(function|class)\s+([A-Za-z_$][\w$]*)/gm;
  for (const m of text.matchAll(topDeclRe)) {
    if (!seenSyms.has(`${rel}#${m[2]}`)) {
      addSym(m[2], m[1], lineNumberAt(text, m.index), false);
    }
  }

  return { imports, symbols, exports };
}

function checkBalancedDelimiters(rel, text) {
  let depthParen = 0;
  let depthBrace = 0;
  let quote = null;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === quote && (quote !== '`' || true)) {
        quote = null;
      }
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '(') depthParen += 1;
    else if (ch === ')') depthParen -= 1;
    else if (ch === '{') depthBrace += 1;
    else if (ch === '}') depthBrace -= 1;

    if (depthParen < 0 || depthBrace < 0) {
      return { file: rel, line: lineNumberAt(text, i), message: `Unmatched closing delimiter "${ch}"` };
    }
  }
  if (quote) return { file: rel, line: text.split('\n').length, message: `Unterminated string literal (${quote})` };
  if (depthBrace !== 0) return { file: rel, line: text.split('\n').length, message: 'Unbalanced curly braces' };
  if (depthParen !== 0) return { file: rel, line: text.split('\n').length, message: 'Unbalanced parentheses' };
  return null;
}

export async function buildCodeGraph({ projectRoot, aliases = {}, entries = [] } = {}) {
  const t0 = performance.now();
  const walked = walkRepositoryFiles(projectRoot);
  const fileSet = new Set(walked.files);
  const files = [];
  const symbols = [];
  const edges = [];
  const roots = [];
  const parseErrors = [];
  const unknownReachability = [];

  const fileContents = new Map();
  for (const rel of walked.files) {
    const lang = detectLanguage(rel);
    const full = join(walked.root, rel);
    let text = '';
    try {
      text = readFileSync(full, 'utf8');
    } catch {
      continue;
    }
    fileContents.set(rel, text);

    if (!SOURCE_FILE_RE.test(rel)) {
      files.push({
        path: rel,
        sha256: walked.fingerprint.files[rel],
        language: lang,
        size: Buffer.byteLength(text, 'utf8'),
        exports: [],
        imports: [],
        symbols: [],
      });
      continue;
    }

    const syntaxErr = checkBalancedDelimiters(rel, text);
    if (syntaxErr) parseErrors.push(syntaxErr);

    const parsed = parseSourceImportsAndExports(rel, text, walked.root, fileSet, aliases);
    symbols.push(...parsed.symbols);
    files.push({
      path: rel,
      sha256: walked.fingerprint.files[rel],
      language: lang,
      size: Buffer.byteLength(text, 'utf8'),
      exports: parsed.exports,
      imports: parsed.imports,
      symbols: parsed.symbols.map((s) => s.id),
    });

    let hasUnresolvedLocal = false;
    for (const imp of parsed.imports) {
      if (imp.resolvedPath) {
        edges.push({
          source: rel,
          target: imp.resolvedPath,
          type: 'imports',
          confidence: 95,
          meta: { names: imp.names, dynamic: imp.dynamic, line: imp.line },
        });
      } else if (imp.specifier.startsWith('./') || imp.specifier.startsWith('../')) {
        hasUnresolvedLocal = true;
      }
    }
    if (hasUnresolvedLocal) {
      unknownReachability.push({ id: rel, reason: 'unresolved_local_import' });
    }

    if (TEST_FILE_RE.test(rel)) {
      roots.push({ id: `test:${rel}`, kind: 'testEntry', label: `Test: ${rel}`, file: rel, source: 'heuristic' });
    } else if (/(?:^|\/)app\/.*(?:page|route)\.[cm]?[jt]sx?$/.test(rel) || /(?:^|\/)pages\/.*\.[cm]?[jt]sx?$/.test(rel)) {
      roots.push({ id: `route:${rel}`, kind: 'routeHandler', label: `Route: ${rel}`, file: rel, source: 'heuristic' });
    } else if (entries.includes(rel) || /(?:^|\/)(?:index|main|server)\.[cm]?[jt]sx?$/.test(rel)) {
      roots.push({ id: `main:${rel}`, kind: 'mainEntry', label: `Entry: ${rel}`, file: rel, source: 'heuristic' });
    }
  }

  // Call edges for imported named symbols invoked in consumer files
  const exportedByFile = new Map();
  for (const s of symbols) {
    if (!s.exported) continue;
    const m = exportedByFile.get(s.file) || new Map();
    m.set(s.name, s);
    exportedByFile.set(s.file, m);
  }
  for (const f of files) {
    const text = fileContents.get(f.path);
    if (!text) continue;
    for (const imp of f.imports) {
      if (!imp.resolvedPath) continue;
      const targetExports = exportedByFile.get(imp.resolvedPath);
      if (!targetExports) continue;
      for (const name of imp.names) {
        const targetSym = targetExports.get(name);
        if (!targetSym) continue;
        const callRe = new RegExp(`\\b${name}\\s*\\(`);
        if (callRe.test(text)) {
          edges.push({
            source: f.path,
            target: targetSym.id,
            type: 'calls',
            confidence: 80,
            meta: { line: imp.line },
          });
        }
      }
    }
  }

  // BFS reachability from roots
  const fwd = new Map();
  for (const e of edges) {
    if (e.type !== 'imports') continue;
    const set = fwd.get(e.source) || new Set();
    set.add(e.target);
    fwd.set(e.source, set);
  }
  const reachableFiles = new Set(roots.map((r) => r.file));
  const queue = [...reachableFiles];
  while (queue.length > 0) {
    const cur = queue.shift();
    for (const nxt of fwd.get(cur) || []) {
      if (!reachableFiles.has(nxt)) {
        reachableFiles.add(nxt);
        queue.push(nxt);
      }
    }
  }
  const reachableSymbols = symbols.filter((s) => reachableFiles.has(s.file)).map((s) => s.id);
  const confidence = {};
  for (const sid of reachableSymbols) confidence[sid] = 90;

  return {
    version: 'stdlib-fallback-1.0.0',
    generatedAt: new Date().toISOString(),
    projectRoot: walked.root,
    buildDurationMs: Math.round(performance.now() - t0),
    files,
    symbols,
    edges,
    roots,
    reachability: {
      reachableSymbols,
      reachableFiles: [...reachableFiles].sort(),
      unknownReachability,
      confidence,
    },
    meta: {
      fileHashes: walked.fingerprint.files,
      filesParsed: files.filter((f) => SOURCE_FILE_RE.test(f.path)).length,
      filesSkipped: walked.skippedFiles.length,
      errors: parseErrors,
    },
  };
}

export function summarizeCodeGraph(graph) {
  const edgeCounts = { imports: 0, references: 0, calls: 0, routeWires: 0, cliWires: 0 };
  for (const e of graph.edges || []) {
    if (Object.hasOwn(edgeCounts, e.type)) edgeCounts[e.type] += 1;
  }
  const reachSet = new Set(graph.reachability?.reachableFiles || []);
  const unknownSet = new Set((graph.reachability?.unknownReachability || []).map((u) => u.id));
  const unreachableFiles = (graph.files || [])
    .filter((f) => SOURCE_FILE_RE.test(f.path) && !reachSet.has(f.path) && !unknownSet.has(f.path))
    .map((f) => ({ path: f.path }));

  return {
    files: graph.files?.length || 0,
    symbols: graph.symbols?.length || 0,
    edges: edgeCounts,
    reachable: {
      files: graph.reachability?.reachableFiles?.length || 0,
      symbols: graph.reachability?.reachableSymbols?.length || 0,
    },
    roots: graph.roots || [],
    rootCount: graph.roots?.length || 0,
    unreachableFiles,
    unreachableCount: unreachableFiles.length,
    unreachableSymbols: [],
    unreachableSymbolCount: 0,
    unknown: graph.reachability?.unknownReachability || [],
    unknownCount: graph.reachability?.unknownReachability?.length || 0,
    unknownFileCount: graph.reachability?.unknownReachability?.length || 0,
    modules: [],
    moduleCount: 0,
    flows: [],
    flowCount: 0,
    errors: graph.meta?.errors || [],
    errorCount: graph.meta?.errors?.length || 0,
    buildDurationMs: graph.buildDurationMs || 0,
    generatedAt: graph.generatedAt || new Date().toISOString(),
  };
}

export function searchCodeGraph(graph, query, limit = 10) {
  const q = String(query || '').toLowerCase().trim();
  if (!q) return [];
  const hits = [];
  for (const s of graph.symbols || []) {
    const nameL = s.name.toLowerCase();
    const fileL = s.file.toLowerCase();
    let score = 0;
    if (nameL === q) score = 10;
    else if (nameL.includes(q)) score = 5;
    else if (fileL.includes(q)) score = 2;
    if (score > 0) {
      hits.push({
        symbolId: s.id,
        name: s.name,
        kind: s.kind,
        file: s.file,
        line: Array.isArray(s.range) ? s.range[0] : 1,
        exported: Boolean(s.exported),
        score,
      });
    }
  }
  return hits.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file)).slice(0, limit);
}

export function impactOf(graph, target = {}, { direction = 'upstream', maxDepth = 3, includeTests = false } = {}) {
  const revAdj = new Map();
  for (const e of graph.edges || []) {
    if (e.type !== 'imports') continue;
    const set = revAdj.get(e.target) || new Set();
    set.add(e.source);
    revAdj.set(e.target, set);
  }

  let seedFile = target.file || null;
  if (!seedFile && target.symbolId) {
    seedFile = (graph.symbols || []).find((s) => s.id === target.symbolId)?.file || null;
  }
  const found = Boolean(seedFile && (graph.files || []).some((f) => f.path === seedFile));
  if (!found) {
    return {
      target,
      found: false,
      direction,
      impacted: [],
      total: 0,
      byRisk: { WILL_BREAK: 0, LIKELY_AFFECTED: 0, MAY_NEED_TESTING: 0 },
      files: [],
      fileCount: 0,
    };
  }

  const visited = new Map([[seedFile, 0]]);
  const queue = [{ file: seedFile, depth: 0 }];
  while (queue.length > 0) {
    const { file, depth } = queue.shift();
    if (depth >= maxDepth) continue;
    for (const dep of revAdj.get(file) || []) {
      if (!includeTests && TEST_FILE_RE.test(dep)) continue;
      if (!visited.has(dep) || depth + 1 < visited.get(dep)) {
        visited.set(dep, depth + 1);
        queue.push({ file: dep, depth: depth + 1 });
      }
    }
  }

  const impacted = [];
  const byRisk = { WILL_BREAK: 0, LIKELY_AFFECTED: 0, MAY_NEED_TESTING: 0 };
  const files = [];
  for (const [file, depth] of visited.entries()) {
    if (depth === 0) continue;
    const risk = depth === 1 ? 'WILL_BREAK' : depth === 2 ? 'LIKELY_AFFECTED' : 'MAY_NEED_TESTING';
    byRisk[risk] += 1;
    files.push(file);
    impacted.push({
      symbolId: file,
      name: posix.basename(file),
      kind: 'file',
      file,
      line: 0,
      depth,
      confidence: Math.max(50, 95 - (depth - 1) * 10),
      risk,
      direction: 'upstream',
    });
  }

  return {
    target,
    found: true,
    direction,
    impacted: impacted.sort((a, b) => a.depth - b.depth || a.file.localeCompare(b.file)),
    total: impacted.length,
    byRisk,
    files: files.sort(),
    fileCount: files.length,
  };
}

const FALLBACK_RULES = Object.freeze([
  {
    idPrefix: 'sec',
    ruleId: 'SEC007',
    engine: 'security',
    severity: 'critical',
    category: 'security',
    regex: /\beval\s*\(/,
    message: 'eval() executes arbitrary code',
    suggestion: 'Use JSON.parse() for data or a safe expression evaluator.',
    confidence: 0.88,
  },
  {
    idPrefix: 'sec',
    ruleId: 'SEC008',
    engine: 'security',
    severity: 'critical',
    category: 'security',
    regex: /\bnew\s+Function\s*\(/,
    message: 'new Function() compiles arbitrary code strings at runtime',
    suggestion: 'Replace dynamic Function construction with static dispatch.',
    confidence: 0.88,
  },
  {
    idPrefix: 'sec',
    ruleId: 'SEC010',
    engine: 'security',
    severity: 'critical',
    category: 'command-injection',
    regex: /\b(?:exec|execSync)\s*\(\s*(?:`[^`]*\$\{|['"][^'"]*['"]\s*\+)/,
    message: 'Dynamic command string passed to exec/execSync',
    suggestion: 'Use execFile/spawn with shell: false and argument array.',
    confidence: 0.9,
  },
  {
    idPrefix: 'cred',
    ruleId: 'CRED001',
    engine: 'credentials',
    severity: 'critical',
    category: 'secret-leak',
    regex: /\b(?:sk_live_[0-9a-zA-Z]{12,}|ghp_[0-9a-zA-Z]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z\-_]{30,})\b/,
    message: 'Hardcoded live API credential detected in source',
    suggestion: 'Move secret into environment configuration and rotate the exposed key.',
    confidence: 0.95,
  },
  {
    idPrefix: 'sec',
    ruleId: 'SEC019',
    engine: 'security',
    severity: 'high',
    category: 'tls-bypass',
    regex: /rejectUnauthorized\s*:\s*false/,
    message: 'TLS certificate verification disabled (rejectUnauthorized: false)',
    suggestion: 'Verify TLS certificates in production connections.',
    confidence: 0.9,
  },
  {
    idPrefix: 'err',
    ruleId: 'ERR001',
    engine: 'error-handling',
    severity: 'medium',
    category: 'error-handling',
    regex: /catch\s*(?:\([^)]*\))?\s*\{\s*\}/,
    message: 'Empty catch block silently swallows errors',
    suggestion: 'Log, handle, or rethrow caught errors explicitly.',
    confidence: 0.78,
  },
]);

export async function scanRepository(root, options = {}) {
  const {
    ignoreDirs = [],
    files: explicitFiles = undefined,
    engines = FALLBACK_VIBECHECK_ENGINES,
    suppressions = true,
    maxFileBytes = 512 * 1024,
  } = options;

  const walked = walkRepositoryFiles(root, { ignoreDirs: [...DEFAULT_IGNORE_DIRS, ...ignoreDirs], maxFileBytes });
  const targetFiles = Array.isArray(explicitFiles)
    ? walked.files.filter((f) => explicitFiles.includes(f))
    : walked.files;

  const engineSet = new Set(engines);
  const findings = [];
  let suppressed = 0;
  let filesScanned = 0;

  for (const rel of targetFiles) {
    if (!SOURCE_FILE_RE.test(rel)) continue;
    filesScanned += 1;
    let text = '';
    try {
      text = readFileSync(join(walked.root, rel), 'utf8');
    } catch {
      continue;
    }
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const lineText = lines[i];
      const lineNo = i + 1;
      for (const rule of FALLBACK_RULES) {
        if (!engineSet.has(rule.engine)) continue;
        if (!rule.regex.test(lineText)) continue;
        if (suppressions && lineText.includes('vibecheck-ignore')) {
          suppressed += 1;
          continue;
        }
        const fp = createHash('sha256')
          .update(`${rule.ruleId}:${rel}:${lineNo}:${lineText.trim()}`)
          .digest('hex')
          .slice(0, 16);
        findings.push({
          id: `${rule.idPrefix}-${fp.slice(0, 8)}`,
          engine: rule.engine,
          severity: rule.severity,
          category: rule.category,
          file: rel,
          line: lineNo,
          column: 1,
          message: rule.message,
          evidence: lineText.trim().slice(0, 200),
          suggestion: rule.suggestion,
          confidence: rule.confidence,
          autoFixable: false,
          ruleId: rule.ruleId,
          fingerprint: fp,
        });
      }
    }
  }

  const bySeverity = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  const byEngine = {};
  for (const f of findings) {
    bySeverity[f.severity] = (bySeverity[f.severity] || 0) + 1;
    byEngine[f.engine] = (byEngine[f.engine] || 0) + 1;
  }

  return {
    root: walked.root,
    filesScanned,
    filesSkipped: walked.skippedFiles.map((s) => s.path),
    engines: [...engines],
    failures: [],
    findings,
    suppressed,
    bySeverity,
    byEngine,
  };
}

export function healthScore(findings = [], filesScanned = 0) {
  let penalty = 0;
  let criticalCount = 0;
  let highCount = 0;
  for (const f of findings) {
    if (f.severity === 'critical') {
      penalty += 20;
      criticalCount += 1;
    } else if (f.severity === 'high') {
      penalty += 12;
      highCount += 1;
    } else if (f.severity === 'medium') {
      penalty += 5;
    } else if (f.severity === 'low') {
      penalty += 2;
    }
  }
  const score = Math.max(0, Math.min(100, 100 - penalty));
  const grade = score >= 95 ? 'A' : score >= 85 ? 'B' : score >= 70 ? 'C' : score >= 50 ? 'D' : 'F';
  const reducers = [];
  if (criticalCount > 0) reducers.push({ label: `${criticalCount} critical finding(s)`, count: criticalCount, penalty: criticalCount * 20 });
  if (highCount > 0) reducers.push({ label: `${highCount} high finding(s)`, count: highCount, penalty: highCount * 12 });

  return {
    score,
    grade,
    dimensions: [
      { key: 'security', label: 'Security & Credentials', score, findings: findings.length },
    ],
    reducers,
    ...(filesScanned === 0 ? { note: 'No scannable source files found.' } : {}),
  };
}
