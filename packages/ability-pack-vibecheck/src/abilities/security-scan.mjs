/**
 * Ability 3: `vibecheck.security_scan` (`deterministic`, `read_only`)
 *
 * Runs VibeCheck static security, credential-leak, unsafe-eval/shell, auth-bypass, and
 * reliability rules across target paths, returning severity-ranked findings with exact file evidence.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha256Hex } from '../pack-schema.mjs';
import {
  DEFAULT_IGNORE_DIRS,
  SOURCE_FILE_RE,
  TEST_FILE_RE,
  walkRepositoryFiles,
} from '../repo-walk.mjs';
import { getVibecheckVendor } from '../vendor-bridge.mjs';

const SEVERITY_RANK = Object.freeze({
  critical: 5,
  high: 4,
  medium: 3,
  low: 2,
  info: 1,
});

const COMPLEMENTARY_RULES = Object.freeze([
  {
    ruleId: 'ISLX_VC_SECRET_001',
    engine: 'credentials',
    severity: 'critical',
    category: 'secret-leak',
    regex: /\b(?:sk_live_[0-9a-zA-Z]{12,}|ghp_[0-9a-zA-Z]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z\-_]{30,})\b/,
    message: 'Hardcoded live credential/API key token detected in source',
    suggestion: 'Move credentials to environment variables or a secret manager and rotate the exposed key.',
  },
  {
    ruleId: 'ISLX_VC_AUTH_001',
    engine: 'security',
    severity: 'critical',
    category: 'auth-bypass',
    regex: /\b(?:skipAuth\s*[:=]\s*true|verifyAuth\s*\([^)]*\)\s*\{\s*return\s+true\b|authBypass\s*[:=]\s*true|if\s*\(\s*true\s*\)\s*return\s+(?:true|next\(\)))\b/,
    message: 'Potential authentication bypass or unconditional auth short-circuit detected',
    suggestion: 'Enforce real cryptographic/session verification without unconditional allow paths.',
  },
  {
    ruleId: 'ISLX_VC_SHELL_001',
    engine: 'security',
    severity: 'critical',
    category: 'command-injection',
    regex: /\b(?:exec|execSync)\s*\(\s*(?:`[^`]*\$\{|['"][^'"]*['"]\s*\+)/,
    message: 'Dynamic shell command string interpolation passed to exec/execSync',
    suggestion: 'Use execFile/spawn with an explicit argument array and shell: false.',
  },
  {
    ruleId: 'ISLX_VC_EVAL_001',
    engine: 'security',
    severity: 'critical',
    category: 'unsafe-eval',
    regex: /\b(?:eval\s*\(|new\s+Function\s*\()/,
    message: 'Dynamic code execution via eval() or new Function()',
    suggestion: 'Replace dynamic code evaluation with structured parsing or safe dispatch tables.',
  },
]);

function complementaryFindingsForFiles(root, files, existingFindings) {
  const existingKeys = new Set(existingFindings.map((f) => `${f.file}:${f.line}:${f.category}`));
  const existingFileLines = new Set(existingFindings.map((f) => `${f.file}:${f.line}`));
  const extra = [];

  for (const rel of files) {
    if (!SOURCE_FILE_RE.test(rel) || TEST_FILE_RE.test(rel)) continue;
    let text;
    try {
      text = readFileSync(join(root, rel), 'utf8');
    } catch {
      continue;
    }
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const lineText = lines[i];
      const lineNo = i + 1;
      if (lineText.includes('vibecheck-ignore')) continue;
      for (const rule of COMPLEMENTARY_RULES) {
        if (!rule.regex.test(lineText)) continue;
        if (existingKeys.has(`${rel}:${lineNo}:${rule.category}`)) continue;
        if (existingFileLines.has(`${rel}:${lineNo}`) && (rule.category === 'unsafe-eval' || rule.category === 'secret-leak')) {
          continue;
        }
        const fp = createHash('sha256')
          .update(`${rule.ruleId}:${rel}:${lineNo}:${lineText.trim()}`)
          .digest('hex')
          .slice(0, 16);
        extra.push({
          id: `${rule.ruleId.toLowerCase()}-${fp.slice(0, 8)}`,
          engine: rule.engine,
          severity: rule.severity,
          category: rule.category,
          file: rel,
          line: lineNo,
          column: 1,
          message: rule.message,
          evidence: lineText.trim().slice(0, 200),
          suggestion: rule.suggestion,
          confidence: 0.92,
          autoFixable: false,
          ruleId: rule.ruleId,
          fingerprint: fp,
        });
      }
    }
  }
  return extra;
}

export async function runVibecheckSecurityScan(input = {}) {
  const {
    repoRoot,
    files = undefined,
    engines = undefined,
    ignoreDirs = [],
    suppressions = true,
    minSeverity = 'info',
  } = input;

  const walked = walkRepositoryFiles(repoRoot, { ignoreDirs });
  const vc = await getVibecheckVendor();

  const mergedIgnoreDirs = [...new Set([...DEFAULT_IGNORE_DIRS, ...(walked.ignoredDirNames || []), ...ignoreDirs])];
  const scan = await vc.scanRepository(walked.root, {
    ignoreDirs: mergedIgnoreDirs,
    registryLookups: false,
    suppressions,
    ...(Array.isArray(files) && files.length > 0 ? { files } : {}),
    ...(Array.isArray(engines) && engines.length > 0 ? { engines } : {}),
  });

  const targetFiles = Array.isArray(files) && files.length > 0 ? files : walked.files;
  const extraFindings = complementaryFindingsForFiles(walked.root, targetFiles, scan.findings || []);
  const allRawFindings = [...(scan.findings || []), ...extraFindings];

  const minRank = SEVERITY_RANK[minSeverity] ?? 1;
  const findings = allRawFindings
    .filter((f) => (SEVERITY_RANK[f.severity] ?? 0) >= minRank)
    .map((f) => ({
      id: f.id,
      fingerprint: f.fingerprint,
      engine: String(f.engine),
      severity: f.severity,
      category: f.category,
      ruleId: f.ruleId || null,
      file: f.file,
      line: f.line ?? 1,
      column: f.column ?? 1,
      message: f.message,
      evidence: f.evidence || '',
      suggestion: f.suggestion || null,
      confidence: Number(f.confidence ?? 0.5),
      autoFixable: Boolean(f.autoFixable),
    }))
    .sort((a, b) => {
      const sevDiff = (SEVERITY_RANK[b.severity] ?? 0) - (SEVERITY_RANK[a.severity] ?? 0);
      if (sevDiff !== 0) return sevDiff;
      if (b.confidence !== a.confidence) return b.confidence - a.confidence;
      return a.file.localeCompare(b.file) || a.line - b.line || a.fingerprint.localeCompare(b.fingerprint);
    });

  const bySeverity = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  const byEngine = {};
  for (const f of findings) {
    if (Object.hasOwn(bySeverity, f.severity)) bySeverity[f.severity] += 1;
    byEngine[f.engine] = (byEngine[f.engine] || 0) + 1;
  }

  const health = vc.healthScore(allRawFindings, scan.filesScanned);
  const engineFailures = (scan.failures || [])
    .filter((fail) => !(fail.engine === 'config-hygiene' && /not a git repository/i.test(fail.message)))
    .map((fail) => ({
      engine: fail.engine,
      file: fail.file ?? null,
      message: fail.message,
    }));

  const coreOutput = {
    repoRoot: walked.root,
    vendorEngineMode: vc.vendorEngineMode || 'vendored',
    filesScanned: scan.filesScanned,
    filesSkipped: [...(scan.filesSkipped || [])].sort(),
    engines: [...(scan.engines || [])],
    engineFailures,
    suppressed: scan.suppressed ?? 0,
    findings,
    bySeverity,
    byEngine,
    criticalCount: bySeverity.critical,
    highCount: bySeverity.high,
    health: {
      score: health.score,
      grade: health.grade,
      dimensions: health.dimensions,
      reducers: health.reducers,
    },
    tokensUsed: 0,
    inferenceCalls: 0,
  };

  return {
    ...coreOutput,
    evidenceHash: sha256Hex(coreOutput),
  };
}
