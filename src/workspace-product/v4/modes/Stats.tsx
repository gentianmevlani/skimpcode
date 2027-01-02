/**
 * Home › Stats: who leads in AI, read live from public boards. Language models come from OpenRouter (with Artificial Analysis and Design
 * Arena scores), voice, video, image and music from Artificial Analysis, coding harnesses from Hugging Face. The charts are in StatCharts.tsx.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { AiStatsSnapshot, MediaBoardId } from '../../../../shared/ai-stats';
import type { HarnessBoard } from '../../../../shared/tools';
import { islxDesktop, useOpenRouterCatalog, type OpenRouterModel } from '../desktop';
import { uniqueModels } from '../home/usage-insights';
import { errText, type V4Ctx } from '../model';
import { ago } from '../ui';
import { Harnesses, ModelMap } from './Instruments';
import { ArenaBoard, BenchTable, Labs, makerOf, Mark, MediaBoard, mediaScore, nameOf, Race, scoreOf, SmartMap } from './StatCharts';
import { Tinted } from './Tinted';
import './stats.css';

const CATEGORIES = [
  ['all', 'All'],
  ['llms', 'Language'],
  ['harnesses', 'Harnesses'],
  ['voice', 'Voice'],
  ['video', 'Video'],
  ['image', 'Image'],
  ['music', 'Music'],
] as const;

type CategoryId = (typeof CATEGORIES)[number][0];

const MEDIA = ['voice', 'video', 'image', 'music'] as const;
const AUTO_REFRESH_MS = 30 * 60_000;

interface Leader { readonly label: string; readonly category: CategoryId; readonly first?: readonly [name: string, maker: string, figure: string]; readonly next?: readonly [name: string, figure: string] }

export function Stats({ ctx }: { readonly ctx: V4Ctx }) {
  const [category, setCategory] = useState<CategoryId>('all');
  const [query, setQuery] = useState('');
  const [openOnly, setOpenOnly] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [media, setMedia] = useState<AiStatsSnapshot | null>(null);
  const [mediaLoading, setMediaLoading] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [harnessBoard, setHarnessBoard] = useState<HarnessBoard | null>(null);
  const { models: catalog, error: llmError, reload: refreshCatalog } = useOpenRouterCatalog(true);
  const llmLoading = catalog === null && !llmError;

  const loadMedia = useCallback((force = false) => {
    const ask = islxDesktop()?.components;
    if (!ask) {
      setMediaError('Live media leaderboards load in the SkimpCode desktop app.');
      return;
    }
    setMediaLoading(true);
    setMediaError(null);
    void ask('stats', force ? { force: true } : undefined)
      .then((snap) => { setMedia(snap); })
      .catch((err) => { setMediaError(errText(err)); })
      .finally(() => { setMediaLoading(false); });
  }, []);

  useEffect(() => { loadMedia(false); }, [loadMedia]);

  // Keep Stats live while open and whenever the user returns to the window.
  useEffect(() => {
    const timer = setInterval(() => {
      if (!document.hidden) {
        loadMedia(false);
        refreshCatalog();
      }
    }, AUTO_REFRESH_MS);
    const onFocus = () => {
      if (!media || Date.now() - media.fetchedAt > 15 * 60_000) {
        loadMedia(false);
        refreshCatalog();
      }
    };
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [loadMedia, refreshCatalog, media]);

  const refreshAll = () => {
    setRefreshNonce((n) => n + 1);
    loadMedia(true);
    refreshCatalog();
  };

  const models = useMemo(() => uniqueModels(catalog ?? []), [catalog]);
  const needle = query.trim().toLowerCase();
  const keep = useCallback((m: OpenRouterModel) => (!openOnly || Boolean(m.openWeight)) && (!needle || `${m.name} ${m.id}`.toLowerCase().includes(needle)), [openOnly, needle]);

  const leaders = useMemo<readonly Leader[]>(() => {
    const model = (label: string, id: 'intelligence' | 'coding_agent', open = false): Leader => {
      const [a, b] = models.filter((m) => scoreOf(m, id) !== undefined && (!open || m.openWeight)).sort((x, y) => scoreOf(y, id)! - scoreOf(x, id)!);
      return { label, category: 'llms', first: a && [nameOf(a), makerOf(a), `${scoreOf(a, id)} of 100`], next: b && [nameOf(b), `${scoreOf(b, id)}`] };
    };
    const made = (label: string, category: CategoryId, id: MediaBoardId): Leader => {
      const board = media?.boards.find((b) => b.id === id), [a, b] = board?.items ?? [];
      return { label, category, first: board && a && [a.name, a.creator, board.higherIsBetter ? `${mediaScore(board, a)} Elo` : `${mediaScore(board, a)} wrong`], next: board && b && [b.name, mediaScore(board, b)] };
    };
    const [h, h2] = harnessBoard?.items ?? [], solved = (n: number) => `${(n * 100).toFixed(1)}%`;
    return [
      model('Smartest', 'intelligence'),
      model('Smartest with open weights', 'intelligence', true),
      model('Coding as an agent', 'coding_agent'),
      { label: 'Coding harness', category: 'harnesses', first: h && [h.name, h.maker, `${solved(h.solved)} solved`], next: h2 && [h2.name, solved(h2.solved)] },
      made('Text to speech', 'voice', 'tts'),
      made('Speech to text', 'voice', 'stt'),
      made('Text to video', 'video', 't2v'),
      made('Text to image', 'image', 't2i'),
      made('Image editing', 'image', 'image-edit'),
      made('Music', 'music', 'music'),
    ];
  }, [models, harnessBoard, media]);

  const busy = mediaLoading || llmLoading;
  const empty = llmError ? 'The model scores could not be reached. Press Refresh to try again.' : 'Reading the latest scores…';
  const shows = (cat: CategoryId) => category === 'all' || category === cat;

  return (
    <Tinted className="st" data-testid="home-stats">
      <div className="st-head">
        <div>
          <h1>AI Stats</h1>
          <p>Who leads in language, code, voice, video, images and music, and by how much. {busy ? 'Reading the latest…' : media?.fetchedAt ? `Updated ${ago(new Date(media.fetchedAt).toISOString()) === 'now' ? 'just now' : `${ago(new Date(media.fetchedAt).toISOString())} ago`}.` : ''}</p>
        </div>
        <div className="st-controls">
          <input type="search" className="tl-search" data-testid="stats-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search models or labs" aria-label="Search models or labs" />
          <button type="button" className="hp-btn" aria-pressed={openOnly} data-testid="stats-open-only" title="Only models whose weights anyone can download" onClick={() => setOpenOnly((v) => !v)}>Open weights</button>
          <button type="button" className="hp-btn is-main" disabled={busy} data-testid="stats-refresh" onClick={refreshAll}>{busy ? 'Refreshing…' : 'Refresh'}</button>
        </div>
      </div>

      <div className="mc-switch st-cats" role="group" aria-label="Kinds of AI">
        {CATEGORIES.map(([id, label]) => <button key={id} type="button" aria-pressed={category === id} data-testid={`stats-cat-${id}`} onClick={() => setCategory(id)}>{label}</button>)}
      </div>

      {category === 'all' ? (
        <section className="hp-card st-leaders" aria-label="Who leads now">
          {leaders.map(({ label, category: to, first, next }) => (
            <button key={label} type="button" disabled={!first} onClick={() => setCategory(to)}>
              <small>{label}</small>
              {first ? <><span><Mark of={first[1]} /><strong title={`${first[0]} by ${first[1]}`}>{first[0]}</strong></span><b>{first[2]}</b>{next ? <small title={next[0]}>Then {next[0]}, {next[1]}</small> : null}</> : <span><strong>{busy ? 'Reading…' : 'Not available'}</strong></span>}
            </button>
          ))}
        </section>
      ) : null}

      {shows('llms') ? (
        <div className="st-section" data-testid="stats-section-llms">
          <SmartMap models={models} keep={keep} ctx={ctx} empty={empty} />
          <div className="st-pair"><Race models={models} empty={empty} /><Labs models={models} empty={empty} /></div>
          <BenchTable models={models} keep={keep} ctx={ctx} empty={empty} />
          <ArenaBoard models={models} keep={keep} empty={empty} />
          <ModelMap ctx={ctx} refreshNonce={refreshNonce} />
        </div>
      ) : null}

      {shows('harnesses') ? <div className="st-section" data-testid="stats-section-harnesses"><Harnesses refreshNonce={refreshNonce} onLoaded={setHarnessBoard} /></div> : null}

      {MEDIA.filter(shows).map((group) => {
        const boards = media?.boards.filter((b) => b.group === group) ?? [];
        return (
          <div key={group} className="st-section" data-testid={`stats-section-${group}`}>
            {boards.length ? <div className="st-pair">{boards.map((b) => <MediaBoard key={b.id} board={b} query={query} openOnly={openOnly} onRetry={() => loadMedia(true)} />)}</div>
              : <section className="hp-card st-card"><header><div><h2>{CATEGORIES.find(([id]) => id === group)![1]}</h2></div></header><p className="hp-none" role="status">{mediaError ? <>{mediaError} <button type="button" onClick={() => loadMedia(true)}>Try again</button></> : 'Reading the latest results…'}</p></section>}
          </div>
        );
      })}
    </Tinted>
  );
}
