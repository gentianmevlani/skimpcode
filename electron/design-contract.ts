/**
 * The design rules every model gets before it builds a page, and the small memory behind them: which layout recent
 * projects got, how their pages came out, and which mistakes keep coming back. electron/design-loop.ts checks the result.
 *
 * A project with its own design system gets a list of what it already has. Any other gets one of four looks, each five
 * short laws, plus one layout, so two projects in a row do not end up as the same centred hero over three cards.
 */
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { readSaved, writeSaved } from '../shared/saved-data.mjs';
import { readDesignSystem } from './design-starter/scripts/design-lint.mjs';
import { wantsUi } from './workspace-routing.js';

type DesignSystem = ReturnType<typeof readDesignSystem>;
type Look = 'cinematic' | 'editorial' | 'obsidian' | 'hardware';

/** The home folder, or one that holds it, is not a project: looking through it would also make macOS ask for access. */
export function tooWide(root: string): boolean {
  const down = relative(root, homedir());
  return !down.startsWith('..') && !isAbsolute(down);
}

/* ---------------- memory: <stateDir>/design-quality.json ---------------- */

export interface DesignMemory {
  readonly enabled: boolean;
  /** Newest first. `structure` is the page's outline as the browser check saw it. */
  readonly recent: readonly { readonly root: string; readonly layout: number; readonly structure?: string }[];
  /** How often each rule had to be repaired. */
  readonly rules: Readonly<Record<string, number>>;
}

const EMPTY: DesignMemory = { enabled: true, recent: [], rules: {} };
const memoryFile = (stateDir: string) => join(stateDir, 'design-quality.json');

export function readDesignMemory(stateDir: string): DesignMemory {
  const saved = readSaved<Partial<DesignMemory>>(memoryFile(stateDir), 'design check settings');
  if (!saved) return EMPTY;
  return {
    enabled: saved.enabled !== false,
    recent: Array.isArray(saved.recent) ? saved.recent.filter((r) => typeof r?.root === 'string' && Number.isInteger(r.layout)) : [],
    rules: saved.rules && typeof saved.rules === 'object' ? saved.rules : {},
  };
}

function saveDesignMemory(stateDir: string, patch: Partial<DesignMemory>): DesignMemory {
  const next = { ...readDesignMemory(stateDir), ...patch };
  writeSaved(memoryFile(stateDir), next, { indent: 1 });
  return next;
}

/** The switch in Settings. */
export const setDesignCheck = (stateDir: string, enabled: boolean) => saveDesignMemory(stateDir, { enabled });

/** Remembers the layout a project was given, or the outline its page ended up with. */
export function rememberPage(stateDir: string, root: string, patch: { readonly layout?: number; readonly structure?: string }): void {
  const { recent } = readDesignMemory(stateDir);
  const old = recent.find((r) => r.root === root);
  const page = { root, layout: patch.layout ?? old?.layout ?? layoutFor(root, recent), ...(patch.structure ?? old?.structure ? { structure: patch.structure ?? old?.structure } : {}) };
  saveDesignMemory(stateDir, { recent: [page, ...recent.filter((r) => r.root !== root)].slice(0, 12) });
}

/** A mistake repaired three times is told to every model up front from then on. */
export function countRepairs(stateDir: string, ruleIds: Iterable<string>): void {
  const rules = { ...readDesignMemory(stateDir).rules };
  for (const id of new Set(ruleIds)) rules[id] = (Number(rules[id]) || 0) + 1;
  saveDesignMemory(stateDir, { rules });
}

/* ---------------- looks and layouts ---------------- */

