/*
 * Marketplace tab of Abilities: browse the plugin marketplaces Claude Code installed on this machine, draft SkimpCode
 * versions on demand and install items into the open project. The catalog is browsed, never routed: only what a
 * project installs is offered to its agents. Service: packages/exo-reflexes/src/absorb-marketplace.mjs.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { islxDesktop, type DownloadedSkill, type MarketplaceCatalog, type MarketplaceInstall, type MarketplaceListing, type MarketplaceVariant } from './desktop';
import { assuranceCopy, filterListings, marketplaceTitle, hasIslx, isVerified, verificationLine, voteLine, type MarketStatus, type MarketType } from './marketplace-filter';
import { errText, type V4Ctx } from './model';
import { Icon, Tag, ago } from './ui';
import { ViewTabs } from './workspace-views';

const PAGE = 100;
const MARKDOWN = new Set(['skill', 'command', 'agent']);
const TYPES: readonly MarketType[] = ['all', 'skill', 'agent', 'command', 'hook'];
/** What people add by hand first; hooks, which run by themselves, last. */
const KIND_ORDER = ['skill', 'command', 'agent', 'mcp', 'hook'];
const kindRank = (l: MarketplaceListing) => (KIND_ORDER.indexOf(l.from) + KIND_ORDER.length) % KIND_ORDER.length;
const KIND: Record<string, string> = { skill: 'Skill', command: 'Command', agent: 'Agent', hook: 'Hook' };
const TYPE_LABEL: Record<MarketType, string> = { all: 'All types', skill: 'Skills', agent: 'Agents', command: 'Commands', hook: 'Hooks' };
const STATUS_LABEL: Record<MarketStatus, string> = { all: 'Any status', 'has-islx': 'Has SkimpCode version', verified: 'Verified equivalent', 'original-only': 'Original only' };
const VARIANT_LABEL: Record<MarketplaceVariant, string> = { original: 'Original', islx: 'SkimpCode version' };

