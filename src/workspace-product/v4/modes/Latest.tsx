/** Home › Latest: today's briefing, then the week's repositories, skills and plugins, then Product Hunt beside Hugging Face, Hacker News, hackathons and bounties. */
import { useEffect, useState, type ReactNode } from 'react';
import type { SpaceInfo } from '../../../../shared/tools';
import { PUBLIC_FEED_HOME, type PublicFeedId, type PublicItem } from '../../../../shared/feeds/public-feeds';
import { MAX_INTERESTS, type Briefing } from '../../../../shared/feeds/briefing';
import { compact } from '../home/charts';
import { islxDesktop } from '../desktop';
import { errText } from '../model';
import { Icon } from '../ui';
import { ago, openStory, usePublicFeed } from '../home/public-widgets';
import './pages.css';

const usd = (n: number) => `$${compact(n).replace(/\.0(?=[MB]$)/, '')}`;

/** The story's picture, or its first letter while there is none. */
function Picture({ item }: { readonly item: PublicItem }) {
  return item.image?.startsWith('data:image/')
    ? <img className="hp-pic" src={item.image} alt="" draggable={false} />
    : <span className="hp-pic" aria-hidden="true">{item.title.replace(/^The /, '')[0]}</span>;
}

function Section({ id, title, className, note, children }: {
  readonly id: PublicFeedId; readonly title: string; readonly className: string; readonly note?: string;
  readonly children: (items: readonly PublicItem[]) => ReactNode;
}) {
  const { read, retry } = usePublicFeed(id);
  return (
    <section className={`hp-card ${className}`} aria-label={title}>
      <header>
        <h2>{title}</h2>
        {note ? <p>{note}</p> : null}
        <button type="button" className="mc-quiet" onClick={() => openStory(PUBLIC_FEED_HOME[id])}>See all</button>
      </header>
      {!read ? <p className="hp-none" role="status">Reading…</p>
        : !read.ok ? <p className="hp-none">{read.message} <button type="button" onClick={retry}>Try again</button></p>
        : read.items.length ? children(read.items) : <p className="hp-none">Nothing listed right now.</p>}
    </section>
  );
}

/** One line of a list: whose it is, what it is, and the number it is ranked by. */
function Row({ item, sub, figure, unit }: { readonly item: PublicItem; readonly sub?: string; readonly figure?: string; readonly unit?: string }) {
  return (
    <li>
      <button type="button" className="nf-row" title={item.meta || undefined} onClick={() => openStory(item.url)}>
        <Picture item={item} />
        <span><strong>{item.title}</strong><small>{sub}</small></span>
        <span className="nf-figure">{figure ? <b>{figure}</b> : null}{unit ? <small>{unit}</small> : null}</span>
      </button>
    </li>
  );
}

/** A repository's name reads as a name: its owner sits apart, quietly. */
const nameOf = (repo: PublicItem) => { const [owner = '', ...rest] = repo.title.split('/'); return { owner, name: rest.join('/') || owner }; };

function Lead({ item }: { readonly item: PublicItem }) {
  const { owner, name } = nameOf(item);
  return (
    <button type="button" className="nf-lead" onClick={() => openStory(item.url)}>
      {item.thumb?.startsWith('data:image/') ? <img className="nf-cover" src={item.thumb} alt="" draggable={false} /> : <span className="nf-cover"><Picture item={item} /></span>}
      <span className="nf-lead__words">
        <small>{owner}</small>
        <strong>{name}</strong>
        <span>{item.meta}</span>
        <span className="nf-stars"><Icon name="star" /><b>{(item.points ?? 0).toLocaleString()}</b><small>{['new stars', item.domain].filter(Boolean).join(' · ')}</small></span>
      </span>
    </button>
  );
}

