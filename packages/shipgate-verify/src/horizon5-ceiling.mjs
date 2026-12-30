/**
 * Horizon 5: Respecting the Two Laws of Physics in Formal Methods.
 *
 *   Law 1 — Precision 5-10% Critical-Path Scoper (`classifyCriticalPathScope`):
 *     Never run Z3 over CSS tweaks, copywriting, presentational JSX, or third-party SDK plumbing.
 *     Focus formal verification exclusively on the 5-10% of a codebase where silent bugs are fatal
 *     (money, permissions, quotas, state machines, data isolation).
 *
 *   Law 2 — Effortless Spec Adoption (`draftSpecsFromDeadEnds`, `bootstrapRepoCriticalRules`, `lockBootstrappedRules`):
 *     Developers never do math homework. Automatically synthesize `@requires` / `@ensures` JSDoc
 *     contracts + plain-English summaries from real recorded bugs (`dead-ends.json`) and one-click
 *     critical-path repo scans, pre-prove them with `Z3` + `cvc5`, and let the human lock them in one click.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative, resolve } from 'node:path';
import { checkRules } from '../../workspace-host/src/rule-prover.mjs';

const ts = createRequire(import.meta.url)('typescript');

const GLUE_EXTENSION_RE = /\.(?:css|scss|sass|less|md|mdx|txt|svg|png|jpg|jpeg|webp|gif|ico|json|ya?ml|lock)$/i;
const GLUE_PATH_RE = /(?:^|\/)(?:styles?|copy|i18n|locales?|public|assets|docs|stories|__mocks__)\//i;
const CRITICAL_DOMAIN_RE =
  /(?:price|cents|amount|subtotal|total|discount|coupon|fee|tax|prorat|refund|payout|balance|debit|credit|ledger|billing|payment|invoice|quota|limit|credit|seat|rate|clamp|bound|permission|auth|tenant|allowance|margin)/i;

function extractNumericFunctionsFromSource(filePath, content) {
  const scriptKind = /\.tsx$/i.test(filePath)
    ? ts.ScriptKind.TSX
    : /\.jsx$/i.test(filePath)
      ? ts.ScriptKind.JSX
      : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(filePath, String(content || ''), ts.ScriptTarget.Latest, true, scriptKind);

  let hasJsx = false;
  let hasNetworkSdkGlue = false;
  const checkAstFlags = (node) => {
    if (
      node.kind === ts.SyntaxKind.JsxElement ||
      node.kind === ts.SyntaxKind.JsxSelfClosingElement ||
      node.kind === ts.SyntaxKind.JsxFragment
    ) {
      hasJsx = true;
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(sf);
      if (/\b(?:fetch|axios|posthog|segment|sentry|analytics)\b/i.test(callee)) {
        hasNetworkSdkGlue = true;
      }
    }
    ts.forEachChild(node, checkAstFlags);
  };
  checkAstFlags(sf);

  const numericFns = [];
  for (const stmt of sf.statements) {
    if (!ts.isFunctionDeclaration(stmt) || !stmt.name || !stmt.body) continue;
    const isAsync = Boolean(
      stmt.asteriskToken || stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword),
    );
    if (isAsync) continue;
    if (stmt.parameters.length === 0) continue;
    if (
      stmt.parameters.some(
        (p) =>
          !ts.isIdentifier(p.name) ||
          p.initializer ||
          p.dotDotDotToken ||
          (p.type && p.type.kind !== ts.SyntaxKind.NumberKeyword),
      )
    ) {
      continue;
    }
    if (stmt.type && stmt.type.kind !== ts.SyntaxKind.NumberKeyword) continue;

    const existingEnsures = ts.getJSDocTags(stmt).some((t) => t.tagName.text === 'ensures');
    const params = stmt.parameters.map((p) => p.name.getText(sf));
    const bodyText = stmt.body.getText(sf);
    // Reject functions returning JSX or string literals
    if (/<[A-Za-z]/.test(bodyText) || /return\s+['"`]/.test(bodyText)) continue;

    numericFns.push({
      name: stmt.name.text,
      params,
      bodyText,
      startOffset: stmt.getStart(sf),
      line: sf.getLineAndCharacterOfPosition(stmt.getStart(sf)).line + 1,
      hasExistingContract: existingEnsures,
    });
  }

  return { sf, hasJsx, hasNetworkSdkGlue, numericFns };
}

/* ============================================================================
 * Law 1: 5-10% Critical-Path Scoper (`classifyCriticalPathScope`)
 * ========================================================================== */

