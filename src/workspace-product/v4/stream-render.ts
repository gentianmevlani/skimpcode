import { startTransition, useCallback, useEffect, useRef, useState } from 'react';
import type { WorkspaceSnapshot } from '../workspaceClient';

const same = (a: object, b: object, but: readonly string[]): boolean => {
  const keys = Object.keys(b);
  return keys.length === Object.keys(a).length
    && keys.every((k) => but.includes(k) || Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
};

const sameList = <T extends object>(a: readonly T[], b: readonly T[], alike: (x: T, y: T) => boolean): boolean =>
  a === b || (a.length === b.length && a.every((x, i) => x === b[i] || alike(x, b[i]!)));

/** Only the words of a reply are new. Agents add those many times a second, and most of the screen shows none of them. */
export function sameButWords(a: WorkspaceSnapshot, b: WorkspaceSnapshot): boolean {
  return a === b || (same(a, b, ['conversations', 'lastSeq'])
    && sameList(a.conversations, b.conversations, (x, y) => same(x, y, ['turns', 'updatedAt'])
      && sameList(x.turns, y.turns, (t, u) => same(t, u, ['assistantText']))));
}

/** One function for the life of the component that always runs the newest version of `fn`. */
export function useLatest<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const now = useRef(fn);
  now.current = fn;
  return useCallback((...args: A) => now.current(...args), []);
}

/** How many messages a chat opens with: more than a tall window shows. */
export const RECENT = 6;

/** The first message to draw. A long chat opens on its latest ones at once; the older ones follow without holding anything up. */
export function useRecentFirst(id: string, count: number): number {
  const [whole, setWhole] = useState<string | null>(null);
  const all = whole === id || count <= RECENT;
  useEffect(() => { if (whole !== id) startTransition(() => setWhole(id)); }, [whole, id]);
  return all ? 0 : count - RECENT;
}
