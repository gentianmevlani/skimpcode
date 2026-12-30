/**
 * Live Sculpt vocabulary shared by renderer and main. Typed data only: no
 * paths, no source, no code. Main re-validates everything it receives.
 */
export const SCULPT_INPUTS = ['text', 'date', 'datetime-local', 'time', 'email', 'tel', 'number', 'url'] as const;
export type SculptInput = (typeof SCULPT_INPUTS)[number];
/** The ISL component `style { … }` keys the generator lowers; values are checked in main. */
export const SCULPT_STYLE_KEYS = ['scale', 'size', 'padding', 'radius', 'background', 'text_color', 'button_color', 'button_text_color'] as const;
export type SculptStyleKey = (typeof SCULPT_STYLE_KEYS)[number];

/** A form field in the live preview, as the preview object reader reports it. */
export interface SculptTarget {
  readonly id: string;
  readonly islRef: string;
  readonly label: string;
}

export type SculptCommand =
  | { readonly kind: 'rename'; readonly label: string }
  | { readonly kind: 'input'; readonly input: SculptInput }
  | { readonly kind: 'required'; readonly required: boolean }
  | { readonly kind: 'move'; readonly place: 'before' | 'after'; readonly anchor: string }
  | { readonly kind: 'remove-from-screen' }
  | { readonly kind: 'add-field'; readonly name: string; readonly label: string; readonly input: SculptInput; readonly place: 'before' | 'after' }
  /** Set (or with null, clear) one style key on the pointed component, or on the form holding the pointed field. */
  | { readonly kind: 'style'; readonly property: SculptStyleKey; readonly value: string | null }
  /** Move the pointed component (or the form holding the pointed field) before or after another component on its screen. */
  | { readonly kind: 'move-section'; readonly place: 'before' | 'after'; readonly anchor: string }
  /** Add a plain list/detail/chart of the pointed section's entity next to it, or remove the pointed plain list/detail/chart. */
  | { readonly kind: 'add-section'; readonly section: 'list' | 'detail' | 'chart'; readonly place: 'before' | 'after' }
  | { readonly kind: 'remove-section' }
  /** Navigation links on the pointed thing's screen, named by their label; a new link must name an existing screen. */
  | { readonly kind: 'nav-add'; readonly label: string; readonly to: string }
  | { readonly kind: 'nav-rename'; readonly link: string; readonly label: string }
  | { readonly kind: 'nav-move'; readonly link: string; readonly place: 'before' | 'after'; readonly anchor: string }
  | { readonly kind: 'nav-remove'; readonly link: string };

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,511}$/;
const FIELD_NAME = /^[a-z][a-z0-9_]{0,62}$/;
const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[\u0000-\u001f\u007f\ud800-\udfff]/u.test(value);
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const exact = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).sort().join(',') === [...keys].sort().join(',');
const isInput = (value: unknown): value is SculptInput => typeof value === 'string' && (SCULPT_INPUTS as readonly string[]).includes(value);
const isPlace = (value: unknown): value is 'before' | 'after' => value === 'before' || value === 'after';
const isStyleKey = (value: unknown): value is SculptStyleKey => typeof value === 'string' && (SCULPT_STYLE_KEYS as readonly string[]).includes(value);
const STYLE_VALUE = /^(?:#[0-9a-fA-F]{3}|#[0-9a-fA-F]{6}|[a-z]{2,8}|\d(?:\.\d{1,2})?)$/;

export function parseSculptTarget(value: unknown): SculptTarget | null {
  if (!record(value) || !exact(value, ['id', 'islRef', 'label'])) return null;
  if (typeof value.id !== 'string' || !ID.test(value.id) || typeof value.islRef !== 'string' || !ID.test(value.islRef) || !text(value.label, 240)) return null;
  return { id: value.id, islRef: value.islRef, label: value.label };
}

export function parseSculptCommand(value: unknown): SculptCommand | null {
  if (!record(value)) return null;
  switch (value.kind) {
    case 'rename': return exact(value, ['kind', 'label']) && text(value.label, 120) ? { kind: 'rename', label: value.label.trim() } : null;
    case 'input': return exact(value, ['kind', 'input']) && isInput(value.input) ? { kind: 'input', input: value.input } : null;
    case 'required': return exact(value, ['kind', 'required']) && typeof value.required === 'boolean' ? { kind: 'required', required: value.required } : null;
    case 'move': return exact(value, ['kind', 'place', 'anchor']) && isPlace(value.place) && text(value.anchor, 120) ? { kind: 'move', place: value.place, anchor: value.anchor.trim() } : null;
    case 'remove-from-screen': return exact(value, ['kind']) ? { kind: 'remove-from-screen' } : null;
    case 'add-field':
      return exact(value, ['kind', 'name', 'label', 'input', 'place']) && typeof value.name === 'string' && FIELD_NAME.test(value.name)
        && text(value.label, 120) && isInput(value.input) && isPlace(value.place)
        ? { kind: 'add-field', name: value.name, label: value.label.trim(), input: value.input, place: value.place }
        : null;
    case 'style':
      return exact(value, ['kind', 'property', 'value']) && isStyleKey(value.property)
        && (value.value === null || (typeof value.value === 'string' && STYLE_VALUE.test(value.value)))
        ? { kind: 'style', property: value.property, value: value.value }
        : null;
    case 'move-section': return exact(value, ['kind', 'place', 'anchor']) && isPlace(value.place) && text(value.anchor, 120) ? { kind: 'move-section', place: value.place, anchor: value.anchor.trim() } : null;
    case 'add-section': return exact(value, ['kind', 'section', 'place']) && (value.section === 'list' || value.section === 'detail' || value.section === 'chart') && isPlace(value.place) ? { kind: 'add-section', section: value.section, place: value.place } : null;
    case 'remove-section': return exact(value, ['kind']) ? { kind: 'remove-section' } : null;
    case 'nav-add': return exact(value, ['kind', 'label', 'to']) && text(value.label, 60) && text(value.to, 120) ? { kind: 'nav-add', label: value.label.trim(), to: value.to.trim() } : null;
    case 'nav-rename': return exact(value, ['kind', 'link', 'label']) && text(value.link, 60) && text(value.label, 60) ? { kind: 'nav-rename', link: value.link.trim(), label: value.label.trim() } : null;
    case 'nav-move':
      return exact(value, ['kind', 'link', 'place', 'anchor']) && text(value.link, 60) && isPlace(value.place) && text(value.anchor, 60)
        ? { kind: 'nav-move', link: value.link.trim(), place: value.place, anchor: value.anchor.trim() } : null;
    case 'nav-remove': return exact(value, ['kind', 'link']) && text(value.link, 60) ? { kind: 'nav-remove', link: value.link.trim() } : null;
    default: return null;
  }
}

export interface SculptEntrySummary { readonly id: string; readonly kind: SculptCommand['kind']; readonly field: string; readonly lane: 'presentation' | 'gated'; readonly createdAt: string }
export interface SculptState {
  readonly projectId: string;
  readonly running: boolean;
  readonly url: string | null;
  readonly revision: string | null;
  readonly entries: readonly SculptEntrySummary[];
  readonly gatedPending: number;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly syncing: boolean;
  readonly lastSync: { readonly ok: boolean; readonly ms: number; readonly written: number; readonly deleted: number; readonly error?: string } | null;
  /** The last time the contract moved under the draft: edits carried over, already there, and the fields whose edits no longer apply. */
  readonly lastRebase?: { readonly replayed: number; readonly already: number; readonly dropped: readonly string[] } | null;
}
export type SculptResult =
  | { readonly ok: true; readonly state: SculptState }
  | { readonly ok: false; readonly code: string; readonly message: string; readonly state?: SculptState };

export const SCULPT_CHANNELS = {
  start: 'sculpt:start', command: 'sculpt:command', undo: 'sculpt:undo', redo: 'sculpt:redo', state: 'sculpt:state', stop: 'sculpt:stop',
} as const;
