/**
 * The Campaign maker (owner, 2026-11-15, wave 1): the owner says the goal and the dates; Morf plans a short run, a few
 * dated posts on the networks they have connected (X, LinkedIn, Reddit) and an email if they want one, and writes the
 * words on the owner's AI plan. The run is pinned on the board as a timeline of cards, day by day, each one editable.
 * "Post now" goes through Home's posting path, which main confirms in its own dialog, one post at a time; "Remind me"
 * adds it to the Mac's Reminders instead, after main asks. Nothing posts by itself, and a sample business never posts.
 * Facebook and Instagram are coming later. The rules are all in campaign-flow.ts and posting.ts.
 */
import { useEffect, useState, useSyncExternalStore, type FormEvent, type ReactElement } from 'react';
import { Target } from 'lucide-react';

import type { SocialNetwork, SocialState } from '../../../shared/social-feeds';
import { createStore } from '../../widget-runtime/registry';
import { makerOf, registerMaker, type MakerContext, type MakerViewProps } from '../makers';
import { commsStorage, documentParts, readDocument } from '../newsletter/comms-flow';
import { SendToCustomers } from '../newsletter/SendToCustomers';
import { useBusinessKind, useMadeDocuments } from '../newsletter/use-made-documents';
import {
  applyWords, campaignPrompt, dayLabel, editEmail, editPost, isoDay, loadCampaign, markPosted, markReminded, MOMENT_WORDS, planRun,
  postDraft, reminderFor, saveCampaign, timeline, type Campaign, type CampaignPost,
} from './campaign-flow';
import { COMING_LATER, networkName, networkStates, postLimit, postNow, POST_NETWORKS, reminderHub, remindMe, socialHub, stateWords } from './posting';
import '../invoice/invoice-maker.css';
import '../newsletter/comms.css';
import './campaign.css';

/** How wide the timeline is on the board: three days of cards. */
export const CAMPAIGN_DOCUMENT_WIDTH = 900;

// ── The campaign in hand and what is happening to it, per business: the panel and the timeline read the same ─────────

const kept = createStore<Readonly<Record<string, Campaign | null>>>({});
function useCampaign(scope: string): [Campaign | null, (next: Campaign | null) => void] {
  const all = useSyncExternalStore(kept.subscribe, kept.get, kept.get);
  const campaign = scope in all ? all[scope]! : loadCampaign(commsStorage(), scope);
  return [campaign, (next) => { saveCampaign(commsStorage(), scope, next); kept.set((now) => ({ ...now, [scope]: next })); }];
}

interface Ui {
  /** The card whose post or reminder is going now: one at a time. */
  readonly busy: string | null;
  /** What happened to each card, by id. */
  readonly notes: Readonly<Record<string, string>>;
  /** The panel shows the email's send. */
  readonly sending: boolean;
}
const NO_UI: Ui = { busy: null, notes: {}, sending: false };
const uis = createStore<Readonly<Record<string, Ui>>>({});
function useUi(scope: string): [Ui, (patch: Partial<Ui> | ((now: Ui) => Partial<Ui>)) => void] {
  const all = useSyncExternalStore(uis.subscribe, uis.get, uis.get);
  return [all[scope] ?? NO_UI, (patch) => uis.set((now) => {
    const was = now[scope] ?? NO_UI;
    return { ...now, [scope]: { ...was, ...(typeof patch === 'function' ? patch(was) : patch) } };
  })];
}

/** Tests only: forget what the panel and the timeline held in memory. */
export function resetCampaignMaker(): void { kept.set({}); uis.set({}); }

// ── The timeline on the board ────────────────────────────────────────────────────────────────────────────────────────

