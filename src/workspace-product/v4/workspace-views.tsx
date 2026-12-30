import type { ReactNode } from 'react';
import { Icon } from './ui';

/** One tab stop. Arrow keys move focus without starting expensive scans or mounting the code map. */
export function ViewTabs<const T extends string>({ label, prefix, items, current, select }: {
  readonly label: string;
  readonly prefix: string;
  readonly items: readonly (readonly [T, string])[];
  readonly current: T;
  readonly select: (id: NoInfer<T>) => void;
}) {
  return (
    <nav className="view-tabs" aria-label={label} role="tablist" onKeyDown={e => {
      const tabs = [...e.currentTarget.querySelectorAll('button')];
      const index = tabs.indexOf(document.activeElement as HTMLButtonElement);
      const next = e.key === 'ArrowLeft' ? index - 1 : e.key === 'ArrowRight' ? index + 1
        : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null;
      if (next === null) return;
      e.preventDefault();
      tabs[(next + tabs.length) % tabs.length]?.focus();
    }}>
      {items.map(([id, text]) => (
        <button key={id} type="button" role="tab" aria-selected={current === id} tabIndex={current === id ? 0 : -1}
          data-testid={`${prefix}-${id}`} onClick={() => select(id)}>{text}</button>
      ))}
    </nav>
  );
}

export function ViewHeader({ title, project, children, actions }: {
  readonly title: string;
  readonly project?: string;
  readonly children?: ReactNode;
  readonly actions?: ReactNode;
}) {
  return (
    <header className="view-head">
      <div>
        <h1>{title}{project && <small title={project}>{project}</small>}</h1>
        {children && <div className="view-description">{children}</div>}
      </div>
      {actions && <div className="view-actions">{actions}</div>}
    </header>
  );
}

/** Every dialog starts with this: title, one line of context, its actions and Close. */
export function ModalHead({ title, children, actions, close, locked }: {
  readonly title: string;
  readonly children?: ReactNode;
  readonly actions?: ReactNode;
  readonly close: () => void;
  readonly locked?: boolean;
}) {
  return (
    <header className="modal-head">
      <div>
        <h2>{title}</h2>
        {children && <p>{children}</p>}
      </div>
      {actions && <div className="view-actions">{actions}</div>}
      <button type="button" className="icon-btn" aria-label="Close" disabled={locked} onClick={close}><Icon name="x" /></button>
    </header>
  );
}

export function Empty({ icon, title, children }: { readonly icon: string; readonly title: string; readonly children: ReactNode }) {
  return (
    <div className="changes-empty">
      <div className="detail-icon"><Icon name={icon} /></div>
      <h2>{title}</h2>
      <p>{children}</p>
    </div>
  );
}