export function classifyCriticalPathScope(files = []) {
  const proveTargets = [];
  const skippedGlue = [];

  for (const file of files) {
    const p = String(file.path || '').replace(/\\/g, '/');
    const content = String(file.content ?? '');

    if (GLUE_EXTENSION_RE.test(p)) {
      skippedGlue.push({
        path: p,
        action: 'SKIP_GLUE_TO_SANDBOX_TESTS',
        reason: 'Styling, documentation, or static configuration asset',
      });
      continue;
    }

    if (GLUE_PATH_RE.test(p) && !content.includes('@ensures')) {
      skippedGlue.push({
        path: p,
        action: 'SKIP_GLUE_TO_SANDBOX_TESTS',
        reason: 'Copywriting, localization, or presentational asset directory',
      });
      continue;
    }

    if (!/\.[cm]?[jt]sx?$/i.test(p)) {
      skippedGlue.push({
        path: p,
        action: 'SKIP_GLUE_TO_SANDBOX_TESTS',
        reason: 'Non-TypeScript/JavaScript file',
      });
      continue;
    }

    const { hasJsx, hasNetworkSdkGlue, numericFns } = extractNumericFunctionsFromSource(p, content);
    const domainCritical =
      content.includes('@ensures') ||
      CRITICAL_DOMAIN_RE.test(p) ||
      numericFns.some((fn) => CRITICAL_DOMAIN_RE.test(`${fn.name} ${fn.params.join(' ')}`));

    if (numericFns.length === 0 || (!domainCritical && (hasJsx || hasNetworkSdkGlue))) {
      skippedGlue.push({
        path: p,
        action: 'SKIP_GLUE_TO_SANDBOX_TESTS',
        reason: hasJsx
          ? 'Presentational JSX/UI component without critical domain arithmetic'
          : hasNetworkSdkGlue
            ? 'Async third-party HTTP/SDK integration plumbing'
            : 'Glue/string module outside the 5-10% formal critical path',
      });
      continue;
    }

    proveTargets.push({
      path: p,
      action: 'PROVE_CRITICAL_KERNEL',
      criticalFunctions: numericFns.map((f) => f.name),
      reason: 'High-consequence money, quota, bounds, or authority kernel',
    });
  }

  return {
    proveTargets,
    skippedGlue,
  };
}

/* ============================================================================
 * Law 2: Zero-Math-Homework Rule Synthesis (Dead-Ends + One-Click Bootstrap)
 * ========================================================================== */

function synthesizeCandidateContractsForFunction(fn) {
  const { name, params, bodyText } = fn;
  const candidates = [];

  // Pattern A: 3-parameter clamp (`clamp(val, lo, hi)`)
  if (params.length === 3) {
    const [valP, loP, hiP] = params;
    candidates.push({
      requires: [
        `${valP} >= -100000000 && ${valP} <= 100000000`,
        `${loP} >= 0 && ${loP} <= 100000000`,
        `${hiP} >= 0 && ${hiP} <= 100000000`,
        `${loP} <= ${hiP}`,
      ],
      ensures: [`result >= ${loP} && result <= ${hiP}`],
      plainEnglish: `${name} always stays between ${loP} and ${hiP} whenever ${loP} <= ${hiP}.`,
    });
  }

  // Pattern B: 2-parameter non-negative subtraction / discount / coupon / quota (`a - b` clamped at 0)
  if (params.length === 2) {
    const [p0, p1] = params;
    if (bodyText.includes('-')) {
      candidates.push({
        requires: [
          `${p0} >= 0 && ${p0} <= 100000000`,
          `${p1} >= 0 && ${p1} <= 100000000`,
        ],
        ensures: ['result >= 0', `result <= ${p0}`],
        plainEnglish: `${name} never goes below 0 and never exceeds ${p0}.`,
      });
    }
    // Pattern C: 2-parameter additive / fee / total (`a + b`)
    if (bodyText.includes('+')) {
      candidates.push({
        requires: [
          `${p0} >= 0 && ${p0} <= 100000000`,
          `${p1} >= 0 && ${p1} <= 100000000`,
        ],
        ensures: [`result >= ${p0}`, `result >= ${p1}`],
        plainEnglish: `${name} is never smaller than ${p0} or ${p1}.`,
      });
    }
  }

  // Pattern D: Generic non-negative single or multi-parameter fallback
  candidates.push({
    requires: params.map((p) => `${p} >= 0 && ${p} <= 100000000`),
    ensures: ['result >= 0'],
    plainEnglish: `${name} never returns a negative number for non-negative inputs.`,
  });

  return candidates;
}

