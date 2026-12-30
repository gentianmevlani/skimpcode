// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT).
/**
 * The Canvas's tabs, in the title bar (owner, 2026-11-09: "tabs at the top"): one per canvas, a + for a new one, a double
 * click to rename, and a close on every tab but the last. Drawn with Safari's habits: frosted pills, the open one lifted.
 */
import { useLayoutEffect, useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';

import { MAX_TABS, MAX_TAB_NAME, type TabsState } from './canvas-tabs';
import './canvas-tabs.css';

export interface CanvasTabsProps {
  state: TabsState;
  onSwitch: (id: string) => void;
  onAdd: () => void;
  onRename: (id: string, name: string) => void;
  onClose: (id: string) => void;
}

export function CanvasTabs({ state, onSwitch, onAdd, onRename, onClose }: CanvasTabsProps) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const editing = useRef<string | null>(null);
  const pendingFocus = useRef<{ kind: 'rename' | 'close'; id: string } | { kind: 'add'; ids: string[] } | null>(null);
  useLayoutEffect(() => {
    const pending = pendingFocus.current;
    if (!pending) return;
    if (pending.kind === 'rename' && renaming !== null) return;
    if (pending.kind === 'close' && state.tabs.some(tab => tab.id === pending.id)) return;
    if (pending.kind === 'add' && !state.tabs.some(tab => !pending.ids.includes(tab.id))) return;
    const id = pending.kind === 'rename' ? pending.id : state.active;
    pendingFocus.current = null;
    buttons.current.get(id)?.focus();
  }, [state, renaming]);
  const beginRename = (id: string) => { editing.current = id; setRenaming(id); };
  const finishRename = (id: string, name: string, cancel = false, restoreFocus = false) => {
    if (editing.current !== id) return;
    editing.current = null;
    if (restoreFocus) pendingFocus.current = { kind: 'rename', id };
    setRenaming(null);
    if (!cancel) onRename(id, name);
  };
  const only = state.tabs.length === 1;
  return (
    <div className="cvt" role="tablist" aria-label="Canvases">
      {state.tabs.map((tab, index) => {
        const on = tab.id === state.active;
        return (
          <span key={tab.id} className={`cvt__tab${on ? ' is-on' : ''}`} role="presentation">
            {renaming === tab.id ? (
              <input
                className="cvt__rename"
                defaultValue={tab.name}
                maxLength={MAX_TAB_NAME}
                aria-label={`Rename ${tab.name}`}
                autoFocus
                onFocus={(event) => event.currentTarget.select()}
                onBlur={(event) => finishRename(tab.id, event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === 'Enter' || event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    finishRename(tab.id, event.currentTarget.value, event.key === 'Escape', true);
                  }
                }}
              />
            ) : (
              <button type="button" role="tab" aria-selected={on} tabIndex={on ? 0 : -1}
                ref={(button) => { if (button) buttons.current.set(tab.id, button); else buttons.current.delete(tab.id); }}
                className="cvt__name" title={on ? 'Double-click or press F2 to rename' : tab.name}
                onClick={() => onSwitch(tab.id)} onDoubleClick={() => beginRename(tab.id)}
                onKeyDown={(event) => {
                  if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
                  if (event.key === 'F2') {
                    event.preventDefault(); event.stopPropagation(); beginRename(tab.id); return;
                  }
                  const next = event.key === 'Home' ? 0 : event.key === 'End' ? state.tabs.length - 1
                    : event.key === 'ArrowLeft' ? (index - 1 + state.tabs.length) % state.tabs.length
                      : event.key === 'ArrowRight' ? (index + 1) % state.tabs.length : null;
                  if (next === null) return;
                  event.preventDefault(); event.stopPropagation();
                  const id = state.tabs[next]!.id;
                  onSwitch(id);
                  buttons.current.get(id)?.focus();
                }}>
                {tab.name}
              </button>
            )}
            {!only && renaming !== tab.id ? (
              <button type="button" className="cvt__close" aria-label={`Close ${tab.name}`} title="Close this canvas and its drawing. Its cards move to the first canvas." onClick={() => { pendingFocus.current = { kind: 'close', id: tab.id }; onClose(tab.id); }}>
                <X size={12} strokeWidth={2} aria-hidden />
              </button>
            ) : null}
          </span>
        );
      })}
      <button type="button" className="cvt__add" aria-label="New canvas" title={state.tabs.length >= MAX_TABS ? `Up to ${MAX_TABS} canvases` : 'New canvas'} disabled={state.tabs.length >= MAX_TABS} onClick={() => { pendingFocus.current = { kind: 'add', ids: state.tabs.map(tab => tab.id) }; onAdd(); }}>
        <Plus size={14} strokeWidth={1.8} aria-hidden />
      </button>
    </div>
  );
}
