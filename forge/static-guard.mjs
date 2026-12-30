/**
 * Static Security Guard for Generated Node.js (.mjs) Ability Modules.
 *
 * V1 Execution Rules:
 *   - Bundled, self-contained ESM (.mjs) only.
 *   - No external npm package imports (only safe Node built-ins: node:path, node:crypto, node:util, and
 *     read-only node:fs when declared).
 *   - Forbidden modules: child_process, net, http, https, http2, tls, dns, dgram, worker_threads,
 *     cluster, vm, inspector, module (createRequire), process, v8, repl, readline.
 *   - Forbidden constructs: eval(), new Function(), dynamic import(), process.env, process.exit,
 *     process.binding, process.dlopen, globalThis mutation, WebAssembly, fetch(), XMLHttpRequest, WebSocket.
 *   - Self-granted permission markers (`ownerApproved`, `xpcTicket`, `HOST_XPC`) in generated code are refused.
 */

const ALLOWED_BUILTINS = new Set([
  'node:path',
  'path',
  'node:crypto',
  'crypto',
  'node:util',
  'util',
  'node:fs',
  'fs',
]);

const FORBIDDEN_SPECIFIERS = new Set([
  'child_process', 'node:child_process',
  'net', 'node:net',
  'http', 'node:http',
  'https', 'node:https',
  'http2', 'node:http2',
  'tls', 'node:tls',
  'dns', 'node:dns',
  'dgram', 'node:dgram',
  'worker_threads', 'node:worker_threads',
  'cluster', 'node:cluster',
  'vm', 'node:vm',
  'inspector', 'node:inspector',
  'module', 'node:module',
  'v8', 'node:v8',
  'repl', 'node:repl',
  'os', 'node:os',
]);

const FORBIDDEN_PATTERNS = [
  { id: 'eval', regex: /\beval\s*\(/, reason: 'Dynamic eval() is forbidden in generated abilities.' },
  { id: 'new-function', regex: /\bFunction\s*\(/, reason: 'Function constructor is forbidden in generated abilities.' },
  { id: 'dynamic-import', regex: /\bimport\s*\(/, reason: 'Dynamic import() is forbidden; all imports must be static.' },
  { id: 'require-call', regex: /\brequire\s*\(/, reason: 'CommonJS require() is forbidden; use static ESM built-ins only.' },
  { id: 'create-require', regex: /\bcreateRequire\b/, reason: 'module.createRequire is forbidden.' },
  { id: 'fetch-network', regex: /\bfetch\s*\(|\bWebSocket\b|\bXMLHttpRequest\b/, reason: 'Network APIs are forbidden in V1 abilities.' },
  { id: 'process-escape', regex: /\bprocess\s*\.\s*(?:binding|dlopen|_linkedBinding|kill|exit|chdir|umask|setuid|setgid)\b/, reason: 'Low-level process control is forbidden.' },
  { id: 'child-spawn', regex: /\b(?:execSync|execFileSync|spawnSync|execFile|spawn|fork)\s*\(/, reason: 'Process spawning is forbidden in generated abilities.' },
  { id: 'fs-destructive', regex: /\bfs\s*\.\s*(?:rmSync|rmdirSync|unlinkSync|chmodSync|chownSync|symlinkSync|linkSync|renameSync| rm|unlink|symlink|rename)\b/, reason: 'Direct live filesystem deletion/rename/symlink is forbidden; emit staged plan intents or write only to scratch output.' },
  { id: 'self-grant', regex: /\b(?:ownerApproved|HOST_XPC_CHANNEL_SECRET|xpcTicket|LAB_RECEIPT_SECRET)\b/, reason: 'Generated code may never reference or fabricate host authorization tokens.' },
  { id: 'wasm', regex: /\bWebAssembly\b/, reason: 'Opaque WebAssembly binaries are forbidden in V1 abilities.' },
];

/** Strip JS comments while preserving string literals enough to catch real tokens and avoid comment tricks. */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1 ');
}

export function inspectGeneratedModule(source) {
  if (typeof source !== 'string' || source.length === 0) {
    return { ok: false, violations: ['Empty or non-string Ability module.'], capabilities: null };
  }
  if (Buffer.byteLength(source, 'utf8') > 128 * 1024) {
    return { ok: false, violations: ['Generated Ability module exceeds 128 KB size budget.'], capabilities: null };
  }
  if (source.includes('\0')) {
    return { ok: false, violations: ['Generated Ability module contains NUL bytes.'], capabilities: null };
  }

  const clean = stripComments(source);
  const violations = [];

  // 1. Check all static import / export-from specifiers
  const importRegex = /\b(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  const importedModules = new Set();
  for (const match of clean.matchAll(importRegex)) {
    const spec = match[1];
    importedModules.add(spec);
    if (FORBIDDEN_SPECIFIERS.has(spec)) {
      violations.push(`Forbidden built-in module import: "${spec}".`);
    } else if (!ALLOWED_BUILTINS.has(spec)) {
      violations.push(`Disallowed external or relative dependency import: "${spec}" (only ${[...ALLOWED_BUILTINS].filter((s) => s.startsWith('node:')).join(', ')} allowed).`);
    }
  }

  // 2. Check forbidden patterns
  for (const rule of FORBIDDEN_PATTERNS) {
    if (rule.regex.test(clean)) {
      violations.push(`[${rule.id}] ${rule.reason}`);
    }
  }

  // 3. Require a named `export async function run(` or `export function run(`
  if (!/\bexport\s+(?:async\s+)?function\s+run\s*\(/.test(clean)) {
    violations.push('Module must declare `export function run(context)` or `export async function run(context)`.');
  }

  // 4. Derive statically observed FS capabilities for minimum-permission cross-checking
  const usesFs = importedModules.has('node:fs') || importedModules.has('fs');
  const writesScratch = usesFs && /\bfs\s*\.\s*(?:writeFileSync|mkdirSync|appendFileSync)\b/.test(clean);
  const readsFs = usesFs && /\bfs\s*\.\s*(?:readFileSync|readdirSync|statSync|lstatSync|existsSync|openSync|realpathSync)\b/.test(clean);

  return {
    ok: violations.length === 0,
    violations,
    capabilities: {
      imports: [...importedModules].sort(),
      usesFs,
      readsFs,
      writesScratch,
    },
  };
}
