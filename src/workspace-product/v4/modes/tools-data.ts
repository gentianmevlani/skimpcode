/// <reference types="vite/client" />
/**
 * What Home › Tools shows. Every showcase component is SkimpCode's own work, in one HTML file that is both what runs on
 * the page and what is copied. `like` names the site to browse for more of the same kind.
 */
import { mix, type Look } from './look';
import type { InspirationId } from '../../../../shared/feeds/inspiration-sites';

/** Something to copy: it runs from `src`, with the three settings Remix changes. */
export interface Piece { readonly id: string; readonly name: string; readonly kind: string; readonly like: InspirationId; readonly group: ComponentGroup; readonly code: string; readonly src: string }
export interface Remix extends Look { readonly speed: number; readonly size: number }

/** What a component is for, in the order the page offers them. */
export const COMPONENT_GROUPS = ['Text', 'Inputs', 'Cards', 'Navigation', 'Data', 'Backgrounds'] as const;
export type ComponentGroup = (typeof COMPONENT_GROUPS)[number];

const LIST: readonly (readonly [id: string, name: string, kind: string, like: InspirationId, group: ComponentGroup])[] = [
];
const code = import.meta.glob<string>('./showcase/*.html', { eager: true, query: '?raw', import: 'default' });
// A file of its own, never a data: address, which the app's content policy keeps out of frames.
const src = import.meta.glob<string>('./showcase/*.html', { eager: true, query: '?url&no-inline', import: 'default' });

/** The part that listens to Remix's sliders is for this page only, and is left out of what people copy. */
const own = (file: string) => file.replace(/<script data-preview>[\s\S]*?<\/script>\n/, '');

export const COMPONENTS: readonly Piece[] = LIST.map(([id, name, kind, like, group]) => ({ id, name, kind, like, group, code: own(code[`./showcase/${id}.html`]!), src: src[`./showcase/${id}.html`]! }));

const SETTINGS = /:root \{ --color: (#[0-9a-f]{6}); --speed: ([\d.]+); --size: ([\d.]+); --ground: (#[0-9a-f]{6}); --ink: (#[0-9a-f]{6}); \}/;
/** Its own settings in the theme's colors, so it is seen, saved and copied the same. Silk fills its frame, so it is kept quiet enough for a headline. */
export const remixOf = (piece: Piece, look: Look): Remix => { const [, , speed, size] = SETTINGS.exec(piece.code)!; return { ...look, color: piece.id === 'silk' ? mix(look.color, look.ground, 0.55) : look.color, speed: Number(speed), size: Number(size) }; };
export const remixed = (code: string, { color, speed, size, ground, ink }: Remix): string => code.replace(SETTINGS, `:root { --color: ${color}; --speed: ${speed}; --size: ${size}; --ground: ${ground}; --ink: ${ink}; }`);

export interface Tool { readonly id: string; readonly name: string; readonly url: string; readonly why: string; /** Something the agent can install or set up in a project. */ readonly add?: true }

export const TOOL_GROUPS: readonly { readonly title: string; readonly tools: readonly Tool[] }[] = [
  { title: 'Build the interface', tools: [
    { id: 'shadcn', name: 'shadcn/ui', url: 'https://ui.shadcn.com', why: 'Accessible React components copied into your project, so you own the code.', add: true },
    { id: 'tailwind', name: 'Tailwind CSS', url: 'https://tailwindcss.com', why: 'Style in the markup with one shared scale for space, type and color.', add: true },
    { id: 'lucide', name: 'Lucide', url: 'https://lucide.dev', why: 'One consistent icon set that ships only the icons you use.', add: true },
    { id: 'svgl', name: 'SVGL', url: 'https://svgl.app', why: 'Clean SVG logos of the brands you integrate with.' },
  ] },
  { title: 'Choose a look', tools: [
    { id: 'mobbin', name: 'Mobbin', url: 'https://mobbin.com', why: 'See how shipped apps solve the screen you are stuck on.' },
    { id: 'realtime-colors', name: 'Realtime Colors', url: 'https://realtimecolors.com', why: 'Try a palette and fonts on a real page before you commit.' },
    { id: 'oklch', name: 'OKLCH picker', url: 'https://oklch.com', why: 'Pick colors whose steps look even to the eye.' },
    { id: 'fontshare', name: 'Fontshare', url: 'https://www.fontshare.com', why: 'Good free typefaces beyond the usual five.' },
  ] },
  { title: 'Make it move', tools: [
    { id: 'motion', name: 'Motion', url: 'https://motion.dev', why: 'Springs, gestures and layout animation for React and plain JavaScript.', add: true },
    { id: 'gsap', name: 'GSAP', url: 'https://gsap.com', why: 'Timelines and scroll scenes with exact control.', add: true },
    { id: 'three', name: 'three.js', url: 'https://threejs.org', why: '3D in the browser, with an example for almost everything.', add: true },
    { id: 'paper-shaders', name: 'Paper Shaders', url: 'https://shaders.paper.design', why: 'Ready-made shaders you tune with sliders and drop in.', add: true },
  ] },
  { title: 'Data and sign-in', tools: [
    { id: 'supabase', name: 'Supabase', url: 'https://supabase.com', why: 'Postgres with sign-in, storage and live updates in one place.', add: true },
    { id: 'drizzle', name: 'Drizzle', url: 'https://orm.drizzle.team', why: 'Typed SQL that still reads like SQL.', add: true },
    { id: 'better-auth', name: 'Better Auth', url: 'https://better-auth.com', why: 'Sign-in for TypeScript apps, kept in your own database.', add: true },
    { id: 'zod', name: 'Zod', url: 'https://zod.dev', why: 'Check what comes in from forms and APIs, and get the types for free.', add: true },
  ] },
  { title: 'Prove it works', tools: [
    { id: 'playwright', name: 'Playwright', url: 'https://playwright.dev', why: 'Tests that click through your app in real browsers.', add: true },
    { id: 'vitest', name: 'Vitest', url: 'https://vitest.dev', why: 'Fast unit tests that share your Vite setup.', add: true },
    { id: 'react-scan', name: 'React Scan', url: 'https://react-scan.com', why: 'Highlights the components that render too often.', add: true },
    { id: 'pagespeed', name: 'PageSpeed Insights', url: 'https://pagespeed.web.dev', why: 'What slows a public page down, in order.' },
  ] },
  { title: 'Ship and learn', tools: [
    { id: 'sentry', name: 'Sentry', url: 'https://sentry.io', why: 'Errors with the line, the release and what led up to them.', add: true },
    { id: 'posthog', name: 'PostHog', url: 'https://posthog.com', why: 'Where people drop off, with session replays to see why.', add: true },
    { id: 'resend', name: 'Resend', url: 'https://resend.com', why: 'Send email from code, with templates written in React.', add: true },
    { id: 'context7', name: 'Context7', url: 'https://context7.com', why: 'Gives your agent current library docs, so it stops guessing old APIs.', add: true },
  ] },
];
