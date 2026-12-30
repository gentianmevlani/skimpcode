export type MarkKind = 'point' | 'circle' | 'highlight';
type Target = { selector?: string; x?: number; y?: number; width?: number; height?: number };

/** Run in the target view's isolated world. Never intercept clicks or change page layout. */
export function indicatorScript(kind: MarkKind, target: Target, url: string) {
  return `(() => {
    if (location.href !== ${JSON.stringify(url)}) return false;
    const kind = ${JSON.stringify(kind)}, t = ${JSON.stringify(target)};
    let rect = t;
    if (t.width === undefined) {
      let node;
      try { node = t.selector ? document.querySelector(t.selector) : document.elementFromPoint(t.x, t.y); }
      catch { return false; }
      if (!node || !node.getClientRects().length) return false;
      rect = node.getBoundingClientRect();
    }
    const x = Math.max(0, rect.x), y = Math.max(0, rect.y);
    const w = Math.min(innerWidth, rect.x + rect.width) - x;
    const h = Math.min(innerHeight, rect.y + rect.height) - y;
    if (!(w > 0 && h > 0)) return false;
    globalThis.__pilotRemoveIndicator?.();
    const host = document.createElement('div');
    host.inert = true;
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483647!important';
    const shadow = host.attachShadow({mode:'closed'});
    const shape = (left, top, width, height, css) => {
      const node = document.createElement('div');
      node.style.cssText = 'position:absolute;pointer-events:none;box-sizing:border-box;left:'+left+'px;top:'+top+'px;width:'+width+'px;height:'+height+'px;'+css;
      shadow.append(node);
    };
    if (kind !== 'point') {
      const dx = kind === 'circle' ? w * .13 + 5 : 4;
      const dy = kind === 'circle' ? h * .13 + 5 : 4;
      shape(x-dx,y-dy,w+dx*2,h+dy*2,'border:2px solid #18cfee;box-shadow:0 0 0 1px #00384e77;' +
        (kind === 'circle' ? 'border-radius:50%' : 'border-radius:6px;background:#22d3ee38'));
    }
    const arrow = 'clip-path:polygon(0 0,100% 57%,58% 60%,82% 92%,62% 100%,38% 67%,8% 93%)';
    const left = Math.min(innerWidth-22, x+w/2), top = Math.min(innerHeight-27, y+h/2);
    shape(left,top,22,27,'background:#082632;'+arrow);
    shape(left+2,top+3,16,21,'background:#39e0ff;'+arrow);
    const remove = () => {
      host.remove();
      clearTimeout(timer);
      removeEventListener('scroll', remove, true);
      removeEventListener('resize', remove);
      delete globalThis.__pilotRemoveIndicator;
    };
    const timer = setTimeout(remove, kind === 'point' ? 1400 : 5000);
    globalThis.__pilotRemoveIndicator = remove;
    addEventListener('scroll', remove, true);
    addEventListener('resize', remove);
    document.documentElement.append(host);
    return true;
  })()`;
}
