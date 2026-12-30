/** Home › Tools takes its three colors from the theme: the ground pieces stand on, the ink, and the one lead color. */
import { useMemo, useSyncExternalStore } from 'react';
import { themeFor, type ThemeId } from '../themes';

/** Six-digit hex each, because the shaders and Remix's color box read nothing else. */
export interface Look { readonly color: string; readonly ground: string; readonly ink: string }

/** Where a theme's accent cannot be told from its ink (Carbon, Classic, Onyx, Mist) or its error red (Tide), its second color or silver leads. */
const LEAD: Partial<Record<ThemeId, string>> = { pitch: '#7fa3bc', classic: '#b9b5af', onyx: '#dcc18d', alabaster: '#5b757b', slate: '#4f9fc6' };
export const lookOf = (id: ThemeId): Look => { const t = themeFor(id); return { color: (LEAD[t.id] ?? t.accent).toLowerCase(), ground: t.canvas.toLowerCase(), ink: t.text.toLowerCase() }; };

const shell = () => document.querySelector<HTMLElement>('.v4[data-theme]');
export const themeNow = () => (shell()?.dataset.theme ?? 'blueprint') as ThemeId;
const watch = (changed: () => void) => {
  const at = shell(), seen = new MutationObserver(changed);
  if (at) seen.observe(at, { attributes: true, attributeFilter: ['data-theme'] });
  return () => seen.disconnect();
};
export function useLook(): Look { const id = useSyncExternalStore(watch, themeNow); return useMemo(() => lookOf(id), [id]); }

export const mix = (a: string, b: string, part: number) => `#${[1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * part + parseInt(b.slice(i, i + 2), 16) * (1 - part)).toString(16).padStart(2, '0')).join('')}`;
