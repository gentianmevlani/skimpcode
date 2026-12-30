// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT).
// Jargonaut: removed Morf-only MediaCredits/Openverse dependency; extended artifact card section to also inspect persisted Jargonaut DocumentArtifact cards (pin, open, remove).
import { useEffect, useState } from 'react';
import { AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignHorizontalSpaceBetween, AlignStartHorizontal, AlignStartVertical, AlignVerticalSpaceBetween, ArrowDown, ArrowUp, ClipboardCopy, Copy, Download, LockKeyhole, Pin, Trash2, UnlockKeyhole, X } from 'lucide-react';
import type { CanvasArtifact } from '../../shared/hub-api';
import type { DocumentArtifact } from '../../shared/canvas-artifacts';
import { DASH_STYLES, strokeBounds, strokeWidth, translateStroke, type BoardDocument, type BoardObject, type Bounds, type DashStyle, type DrawingStyle, type Stroke } from './board-model';
import { selectionBounds, type AlignMode } from './board-select';
import { type CanvasImageAdjustments } from '../../shared/canvas-images';
import { ImageAdjustments } from './ImageAdjustments';

function NumberField({ label, value, min = -100000, max = 100000, onValue, disabled = false }: { label: string; value: number; min?: number; max?: number; onValue: (value: number) => void; disabled?: boolean }) {
  const [draft, setDraft] = useState(String(Math.round(value * 10) / 10));
  useEffect(() => setDraft(String(Math.round(value * 10) / 10)), [value]);
  return <label className="cv-editor__field"><span>{label}</span><input type="number" value={draft} min={min} max={max} step="1" disabled={disabled} onChange={e => setDraft(e.target.value)} onBlur={() => {
    const number = Number(draft);
    if (draft !== '' && Number.isFinite(number)) onValue(Math.max(min, Math.min(max, number)));
    else setDraft(String(value));
  }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} /></label>;
}

const ALIGNS: ReadonlyArray<{ mode: AlignMode; label: string; icon: typeof AlignStartVertical }> = [
  { mode: 'left', label: 'Align left', icon: AlignStartVertical }, { mode: 'center', label: 'Align centres', icon: AlignCenterVertical }, { mode: 'right', label: 'Align right', icon: AlignEndVertical },
  { mode: 'top', label: 'Align top', icon: AlignStartHorizontal }, { mode: 'middle', label: 'Align middles', icon: AlignCenterHorizontal }, { mode: 'bottom', label: 'Align bottom', icon: AlignEndHorizontal },
];

