/**
 * The board's photo tools: a slim toolbar on the right of My board, with the open tool's options beside it.
 * Edits show on the picture's own card and never touch the file; "Save as new card" writes the result.
 *  - Adjust, Looks and Layers; Crop (C), Brush (B), Eraser (E), Shape (U), Text (T), Pick a color (I); before and after (\\)
 *  - every picture keeps its own unsaved edits and undo, also after a restart (localStorage, per project)
 *  - one compositor draws the card and the saved file, so they cannot differ
 */
import { Fragment, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Columns2,
  Copy,
  Crop,
  Download,
  Eraser,
  Eye,
  EyeOff,
  FlipHorizontal2,
  FlipVertical2,
  Layers,
  Paintbrush,
  Pipette,
  Plus,
  Redo2,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Type,
  Undo2,
  Upload,
} from 'lucide-react';
import { islxDesktop, mediaUrl, type CreateItem } from './desktop';
import { errText, type V4Ctx } from './model';
import { Icon } from './ui';

export type PhotoTool = 'adjust' | 'looks' | 'layers' | 'crop' | 'brush' | 'eraser' | 'shape' | 'text' | 'eyedropper';
export type BlendMode = 'source-over' | 'multiply' | 'screen' | 'overlay' | 'soft-light' | 'darken' | 'lighten';
export type ShapeKind = 'rect' | 'rounded' | 'circle' | 'line' | 'arrow';

export interface PhotoAdjust {
  readonly exposure: number;
  readonly brightness: number;
  readonly contrast: number;
  readonly highlights: number;
  readonly shadows: number;
  readonly saturation: number;
  readonly vibrance: number;
  readonly warmth: number;
  readonly tint: number;
  readonly hue: number;
  readonly sharpness: number;
  readonly blur: number;
  readonly vignette: number;
  readonly grain: number;
}

export interface PaintStroke {
  readonly tool: 'brush' | 'eraser';
  readonly color: string;
  readonly size: number; // % of min(W,H), 0.3..12
  readonly opacity: number;
  readonly softness: number;
  readonly points: readonly { readonly x: number; readonly y: number }[];
}

export interface TextLayer {
  readonly id: string;
  readonly kind: 'text';
  readonly name: string;
  readonly visible: boolean;
  readonly opacity: number;
  readonly blend: BlendMode;
  readonly x: number;
  readonly y: number;
  readonly text: string;
  readonly font: string;
  readonly size: number;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly uppercase: boolean;
  readonly align: 'left' | 'center' | 'right';
  readonly color: string;
  readonly bgColor: string;
  readonly shadow: boolean;
}

export interface ShapeLayer {
  readonly id: string;
  readonly kind: 'shape';
  readonly name: string;
  readonly visible: boolean;
  readonly opacity: number;
  readonly blend: BlendMode;
  readonly shape: ShapeKind;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly fill: string;
  readonly stroke: string;
  readonly strokeWidth: number;
}

export type OverlayLayer = TextLayer | ShapeLayer;

export interface PhotoDoc {
  readonly adjust: PhotoAdjust;
  readonly preset: string;
  readonly rot: number;
  readonly straighten: number;
  readonly flipX: boolean;
  readonly flipY: boolean;
  readonly cropRatio: number | null;
  readonly cropBox: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
  readonly paintVisible: boolean;
  readonly paintOpacity: number;
  readonly paintBlend: BlendMode;
  readonly strokes: readonly PaintStroke[];
  readonly layers: readonly OverlayLayer[];
}

export const NEUTRAL_ADJUST: PhotoAdjust = {
  exposure: 0,
  brightness: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  saturation: 0,
  vibrance: 0,
  warmth: 0,
  tint: 0,
  hue: 0,
  sharpness: 0,
  blur: 0,
  vignette: 0,
  grain: 0,
};

export const EMPTY_DOC: PhotoDoc = {
  adjust: NEUTRAL_ADJUST,
  preset: 'Original',
  rot: 0,
  straighten: 0,
  flipX: false,
  flipY: false,
  cropRatio: null,
  cropBox: { x: 0, y: 0, w: 1, h: 1 },
  paintVisible: true,
  paintOpacity: 1,
  paintBlend: 'source-over',
  strokes: [],
  layers: [],
};

export const PHOTO_PRESETS: readonly { readonly name: string; readonly adjust: Partial<PhotoAdjust>; readonly previewFilter: string }[] = [
  { name: 'Original', adjust: {}, previewFilter: 'none' },
  { name: 'Vivid', adjust: { contrast: 18, saturation: 28, vibrance: 24 }, previewFilter: 'contrast(118%) saturate(138%)' },
  { name: 'Portra', adjust: { exposure: 8, contrast: -8, highlights: -14, shadows: 18, warmth: 16, saturation: -6, grain: 14 }, previewFilter: 'brightness(105%) contrast(94%) sepia(14%) saturate(95%)' },
  { name: 'Noir', adjust: { contrast: 36, saturation: -100, shadows: -12, highlights: 12, vignette: 42, grain: 22 }, previewFilter: 'contrast(136%) saturate(0%)' },
  { name: 'Matte', adjust: { brightness: 10, contrast: -22, shadows: 24, saturation: -18, warmth: 8 }, previewFilter: 'brightness(108%) contrast(82%) saturate(82%)' },
  { name: 'Cool', adjust: { warmth: -22, tint: -8, contrast: 10, vibrance: 16 }, previewFilter: 'hue-rotate(-14deg) contrast(108%) saturate(112%)' },
  { name: 'Golden', adjust: { exposure: 6, warmth: 32, saturation: 18, shadows: 14, vignette: 20 }, previewFilter: 'brightness(106%) sepia(26%) saturate(124%)' },
  { name: 'Moody', adjust: { exposure: -12, contrast: 26, highlights: -22, saturation: -24, warmth: -10, vignette: 38 }, previewFilter: 'brightness(88%) contrast(126%) saturate(76%)' },
  { name: 'Crisp', adjust: { contrast: 16, highlights: 10, shadows: 10, sharpness: 38, vibrance: 14 }, previewFilter: 'contrast(116%) saturate(112%)' },
  { name: 'Vintage', adjust: { contrast: -12, warmth: 26, tint: 10, saturation: -22, vignette: 35, grain: 28 }, previewFilter: 'sepia(32%) contrast(90%) saturate(80%)' },
];

const BLEND_MODES: readonly { readonly id: BlendMode; readonly label: string }[] = [
  { id: 'source-over', label: 'Normal' },
  { id: 'multiply', label: 'Multiply' },
  { id: 'screen', label: 'Screen' },
  { id: 'overlay', label: 'Overlay' },
  { id: 'soft-light', label: 'Soft Light' },
  { id: 'darken', label: 'Darken' },
  { id: 'lighten', label: 'Lighten' },
];

const FONTS = [
  { id: 'Geist, -apple-system, sans-serif', label: 'Geist Sans' },
  { id: 'Georgia, serif', label: 'Editorial Serif' },
  { id: 'Impact, Haettenschweiler, sans-serif', label: 'Display Bold' },
  { id: 'Geist Mono, ui-monospace, monospace', label: 'Geist Mono' },
  { id: '"Brush Script MT", cursive', label: 'Script' },
] as const;

const CROPS: readonly (readonly [string, number | null])[] = [
  ['Original', null],
  ['1:1', 1],
  ['4:5', 4 / 5],
  ['3:4', 3 / 4],
  ['16:9', 16 / 9],
  ['9:16', 9 / 16],
  ['3:2', 3 / 2],
];