function CampaignDocument({ ctx }: MakerViewProps): ReactElement {
  const [campaign, setCampaign] = useCampaign(ctx.scope);
  const [ui, setUi] = useUi(ctx.scope);
  if (!campaign) {
    return (
      <div className="wscamp wscamp--empty" data-campaign="">
        <h2 className="wscamp__goal">Campaign</h2>
        <p className="wscamp__hint">Say what it’s for and when on the right. SkimpCode lays the posts out here, day by day, for you to read and change.</p>
      </div>
    );
  }
  // Read fresh at each press: the card may have just been edited.
  const current = (id: string) => loadCampaign(commsStorage(), ctx.scope)?.posts.find((p) => p.id === id) ?? null;
  const act = async (id: string, work: () => Promise<{ readonly ok: boolean; readonly say: string; readonly url?: string | null }>, done: (c: Campaign, url: string | null) => Campaign) => {
    if (ui.busy) return;
    setUi({ busy: id });
    const r = await work();
    setUi((now) => ({ busy: null, notes: { ...now.notes, [id]: r.say } }));
    if (r.ok) {
      const latest = loadCampaign(commsStorage(), ctx.scope);
      if (latest) setCampaign(done(latest, r.url ?? null));
      ctx.say(r.say);
    }
  };
  const post = (p: CampaignPost) => void act(p.id, async () => {
    const now = current(p.id) ?? p;
    return postNow(socialHub(), postDraft(now), ctx.sample);
  }, (c, url) => markPosted(c, p.id, url, new Date().toISOString()));
  const remind = (p: CampaignPost) => void act(p.id, async () => remindMe(reminderHub(), reminderFor(campaign, current(p.id) ?? p), ctx.sample), (c) => markReminded(c, p.id));

  return (
    <div className="wscamp" data-campaign={campaign.goal}>
      <header className="wscamp__head">
        <h2 className="wscamp__goal">{campaign.goal}</h2>
        <p className="wscamp__hint">{dayLabel(campaign.start)} to {dayLabel(campaign.end)}</p>
      </header>
      <ol className="wscamp__days">
        {timeline(campaign).map(({ day, posts, email }) => (
          <li key={day} className="wscamp__day" data-day={day}>
            <h3 className="wscamp__date">{dayLabel(day)}</h3>
            {posts.map((p) => <PostCard key={p.id} ctx={ctx} campaign={campaign} post={p} ui={ui} onEdit={(patch) => setCampaign(editPost(campaign, p.id, patch))} onPost={() => post(p)} onRemind={() => remind(p)} />)}
            {email && campaign.email ? (
              <article className="wscamp__card wscamp__card--email" data-post="email">
                <header className="wscamp__card-head"><strong>Email</strong><span>To your customers</span></header>
                <input className="wsmk__input" aria-label="Email subject" placeholder={campaign.asked ? 'SkimpCode is writing the subject…' : 'Subject'} value={campaign.email.subject} maxLength={200} onChange={(e) => setCampaign(editEmail(campaign, { subject: e.target.value.replace(/[\r\n]+/g, ' ') }))} />
                <textarea className="wsmk__input wscamp__text" aria-label="The email" placeholder={campaign.asked ? 'SkimpCode is writing this…' : 'Write the email'} value={campaign.email.body} maxLength={18_000} onChange={(e) => setCampaign(editEmail(campaign, { body: e.target.value }))} />
                <div className="wscamp__actions">
                  <button type="button" className="wsmk__button" data-step="email" disabled={!campaign.email.body.trim()} onClick={() => setUi({ sending: true })}>Send to customers…</button>
                </div>
              </article>
            ) : null}
          </li>
        ))}
      </ol>
      <p className="wscamp__hint">Nothing posts by itself. Post now asks you once more, showing the words, before anything goes out.</p>
    </div>
  );
}

