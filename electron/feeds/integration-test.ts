/**
 * "Test connection": one cheap, read-only call per integration, built from the
 * registry entry. Pure apart from the injected fetch. The result never carries
 * the secret or the response body, only a status, a sentence and an account label.
 */
import type { IntegrationDef, IntegrationTestResult } from '../../shared/feeds/integrations.js';

export type TestFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  status: number;
  ok: boolean;
  json(): Promise<unknown>;
}>;

export interface BuiltRequest {
  readonly url: string;
  readonly method: 'GET' | 'POST';
  readonly headers: Record<string, string>;
  readonly body?: string;
}

/** Fill `{field}` placeholders (non-secret settings only) and attach auth. Throws on a missing value. */
export function buildTestRequest(def: IntegrationDef, values: Readonly<Record<string, string>>): BuiltRequest {
  const secretKeys = new Set(def.fields.filter((f) => f.secret).map((f) => f.key));
  const url = def.test.url.replace(/\{(\w+)\}/g, (_m, k: string) => {
    if (secretKeys.has(k)) throw new Error(`${def.name}: a secret cannot be placed in a URL`);
    const v = values[k] ?? def.fields.find((f) => f.key === k)?.defaultValue;
    if (!v) throw new Error(`${def.name}: ${k} is not set`);
    return k === 'host' ? v.replace(/\/+$/, '') : encodeURIComponent(v);
  });
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:') throw new Error(`${def.name}: test calls must use https`);
  const headers: Record<string, string> = { accept: 'application/json', 'user-agent': 'SkimpCode' };
  const need = (field: string) => {
    const v = values[field];
    if (!v) throw new Error(`${def.name}: not connected (no ${field})`);
    return v;
  };
  const auth = def.test.auth;
  if (auth.kind === 'bearer') headers.authorization = `Bearer ${need(auth.field)}`;
  else if (auth.kind === 'header') {
    headers[auth.header.toLowerCase()] = `${auth.prefix ?? ''}${need(auth.field)}`;
    for (const [k, v] of Object.entries(auth.extraHeaders ?? {})) headers[k.toLowerCase()] = v;
  } else if (auth.kind === 'basic') headers.authorization = `Basic ${Buffer.from(`${need(auth.userField)}:${need(auth.passwordField)}`).toString('base64')}`;
  if (def.test.body) headers['content-type'] = 'application/json';
  return { url, method: def.test.method, headers, ...(def.test.body ? { body: def.test.body } : {}) };
}

export function readPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const part of path.split('.')) {
    if (cur === null || cur === undefined) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function labelOf(def: IntegrationDef, body: unknown, paths: readonly string[] | undefined = def.test.labelPaths): string | null {
  for (const p of paths ?? []) {
    const v = readPath(body, p);
    if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 120);
    if (typeof v === 'boolean' && p === 'livemode') return v ? 'Live mode' : 'Test mode';
  }
  return null;
}

// Owner-facing wording, no status numbers or developer words (real app, 2026-11-17).
const STATUS_SENTENCE: Record<number, string> = {
  401: 'did not accept the key. Copy a fresh key from its dashboard and paste it again.',
  403: 'accepted the credentials but they lack permission for this read (403). Add the listed scope.',
  404: 'answered 404. Check the host or account ID.',
  429: 'is rate limiting (429). Try again in a minute.',
};

export async function runIntegrationTest(
  def: IntegrationDef,
  values: Readonly<Record<string, string>>,
  fetchImpl: TestFetch,
  opts: { now?: () => number; timeoutMs?: number; clock?: () => Date } = {},
): Promise<IntegrationTestResult> {
  const now = opts.now ?? Date.now;
  const started = now();
  const testedAt = (opts.clock ?? (() => new Date()))().toISOString();
  const done = (ok: boolean, status: number, message: string, accountLabel: string | null = null, workspaceLabel: string | null = null): IntegrationTestResult => ({
    ok, status, message, accountLabel, ...(workspaceLabel ? { workspaceLabel } : {}), testedAt, ms: Math.max(0, now() - started),
  });
  let req: BuiltRequest;
  try {
    req = buildTestRequest(def, values);
  } catch (err) {
    return done(false, 0, err instanceof Error ? err.message : String(err));
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 10_000);
  try {
    const res = await fetchImpl(req.url, { method: req.method, headers: req.headers, ...(req.body ? { body: req.body } : {}), signal: ctrl.signal });
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    if (!res.ok) return done(false, res.status, res.status === 401 && def.id === 'stripe' ? 'Stripe did not accept the key. Copy a fresh restricted or secret key from the Stripe Dashboard and paste it again.' : `${def.name} ${STATUS_SENTENCE[res.status] ?? `answered ${res.status}.`}`);
    if (def.test.okField && readPath(body, def.test.okField) !== true) {
      const err = readPath(body, 'error');
      return done(false, res.status, `${def.name} rejected the credentials${typeof err === 'string' ? ` (${err.slice(0, 60)})` : ''}.`);
    }
    if (def.id === 'linear' && readPath(body, 'errors')) return done(false, res.status, 'Linear rejected the key.');
    const label = labelOf(def, body);
    const workspace = labelOf(def, body, def.test.workspacePaths);
    return done(true, res.status, `Connected to ${def.name}${label ? ` as ${label}` : ''}${workspace && workspace !== label ? ` in ${workspace}` : ''}.`, label, workspace);
  } catch (err) {
    const aborted = (err as { name?: string })?.name === 'AbortError';
    return done(false, 0, aborted ? `${def.name} did not answer within ${Math.round((opts.timeoutMs ?? 10_000) / 1000)}s.` : `Could not reach ${new URL(req.url).host}.`);
  } finally {
    clearTimeout(timer);
  }
}
