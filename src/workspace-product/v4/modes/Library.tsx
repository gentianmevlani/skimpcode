/**
 * Command › Library: the owner's personal curated shelf beside the conversations.
 * Starts completely empty by default: shows ONLY full-stack apps, landing pages, and dashboard templates
 * the user added from Home › Tools, plus creations made on Canvas.
 */
import { useEffect, useState, type ReactNode } from 'react';
import type { WorkspaceStarter } from '../../../../shared/workspace-starters';
import { islxDesktop, mediaUrl, type CreateItem } from '../desktop';
import { errText, type V4Ctx } from '../model';
import { startFrom } from '../starters';
import { UpgradeButton, useSeatLocked } from '../upgrade';
import { Icon } from '../ui';
import { Preview, at, type Page } from './Templates';
import { Tinted } from './Tinted';
import { AppPreview } from './Tools';
import {
  appendToDraft,
  giveStarterToAgent,
  openHomeTools,
  useUserLibrary,
  type UserLibraryApp,
  type UserLibraryTemplate,
} from './user-library';
import './library.css';

function Item({
  id,
  name,
  about,
  picture,
  open,
  give,
  start,
  remove,
  removeId,
  locked,
}: {
  readonly id: string;
  readonly name: string;
  readonly about?: string;
  readonly picture: ReactNode;
  open?(): void;
  give(): Promise<void>;
  start?(): Promise<unknown>;
  remove?(): void;
  readonly removeId?: string;
  /** Set when it is one of SkimpCode's own and there is no seat: what stands in place of using it. */
  readonly locked?: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const run = (job: () => Promise<unknown>) => { setBusy(true); void job().finally(() => setBusy(false)); };
  return (
    <article data-testid={`library-${id}`}>
      {open ? <button type="button" className="tl-open" onClick={open}>{picture}<strong>{name}</strong><small title={about}>{about}</small></button>
        : <div className="tl-open">{picture}<strong>{name}</strong><small title={about}>{about}</small></div>}
      <footer>
        {locked ?? <>
        <button type="button" className="hp-btn" aria-label={`Give ${name} to the agent`} disabled={busy} onClick={() => run(give)}>Give to agent</button>
        {start ? <button type="button" className="mc-quiet" aria-label={`Start ${name} as a new project`} disabled={busy} onClick={() => run(start)}>Start project</button> : null}
        </>}
        {remove ? <button type="button" className="mc-quiet" data-testid={removeId ? `library-remove-${removeId}` : undefined} aria-label={`Remove ${name} from Library`} disabled={busy} onClick={remove}>Remove</button> : null}
      </footer>
    </article>
  );
}

const Picture = ({ src, name }: { readonly src?: string; readonly name: string }) => (
  <span className="tl-shot">{src ? <img src={src} alt="" loading="lazy" draggable={false} /> : <b aria-hidden="true">{name}</b>}</span>
);

const appAsStarter = (item: UserLibraryApp): WorkspaceStarter => ({
  slug: item.slug,
  name: item.name,
  tagline: item.tagline,
  category: item.category,
  kind: item.starterKind,
  source: item.source,
  pictured: item.pictured,
  pages: item.pages,
});

const templateAsStarter = (item: UserLibraryTemplate): WorkspaceStarter => ({
  slug: item.slug,
  name: item.name,
  tagline: item.tagline,
  category: item.category,
  kind: 'landing',
  source: true,
  preview: true,
  pages: item.pages,
});

export function Library({ ctx, close }: { readonly ctx: V4Ctx; close(): void }) {
  const [q, setQ] = useState('');
  const [made, setMade] = useState<readonly CreateItem[]>([]);
  const [page, setPage] = useState<readonly [WorkspaceStarter, Page, Page] | null>(null);
  const [appPreview, setAppPreview] = useState<WorkspaceStarter | null>(null);
  const userLib = useUserLibrary();
  const locked = useSeatLocked() ? <UpgradeButton toast={ctx.toast} /> : undefined;
  const root = ctx.snap.project.repoPath;

  useEffect(() => {
    void islxDesktop()?.createBoard?.(root).then(
      (items) => setMade(items.filter((i) => i.status === 'done' && i.path)),
      () => undefined,
    );
  }, [root]);

  const giving = async (job: () => Promise<string>) => {
    try { appendToDraft(ctx, await job()); } catch (e) { ctx.toast(errText(e), 'error'); }
  };
  const start = async (s: WorkspaceStarter, first = '', page = '') => {
    try { await startFrom(ctx, s, first, page); } catch (e) { ctx.toast(errText(e), 'error'); }
  };

  const needle = q.trim().toLowerCase();
  const found = (...words: readonly (string | undefined)[]) => !needle || words.join(' ').toLowerCase().includes(needle);

  const pinnedApps = userLib.items.filter((item): item is UserLibraryApp => item.type === 'app');
  const pinnedLandings = userLib.items.filter((item): item is UserLibraryTemplate => item.type === 'template' && item.pageKind === 'index');
  const pinnedDashboards = userLib.items.filter((item): item is UserLibraryTemplate => item.type === 'template' && item.pageKind === 'dashboard');
  const total = pinnedApps.length + pinnedLandings.length + pinnedDashboards.length + made.length;

  const shownApps = pinnedApps.filter((a) => found(a.name, a.tagline, a.category, a.slug));
  const shownLandings = pinnedLandings.filter((t) => found(t.name, t.tagline, t.category, t.slug));
  const shownDashboards = pinnedDashboards.filter((t) => found(t.name, t.tagline, t.category, t.slug));
  const shownCanvas = made.filter((i) => found(i.prompt, i.kind));
  const shownCount = shownApps.length + shownLandings.length + shownDashboards.length + shownCanvas.length;

  const wall = (title: string, note: string, items: readonly ReactNode[]) =>
    items.length ? (
      <section key={title} aria-label={title}>
        <header><h2>{title}</h2>{note ? <p>{note}</p> : null}</header>
        <div className="lib-wall">{items}</div>
      </section>
    ) : null;

  return (
    <div className="mc lib" data-testid="library" role="region" aria-label="Library" onKeyDown={(e) => { if (e.key === 'Escape' && !page && !appPreview) close(); }}>
      <div className="lib-top">
        <h1>Library{total ? <small>{total}</small> : null}</h1>
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search your library" aria-label="Search your library" />
        <button type="button" className="mc-quiet" aria-label="Close the library" onClick={close}><Icon name="x" /></button>
      </div>
      <Tinted>
        {total === 0 ? (
          <section className="hp-card lib-empty" data-testid="library-empty" aria-label="Empty library">
            <h2>Your library is empty</h2>
            <p>
              Add a full-stack app, a landing page, or a dashboard template from <strong>Home › Tools</strong>, or make something on Canvas. It shows up here, ready to hand to an agent.
            </p>
            <button type="button" className="hp-btn is-main" data-testid="library-browse-tools" onClick={() => openHomeTools(ctx, close)}>
              Browse Tools
            </button>
          </section>
        ) : (
          <>
            {wall('Full-stack apps', '', shownApps.map((item) => {
              const starter = appAsStarter(item);
              return (
                <Item
                  key={item.key}
                  id={`${item.starterKind}-${item.slug}`}
                  name={item.name}
                  about={item.tagline}
                  picture={<Picture name={item.name} src={at(`app-${item.slug}`, 'card.jpg')} />}
                  open={item.pictured !== false ? () => setAppPreview(starter) : undefined}
                  give={() => giveStarterToAgent(ctx, starter)}
                  start={() => start(starter)}
                  remove={() => userLib.remove(item.key)}
                  removeId={item.key}
                  locked={locked}
                />
              );
            }))}
            {wall('Landing pages', '', shownLandings.map((item) => {
              const starter = templateAsStarter(item);
              return (
                <Item
                  key={item.key}
                  id={`${item.pageKind}-${item.slug}`}
                  name={item.name}
                  about={item.tagline}
                  picture={<Picture name={item.name} src={at(item.slug, item.file === 'index' ? 'card.jpg' : `${item.file}.jpg`)} />}
                  open={() => setPage([starter, item.file, item.pageKind])}
                  give={() => giveStarterToAgent(ctx, starter, item.file === 'index' ? '' : `, starting with ${item.file}.html,`)}
                  start={() => start(starter, item.file === 'index' ? '' : `Start with ${item.file}.html. `, item.file === 'index' ? '' : `${item.file}.html`)}
                  remove={() => userLib.remove(item.key)}
                  removeId={item.key}
                  locked={locked}
                />
              );
            }))}
            {wall('Dashboards', '', shownDashboards.map((item) => {
              const starter = templateAsStarter(item);
              return (
                <Item
                  key={item.key}
                  id={`${item.pageKind}-${item.slug}`}
                  name={item.name}
                  about={item.tagline}
                  picture={<Picture name={item.name} src={at(item.slug, item.file === 'index' ? 'card.jpg' : `${item.file}.jpg`)} />}
                  open={() => setPage([starter, item.file, item.pageKind])}
                  give={() => giveStarterToAgent(ctx, starter, item.file === 'index' ? '' : `, starting with ${item.file}.html,`)}
                  start={() => start(starter, item.file === 'index' ? '' : `Start with ${item.file}.html. `, item.file === 'index' ? '' : `${item.file}.html`)}
                  remove={() => userLib.remove(item.key)}
                  removeId={item.key}
                  locked={locked}
                />
              );
            }))}
            {wall('From your Canvas', 'Made in this project', shownCanvas.map((i) => (
              <Item
                key={i.id}
                id={i.id}
                name={i.prompt.split('\n')[0]!.slice(0, 80) || i.kind}
                about={i.kind}
                picture={<Picture name={i.kind} src={/\.(?:png|jpe?g|webp|gif|svg)$/i.test(i.path!) ? mediaUrl(root, i.path!) : undefined} />}
                give={() => giving(async () => `Use ${i.path} in this project where it fits best.`)}
              />
            )))}
            {shownCount === 0 ? <p className="hp-none" role="status">Nothing here matches “{q.trim()}”.</p> : null}
          </>
        )}
        {page ? <Preview page={page[0]} file={page[1]} kind={page[2]} ctx={ctx} close={() => setPage(null)} /> : null}
        {appPreview ? <AppPreview starter={appPreview} ctx={ctx} close={() => setAppPreview(null)} /> : null}
      </Tinted>
    </div>
  );
}
