// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT).
import { useId } from 'react';
import { dashArray, drawingBounds, strokePath, strokeWidth, textLines, type BoardObject, type Stroke } from './board-model';
import { imageFilter } from '../../shared/canvas-images';
import { photoImage, useImageAsset } from './image-assets';

/** Corner points of the polygon shapes, inside the object's own box. */
export function shapePoints(o: Pick<BoardObject, 'kind' | 'w' | 'h'>): [number, number][] | null {
  if (o.kind === 'diamond') return [[o.w / 2, 0], [o.w, o.h / 2], [o.w / 2, o.h], [0, o.h / 2]];
  if (o.kind === 'triangle') return [[o.w / 2, 0], [o.w, o.h], [0, o.h]];
  return null;
}

export function DrawingObject({ object: o }: { object: BoardObject }) {
  const marker = useId().replace(/:/g, '');
  const image = useImageAsset(o.imageId);
  const x1 = o.flipX ? o.w : 0, y1 = o.flipY ? o.h : 0, x2 = o.flipX ? 0 : o.w, y2 = o.flipY ? 0 : o.h;
  const text = o.kind === 'text' || o.kind === 'note', dash = dashArray(o.dash, o.width).join(' ') || undefined, polygon = shapePoints(o);
  return <g transform={`translate(${o.x} ${o.y})`} data-canvas-object={o.id} className="cv-object" aria-label={text ? o.text : o.kind} opacity={o.opacity}>
    <rect width={o.w} height={o.h} fill="transparent" className="cv-object__hit" />
    {o.kind === 'image' ? image ? <image href={image.data} width={o.w} height={o.h} preserveAspectRatio="none" style={{ filter: imageFilter(o.adjustments) }} /> : <><rect width={o.w} height={o.h} fill="var(--fill-2)" /><text x="12" y="28" fill="var(--fg-3)" fontSize="13">Photo unavailable</text></> : null}
    {o.kind === 'rectangle' || o.kind === 'note' ? <rect width={o.w} height={o.h} rx={o.kind === 'note' ? 8 : 2} fill={o.fill} stroke={o.color} strokeWidth={o.kind === 'note' ? 0 : o.width} strokeDasharray={dash} strokeLinecap="round" /> : null}
    {o.kind === 'ellipse' ? <ellipse cx={o.w / 2} cy={o.h / 2} rx={o.w / 2} ry={o.h / 2} fill={o.fill} stroke={o.color} strokeWidth={o.width} strokeDasharray={dash} strokeLinecap="round" /> : null}
    {polygon ? <polygon points={polygon.map(([px, py]) => `${px},${py}`).join(' ')} fill={o.fill} stroke={o.color} strokeWidth={o.width} strokeDasharray={dash} strokeLinejoin="round" strokeLinecap="round" /> : null}
    {o.kind === 'line' ? <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={o.color} strokeWidth={o.width} strokeDasharray={dash} strokeLinecap="round" /> : null}
    {o.kind === 'arrow' ? <>
      <defs><marker id={marker} markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto" markerUnits="strokeWidth"><path d="M0 0 L8 4 L0 8" fill="none" stroke={o.color} strokeWidth="1.5" /></marker></defs>
      <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={o.color} strokeWidth={o.width} strokeDasharray={dash} markerEnd={`url(#${marker})`} />
    </> : null}
    {text ? <svg width={o.w} height={o.h} overflow="hidden">
      <text x={o.kind === 'note' ? 14 : 0} y={(o.kind === 'note' ? 14 : 0) + o.fontSize} fill={o.color} fontSize={o.fontSize} fontFamily="var(--font-sans, 'Google Sans Flex', sans-serif)">
        {textLines(o).map((line, index) => <tspan key={index} x={o.kind === 'note' ? 14 : 0} dy={index ? o.fontSize * 1.3 : 0}>{line || '\u00a0'}</tspan>)}
      </text>
    </svg> : null}
  </g>;
}

export function DrawingStroke({ stroke }: { stroke: Stroke }) {
  return <path data-canvas-stroke={stroke.id} className="cv-ink__stroke" d={strokePath(stroke.points)} fill="none" stroke={stroke.color ?? 'currentColor'} strokeWidth={strokeWidth(stroke)} strokeOpacity={stroke.tool === 'marker' ? 0.3 : 1} strokeLinecap="round" strokeLinejoin="round" />;
}