const INSTALLS = 5;
/** A short list by installs: whose it is, and how many have it. */
function Installs({ id, title, note }: { readonly id: 'skills' | 'plugins'; readonly title: string; readonly note: string }) {
  return (
    <Section id={id} title={title} note={note} className="nf-list">
      {(items) => <ol>{items.slice(0, INSTALLS).map((i) => <Row key={i.id} item={i} sub={i.domain ?? i.meta} figure={compact(i.points ?? 0)} />)}</ol>}
    </Section>
  );
}

const ROWS = 6;
/** Hugging Face's own names for the colors on a Space's card. */
const SPACE = { red: '#ef4444', yellow: '#eab308', green: '#22c55e', blue: '#3b82f6', indigo: '#6366f1', purple: '#a855f7', pink: '#ec4899', gray: '#6b7280' } as Record<string, string>;
function Spaces() {
  const [all, setAll] = useState<readonly SpaceInfo[] | null>(null);
  const [problem, setProblem] = useState('');
  const load = () => { setProblem(''); const ask = islxDesktop()?.components; if (ask) void ask('spaces').then(setAll, (e) => setProblem(errText(e))); else setProblem('This works in the SkimpCode app.'); };
  useEffect(load, []);
  return (
    <section className="hp-card nf-launches" aria-label="Trending on Hugging Face">
      <header><h2>Trending on Hugging Face</h2><p>Tools to try in the browser</p><a className="mc-quiet" href="https://huggingface.co/spaces" target="_blank" rel="noreferrer">See all</a></header>
      {all ? (
        <ol>{all.slice(0, ROWS).map((s) => (
          <li key={s.id}>
            <a href={`https://huggingface.co/spaces/${s.id}`} target="_blank" rel="noreferrer">
              <span className="hp-pic" aria-hidden="true" style={{ background: `linear-gradient(135deg, ${SPACE[s.from]}, ${SPACE[s.to]})` }}>{s.emoji || s.title[0]}</span>
              <span><strong>{s.title}</strong>{s.about ? <span>{s.about}</span> : null}<small>{`${s.likes.toLocaleString()} likes · by ${s.id.split('/')[0]}`}</small></span>
            </a>
          </li>
        ))}</ol>
      ) : <p className="hp-none" role="status">{problem ? <>{problem} <button type="button" onClick={load}>Try again</button></> : 'Reading…'}</p>}
    </section>
  );
}

/** What is worth reading today, chosen and summed up by the person's own agent. Written only when they ask, since it uses their plan. */
function Brief() {
  const desk = islxDesktop();
  const [brief, setBrief] = useState<Briefing | null>(null);
  const [interests, setInterests] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  useEffect(() => { void desk?.briefing?.().then((b) => { setBrief(b); setInterests(b.interests); }, (e) => setProblem(errText(e))); }, [desk]);
  if (!desk?.briefingWrite) return null;
  const write = async () => {
    setBusy(true); setProblem('');
    try { setBrief(await desk.briefingWrite!(interests)); } catch (e) { setProblem(errText(e)); } finally { setBusy(false); }
  };
  return (
    <section className="hp-card nf-brief" aria-label="Daily briefing" aria-busy={busy}>
      <header>
        <h2>Daily briefing</h2>
        <p>{brief?.at ? `${brief.stories.length} of ${brief.read} stories · written ${ago(brief.at)} ago` : 'The stories worth reading, picked and summed up by your own agent'}</p>
      </header>
      <form onSubmit={(e) => { e.preventDefault(); if (!busy) void write(); }}>
        <input type="text" aria-label="What you follow" placeholder="What do you follow? For example: local models, Rust, web security" maxLength={MAX_INTERESTS} value={interests} onChange={(e) => setInterests(e.target.value)} />
        <button type="submit" className="hp-btn is-main" disabled={busy}>{busy ? 'Writing…' : brief?.at ? 'Write a new one' : 'Write today’s briefing'}</button>
      </form>
      {problem ? <p className="hp-none" role="alert">{problem}</p>
        : busy ? <p className="hp-none" role="status">Reading the sources, then asking your agent. This can take a minute or two.</p> : null}
      {brief?.at && !brief.stories.length ? <p className="hp-none">Nothing scored high enough this time.</p> : null}
      {brief?.stories.length ? (
        <ol>{brief.stories.map((s) => (
          <li key={s.url}>
            <b aria-label={`Score ${s.score} out of 10`}>{s.score}</b>
            <button type="button" onClick={() => openStory(s.url)}>
              <strong>{s.title}</strong>
              <span>{s.summary}</span>
              {s.why ? <span>{s.why}</span> : null}
              <small>{[[s.source, ...s.also].join(', '), ago(s.at)].filter(Boolean).join(' · ')}</small>
            </button>
          </li>
        ))}</ol>
      ) : null}
    </section>
  );
}