const SWATCHES = ['#ffffff', '#111111', '#E04848', '#f59e0b', '#22c55e', '#3b82f6', '#a855f7', '#ec4899'] as const;

const ADJUST_GROUPS: readonly {
  readonly title: string;
  readonly sliders: readonly (readonly [keyof PhotoAdjust, string, number, number])[];
}[] = [
  {
    title: 'Light',
    sliders: [
      ['exposure', 'Exposure', -100, 100],
      ['brightness', 'Brightness', -100, 100],
      ['contrast', 'Contrast', -100, 100],
      ['highlights', 'Highlights', -100, 100],
      ['shadows', 'Shadows', -100, 100],
    ],
  },
  {
    title: 'Color',
    sliders: [
      ['saturation', 'Saturation', -100, 100],
      ['vibrance', 'Vibrance', -100, 100],
      ['warmth', 'Temperature', -100, 100],
      ['tint', 'Tint', -100, 100],
      ['hue', 'Hue', -180, 180],
    ],
  },
  {
    title: 'Detail & Effects',
    sliders: [
      ['sharpness', 'Sharpness', 0, 100],
      ['blur', 'Blur', 0, 20],
      ['vignette', 'Vignette', 0, 100],
      ['grain', 'Film Grain', 0, 80],
    ],
  },
];

const uid = () => Math.random().toString(36).slice(2, 9);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function computeOutputDims(imgW: number, imgH: number, doc: PhotoDoc, maxDim?: number): { W: number; H: number } {
  const turned = doc.rot % 180 !== 0;
  const fullW = turned ? imgH : imgW;
  const fullH = turned ? imgW : imgH;
  let W = Math.max(1, Math.round(fullW * doc.cropBox.w));
  let H = Math.max(1, Math.round(fullH * doc.cropBox.h));
  if (doc.cropRatio) {
    if (W / H > doc.cropRatio) W = Math.max(1, Math.round(H * doc.cropRatio));
    else H = Math.max(1, Math.round(W / doc.cropRatio));
  }
  if (maxDim && Math.max(W, H) > maxDim) {
    const s = maxDim / Math.max(W, H);
    W = Math.max(1, Math.round(W * s));
    H = Math.max(1, Math.round(H * s));
  }
  return { W, H };
}

