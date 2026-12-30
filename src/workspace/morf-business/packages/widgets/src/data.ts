/**
 * Data access. A widget asks for exactly one view; the fetcher is injected
 * (HTTP in the generated app, the bridge in the desktop). Errors carry the
 * server's own message; nothing here ever invents a figure.
 */
import { useEffect, useState } from 'react';
import type { UserParams, ViewFetcher, ViewResult, WidgetSpec } from './types.js';

/** defaultParams, with user-bound params overridden by what the owner chose. */
export function resolveParams(spec: WidgetSpec, user: UserParams = {}): Record<string, unknown> {
  const params: Record<string, unknown> = { ...spec.defaultParams };
  for (const b of spec.paramBindings) {
    if (b.from === 'user-range' && user.range !== undefined) params[b.param] = user.range;
    if (b.from === 'user-project' && user.projectId !== undefined) params[b.param] = user.projectId;
  }
  return params;
}

/** Shape check of a response before any renderer sees it. Throws on anything off-contract. */
export function assertViewResult(value: unknown, viewId: string): ViewResult {
  const v = value as Partial<ViewResult> | null;
  if (!v || typeof v !== 'object') throw new Error('Malformed view response');
  if (v.viewId !== viewId) throw new Error(`View response is for "${String(v.viewId)}", expected "${viewId}"`);
  if (!Array.isArray(v.rows)) throw new Error('Malformed view response: rows missing');
  if (typeof v.asOf !== 'string' || Number.isNaN(Date.parse(v.asOf))) throw new Error('View response has no asOf time');
  const p = v.provenance;
  if (!p || typeof p.contractHash !== 'string' || !p.contractHash || typeof p.sqlHash !== 'string' || !p.sqlHash) {
    throw new Error('View response has no provenance');
  }
  return v as ViewResult;
}

/** Query string for `/api/views/:id`: scalars as-is, objects (e.g. {from,to}) as JSON. */
export function encodeParams(params: Record<string, unknown>): string {
  const q = new URLSearchParams();
  for (const key of Object.keys(params).sort()) {
    const value = params[key];
    if (value === undefined || value === null) continue;
    q.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
  }
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** The generated app's fetcher: `GET {base}/api/views/:id`, same-origin session cookie. */
export function createHttpViewFetcher(
  base = '',
  fetchImpl: typeof fetch = (...args) => fetch(...args),
): ViewFetcher {
  return async ({ viewId, params, signal }) => {
    const res = await fetchImpl(`${base}/api/views/${encodeURIComponent(viewId)}${encodeParams(params)}`, {
      method: 'GET',
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
      cache: 'no-store',
      signal,
    });
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    if (!res.ok) {
      const b = body as { error?: unknown; message?: unknown } | null;
      const message = typeof b?.error === 'string' ? b.error : typeof b?.message === 'string' ? b.message : `View request failed (${res.status})`;
      throw new Error(message);
    }
    return assertViewResult(body, viewId);
  };
}

export type ViewState =
  | { status: 'loading' }
  | { status: 'ready'; result: ViewResult }
  | { status: 'error'; message: string };

export async function loadView(fetcher: ViewFetcher, spec: WidgetSpec, params: Record<string, unknown>, signal?: AbortSignal): Promise<ViewState> {
  try {
    const result = assertViewResult(await fetcher({ viewId: spec.viewId, params, signal }), spec.viewId);
    return { status: 'ready', result };
  } catch (err) {
    return { status: 'error', message: err instanceof Error && err.message ? err.message : 'View request failed' };
  }
}

/** One widget's view read. Re-reads when the view or its params change. */
export function useViewResult(spec: WidgetSpec, params: Record<string, unknown>, fetcher: ViewFetcher): ViewState {
  const [state, setState] = useState<ViewState>({ status: 'loading' });
  const key = `${spec.viewId}${encodeParams(params)}`;
  useEffect(() => {
    const controller = new AbortController();
    let live = true;
    setState({ status: 'loading' });
    void loadView(fetcher, spec, params, controller.signal).then((next) => {
      if (live) setState(next);
    });
    return () => {
      live = false;
      controller.abort();
    };
    // `key` captures viewId + params by value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, fetcher]);
  return state;
}
