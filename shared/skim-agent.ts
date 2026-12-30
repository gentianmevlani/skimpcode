/**
 * The agent on a public profile: headgear, an outfit, its eye color and what it stands in front of. Any headgear goes with
 * any outfit. The pictures are packages/skimpcode-cloud/agent-head-<id>.webp and agent-outfit-<id>.webp, 576 by 900, cut
 * at the hips. All share one canvas, so they line up as they are, with the eyes in the same place in every one.
 */
import { z } from 'zod';

export const EYES = '#35d6f4';
/** Each is a head and an outfit that go together. `tone` is the outfit's own color, for the page around it. */
export const looks = {
  'cyber-ronin': { name: 'Cyber-Ronin', tone: '#12879f' },
  'void-warlock': { name: 'Void Warlock', tone: '#5b4f86' },
  'chrome-moto': { name: 'Chrome Moto', tone: '#5f6b7c' },
  'orbital-eva': { name: 'Orbital EVA', tone: '#c9581a' },
  'dragon-sukajan': { name: 'Dragon Sukajan', tone: '#b8303f' },
  'mecha-samurai': { name: 'Mecha Samurai', tone: '#12879f' },
  'arctic-expedition': { name: 'Arctic Expedition', tone: '#c9581a' },
  'dark-paladin': { name: 'Dark Paladin', tone: '#4f6480' },
  'underground-dj': { name: 'Underground DJ', tone: '#1f7d92' },
  'apex-motogp': { name: 'Apex MotoGP', tone: '#c92f2b' },
  'cyber-kitsune': { name: 'Cyber-Kitsune', tone: '#12879f' },
  'street-varsity': { name: 'Street-Luxe Varsity', tone: '#8a6a2c' },
  'astral-valkyrie': { name: 'Astral Valkyrie', tone: '#3b4a90' },
  'y2k-chrome-idol': { name: 'Y2K Chrome Idol', tone: '#7562c4' },
  'crimson-phantom': { name: 'Crimson Phantom', tone: '#962445' },
  'lunar-mecha': { name: 'Lunar Mecha Pilot', tone: '#12879f' },
  'void-gothic-witch': { name: 'Void Gothic Witch', tone: '#5b4f86' },
  'tokyo-drift': { name: 'Tokyo Drift Racer', tone: '#c92f2b' },
  'luxe-apres-ski': { name: 'Luxe Apres-Ski', tone: '#7562c4' },
  'neon-cyber-hacker': { name: 'Neon Cyber Hacker', tone: '#12879f' },
} as const;
export type LookId = keyof typeof looks;
export type AgentPart = 'head' | 'outfit';
const ids = Object.keys(looks) as [LookId, ...LookId[]];
export const agentArt = (part: AgentPart, id: LookId) => `/agent-${part}-${id}.webp`;

const hex = z.string().regex(/^#[0-9a-f]{6}$/);
export const agentSchema = z.object({ head: z.enum(ids), outfit: z.enum(ids), eyes: hex, backdrop: hex }).strict();
export type SkimAgent = z.infer<typeof agentSchema>;
export const defaultAgent: SkimAgent = Object.freeze({ head: 'cyber-ronin', outfit: 'cyber-ronin', eyes: EYES, backdrop: '#bfe3f2' });

export const eyeColors = [EYES, '#4d8dff', '#8f6bff', '#ff6fc8', '#ff4d5e', '#ff9a3d', '#ffd84d', '#5fe07a', '#ffffff'] as const;
export const backdrops = ['#bfe3f2', '#ffd9c7', '#ffeaa7', '#cdeccd', '#dcd3ff', '#ffd0e0', '#e6e8ec', '#1d2433', '#14432f', '#4a1f3d'] as const;

/** Other headgear and another outfit than now, in other colors. */
export function shuffleAgent(now: SkimAgent): SkimAgent {
  const pick = <T>(list: readonly T[]) => list[Math.floor(Math.random() * list.length)]!;
  return { head: pick(ids.filter(id => id !== now.head)), outfit: pick(ids.filter(id => id !== now.outfit)), eyes: pick(eyeColors), backdrop: pick(backdrops) };
}

const eyes = (color: string) => [120, 169].map(x => `<ellipse cx="${x}" cy="130" rx="25" ry="19" fill="${color}"/>`).join('');

/** The agent as one <svg>. `at` turns a picture's path into its address, and `view` is the part of the 288 by 450 canvas to show. A picture only: whoever shows it says what it is. */
export function skimAgent(agent: SkimAgent, at = (path: string) => path, view = '0 0 288 450'): string {
  return `<svg class="skim" viewBox="${view}" preserveAspectRatio="xMidYMax meet" aria-hidden="true"><g class="skim-body" style="isolation:isolate">`
    + (['outfit', 'head'] as const).map(part => `<image href="${at(agentArt(part, agent[part]))}" width="288" height="450"/>`).join('')
    // Only the hue changes: the glow takes it, and metal or dark cloth around it has none to change.
    + (agent.eyes === EYES ? '' : `<g style="mix-blend-mode:hue;filter:blur(2px)">${eyes(agent.eyes)}</g>`)
    + `<g class="skim-lids" opacity="0" style="filter:blur(3px)">${eyes('#131b28')}</g></g></svg>`;
}

const channels = (color: string) => [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
const mix = (a: string, b: string, part: number) => '#' + channels(a).map((v, i) => Math.round(v * (1 - part) + channels(b)[i]! * part).toString(16).padStart(2, '0')).join('');
const light = (color: string) => channels(color).map(v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i]!, 0);
const contrast = (a: string, b: string) => { const [low, high] = [light(a), light(b)].sort((x, y) => x - y) as [number, number]; return (high + .05) / (low + .05); };

/** The colors of the page around an agent, from what it stands in front of and what it wears. Text always reads. */
export function agentColors({ outfit, eyes, backdrop }: SkimAgent) {
  const dark = light(backdrop) < .18;
  const page = dark ? mix(backdrop, '#07080b', .55) : mix(backdrop, '#ffffff', .78);
  const text = dark ? '#f5f6f8' : mix(backdrop, '#0c0e13', .9);
  return {
    page, text, stage: backdrop,
    muted: mix(text, page, .24), line: mix(page, text, .16), quiet: mix(page, text, .07),
    accent: [looks[outfit].tone, eyes].find(color => contrast(color, page) >= 3) ?? text,
  };
}