/** Pixel-level tonal + color pipeline (Exposure, Highlights, Shadows, Vibrance, Temp, Tint, Sharpness, Grain). */
function applyPixelAdjustments(ctx: CanvasRenderingContext2D, W: number, H: number, a: PhotoAdjust) {
  const needsPixels =
    a.exposure !== 0 || a.brightness !== 0 || a.contrast !== 0 ||
    a.highlights !== 0 || a.shadows !== 0 || a.saturation !== 0 ||
    a.vibrance !== 0 || a.warmth !== 0 || a.tint !== 0 || a.grain !== 0 || a.sharpness > 0;
  if (!needsPixels) return;

  const imgData = ctx.getImageData(0, 0, W, H);
  const d = imgData.data;

  const expMul = Math.pow(2, a.exposure / 65);
  const brightOff = a.brightness * 1.1;
  const cVal = a.contrast * 2.2;
  const cFactor = (259 * (cVal + 255)) / (255 * (259 - cVal));
  const hiAmt = a.highlights / 100;
  const shAmt = a.shadows / 100;
  const satMul = 1 + a.saturation / 100;
  const vibAmt = a.vibrance / 100;
  const warmR = a.warmth * 0.42;
  const warmB = -a.warmth * 0.42;
  const tintG = -a.tint * 0.35;
  const tintRB = a.tint * 0.18;
  const grainAmp = a.grain * 0.7;

  // Fast deterministic PRNG for film grain so frames don't strobe wildly on unrelated layer moves.
  let seed = 1337;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) | 0;
    return ((seed >>> 16) & 0xff) / 127.5 - 1;
  };

  for (let i = 0; i < d.length; i += 4) {
    let r = d[i]!;
    let g = d[i + 1]!;
    let b = d[i + 2]!;

    // Exposure + brightness
    r = r * expMul + brightOff;
    g = g * expMul + brightOff;
    b = b * expMul + brightOff;

    // Temperature + tint
    r += warmR + tintRB;
    g += tintG;
    b += warmB + tintRB;

    // Highlights & shadows (smooth tonal masks)
    if (hiAmt !== 0 || shAmt !== 0) {
      const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      const hiMask = lum > 0.5 ? (lum - 0.5) * 2 : 0;
      const shMask = lum < 0.5 ? (0.5 - lum) * 2 : 0;
      const delta = (hiAmt * hiMask * hiMask + shAmt * shMask * shMask) * 95;
      r += delta;
      g += delta;
      b += delta;
    }

    // Contrast
    if (a.contrast !== 0) {
      r = cFactor * (r - 128) + 128;
      g = cFactor * (g - 128) + 128;
      b = cFactor * (b - 128) + 128;
    }

    // Saturation + Vibrance (vibrance boosts muted colors more than already-saturated ones)
    if (a.saturation !== 0 || a.vibrance !== 0) {
      const avg = 0.299 * r + 0.587 * g + 0.114 * b;
      let eff = satMul;
      if (vibAmt !== 0) {
        const mx = Math.max(r, g, b);
        const mn = Math.min(r, g, b);
        const sat = mx > 0 ? (mx - mn) / Math.max(255, mx) : 0;
        eff *= 1 + vibAmt * (1 - sat) * 1.1;
      }
      r = avg + (r - avg) * eff;
      g = avg + (g - avg) * eff;
      b = avg + (b - avg) * eff;
    }

    // Film grain
    if (grainAmp > 0) {
      const n = nextRand() * grainAmp;
      r += n;
      g += n;
      b += n;
    }

    d[i] = r < 0 ? 0 : r > 255 ? 255 : r;
    d[i + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
    d[i + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
  }

  // Fast 3x3 unsharp-mask clarity pass when Sharpness > 0.
  if (a.sharpness > 0) {
    const src = new Uint8ClampedArray(d);
    const amt = (a.sharpness / 100) * 0.9;
    const row = W * 4;
    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        const idx = y * row + x * 4;
        for (let c = 0; c < 3; c++) {
          const i0 = idx + c;
          const blurVal = (src[i0 - row]! + src[i0 + row]! + src[i0 - 4]! + src[i0 + 4]!) * 0.25;
          const sharp = src[i0]! + (src[i0]! - blurVal) * amt;
          d[i0] = sharp < 0 ? 0 : sharp > 255 ? 255 : sharp;
        }
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);
}

/** Sets the font on `g` and measures the text's box in canvas pixels. */
function textBox(g: CanvasRenderingContext2D, layer: TextLayer, W: number, H: number) {
  const px = Math.max(10, Math.round((layer.size / 100) * Math.min(W, H)));
  g.font = `${layer.italic ? 'italic ' : ''}${layer.bold ? '700 ' : '500 '}${px}px ${layer.font}`;
  g.textAlign = layer.align;
  g.textBaseline = 'middle';
  const lines = (layer.uppercase ? layer.text.toUpperCase() : layer.text).split('\n');
  const lineH = px * 1.18;
  const cx = layer.x * W;
  const maxW = Math.max(...lines.map((l) => g.measureText(l).width));
  const totalH = lines.length * lineH;
  const bx = layer.align === 'left' ? cx : layer.align === 'right' ? cx - maxW : cx - maxW / 2;
  return { px, lines, lineH, cx, maxW, totalH, bx, by: layer.y * H - totalH / 2 };
}

/** Whether a point (0 to 1 across the picture) is on a layer, with a little room around thin ones. */
function overLayer(g: CanvasRenderingContext2D, layer: OverlayLayer, p: { readonly x: number; readonly y: number }): boolean {
  const { width: W, height: H } = g.canvas;
  if (layer.kind === 'shape') return Math.abs(p.x - layer.x) <= Math.max(0.03, layer.w / 2) && Math.abs(p.y - layer.y) <= Math.max(0.03, layer.h / 2);
  g.save();
  const b = textBox(g, layer, W, H);
  g.restore();
  return p.x * W >= b.bx - 10 && p.x * W <= b.bx + b.maxW + 10 && p.y * H >= b.by - 8 && p.y * H <= b.by + b.totalH + 8;
}

/** Shared compositor used for both live canvas preview (fast proxy) and full-res export. */
export function compositePhoto(
  canvas: HTMLCanvasElement,
  img: HTMLImageElement,
  doc: PhotoDoc,
  opts: { readonly maxDim?: number; readonly liveStroke?: PaintStroke | null; readonly selectedLayerId?: string | null; readonly showOriginal?: boolean } = {},
) {
  const { W, H } = computeOutputDims(img.naturalWidth, img.naturalHeight, doc, opts.maxDim);
  if (canvas.width !== W || canvas.height !== H) {
    canvas.width = W;
    canvas.height = H;
  }
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  g.save();
  g.clearRect(0, 0, W, H);

  // 1. Base transformed image (with straighten auto-scale so rotated corners never clip to transparent).
  const turned = doc.rot % 180 !== 0;
  const srcW = turned ? img.naturalHeight : img.naturalWidth;
  const srcH = turned ? img.naturalWidth : img.naturalHeight;
  const cropCenterX = doc.cropBox.x + doc.cropBox.w / 2;
  const cropCenterY = doc.cropBox.y + doc.cropBox.h / 2;
  const scaleToOut = Math.max(W / (srcW * doc.cropBox.w), H / (srcH * doc.cropBox.h));
  const rad = (doc.straighten * Math.PI) / 180;
  const straightenZoom = doc.straighten !== 0 ? Math.abs(Math.cos(rad)) + Math.abs(Math.sin(rad)) * Math.max(W / H, H / W) : 1;

  g.save();
  const baseFilters: string[] = [];
  if (!opts.showOriginal) {
    if (doc.adjust.hue !== 0) baseFilters.push(`hue-rotate(${doc.adjust.hue}deg)`);
    if (doc.adjust.blur > 0) baseFilters.push(`blur(${(doc.adjust.blur * (W / 900)).toFixed(2)}px)`);
  }
  g.filter = baseFilters.join(' ') || 'none';
  g.translate(W / 2, H / 2);
  g.rotate(((doc.rot + (opts.showOriginal ? 0 : doc.straighten)) * Math.PI) / 180);
  g.scale((doc.flipX ? -1 : 1) * straightenZoom, (doc.flipY ? -1 : 1) * straightenZoom);
  const drawW = img.naturalWidth * scaleToOut;
  const drawH = img.naturalHeight * scaleToOut;
  const offX = (0.5 - cropCenterX) * srcW * scaleToOut;
  const offY = (0.5 - cropCenterY) * srcH * scaleToOut;
  g.drawImage(img, -drawW / 2 + offX, -drawH / 2 + offY, drawW, drawH);
  g.restore();

  if (opts.showOriginal) {
    g.restore();
    return;
  }

  // 2. Pixel-accurate tonal & color grading.
  applyPixelAdjustments(g, W, H, doc.adjust);

  // 3. Vignette.
  if (doc.adjust.vignette > 0) {
    const v = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.3, W / 2, H / 2, Math.max(W, H) * 0.74);
    v.addColorStop(0, 'rgba(0,0,0,0)');
    v.addColorStop(1, `rgba(0,0,0,${(doc.adjust.vignette / 100) * 0.85})`);
    g.fillStyle = v;
    g.fillRect(0, 0, W, H);
  }

  // 4. Non-destructive Paint layer (strokes + eraser rendered in isolated offscreen canvas).
  const allStrokes = opts.liveStroke ? [...doc.strokes, opts.liveStroke] : doc.strokes;
  if (doc.paintVisible && allStrokes.length > 0) {
    const paint = document.createElement('canvas');
    paint.width = W;
    paint.height = H;
    const pg = paint.getContext('2d')!;
    const baseUnit = Math.min(W, H);
    for (const s of allStrokes) {
      if (s.points.length === 0) continue;
      pg.save();
      pg.globalCompositeOperation = s.tool === 'eraser' ? 'destination-out' : 'source-over';
      pg.globalAlpha = s.opacity;
      const px = Math.max(1, (s.size / 100) * baseUnit);
      pg.lineWidth = px;
      pg.lineCap = 'round';
      pg.lineJoin = 'round';
      pg.strokeStyle = s.color;
      pg.fillStyle = s.color;
      if (s.softness > 0 && s.tool === 'brush') {
        pg.shadowColor = s.color;
        pg.shadowBlur = px * s.softness * 0.8;
      }
      if (s.points.length === 1) {
        pg.beginPath();
        pg.arc(s.points[0]!.x * W, s.points[0]!.y * H, px / 2, 0, Math.PI * 2);
        pg.fill();
      } else {
        pg.beginPath();
        pg.moveTo(s.points[0]!.x * W, s.points[0]!.y * H);
        for (let i = 1; i < s.points.length; i++) {
          const prev = s.points[i - 1]!;
          const cur = s.points[i]!;
          pg.quadraticCurveTo(prev.x * W, prev.y * H, ((prev.x + cur.x) / 2) * W, ((prev.y + cur.y) / 2) * H);
        }
        const last = s.points[s.points.length - 1]!;
        pg.lineTo(last.x * W, last.y * H);
        pg.stroke();
      }
      pg.restore();
    }
    g.save();
    g.globalAlpha = doc.paintOpacity;
    g.globalCompositeOperation = doc.paintBlend;
    g.drawImage(paint, 0, 0);
    g.restore();
  }

  // 5. Overlay layers (Shapes + Text) in bottom-to-top order.
  const baseUnit = Math.min(W, H);
  for (const layer of doc.layers) {
    if (!layer.visible) continue;
    g.save();
    g.globalAlpha = layer.opacity;
    g.globalCompositeOperation = layer.blend;
    if (layer.kind === 'shape') {
      const cx = layer.x * W;
      const cy = layer.y * H;
      const rw = layer.w * W;
      const rh = layer.h * H;
      const x = cx - rw / 2;
      const y = cy - rh / 2;
      const sw = Math.max(1, (layer.strokeWidth / 1000) * baseUnit);
      g.lineWidth = sw;
      g.strokeStyle = layer.stroke;
      g.fillStyle = layer.fill;
      g.beginPath();
      if (layer.shape === 'rect') {
        g.rect(x, y, rw, rh);
        if (layer.fill) g.fill();
        if (layer.stroke && layer.strokeWidth > 0) g.stroke();
      } else if (layer.shape === 'rounded') {
        const r = Math.min(rw, rh) * 0.18;
        g.roundRect(x, y, rw, rh, r);
        if (layer.fill) g.fill();
        if (layer.stroke && layer.strokeWidth > 0) g.stroke();
      } else if (layer.shape === 'circle') {
        g.ellipse(cx, cy, Math.max(2, rw / 2), Math.max(2, rh / 2), 0, 0, Math.PI * 2);
        if (layer.fill) g.fill();
        if (layer.stroke && layer.strokeWidth > 0) g.stroke();
      } else if (layer.shape === 'line' || layer.shape === 'arrow') {
        const x1 = x; const y1 = cy; const x2 = x + rw; const y2 = cy;
        g.lineCap = 'round';
        g.moveTo(x1, y1);
        g.lineTo(x2, y2);
        g.stroke();
        if (layer.shape === 'arrow') {
          const head = Math.max(sw * 3.2, 14);
          g.beginPath();
          g.moveTo(x2, y2);
          g.lineTo(x2 - head, y2 - head * 0.55);
          g.moveTo(x2, y2);
          g.lineTo(x2 - head, y2 + head * 0.55);
          g.stroke();
        }
      }
      if (opts.selectedLayerId === layer.id) {
        g.globalAlpha = 1;
        g.globalCompositeOperation = 'source-over';
        g.strokeStyle = '#E04848';
        g.lineWidth = Math.max(1.5, baseUnit * 0.0025);
        g.setLineDash([6, 4]);
        g.strokeRect(x - 4, y - 4, rw + 8, rh + 8);
      }
    } else if (layer.kind === 'text' && layer.text.trim()) {
      const { px, lines, lineH, cx, maxW, totalH, bx, by } = textBox(g, layer, W, H);
      if (layer.bgColor) {
        const padX = px * 0.42;
        const padY = px * 0.22;
        g.fillStyle = layer.bgColor;
        g.beginPath();
        g.roundRect(bx - padX, by - padY, maxW + padX * 2, totalH + padY * 2, px * 0.22);
        g.fill();
      }
      if (layer.shadow) {
        g.shadowColor = 'rgba(0,0,0,0.58)';
        g.shadowBlur = px * 0.22;
        g.shadowOffsetY = px * 0.06;
      }
      g.fillStyle = layer.color;
      lines.forEach((line, idx) => {
        g.fillText(line, cx, by + idx * lineH + lineH / 2);
      });
      if (opts.selectedLayerId === layer.id) {
        g.shadowBlur = 0;
        g.globalAlpha = 1;
        g.globalCompositeOperation = 'source-over';
        g.strokeStyle = '#E04848';
        g.lineWidth = Math.max(1.5, baseUnit * 0.0025);
        g.setLineDash([6, 4]);
        g.strokeRect(bx - 10, by - 8, maxW + 20, totalH + 16);
      }
    }
    g.restore();
  }
  g.restore();
}