export function CanvasInspector({ document: doc, selected, selection = [], artifact, docCard = null, artifactRect, style, saved, onStyle, onObject, onStroke, onArtifact, onSelect, onDuplicate, onDelete, onReorder, onClose, onOpenArtifact, onPinDoc, onDeleteDoc, onArtifactAdjustments, onExportPhoto, onAlign, onDistribute, onExportBoard, onCopyBoard, onEdit }: {
  document: BoardDocument;
  selected: string | null;
  /** Every drawn element selected at once; the group panel shows when there are two or more. */
  selection?: readonly string[];
  artifact: CanvasArtifact | null;
  /** Jargonaut: persisted workspace DocumentArtifact card selected on the spatial board. */
  docCard?: DocumentArtifact | null;
  artifactRect: Bounds | null;
  style: DrawingStyle;
  saved: boolean;
  onStyle: (patch: Partial<DrawingStyle>) => void;
  onObject: (id: string, patch: Partial<BoardObject>) => void;
  onStroke: (stroke: Stroke) => void;
  onArtifact: (position: Bounds) => void;
  onSelect: (id: string) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onReorder: (id: string, direction: -1 | 1) => void;
  onClose: () => void;
  onOpenArtifact: () => void;
  onPinDoc?: (id: string, pinned: boolean) => void;
  onDeleteDoc?: (id: string) => void;
  onArtifactAdjustments: (adjustments: CanvasImageAdjustments) => void;
  onExportPhoto: () => void;
  onAlign?: (mode: AlignMode) => void;
  onDistribute?: (axis: 'x' | 'y') => void;
  onExportBoard?: () => void;
  onCopyBoard?: () => void;
  onEdit?: (id: string) => void;
}) {
  const group = selection.length > 1 ? selectionBounds(doc, selection) : null;
  const object = group ? undefined : doc.objects.find(item => item.id === selected);
  const stroke = group ? undefined : doc.strokes.find(item => item.id === selected);
  const card = artifact ?? docCard;
  const locked = object?.locked ?? stroke?.locked ?? false;
  const activeStyle = object ?? (stroke ? { ...style, color: stroke.color ?? '#737373', width: strokeWidth(stroke) } : style);
  const updateStyle = (patch: Partial<DrawingStyle>) => object ? onObject(object.id, patch) : stroke ? onStroke({ ...stroke, ...(patch.color ? { color: patch.color } : {}), ...(patch.width !== undefined ? { width: patch.width } : {}) }) : onStyle(patch);
  const box = object ?? (stroke ? strokeBounds(stroke) : artifactRect);
  const updateBox = (patch: Partial<Bounds>) => {
    if (object) onObject(object.id, patch);
    else if (stroke && box) onStroke(translateStroke(stroke, (patch.x ?? box.x) - box.x, (patch.y ?? box.y) - box.y));
    else if (artifactRect) onArtifact({ ...artifactRect, ...patch });
  };
  const entries = new Map([...doc.strokes, ...doc.objects].map(item => [item.id, item]));
  const outlined = object && !['text', 'note', 'image'].includes(object.kind);
  const heading = group ? `${selection.length} elements` : object ? object.kind === 'note' ? 'Sticky note' : object.kind[0]!.toUpperCase() + object.kind.slice(1) : stroke ? stroke.tool === 'marker' ? 'Highlighter' : 'Pen stroke' : docCard ? 'Canvas note' : artifact ? 'Artwork layout' : 'Drawing defaults';
  return <aside className="cv-editor" aria-label="Canvas editor">
    <header className="cv-editor__head"><div><span className="cv-editor__eyebrow">Edit canvas</span><h2>{heading}</h2></div><button type="button" className="cv-tools__btn" aria-label="Close editing sidebar" onClick={onClose}><X size={16} /></button></header>
    <div className="cv-editor__body">
      {group ? <section className="cv-editor__section"><h3>Arrange</h3>
        <div className="cv-editor__align" role="group" aria-label="Align selection">{ALIGNS.map(entry => <button key={entry.mode} type="button" aria-label={entry.label} title={entry.label} onClick={() => onAlign?.(entry.mode)}><entry.icon size={15} aria-hidden="true" /></button>)}</div>
        <div className="cv-editor__distribute" role="group" aria-label="Distribute selection"><button type="button" disabled={selection.length < 3} onClick={() => onDistribute?.('x')}><AlignHorizontalSpaceBetween size={15} aria-hidden="true" />Spread across</button><button type="button" disabled={selection.length < 3} onClick={() => onDistribute?.('y')}><AlignVerticalSpaceBetween size={15} aria-hidden="true" />Spread down</button></div>
        <p>{Math.round(group.w)} × {Math.round(group.h)} together. Drag any one to move them all; arrow keys nudge.</p>
      </section> : null}
      {artifact ? <section className="cv-editor__section"><h3>{artifact.title}</h3><p>Move and resize this card on your board.</p><button type="button" className="cv-editor__action" onClick={onOpenArtifact}>Open artwork &amp; export</button></section> : null}
      {docCard ? <section className="cv-editor__section">
        <h3>{docCard.title}</h3>
        <p>From {docCard.source}. Drag anywhere on the board or open to read the full markdown note.</p>
        <div className="cv-editor__actions">
          <button type="button" className="cv-editor__action" onClick={onOpenArtifact}>Open full note</button>
          {onPinDoc ? <button type="button" className="cv-editor__action" aria-pressed={docCard.pinned} onClick={() => onPinDoc(docCard.id, !docCard.pinned)}><Pin size={13} />{docCard.pinned ? 'Unpin' : 'Pin'}</button> : null}
          {onDeleteDoc ? <button type="button" className="cv-editor__action" onClick={() => onDeleteDoc(docCard.id)}><Trash2 size={13} />Remove</button> : null}
        </div>
      </section> : null}
      {!card && !object && !stroke && !group ? <><p className="cv-editor__intro">Choose a tool to draw, or select an element to edit its text, color and layout. Drag on empty board to select several.</p>
        <ul className="cv-editor__keys" aria-label="Keyboard shortcuts"><li><kbd>Shift</kbd> click adds to the selection · <kbd>⌘A</kbd> selects all</li><li><kbd>⌘C</kbd> <kbd>⌘V</kbd> copy and paste, photos and text too</li><li><kbd>Arrows</kbd> nudge · <kbd>Shift</kbd> for 10 px</li><li><kbd>Shift</kbd> while drawing keeps squares and 45° lines</li><li><kbd>Alt</kbd> while dragging turns the guides off</li><li><kbd>⌘0</kbd> <kbd>⌘+</kbd> <kbd>⌘−</kbd> zoom · <kbd>Shift 1</kbd> fits</li></ul></> : null}
      {(object || stroke) ? <button type="button" className="cv-editor__lock" aria-pressed={locked} onClick={() => object ? onObject(object.id, { locked: !locked }) : onStroke({ ...stroke!, locked: !locked })}>{locked ? <LockKeyhole size={14} /> : <UnlockKeyhole size={14} />}{locked ? 'Locked · click to unlock' : 'Lock element'}</button> : null}
      <fieldset className="cv-editor__fields" disabled={locked}>
        {box && !group ? <section className="cv-editor__section"><h3>Position &amp; size</h3><div className="cv-editor__grid">
          <NumberField label="X" value={box.x} onValue={x => updateBox({ x })} disabled={locked} />
          <NumberField label="Y" value={box.y} onValue={y => updateBox({ y })} disabled={locked} />
          {!stroke ? <NumberField label="Width" value={box.w} min={card ? 180 : 8} max={card ? 2000 : 10000} onValue={w => updateBox({ w })} disabled={locked} /> : null}
          {object ? <NumberField label="Height" value={box.h} min={8} max={10000} onValue={h => updateBox({ h })} disabled={locked} /> : null}
        </div></section> : null}
        {!card && !group && object?.kind !== 'image' ? <section className="cv-editor__section"><h3>Appearance</h3>
          <label className="cv-editor__color"><span>{object?.kind === 'text' || object?.kind === 'note' ? 'Text color' : 'Stroke color'}</span><input type="color" aria-label="Stroke or text color" value={activeStyle.color} onChange={e => updateStyle({ color: e.target.value })} /></label>
          {!stroke ? <label className="cv-editor__color"><span>Fill</span><span className="cv-editor__fill"><input type="color" aria-label="Fill color" value={activeStyle.fill === 'transparent' ? '#ffffff' : activeStyle.fill} onChange={e => updateStyle({ fill: e.target.value })} /><button type="button" aria-label="Remove fill" onClick={() => updateStyle({ fill: 'transparent' })}>None</button></span></label> : null}
          <div className="cv-editor__grid"><NumberField label="Stroke width" value={activeStyle.width} min={1} max={40} onValue={width => updateStyle({ width })} disabled={locked} />
            {!stroke ? <NumberField label="Font size" value={activeStyle.fontSize} min={8} max={120} onValue={fontSize => updateStyle({ fontSize })} disabled={locked} /> : null}</div>
          {outlined ? <div className="cv-editor__grid" style={{ marginTop: 8 }}><label className="cv-editor__field"><span>Outline</span><select className="cv-editor__select" aria-label="Outline style" value={object.dash ?? 'solid'} disabled={locked} onChange={e => onObject(object.id, { dash: e.target.value === 'solid' ? undefined : e.target.value as DashStyle })}>{DASH_STYLES.map(dash => <option key={dash} value={dash}>{dash[0]!.toUpperCase() + dash.slice(1)}</option>)}</select></label></div> : null}
          {object ? <label className="cv-editor__range" style={{ marginTop: 8 }}><span>Opacity<output>{Math.round((object.opacity ?? 1) * 100)}%</output></span><input type="range" aria-label="Opacity" min={0.05} max={1} step={0.01} value={object.opacity ?? 1} disabled={locked} onChange={e => onObject(object.id, { opacity: Number(e.target.value) >= 1 ? undefined : Number(e.target.value) })} /></label> : null}
        </section> : null}
        {object && (object.kind === 'text' || object.kind === 'note') ? <section className="cv-editor__section"><h3>Content</h3><label className="sr-only" htmlFor="cv-element-text">Element text</label><textarea id="cv-element-text" className="cv-editor__text" value={object.text} rows={5} maxLength={10000} onChange={e => onObject(object.id, { text: e.target.value })} />{onEdit ? <p>Double-click the element, or press Enter, to type on the board itself.</p> : null}</section> : null}
      </fieldset>
      {object?.kind === 'image' ? <><ImageAdjustments value={object.adjustments} onChange={adjustments => onObject(object.id, { adjustments })} disabled={locked} /><button type="button" className="cv-editor__action" onClick={onExportPhoto}>Export edited photo · PNG</button></> : artifact && artifact.kind !== 'video' ? <ImageAdjustments value={doc.adjustments[artifact.id]} onChange={onArtifactAdjustments} /> : null}
      {object || stroke || group ? <div className="cv-editor__actions"><button type="button" className="cv-editor__action" onClick={onDuplicate}><Copy size={14} />Duplicate</button><button type="button" className="cv-editor__action" disabled={locked} onClick={onDelete}><Trash2 size={14} />Delete</button></div> : null}
      <section className="cv-editor__section"><h3>Drawing layers <span>{doc.layers.length}</span></h3>
        {!doc.layers.length ? <p>Your shapes, text and sketches will appear here.</p> : <ol className="cv-editor__layers">{[...doc.layers].reverse().map((id, index) => {
          const entry = entries.get(id); if (!entry) return null;
          const label = 'kind' in entry ? entry.text || entry.kind : entry.tool === 'marker' ? 'Highlighter' : 'Pen stroke';
          return <li key={id}><button type="button" className="cv-editor__layer" aria-pressed={selected === id || selection.includes(id)} onClick={() => onSelect(id)}><span className="truncate">{label}</span>{entry.locked ? <LockKeyhole size={14} /> : null}</button><button type="button" className="cv-editor__layer-order" aria-label={`Bring ${label} forward`} disabled={index === 0 || entry.locked} onClick={() => onReorder(id, 1)}><ArrowUp size={14} /></button><button type="button" className="cv-editor__layer-order" aria-label={`Send ${label} backward`} disabled={index === doc.layers.length - 1 || entry.locked} onClick={() => onReorder(id, -1)}><ArrowDown size={14} /></button></li>;
        })}</ol>}
        {onExportBoard && doc.layers.length ? <div className="cv-editor__actions"><button type="button" className="cv-editor__action" onClick={onExportBoard}><Download size={14} />Export board · PNG</button>{onCopyBoard ? <button type="button" className="cv-editor__action" onClick={onCopyBoard}><ClipboardCopy size={14} />Copy as image</button> : null}</div> : null}
      </section>
    </div>
    <footer className="cv-editor__foot" role="status">{saved ? 'Saved on this Mac' : 'Changes kept in this session · storage unavailable'}</footer>
  </aside>;
}
