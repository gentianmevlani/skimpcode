import { useFontChoice, useFontSize, useThemeFont } from '../../src/workspace-product/v4/use-theme-font';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { DESK_CARDS, type DeskAct, type DeskHome, type DeskLayerState } from '../../shared/desk-layer';
import { palette, themeFor } from '../../src/workspace-product/v4/themes';
// The query keeps this its own copy: sharing the file would make the bundler load it before the shell's older sheets, which then win.
import '../../src/workspace-product/v4/themes.css?desk-layer';
import './desk-layer.css';

interface Bridge {
  onDeskState?(cb: (state: DeskLayerState | null) => void): () => void;
  deskReady?(height: number, width: number): void;
  deskAct?(act: DeskAct): void;
}
const bridge = () => (window as unknown as { islx?: Bridge }).islx;
const act = (a: DeskAct) => bridge()?.deskAct?.(a);

/** `?surface=desk-layer`: SkimpCode's window on the desktop. It holds no data of its own; the main window sends the list. */
export function DeskLayer() {
  const [state, setState] = useState<DeskLayerState | null>(null);
  const { fontStack } = useThemeFont(state?.theme);
  const font = useFontChoice(), size = useFontSize();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const off = bridge()?.onDeskState?.(setState);
    bridge()?.deskReady?.(0, 0);
    return off;
  }, []);
  // The window is exactly as big as its content, so a click beside it reaches the desktop.
  useLayoutEffect(() => {
    if (!state || !box.current) return;
    const { width, height } = box.current.getBoundingClientRect();
    bridge()?.deskReady?.(Math.ceil(height), Math.ceil(width));
  }, [state, fontStack, font, size]);
  if (!state) return null;
  const cards = state.cards.slice(0, DESK_CARDS).map((c) => (
    <article key={c.id} data-urgent={c.urgent ? '' : undefined}>
      <div><b>{c.title}</b><p>{c.detail}</p></div>
      <button type="button" onClick={() => act({ op: 'open', id: c.id })}>{c.verb}</button>
      <button type="button" className="is-quiet" aria-label={`${c.urgent ? 'Not now' : 'Dismiss'}: ${c.title}`} title={c.urgent ? 'Not now' : 'Dismiss'} onClick={() => act({ op: 'dismiss', id: c.id })}>×</button>
    </article>
  ));
  if (state.home) return <div ref={box} className="desk-pane"><Pane state={state} home={state.home}>{cards}</Pane></div>;
  return (
    <div ref={box} className="v4 desk-layer" data-theme={state.theme} style={{ '--workspace-font': fontStack, ...palette(themeFor(state.theme)) } as CSSProperties}>
      {cards}
      <button type="button" className="desk-bar" onClick={() => act({ op: 'page', page: 'work' })}>
        {state.running ? <span><i />{state.running} running</span> : null}
        <span>{state.need ? `${state.need} ${state.need === 1 ? 'needs' : 'need'} you` : 'Nothing needs you'}</span>
      </button>
    </div>
  );
}

/** SkimpCode as the desktop: one pane of the system's own glass beside the person's folders. */
function Pane({ state, home, children }: { readonly state: DeskLayerState; readonly home: DeskHome; readonly children: React.ReactNode }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    // On the minute, like the menu bar.
    const timer = window.setTimeout(() => setNow(new Date()), 60_000 - (Date.now() % 60_000));
    return () => window.clearTimeout(timer);
  }, [now]);
  const [text, setText] = useState('');
  const ask = () => {
    if (!text.trim()) return;
    act({ op: 'ask', text: text.trim() });
    setText('');
  };
  return <>
    <header>
      <time>{now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time>
      <p>{now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}</p>
    </header>
    <form onSubmit={(e) => { e.preventDefault(); ask(); }}>
      <textarea rows={1} aria-label="Ask SkimpCode" placeholder={`Ask about ${home.project}`} value={text} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); ask(); } }} />
      <button type="submit" aria-label="Send" disabled={!text.trim()}>
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M8 13V3.5M3.8 7.5 8 3.3l4.2 4.2" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
    </form>
    {children}
    {home.threads.length ? <ul className="desk-threads" aria-label="Recent chats">
      {home.threads.map((t) => <li key={t.id}>
        <button type="button" onClick={() => act({ op: 'thread', id: t.id })}>
          <i data-busy={t.busy ? '' : undefined} /><span>{t.title}</span><small>{t.busy ? 'Working' : t.where}</small>
        </button>
      </li>)}
    </ul> : null}
    <p className="desk-today">{home.today.toLocaleString()} {home.today === 1 ? 'request' : 'requests'} today{state.running ? `, ${state.running} running` : ''}</p>
    <footer>
      <button type="button" onClick={() => act({ op: 'page', page: 'home' })}>Open SkimpCode</button>
      <button type="button" onClick={() => act({ op: 'page', page: 'settings' })}>Settings</button>
      <button type="button" onClick={() => act({ op: 'window' })}>Back to a window</button>
    </footer>
  </>;
}
