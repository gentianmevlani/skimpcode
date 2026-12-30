/**
 * Parallel REA Swarm Dissector (`packages/rea-swarm/src/dissector.mjs`).
 *
 * Coordinates three read-only inspection workers in parallel over files, polyglot
 * directories (`.ts`, `.js`, `.mjs`, `.py`, `.rs`), and binaries (Mach-O, Universal, `.app`, `.wasm`):
 *
 *   1. `rea-surface`          — Binary/bundle/module surface inspection & `ev_*` evidence receipts
 *   2. `rea-dissector-pure`   — Extracts every pure scalar/structured function across TS, JS, Python,
 *                               and Rust, lowers to canonical AST, and runs Dual-SMT Silent-Decision
 *                               X-Ray (`Z3` + `cvc5`) to distinguish unambiguous ready-to-prove kernels
 *                               from functions carrying live policy cruxes
 *   3. `rea-dissector-domain` — Detects stateful/effectful modules (`ledger`, `kv`, `codec`), extracts
 *                               entities, invariants, lifecycles, defects, and structural hazards
 *                               (`packages/absorb`), and prepares cleanroom domain specifications.
 */

import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { basename, extname, join, relative, resolve } from 'node:path';
import { analyzeLegacySource, synthesizeIslxMigration } from '../../absorb/index.mjs';
import {
  extractExportedFunctionsFromTs,
  extractFunctionsFromPython,
  extractFunctionsFromRust,
  parseCandidateFunction,
  startCruxSession,
  synthesizeCounterfactualChallengersForPolyglotFunction,
  transpilePythonFunctionToTs,
  transpileRustFunctionToTs,
} from '../../crux-engine/src/index.mjs';
import { detectSmtSolvers } from '../../prover-smt/solvers.mjs';
import {
  collectAppBundleBinaries,
  inspectBinaryReadOnly,
  isBinaryMagic,
  isDatalessStat,
} from './binary-inspector.mjs';

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.py', '.rs']);
const IGNORED_DIRS = new Set([
  '.git',
  '.islx',
  'node_modules',
  'dist',
  'dist-desktop',
  'dist-isl',
  'build',
  'target',
  '__pycache__',
  '.venv',
  'vendor',
  '.next',
  'coverage',
  'tests',
  '__tests__',
  'test',
  'fixtures',
  'docs',
  'retired-scenes',
]);

const MAX_SOURCE_FILE_BYTES = 256 * 1024;
const MAX_SCANNED_FILES = 128;
const MAX_DIR_DEPTH = 6;

