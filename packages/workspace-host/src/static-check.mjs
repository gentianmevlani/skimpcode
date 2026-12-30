/**
 * Zero-token static inspection of changed files.
 *
 * Kept free of prover and session imports so the published CLI can bundle it alone.
 */
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { ASSURANCE_CLASSES } from './contracts.mjs';
import { resolveContainedWorkspacePath } from './flow-authority.mjs';

const API_KEY_PATTERNS = [
  /\bsk_live_[a-zA-Z0-9]{12,}\b/,
  /\bsk-(?:ant-api\d{2}-|proj-)[a-zA-Z0-9_-]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9_]{30,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
];

// Note: PEM headers start with '-', which is \W, so \b before '-----BEGIN' would fail on quotes/BOL.
const PRIVATE_KEY_HEADER_RE = /-----BEGIN\s+[A-Z0-9\s]*PRIVATE\s+KEY-----/;

const JS_TS_FILE_RE = /\.(?:js|mjs|cjs|jsx|ts|tsx|mts|cts)$/i;
const DYNAMIC_CODE_EVAL_RE = /(?:^|[^.\w$])eval\s*\(|\bnew\s+Function\s*\(/;
const STANDALONE_KEY_ARTIFACT_RE =
  /(?:^|\/)(?:id_(?:rsa|ed25519|ecdsa|dsa)(?:_sk)?|ssh_host_[a-z0-9_]+_key)$|\.(?:pem|key|crt|csr|cer|p12|pfx)$/i;

export function isDatalessStat(st) {
  // macOS SF_DATALESS / iCloud evicted placeholder check
  return Boolean(st) && st.size > 0 && st.blocks === 0;
}

/**
 * Fast, safe static inspection of modified workspace files (0 LLM tokens, `STATIC_ANALYSIS` assurance).
 */
export function runIncrementalStaticCheckOnFiles(workspaceRoot, relPaths = []) {
  const findings = [];
  let checkedFiles = 0;

  for (const rel of new Set(relPaths)) {
    const contained = resolveContainedWorkspacePath(workspaceRoot, rel);
    if (!contained.inside || !contained.absPath || !existsSync(contained.absPath)) continue;
    let st;
    try {
      st = lstatSync(contained.absPath);
    } catch {
      continue;
    }
    if (!st.isFile() || isDatalessStat(st) || st.size > 512_000) continue;

    checkedFiles += 1;
    let src;
    try {
      src = readFileSync(contained.absPath, 'utf8');
    } catch {
      continue;
    }
    const normRel = String(contained.relPath || rel).replace(/\\/g, '/');
    const isJsTs = JS_TS_FILE_RE.test(normRel);
    const isStandaloneKeyArtifact = STANDALONE_KEY_ARTIFACT_RE.test(normRel);
    const lines = src.split('\n');

    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx];
      if (isJsTs && !line.includes('eslint-disable')) {
        const normalizedEvalLine = line.replace(/\?\.\s+|\.\s+/g, '.');
        if (DYNAMIC_CODE_EVAL_RE.test(normalizedEvalLine)) {
          findings.push({
            severity: 'HIGH',
            ruleId: 'VC_DYNAMIC_CODE_EVAL',
            relPath: contained.relPath,
            line: idx + 1,
            message: 'Dynamic eval/Function invocation detected.',
          });
        }
      }
      if (
        API_KEY_PATTERNS.some((re) => re.test(line)) ||
        (!isStandaloneKeyArtifact && PRIVATE_KEY_HEADER_RE.test(line))
      ) {
        findings.push({
          severity: 'CRITICAL',
          ruleId: 'VC_HARDCODED_CREDENTIAL',
          relPath: contained.relPath,
          line: idx + 1,
          message: 'Hardcoded secret or private key detected.',
        });
      }
      if (/\b(?:TODO|FIXME)\b/.test(line) && /\bplaceholder\b/i.test(line)) {
        findings.push({
          severity: 'LOW',
          ruleId: 'VC_INCOMPLETE_PLACEHOLDER',
          relPath: contained.relPath,
          line: idx + 1,
          message: 'Placeholder marker detected in modified code.',
        });
      }
    }
  }

  const blocking = findings.filter((f) => f.severity === 'CRITICAL' || f.severity === 'HIGH');
  return {
    ran: true,
    assuranceClass: ASSURANCE_CLASSES.STATIC_ANALYSIS,
    status: blocking.length === 0 ? 'STATIC_CHECKS_PASSED' : 'ISSUES_DETECTED',
    checkedFiles,
    findings,
    blockingCount: blocking.length,
    note: 'Deterministic static analysis only; does not constitute formal mathematical proof.',
  };
}