function PostCard({ ctx, campaign, post: p, ui, onEdit, onPost, onRemind }: { ctx: MakerContext; campaign: Campaign; post: CampaignPost; ui: Ui; onEdit(patch: Partial<Pick<CampaignPost, 'text' | 'subreddit' | 'title'>>): void; onPost(): void; onRemind(): void }): ReactElement {
  const limit = postLimit(p.network);
  const length = p.text.trim().length;
  const busy = ui.busy !== null;
  const note = ui.notes[p.id];
  const done = p.posted !== null;
  return (
    <article className="wscamp__card" data-post={p.id} data-network={p.network} data-posted={done ? '' : undefined}>
      <header className="wscamp__card-head"><strong>{networkName(p.network)}</strong><span>{MOMENT_WORDS[p.moment]}</span></header>
      {p.network === 'reddit' ? (
        <>
          <input className="wsmk__input" aria-label={`Subreddit for ${dayLabel(p.day)}`} placeholder="Subreddit (your town’s, say)" value={p.subreddit} maxLength={24} disabled={done} onChange={(e) => onEdit({ subreddit: e.target.value })} />
          <input className="wsmk__input" aria-label={`Reddit title for ${dayLabel(p.day)}`} placeholder="Title" value={p.title} maxLength={300} disabled={done} onChange={(e) => onEdit({ title: e.target.value })} />
        </>
      ) : null}
      <textarea
        className="wsmk__input wscamp__text"
        aria-label={`${networkName(p.network)} post for ${dayLabel(p.day)}`}
        placeholder={campaign.asked ? 'SkimpCode is writing this…' : 'Write the post'}
        value={p.text}
        maxLength={limit}
        disabled={done}
        onChange={(e) => onEdit({ text: e.target.value })}
      />
      <p className="wscamp__count" data-over={length > limit ? '' : undefined}>{length} / {limit.toLocaleString()}</p>
      <div className="wscamp__actions">
        <button type="button" className="wsmk__button wsmk__button--primary" data-step="post-now" disabled={busy || done || !length || ctx.sample} onClick={onPost}>
          {done ? 'Posted' : ui.busy === p.id ? 'Posting…' : 'Post now…'}
        </button>
        <button type="button" className="wsmk__button" data-step="remind" disabled={busy || done || p.reminded || ctx.sample} onClick={onRemind}>
          {p.reminded ? 'In Reminders' : 'Remind me…'}
        </button>
      </div>
      {p.url ? <a className="wsmk__link" href={p.url} target="_blank" rel="noreferrer">See the post</a> : null}
      {note ? <p className="wscamp__note" role="status">{note}</p> : null}
    </article>
  );
}

// ── The panel beside the board ────────────────────────────────────────────────────────────────────────────────────────

type States = Readonly<Record<SocialNetwork, { readonly state: SocialState; readonly message?: string }>>;

function CampaignPanel({ ctx }: MakerViewProps): ReactElement {
  const [campaign, setCampaign] = useCampaign(ctx.scope);
  const [ui, setUi] = useUi(ctx.scope);
  const made = useMadeDocuments(ctx.scope, 'campaign');
  const kind = useBusinessKind(ctx.store);
  const [said, setSaid] = useState<string | null>(null);
  const ask = (c: Campaign) => {
    ctx.draft(campaignPrompt(c, { businessName: ctx.businessName, kind, accent: ctx.brand?.accent ?? null }), 'document');
    setCampaign({ ...c, asked: new Date().toISOString() });
    setSaid('SkimpCode is writing the posts. They land on the board as a plan, and you put them on the cards with one press.');
  };

  if (campaign?.email && ui.sending) {
    return (
      <div className="wsmk" data-maker-panel="campaign">
        <header className="wsmk__head">
          <h2 className="wsmk__title">Campaign email</h2>
          <button type="button" className="wsmk__link" onClick={() => setUi({ sending: false })}>Back to the plan</button>
        </header>
        <SendToCustomers ctx={ctx} what="email" subject={campaign.email.subject} body={campaign.email.body} seedKey={`${campaign.email.subject}|${campaign.email.body}`} attachable={null} attachByDefault={false} />
      </div>
    );
  }
  if (!campaign) return <NewCampaign ctx={ctx} onPlanned={ask} />;
  return (
    <div className="wsmk" data-maker-panel="campaign">
      <CampaignSteps ctx={ctx} campaign={campaign} setCampaign={setCampaign} made={made} onAsk={ask} said={said} setSaid={setSaid} onEmail={() => setUi({ sending: true })} />
    </div>
  );
}