// Jargonaut: optional background color parameter so light strokes drawn on Jargonaut's Obsidian dark stage export visibly.
/** The user's manual drawing rendered to PNG. No artifact HTML is modified. */
export async function drawingPng(strokes: readonly Stroke[], objects: readonly BoardObject[], layers: readonly string[], background = '#ffffff'): Promise<string | null> {
  const bounds = drawingBounds(strokes, objects);
  if (!bounds) return null;
  const pad = 24, k = Math.min(1, 1600 / Math.max(bounds.w + pad * 2, bounds.h + pad * 2));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round((bounds.w + pad * 2) * k)); canvas.height = Math.max(1, Math.round((bounds.h + pad * 2) * k));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = background; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(k, k); ctx.translate(pad - bounds.x, pad - bounds.y); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const fontSans = (typeof getComputedStyle !== 'undefined' && getComputedStyle(document.documentElement).getPropertyValue('--font-sans').trim()) || 'sans-serif';
  const byId = new Map([...strokes, ...objects].map(item => [item.id, item]));
  for (const id of layers) {
    const item = byId.get(id); if (!item) continue;
    ctx.save();
    if ('points' in item) {
      ctx.strokeStyle = item.color ?? '#737373'; ctx.globalAlpha = item.tool === 'marker' ? 0.3 : 1; ctx.lineWidth = strokeWidth(item);
      ctx.stroke(new Path2D(strokePath(item.points)));
    } else {
      const o = item; ctx.translate(o.x, o.y); ctx.strokeStyle = o.color; ctx.fillStyle = o.fill; ctx.lineWidth = o.width; ctx.setLineDash(dashArray(o.dash, o.width)); ctx.globalAlpha = o.opacity ?? 1;
      if (o.kind === 'image' && o.imageId) { const image = await photoImage(o.imageId); if (!image) throw new Error('A photo used in this layout is unavailable.'); ctx.filter = imageFilter(o.adjustments); ctx.drawImage(image, 0, 0, o.w, o.h); ctx.filter = 'none'; }
      ctx.beginPath();
      const polygon = shapePoints(o);
      if (o.kind === 'ellipse') ctx.ellipse(o.w / 2, o.h / 2, o.w / 2, o.h / 2, 0, 0, Math.PI * 2);
      else if (o.kind === 'rectangle' || o.kind === 'note') ctx.rect(0, 0, o.w, o.h);
      else if (polygon) { polygon.forEach(([px, py], i) => i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)); ctx.closePath(); }
      if (o.kind === 'rectangle' || o.kind === 'ellipse' || o.kind === 'note' || polygon) {
        if (o.fill !== 'transparent') ctx.fill(); if (o.kind !== 'note') ctx.stroke();
      }
      if (o.kind === 'arrow' || o.kind === 'line') {
        const x1 = o.flipX ? o.w : 0, y1 = o.flipY ? o.h : 0, x2 = o.flipX ? 0 : o.w, y2 = o.flipY ? 0 : o.h;
        ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
        if (o.kind === 'arrow') {
          const angle = Math.atan2(y2 - y1, x2 - x1), head = o.width * 7;
          ctx.setLineDash([]); ctx.beginPath(); ctx.moveTo(x2 - head * Math.cos(angle - 0.5), y2 - head * Math.sin(angle - 0.5)); ctx.lineTo(x2, y2); ctx.lineTo(x2 - head * Math.cos(angle + 0.5), y2 - head * Math.sin(angle + 0.5)); ctx.stroke();
        }
      }
      if (o.kind === 'text' || o.kind === 'note') {
        ctx.beginPath(); ctx.rect(0, 0, o.w, o.h); ctx.clip(); ctx.fillStyle = o.color; ctx.font = `${o.fontSize}px ${fontSans}`;
        const inset = o.kind === 'note' ? 14 : 0;
        textLines(o).forEach((line, index) => ctx.fillText(line, inset, inset + o.fontSize + index * o.fontSize * 1.3));
      }
    }
    ctx.restore();
  }
  return canvas.toDataURL('image/png');
}
