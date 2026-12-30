import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import islxLogo from '../../../assets/skimpcode-wordtype.png';
import { MODE_PAGES, V4_PAGES, type V4Ctx, type V4PageId } from '../model';
import { Icon } from '../ui';

/** Moves focus along a row of tabs or down a menu with the arrow keys. */
function arrows(e: KeyboardEvent<HTMLElement>, back: string, forward: string): void {
  const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button')];
  const at = items.indexOf(document.activeElement as HTMLButtonElement);
  const next = e.key === forward ? at + 1 : e.key === back ? at - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : null;
  if (next === null || !items.length) return;
  e.preventDefault();
  items[(next + items.length) % items.length]!.focus();
}

/** The Modes title bar: the logo and Agent SKIM-1.0, Home and Command, what needs you, and the other pages under More. Projects are switched at the top of the conversation list. */
export function ModeBar({ ctx, page, showHome, need, search, mascot, children }: {
  readonly ctx: V4Ctx;
  readonly page: V4PageId;
  readonly showHome: boolean;
  /** The count button, or null while the pane itself is on screen. */
  readonly need: { readonly label: string; readonly expanded?: boolean; readonly press: () => void } | null;
  readonly search: () => void;
  /** Agent SKIM-1.0's dock, beside the logo. */
  readonly mascot?: ReactNode;
  /** The buttons at the right, and the account menu. */
  readonly children: ReactNode;
}) {
  const tools = useId();
  const menu = useRef<HTMLDivElement>(null);
  const tabs = MODE_PAGES.map(([id, label], i) => [id, label, String(i + 1)] as const).filter(([id]) => showHome || id !== 'home');
  const pages = V4_PAGES.filter(([id]) => id !== 'home' && id !== 'work' && id !== 'workspaces' && !(showHome && id === 'create'));
  const current = pages.find(([id]) => id === page);
  return (
    <header className="titlebar mode-bar">
      <div className="workspace-brand">
        <button type="button" className="brand v4-brand" onClick={() => ctx.go(showHome ? 'home' : 'work')} aria-label={`SkimpCode, go to ${showHome ? 'Home' : 'Command'}`}>
          <span className="v4-logo"><img src={islxLogo} alt="" /></span>
        </button>
        {mascot}
      </div>
      <nav className="mode-tabs" aria-label="Modes" onKeyDown={(e) => arrows(e, 'ArrowLeft', 'ArrowRight')}>
        {tabs.map(([id, label, key]) => (
          <button key={id} type="button" aria-current={page === id || (id === 'home' && showHome && page === 'create') ? 'page' : undefined} aria-keyshortcuts={`Meta+${key} Control+${key}`}
            title={`${label} (⌘${key})`} data-testid={`mode-${id}`} onClick={() => ctx.go(id)}>{label}</button>
        ))}
      </nav>
      <div className="bar-right">
        {need ? <button type="button" className="mode-ghost mode-need" aria-expanded={need.expanded} data-testid="mode-need" onClick={need.press}>{need.label}</button> : null}
        <button type="button" className="mode-ghost" aria-label="Search or run a command" aria-keyshortcuts="Meta+k Control+k" onClick={search}>
          <Icon name="search" /><kbd>⌘K</kbd>
        </button>
        <button type="button" className={`mode-ghost${current ? ' is-on' : ''}`} popoverTarget={tools} aria-haspopup="menu" data-testid="mode-tools">{current?.[1] ?? 'More'}<Icon name="down" /></button>
        <div ref={menu} id={tools} popover="auto" className="mode-tools" role="menu" aria-label="More pages"
          onToggle={(e) => { if (e.newState === 'open') menu.current?.querySelector<HTMLButtonElement>('[aria-current], button')?.focus(); }}
          onKeyDown={(e) => arrows(e, 'ArrowUp', 'ArrowDown')}>
          {pages.map(([id, label, detail]) => (
            <button key={id} type="button" role="menuitem" aria-current={page === id ? 'page' : undefined} data-testid={`nav-${id}`}
              onClick={() => { menu.current?.hidePopover(); ctx.go(id); }}>
              {label}<small>{detail}</small>
            </button>
          ))}
        </div>
        {children}
      </div>
    </header>
  );
}
