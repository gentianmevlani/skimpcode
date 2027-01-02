/**
 * Home › Tools, focused strictly on three ready-to-build catalogs:
 * - Full-stack apps: every complete app and app plan with its pictures, Start project, Give to agent, and Add to Library.
 * - Landing pages: finished landing page templates with live preview, Start project, Give to agent, and Add to Library.
 * - Dashboards: finished dashboard templates with live preview, Start project, Give to agent, and Add to Library.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { WorkspaceStarter } from '../../../../shared/workspace-starters';
import { errText, type V4Ctx } from '../model';
import { startFrom } from '../starters';
import { UpgradeButton, useSeatLocked } from '../upgrade';
import { Harnesses, ModelMap } from './Instruments';
import { SiteRoast } from './SiteRoast';
import { Tinted } from './Tinted';
import { at, isKind, Templates } from './Templates';
import {
  appLibraryKey,
  giveStarterToAgent,
  starterToAppLibraryItem,
  useUserLibrary,
} from './user-library';

export const APP_SHOTS = [
  ['card', 'Landing'],
  ['login', 'Sign in'],
  ['app', 'App'],
] as const;
export type AppShot = (typeof APP_SHOTS)[number][0];
export const appShotsOf = (starter: Pick<WorkspaceStarter, 'pages'>) =>
  APP_SHOTS.filter(([id]) => id === 'card' || starter.pages?.includes(id));
export const appPictureOf = (
  starter: Pick<WorkspaceStarter, 'slug' | 'pictured'>,
  shot: AppShot,
  landingSlugs?: ReadonlySet<string>,
): string | undefined =>
  starter.pictured
    ? at(`app-${starter.slug}`, `${shot}.jpg`)
    : shot === 'card' && landingSlugs?.has(starter.slug)
      ? at(starter.slug, 'card.jpg')
      : undefined;

export function AppPreview({
  starter,
  initialShot = 'card',
  landingSlugs,
  ctx,
  close,
}: {
  readonly starter: WorkspaceStarter;
  readonly initialShot?: AppShot;
  readonly landingSlugs?: ReadonlySet<string>;
  readonly ctx: V4Ctx;
  close(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const shots = appShotsOf(starter);
  const [shot, setShot] = useState<AppShot>(() => (shots.some(([id]) => id === initialShot) ? initialShot : 'card'));
  const [busy, setBusy] = useState(false);
  const [giving, setGiving] = useState(false);
  const locked = useSeatLocked();
  const userLib = useUserLibrary();
  const key = appLibraryKey(starter.kind === 'shop' ? 'shop' : 'app', starter.slug);
  const inLibrary = userLib.has(key);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const src = appPictureOf(starter, shot, landingSlugs);
  const start = async () => {
    setBusy(true);
    try {
      if (await startFrom(ctx, starter)) close();
    } catch (e) {
      ctx.toast(errText(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  const togglePin = () => {
    const added = userLib.toggle(starterToAppLibraryItem(starter));
    ctx.toast(added ? `Added ${starter.name} to your Library.` : `Removed ${starter.name} from your Library.`);
  };
  return (
    <dialog ref={dialog} className="tl-page tl-app-page" aria-label={starter.name} onClose={close} onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div>
        <header>
          <h2>{starter.name}</h2><small>{starter.tagline}</small>
          {shots.length > 1 ? (
            <div className="mc-switch" role="group" aria-label={`${starter.name} screens`}>
              {shots.map(([id, label]) => (
                <button key={id} type="button" data-testid={`preview-shot-${id}`} aria-pressed={shot === id} onClick={() => setShot(id)}>
                  {label}
                </button>
              ))}
            </div>
          ) : null}
          {locked ? <UpgradeButton toast={ctx.toast} /> : <>
            <button type="button" className="hp-btn" data-testid="pin-app-preview" aria-pressed={inLibrary} onClick={togglePin}>{inLibrary ? 'In Library' : 'Add to Library'}</button>
            <button type="button" className="hp-btn" data-testid="give-app-preview" disabled={busy || giving} onClick={() => {
              setGiving(true);
              void giveStarterToAgent(ctx, starter).finally(() => { setGiving(false); close(); });
            }}>Give to agent</button>
            <button type="button" className="hp-btn is-main" data-testid="use-app-preview" disabled={busy || giving} onClick={() => void start()}>{busy ? 'Starting…' : starter.source ? 'Start project' : 'Build from plan'}</button>
          </>}
          <button type="button" className="hp-btn" data-testid="close-app-preview" onClick={close}>Close</button>
        </header>
        <div className="tl-app-frame">
          {src ? <img src={src} alt={`${starter.name}, ${shots.find(([id]) => id === shot)?.[1] ?? 'Preview'}`} draggable={false} /> : null}
        </div>
      </div>
    </dialog>
  );
}

function AppCard({
  starter,
  landingSlugs,
  ctx,
  inLibrary,
  toggleLibrary,
  open,
}: {
  readonly starter: WorkspaceStarter;
  readonly landingSlugs: ReadonlySet<string>;
  readonly ctx: V4Ctx;
  readonly inLibrary: boolean;
  toggleLibrary(): void;
  open(shot: AppShot): void;
}) {
  const shots = appShotsOf(starter);
  const [shot, setShot] = useState<AppShot>('card');
  const [busy, setBusy] = useState(false);
  const locked = useSeatLocked();
  const pictureSrc = appPictureOf(starter, shot, landingSlugs);
  const run = (job: () => Promise<unknown>) => {
    setBusy(true);
    void job().finally(() => setBusy(false));
  };
  const start = async () => {
    try { await startFrom(ctx, starter); } catch (e) { ctx.toast(errText(e), 'error'); }
  };
  return (
    <article data-testid={`tools-app-${starter.kind}-${starter.slug}`}>
      <div className="tl-open">
        <div className="tl-frame">
        {pictureSrc ? (
          <button
            type="button"
            className="tl-shot tl-shot-btn"
            data-testid={`preview-app-${starter.kind}-${starter.slug}`}
            aria-label={`Preview ${starter.name}`}
            onClick={() => open(shot)}
          >
            <img src={pictureSrc} alt="" loading="lazy" draggable={false} />
          </button>
        ) : (
          <span className="tl-shot"><b aria-hidden="true">{starter.name}</b></span>
        )}
        {shots.length > 1 ? (
          <div className="tl-shots" role="group" aria-label={`${starter.name} screens`}>
            {shots.map(([id, label]) => (
              <button
                key={id}
                type="button"
                data-testid={`shot-${starter.kind}-${starter.slug}-${id}`}
                aria-pressed={shot === id}
                onClick={() => setShot(id)}
              >
                {label}
              </button>
            ))}
          </div>
        ) : null}
        </div>
        <strong>{starter.name}</strong>
        <small title={starter.tagline}>{starter.tagline}</small>
      </div>
      <div className="tl-actions">{locked ? <UpgradeButton toast={ctx.toast} title={`${starter.name} comes with Agent SKIM1.0. Opens the secure Stripe checkout in your browser`} /> : <>
        <button type="button" className="hp-btn" data-testid={`start-app-${starter.kind}-${starter.slug}`} aria-label={`Start ${starter.name} as a new project`} disabled={busy} onClick={() => run(start)}>{starter.source ? 'Start project' : 'Build from plan'}</button>
        <button type="button" className="mc-quiet" data-testid={`give-app-${starter.kind}-${starter.slug}`} aria-label={`Give ${starter.name} to the agent`} disabled={busy} onClick={() => run(() => giveStarterToAgent(ctx, starter))}>Give to agent</button>
        <button type="button" className="mc-quiet" data-testid={`pin-app-${starter.kind}-${starter.slug}`} aria-pressed={inLibrary} aria-label={inLibrary ? `Remove ${starter.name} from Library` : `Add ${starter.name} to Library`} onClick={toggleLibrary}>{inLibrary ? 'In Library' : 'Add to Library'}</button>
      </>}</div>
    </article>
  );
}

function AppsPage({ ctx, starters, q }: { readonly ctx: V4Ctx; readonly starters: readonly WorkspaceStarter[] | null; readonly q: string }) {
  const [preview, setPreview] = useState<readonly [WorkspaceStarter, AppShot] | null>(null);
  const userLib = useUserLibrary();
  const needle = q.trim().toLowerCase();
  const landingSlugs = useMemo(() => new Set((starters ?? []).filter((s) => s.kind === 'landing').map((s) => s.slug)), [starters]);
  const apps = useMemo(
    () => (starters ?? []).filter((s) => (s.kind === 'app' || s.kind === 'shop') && (!needle || [s.name, s.tagline, s.category, s.slug].join(' ').toLowerCase().includes(needle))),
    [starters, needle],
  );
  const complete = apps.filter((s) => s.source);
  const plans = apps.filter((s) => !s.source);
  const togglePin = (starter: WorkspaceStarter) => {
    const added = userLib.toggle(starterToAppLibraryItem(starter));
    ctx.toast(added ? `Added ${starter.name} to your Library.` : `Removed ${starter.name} from your Library.`);
  };
  const section = (title: string, note: string, list: readonly WorkspaceStarter[]) =>
    list.length ? (
      <section key={title} className="hp-card tl-wall tl-apps-sec" aria-label={title}>
        {/* With one kind here, the tab already says what it is. */}
        {complete.length && plans.length ? <header><h2>{title}</h2><p>{note}</p></header> : null}
        <div className="tl-sites-wall">
          {list.map((s) => (
            <AppCard
              key={`${s.kind}-${s.slug}`}
              starter={s}
              landingSlugs={landingSlugs}
              ctx={ctx}
              inLibrary={userLib.has(appLibraryKey(s.kind === 'shop' ? 'shop' : 'app', s.slug))}
              toggleLibrary={() => togglePin(s)}
              open={(shot) => setPreview([s, shot])}
            />
          ))}
        </div>
      </section>
    ) : null;

  return (
    <>
      {section('Complete apps', 'All the code, ready to run', complete)}
      {section('App plans', 'A written plan your agent builds from', plans)}
      {apps.length ? null : <p className="hp-none" role="status">{starters === null ? 'Reading…' : needle ? `Nothing here matches “${q.trim()}”.` : 'Nothing here in this build.'}</p>}
      {preview ? <AppPreview starter={preview[0]} initialShot={preview[1]} landingSlugs={landingSlugs} ctx={ctx} close={() => setPreview(null)} /> : null}
    </>
  );
}

