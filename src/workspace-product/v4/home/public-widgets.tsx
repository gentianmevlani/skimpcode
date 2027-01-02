/**
 * Studio Home's Hackathons and Bug bounties cards. Morf has no such cards, so they are drawn exactly as Morf's News card
 * (PublicFeedWidgets.tsx, public-feeds.css): the same rows, picture or site tile, meta and skeleton. Data comes from main
 * (electron/feeds/public-feeds-host.ts), which reads the pictures; a link opens only if the feed served it.
 */
import { usePreview, WidgetPreview } from './WidgetPreview';
import { useEffect, useState } from 'react';
import { islxDesktop } from '../desktop';
import type { WidgetSize } from './draggable-widget-grid';
import { WidgetEmpty } from './WidgetEmpty';
import type { PublicFeedId, PublicFeedRead, PublicItem } from '../../../../shared/feeds/public-feeds';
import './public-feeds.css';

export const openStory = (url: string) => void islxDesktop()?.publicFeedOpen?.(url).catch(() => undefined);

export function ago(at: number | null | undefined): string {
  if (!at) return '';
  const m = Math.max(0, Math.round((Date.now() - at) / 60_000));
  if (m < 60) return `${m || 1}m`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}

function Thumb({ item }: { item: PublicItem }) {
  if (item.image?.startsWith('data:image/')) return <span className="pf-story__thumb"><img src={item.image} alt="" loading="lazy" draggable={false} /></span>;
  const domain = item.domain || item.title;
  let hue = 0;
  for (const c of domain) hue = (hue * 31 + c.charCodeAt(0)) % 360;
  return <span className="pf-story__thumb pf-story__thumb--tile" style={{ ['--hue' as string]: hue }} aria-hidden="true">{(domain[0] ?? '?').toUpperCase()}</span>;
}

/** One public feed, read again every ten minutes, and sooner while main is still fetching its pictures. */
export function usePublicFeed(id: PublicFeedId, refreshNonce = 0): { readonly read: PublicFeedRead | null; readonly retry: () => void } {
  const [read, setRead] = useState<PublicFeedRead | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const get = islxDesktop()?.publicFeed;
    if (!get) { setRead({ ok: false, message: 'Feeds need the SkimpCode desktop app.' }); return undefined; }
    let live = true, follow = 0, tries = 0;
    const load = (force: boolean) => void get(id, force).then((r) => {
      if (!live) return;
      setRead(r);
      // Pictures are read in the background: read again shortly to show them.
      if (r.ok && r.pending && tries++ < 8) follow = window.setTimeout(() => load(false), 2_500);
    }, () => { if (live) setRead({ ok: false, message: 'This feed could not be reached.' }); });
    load(tick > 0 || refreshNonce > 0);
    const t = window.setInterval(() => load(false), 10 * 60_000);
    return () => { live = false; window.clearInterval(t); window.clearTimeout(follow); };
  }, [id, tick, refreshNonce]);
  return { read, retry: () => setTick((n) => n + 1) };
}

export function StoriesWidget({ id, title, size }: { id: 'hackathons' | 'bounties'; title: string; size: WidgetSize }) {
  const { read, retry } = usePublicFeed(id);
  if (usePreview()) return <WidgetPreview value={!read ? 'Loading…' : !read.ok ? 'Unavailable' : read.items[0]?.title || 'No listings'} text />;
  const rows = size === 'sm' ? 5 : size === 'xl' ? 14 : 9;
  return (
    <section className={`home-panel home-panel--widget pf pf-news pf-${id}`} aria-label={title}>
      <header className="home-panel__head pf-head">
        <h2 className="home-panel__title">{title}</h2>
      </header>
      {read && !read.ok ? <WidgetEmpty ghost="tiles" tone="unavailable" title={`${title} are unavailable`} body={read.message} action={{ label: 'Try again', onClick: retry }} compact />
        : !read ? <ul className="pf-skeleton" aria-hidden="true">{Array.from({ length: Math.min(rows, 6) }, (_, i) => <li key={i} />)}</ul>
        : (
          <ol className="pf-list">
            {read.items.slice(0, rows).map((item, i) => (
              <li key={item.id} className="pf-story" style={{ ['--i' as string]: i }}>
                <button type="button" className="pf-story__link" onClick={() => openStory(item.url)}>
                  <Thumb item={item} />
                  <span className="pf-story__text">
                    <span className="pf-story__title">{item.title}</span>
                    <span className="pf-story__meta">
                      {id === 'hackathons'
                        ? <>{item.left ? <span>{item.left}</span> : null}{item.badge ? <span>{item.badge}</span> : null}{item.registrations ? <span>{item.registrations.toLocaleString()} joined</span> : null}</>
                        : <>{item.domain ? <span>{item.domain}</span> : null}{item.harbor ? <span>{item.harbor === 'full' ? 'Full safe harbor' : 'Partial safe harbor'}</span> : null}{item.at ? <span>{ago(item.at)}</span> : null}</>}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ol>
        )}
    </section>
  );
}