function renderJsDocBlock({ plainEnglish, requires, ensures }) {
  return [
    '/**',
    ` * ${plainEnglish}`,
    ...requires.map((r) => ` * @requires ${r}`),
    ...ensures.map((e) => ` * @ensures ${e}`),
    ' */',
    '',
  ].join('\n');
}

function injectJsDocAboveFunction(sourceText, fnStartOffset, jsDocBlock) {
  // Insert cleanly at start of line containing `fnStartOffset`
  let lineStart = fnStartOffset;
  while (lineStart > 0 && sourceText[lineStart - 1] !== '\n') {
    lineStart -= 1;
  }
  return `${sourceText.slice(0, lineStart)}${jsDocBlock}${sourceText.slice(lineStart)}`;
}

/**
 * Draft & Dual-SMT verify `@requires` / `@ensures` contracts directly from recorded `dead-ends.json` failures.
 */
export async function draftSpecsFromDeadEnds({ repoRoot, deadEnds = [] }) {
  const root = resolve(repoRoot);
  const drafts = [];

  for (const de of deadEnds) {
    for (const place of de.places || []) {
      const [relPath, fnName] = String(place).trim().split(/\s+/);
      if (!relPath || !fnName) continue;
      const abs = join(root, relPath);
      if (!existsSync(abs)) continue;
      const content = readFileSync(abs, 'utf8');
      const { numericFns } = extractNumericFunctionsFromSource(relPath, content);
      const fn = numericFns.find((f) => f.name === fnName);
      if (!fn || fn.hasExistingContract) continue;

      for (const cand of synthesizeCandidateContractsForFunction(fn)) {
        const jsDoc = renderJsDocBlock(cand);
        const contractedCurrent = injectJsDocAboveFunction(content, fn.startOffset, jsDoc);

        // 1. Must prove `proven` on the current good implementation in Dual-SMT (`Z3` + `cvc5`)
        const currentProof = await checkRules([{ path: relPath, before: '', after: contractedCurrent }]);
        const fnProof = currentProof.find((r) => r.name === fnName);
        if (fnProof?.status !== 'proven') continue;

        // 2. Verify the drafted rule actually catches the recorded buggy dead-end code (`status === 'broken'`)
        let catchesRecordedBug = false;
        if (de.code && typeof de.code === 'string') {
          const buggySource = contractedCurrent.replace(fn.bodyText, `{\n  ${de.code.trim()}\n}`);
          const bugCheck = await checkRules([
            { path: relPath, before: contractedCurrent, after: buggySource },
          ]);
          catchesRecordedBug = bugCheck.some((r) => r.name === fnName && r.status === 'broken');
        }

        drafts.push({
          path: relPath,
          functionName: fnName,
          line: fn.line,
          requires: cand.requires,
          ensures: cand.ensures,
          plainEnglish: cand.plainEnglish,
          jsDoc,
          provenOnCurrentCode: true,
          catchesRecordedBug,
          sourceDeadEndFailure: de.failure || '',
        });
        break;
      }
    }
  }

  return { drafts };
}

