/** Home › Tools › Templates: finished landing pages and dashboards to preview, start from, hand to an agent, or add to Library. */
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { WorkspaceStarter } from '../../../../shared/workspace-starters';
import { errText, type V4Ctx } from '../model';
import { startFrom } from '../starters';
import { UpgradeButton, useSeatLocked } from '../upgrade';
import {
  giveStarterToAgent,
  starterToTemplateLibraryItem,
  templateLibraryKey,
  useUserLibrary,
} from './user-library';

/** Served by main from the app's own landings (electron/creative-studio.ts). */
export const at = (slug: string, file: string) => `islx-media://template/${slug}/${file}`;
/** The two kinds of page, by the file name each has in a set. */
export const PAGES = [['index', 'Landing pages'], ['dashboard', 'Dashboards']] as const;
export type Page = (typeof PAGES)[number][0];
/** A dashboard on its own is its set's first page. */
export const fileOf = (page: WorkspaceStarter, kind: Page): Page => (kind === 'dashboard' && page.pages?.includes('dashboard') ? 'dashboard' : 'index');
export const isKind = (page: WorkspaceStarter, kind: Page) => (page.category === 'Dashboard') === (kind === 'dashboard') || fileOf(page, kind) === 'dashboard';

/** How many of twelve columns a card takes. The first `lead` are half a row, the rest a quarter; as many of the last as it takes are a third, so no row has a gap. */
export const spanOf = (i: number, count: number, lead: number): number => (i < lead ? 6 : i >= count - 3 * ((4 - ((count - lead) % 4)) % 4) ? 4 : 3);

function gridSpan(i: number, count: number, lead: number): number {
  if (count >= 8) return spanOf(i, count, lead);
  if (count <= 2) return 6;
  if (count === 3) return 4;
  if (count === 5) return i < 2 ? 6 : 4;
  if (count === 6) return 4;
  if (count === 7) return i < 3 ? 4 : 3;
  return 3;
}

/** Copies the set into a project of its own and opens it, on the page that was picked. */
function useNewProject(ctx: V4Ctx, page: WorkspaceStarter, file: Page): [busy: boolean, start: () => Promise<boolean>] {
  const [busy, setBusy] = useState(false);
  return [busy, async () => {
    setBusy(true);
    try { return await startFrom(ctx, page, file === 'index' ? '' : `Start with ${file}.html. `, file === 'index' ? '' : `${file}.html`); } catch (e) { ctx.toast(errText(e), 'error'); return false; } finally { setBusy(false); }
  }];
}

function Card({
  page,
  kind,
  file,
  span,
  ctx,
  inLibrary,
  toggleLibrary,
  open,
}: {
  readonly page: WorkspaceStarter;
  readonly kind: Page;
  readonly file: Page;
  readonly span: number;
  readonly ctx: V4Ctx;
  readonly inLibrary: boolean;
  toggleLibrary(): void;
  open(): void;
}) {
  const locked = useSeatLocked();
  const [busy, start] = useNewProject(ctx, page, file);
  const [giving, setGiving] = useState(false);
  const give = () => {
    setGiving(true);
    void giveStarterToAgent(ctx, page, file === 'index' ? '' : `, starting with ${file}.html,`).finally(() => setGiving(false));
  };
  return (
    <article style={{ '--span': span } as CSSProperties} data-lead={span === 6 || undefined}>
      <button type="button" className="tl-open" data-testid={`template-${page.slug}`} onClick={open}>
        <span className="tl-shot"><img src={at(page.slug, file === 'index' ? 'card.jpg' : `${file}.jpg`)} alt="" loading="lazy" draggable={false} /></span>
        <strong>{page.name}</strong>
        <small>{page.tagline}</small>
      </button>
      <div className="tl-actions">{locked ? <UpgradeButton toast={ctx.toast} title={`${page.name} comes with Agent SKIM1.0. Opens the secure Stripe checkout in your browser`} /> : <>
        <button type="button" className="hp-btn is-main" data-testid={`start-${page.slug}`} aria-label={`Open ${page.name} in the agent workspace`} disabled={busy || giving} onClick={() => void start()}>{busy ? 'Opening…' : 'Open in workspace'}</button>
        <button type="button" className="hp-btn" data-testid={`give-template-${page.slug}`} aria-label={`Give ${page.name} to the agent`} disabled={busy || giving} onClick={give}>Give to agent</button>
        <button type="button" className="hp-btn" data-testid={`pin-template-${kind}-${page.slug}`} aria-pressed={inLibrary} aria-label={inLibrary ? `Remove ${page.name} from Library` : `Add ${page.name} to Library`} onClick={toggleLibrary}>{inLibrary ? 'In Library' : 'Add to Library'}</button>
      </>}</div>
    </article>
  );
}