function sha256Hex(input) {
  return createHash('sha256').update(input).digest('hex');
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((x) => canonicalJson(x)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys
    .filter((k) => value[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
    .join(',')}}`;
}

function splitIdentifierTokens(ident) {
  return String(ident || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .toLowerCase()
    .split(/\s+/)
    .filter((tok) => tok.length >= 2);
}

function toKebabId(str) {
  return splitIdentifierTokens(str).join('-') || 'kernel';
}

function toPascalName(str) {
  return splitIdentifierTokens(str)
    .map((t) => t.charAt(0).toUpperCase() + t.slice(1))
    .join('') || 'Kernel';
}

const ACTION_VERB_SET = new Set([
  'calculate',
  'compute',
  'clamp',
  'encode',
  'decode',
  'pack',
  'unpack',
  'parse',
  'verify',
  'validate',
  'check',
  'estimate',
  'allocate',
  'prorate',
  'convert',
  'normalize',
  'score',
  'hash',
  'frame',
  'quote',
  'settle',
  'reserve',
  'transfer',
]);

const FACET_KEYWORDS = [
  { words: ['fee', 'refund', 'cents', 'price', 'tax', 'levy', 'payout', 'ledger', 'balance', 'discount', 'prorate'], facet: 'finance' },
  { words: ['frame', 'nalu', 'packet', 'crc', 'checksum', 'byte', 'codec', 'encode', 'decode', 'header', 'leb128'], facet: 'codec' },
  { words: ['rate', 'quota', 'limit', 'retry', 'backoff', 'bucket', 'throttle', 'window', 'ttl', 'timeout'], facet: 'reliability' },
  { words: ['width', 'height', 'fps', 'pixel', 'scale', 'audio', 'video', 'pcm', 'sample', 'stream'], facet: 'media' },
  { words: ['auth', 'role', 'tier', 'permission', 'token', 'nonce', 'epoch', 'version'], facet: 'security' },
];

/**
 * Derives cleanroom semantic signature metadata (`domainFacets`, `actionVerbs`,
 * `entityTargets`, `triggerPhrases`) strictly from normalized function & parameter
 * identifiers — never copying raw comments or string literals from target source.
 */
export function deriveCleanroomSemanticMetadata(fnName, params = [], extraFacets = []) {
  const fnTokens = splitIdentifierTokens(fnName);
  const paramTokens = params.flatMap((p) => splitIdentifierTokens(p));
  const allTokens = [...new Set([...fnTokens, ...paramTokens])];

  const actionVerbs = fnTokens.filter((t) => ACTION_VERB_SET.has(t));
  if (actionVerbs.length === 0) actionVerbs.push('compute');

  const entityTargets = fnTokens.filter((t) => !ACTION_VERB_SET.has(t));
  if (entityTargets.length === 0) entityTargets.push('value');

  const facets = new Set(extraFacets);
  for (const rule of FACET_KEYWORDS) {
    if (allTokens.some((tok) => rule.words.includes(tok))) {
      facets.add(rule.facet);
    }
  }
  if (facets.size === 0) facets.add('computation');

  const humanPhrase = fnTokens.join(' ');
  const paramListPhrase = params.length > 0 ? `with ${params.join(', ')}` : '';
  const triggerPhrases = [
    humanPhrase,
    `${actionVerbs[0]} ${entityTargets.join(' ')}`.trim(),
    `${humanPhrase} ${paramListPhrase}`.trim(),
  ].filter((p, idx, arr) => p.length >= 3 && arr.indexOf(p) === idx);

  return {
    capabilityId: `rea.${[...facets][0]}.${toKebabId(fnName)}`,
    title: splitIdentifierTokens(fnName)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' '),
    domainFacets: [...facets],
    actionVerbs,
    entityTargets,
    triggerPhrases,
  };
}

/**
 * Builds a cleanroom pure-numeric `.islx` guard domain synthesized solely from
 * binary architectural blueprint metadata (used when inspecting standalone binaries).
 */
export function synthesizeBinaryBlueprintIslx(blueprintId, targetLabel) {
  const pascal = toPascalName(`${basename(targetLabel, extname(targetLabel))} ${blueprintId}`);
  const domainName = `${pascal}Contract`;

  if (blueprintId === 'nalu-frame-budget-codec' || blueprintId === 'bounded-frame-ring-codec') {
    return {
      domainName,
      exportFnName: 'validate_frame_budget',
      params: ['payloadBytes', 'maxBudgetBytes', 'headerBytes'],
      safetySpec: {
        inputBounds: {
          payloadBytes: { min: 0, max: 67_108_864 },
          maxBudgetBytes: { min: 64, max: 67_108_864 },
          headerBytes: { min: 4, max: 4096 },
        },
      },
      canonicalTsCode: `export function validate_frame_budget(payloadBytes: number, maxBudgetBytes: number, headerBytes: number): number {
  if (payloadBytes <= 0 || headerBytes < 4) {
    return -1;
  }
  const totalFrameBytes = payloadBytes + headerBytes;
  if (totalFrameBytes > maxBudgetBytes) {
    return 0;
  }
  return totalFrameBytes;
}`,
      summary: 'Cleanroom frame-allocation budget guard derived from REA media/codec surface inspection.',
    };
  }

  if (blueprintId === 'pcm-watchdog-ring-ledger') {
    return {
      domainName,
      exportFnName: 'evaluate_audio_watchdog_ms',
      params: ['unconsumedMs', 'watchdogLimitMs', 'bufferedFrames'],
      safetySpec: {
        inputBounds: {
          unconsumedMs: { min: 0, max: 3_600_000 },
          watchdogLimitMs: { min: 1000, max: 300_000 },
          bufferedFrames: { min: 0, max: 1_000_000 },
        },
      },
      canonicalTsCode: `export function evaluate_audio_watchdog_ms(unconsumedMs: number, watchdogLimitMs: number, bufferedFrames: number): number {
  if (bufferedFrames <= 0) {
    return 0;
  }
  if (unconsumedMs >= watchdogLimitMs) {
    return -1;
  }
  return watchdogLimitMs - unconsumedMs;
}`,
      summary: 'Cleanroom unconsumed-audio ring-buffer watchdog law derived from REA audio surface inspection.',
    };
  }

  if (blueprintId === 'pointer-coordinate-bounds-clamp') {
    return {
      domainName,
      exportFnName: 'clamp_pointer_target_px',
      params: ['rawCoordPx', 'minBoundPx', 'maxBoundPx'],
      safetySpec: {
        inputBounds: {
          rawCoordPx: { min: -32_768, max: 32_768 },
          minBoundPx: { min: 0, max: 16_384 },
          maxBoundPx: { min: 1, max: 16_384 },
        },
      },
      canonicalTsCode: `export function clamp_pointer_target_px(rawCoordPx: number, minBoundPx: number, maxBoundPx: number): number {
  if (maxBoundPx <= minBoundPx) {
    return -1;
  }
  if (rawCoordPx < minBoundPx) {
    return minBoundPx;
  }
  if (rawCoordPx > maxBoundPx) {
    return maxBoundPx;
  }
  return rawCoordPx;
}`,
      summary: 'Cleanroom screen-coordinate confinement guard derived from REA UI-automation/pointer surface inspection.',
    };
  }

  if (blueprintId === 'fuzzy-prefix-match-scorer') {
    return {
      domainName,
      exportFnName: 'score_fuzzy_prefix_match',
      params: ['exactPrefixChars', 'matchedChars', 'gapPenalty'],
      safetySpec: {
        inputBounds: {
          exactPrefixChars: { min: 0, max: 512 },
          matchedChars: { min: 0, max: 512 },
          gapPenalty: { min: 0, max: 5000 },
        },
      },
      canonicalTsCode: `export function score_fuzzy_prefix_match(exactPrefixChars: number, matchedChars: number, gapPenalty: number): number {
  if (matchedChars <= 0) {
    return 0;
  }
  const rawScore = exactPrefixChars * 25 + matchedChars * 10 - gapPenalty;
  if (rawScore < 1) {
    return 1;
  }
  return rawScore;
}`,
      summary: 'Cleanroom command-palette fuzzy prefix ranker derived from REA FFI matcher surface inspection.',
    };
  }

  if (blueprintId === 'monotonic-release-build-guard') {
    return {
      domainName,
      exportFnName: 'verify_monotonic_release_build',
      params: ['candidateBuild', 'installedBuild', 'minAllowedBuild'],
      safetySpec: {
        inputBounds: {
          candidateBuild: { min: 0, max: 1_000_000_000 },
          installedBuild: { min: 0, max: 1_000_000_000 },
          minAllowedBuild: { min: 0, max: 1_000_000_000 },
        },
      },
      canonicalTsCode: `export function verify_monotonic_release_build(candidateBuild: number, installedBuild: number, minAllowedBuild: number): number {
  if (candidateBuild < minAllowedBuild) {
    return -1;
  }
  if (candidateBuild <= installedBuild) {
    return 0;
  }
  return candidateBuild;
}`,
      summary: 'Cleanroom anti-downgrade auto-update build verifier derived from REA Sparkle/Squirrel surface inspection.',
    };
  }

  if (blueprintId === 'guest-memory-page-aligner') {
    return {
      domainName,
      exportFnName: 'align_guest_memory_page_bytes',
      params: ['requestedBytes', 'pageSizeBytes', 'maxVmBytes'],
      safetySpec: {
        inputBounds: {
          requestedBytes: { min: 1, max: 68_719_476_736 },
          pageSizeBytes: { min: 4096, max: 65_536 },
          maxVmBytes: { min: 4096, max: 68_719_476_736 },
        },
      },
      canonicalTsCode: `export function align_guest_memory_page_bytes(requestedBytes: number, pageSizeBytes: number, maxVmBytes: number): number {
  if (requestedBytes <= 0 || pageSizeBytes <= 0) {
    return -1;
  }
  const pages = Math.ceil(requestedBytes / pageSizeBytes);
  const aligned = pages * pageSizeBytes;
  if (aligned > maxVmBytes) {
    return 0;
  }
  return aligned;
}`,
      summary: 'Cleanroom hypervisor guest-memory page alignment guard derived from REA virtualization surface inspection.',
    };
  }

  if (blueprintId === 'widget-refresh-budget-clamp') {
    return {
      domainName,
      exportFnName: 'compute_widget_refresh_interval_sec',
      params: ['requestedSec', 'minFloorSec', 'dailyBudgetRemaining'],
      safetySpec: {
        inputBounds: {
          requestedSec: { min: 1, max: 86_400 },
          minFloorSec: { min: 60, max: 3600 },
          dailyBudgetRemaining: { min: 0, max: 200 },
        },
      },
      canonicalTsCode: `export function compute_widget_refresh_interval_sec(requestedSec: number, minFloorSec: number, dailyBudgetRemaining: number): number {
  if (dailyBudgetRemaining <= 0) {
    return 3600;
  }
  if (requestedSec < minFloorSec) {
    return minFloorSec;
  }
  return requestedSec;
}`,
      summary: 'Cleanroom WidgetKit timeline refresh quota law derived from REA widget extension surface inspection.',
    };
  }

  if (blueprintId === 'epoch-ttl-replay-verifier') {
    return {
      domainName,
      exportFnName: 'verify_epoch_ttl_window',
      params: ['nowEpochSec', 'issuedAtSec', 'ttlSec'],
      safetySpec: {
        inputBounds: {
          nowEpochSec: { min: 0, max: 4_102_444_800 },
          issuedAtSec: { min: 0, max: 4_102_444_800 },
          ttlSec: { min: 1, max: 2_592_000 },
        },
      },
      canonicalTsCode: `export function verify_epoch_ttl_window(nowEpochSec: number, issuedAtSec: number, ttlSec: number): number {
  if (nowEpochSec < issuedAtSec) {
    return -1;
  }
  if (nowEpochSec - issuedAtSec >= ttlSec) {
    return 0;
  }
  return ttlSec - (nowEpochSec - issuedAtSec);
}`,
      summary: 'Cleanroom strict TTL token window verifier derived from REA cryptography surface inspection.',
    };
  }

  if (blueprintId === 'monotonic-cas-kv-guard') {
    return {
      domainName,
      exportFnName: 'verify_cas_version_step',
      params: ['expectedVersion', 'currentVersion', 'watermarkVersion'],
      safetySpec: {
        inputBounds: {
          expectedVersion: { min: 0, max: 1_000_000_000 },
          currentVersion: { min: 0, max: 1_000_000_000 },
          watermarkVersion: { min: 0, max: 1_000_000_000 },
        },
      },
      canonicalTsCode: `export function verify_cas_version_step(expectedVersion: number, currentVersion: number, watermarkVersion: number): number {
  if (expectedVersion !== currentVersion) {
    return -1;
  }
  const next = currentVersion + 1;
  if (next <= watermarkVersion) {
    return watermarkVersion + 1;
  }
  return next;
}`,
      summary: 'Cleanroom ABA-safe monotonic CAS watermark step derived from REA persistence surface inspection.',
    };
  }

  if (blueprintId === 'ipc-payload-frame-guard') {
    return {
      domainName,
      exportFnName: 'validate_ipc_envelope_bytes',
      params: ['bodyBytes', 'maxEnvelopeBytes', 'overheadBytes'],
      safetySpec: {
        inputBounds: {
          bodyBytes: { min: 0, max: 16_777_216 },
          maxEnvelopeBytes: { min: 256, max: 16_777_216 },
          overheadBytes: { min: 8, max: 4096 },
        },
      },
      canonicalTsCode: `export function validate_ipc_envelope_bytes(bodyBytes: number, maxEnvelopeBytes: number, overheadBytes: number): number {
  if (bodyBytes < 0 || overheadBytes < 8) {
    return -1;
  }
  const total = bodyBytes + overheadBytes;
  if (total > maxEnvelopeBytes) {
    return 0;
  }
  return total;
}`,
      summary: 'Cleanroom renderer-to-host IPC envelope size guard derived from REA hybrid webview host inspection.',
    };
  }

  return {
    domainName,
    exportFnName: 'verify_sequence_window',
    params: ['incomingSeq', 'lastCommittedSeq', 'maxWindow'],
    safetySpec: {
      inputBounds: {
        incomingSeq: { min: 0, max: 1_000_000_000 },
        lastCommittedSeq: { min: 0, max: 1_000_000_000 },
        maxWindow: { min: 1, max: 65_536 },
      },
    },
    canonicalTsCode: `export function verify_sequence_window(incomingSeq: number, lastCommittedSeq: number, maxWindow: number): number {
  if (incomingSeq <= lastCommittedSeq) {
    return 0;
  }
  if (incomingSeq - lastCommittedSeq > maxWindow) {
    return -1;
  }
  return incomingSeq;
}`,
    summary: 'Cleanroom monotonic sequence-window guard derived from REA binary surface inspection.',
  };
}

function readRegularFileBounded(absPath, maxBytes) {
  const lst = lstatSync(absPath);
  if (lst.isSymbolicLink() || !lst.isFile() || isDatalessStat(lst)) return null;
  const fd = openSync(absPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const st = fstatSync(fd);
    if (st.size === 0) return null;
    const cap = Math.min(st.size, maxBytes);
    const buf = Buffer.alloc(cap);
    const n = readSync(fd, buf, 0, cap, 0);
    return { bytes: buf.subarray(0, n), totalSize: st.size, truncated: st.size > n };
  } finally {
    closeSync(fd);
  }
}

function collectTargetInventory(targetPath, { maxScannedFiles = MAX_SCANNED_FILES } = {}) {
  const absRoot = resolve(String(targetPath));
  const lst = lstatSync(absRoot);
  if (lst.isSymbolicLink()) {
    throw new Error('REA Swarm refuses symbolic link targets.');
  }
  if (isDatalessStat(lst)) {
    return { rootDir: absRoot, sourceFiles: [], binaryTargets: [] };
  }

  const sourceFiles = [];
  const binaryTargets = [];

  if (lst.isDirectory() && absRoot.endsWith('.app')) {
    binaryTargets.push(...collectAppBundleBinaries(absRoot));
    return { rootDir: absRoot, sourceFiles, binaryTargets };
  }

  if (lst.isFile()) {
    const ext = extname(absRoot).toLowerCase();
    const head = readRegularFileBounded(absRoot, 16);
    if (head && isBinaryMagic(head.bytes)) {
      binaryTargets.push({ absPath: absRoot, relPath: basename(absRoot) });
    } else if (SOURCE_EXTENSIONS.has(ext) && !absRoot.endsWith('.d.ts')) {
      sourceFiles.push({ absPath: absRoot, relPath: basename(absRoot), ext });
    } else if (head) {
      binaryTargets.push({ absPath: absRoot, relPath: basename(absRoot) });
    }
    return { rootDir: resolve(absRoot, '..'), sourceFiles, binaryTargets };
  }

  if (!lst.isDirectory()) {
    throw new Error('Unsupported target type for REA Swarm inspection.');
  }

  const walk = (dir, depth) => {
    if (depth > MAX_DIR_DEPTH || sourceFiles.length + binaryTargets.length >= maxScannedFiles) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const entry of entries) {
      if (sourceFiles.length + binaryTargets.length >= maxScannedFiles) break;
      if (IGNORED_DIRS.has(entry.name)) continue;
      if (/\.(?:test|spec|d)\.[cm]?[jt]sx?$/i.test(entry.name) || /\.min\.js$/i.test(entry.name)) continue;
      const full = join(dir, entry.name);
      let st;
      try {
        st = lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink() || isDatalessStat(st)) continue;

      if (st.isDirectory()) {
        if (entry.name.endsWith('.app')) {
          binaryTargets.push(...collectAppBundleBinaries(full));
        } else {
          walk(full, depth + 1);
        }
        continue;
      }

      if (!st.isFile()) continue;
      const ext = extname(entry.name).toLowerCase();
      if (SOURCE_EXTENSIONS.has(ext)) {
        if (st.size <= MAX_SOURCE_FILE_BYTES) {
          sourceFiles.push({ absPath: full, relPath: relative(absRoot, full), ext });
        }
        continue;
      }
      if (ext === '.wasm' || ext === '.dylib' || ext === '') {
        const head = readRegularFileBounded(full, 32);
        if (head && isBinaryMagic(head.bytes)) {
          binaryTargets.push({ absPath: full, relPath: relative(absRoot, full) });
        }
      }
    }
  };

  walk(absRoot, 0);
  return { rootDir: absRoot, sourceFiles, binaryTargets };
}

/**
 * Extracts all candidate pure functions from a `.ts`, `.js`, `.py`, or `.rs` source string
 * and normalizes each into a canonical TypeScript AST representation accepted by `parseCandidateFunction`.
 * Also handles unexported top-level JS/TS `function foo(...)` declarations so internal pure helpers
 * are dissected alongside exported entrypoints.
 */
function extractPureFunctionsFromSource(content, ext) {
  if (ext === '.py') {
    const fns = extractFunctionsFromPython(content);
    const out = [];
    for (const fn of fns) {
      try {
        const tsCode = transpilePythonFunctionToTs(fn.code);
        const parsed = parseCandidateFunction(tsCode);
        out.push({
          fnName: parsed.fnName,
          params: parsed.params,
          language: 'python',
          canonicalTsCode: tsCode,
          originSha256: sha256Hex(fn.code),
        });
      } catch {
        // Non-pure / unsupported IO helper — left for stateful domain worker
      }
    }
    return out;
  }

  if (ext === '.rs') {
    const fns = extractFunctionsFromRust(content);
    const out = [];
    for (const fn of fns) {
      try {
        const tsCode = transpileRustFunctionToTs(fn.code);
        const parsed = parseCandidateFunction(tsCode);
        out.push({
          fnName: parsed.fnName,
          params: parsed.params,
          language: 'rust',
          canonicalTsCode: tsCode,
          originSha256: sha256Hex(fn.code),
        });
      } catch {
        // Non-pure / effectful Rust function — left for stateful domain worker
      }
    }
    return out;
  }

  // TypeScript / JavaScript: support `export function`, standalone `function`, and top-level typed arrow functions
  const normalizedExported = content
    .replace(
      /^(\s*)(?:export\s+)?const\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*\(([^()\n]*)\)\s*(?::\s*[A-Za-z0-9_<>|\s]+)?\s*=>\s*\{/gm,
      '$1export function $2($3) {',
    )
    .replace(
      /^(\s*)(?:export\s+)?const\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*\(([^()\n]*)\)\s*(?::\s*[A-Za-z0-9_<>|\s]+)?\s*=>\s*([^{;\n][^;\n]*);/gm,
      '$1export function $2($3) { return $4; }',
    )
    .replace(/^(\s*)function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/gm, '$1export function $2(');
  const tsFns = extractExportedFunctionsFromTs(normalizedExported);
  const seen = new Set();
  const out = [];
  for (const fn of tsFns) {
    if (seen.has(fn.fnName)) continue;
    try {
      const parsed = parseCandidateFunction(fn.code);
      seen.add(parsed.fnName);
      out.push({
        fnName: parsed.fnName,
        params: parsed.params,
        language: ext === '.ts' || ext === '.tsx' ? 'typescript' : 'javascript',
        canonicalTsCode: fn.code,
        originSha256: sha256Hex(fn.code),
      });
    } catch {
      // Non-pure / async / object-mutating function — left for stateful domain worker
    }
  }
  return out;
}

/**
 * Worker 1: `rea-surface` — Binary, Bundle & Topology Surface Inspector.
 */
async function runSurfaceWorker(inventory) {
  const startedAt = performance.now();
  const binaryReceipts = [];
  const binaryBlueprintKernels = [];
  const seenBlueprintFns = new Set();

  for (const bin of inventory.binaryTargets) {
    let receipt;
    try {
      receipt = inspectBinaryReadOnly(bin.absPath, { label: bin.relPath });
    } catch {
      continue;
    }
    if (receipt.ok) {
      binaryReceipts.push(receipt);
      for (const bp of receipt.recommendedBlueprints || []) {
        const synth = synthesizeBinaryBlueprintIslx(bp, bin.relPath);
        if (seenBlueprintFns.has(synth.exportFnName)) continue;
        seenBlueprintFns.add(synth.exportFnName);
        binaryBlueprintKernels.push({
          blueprintId: bp,
          fromEvidenceId: receipt.evidenceId,
          relPath: bin.relPath,
          ...synth,
        });
      }
    }
  }

  const languageCounts = {};
  for (const sf of inventory.sourceFiles) {
    const lang =
      sf.ext === '.py' ? 'python' : sf.ext === '.rs' ? 'rust' : sf.ext.startsWith('.ts') ? 'typescript' : 'javascript';
    languageCounts[lang] = (languageCounts[lang] || 0) + 1;
  }

  const topologySummary = {
    scannedSourceFiles: inventory.sourceFiles.length,
    scannedBinaries: binaryReceipts.length,
    languageCounts,
    binaryEvidenceIds: binaryReceipts.map((r) => r.evidenceId),
  };
  const surfaceEvidenceId = `ev_${sha256Hex(canonicalJson({ topologySummary, binaryReceipts }))}`;

  return {
    workerId: 'rea-surface',
    elapsedMs: Math.round(performance.now() - startedAt),
    surfaceEvidenceId,
    topologySummary,
    binaryReceipts,
    binaryBlueprintKernels,
  };
}

/**
 * Worker 2: `rea-dissector-pure` — Polyglot Pure Kernel & Silent-Decision X-Ray Dissector.
 */
async function runPureDissectorWorker(inventory, { timeoutMs = 3500 } = {}) {
  const startedAt = performance.now();
  const pureUnits = [];

  for (const sf of inventory.sourceFiles) {
    const read = readRegularFileBounded(sf.absPath, MAX_SOURCE_FILE_BYTES);
    if (!read) continue;
    const text = read.bytes.toString('utf8');
    const extracted = extractPureFunctionsFromSource(text, sf.ext);

    for (const fn of extracted) {
      const spec = synthesizeCounterfactualChallengersForPolyglotFunction(fn.fnName, fn.canonicalTsCode, {
        relFilePath: sf.relPath,
        language: fn.language,
      });

      // Ensure at least one valid candidate so Dual-SMT verifies semantic fidelity even for unambiguous functions
      const candidates =
        spec.candidates && spec.candidates.length > 0
          ? spec.candidates
          : [
              {
                id: 'observed-impl',
                label: `Observed ${fn.language} implementation (${fn.fnName})`,
                origin: 'observed-repo',
                rationale: 'Cleanroom AST lowered from target function.',
                code: fn.canonicalTsCode,
              },
            ];

      let session;
      let snapshot;
      try {
        session = await startCruxSession({
          intent: `Cleanroom behavioral specification for ${fn.fnName}`,
          domainName: `${toPascalName(fn.fnName)}Domain`,
          behaviorName: toPascalName(fn.fnName),
          exportFnName: fn.fnName,
          domainSeverityHint: spec.domainSeverityHint,
          unmodeledDimensions: spec.unmodeledDimensions,
          safetySpec: spec.safetySpec,
          candidates,
          timeoutMs,
        });
        snapshot = session.getStateSnapshot();
      } catch {
        continue;
      }

      const semanticMeta = deriveCleanroomSemanticMetadata(fn.fnName, fn.params);
      const unitEvidenceId = `ev_${sha256Hex(
        canonicalJson({
          relPath: sf.relPath,
          fnName: fn.fnName,
          params: fn.params,
          language: fn.language,
          originSha256: fn.originSha256,
        }),
      )}`;

      // Notice: `rawSource` is NEVER stored on the dissected unit so Wall B never sees proprietary comments/code!
      pureUnits.push({
        unitId: `pure:${sf.relPath}#${fn.fnName}`,
        tier: 'pure-kernel',
        evidenceId: unitEvidenceId,
        relPath: sf.relPath,
        originLanguage: fn.language,
        originSha256: fn.originSha256,
        fnName: fn.fnName,
        params: fn.params,
        domainName: `${toPascalName(fn.fnName)}Domain`,
        behaviorName: toPascalName(fn.fnName),
        safetySpec: spec.safetySpec,
        cruxCount: snapshot.cruxes.length,
        cruxes: snapshot.cruxes.map((c) => ({
          cruxId: c.cruxId,
          severity: c.severity,
          title: c.severityReason || `Disagreement on ${fn.fnName}`,
          witnessInputs: c.inputs,
          options: c.options.map((o) => ({
            optionId: o.optionId,
            expectedOutput: o.expectedOutput,
            matchesObservedRepoCode: Boolean(o.matchesObservedRepoCode),
            candidateIds: o.survivingCandidateIds || [],
            label: o.summary,
          })),
        })),
        semanticMeta,
        _cruxSession: session,
      });
    }
  }

  return {
    workerId: 'rea-dissector-pure',
    elapsedMs: Math.round(performance.now() - startedAt),
    pureUnits,
  };
}