/** A picture's edits that are not saved yet, with their own undo. */
export interface PhotoEdit {
  readonly doc: PhotoDoc;
  readonly past: readonly PhotoDoc[];
  readonly future: readonly PhotoDoc[];
  /** The control being pulled: one pull of a slider is one undo step. */
  readonly pull?: { readonly key: string; readonly at: number };
}
/** By board item id. */
export type PhotoEdits = Readonly<Record<string, PhotoEdit>>;

const FRESH: PhotoEdit = { doc: EMPTY_DOC, past: [], future: [] };
const UNDO_STEPS = 40;
const PULL_MS = 900;

export function changePhoto(all: PhotoEdits, id: string, fn: (d: PhotoDoc) => PhotoDoc, key?: string, now = Date.now()): PhotoEdits {
  const was = all[id] ?? FRESH;
  const doc = fn(was.doc);
  if (doc === was.doc) return all;
  const same = key !== undefined && was.pull?.key === key && now - was.pull.at < PULL_MS;
  return { ...all, [id]: { doc, past: same ? was.past : [...was.past.slice(1 - UNDO_STEPS), was.doc], future: [], ...(key ? { pull: { key, at: now } } : {}) } };
}
export function undoPhoto(all: PhotoEdits, id: string): PhotoEdits {
  const e = all[id];
  return e?.past.length ? { ...all, [id]: { doc: e.past.at(-1)!, past: e.past.slice(0, -1), future: [...e.future, e.doc] } } : all;
}
export function redoPhoto(all: PhotoEdits, id: string): PhotoEdits {
  const e = all[id];
  return e?.future.length ? { ...all, [id]: { doc: e.future.at(-1)!, past: [...e.past, e.doc], future: e.future.slice(0, -1) } } : all;
}

const PLAIN = JSON.stringify(EMPTY_DOC);
export const isEdited = (e: PhotoEdit | undefined): boolean =>
  Boolean(e) && e!.doc !== EMPTY_DOC && (e!.doc.strokes.length > 0 || e!.doc.layers.length > 0 || JSON.stringify({ ...e!.doc, preset: EMPTY_DOC.preset }) !== PLAIN);

export const photosKey = (root: string) => `islx.create.photos:${root}`;
export function readPhotos(root: string): PhotoEdits {
  try {
    const saved = JSON.parse(localStorage.getItem(photosKey(root)) ?? '{}') as Record<string, PhotoDoc | null>;
    return Object.fromEntries(Object.entries(saved)
      .filter((entry): entry is [string, PhotoDoc] => Array.isArray(entry[1]?.strokes) && Array.isArray(entry[1]?.layers))
      .map(([id, d]) => [id, { ...FRESH, doc: { ...EMPTY_DOC, ...d, adjust: { ...NEUTRAL_ADJUST, ...d.adjust } } }]));
  } catch { return {}; }
}
function savePhotos(root: string, all: PhotoEdits) {
  try { localStorage.setItem(photosKey(root), JSON.stringify(Object.fromEntries(Object.entries(all).filter(([, e]) => isEdited(e)).map(([id, e]) => [id, e.doc])))); } catch { /* storage full: the edits stay for this session */ }
}

const loadPicture = (src: string) => new Promise<HTMLImageElement>((done, fail) => {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => done(img);
  img.onerror = () => fail(new Error('The picture could not be read.'));
  img.src = src;
});
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' } as const;
type PhotoFormat = keyof typeof EXT;

