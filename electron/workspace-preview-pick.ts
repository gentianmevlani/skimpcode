import type { PreviewPickedElement } from '../src/workspace/morf/apps/desktop/shared/preview-objects.js';

export const CANCEL_PICK = 'window.__jargonautPick?.(); true';

/** Runs inside the selected loopback preview and returns data about one deliberate click. */
export const PICK_ELEMENT = String.raw`(() => new Promise(resolve => {
  window.__jargonautPick?.();
  const outline = document.createElement('div');
  outline.style.cssText = 'display:none;position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #4f7cff;border-radius:3px;background:#4f7cff22;box-sizing:border-box';
  document.documentElement.append(outline);
  const rect = el => {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  };
  const move = event => {
    if (!(event.target instanceof Element)) return;
    const r = rect(event.target);
    Object.assign(outline.style, { display: 'block', left: r.x + 'px', top: r.y + 'px', width: r.width + 'px', height: r.height + 'px' });
  };
  const selector = element => {
    const parts = [];
    for (let el = element; el && parts.length < 8; el = el.parentElement) {
      if (el.id) { parts.unshift('#' + CSS.escape(el.id)); break; }
      const peers = Array.from(el.parentElement?.children || []).filter(item => item.localName === el.localName);
      parts.unshift(el.localName + (peers.length > 1 ? ':nth-of-type(' + (peers.indexOf(el) + 1) + ')' : ''));
    }
    return parts.join(' > ');
  };
  const swallow = event => { event.preventDefault(); event.stopImmediatePropagation(); };
  const click = event => {
    swallow(event);
    if (!event.isTrusted || !(event.target instanceof Element)) return;
    const el = event.target;
    const hint = el.getAttribute('data-ws-target') || el.getAttribute('data-isl-object-id') || el.getAttribute('data-testid') || el.id || null;
    const text = el.matches('input, textarea, [contenteditable], script, style') ? '' : (el.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 300);
    const escape = value => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const attrs = ['id', 'class', 'data-testid'].filter(key => el.hasAttribute(key))
      .map(key => ' ' + key + '="' + escape(el.getAttribute(key).slice(0, 120)) + '"').join('');
    const html = '<' + el.localName + attrs + '>' + escape(text) + '</' + el.localName + '>';
    finish({ tag: el.localName, selector: selector(el), text, html, hint, box: rect(el) });
  };
  const key = event => { if (event.key === 'Escape') { swallow(event); finish(null); } };
  const finish = value => {
    clearTimeout(timer);
    document.removeEventListener('pointermove', move, true);
    document.removeEventListener('click', click, true);
    document.removeEventListener('keydown', key, true);
    outline.remove();
    delete window.__jargonautPick;
    resolve(value);
  };
  const timer = setTimeout(() => finish(null), 60000);
  document.addEventListener('pointermove', move, true);
  document.addEventListener('click', click, true);
  document.addEventListener('keydown', key, true);
  window.__jargonautPick = () => finish(null);
}))()`;

export function parsePreviewPick(value: unknown, url: string): PreviewPickedElement | null {
  if (!value || typeof value !== 'object') return null;
  const item = value as Partial<PreviewPickedElement>;
  if (typeof item.tag !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(item.tag) || typeof item.selector !== 'string' || !item.selector || !item.box) return null;
  const { x, y, width, height } = item.box;
  if (![x, y, width, height].every(value => typeof value === 'number' && Number.isFinite(value))) return null;
  const page = new URL(url);
  page.search = '';
  page.hash = '';
  return {
    url: page.href, tag: item.tag, selector: item.selector.slice(0, 400),
    text: typeof item.text === 'string' ? item.text.slice(0, 300) : '',
    html: typeof item.html === 'string' ? item.html.slice(0, 1_200) : '',
    hint: typeof item.hint === 'string' ? item.hint.slice(0, 160) : null,
    box: { x, y, width, height },
  };
}
