/** Home › Social: the Drop Zone, one of your sites at a time with tabs to switch, and the Pulse strip beside them. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { MAIL_WEB_PROVIDERS, MAIL_WEB_SITES, mailPartition, type MailWebProvider } from '../../../../shared/feeds/mail-sites';
import { SOCIAL_NETWORKS, SOCIAL_SITES } from '../../../../shared/feeds/social-sites';
import type { PulseView } from '../../../../shared/social-pulse';
import { islxDesktop } from '../desktop';
import { SiteView, SocialWidget } from '../home/SocialWidget';
import { DropZone } from './DropZone';
import { PulseStrip } from './PulseStrip';
import { SiteMark, type SiteId } from './social-mark';
import { useKept } from './use-kept';
import './pages.css';

const isMail = (s: SiteId): s is MailWebProvider => (MAIL_WEB_PROVIDERS as readonly string[]).includes(s);
const nameOf = (s: SiteId) => (isMail(s) ? MAIL_WEB_SITES[s].name : SOCIAL_SITES[s].name);
const ALL: readonly SiteId[] = [...SOCIAL_NETWORKS, ...MAIL_WEB_PROVIDERS];

export function Social() {
  const [last, setLast] = useKept<SiteId[]>('islx.v4.social.tab', []);
  const now = ALL.find((n) => n === last[0]) ?? SOCIAL_NETWORKS[0];
  const [opened, setOpened] = useState<readonly SiteId[]>([]);
  const [goTo, setGoTo] = useState<Partial<Record<SiteId, { readonly url: string }>>>({});
  const guests = useRef<Partial<Record<SiteId, number>>>({});
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const [prefs, setPrefs] = useKept<{ on: boolean; shut: boolean }>('islx.v4.social.pulse', { on: true, shut: false });
  const [view, setView] = useState<PulseView | null>(null);
  useEffect(() => {
    const desktop = islxDesktop();
    if (!desktop?.socialPulse) return undefined;
    const off = desktop.onSocialPulse?.(setView);
    void desktop.socialPulse(prefs.on ? 'start' : 'stop').then(setView, () => undefined);
    return off;
  }, [prefs.on]);

  const open = useCallback((n: SiteId, url?: string) => {
    setOpened((all) => [...new Set([...all, now, n])]);
    setLast([n]);
    if (url) setGoTo((all) => ({ ...all, [n]: { url } }));
  }, [now, setLast]);

  /** Shows a site and waits for it to be up, for main to write in. */
  const bring = useCallback(async (n: SiteId): Promise<number> => {
    open(n);
    for (let i = 0; i < 100 && alive.current; i += 1) {
      const guest = guests.current[n];
      if (guest) return guest;
      await new Promise((done) => setTimeout(done, 200));
    }
    throw new Error(`${nameOf(n)} did not open.`);
  }, [open]);

  // A mail account gets its tab once it is opened from Pulse or signed in.
  const tabs = ALL.filter((n) => !isMail(n) || n === now || opened.includes(n) || (view && view.sources[n] !== 'off'));

  return (
    <div className="hp so" data-testid="home-social">
      <DropZone bring={bring} />
      <div className="so-main">
        <section className="hp-card so-stage" aria-label="Your sites">
          <div className="mc-switch so-tabs" role="group" aria-label="Site to show">
            {tabs.map((n) => (
              <button key={n} type="button" aria-pressed={n === now} data-testid={`social-tab-${n}`} onClick={() => open(n)}>
                <SiteMark id={n} />{nameOf(n)}
              </button>
            ))}
          </div>
          {/* A site that was opened stays loaded behind the others, so coming back to it keeps its place. */}
          {ALL.filter((n) => n === now || opened.includes(n)).map((n) => {
            const onPage = (guest: number) => { guests.current[n] = guest; };
            return (
              <article key={n} className="so-site" data-off={n !== now || undefined} aria-label={nameOf(n)}>
                {isMail(n) ? <SiteView id={n} site={MAIL_WEB_SITES[n]} partition={mailPartition(n)} goTo={goTo[n]} onPage={onPage} />
                  : <SocialWidget network={n} goTo={goTo[n]} onPage={onPage} />}
              </article>
            );
          })}
        </section>
        <PulseStrip view={view} now={now} on={prefs.on} shut={prefs.shut} setOn={(on) => setPrefs({ ...prefs, on })} setShut={(shut) => setPrefs({ ...prefs, shut })} open={open} bring={bring} setView={setView} />
      </div>
    </div>
  );
}