export function Preview({
  page,
  file,
  kind,
  ctx,
  close,
}: {
  readonly page: WorkspaceStarter;
  readonly file: Page;
  readonly kind?: Page;
  readonly ctx: V4Ctx;
  close(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const locked = useSeatLocked();
  const [busy, start] = useNewProject(ctx, page, file);
  const [giving, setGiving] = useState(false);
  const userLib = useUserLibrary();
  const pageKind: Page = kind ?? (page.category === 'Dashboard' || file === 'dashboard' ? 'dashboard' : 'index');
  const inLibrary = userLib.has(templateLibraryKey(pageKind, page.slug));
  useEffect(() => { dialog.current?.showModal(); }, []);
  // Once it is clicked the page has the keyboard, so it passes Escape on (landingShown in electron/workspace-templates.ts).
  useEffect(() => {
    const said = (e: MessageEvent) => { if (e.data === 'template-escape' && e.source === frame.current?.contentWindow) close(); };
    window.addEventListener('message', said);
    return () => window.removeEventListener('message', said);
  }, [close]);
  const togglePin = () => {
    const added = userLib.toggle(starterToTemplateLibraryItem(page, pageKind, file));
    ctx.toast(added ? `Added ${page.name} to your Library.` : `Removed ${page.name} from your Library.`);
  };
  return (
    <dialog ref={dialog} className="tl-page" aria-label={page.name} onClose={close} onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div>
        <header>
          <h2>{page.name}</h2><small>{page.tagline}</small>
          {locked ? <UpgradeButton toast={ctx.toast} /> : <>
          <button type="button" className="hp-btn" data-testid="pin-preview-template" aria-pressed={inLibrary} onClick={togglePin}>{inLibrary ? 'In Library' : 'Add to Library'}</button>
          <button type="button" className="hp-btn" data-testid="give-preview-template" disabled={busy || giving} onClick={() => {
            setGiving(true);
            void giveStarterToAgent(ctx, page, file === 'index' ? '' : `, starting with ${file}.html,`).finally(() => { setGiving(false); close(); });
          }}>Give to agent</button>
          <button type="button" className="hp-btn is-main" data-testid="use-template" disabled={busy || giving} onClick={() => void start().then((started) => { if (started) close(); })}>{busy ? 'Opening…' : 'Open in agent workspace'}</button>
          </>}
          <button type="button" className="hp-btn" data-testid="close-template" onClick={close}>Close</button>
        </header>
        {/* allow-scripts alone: the page runs in an origin of its own and cannot reach the app. */}
        <iframe ref={frame} src={at(page.slug, `${file}.html`)} aria-label={page.name} sandbox="allow-scripts" onLoad={(e) => { e.currentTarget.dataset.ready = ''; }} />
      </div>
    </dialog>
  );
}

export function Templates({
  ctx,
  starters,
}: {
  readonly ctx: V4Ctx;
  readonly starters?: readonly WorkspaceStarter[] | null;
}) {
  const [fetched, setFetched] = useState<readonly WorkspaceStarter[]>([]);
  const [kind, setKind] = useState<Page>('index');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<WorkspaceStarter | null>(null);
  const userLib = useUserLibrary();
  useEffect(() => {
    if (starters !== undefined) return;
    void window.islx?.listStarters?.().then((rows) => setFetched(rows as readonly WorkspaceStarter[]), (e) => ctx.toast(errText(e), 'error'));
  }, [starters]);
  const pages = (starters ?? fetched).filter((s) => s.kind === 'landing');
  if (!pages.length) return starters === null ? <p className="hp-none" role="status">Reading…</p> : null;
  const needle = q.trim().toLowerCase();
  const matches = (p: WorkspaceStarter) => !needle || [p.name, p.tagline, p.category, p.slug].join(' ').toLowerCase().includes(needle);
  const shown = pages.filter((p) => isKind(p, kind) && matches(p));
  const togglePin = (page: WorkspaceStarter) => {
    const file = fileOf(page, kind);
    const added = userLib.toggle(starterToTemplateLibraryItem(page, kind, file));
    ctx.toast(added ? `Added ${page.name} to your Library.` : `Removed ${page.name} from your Library.`);
  };
  return (
    <section className="hp-card tl-wall tl-templates" aria-label="Templates">
      <header>
        <div><h2>Templates</h2><p>Finished pages. Preview live, start a project, or add to your Library</p></div>
        <div className="tl-head-controls">
          <input type="search" className="tl-search" data-testid="tools-templates-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search templates" aria-label="Search templates" />
          <div className="mc-switch" role="group" aria-label="Kind of page">{PAGES.map(([id, label]) => (
            <button key={id} type="button" aria-pressed={kind === id} data-testid={`templates-${id}`} onClick={() => setKind(id)}>{label}<small>{pages.filter((p) => isKind(p, id) && matches(p)).length}</small></button>
          ))}</div>
        </div>
      </header>
      {shown.length ? (
        <div className="tl-sites-wall">{shown.map((page, i) => (
          <Card
            key={`${kind}-${page.slug}`}
            page={page}
            kind={kind}
            file={fileOf(page, kind)}
            span={gridSpan(i, shown.length, kind === 'index' && !needle ? 2 : 0)}
            ctx={ctx}
            inLibrary={userLib.has(templateLibraryKey(kind, page.slug))}
            toggleLibrary={() => togglePin(page)}
            open={() => setOpen(page)}
          />
        ))}</div>
      ) : (
        <p className="hp-none" role="status">Nothing here matches “{q.trim()}”.</p>
      )}
      {open ? <Preview page={open} kind={kind} file={fileOf(open, kind)} ctx={ctx} close={() => setOpen(null)} /> : null}
    </section>
  );
}