export function MarketplaceView({ ctx }: { readonly ctx: V4Ctx }) {
  const d = islxDesktop();
  const project = ctx.snap.project.repoPath && ctx.snap.project.repoPath !== '.' ? ctx.snap.project.repoPath : null;
  const [catalog, setCatalog] = useState<MarketplaceCatalog | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [view, setView] = useState<'browse' | 'installed' | 'download'>('browse');
  const [url, setUrl] = useState('');
  const [preview, setPreview] = useState<DownloadedSkill | null>(null);
  const [downloadError, setDownloadError] = useState('');
  const [q, setQ] = useState('');
  const [marketplace, setMarketplace] = useState('all');
  const [type, setType] = useState<MarketType>('all');
  const [status, setStatus] = useState<MarketStatus>('all');
  const [more, setMore] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [selId, setSelId] = useState<string | null>(null);
  const [installs, setInstalls] = useState<readonly MarketplaceInstall[]>([]);
  const [converting, setConverting] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  const load = async (rescan = false) => {
    if (!d?.marketplaceListCatalog) return;
    setLoading(true);
    try {
      setCatalog(await d.marketplaceListCatalog(rescan));
      setLoadError(null);
    } catch (e) {
      setLoadError(errText(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!project || !d?.marketplaceListInstalled) { setInstalls([]); return; }
    void d.marketplaceListInstalled(project).then(
      (r) => { setInstalls(r.ok ? r.installs : []); if (!r.ok) ctx.toast(r.error); },
      (e) => { setInstalls([]); ctx.toast(errText(e)); },
    );
  }, [project]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setLimit(PAGE), [q, marketplace, type, status]);

  const listings = catalog?.listings ?? [];
  const byId = useMemo(() => new Map(listings.map((l) => [l.id, l])), [listings]);
  const list = useMemo(() => {
    const found = filterListings(listings, { q, marketplace, type, status });
    return type === 'all' ? found.sort((a, b) => kindRank(a) - kindRank(b)) : found;
  }, [listings, q, marketplace, type, status]);
  const shown = list.slice(0, limit);
  const sel = shown.find((l) => l.id === selId) ?? shown[0];

  if (!d?.marketplaceListCatalog) {
    return <div className="empty mk-empty">The marketplace reads your installed plugin marketplaces through the desktop app.</div>;
  }

  const replace = (next: MarketplaceListing) =>
    setCatalog((c) => (c ? { ...c, listings: c.listings.map((l) => (l.id === next.id ? next : l)) } : c));

  const convert = async (l: MarketplaceListing) => {
    if (!d.marketplaceConvert || converting.has(l.id)) return;
    setConverting((s) => new Set(s).add(l.id));
    try {
      const r = await d.marketplaceConvert(l.id);
      if (r.ok) {
        replace(r.listing);
        ctx.toast(r.listing.islx.kind === 'none' ? `${marketplaceTitle(l.name)}: kept as the original. ${r.listing.islx.reason ?? ''}`.trim() : `${marketplaceTitle(l.name)}: SkimpCode version drafted.`);
      } else ctx.toast(r.error, 'error');
    } catch (e) {
      ctx.toast(errText(e));
    } finally {
      setConverting((s) => { const n = new Set(s); n.delete(l.id); return n; });
    }
  };

  const download = async () => {
    if (busy || !d.marketplacePreviewDownload) return;
    setBusy('download');
    setDownloadError('');
    setPreview(null);
    try {
      const result = await d.marketplacePreviewDownload(url.trim());
      if (result.ok) setPreview(result.skill);
      else setDownloadError(result.error);
    } catch (e) {
      setDownloadError(errText(e));
    } finally {
      setBusy(null);
    }
  };

  const install = async (l: Pick<MarketplaceListing, 'id' | 'name'>, variant: MarketplaceVariant) => {
    if (!project || !d.marketplaceInstall) return;
    setBusy(l.id);
    try {
      const r = await d.marketplaceInstall(project, l.id, variant);
      if (r.ok) {
        setInstalls(r.installs);
        if (l.id === preview?.id) { setPreview(null); setUrl(''); setView('installed'); }
        ctx.toast(`Installed ${marketplaceTitle(l.name)} (${VARIANT_LABEL[variant]}) in ${ctx.snap.project.name}.`); }
      else ctx.toast(r.error, 'error');
    } catch (e) {
      ctx.toast(errText(e));
    } finally {
      setBusy(null);
    }
  };

  const uninstall = async (id: string, name: string) => {
    if (!project || !d.marketplaceUninstall) return;
    setBusy(id);
    try {
      const r = await d.marketplaceUninstall(project, id);
      if (r.ok) { setInstalls(r.installs); ctx.toast(`Removed ${name} from ${ctx.snap.project.name}.`); }
      else ctx.toast(r.error, 'error');
    } catch (e) {
      ctx.toast(errText(e));
    } finally {
      setBusy(null);
    }
  };

  // Arrow keys move the selection through the visible rows; focus follows (roving tabindex).
  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End'];
    if (!keys.includes(e.key) || !shown.length) return;
    e.preventDefault();
    const i = Math.max(0, shown.findIndex((l) => l.id === sel?.id));
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? shown.length - 1 : Math.min(shown.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)));
    const id = shown[next]!.id;
    setSelId(id);
    listRef.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`)?.focus();
  };

  const installed = (id: string) => installs.find((i) => i.id === id);

  return (
    <>
      <div className="mk-bar">
        <ViewTabs label="Marketplace view" prefix="market" current={view} select={setView} items={[
          ['browse', 'Browse'],
          ['installed', installs.length ? `Installed (${installs.length})` : 'Installed'],
          ...(d.marketplacePreviewDownload ? [['download', 'From GitHub'] as const] : []),
        ]} />
        <span className="tiny muted" role="status">{loading ? 'Looking for new plugins…' : ''}</span>
        <button type="button" className="icon-btn" aria-label="Look for new plugins" title={catalog ? `Look for new plugins. ${catalog.marketplaces.length} marketplaces read ${ago(catalog.scannedAt)}.` : 'Look for new plugins'} disabled={loading} onClick={() => void load(true)}>
          <Icon name="refresh" />
        </button>
      </div>

      {view === 'download' ? (
        <section className="mk-installed mk-download">
          <h3>Add a skill from GitHub</h3>
          <p>Paste a public link to a SKILL.md with numbered steps, or an ExoSkill JSON file. You see what it says before you install it.</p>
          <form onSubmit={e => { e.preventDefault(); void download(); }}>
            <input className="v4-input" type="url" aria-label="GitHub skill URL" placeholder="https://github.com/owner/repo/blob/main/skill.json"
              value={url} disabled={Boolean(busy)} onChange={e => { setUrl(e.target.value); setPreview(null); setDownloadError(''); }} />
            <button type="submit" className="btn" disabled={Boolean(busy) || !url.trim()}>{busy === 'download' ? 'Reading it…' : 'Show it'}</button>
          </form>
          {downloadError ? <p role="alert">{downloadError}</p> : null}
          {preview ? (
            <article>
              <h3>/{preview.name} <Tag>Unverified</Tag></h3>
              <small>{preview.source}</small>
              <p>{preview.summary}</p>
              <ol>{preview.steps.map((step, n) => <li key={n}>{step}</li>)}</ol>
              <p>Only these instructions are saved. Start a request with <code>/{preview.name}</code> to share them with your agent. Review any actions it proposes.</p>
              {project ? (
                <button type="button" className="btn primary" disabled={Boolean(busy) || Boolean(installed(preview.id)) || !d.marketplaceInstall} onClick={() => void install(preview, 'islx')}>
                  {installed(preview.id) ? 'Installed' : `Install in ${ctx.snap.project.name}`}
                </button>
              ) : <p>Open a project to install this skill.</p>}
            </article>
          ) : null}
        </section>
      ) : view === 'browse' ? (
        <>
          <div className="mk-filters">
            <div className="ab-search">
              <Icon name="search" />
              <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${listings.length ? `${listings.length.toLocaleString()} ` : ''}plugins and skills`} aria-label="Search the marketplace" />
            </div>
            <select aria-label="Type" value={type} onChange={(e) => setType(e.target.value as MarketType)}>
              {TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
            </select>
            {more ? <>
              <select aria-label="Marketplace" value={marketplace} onChange={(e) => setMarketplace(e.target.value)}>
                <option value="all">All marketplaces</option>
                {(catalog?.marketplaces ?? []).map((m) => (
                  <option key={m.name} value={m.name}>{marketplaceTitle(m.name)}</option>
                ))}
              </select>
              <select aria-label="SkimpCode version" value={status} onChange={(e) => setStatus(e.target.value as MarketStatus)}>
                {(Object.keys(STATUS_LABEL) as MarketStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
              </select>
            </> : <button type="button" className="btn" onClick={() => setMore(true)}>More filters</button>}
          </div>
          <div className="ab-body">
            <div className="ab-list" aria-busy={loading}>
              {loadError ? <div className="empty">Could not read the marketplaces: {loadError}</div> : null}
              {!loadError && catalog && listings.length === 0 ? <div className="empty">No plugins found on this Mac. Use From GitHub to add a skill.</div> : null}
              {!loadError && catalog && listings.length > 0 && list.length === 0 ? <div className="empty">Nothing matches these filters.</div> : null}
              {!catalog && !loadError ? <div className="empty">Reading marketplaces…</div> : null}
              <div ref={listRef} role="listbox" aria-label="Marketplace listings" onKeyDown={onListKey}>
              {shown.map((l) => (
                <button
                  key={l.id}
                  data-id={l.id}
                  type="button"
                  role="option"
                  aria-selected={l.id === sel?.id}
                  tabIndex={l.id === sel?.id ? 0 : -1}
                  className={`ab-row mk-row ${l.id === sel?.id ? 'active' : ''}`}
                  onClick={() => setSelId(l.id)}
                >
                  <span className="stretch">
                    <b>{marketplaceTitle(l.name)}</b>
                    <small>{l.from === 'hook' ? 'Runs by itself while Claude Code works.' : l.summary || 'No description.'}</small>
                  </span>
                  <span className="mk-kind">{installed(l.id) ? <Tag tone="green">Installed</Tag> : KIND[l.from] ?? l.from}</span>
                </button>
              ))}
              </div>
              {list.length > shown.length ? (
                <button type="button" className="btn small mk-more" onClick={() => setLimit((n) => n + PAGE)}>
                  Show {Math.min(PAGE, list.length - shown.length)} more of {(list.length - shown.length).toLocaleString()}
                </button>
              ) : null}
            </div>
            {sel ? (
              <ListingDetail
                l={sel}
                project={project}
                projectName={ctx.snap.project.name}
                installedAs={installed(sel.id)?.variant}
                converting={converting.has(sel.id)}
                busy={busy === sel.id}
                onConvert={() => void convert(sel)}
                onInstall={(v) => void install(sel, v)}
                onUninstall={() => void uninstall(sel.id, marketplaceTitle(sel.name))}
              />
            ) : null}
          </div>
        </>
      ) : (
        <div className="mk-installed">
          {!project ? <div className="empty">Open a project to install marketplace items into it.</div> : null}
          {project && installs.length === 0 ? <div className="empty">Nothing installed in {ctx.snap.project.name} yet.</div> : null}
          {installs.map((i) => {
            const l = byId.get(i.id);
            const name = marketplaceTitle(l?.name ?? i.id.split('/').at(-1) ?? i.id);
            return (
              <div key={i.id} className="mk-inst">
                <span className="stretch">
                  <b>{name}</b>
                  <small>{l ? `${marketplaceTitle(l.pluginId)} · ${marketplaceTitle(l.marketplace)}` : i.source ? `GitHub · /${i.definition?.skillId}` : 'Local install'} · installed {ago(i.installedAt)}</small>
                </span>
                <Tag tone={i.variant === 'islx' ? 'violet' : ''}>{VARIANT_LABEL[i.variant]}</Tag>
                <button type="button" className="btn small" disabled={busy === i.id} aria-label={`Uninstall ${name}`} onClick={() => void uninstall(i.id, name)}>
                  {busy === i.id ? 'Removing…' : 'Uninstall'}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

function ListingDetail({
  l,
  project,
  projectName,
  installedAs,
  converting,
  busy,
  onConvert,
  onInstall,
  onUninstall,
}: {
  readonly l: MarketplaceListing;
  readonly project: string | null;
  readonly projectName: string;
  readonly installedAs?: MarketplaceVariant;
  readonly converting: boolean;
  readonly busy: boolean;
  readonly onConvert: () => void;
  readonly onInstall: (v: MarketplaceVariant) => void;
  readonly onUninstall: () => void;
}) {
  const [picked, setSide] = useState<MarketplaceVariant>('original');
  const islx = hasIslx(l);
  // Only model-classified drafts count; skills, commands and agents start without one.
  const canConvert = MARKDOWN.has(l.from) && !l.islx.docClass;
  const side = islx || canConvert ? picked : 'original';
  const t = l.touches;
  const touches = [
    t.scripts ? 'Scripts' : null,
    t.hooks.length ? `Hooks (${t.hooks.join(', ')})` : null,
    t.mcpServers.length ? `MCP servers (${t.mcpServers.join(', ')})` : null,
    t.network ? 'Network' : null,
  ].filter(Boolean);

  return (
    <aside className="ab-detail" aria-label={`${marketplaceTitle(l.name)} details`}>
      <div className="ab-detail-top">
        <div>
          <h3>{marketplaceTitle(l.name)}</h3>
          <span className="tiny muted">{KIND[l.from] ?? l.from} · {marketplaceTitle(l.pluginId)} · {marketplaceTitle(l.marketplace)}</span>
        </div>
      </div>

      {islx || canConvert ? <div className="seg mk-side" role="group" aria-label="Show version">
        {(['original', 'islx'] as const).map((v) => (
          <button key={v} type="button" aria-pressed={side === v} className={side === v ? 'active' : ''} onClick={() => setSide(v)}>
            {VARIANT_LABEL[v]}
          </button>
        ))}
      </div> : null}

      <div className="ab-actions">
        {canConvert && side === 'islx' ? (
          <button type="button" className="btn" disabled={converting} aria-busy={converting} onClick={onConvert}>
            <Icon name="spark" /> {converting ? 'Making it…' : 'Make one'}
          </button>
        ) : null}
        {installedAs ? (
          <>
            <Tag tone="accent">Installed · {VARIANT_LABEL[installedAs]}</Tag>
            <button type="button" className="btn" disabled={busy} onClick={onUninstall}>
              {busy ? 'Removing…' : 'Uninstall'}
            </button>
          </>
        ) : side === 'original' || islx ? (
          <button type="button" className="btn primary" disabled={!project || busy} title={project ? `Install into ${projectName}` : 'Open a project first'} onClick={() => onInstall(side)}>
            <Icon name="download" /> {busy ? 'Installing…' : 'Install'}
          </button>
        ) : null}
      </div>
      {!installedAs ? (
        <p className="tiny muted mk-note">
          {side === 'original' ? `Adds the whole ${marketplaceTitle(l.pluginId)} plugin to Claude Code in this project.`
            : islx ? `Gives any agent these steps when you ask for ${marketplaceTitle(l.name)}${l.from === 'hook' ? '' : ` or type /${l.name}`}.` : ''}
        </p>
      ) : null}
      {canConvert && side === 'islx' ? <p className="tiny muted mk-note">Takes three model calls on your plan, once.</p> : null}
      {!project ? <p className="tiny muted mk-note">Open a project to install this into it.</p> : null}

      {side === 'original' ? (
        <>
          <p className="ab-summary">{l.summary || 'No description.'}</p>
          <dl className="ab-facts">
            <dt>Can use</dt>
            <dd>{touches.length ? touches.join(' · ') : 'No scripts, hooks or MCP servers found'}</dd>
          </dl>
          <details className="view-more">
          <summary>Source and licence</summary>
          <dl className="ab-facts">
            <dt>Source</dt>
            <dd className="mono">{l.marketplace}/{l.source}</dd>
            <dt>Author</dt>
            <dd>{l.author ?? 'Not stated'}</dd>
            <dt>Licence</dt>
            <dd>{l.licence ?? 'Not stated'}</dd>
            {l.homepage ? (
              <>
                <dt>Homepage</dt>
                <dd className="mono">{l.homepage}</dd>
              </>
            ) : null}
          </dl>
          </details>
        </>
      ) : (
        <>
          <p className="ab-summary">
            {l.islx.kind === 'exoskill'
              ? 'Runs as an ExoSkill: the same instructions as numbered steps, each with a receipt.'
              : l.islx.kind === 'reflex'
                ? `Runs as a reflex on the plugin's hook events${t.hooks.length ? ` (${t.hooks.join(', ')})` : ''}.`
                : l.islx.status === 'not-converted'
                  ? 'There is no SkimpCode version yet. It would work with every agent, not only Claude Code.'
                  : `No SkimpCode version: kept as the original.${l.islx.reason ? ` ${l.islx.reason}` : ''}`}
          </p>
          {l.islx.steps.length ? (
            <ol className="ab-stages">
              {l.islx.steps.map((s, i) => (
                <li key={s.stepId}>
                  <span>{i + 1}</span>
                  <div className="stretch">{s.intent}</div>
                  {s.capabilityId ? <Tag tone="green">{s.capabilityId}</Tag> : null}
                </li>
              ))}
            </ol>
          ) : null}
          <dl className="ab-facts mk-facts">
            <dt>Doc class</dt>
            <dd>
              {voteLine(l.islx.docClass, l.islx.classVotes)}
              {l.islx.docClass ? (l.islx.classCached ? ' · from the stored decision' : ' · fresh classification') : ''}
            </dd>
            <dt>Assurance</dt>
            <dd>{isVerified(l) ? <Tag tone="green">Verified equivalent</Tag> : <Tag>Unverified</Tag>} <span className="muted">{assuranceCopy(l)}</span></dd>
            {l.islx.verification ? (
              <>
                <dt>Tested</dt>
                <dd>{verificationLine(l.islx.verification)}</dd>
              </>
            ) : null}
          </dl>
        </>
      )}
    </aside>
  );
}
