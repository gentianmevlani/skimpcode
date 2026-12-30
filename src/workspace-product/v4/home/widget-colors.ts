/**
 * The owner's own colors for Home's widgets, over whatever theme is on: for every widget, or one at a time. Kept on this Mac.
 * A color becomes a set of tokens on the widget's card, so everything inside it (text, lines, charts) follows.
 */
import type { CSSProperties } from 'react';

export interface WidgetColors { readonly card?: string; readonly text?: string; readonly accent?: string }
/** `all` is every widget; `only` is by widget id and wins. */
export interface ColorBook { readonly all: WidgetColors; readonly only: Readonly<Record<string, WidgetColors>> }

const KEY = 'skimp.home.widget-colors.v1';
const PARTS = ['card', 'text', 'accent'] as const;
export type ColorPart = (typeof PARTS)[number];

const clean = (raw: unknown): WidgetColors => {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return Object.fromEntries(PARTS.flatMap((p) => (typeof o[p] === 'string' && /^#[0-9a-f]{6}$/i.test(o[p]) ? [[p, o[p].toLowerCase()]] : [])));
};
const cleanBook = (raw: { all?: unknown; only?: unknown } | null): ColorBook => ({
  all: clean(raw?.all),
  only: Object.fromEntries(Object.entries(raw?.only && typeof raw.only === 'object' ? raw.only : {}).map(([id, c]) => [id, clean(c)] as const).filter(([, c]) => Object.keys(c).length)),
});

export function loadColors(): ColorBook {
  try {
    return cleanBook(JSON.parse(localStorage.getItem(KEY) ?? 'null'));
  } catch {
    return cleanBook(null);
  }
}
export function saveColors(book: ColorBook): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(book));
  } catch {
    // Storage blocked: the colors hold for this session.
  }
}

/** One widget's colors changed (`id`), or every widget's (null). An undefined color goes back to the theme. */
export function setColor(book: ColorBook, id: string | null, patch: WidgetColors): ColorBook {
  return cleanBook(id === null ? { ...book, all: { ...book.all, ...patch } } : { ...book, only: { ...book.only, [id]: { ...book.only[id], ...patch } } });
}

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const luminance = (hex: string) => {
  const [r, g, b] = channels(hex).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
/** WCAG contrast, 1 to 21. */
export const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
const inkOn = (hex: string) => (contrast('#101014', hex) >= contrast('#ffffff', hex) ? '#101014' : '#ffffff');

/** The tokens one widget's card carries, or undefined when it follows the theme. `solid`: a picked card color shows nearly as picked, with little of what is behind it. */
export function cardColors(book: ColorBook, id: string, solid = false): CSSProperties | undefined {
  const own = book.only[id] ?? {};
  const card = own.card ?? book.all.card;
  const accent = own.accent ?? book.all.accent;
  // A widget with its own card color doesn't take the text color picked for the others: it may not be readable there.
  const text = own.text ?? (own.card ? undefined : book.all.text) ?? (card ? inkOn(card) : undefined);
  if (!card && !accent && !text) return undefined;
  const vars: Record<string, string> = {};
  if (text) {
    const ink = channels(text).join(', ');
    const at = (a: number) => `rgba(${ink}, ${a})`;
    Object.assign(vars, {
      color: text, '--ink-rgb': ink, '--hi-rgb': ink, '--fg': text, '--fg-2': at(0.78), '--fg-3': at(0.66), '--fg-4': at(0.4),
      '--text': text, '--muted': at(0.72), '--dim': at(0.62), '--primary': text,
      '--t-text': text, '--well': at(0.06), '--line': at(0.14), '--line2': at(0.18), '--line-soft': at(0.09), '--line-strong': at(0.24), '--line-bright': at(0.4),
      '--fill-1': at(0.04), '--fill-2': at(0.07), '--fill-3': at(0.1), '--fill-4': at(0.14),
    });
  }
  if (card) {
    Object.assign(vars, {
      background: `color-mix(in srgb, ${card} var(--card-alpha, 100%), transparent)`,
      '--plate-rgb': channels(card).join(', '), '--plate-solid': card, '--plate': card, '--stage': card, '--on-primary': card,
      '--glass': card, '--glass-strong': card, '--raised': card, '--t-canvas': card, '--t-card': card, '--t-chrome': card,
      ...(solid ? { '--card-alpha': '94%' } : {}),
    });
  }
  if (accent) {
    const toward = (pct: number, to: string) => `color-mix(in srgb, ${accent} ${pct}%, ${to})`;
    Object.assign(vars, {
      '--accent': accent, '--accent-rgb': channels(accent).join(', '), '--on-accent': inkOn(accent), '--accent-ink': accent, '--ring': `${accent}66`,
      // Charts: one family, in steps, so parts of a whole still tell apart.
      '--c1': accent, '--c2': toward(66, 'var(--fg)'), '--c3': toward(62, 'var(--plate-solid)'), '--c4': toward(38, 'var(--fg)'), '--c5': toward(40, 'var(--plate-solid)'),
    });
  }
  return vars as CSSProperties;
}