function walkRepoFiles(rootDir, currentDir = rootDir, acc = []) {
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name.startsWith('dist')) {
      continue;
    }
    const full = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      walkRepoFiles(rootDir, full, acc);
    } else if (entry.isFile()) {
      const rel = relative(rootDir, full).replace(/\\/g, '/');
      if (/\.(?:[cm]?[jt]sx?|css|md|json)$/i.test(rel) && !/\.test\.[cm]?[jt]sx?$/i.test(rel)) {
        acc.push({ path: rel, content: readFileSync(full, 'utf8') });
      }
    }
  }
  return acc;
}

/**
 * One-click repository scan: filters out the 90% glue code, finds uncontracted critical-path
 * functions, synthesizes plain-English + JSDoc rules, and proves them in `Z3` + `cvc5`.
 */
export async function bootstrapRepoCriticalRules({ repoRoot }) {
  const root = resolve(repoRoot);
  const allFiles = walkRepoFiles(root);
  const scoped = classifyCriticalPathScope(allFiles);
  const candidates = [];

  for (const target of scoped.proveTargets) {
    const fileObj = allFiles.find((f) => f.path === target.path);
    if (!fileObj) continue;
    const { numericFns } = extractNumericFunctionsFromSource(fileObj.path, fileObj.content);

    for (const fn of numericFns) {
      if (fn.hasExistingContract) continue;
      for (const cand of synthesizeCandidateContractsForFunction(fn)) {
        const jsDoc = renderJsDocBlock(cand);
        const previewSource = injectJsDocAboveFunction(fileObj.content, fn.startOffset, jsDoc);
        const checked = await checkRules([{ path: fileObj.path, before: '', after: previewSource }]);
        const fnRes = checked.find((r) => r.name === fn.name);
        if (fnRes?.status === 'proven') {
          candidates.push({
            path: fileObj.path,
            functionName: fn.name,
            line: fn.line,
            requires: cand.requires,
            ensures: cand.ensures,
            plainEnglish: cand.plainEnglish,
            jsDoc,
            status: 'proven',
          });
          break;
        }
      }
    }
  }

  return {
    totalFilesScanned: allFiles.length,
    criticalFilesTargeted: scoped.proveTargets.length,
    skippedGlueCount: scoped.skippedGlue.length,
    skippedGlue: scoped.skippedGlue,
    candidates,
  };
}

/**
 * Lock approved bootstrapped rules directly into repository files and re-verify in Dual-SMT (`Z3` + `cvc5`).
 */
export async function lockBootstrappedRules({ repoRoot, candidates = [] }) {
  const root = resolve(repoRoot);
  const byFile = new Map();
  for (const c of candidates) {
    if (!byFile.has(c.path)) byFile.set(c.path, []);
    byFile.get(c.path).push(c);
  }

  let lockedCount = 0;
  const lockedFiles = [];

  for (const [relPath, fileCandidates] of byFile.entries()) {
    const abs = join(root, relPath);
    if (!existsSync(abs)) continue;
    let source = readFileSync(abs, 'utf8');
    const before = source;

    // Re-parse and apply from bottom to top so character offsets never shift!
    const { numericFns } = extractNumericFunctionsFromSource(relPath, source);
    const ordered = fileCandidates
      .map((c) => ({ cand: c, fn: numericFns.find((f) => f.name === c.functionName && !f.hasExistingContract) }))
      .filter((x) => Boolean(x.fn))
      .sort((a, b) => b.fn.startOffset - a.fn.startOffset);

    for (const { cand, fn } of ordered) {
      source = injectJsDocAboveFunction(source, fn.startOffset, cand.jsDoc || renderJsDocBlock(cand));
      lockedCount += 1;
    }

    const recheck = await checkRules([{ path: relPath, before, after: source }]);
    if (recheck.some((r) => r.status !== 'proven')) {
      throw new Error(`Refusing to lock unverified rule in ${relPath}: ${JSON.stringify(recheck)}`);
    }

    writeFileSync(abs, source, 'utf8');
    lockedFiles.push(relPath);
  }

  return {
    lockedCount,
    lockedFiles,
  };
}
