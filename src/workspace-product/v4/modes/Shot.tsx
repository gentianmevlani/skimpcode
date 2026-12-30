/** A real picture of a page, taken out of sight by main and kept for two weeks. Asked for when it scrolls near. */
import { useEffect, useRef, useState } from 'react';
import { islxDesktop } from '../desktop';

const had = new Map<string, string | null>();

export function Shot({ url, name, still }: { readonly url: string; readonly name: string; /** A picture that came with the app. */ readonly still?: string }) {
  const box = useRef<HTMLSpanElement>(null);
  const [taken, setSrc] = useState(had.get(url));
  const src = still ?? taken;
  useEffect(() => {
    setSrc(had.get(url));
    const desktop = islxDesktop()?.components;
    if (still || had.has(url) || !desktop || !box.current || typeof IntersectionObserver === 'undefined') return undefined;
    let gone = false;
    const near = new IntersectionObserver(([e]) => {
      if (!e!.isIntersecting) return;
      near.disconnect();
      void desktop('shot', { url }).catch(() => null).then((data) => { had.set(url, data); if (!gone) setSrc(data); });
    }, { rootMargin: '300px' });
    near.observe(box.current);
    return () => { gone = true; near.disconnect(); };
  }, [url, still]);
  return <span ref={box} className="tl-shot" data-wait={src === undefined || undefined}>{src ? <img src={src} alt="" draggable={false} /> : <b aria-hidden="true">{name}</b>}</span>;
}
