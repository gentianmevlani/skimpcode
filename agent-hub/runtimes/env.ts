/**
 * The environment an imported agent gets. It is built from an allowlist, so Jargonaut's own keys
 * (WHOLESTACK_*, ZETA_*, provider API keys held by the desktop, database URLs) never reach an agent
 * process. An agent authenticates through its vendor's own login; an API-key env var is passed only
 * when the owner names that exact variable for that agent.
 */
import { delimiter, dirname } from 'node:path';

const ALLOW = new Set([
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'TERM', 'TMPDIR', 'TZ', 'COLORTERM',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME',
]);
const ALLOW_PREFIX = ['LC_'];
const NEVER = /^(?:WHOLESTACK_|ZETA_|VOLITION_|SHIPGATE_|DATABASE_URL|POSTGRES|PG[A-Z]*$|STRIPE_|GITHUB_TOKEN|GH_TOKEN|NPM_TOKEN|AWS_|FLY_|RAILWAY_|VERCEL_|CEREBRAS_|TOGETHER_|OPENROUTER_)/;

export function agentEnv(base: NodeJS.ProcessEnv, opts: { passEnv?: readonly string[]; extraPath?: readonly string[] } = {}): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined || NEVER.test(k)) continue;
    if (ALLOW.has(k) || ALLOW_PREFIX.some((p) => k.startsWith(p))) out[k] = v;
  }
  for (const k of opts.passEnv ?? []) if (base[k] !== undefined) out[k] = base[k];
  if (opts.extraPath?.length) out.PATH = [...opts.extraPath, out.PATH ?? ''].filter(Boolean).join(delimiter);
  out.GIT_TERMINAL_PROMPT = '0';
  out.CI = '1';
  return out;
}

/** The directory of a resolved executable, so a node-based CLI finds its own `node`. */
export function binDirOf(path: string): string { return dirname(path); }