/** The photo tools' state for one board: what is open, how each tool is set, and every picture's unsaved edits. */
export function usePhotos({ ctx, root, current, onSaved }: {
  readonly ctx: V4Ctx;
  readonly root: string | null;
  /** The one picture chosen on the board. */
  readonly current: CreateItem | null;
  readonly onSaved: (i: CreateItem) => void;
}) {
  const [edits, setEdits] = useState<PhotoEdits>(() => (root ? readPhotos(root) : {}));
  const latest = useRef(edits);
  const [tool, setTool] = useState<PhotoTool | null>(null);
  const [layer, setLayer] = useState<string | null>(null);
  const [compare, setCompare] = useState(false);
  const [saving, setSaving] = useState(false);
  const [brush, setBrush] = useState({ color: '#E04848', size: 2.2, opacity: 0.95, softness: 0.25 });
  const [shape, setShape] = useState<{ kind: ShapeKind; fill: string; stroke: string; strokeWidth: number }>({ kind: 'rounded', fill: '', stroke: '#E04848', strokeWidth: 8 });
  const id = current?.id ?? null;
  const edit = (id && edits[id]) || FRESH;

  const put = (next: PhotoEdits) => {
    if (next === latest.current) return;
    latest.current = next;
    if (root) savePhotos(root, next);
    setEdits(next);
  };
  useEffect(() => { latest.current = root ? readPhotos(root) : {}; setEdits(latest.current); setTool(null); }, [root]);
  useEffect(() => { setLayer(null); setCompare(false); }, [id]);

  /** `key`: the slider or field being changed, so one pull is one undo step. */
  const change = (fn: (d: PhotoDoc) => PhotoDoc, key?: string) => { if (id) put(changePhoto(latest.current, id, fn, key)); };
  const undo = () => { if (id) put(undoPhoto(latest.current, id)); };
  const redo = () => { if (id) put(redoPhoto(latest.current, id)); };
  const patchLayer = (which: string, patch: Partial<TextLayer> | Partial<ShapeLayer>, key?: string) =>
    change((d) => ({ ...d, layers: d.layers.map((l) => (l.id === which ? ({ ...l, ...patch } as OverlayLayer) : l)) }), key && `${which}.${key}`);
  const addLayer = (l: OverlayLayer) => { change((d) => ({ ...d, layers: [...d.layers, l] })); setLayer(l.id); };
  const removeLayer = (which: string) => { change((d) => ({ ...d, layers: d.layers.filter((l) => l.id !== which) })); setLayer((l) => (l === which ? null : l)); };
  const named = (kind: 'text' | 'shape', label: string) => `${label} ${edit.doc.layers.filter((l) => l.kind === kind).length + 1}`;
  const newText = (x = 0.5, y = 0.5): TextLayer => ({
    id: uid(), kind: 'text', name: named('text', 'Text'), visible: true, opacity: 1, blend: 'source-over', x, y,
    text: 'Headline', font: FONTS[0].id, size: 9, bold: true, italic: false, uppercase: false, align: 'center', color: '#ffffff', bgColor: '', shadow: true,
  });
  const newShape = (x = 0.5, y = 0.5, w = 0.28, h = 0.22): ShapeLayer => ({
    id: uid(), kind: 'shape', name: named('shape', shape.kind[0]!.toUpperCase() + shape.kind.slice(1)), visible: true, opacity: 1, blend: 'source-over',
    shape: shape.kind, x, y, w, h, fill: shape.fill, stroke: shape.stroke, strokeWidth: shape.strokeWidth,
  });

  const render = async (format: PhotoFormat): Promise<Blob> => {
    const out = document.createElement('canvas');
    compositePhoto(out, await loadPicture(mediaUrl(root!, current!.path!)), edit.doc);
    return new Promise((done, fail) => out.toBlob((b) => (b ? done(b) : fail(new Error('Could not encode the picture.'))), format, 0.94));
  };
  /** Puts the edited picture on the board as a new card; the original goes back to how it was. */
  const save = async (format: PhotoFormat = 'image/png'): Promise<CreateItem | null> => {
    const desk = islxDesktop();
    if (!root || !current?.path || !desk?.creativeSaveFile || !desk.createImport) return null;
    setSaving(true);
    try {
      const bytes = new Uint8Array(await (await render(format)).arrayBuffer());
      const rel = await desk.creativeSaveFile(root, 'exports', `edit-${Date.now().toString(36)}.${EXT[format]}`, bytes);
      const item = await desk.createImport(root, rel, `Edit of: ${current.prompt.replace(/^Edit of: /, '')}`.slice(0, 400));
      put(changePhoto(latest.current, current.id, () => EMPTY_DOC));
      onSaved(item);
      return item;
    } catch (err) {
      ctx.toast(`Not saved: ${errText(err)}`, 'error');
      return null;
    } finally { setSaving(false); }
  };
  const download = async (format: PhotoFormat) => {
    try {
      const url = URL.createObjectURL(await render(format));
      const a = document.createElement('a');
      a.href = url;
      a.download = `Photo ${new Date().toLocaleString('sv').replace(/:/g, '.')}.${EXT[format]}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) { ctx.toast(`Not downloaded: ${errText(err)}`, 'error'); }
  };
  /** Pictures from this Mac become cards. */
  const open = async (files: readonly File[]) => {
    const desk = islxDesktop();
    if (!root || !desk?.creativeSaveFile || !desk.createImport) return;
    try {
      for (const [n, f] of files.entries()) {
        const ext = EXT[f.type as PhotoFormat];
        if (!ext) throw new Error(`${f.name} is not a PNG, JPG or WebP picture.`);
        const rel = await desk.creativeSaveFile(root, 'attachments', `photo-${Date.now().toString(36)}-${n}.${ext}`, new Uint8Array(await f.arrayBuffer()));
        onSaved(await desk.createImport(root, rel, f.name));
      }
    } catch (err) { ctx.toast(`Not opened: ${errText(err)}`, 'error'); }
  };

  // While a tool is open its keys win over the board's: undo undoes the edit, Delete removes the layer, Esc closes the tool.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const el = document.activeElement as HTMLInputElement | null;
      if (el && (/^(TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable || (el.tagName === 'INPUT' && !/^(range|color|checkbox)$/.test(el.type)))) return;
      const k = e.key.toLowerCase();
      const take = (act: () => void) => { e.preventDefault(); e.stopPropagation(); act(); };
      if (e.metaKey || e.ctrlKey) { if (k === 'z' && tool && id) take(e.shiftKey ? redo : undo); return; }
      if (e.altKey) return;
      if (k === 'escape' && tool) return take(() => (layer ? setLayer(null) : setTool(null)));
      if ((k === 'backspace' || k === 'delete') && tool && layer) return take(() => removeLayer(layer));
      if (k === 'v' || k === 'h') { setTool(null); return; }
      if (!id) return;
      const next = TOOLS.find((t) => t.key?.toLowerCase() === k);
      if (next) take(() => setTool(next.id));
      else if (k === '\\') take(() => setCompare((c) => !c));
    };
    addEventListener('keydown', onKey, true);
    return () => removeEventListener('keydown', onKey, true);
  });

  return {
    ctx, root, current, edits, edit, tool, setTool, layer, setLayer, compare, setCompare, saving, brush, setBrush, shape, setShape,
    change, undo, redo, patchLayer, addLayer, removeLayer, newText, newShape, save, download, open,
  };
}
export type Photos = ReturnType<typeof usePhotos>;

const TOOLS: readonly { readonly id: PhotoTool; readonly label: string; readonly key?: string; readonly icon: ReactNode; readonly gap?: boolean }[] = [
  { id: 'adjust', label: 'Adjust', icon: <SlidersHorizontal size={15} strokeWidth={1.7} /> },
  { id: 'looks', label: 'Looks', icon: <Sparkles size={15} strokeWidth={1.7} /> },
  { id: 'layers', label: 'Layers', icon: <Layers size={15} strokeWidth={1.7} /> },
  { id: 'crop', label: 'Crop and turn', key: 'C', icon: <Crop size={15} strokeWidth={1.7} />, gap: true },
  { id: 'brush', label: 'Brush', key: 'B', icon: <Paintbrush size={15} strokeWidth={1.7} /> },
  { id: 'eraser', label: 'Eraser', key: 'E', icon: <Eraser size={15} strokeWidth={1.7} /> },
  { id: 'shape', label: 'Shape', key: 'U', icon: <Square size={15} strokeWidth={1.7} /> },
  { id: 'text', label: 'Text', key: 'T', icon: <Type size={15} strokeWidth={1.7} /> },
  { id: 'eyedropper', label: 'Pick a color', key: 'I', icon: <Pipette size={15} strokeWidth={1.7} /> },
];

/** The edited picture, drawn over its card. With a tool open on it, it is also where you paint, type and drag. */
export function PhotoCanvas({ photos, item, src, hand, onSize }: {
  readonly photos: Photos;
  readonly item: CreateItem;
  readonly src: string;
  /** The board is being panned: the press is not for the picture. */
  readonly hand: boolean;
  readonly onSize: (w: number, h: number) => void;
}) {
  const mine = photos.current?.id === item.id;
  const { tool, layer, brush } = photos;
  const doc = photos.edits[item.id]?.doc ?? EMPTY_DOC;
  const compare = mine && photos.compare;
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [split, setSplit] = useState(50);
  /** What is being painted or dragged right now; it becomes one edit when the pointer lifts. */
  const [stroke, setStroke] = useState<PaintStroke | null>(null);
  const [draft, setDraft] = useState<PhotoDoc | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const before = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let alive = true;
    void loadPicture(src).then((i) => { if (alive) setImg(i); }, () => undefined);
    return () => { alive = false; };
  }, [src]);
  useEffect(() => {
    if (!img || !canvas.current) return undefined;
    const raf = requestAnimationFrame(() => {
      const c = canvas.current;
      if (!c) return;
      const maxDim = mine ? 1400 : 700;
      compositePhoto(c, img, draft ?? doc, { maxDim, liveStroke: stroke, selectedLayerId: mine && tool ? layer : null });
      onSize(c.width, c.height);
      if (before.current) compositePhoto(before.current, img, doc, { maxDim, showOriginal: true });
    });
    return () => cancelAnimationFrame(raf);
  }, [img, doc, draft, stroke, layer, tool, mine, compare]);

  const at = (e: { clientX: number; clientY: number }) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: clamp((e.clientX - r.left) / r.width, 0, 1), y: clamp((e.clientY - r.top) / r.height, 0, 1) };
  };
  const track = (move: (p: { x: number; y: number }) => void, end: () => void) => {
    const onMove = (e: PointerEvent) => move(at(e));
    const onUp = () => { removeEventListener('pointermove', onMove); removeEventListener('pointerup', onUp); end(); };
    addEventListener('pointermove', onMove);
    addEventListener('pointerup', onUp);
  };
  const dragLayer = (l: OverlayLayer, from: { x: number; y: number }) => {
    photos.setLayer(l.id);
    if (tool !== 'layers') photos.setTool(l.kind);
    let next: PhotoDoc | null = null;
    track((p) => {
      next = { ...doc, layers: doc.layers.map((x) => (x.id === l.id ? { ...x, x: clamp(l.x + p.x - from.x, 0.02, 0.98), y: clamp(l.y + p.y - from.y, 0.02, 0.98) } : x)) };
      setDraft(next);
    }, () => { setDraft(null); if (next) photos.change(() => next!); });
  };
  const down = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const g = canvas.current?.getContext('2d');
    if (e.button !== 0 || hand || !mine || !img || !g) return;
    const p = at(e);
    const hit = [...doc.layers].reverse().find((l) => l.visible && overLayer(g, l, p));
    const paints = tool === 'brush' || tool === 'eraser' || tool === 'eyedropper';
    // Nothing of the picture's own under the pointer: the board moves the card, as always.
    if (!paints && tool !== 'text' && tool !== 'shape' && !hit) { photos.setLayer(null); return; }
    e.preventDefault();
    e.stopPropagation();
    (document.activeElement as HTMLElement | null)?.blur?.();
    if (tool === 'eyedropper') {
      const px = g.getImageData(Math.min(g.canvas.width - 1, Math.floor(p.x * g.canvas.width)), Math.min(g.canvas.height - 1, Math.floor(p.y * g.canvas.height)), 1, 1).data;
      const color = `#${[px[0]!, px[1]!, px[2]!].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
      photos.setBrush((b) => ({ ...b, color }));
      photos.setShape((s) => ({ ...s, stroke: color }));
      if (layer && doc.layers.find((l) => l.id === layer)?.kind === 'text') photos.patchLayer(layer, { color });
      return;
    }
    if (tool === 'brush' || tool === 'eraser') {
      let line: PaintStroke = { tool, color: brush.color, size: brush.size, opacity: tool === 'eraser' ? 1 : brush.opacity, softness: brush.softness, points: [p] };
      setStroke(line);
      track((q) => {
        const last = line.points.at(-1)!;
        if (Math.hypot(q.x - last.x, q.y - last.y) < 0.002) return;
        line = { ...line, points: [...line.points, q] };
        setStroke(line);
      }, () => { setStroke(null); photos.change((d) => ({ ...d, paintVisible: true, strokes: [...d.strokes, line] })); });
      return;
    }
    // Drawing a shape over another one is common, so only the chosen shape is picked up.
    if (hit && (tool !== 'shape' || hit.id === layer)) { dragLayer(hit, p); return; }
    if (tool === 'text') { photos.addLayer(photos.newText(p.x, p.y)); return; }
    const base = photos.newShape(p.x, p.y, 0.24, 0.18);
    let drawn = base;
    track((q) => {
      const w = Math.max(0.03, Math.abs(q.x - p.x)); const h = Math.max(0.03, Math.abs(q.y - p.y));
      drawn = { ...base, x: Math.min(p.x, q.x) + w / 2, y: Math.min(p.y, q.y) + h / 2, w, h };
      setDraft({ ...doc, layers: [...doc.layers, drawn] });
    }, () => { setDraft(null); photos.addLayer(drawn); });
  };

  return (
    <div className={`ps-on-card ${img ? '' : 'loading'} ${mine && tool && !hand ? `tool-${tool}` : ''}`}>
      <canvas ref={canvas} onPointerDown={down} />
      {compare ? (
        <>
          <canvas ref={before} className="ps-before" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }} />
          <div className="ps-compare-line" style={{ left: `${split}%` }}><span>Before</span><span>After</span></div>
          <input type="range" className="ps-compare-range" min={0} max={100} value={split} aria-label="Before and after split" onChange={(e) => setSplit(Number(e.target.value))} />
        </>
      ) : null}
      {mine && tool === 'crop' ? <div className="ps-grid-overlay" aria-hidden="true"><i /><i /><i /><i /></div> : null}
    </div>
  );
}