function NewCampaign({ ctx, onPlanned }: { ctx: MakerContext; onPlanned(c: Campaign): void }): ReactElement {
  const today = isoDay(new Date());
  const inAWeek = (() => { const d = new Date(); d.setDate(d.getDate() + 7); return isoDay(d); })();
  const [goal, setGoal] = useState('');
  const [details, setDetails] = useState('');
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState(inAWeek);
  const [states, setStates] = useState<States | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<SocialNetwork>>(new Set());
  const [email, setEmail] = useState(true);
  const [said, setSaid] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void networkStates(socialHub()).then((s) => {
      if (!live) return;
      setStates(s);
      setPicked(new Set(POST_NETWORKS.filter((n) => s[n].state === 'connected')));
    });
    return () => { live = false; };
  }, []);

  const plan = (e: FormEvent) => {
    e.preventDefault();
    const run = planRun({ goal, details, start, end, networks: [...picked], email }, today);
    if ('problem' in run) { setSaid(run.problem); return; }
    setSaid(null);
    onPlanned(run);
  };

  return (
    <form className="wsmk" data-maker-panel="campaign" onSubmit={plan}>
      <header className="wsmk__head">
        <h2 className="wsmk__title">New campaign</h2>
        {ctx.sample ? <p className="wsmk__note">A sample business: you can plan a campaign here, but nothing is posted or sent.</p> : null}
      </header>
      <section className="wsmk__section" aria-labelledby="wscamp-goal">
        <h3 id="wscamp-goal" className="wsmk__label">What’s it for?</h3>
        <input className="wsmk__input" aria-label="What it's for" placeholder="Fill Tuesday slots, launch the fall menu…" value={goal} maxLength={200} onChange={(e) => setGoal(e.target.value)} />
        <textarea className="wsmk__input wsmk__words" aria-label="Anything SkimpCode should know" placeholder={'Anything SkimpCode should know: an offer, a price, how to book\n(SkimpCode uses only what you write)'} value={details} maxLength={800} onChange={(e) => setDetails(e.target.value)} />
      </section>
      <section className="wsmk__section" aria-labelledby="wscamp-when">
        <h3 id="wscamp-when" className="wsmk__label">When</h3>
        <div className="wscamp__dates">
          <label className="wsmk__field"><span>Starts</span><input className="wsmk__input" type="date" aria-label="Starts" value={start} min={today} onChange={(e) => setStart(e.target.value)} /></label>
          <label className="wsmk__field"><span>Ends</span><input className="wsmk__input" type="date" aria-label="Ends" value={end} min={start || today} onChange={(e) => setEnd(e.target.value)} /></label>
        </div>
      </section>
      <section className="wsmk__section" aria-labelledby="wscamp-where">
        <h3 id="wscamp-where" className="wsmk__label">Where</h3>
        {states === null ? <p className="wsmk__hint">Checking your accounts…</p> : (
          <>
            <div className="wscomms__chips" role="group" aria-label="Where to post">
              {POST_NETWORKS.map((n) => (
                <button key={n} type="button" className="wscomms__chip" data-network={n} aria-pressed={picked.has(n)} disabled={states[n].state !== 'connected'}
                  onClick={() => setPicked((now) => { const next = new Set(now); if (!next.delete(n)) next.add(n); return next; })}>{networkName(n)}</button>
              ))}
              <button type="button" className="wscomms__chip" data-network="email" aria-pressed={email} onClick={() => setEmail((on) => !on)}>Email to customers</button>
            </div>
            {POST_NETWORKS.filter((n) => states[n].state !== 'connected').map((n) => (
              <p key={n} className="wsmk__hint">
                {networkName(n)}: {stateWords(n, states[n])}
                {states[n].state === 'not-connected' ? <> <button type="button" className="wsmk__link" onClick={() => void socialHub()?.connect(n)}>Connect</button></> : null}
              </p>
            ))}
            <p className="wsmk__hint">{COMING_LATER}</p>
          </>
        )}
      </section>
      <footer className="wsmk__foot">
        <button type="submit" className="wsmk__button wsmk__button--primary" data-step="plan" disabled={!goal.trim()}>Plan it with SkimpCode</button>
        {said ? <p className="wsmk__said" role="status">{said}</p> : null}
      </footer>
    </form>
  );
}