/** Models and the harnesses that run them (kept exported for tests and Stats reuse). */
export function AiTools({ ctx }: { readonly ctx: V4Ctx }) {
  return <Tinted><ModelMap ctx={ctx} /><Harnesses /></Tinted>;
}

const TABS = [
  ['apps', 'Full-stack apps'],
  ['landings', 'Landing pages'],
  ['dashboards', 'Dashboards'],
  ['roast', 'Roast'],
] as const;
type TabId = (typeof TABS)[number][0];

export function Tools({ ctx }: { readonly ctx: V4Ctx }) {
  const [tab, setTab] = useState<TabId>('apps');
  const [q, setQ] = useState('');
  const [starters, setStarters] = useState<readonly WorkspaceStarter[] | null>(null);
  useEffect(() => {
    void window.islx?.listStarters?.().then(
      (rows) => setStarters(rows as readonly WorkspaceStarter[]),
      (e) => { setStarters([]); ctx.toast(errText(e), 'error'); },
    );
  }, []);

  const appCount = useMemo(() => (starters ?? []).filter((s) => s.kind === 'app' || s.kind === 'shop').length, [starters]);
  const landingCount = useMemo(() => (starters ?? []).filter((s) => s.kind === 'landing' && isKind(s, 'index')).length, [starters]);
  const dashboardCount = useMemo(() => (starters ?? []).filter((s) => s.kind === 'landing' && isKind(s, 'dashboard')).length, [starters]);
  const countOf = (id: TabId): number | null => {
    if (id === 'roast' || starters === null) return null;
    if (id === 'apps') return appCount;
    if (id === 'landings') return landingCount;
    return dashboardCount;
  };
  const searchLabel = tab === 'apps' ? 'Search apps' : tab === 'landings' ? 'Search landing pages' : 'Search dashboards';

  return (
    <Tinted data-testid="home-tools">
      <div className="tl-top">
        <div className="mc-switch tl-tabs" role="group" aria-label="Templates and Roast">
          {TABS.map(([id, label]) => {
            const count = countOf(id);
            return (
              <button key={id} type="button" aria-pressed={tab === id} data-testid={`tools-tab-${id}`} onClick={() => setTab(id)}>
                {label}{count !== null ? <small>{count}</small> : null}
              </button>
            );
          })}
        </div>
        {tab === 'roast' ? null : <input type="search" className="tl-search" data-testid="tools-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={searchLabel} aria-label={searchLabel} />}
      </div>
      {tab === 'apps' ? <AppsPage ctx={ctx} starters={starters} q={q} />
        : tab === 'landings' ? <Templates ctx={ctx} starters={starters} q={q} forcedKind="index" />
        : tab === 'dashboards' ? <Templates ctx={ctx} starters={starters} q={q} forcedKind="dashboard" />
        : <SiteRoast ctx={ctx} />}
    </Tinted>
  );
}