export function Latest() {
  return (
    <div className="hp nf" data-testid="home-latest">
      <Brief />
      <Section id="repos" title="Top repositories this week" note="By new stars on GitHub" className="nf-front">
        {(items) => (
          <>
            <Lead item={items[0]!} />
            <ol className="nf-ranked">{items.slice(1, 15).map((i) => <Row key={i.id} item={{ ...i, title: nameOf(i).name }} sub={i.meta || nameOf(i).owner} figure={(i.points ?? 0).toLocaleString()} unit={i.domain} />)}</ol>
          </>
        )}
      </Section>
      <div className="nf-side">
        <Installs id="skills" title="Top skills" note="Installs on skills.sh" />
        <Installs id="plugins" title="Top plugins" note="Installs in Claude Code" />
      </div>

      <div className="nf-pair">
        <Section id="launches" title="Product Hunt" note="Newest apps first" className="nf-launches">
          {(items) => (
            <ol>{items.slice(0, ROWS).map((i) => (
              <li key={i.id}>
                <button type="button" onClick={() => openStory(i.url)}>
                  <Picture item={i} />
                  <span><strong>{i.title}</strong><span>{i.meta}</span><small>{[i.at ? ago(i.at) : '', i.domain ? `by ${i.domain}` : ''].filter(Boolean).join(' · ')}</small></span>
                </button>
              </li>
            ))}</ol>
          )}
        </Section>
        <Spaces />
      </div>

      <Section id="news" title="Hacker News" className="nf-hn">
        {(items) => (
          <ol>{items.slice(0, 10).map((i, n) => (
            <li key={i.id}>
              <b>{n + 1}</b>
              <button type="button" onClick={() => openStory(i.url)}>
                <strong>{i.title}</strong>
                <small>{[i.domain, i.points != null ? `${i.points} points` : ''].filter(Boolean).join(' · ')}</small>
              </button>
              {i.discuss ? <button type="button" className="mc-quiet" onClick={() => openStory(i.discuss!)} aria-label={`${i.comments ?? 0} comments on ${i.title}`}>{i.comments ?? 0}<small> comments</small></button> : null}
            </li>
          ))}</ol>
        )}
      </Section>

      <div className="nf-pair">
        <Section id="hackathons" title="Hackathons" note="Open on Devpost" className="nf-list">
          {(items) => <ol>{items.slice(0, ROWS).map((i) => <Row key={i.id} item={i} sub={[i.left, i.registrations ? `${i.registrations.toLocaleString()} joined` : ''].filter(Boolean).join(' · ')} {...(i.prizeUsd ? { figure: usd(i.prizeUsd) } : { unit: 'No cash prize' })} />)}</ol>}
        </Section>
        <Section id="immunefi" title="Bug bounties" note="Largest payouts on Immunefi" className="nf-list">
          {(items) => <ol>{items.slice(0, ROWS).map((i) => <Row key={i.id} item={i} sub={i.meta} figure={usd(i.prizeUsd ?? 0)} />)}</ol>}
        </Section>
      </div>
    </div>
  );
}
