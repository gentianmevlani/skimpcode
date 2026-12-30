/**
 * One tooltip for the whole desktop. Every `title`, and every icon-only control's `aria-label`, shows as the
 * same quiet plate on hover (after a beat) or on keyboard focus, instead of the OS's slow yellow bubble.
 * Moving between controls while a tip is up shows the next one at once, like a native toolbar.
 *
 * The tip lives in the top layer (popover), so it also shows over modal dialogs. A `title` is moved to
 * `data-tip` the first time it is used; an element whose only name was that title gets it as `aria-label`,
 * and the shown tip is linked with `aria-describedby`. `data-tip-off` on an element or an ancestor opts out.
 * A trailing "(⌘K)" or "(Ctrl+`)" in the text is drawn as a key.
 */
const DELAY_MS = 450;
const WARM_MS = 700;
const ID = 'app-tip';
const CONTROL = 'button, a[href], summary, [role="button"], [role="tab"], [role="menuitem"]';
const KEY = /\s*\(((?:⌘|⌃|⌥|⇧|Ctrl|Cmd|Shift|Alt|Option|Esc|Tab)[^()]{0,14})\)\s*$/;

const iconOnly = (el: Element) => el.matches(CONTROL) && !el.textContent?.trim() && !!el.getAttribute('aria-label');

/** The nearest element that has something to say, or null when an ancestor opts out. */
export function tipTarget(node: EventTarget | null, stop: Element): HTMLElement | null {
  if (node instanceof Element && node.closest('[data-tip-off]')) return null;
  for (let el = node instanceof Element ? node : null; el && el !== stop; el = el.parentElement) {
    if (!(el instanceof HTMLElement) && !(el instanceof SVGElement)) continue;
    if (el.hasAttribute('title') || (el as HTMLElement).dataset?.tip || iconOnly(el)) return el as HTMLElement;
  }
  return null;
}

/** The words to show, adopting a native title on first use so only one tooltip ever appears. */
export function tipText(el: HTMLElement): string | null {
  const title = el.getAttribute('title');
  if (title !== null) {
    el.removeAttribute('title');
    if (title.trim()) {
      el.dataset.tip = title;
      if (!el.hasAttribute('aria-label') && !el.hasAttribute('aria-labelledby') && !el.textContent?.trim()) el.setAttribute('aria-label', title);
    }
  }
  return el.dataset.tip?.trim() || (iconOnly(el) ? el.getAttribute('aria-label') : null);
}

export function splitShortcut(text: string): { text: string; key: string | null } {
  const m = KEY.exec(text);
  return m ? { text: text.slice(0, m.index), key: m[1]!.trim() } : { text, key: null };
}

export function installTooltips(doc: Document = document): void {
  if (doc.getElementById(ID)) return;
  const tip = doc.createElement('div');
  tip.id = ID;
  tip.className = 'app-tip';
  tip.setAttribute('role', 'tooltip');
  tip.popover = 'manual';
  const body = doc.createElement('span');
  body.className = 'app-tip__body';
  tip.append(body);
  doc.body.append(tip);

  let target: HTMLElement | null = null;
  let pending: HTMLElement | null = null;
  let timer = 0;
  let warmUntil = 0;
  let pressed: HTMLElement | null = null;

  const place = () => {
    if (!target) return;
    const r = target.getBoundingClientRect();
    const t = tip.getBoundingClientRect();
    const gap = 8;
    const below = r.top - t.height - gap < 6;
    const top = below ? r.bottom + gap : r.top - t.height - gap;
    const left = Math.min(Math.max(6, r.left + r.width / 2 - t.width / 2), doc.documentElement.clientWidth - t.width - 6);
    tip.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
    tip.dataset.side = below ? 'bottom' : 'top';
  };

  let warm = false;
  const show = (el: HTMLElement) => {
    pending = null;
    if (!el.isConnected) return;
    const text = tipText(el);
    if (!text) return;
    const { text: words, key } = splitShortcut(text);
    body.replaceChildren(doc.createTextNode(words));
    if (key) {
      const kbd = doc.createElement('kbd');
      kbd.textContent = key;
      body.append(kbd);
    }
    target = el;
    if (!el.hasAttribute('aria-describedby') && el.getAttribute('aria-label') !== text) el.setAttribute('aria-describedby', ID);
    // A tip that follows another while the pointer sweeps a toolbar appears without its entrance.
    tip.toggleAttribute('data-warm', warm);
    if (!tip.matches(':popover-open')) tip.showPopover();
    place();
  };

  const hide = () => {
    window.clearTimeout(timer);
    pending = null;
    if (!target) return;
    if (target.getAttribute('aria-describedby') === ID) target.removeAttribute('aria-describedby');
    target = null;
    warmUntil = Date.now() + WARM_MS;
    if (tip.matches(':popover-open')) tip.hidePopover();
  };

  const queue = (el: HTMLElement, delay: number) => {
    if (el === target || el === pending) return;
    warm = target !== null || Date.now() < warmUntil;
    hide();
    pending = el;
    timer = window.setTimeout(() => show(el), warm ? 0 : delay);
  };

  doc.addEventListener('pointerover', (e) => {
    const el = tipTarget(e.target, doc.body);
    if (el && el === pressed) return;
    pressed = null;
    if (el) queue(el, DELAY_MS);
    else if (target || pending) hide();
  }, true);
  doc.addEventListener('pointerout', (e) => { if (!e.relatedTarget) hide(); }, true);
  doc.addEventListener('pointerdown', (e) => { pressed = tipTarget(e.target, doc.body); hide(); warmUntil = 0; }, true);
  // A dialog that closes gives its focus back; only someone moving through the controls is asking about them.
  let moving = false;
  doc.addEventListener('focusin', (e) => {
    const el = tipTarget(e.target, doc.body);
    if (moving && el && el.matches(':focus-visible')) queue(el, 0);
  });
  doc.addEventListener('focusout', () => { if (target && !target.matches(':hover')) hide(); });
  doc.addEventListener('keydown', (e) => { moving = e.key === 'Tab' || e.key.startsWith('Arrow'); if (e.key === 'Escape' && target) hide(); }, true);
  doc.addEventListener('scroll', hide, true);
  window.addEventListener('blur', hide);
  window.addEventListener('resize', hide);
}
