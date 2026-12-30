// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT).
// Jargonaut: made Morf-only Openverse (onFindPhotos) and camera hand tracking (onHands) buttons optional so unavailable IPC controls are not rendered.
/**
 * The Canvas page's toolbar (owner, 2026-11-09: "a horizontal tool bar ... not into groups"): every tool in one flat row of
 * icon buttons in a Mac's translucent look, with hairlines between kinds of tool that only separate them. The tool in use
 * has a pill behind it that glides from one tool to the next on the menu's spring (a shared layout animation).
 */
import type { ComponentType, ReactElement } from 'react';
import { LayoutGroup, MotionConfig, motion } from 'motion/react';
import { Grid2X2, ImagePlus, Magnet, PanelRight, Redo2, Search, Undo2, Video } from 'lucide-react';

import type { CanvasTool } from './board-model';
import './canvas-toolbar.css';

export interface ToolEntry { readonly id: CanvasTool; readonly label: string; readonly key: string; readonly icon: ComponentType<{ size?: number; strokeWidth?: number; 'aria-hidden'?: boolean }> }

export interface CanvasToolbarProps {
  tools: readonly ToolEntry[];
  tool: CanvasTool;
  onTool: (tool: CanvasTool) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  grid: boolean;
  onGrid: () => void;
  snap: boolean;
  onSnap: () => void;
  sidebar: boolean;
  onSidebar: () => void;
  handsOn?: boolean;
  onHands?: () => void;
  importing: boolean;
  onImport: () => void;
  onFindPhotos?: () => void;
  /** What the camera hands are doing, when they have something to say. */
  handsNote?: string | null;
}

/** The tools in the order they sit, in the kinds the hairlines separate. */
const KINDS: readonly (readonly CanvasTool[])[] = [['select', 'pan'], ['pen', 'marker', 'eraser'], ['rectangle', 'ellipse', 'diamond', 'triangle', 'line', 'arrow', 'text', 'note']];

const SPRING = { type: 'spring', visualDuration: 0.38, bounce: 0.22 } as const;

export function CanvasToolbar(p: CanvasToolbarProps) {
  const button = (key: string, label: string, onClick: () => void, children: ReactElement, state: { on?: boolean; disabled?: boolean } = {}) => (
    <button key={key} type="button" className={`cvb__btn${state.on ? ' is-on' : ''}`} aria-label={label} title={label} aria-pressed={state.on} disabled={state.disabled} onClick={onClick}>
      {children}
    </button>
  );
  const rule = (key: string) => <span key={key} className="cvb__rule" aria-hidden="true" />;
  const toolButton = (id: CanvasTool) => {
    const t = p.tools.find((entry) => entry.id === id)!;
    const on = p.tool === id;
    return (
      <button key={id} type="button" className={`cvb__btn cvb__tool${on ? ' is-active' : ''}`} aria-label={`${t.label} (${t.key})`} title={`${t.label} · ${t.key}`} aria-pressed={on} onClick={() => p.onTool(id)}>
        {on ? <motion.span layoutId="cvb-pill" className="cvb__pill" transition={SPRING} /> : null}
        <t.icon size={17} strokeWidth={1.6} aria-hidden />
      </button>
    );
  };

  return (
    <MotionConfig reducedMotion="user">
      <LayoutGroup id="cvb">
        <div className="cvb" role="toolbar" aria-label="Canvas tools">
          {KINDS.flatMap((kind, i) => [i ? rule(`r${i}`) : null, ...kind.map(toolButton)])}
          {rule('r-insert')}
          {p.onFindPhotos ? button('photos', 'Find photos', p.onFindPhotos, <Search size={17} strokeWidth={1.6} aria-hidden />, { disabled: p.importing }) : null}
          {button('import', p.importing ? 'Importing photo…' : 'Import photo', p.onImport, <ImagePlus size={17} strokeWidth={1.6} aria-hidden />, { disabled: p.importing })}
          {rule('r-history')}
          {button('undo', 'Undo · ⌘/Ctrl Z', p.onUndo, <Undo2 size={17} strokeWidth={1.6} aria-hidden />, { disabled: !p.canUndo })}
          {button('redo', 'Redo · ⌘/Ctrl Shift Z', p.onRedo, <Redo2 size={17} strokeWidth={1.6} aria-hidden />, { disabled: !p.canRedo })}
          {rule('r-view')}
          {button('grid', 'Canvas grid', p.onGrid, <Grid2X2 size={17} strokeWidth={1.6} aria-hidden />, { on: p.grid })}
          {button('snap', 'Snap to grid', p.onSnap, <Magnet size={17} strokeWidth={1.6} aria-hidden />, { on: p.snap })}
          {button('sidebar', 'Editing sidebar', p.onSidebar, <PanelRight size={17} strokeWidth={1.6} aria-hidden />, { on: p.sidebar })}
          {p.onHands ? button('hands', 'Camera hand controls', p.onHands, <Video size={17} strokeWidth={1.6} aria-hidden />, { on: p.handsOn }) : null}
        </div>
      </LayoutGroup>
      {p.handsNote ? <p className="cv-hands-note cvb__note" role="status">{p.handsNote}</p> : null}
    </MotionConfig>
  );
}
