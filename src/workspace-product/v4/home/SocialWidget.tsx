/**
 * A real website inside the app: Home's social networks, where the owner signs in once and gets their own feed, and the
 * inspiration sites in Tools. Main decides what loads (electron/feeds/social-sites.ts); this only frames it.
 */
import { useEffect, useRef, useState } from 'react';
import type { WebviewTag } from 'electron';

import { siteDestination, SOCIAL_SITES, socialPartition, type EmbeddedSite, type SocialNetwork } from '../../../../shared/feeds/social-sites';
import { usePreview, WidgetPreview } from './WidgetPreview';
import { WidgetEmpty } from './WidgetEmpty';
import './social.css';

const inApp = () => typeof navigator !== 'undefined' && /\bElectron\//.test(navigator.userAgent);

/** `goTo`: a page of this site to show, once it is up. A new object goes there again, even to the same address. */
export function SocialWidget({ network, goTo, onPage }: { readonly network: SocialNetwork; readonly goTo?: { readonly url: string } | null; readonly onPage?: (guest: number) => void }) {
  return <SiteView id={network} site={SOCIAL_SITES[network]} partition={socialPartition(network)} goTo={goTo} onPage={onPage} />;
}

/** One embedded site with Back and Refresh. Each of `actions` is a button that is handed the page being looked at. */
export function SiteView({ id, site, partition, goTo, onPage, actions = [] }: {
  readonly id: string; readonly site: EmbeddedSite; readonly partition: string; readonly goTo?: { readonly url: string } | null;
  /** Told the site's id for main once its first page is up. */
  readonly onPage?: (guest: number) => void;
  readonly actions?: readonly { readonly label: string; run(page: { readonly url: string; readonly title: string; readonly guest: number }): void }[];
}) {
  const preview = usePreview();
  const view = useRef<WebviewTag>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [canGoBack, setCanGoBack] = useState(false);
  // The site (and its sign-in, trackers and captcha frames) loads only once the widget is on screen.
  const box = useRef<HTMLElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = box.current;
    if (seen || !el) return undefined;
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) setSeen(true); }, { rootMargin: '200px' });
    io.observe(el);
    return () => io.disconnect();
  }, [seen, Boolean(preview)]);

  useEffect(() => {
    const el = view.current;
    if (!el) return undefined;
    const real = () => el.getURL() !== 'about:blank';
    const ready = () => { if (real()) setState((s) => (s === 'failed' ? s : 'ready')); };
    const moved = () => setCanGoBack(el.canGoBack());
    const began = (e: Electron.DidStartNavigationEvent) => { if (e.isMainFrame && !e.isInPlace) setState((s) => (s === 'failed' ? 'loading' : s)); };
    // -3 is a page replaced by the next one, as sign-in does.
    const failed = (e: Electron.DidFailLoadEvent) => { if (e.isMainFrame && e.errorCode !== -3) setState('failed'); };
    el.addEventListener('dom-ready', ready);
    el.addEventListener('did-navigate', moved);
    el.addEventListener('did-navigate-in-page', moved);
    el.addEventListener('did-start-navigation', began);
    el.addEventListener('did-fail-load', failed);
    return () => {
      el.removeEventListener('dom-ready', ready);
      el.removeEventListener('did-navigate', moved);
      el.removeEventListener('did-navigate-in-page', moved);
      el.removeEventListener('did-start-navigation', began);
      el.removeEventListener('did-fail-load', failed);
    };
  }, [Boolean(preview), seen]);

  // Main opens the feed (or the sign-in page) first; loading over that would race it.
  const up = state !== 'loading';
  useEffect(() => { if (state === 'ready' && view.current) onPage?.(view.current.getWebContentsId()); }, [state]);
  const went = useRef<typeof goTo>(null);
  useEffect(() => { if (goTo) setSeen(true); }, [goTo]);
  useEffect(() => {
    if (!goTo || !up || went.current === goTo) return;
    went.current = goTo;
    if (siteDestination(site.hosts, goTo.url) === 'widget') void view.current?.loadURL(goTo.url).catch(() => undefined);
  }, [goTo, up, site]);

  if (preview) return <WidgetPreview value="Open your feed" text />;
  const feed = () => void view.current?.loadURL(site.home).catch(() => undefined);
  return (
    <section ref={box} className="home-panel home-panel--widget pf sw" data-network={id} aria-label={site.name}>
      <header className="home-panel__head pf-head">
        <h2 className="home-panel__title">{site.name}</h2>
        {state === 'ready' ? actions.map((a) => <button key={a.label} type="button" className="pf-out" onClick={() => { const el = view.current; if (el) a.run({ url: el.getURL(), title: el.getTitle(), guest: el.getWebContentsId() }); }}>{a.label}</button>) : null}
        {canGoBack ? <button type="button" className="pf-out" onClick={() => view.current?.goBack()} aria-label={`Back in ${site.name}`}>Back</button> : null}
        {state === 'ready' ? <button type="button" className="pf-out" onClick={feed} aria-label={`Refresh ${site.name}`}>Refresh</button> : null}
      </header>
      {inApp() ? (
        <div className="sw-site" data-state={state}>
          {/* Electron reads the attribute as text, and React drops a bare `true` on it. */}
          {seen ? <webview ref={view as never} src="about:blank" partition={partition} allowpopups={'true' as never} aria-label={`${site.name} website`} /> : null}
          {state === 'loading' ? <p className="sw-fine" role="status">Opening {site.name}…</p> : null}
          {state === 'failed' ? <WidgetEmpty ghost="cloud" tone="unavailable" title={`${site.name} did not load`} body="Check your internet connection." action={{ label: 'Try again', onClick: feed }} compact /> : null}
        </div>
      ) : <WidgetEmpty ghost="tiles" tone="unavailable" title={`${site.name} opens in the SkimpCode app`} compact />}
    </section>
  );
}