/**
 * Worker 3: `rea-dissector-domain` — Stateful & Effectful Domain Archetype Dissector.
 */
async function runDomainDissectorWorker(inventory) {
  const startedAt = performance.now();
  const domainUnits = [];

  for (const sf of inventory.sourceFiles) {
    const read = readRegularFileBounded(sf.absPath, MAX_SOURCE_FILE_BYTES);
    if (!read) continue;
    const source = read.bytes.toString('utf8');
    const analysis = analyzeLegacySource(source, { filename: sf.relPath });

    // Promote file as a Tier 2 Stateful Domain unit when it exhibits state structures,
    // external effects, or concrete structural hazards/defects beyond pure scalar helpers.
    const isStatefulOrEffectful =
      analysis.stateStructures.length > 0 ||
      analysis.externalEffects.length > 0 ||
      analysis.defects.length > 0;

    if (!isStatefulOrEffectful) continue;

    const migration = synthesizeIslxMigration(analysis);
    const semanticMeta = deriveCleanroomSemanticMetadata(
      migration.domainName,
      analysis.entrypoints.map((e) => e.name).slice(0, 4),
      [analysis.archetype],
    );
    const unitEvidenceId = `ev_${sha256Hex(
      canonicalJson({
        relPath: sf.relPath,
        sourceHash: analysis.sourceHash,
        archetype: migration.archetype,
        defectCodes: analysis.defectCodes,
        silentAssumptionIds: analysis.silentAssumptionIds,
      }),
    )}`;

    domainUnits.push({
      unitId: `domain:${sf.relPath}#${migration.domainName}`,
      tier: 'stateful-domain',
      evidenceId: unitEvidenceId,
      relPath: sf.relPath,
      originLanguage: analysis.language,
      originSha256: analysis.sourceHash,
      domainName: migration.domainName,
      archetype: migration.archetype,
      entrypoints: analysis.entrypoints.map((e) => ({ name: e.name, params: e.params })),
      externalEffects: analysis.externalEffects.map((e) => e.kind || e.name || String(e)),
      remediatedDefects: migration.fixedDefects,
      silentAssumptions: analysis.silentAssumptionIds,
      recommendedDecisions: migration.recommendedDecisions,
      cleanroomIslxSource: migration.islxSource,
      wasmGuardIslxSource: migration.wasmGuardIslxSource,
      semanticMeta,
    });
  }

  return {
    workerId: 'rea-dissector-domain',
    elapsedMs: Math.round(performance.now() - startedAt),
    domainUnits,
  };
}

