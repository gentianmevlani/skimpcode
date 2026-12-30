import { Component, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { EngineOp, EngineResult } from '../shared/engine';

export const bridge = () => {
  if (!window.jargonaut) throw new Error('The Jargonaut bridge is unavailable.');
  return window.jargonaut;
};

/** One engine call that always settles with a result, so a rejected IPC call can never leave a screen loading or a button busy. */
const call = async <T,>(op: EngineOp, args: Record<string, unknown>): Promise<EngineResult<T>> => {
  try { return await bridge().engine<T>(op, args); }
  catch (e) { return { ok: false, error: e instanceof Error ? e.message : 'The engine did not answer.' }; }
};

/** Load one engine operation; `reload` re-runs it. Errors are shown, never swallowed. */
export function useEngine<T>(op: EngineOp, args: Record<string, unknown> = {}, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const generation = useRef(0);
  const reload = useCallback(async () => {
    const current = ++generation.current;
    setLoading(true);
    const result = await call<T>(op, args);
    if (current !== generation.current) return;
    if (result.ok) { setData(result.result ?? null); setError(null); } else setError(result.error ?? 'Engine error.');
    setLoading(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { void reload(); }, [reload]);
  return { data, error, loading, reload, setData };
}

export async function act<T>(op: EngineOp, args: Record<string, unknown> = {}): Promise<EngineResult<T>> {
  return call<T>(op, args);
}

export function PageHead({ title, lede, children }: { title: string; lede?: ReactNode; children?: ReactNode }) {
  return (
    <header className="page-head">
      <div><h1>{title}</h1>{lede ? <p>{lede}</p> : null}</div>
      {children ? <div className="page-head__actions">{children}</div> : null}
    </header>
  );
}

export function Plate({ title, sub, actions, flush, children }: { title?: ReactNode; sub?: ReactNode; actions?: ReactNode; flush?: boolean; children: ReactNode }) {
  return (
    <section className={'plate' + (flush ? ' plate--flush' : '')}>
      {title || actions ? <div className="plate__head" style={flush ? { padding: '16px 20px 0' } : undefined}>{title ? <h2>{title}</h2> : null}{actions}</div> : null}
      {sub ? <p className="plate__sub" style={flush ? { padding: '0 20px' } : undefined}>{sub}</p> : null}
      {children}
    </section>
  );
}

export type Tone = 'ok' | 'wait' | 'idle' | 'bad';
export const Verdict = ({ tone, children }: { tone: Tone; children: ReactNode }) => <span className={`verdict verdict--${tone}`}>{children}</span>;

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="empty"><strong>{title}</strong>{children}</div>;
}

export const Path = ({ value }: { value: string | null | undefined }) => <span className="path" title={value ?? ''}>{value ?? '—'}</span>;

export const bytes = (n: number | null | undefined) => {
  if (n === null || n === undefined) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n, i = 0;
  while (v >= 1000 && i < units.length - 1) { v /= 1000; i++; }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
};

export const ago = (iso: string | null | undefined) => {
  if (!iso) return '—';
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (!Number.isFinite(s)) return '—';
  if (s < 90) return 'just now';
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
};

export function ErrorLine({ error }: { error: string | null }) {
  return error ? <p className="error selectable" role="alert">{error}</p> : null;
}

/** A page that throws shows its error and a way back, instead of blanking the whole window. */
export class PageBoundary extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null };
  static getDerivedStateFromError(e: unknown) { return { error: e instanceof Error ? e.message : String(e) }; }
  render() {
    if (this.state.error === null) return this.props.children;
    return <div className="empty" role="alert"><strong>This page could not be shown</strong><p className="selectable">{this.state.error}</p>
      <button className="btn" onClick={() => this.setState({ error: null })}>Try again</button></div>;
  }
}
