import { existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

function isMaterializedFile(filePath) {
  try {
    if (!filePath || !existsSync(filePath)) return false;
    const st = statSync(filePath);
    // Never open macOS iCloud dataless stubs (size > 0 && blocks === 0).
    return st.isFile() && st.size > 0 && st.blocks > 0;
  } catch {
    return false;
  }
}

function resolveMaterializedTypescriptPath() {
  const candidates = [
    process.env.ISLX_TYPESCRIPT_PATH || '',
    resolve(HERE, './typescript.cjs'),
    resolve(HERE, '../../node_modules/typescript/lib/typescript.js'),
    resolve(HERE, '../../../node_modules/typescript/lib/typescript.js'),
    resolve(HERE, '../../../../node_modules/typescript/lib/typescript.js'),
    (() => { try { return require.resolve('typescript'); } catch { return ''; } })(),
    '/tmp/islx-npm-cache/typescript.cjs',
    '/tmp/islx-cleanroom-verify/cli/package/islx-agent-runtime/executable-intelligence/src/typescript.cjs',
  ];

  for (const candidate of candidates) {
    if (isMaterializedFile(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    'Unable to locate a materialized TypeScript compiler (checked local node_modules and /tmp/islx-npm-cache/typescript.cjs).',
  );
}

// The compiler is ~9 MB; requiring it costs ~100 ms. Load it on first use, not at import: the MCP server
// and workspace host import this module on every agent turn, and most turns never parse code with it.
let real = null;
const load = () => (real ??= require(resolveMaterializedTypescriptPath()));
const ts = new Proxy({}, { get: (_, key) => load()[key], has: (_, key) => key in load() });

export default ts;