const LOOKS: Record<Look, { readonly label: string; readonly laws: string }> = {
  cinematic: {
    label: 'Cinematic Stage',
    laws: `- Stage: one hero object that only this product could have, large, lit from one side with a rim light, and still the best thing on screen when paused. Model it in code (three.js, installed, with an environment light and real materials) or use footage or pictures from the project. Never a blob, an orb, an emoji or an empty canvas in its place.
- Colour: take the ground and one accent from the object itself. Depth comes from light, fog and grain, not from borders and cards.
- Type: a display face with character, 12 to 24vw for one word or a short line, set partly behind or across the object so both share one space. Everything else is small and quiet, 13 to 17px, pinned to the edges.
- Motion: one opening move under 1.6 s, then scroll drives the object through 3 to 5 staged moments, each with its own framing and one short line of copy; the pointer adds a few degrees of tilt, eased. Transform and opacity only, 60 frames a second, pixel ratio capped at 2, paused off screen. With reduced motion or without WebGL a composed still takes its place, and the words are always real HTML.
- Never: a centred headline over two buttons, gradient text, purple to blue, a pill above the title, a row of statistics, three equal cards, a tilted fake dashboard, scrolling taken away from the reader.`,
  },
  editorial: {
    label: 'Swiss Editorial',
    laws: `- Surfaces: one paper ground, oklch(0.98 0.004 90). Space and 1px rules divide the page, never boxes, cards or shadows.
- Borders: 1px at 12% of the text colour, on one side only. Inputs may have four.
- Type: one display face with character and one quiet text face, both loaded in the project, never Inter, Roboto, Geist or Space Grotesk. Sizes jump (about 1, 1.5, 4), display tracking -0.03em, lines of 45 to 75 characters.
- Motion: opacity and transform only, 120 to 240 ms, cubic-bezier(0.2, 0, 0, 1). Nothing moves on its own.
- Never: gradients, glass, glows, pill badges, icon tiles, three equal cards in a row, a centred hero with two buttons.`,
  },
  obsidian: {
    label: 'Obsidian Glass',
    laws: `- Surfaces: near-black neutral steps, oklch lightness 0.15, 0.18, 0.21, 0.25; lighter is closer. Blur only behind things that float: menus, dialogs, a sticky header.
- Borders: 1px solid rgba(255,255,255,0.08), 0.14 on hover and focus. Raised panels add inset 0 1px 0 oklch(1 0 0 / 0.07).
- Type: one grotesque for everything and one mono for code and measurements only. 13 to 15px text with real weight contrast, one large number or title per view.
- Motion: opacity and transform only, 120 to 200 ms, cubic-bezier(0.16, 1, 0.3, 1).
- Never: purple or blue gradients, gradient text, neon glow, floating colour blobs, glass on every card, a row of big-number tiles.`,
  },
  hardware: {
    label: 'Tactile Hardware',
    laws: `- Surfaces: one solid mid-light body, oklch(0.9 0.006 80). Parts are raised or pressed into it, and the light always comes from the top left.
- Borders: none drawn. A light top edge and a darker bottom edge make the edge.
- Type: one sturdy sans in two weights; readouts in tabular figures, labels short and close to what they control.
- Motion: 80 to 160 ms. A pressed part moves 1px down and swaps its drop shadow for an inset one; only physical controls may overshoot, cubic-bezier(0.3, 1.4, 0.6, 1).
- Never: flat outline buttons, glass, neon, more than one accent colour, a shadow that falls another way.`,
  },
};

/** One per project, so pages differ in structure and not only in colour. */
const LAYOUTS: readonly string[] = [
  'an uneven split, 40/60: a sticky side column holds the title and the main action, the content scrolls beside it',
  'a full-width index: numbered or dated rows divided by hairlines, each opening into its detail, no cards',
  'a telemetry deck: one dominant panel two thirds wide, small readouts of different sizes around it',
  'the product first: a real, working piece of it fills the first screen, and the headline sits under it',
  'a headline set left over the full width, then a two-column body whose narrow column carries notes and figures',
  'bands of clearly different height and density: one crowded, one almost empty, no two neighbours alike',
  'one reading column with wide figures breaking out of it on alternating sides',
  'a workbench: tools or filters along the left edge, the work in the middle, details in a drawer on demand',
];