/**
 * Runs all three read-only REA Swarm workers concurrently over `targetPath`
 * and returns a unified, cleanroom-safe Dissection Graph.
 */
export async function dissectTargetWithReaSwarm(targetPath, { timeoutMs = 3500 } = {}) {
  const startedAt = performance.now();
  const inventory = collectTargetInventory(targetPath);
  const solverInfo = detectSmtSolvers();

  const [surfaceReport, pureReport, domainReport] = await Promise.all([
    runSurfaceWorker(inventory),
    runPureDissectorWorker(inventory, { timeoutMs }),
    runDomainDissectorWorker(inventory),
  ]);

  // Any binary blueprints discovered by `rea-surface` also become compilable cleanroom pure units!
  const blueprintUnits = [];
  for (const bp of surfaceReport.binaryBlueprintKernels) {
    try {
      const session = await startCruxSession({
        intent: bp.summary,
        domainName: bp.domainName,
        behaviorName: toPascalName(bp.exportFnName),
        exportFnName: bp.exportFnName,
        safetySpec: bp.safetySpec,
        candidates: [
          {
            id: 'cleanroom-blueprint',
            label: bp.summary,
            origin: 'rea-binary-blueprint',
            rationale: `Synthesized from ${bp.fromEvidenceId}`,
            code: bp.canonicalTsCode,
          },
        ],
        timeoutMs,
      });
      const snap = session.getStateSnapshot();
      blueprintUnits.push({
        unitId: `blueprint:${bp.relPath}#${bp.exportFnName}`,
        tier: 'binary-blueprint-kernel',
        evidenceId: bp.fromEvidenceId,
        relPath: bp.relPath,
        originLanguage: 'binary-surface',
        originSha256: bp.fromEvidenceId.slice(3),
        fnName: bp.exportFnName,
        params: bp.params,
        domainName: bp.domainName,
        behaviorName: toPascalName(bp.exportFnName),
        safetySpec: bp.safetySpec,
        cruxCount: snap.cruxes.length,
        cruxes: [],
        semanticMeta: deriveCleanroomSemanticMetadata(bp.exportFnName, bp.params, ['binary-guard']),
        _cruxSession: session,
      });
    } catch {
      // Skip if solver unavailable
    }
  }

  return {
    ok: true,
    rootDir: inventory.rootDir,
    elapsedMs: Math.round(performance.now() - startedAt),
    solvers: solverInfo,
    workers: [
      { workerId: surfaceReport.workerId, elapsedMs: surfaceReport.elapsedMs },
      { workerId: pureReport.workerId, elapsedMs: pureReport.elapsedMs },
      { workerId: domainReport.workerId, elapsedMs: domainReport.elapsedMs },
    ],
    surface: surfaceReport,
    pureUnits: [...pureReport.pureUnits, ...blueprintUnits],
    domainUnits: domainReport.domainUnits,
  };
}