function Slider({ label, value, min, max, step = 1, show = String(value), onChange, onReset }: {
  readonly label: string; readonly value: number; readonly min: number; readonly max: number; readonly step?: number; readonly show?: string;
  readonly onChange: (v: number) => void; readonly onReset?: () => void;
}) {
  return (
    <label className="ph-slider" title={onReset ? 'Double-click to reset' : undefined}>
      <span>{label}<em>{show}</em></span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} onDoubleClick={onReset} />
    </label>
  );
}
const pct = (v: number) => `${Math.round(v * 100)}%`;

/** The slim toolbar on the right of the board, and the open tool's options beside it. */
export function PhotoTools({ photos, pictures, onChoose, onAiEdit }: {
  readonly photos: Photos;
  /** Pictures on the board, to choose one from. */
  readonly pictures: readonly CreateItem[];
  readonly onChoose: (i: CreateItem) => void;
  readonly onAiEdit: (i: CreateItem) => void;
}) {
  const { root, current, edit, tool, setTool, layer, setLayer, change, patchLayer, brush, setBrush, shape, setShape, saving } = photos;
  const { doc } = edit;
  const file = useRef<HTMLInputElement | null>(null);
  const [format, setFormat] = useState<PhotoFormat>('image/png');
  const src = root && current?.path ? mediaUrl(root, current.path) : '';
  const chosen = doc.layers.find((l) => l.id === layer) ?? null;
  const edited = isEdited(edit);

  const options = !tool || !current ? null : tool === 'adjust' ? (
    <div className="ps-adjust-groups">
      {ADJUST_GROUPS.map((grp) => (
        <div key={grp.title} className="ps-group">
          <h4>{grp.title}</h4>
          {grp.sliders.map(([k, label, min, max]) => (
            <Slider key={k} label={label} min={min} max={max} value={doc.adjust[k]}
              onChange={(v) => change((d) => ({ ...d, preset: 'Custom', adjust: { ...d.adjust, [k]: v } }), k)}
              onReset={() => change((d) => ({ ...d, adjust: { ...d.adjust, [k]: 0 } }))} />
          ))}
        </div>
      ))}
    </div>
  ) : tool === 'looks' ? (
    <div className="ph-presets ps-presets">
      {PHOTO_PRESETS.map((p) => (
        <button key={p.name} type="button" className={doc.preset === p.name ? 'active' : ''} aria-pressed={doc.preset === p.name} onClick={() => change((d) => ({ ...d, preset: p.name, adjust: { ...NEUTRAL_ADJUST, ...p.adjust } }))}>
          <img src={src} alt="" style={{ filter: p.previewFilter }} />
          <span>{p.name}</span>
        </button>
      ))}
    </div>
  ) : tool === 'crop' ? (
    <>
      <div className="ph-chips">
        {CROPS.map(([label, r]) => <button key={label} type="button" className={doc.cropRatio === r ? 'active' : ''} aria-pressed={doc.cropRatio === r} onClick={() => change((d) => ({ ...d, cropRatio: r }))}>{label}</button>)}
      </div>
      <Slider label="Straighten" min={-45} max={45} value={doc.straighten} show={`${doc.straighten}°`} onChange={(v) => change((d) => ({ ...d, straighten: v }), 'straighten')} onReset={() => change((d) => ({ ...d, straighten: 0 }))} />
      <div className="ph-chips">
        <button type="button" title="Turn left" aria-label="Turn left" onClick={() => change((d) => ({ ...d, rot: (d.rot + 270) % 360 }))}><RotateCcw size={13} /></button>
        <button type="button" title="Turn right" aria-label="Turn right" onClick={() => change((d) => ({ ...d, rot: (d.rot + 90) % 360 }))}><RotateCw size={13} /></button>
        <button type="button" title="Flip sideways" aria-label="Flip sideways" className={doc.flipX ? 'active' : ''} aria-pressed={doc.flipX} onClick={() => change((d) => ({ ...d, flipX: !d.flipX }))}><FlipHorizontal2 size={13} /></button>
        <button type="button" title="Flip upside down" aria-label="Flip upside down" className={doc.flipY ? 'active' : ''} aria-pressed={doc.flipY} onClick={() => change((d) => ({ ...d, flipY: !d.flipY }))}><FlipVertical2 size={13} /></button>
      </div>
    </>
  ) : tool === 'brush' || tool === 'eraser' ? (
    <>
      <Slider label="Size" min={0.4} max={12} step={0.2} value={brush.size} show={brush.size.toFixed(1)} onChange={(size) => setBrush((b) => ({ ...b, size }))} />
      {tool === 'brush' ? (
        <>
          <Slider label="Opacity" min={0.05} max={1} step={0.05} value={brush.opacity} show={pct(brush.opacity)} onChange={(opacity) => setBrush((b) => ({ ...b, opacity }))} />
          <Slider label="Softness" min={0} max={1} step={0.05} value={brush.softness} show={pct(brush.softness)} onChange={(softness) => setBrush((b) => ({ ...b, softness }))} />
          <div className="ps-swatches">
            {SWATCHES.map((c) => <button key={c} type="button" className={brush.color.toLowerCase() === c.toLowerCase() ? 'active' : ''} style={{ background: c }} onClick={() => setBrush((b) => ({ ...b, color: c }))} aria-label={`Color ${c}`} />)}
            <input type="color" value={brush.color} onChange={(e) => setBrush((b) => ({ ...b, color: e.target.value }))} aria-label="Brush color" />
          </div>
        </>
      ) : <p className="tiny dim">Erases paint. The photo itself stays as it is.</p>}
      {doc.strokes.length ? <button type="button" className="btn small ghost" onClick={() => change((d) => ({ ...d, strokes: [] }))}>Clear all paint</button> : null}
    </>
  ) : tool === 'eyedropper' ? (
    <>
      <p className="tiny dim">Click the picture. The color goes to the brush, shapes and the chosen text.</p>
      <div className="ps-color-row"><span className="ps-picked" style={{ background: brush.color }} /><code>{brush.color}</code></div>
    </>
  ) : tool === 'shape' ? (
    <>
      <div className="ph-chips">
        {(['rect', 'rounded', 'circle', 'line', 'arrow'] as const).map((k) => {
          const on = (chosen?.kind === 'shape' ? chosen.shape : shape.kind) === k;
          return <button key={k} type="button" className={on ? 'active' : ''} aria-pressed={on} onClick={() => { setShape((s) => ({ ...s, kind: k })); if (chosen?.kind === 'shape') patchLayer(chosen.id, { shape: k }); }}>{k === 'rect' ? 'Box' : k[0]!.toUpperCase() + k.slice(1)}</button>;
        })}
      </div>
      {(() => {
        const s = chosen?.kind === 'shape' ? chosen : shape;
        const set = (patch: Partial<Pick<ShapeLayer, 'fill' | 'stroke' | 'strokeWidth'>>, key: string) => { setShape((x) => ({ ...x, ...patch })); if (chosen?.kind === 'shape') patchLayer(chosen.id, patch, key); };
        return (
          <>
            <div className="ps-color-row">
              <label><span>Line</span><input type="color" value={s.stroke || '#E04848'} onChange={(e) => set({ stroke: e.target.value }, 'stroke')} /></label>
              <label><span>Fill</span><input type="checkbox" checked={Boolean(s.fill)} onChange={(e) => set({ fill: e.target.checked ? s.stroke || '#E04848' : '' }, 'fill')} />{s.fill ? <input type="color" aria-label="Fill color" value={s.fill} onChange={(e) => set({ fill: e.target.value }, 'fill')} /> : null}</label>
            </div>
            <Slider label="Line width" min={0} max={32} value={s.strokeWidth} onChange={(strokeWidth) => set({ strokeWidth }, 'strokeWidth')} />
          </>
        );
      })()}
      {chosen?.kind === 'shape' ? (
        <>
          <Slider label="Width" min={0.03} max={1} step={0.01} value={chosen.w} show={pct(chosen.w)} onChange={(w) => patchLayer(chosen.id, { w }, 'w')} />
          <Slider label="Height" min={0.03} max={1} step={0.01} value={chosen.h} show={pct(chosen.h)} onChange={(h) => patchLayer(chosen.id, { h }, 'h')} />
        </>
      ) : <p className="tiny dim">Drag on the picture to draw.</p>}
      <button type="button" className="btn small ghost" onClick={() => photos.addLayer(photos.newShape())}><Plus size={12} />Add a shape</button>
    </>
  ) : tool === 'text' ? (
    <>
      {chosen?.kind === 'text' ? (
        <>
          <textarea className="ps-text-input" rows={2} aria-label="Text" value={chosen.text} onChange={(e) => patchLayer(chosen.id, { text: e.target.value, name: e.target.value.slice(0, 22) || 'Text' }, 'text')} />
          <select className="ps-select" aria-label="Font" value={chosen.font} onChange={(e) => patchLayer(chosen.id, { font: e.target.value })}>
            {FONTS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
          </select>
          <Slider label="Size" min={2} max={24} step={0.5} value={chosen.size} onChange={(size) => patchLayer(chosen.id, { size }, 'size')} />
          <div className="ph-chips">
            {([['bold', 'Bold'], ['italic', 'Italic'], ['uppercase', 'Capitals'], ['shadow', 'Shadow']] as const).map(([k, label]) => (
              <button key={k} type="button" className={chosen[k] ? 'active' : ''} aria-pressed={chosen[k]} onClick={() => patchLayer(chosen.id, { [k]: !chosen[k] })}>{label}</button>
            ))}
            <button type="button" className={chosen.bgColor ? 'active' : ''} aria-pressed={Boolean(chosen.bgColor)} onClick={() => patchLayer(chosen.id, { bgColor: chosen.bgColor ? '' : '#111111cc' })}>Backing</button>
            <input type="color" value={chosen.color} onChange={(e) => patchLayer(chosen.id, { color: e.target.value }, 'color')} aria-label="Text color" title="Text color" />
          </div>
        </>
      ) : <p className="tiny dim">Click the picture to place text.</p>}
      <button type="button" className="btn small ghost" onClick={() => photos.addLayer(photos.newText())} data-testid="ps-add-text"><Plus size={12} />Add text</button>
    </>
  ) : (
    <div className="ps-layers">
      {chosen ? (
        <div className="ps-layer-props">
          <label className="ps-inline-field">
            <span>Blend</span>
            <select className="ps-select" value={chosen.blend} onChange={(e) => patchLayer(chosen.id, { blend: e.target.value as BlendMode })}>
              {BLEND_MODES.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          </label>
          <Slider label="Opacity" min={0.05} max={1} step={0.05} value={chosen.opacity} show={pct(chosen.opacity)} onChange={(opacity) => patchLayer(chosen.id, { opacity }, 'opacity')} />
        </div>
      ) : null}
      <div className="ps-layer-stack">
        {doc.layers.map((l, n) => {
          const swap = (to: number) => change((d) => { const next = [...d.layers]; [next[n], next[to]] = [next[to]!, next[n]!]; return { ...d, layers: next }; });
          return (
            <div key={l.id} className={`ps-layer-row ${layer === l.id ? 'active' : ''}`}>
              <button type="button" className="icon-btn" aria-label={l.visible ? `Hide ${l.name}` : `Show ${l.name}`} onClick={() => patchLayer(l.id, { visible: !l.visible })}>{l.visible ? <Eye size={13} /> : <EyeOff size={13} />}</button>
              <button type="button" className="ps-layer-name" onClick={() => setLayer(l.id)}><b>{l.name}</b><small>{l.kind}</small></button>
              <button type="button" className="icon-btn" disabled={n === doc.layers.length - 1} title="Bring forward" aria-label="Bring forward" onClick={() => swap(n + 1)}><ArrowUp size={12} /></button>
              <button type="button" className="icon-btn" disabled={n === 0} title="Send back" aria-label="Send back" onClick={() => swap(n - 1)}><ArrowDown size={12} /></button>
              <button type="button" className="icon-btn" title="Copy" aria-label="Copy layer" onClick={() => photos.addLayer({ ...l, id: uid(), name: `${l.name} copy`, x: clamp(l.x + 0.04, 0.05, 0.95), y: clamp(l.y + 0.04, 0.05, 0.95) })}><Copy size={12} /></button>
              <button type="button" className="icon-btn" title="Delete" aria-label="Delete layer" onClick={() => photos.removeLayer(l.id)}><Trash2 size={12} /></button>
            </div>
          );
        }).reverse()}
        <div className="ps-layer-row">
          <button type="button" className="icon-btn" aria-label={doc.paintVisible ? 'Hide paint' : 'Show paint'} onClick={() => change((d) => ({ ...d, paintVisible: !d.paintVisible }))}>{doc.paintVisible ? <Eye size={13} /> : <EyeOff size={13} />}</button>
          <button type="button" className="ps-layer-name" onClick={() => setTool('brush')}><b>Paint</b><small>{doc.strokes.length} {doc.strokes.length === 1 ? 'stroke' : 'strokes'}</small></button>
        </div>
        <div className="ps-layer-row base"><span className="ps-layer-name"><b>Photo</b><small>{doc.preset}</small></span></div>
      </div>
    </div>
  );

  return (
    <>
      {tool ? (
        <aside className="ps-side" aria-label="Photo tool options" data-testid="photo-panel">
          <header>
            <b>{TOOLS.find((t) => t.id === tool)!.label}</b>
            {current ? <span title={current.prompt}>{current.prompt}</span> : null}
            <button type="button" className="icon-btn" aria-label="Close" title="Close (Esc)" onClick={() => setTool(null)}><Icon name="x" /></button>
          </header>
          {current ? (
            <>
              <div className="ps-side-body">{options}</div>
              <footer>
                <div className="ps-side-row">
                  <button type="button" className="icon-btn" disabled={!edit.past.length} onClick={photos.undo} title="Undo (⌘Z)" aria-label="Undo edit"><Undo2 size={14} /></button>
                  <button type="button" className="icon-btn" disabled={!edit.future.length} onClick={photos.redo} title="Redo (⌘⇧Z)" aria-label="Redo edit"><Redo2 size={14} /></button>
                  <button type="button" className={`icon-btn ${photos.compare ? 'active' : ''}`} aria-pressed={photos.compare} disabled={!edited} onClick={() => photos.setCompare((c) => !c)} title="Before and after (\)" aria-label="Before and after"><Columns2 size={14} /></button>
                  <button type="button" className="icon-btn" disabled={!edited} onClick={() => { change(() => EMPTY_DOC); setLayer(null); }} title="Back to the original" aria-label="Back to the original"><RotateCcw size={14} /></button>
                  <span className="grow" />
                  <button type="button" className="btn small ghost" disabled={saving} title="Describe a change to this picture" onClick={async () => { const i = edited ? await photos.save() : current; if (i) onAiEdit(i); }}><Icon name="spark" />Edit with AI</button>
                </div>
                <div className="ps-side-row">
                  <select className="ps-fmt" value={format} onChange={(e) => setFormat(e.target.value as PhotoFormat)} aria-label="File type">
                    <option value="image/png">PNG</option><option value="image/jpeg">JPG</option><option value="image/webp">WebP</option>
                  </select>
                  <button type="button" className="icon-btn" title="Download" aria-label="Download edited picture" onClick={() => void photos.download(format)}><Download size={14} /></button>
                  <span className="grow" />
                  <button type="button" className="btn small primary" disabled={!edited || saving} onClick={() => void photos.save(format)} data-testid="photo-save">{saving ? 'Saving…' : 'Save as new card'}</button>
                </div>
              </footer>
            </>
          ) : (
            <div className="ps-side-body">
              <p className="tiny dim">Choose a picture on the board, or open one from this Mac.</p>
              {pictures.length ? (
                <div className="ps-pick">
                  {pictures.slice(0, 9).map((i) => <button key={i.id} type="button" title={i.prompt} aria-label={i.prompt} onClick={() => onChoose(i)}><img src={mediaUrl(root!, i.path!)} alt="" loading="lazy" /></button>)}
                </div>
              ) : null}
              <button type="button" className="btn small ghost" onClick={() => file.current?.click()}><Upload size={13} />Open a picture</button>
            </div>
          )}
        </aside>
      ) : null}
      <div className="cx-tools ps-rail" role="toolbar" aria-label="Photo tools" data-testid="photo-tools">
        {TOOLS.map((t) => (
          <Fragment key={t.id}>
            {t.gap ? <i className="cx-tools-sep" aria-hidden="true" /> : null}
            <button type="button" className={tool === t.id ? 'active' : ''} aria-pressed={tool === t.id} title={t.key ? `${t.label} (${t.key})` : t.label} aria-label={t.label} onClick={() => setTool(tool === t.id ? null : t.id)} data-testid={`ps-tool-${t.id}`}>{t.icon}</button>
          </Fragment>
        ))}
        <i className="cx-tools-sep" aria-hidden="true" />
        <button type="button" title="Open a picture from this Mac" aria-label="Open a picture from this Mac" onClick={() => file.current?.click()}><Upload size={15} strokeWidth={1.7} /></button>
        <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" multiple hidden onChange={(e) => { void photos.open([...(e.target.files ?? [])]); e.target.value = ''; }} />
      </div>
    </>
  );
}