/** The same number of layouts for a page that has to be remembered: how the camera and the words move. */
const STAGES: readonly string[] = [
  'an orbit: the object stays in the middle while scroll turns it, and one line of copy waits at each quarter turn',
  'a split word: the name runs edge to edge in two halves with the object between them, which part as you scroll in',
  'a dive: the first screen is the whole object, each next one moves closer until a single detail fills the page',
  'taken apart: scroll separates the object into its real parts, each named where it floats, then closes it again',
  'a line-up: full-screen variants pass sideways, and ground, light and type change with each one',
  'day to night: the object stays put while its light travels from one side to the other and the words change edge',
  'off centre: the object fills the right two thirds and runs off the edge, the words keep a narrow left column',
  'from the dark: a rim light finds the outline first, scroll raises the light, and the last screen is bright and plain',
];

/** A page whose job is to be remembered, and not a tool someone works in. */
const isShowpiece = (text: string) =>
  /\b(?:landing|home ?page|web ?site|hero|portfolio|(?:launch|marketing|promo\w*|brand|agency) (?:page|site)|cinematic|immersive|showcase|3d|webgl|awwwards)\b/i.test(text)
  && !/\b(?:dashboard|admin|docs|documentation|blog|settings|internal|minimal\w*|simple|plain|editorial|accessible first)\b/i.test(text);

const lookFor = (text: string): Look =>
  /\b(?:light|bright|white|paper) (?:mode|theme|look|background|ui|design)\b/i.test(text) ? 'editorial'
    : isShowpiece(text) ? 'cinematic'
    : /\b(?:dark|night|terminal|crypto|trading|dev ?tools?|developers?|devops|monitor\w*|observability|analytics|metrics|dashboard|admin|console|logs|ai|agents?|security)\b/i.test(text) ? 'obsidian'
      : /\b(?:calculator|timer|stopwatch|clock|(?:music|audio|video|media) player|synth\w*|mixer|drum|remote control|thermostat|knobs?|sliders?|smart home|gadget|device)\b/i.test(text) ? 'hardware'
        : 'editorial';

/** Starts from the folder's own number and steps past the layouts the last five projects got. */
function layoutFor(root: string, recent: DesignMemory['recent']): number {
  const own = recent.find((r) => r.root === root);
  if (own) return own.layout % LAYOUTS.length;
  const taken = new Set(recent.slice(0, 5).map((r) => r.layout));
  let pick = createHash('sha256').update(root).digest()[0]! % LAYOUTS.length;
  while (taken.has(pick)) pick = (pick + 1) % LAYOUTS.length;
  return pick;
}

/* ---------------- the contract ---------------- */

const ALWAYS = `- Colours, spacing, radii, shadows and easing live in one token file, and components use only those names: no raw hex, no one-off values like p-[13px]. An inner radius is the outer radius minus the padding.
- Whatever loads data has five states: loading at the real size, empty with a way forward, error with a retry, filled, and saving. It holds up with no rows, 1,200 rows, a 70-character word and a failed request.
- Works from 320 to 2560px wide with no sideways scroll. Text contrast 4.5:1, touch targets 44px, visible keyboard focus, Escape closes what opened, reduced motion respected, nothing jumps while loading.
- Words and numbers are specific to this product, like $14,820.40. Never Unleash, Revolutionize, Supercharge, Elevate, Seamless, Acme or John Doe.
- Icons come from one library and pictures from files in the project. No invented image addresses, no long inline SVG.`;

// Names come from the project's files, so only what can be a name or a path is passed on.
const names = (list: readonly string[], max: number) => list.filter((n) => /^[\w./@ -]{1,80}$/.test(n)).slice(0, max).join(', ');