function CampaignSteps({ ctx, campaign, setCampaign, made, onAsk, said, setSaid, onEmail }: {
  ctx: MakerContext; campaign: Campaign; setCampaign(next: Campaign | null): void; made: ReturnType<typeof useMadeDocuments>;
  onAsk(c: Campaign): void; said: string | null; setSaid(line: string | null): void; onEmail(): void;
}): ReactElement {
  const [reading, setReading] = useState(false);
  const [startOver, setStartOver] = useState(false);
  const doc = made.docs[0] ?? null;
  const docKey = doc ? `${doc.id}:${doc.updatedAt}` : null;
  const fresh = Boolean(docKey && campaign.asked && docKey !== campaign.used && doc!.updatedAt >= campaign.asked);
  const posted = campaign.posts.filter((p) => p.posted).length;

  const useWords = async () => {
    if (!doc || !docKey || reading) return;
    setReading(true);
    const r = await readDocument(ctx.canvas, doc.id);
    setReading(false);
    if (!r.ok) { setSaid(r.say); return; }
    const { campaign: next, filled } = applyWords(campaign, documentParts(r.html), docKey);
    setCampaign(next);
    setSaid(filled
      ? `Put SkimpCode’s words on ${filled} ${filled === 1 ? 'card' : 'cards'}. Read each one before you post it.`
      : 'SkimpCode’s plan didn’t mark the posts, so nothing changed. Write them on the cards, or ask SkimpCode again.');
  };

  return (
    <>
      <header className="wsmk__head">
        <h2 className="wsmk__title">{campaign.goal}</h2>
        <p className="wsmk__hint">{dayLabel(campaign.start)} to {dayLabel(campaign.end)} · {campaign.posts.length} {campaign.posts.length === 1 ? 'post' : 'posts'}{campaign.email ? ' and an email' : ''}{posted ? ` · ${posted} posted` : ''}</p>
        {ctx.sample ? <p className="wsmk__note">A sample business: nothing is posted or sent.</p> : null}
      </header>
      <section className="wsmk__section" aria-labelledby="wscamp-words">
        <h3 id="wscamp-words" className="wsmk__label">SkimpCode’s words</h3>
        {made.writing ? <p className="wsmk__hint">SkimpCode is writing the posts on the board…</p>
          : fresh ? (
            <>
              <p className="wsmk__hint">SkimpCode’s plan is on the board. Put its words on the cards; any card you changed stays as you wrote it.</p>
              <div className="wsmk__steps"><button type="button" className="wsmk__button wsmk__button--primary" data-step="use-words" disabled={reading} onClick={() => void useWords()}>{reading ? 'Reading it…' : 'Use SkimpCode’s words'}</button></div>
            </>
          ) : campaign.used ? <p className="wsmk__hint">The cards have SkimpCode’s words. Change any of them on the board.</p>
            : <p className="wsmk__hint">Write the posts on the cards, or ask SkimpCode to write them.</p>}
        <div className="wsmk__steps">
          <button type="button" className="wsmk__button" data-step="ask" disabled={made.writing} onClick={() => onAsk(campaign)}>{campaign.asked ? 'Ask SkimpCode again' : 'Ask SkimpCode to write them'}</button>
        </div>
      </section>
      <section className="wsmk__section" aria-labelledby="wscamp-out">
        <h3 id="wscamp-out" className="wsmk__label">Going out</h3>
        <p className="wsmk__hint">Each post is on the board, by day. Post now asks you once more, showing the words, before anything goes out; Remind me puts it in your Reminders instead. Nothing posts by itself.</p>
        {campaign.email ? <div className="wsmk__steps"><button type="button" className="wsmk__button" data-step="email" disabled={!campaign.email.body.trim()} onClick={onEmail}>Send the email…</button></div> : null}
        <p className="wsmk__hint">{COMING_LATER}</p>
      </section>
      {said ? <p className="wsmk__said" role="status">{said}</p> : null}
      <footer className="wsmk__foot">
        {startOver ? (
          <div className="wsmk__confirm" role="alertdialog" aria-modal="false" aria-labelledby="wscamp-over">
            <p id="wscamp-over">Start a new campaign? These cards are cleared from the board; anything already posted stays posted.</p>
            <div className="wsmk__confirm-actions">
              <button type="button" className="wsmk__button wsmk__button--primary" onClick={() => { setCampaign(null); setSaid(null); setStartOver(false); }}>Start over</button>
              <button type="button" className="wsmk__button" onClick={() => setStartOver(false)}>Keep this one</button>
            </div>
          </div>
        ) : <button type="button" className="wsmk__link" data-step="new" onClick={() => setStartOver(true)}>Start a new campaign</button>}
      </footer>
    </>
  );
}

registerMaker({
  ...makerOf('campaign'),
  icon: Target,
  outputs: ['save', 'pdf', 'email'],
  Panel: CampaignPanel,
  Document: CampaignDocument,
  documentWidth: CAMPAIGN_DOCUMENT_WIDTH,
});
