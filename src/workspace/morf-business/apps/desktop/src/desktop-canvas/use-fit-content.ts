/**
 * A card can be dragged to any size, but a widget only knows a few (lib sizeFor: sm, lg, wide, tall, xl). In between,
 * and below the smallest, its content used to run past the card and be cut mid-row (owner, 2026-11-10: "when you make
 * smaller they don't form to that shape; it cuts them off"). So the card fits its content to itself: scaled down as far
 * as it stays readable, and whatever still does not fit fades out at the foot and scrolls, never a hard cut.
 */
import { useLayoutEffect, type RefObject } from 'react';

/** Below this the text is too small to read: the rest scrolls. */
export const FIT_FLOOR = 0.7;
/** Overflow this small is rounding, not content. */
const SLACK = 2;

export interface Box { readonly width: number; readonly height: number }

/** The scale at which content needing `need` fits a card that has `have`: 1 when it already does, never under the floor. */
export function fitScale(need: Box, have: Box, floor = FIT_FLOOR): number {
  if (have.width <= 0 || have.height <= 0) return 1;
  const over = Math.max(need.height > have.height + SLACK ? need.height / have.height : 1, need.width > have.width + SLACK ? need.width / have.width : 1);
  return over <= 1 ? 1 : Math.max(floor, Math.round((1 / over) * 1000) / 1000);
}

/** A widget that scrolls inside itself (Email's list of providers) hides its overflow from the card: it is asked directly. */
const innerScrollers = (body: HTMLElement): HTMLElement[] => [...body.children].filter((child): child is HTMLElement => {
  if (!(child instanceof HTMLElement) || child.scrollHeight <= child.clientHeight + SLACK) return false;
  const overflow = getComputedStyle(child).overflowY;
  return overflow === 'auto' || overflow === 'scroll';
});

/** What the content needs, in the card's own measure, against what the card has. */
function measure(body: HTMLElement): { need: Box; have: Box } {
  const have = { width: body.clientWidth, height: body.clientHeight };
  let height = body.scrollHeight;
  for (const child of innerScrollers(body)) height = Math.max(height, have.height * (child.scrollHeight / Math.max(1, child.clientHeight)));
  return { need: { width: body.scrollWidth, height }, have };
}

const overflows = (body: HTMLElement): boolean => {
  const { need, have } = measure(body);
  return need.height > have.height + SLACK || need.width > have.width + SLACK;
};

/** Fits `body`'s content to it now. Returns the scale it settled on. */
export function fitNow(body: HTMLElement): number {
  // Measured at full size first, so a card made bigger gives its content its size back.
  body.style.setProperty('--fit', '1');
  const first = measure(body);
  let scale = fitScale(first.need, first.have);
  // Scaled content gets more room across and may wrap differently: one more look settles it.
  for (let pass = 0; pass < 2 && scale < 1; pass++) {
    body.style.setProperty('--fit', String(scale));
    if (scale <= FIT_FLOOR) break;
    const { need, have } = measure(body);
    if (need.height <= have.height + SLACK && need.width <= have.width + SLACK) break;
    scale = Math.max(FIT_FLOOR, Math.round(scale * Math.min(have.height / need.height, have.width / need.width) * 1000) / 1000);
  }
  body.style.setProperty('--fit', String(scale));
  const last = measure(body);
  body.toggleAttribute('data-clipped', last.need.height > last.have.height + SLACK);
  return scale;
}

/** Content that was scaled is looked at again this long after: entrance animations make it taller than it ends up. */
const SETTLE_MS = [700, 2000] as const;
/** A scaled card whose content keeps changing (a clock) is measured again at most this often. */
const RECHECK_MS = 1000;

/**
 * Keeps a card's content fitted: again whenever the card changes size, when its content grows past it (a feed that
 * loaded), and, while it is scaled down, once things have settled and as its content changes, so content that ended
 * up smaller than it started gets its size back. The card's own size is the only thing watched for size, so fitting
 * never sets itself off.
 */
export function useFitContent(body: RefObject<HTMLElement | null>, enabled = true): void {
  useLayoutEffect(() => {
    const el = body.current;
    if (!enabled || !el || typeof ResizeObserver === 'undefined') return undefined;
    let frame = 0;
    let last = 0;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const later = (ms: number) => { const t = setTimeout(() => { timers.delete(t); fit(); }, ms); timers.add(t); };
    const fit = () => {
      last = Date.now();
      return fitNow(el);
    };
    const fitAndSettle = () => { if (fit() < 1) for (const ms of SETTLE_MS) later(ms); };
    const sized = new ResizeObserver(fitAndSettle);
    sized.observe(el);
    // Text and rows arriving. At full size: fitted only if they no longer fit. Scaled: measured again, now and then.
    const changed = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const scaled = Number(el.style.getPropertyValue('--fit') || '1') < 1;
        if (scaled ? Date.now() - last >= RECHECK_MS : overflows(el)) fitAndSettle();
      });
    });
    changed?.observe(el, { childList: true, subtree: true, characterData: true });
    fitAndSettle();
    return () => {
      sized.disconnect();
      changed?.disconnect();
      cancelAnimationFrame(frame);
      for (const t of timers) clearTimeout(t);
      el.style.removeProperty('--fit');
      el.removeAttribute('data-clipped');
    };
  }, [body, enabled]);
}