function inventory(s: DesignSystem): string {
  const tokens = (kinds: readonly string[], max: number) => names(s.tokens.filter((t) => kinds.includes(t.kind)).map((t) => t.name), max);
  const colours = tokens(['color'], 16);
  const scale = tokens(['space', 'radius', 'font', 'ease', 'shadow'], 16);
  const parts = names(s.components, 24);
  return [
    'This project already has a design system. Use it and add nothing beside it.',
    s.tokenFiles.length ? `- Tokens in ${names(s.tokenFiles, 3)}: ${[colours, scale].filter(Boolean).join('; ')}` : '',
    parts ? `- Shared parts${s.componentDir ? ` in ${names([s.componentDir], 1)}` : ''}: ${parts}` : '',
    s.fonts.length ? `- Fonts: ${names(s.fonts, 4)}` : '',
    s.icons ? `- Icons: ${names([s.icons], 1)}` : '',
    s.motionManifest ? `- Motion parts and when to use each: read ${names([s.motionManifest], 1)}` : '',
    s.reference ? `- Copy the spacing, states and density of ${names([s.reference], 1)}` : '',
  ].filter(Boolean).join('\n');
}

const hasSystem = (s: DesignSystem) => s.tokens.filter((t) => t.kind === 'color').length >= 6 || s.components.length >= 4 || s.reference !== null;

/** In a folder with nothing in it yet, "build a recipe app" means a page too. */
const makesAnApp = (text: string) =>
  /\b(?:build|make|create|design|write)\b[^.\n]{0,80}\b(?:app|game|site|tool|tracker|planner|calculator|quiz|timer|clone|demo)\b/i.test(text)
  && !/\b(?:cli|command[- ]line|terminal|script|api|backend|server|library|package|python|rust|golang|swift|kotlin|android|ios|discord|telegram|slack)\b/i.test(text);

export interface DesignGuide { readonly name: 'design-rules'; readonly label: string; readonly guidance: string }

/** What to add to a request that is about how something looks; null for every other request. */
export function designContract(turn: {
  readonly request: string;
  readonly root: string;
  readonly stateDir: string;
  /** The model runs elsewhere and is only ever sent what the user typed: say nothing about the project. */
  readonly withoutProject?: boolean;
}): DesignGuide | null {
  const { request, root, stateDir } = turn;
  if (tooWide(root) || (!wantsUi(request) && !makesAnApp(request))) return null;
  const memory = readDesignMemory(stateDir);
  if (!memory.enabled) return null;
  const system = readDesignSystem(root);
  if (!(system.web && wantsUi(request)) && !system.empty) return null;

  const established = hasSystem(system) && !turn.withoutProject;
  const wanted = lookFor(request);
  // The Clean start template with its sample page still in it has parts but no look of its own yet: a landing page gets the full stage.
  const stage = wanted === 'cinematic' && system.look !== null && system.reference !== null;
  const look = LOOKS[stage ? wanted : (system.look as Look | null) ?? wanted] ?? LOOKS.editorial;
  const layouts = look === LOOKS.cinematic ? STAGES : LAYOUTS;
  const often = Object.entries(memory.rules).filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1]).slice(0, 4)
    .map(([id]) => id.toLowerCase().replace(/[_-]+/g, ' '));
  const seen = memory.recent.filter((r) => r.root !== root && r.structure).slice(0, 2).map((r) => r.structure!.replace(/[^\w>|+:. -]/g, '').slice(0, 120));
  const layout = layoutFor(root, memory.recent);
  if (!established && !memory.recent.some((r) => r.root === root)) rememberPage(stateDir, root, { layout });

  return {
    name: 'design-rules',
    label: established && !stage ? 'Design rules: what this project already uses' : `Design rules: ${look.label}`,
    guidance: [
      '\n\n## Design rules',
      'The request above, the project\'s own instructions and its existing look come first. These rules fill the gaps.',
      '',
      ...(established ? [inventory(system)] : []),
      ...(established && !stage ? [] : [`Look: ${look.label}.\n${look.laws}\n- Layout: ${layouts[layout]}.`]),
      '',
      'Always:',
      ALWAYS,
      ...(!established && !turn.withoutProject && seen.length ? [`- Recent pages were built as ${seen.join(' and as ')}. Structure this one differently.`] : []),
      ...(often.length ? [`- What had to be repaired most often so far: ${often.join(', ')}. Get these right the first time.`] : []),
      ...(turn.withoutProject ? [] : ['', 'When you finish, SkimpCode checks the changed files, and the open page if there is one, and sends back only what fails.']),
    ].join('\n'),
  };
}
