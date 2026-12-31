import { readPrefs } from './desktop';
import { cityOf, MAX_CITIES } from './home/world-clock';
import { canPlace, FINER, firstFit, GRID_COLUMNS, inBounds, type Box } from './home/free-layout';
import { addWidget, WIDGET_CATALOG, type HomeWidget, type WidgetKind } from './home/home-layout';

export const goals = [
  ['code', 'Build software', 'Open projects and work with coding agents.', 'workspaces', 'folder'],
  ['business', 'Run my business', 'Organize work on a personal dashboard.', 'home', 'home'],
  ['design', 'Create and design', 'Start with images, video and documents.', 'create', 'image'],
  ['automation', 'Automate my work', 'Have agents run on a schedule.', 'night', 'clock'],
  ['all', 'Explore everything', 'Start on Home with every tool available.', 'home', 'capital'],
] as const;
export type Goal = typeof goals[number][0];
const key = 'skimpcode.setup.v1';

export function setupState(): Goal | 'skipped' | null {
  try {
    const value = localStorage.getItem(key);
    return value === 'skipped' ? value : goals.find(([id]) => id === value)?.[0] ?? null;
  } catch { return null; }
}

export function rememberSetup(value: Goal | 'skipped') {
  try { localStorage.setItem(key, value); return true; } catch { return false; }
}

export function startPage() {
  const { layout, home } = readPrefs();
  if (layout === 'modes') return home === 'first' ? 'home' : 'work';
  const goal = setupState();
  return goals.find(([id]) => id === goal)?.[3] ?? 'home';
}

const aliases = new Map<string, WidgetKind>([
  ['project-memory', 'threads'], ['project-health', 'health'], ['hn-videos', 'hackertube'],
  ['ai-subscriptions', 'usage'], ['calendar-week', 'calendar'], ['calendar-agenda', 'calendar'],
]);
export const morfLayoutKey = 'wholestack.home.widgets.v2';

export const boardKeys = ['morf.workspace.layout.v1', 'morf.board.v2', 'morf.developer-desktop.v1'];
export const morfCitiesKey = 'morf.desk.world-clock.v1';

function placement(row: Record<string, unknown>, display?: string): Box | undefined {
  let { col, row: top, w, h } = row;
  if (display !== undefined) {
    const width = Number(/^(\d+)x\d+(?:@-?\d+,-?\d+)?$/.exec(display)?.[1]);
    if (!width || ![row.x, row.y, w, h].every(n => typeof n === 'number' && Number.isFinite(n))) return;
    const cell = width / GRID_COLUMNS;
    col = Math.round(Number(row.x) / cell);
    top = Math.round(Number(row.y) * 2 / cell);
    w = Math.round(Number(w) / cell);
    h = Math.round(Number(h) * 2 / cell);
  } else if ([col, top, w, h].every(Number.isSafeInteger)) {
    // Morf saves these rows on its 12-column grid.
    [col, top, w, h] = [col, top, w, h].map(n => Number(n) * FINER);
  }
  if (![col, top, w, h].every(Number.isSafeInteger)) return;
  const box = { col: Number(col), row: Number(top), w: Number(w), h: Number(h) };
  return inBounds(box) && box.row <= 200 * FINER && box.h <= 24 * FINER ? box : undefined;
}

export function readMorfLayout(text: string) {
  if (text.length > 262144) throw Error('Choose a layout under 256 KB.');
  let data;
  try { data = JSON.parse(text); } catch { throw Error('Choose a Morf layout JSON file.'); }
  if (!data || typeof data !== 'object') throw Error('This JSON file does not contain a Morf layout.');
  const keys = Object.keys(data).filter(key => boardKeys.some(base => key === base || key.startsWith(base + '@')));
  if (keys.length > 1) throw Error('Choose one Morf board at a time.');
  const board = keys.length ? data[keys[0]!] : data;
  const kinds = new Set<WidgetKind>();
  const boxes = new Map<WidgetKind, Box>();
  const unsupported = new Set<string>();
  let count = 0;
  const collect = (rows: unknown, display?: string) => {
    if (!Array.isArray(rows)) throw Error('This JSON file does not contain a Morf layout.');
    if ((count += rows.length) > 256) throw Error('Expected up to 256 Morf widgets.');
    for (const row of rows) {
      const raw = display === undefined ? row?.kind : row?.widgetId;
      if (typeof raw !== 'string') continue;
      const name = display === undefined ? raw : raw.replace(/^home:/, '').replace(/^(feed-[a-z0-9-]+)#[a-z0-9-]+$/, '$1');
      const candidate = aliases.get(name) ?? name;
      if (!Object.hasOwn(WIDGET_CATALOG, candidate) || candidate === 'apps') {
        if (/^[a-z][a-z0-9-]{0,40}$/.test(name)) unsupported.add(name);
        continue;
      }
      const kind = candidate as WidgetKind;
      if (kinds.has(kind)) continue;
      kinds.add(kind);
      const box = placement(row, display);
      if (box) boxes.set(kind, box);
    }
  };
  const canvas = board?.version === 1 && Array.isArray(board.pages);
  if (canvas) {
    for (const page of board.pages) {
      const placements = page?.placements;
      if (!placements || typeof placements !== 'object' || Array.isArray(placements)) continue;
      for (const [display, rows] of Object.entries(placements)) collect(rows, display);
    }
  } else collect(Array.isArray(data) ? data : data?.[morfLayoutKey]);
  if (!kinds.size) throw Error('No compatible widgets in this layout.');
  const rawZones = data?.[morfCitiesKey]?.zones;
  const zones = kinds.has('world-clock') && Array.isArray(rawZones)
    ? [...new Set(rawZones.filter((z): z is string => typeof z === 'string' && !!cityOf(z)))].slice(0, MAX_CITIES) : [];
  return { kinds: [...kinds], skipped: count - kinds.size, boxes, zones, canvas, unsupported: [...unsupported] };
}

export function mergeWidgets(layout: HomeWidget[], additions: readonly WidgetKind[], boxes?: ReadonlyMap<WidgetKind, Box>) {
  // Reserve free positions first so displaced cards cannot take another card's spot.
  const placed = [...layout];
  const pending: WidgetKind[] = [];
  for (const kind of new Set(additions)) {
    if (!Object.hasOwn(WIDGET_CATALOG, kind) || layout.some(item => item.kind === kind)) continue;
    const box = boxes?.get(kind);
    if (box && canPlace(placed, box)) placed.push({ id: kind, kind, label: WIDGET_CATALOG[kind].label, ...box });
    else pending.push(kind);
  }
  return pending.reduce((current, kind) => {
    const box = boxes?.get(kind);
    if (!box) return addWidget(current, kind);
    return [...current, { id: kind, kind, label: WIDGET_CATALOG[kind].label, ...firstFit(current, box.w, box.h) }];
  }, placed);
}
