import { live, ptyBridge } from './terminal-registry';

export { ptyBridge };
import { useEffect, useRef, useState } from 'react';
import { Terminal, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';


/** Terminal colours from the app theme, so a shell in Tide is teal and one in Mist is light. */
function themeFrom(el: Element): ITheme {
  const css = getComputedStyle(el);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  const bg = v('--bg', '#0b0b0b');
  const fg = v('--text', '#eeeeee');
  const accent = v('--accent', '#22d3ee');
  return {
    background: bg, foreground: fg, cursor: accent, cursorAccent: bg,
    selectionBackground: `color-mix(in oklab, ${accent} 35%, transparent)`,
    red: v('--red', '#f26d6d'), green: v('--green', '#4ade80'), yellow: v('--amber', '#fbbf24'),
    blue: accent, magenta: v('--violet', '#a78bfa'), cyan: accent,
  };
}

/** An interactive shell (zsh by default) on a real pseudo-terminal. */
export function XtermPane({ id, cwd, visible, primary }: { id: string; cwd: string; visible: boolean; primary: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const el = host.current;
    const bridge = ptyBridge();
    if (!el || !bridge) return;
    const t = new Terminal({
      fontFamily: getComputedStyle(el).getPropertyValue('--mono').trim() || 'SF Mono, Menlo, monospace',
      fontSize: 12, lineHeight: 1.25, cursorBlink: true, allowProposedApi: false, scrollback: 5000,
      macOptionIsMeta: true, theme: themeFrom(el),
    });
    const f = new FitAddon();
    t.loadAddon(f);
    t.open(el);
    term.current = t;
    fit.current = f;
    live.set(id, { term: t, primary });
    // ⌘ shortcuts belong to the app (⌘J closes the panel, ⌘K searches); ⌘C/⌘V still copy and paste.
    t.attachCustomKeyEventHandler(e => !(e.metaKey && !['c', 'v'].includes(e.key.toLowerCase())));
    try { f.fit(); } catch { /* hidden on mount */ }

    let ptyId: string | null = null;
    let disposed = false;
    const offData = bridge.onPtyData(p => { if (p.id === ptyId) t.write(p.data); });
    const offExit = bridge.onPtyExit(p => {
      if (p.id !== ptyId) return;
      ptyId = null;
      t.write(`\r\n\x1b[2m[shell exited${p.code ? ` with ${p.code}` : ''} · press Enter for a new one]\x1b[0m\r\n`);
    });
    const open = () => bridge.ptyOpen(cwd, t.cols, t.rows).then(
      r => { if (disposed) void bridge.ptyClose(r.id); else ptyId = r.id; },
      e => setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)),
    );
    const input = t.onData(d => {
      if (ptyId) void bridge.ptyWrite(ptyId, d);
      else if (d === '\r') { t.clear(); void open(); }
    });
    const resized = t.onResize(({ cols, rows }) => { if (ptyId) void bridge.ptyResize(ptyId, cols, rows); });
    const ro = new ResizeObserver(() => { if (el.offsetWidth) try { f.fit(); } catch { /* not laid out */ } });
    ro.observe(el);
    const themeWatch = new MutationObserver(() => { t.options.theme = themeFrom(el); });
    const root = el.closest('.v4');
    if (root) themeWatch.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    void open();
    return () => {
      disposed = true;
      ro.disconnect();
      themeWatch.disconnect();
      input.dispose();
      resized.dispose();
      offData();
      offExit();
      if (ptyId) void bridge.ptyClose(ptyId);
      live.delete(id);
      t.dispose();
      term.current = null;
    };
  }, [cwd]);

  useEffect(() => { const e = live.get(id); if (e) e.primary = primary; }, [id, primary]);

  useEffect(() => {
    if (!visible) return;
    requestAnimationFrame(() => {
      try { fit.current?.fit(); } catch { /* not laid out */ }
      if (primary) term.current?.focus();
    });
  }, [visible, primary]);

  return (
    <div hidden={!visible} style={{ order: primary ? 0 : 1 }} className="eng-terminal-body eng-xterm" data-testid={`shell-${id}`}>
      {error ? <div className="eng-term-line is-err">{error}</div> : null}
      <div ref={host} className="eng-xterm-host" />
    </div>
  );
}
