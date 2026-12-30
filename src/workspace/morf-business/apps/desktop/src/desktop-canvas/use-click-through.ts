import { useEffect, useRef } from 'react';
import type { CanvasBridge } from '../../shared/desktop-canvas';

/** Every interactive element the canvas draws carries this; the window takes the mouse only while one is under it. */
export const CANVAS_HIT_ATTR = 'data-canvas-hit';

const HIT_SELECTOR = `[${CANVAS_HIT_ATTR}], [role="dialog"]`;

const isHit = (node: EventTarget | null): boolean => node instanceof Element && node.closest(HIT_SELECTOR) !== null;

/**
 * Click-through for the see-through canvas window: the pointer over a hit element makes the window interactive, the bare
 * desktop lets clicks fall through. A focused field inside a hit element keeps the window interactive (typing must not
 * lose its keyboard), and losing window focus always lets go. A mouseout with no target says nothing: Chromium fires one
 * the moment the window starts taking the mouse, and letting go on it would drop the mouse before any click lands.
 */
export function useClickThrough(bridge: CanvasBridge, root: HTMLElement | null, suspended = false): void {
  const release = useRef<() => void>(() => undefined);
  // While suspended (widgets hidden) nothing is under the pointer: let go of the mouse until it moves again.
  useEffect(() => { if (suspended) release.current(); }, [suspended]);
  useEffect(() => {
    if (!root) return;
    let sent: boolean | null = null;
    let pointerOver = false;
    let focusHeld = false;
    // A press that began on a hit element keeps the window interactive until it ends. Activating Morf blurs/refocuses the
    // window and main's pointer poll lands mid-press; either let go between pointerdown and pointerup, so the press was
    // eaten and the click never fired, only the second click worked (real app, 2026-11-17).
    let pressed = false;
    let pressEnd: ReturnType<typeof setTimeout> | undefined;
    const sync = () => {
      const want = pointerOver || focusHeld || pressed;
      if (want !== sent) { sent = want; bridge.interactive(want); }
    };
    const move = (event: MouseEvent) => {
      pointerOver = isHit(event.target);
      sync();
    };
    const focusIn = (event: FocusEvent) => {
      focusHeld = isHit(event.target);
      sync();
    };
    const focusOut = (event: FocusEvent) => {
      focusHeld = isHit(event.relatedTarget);
      sync();
    };
    const down = (event: Event) => {
      if (!isHit(event.target)) return;
      clearTimeout(pressEnd);
      pressed = true;
      pointerOver = true;
      sync();
    };
    const up = () => {
      if (!pressed) return;
      // Let the click that follows pointerup land before the hold can drop.
      clearTimeout(pressEnd);
      pressEnd = setTimeout(() => { pressed = false; sync(); }, 0);
    };
    const away = () => {
      pointerOver = false;
      focusHeld = false;
      sync();
    };
    release.current = () => { pointerOver = false; sync(); };
    // While Morf is not the active app macOS sends this page no mouse moves at all, so main polls the pointer and says
    // where it is: a card under it takes the click, as when the page sees the move itself.
    const offPointer = bridge.onPointer?.(({ x, y }) => {
      pointerOver = isHit(document.elementFromPoint(x, y));
      sync();
    });
    window.addEventListener('mousemove', move);
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    window.addEventListener('blur', away);
    root.addEventListener('focusin', focusIn);
    root.addEventListener('focusout', focusOut);
    return () => {
      release.current = () => undefined;
      offPointer?.();
      clearTimeout(pressEnd);
      window.removeEventListener('mousemove', move);
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
      window.removeEventListener('blur', away);
      root.removeEventListener('focusin', focusIn);
      root.removeEventListener('focusout', focusOut);
    };
  }, [bridge, root]);
}
