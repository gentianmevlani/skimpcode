/**
 * The Announcement maker (owner, 2026-11-15, wave 1): closed, new hours, something new, a price change, said once and
 * well. The owner says it in their words; Morf drafts a printable sign in the business's brand on the board. Then it goes
 * out three ways, each on the owner's press: the sign saved as a PDF or PNG, an email to the customers through the
 * Newsletter's send (the list, the count, the footer, one confirm, Stop), and a post on X, LinkedIn or Reddit through the
 * Campaign's posting path (main asks once more, showing the words). A sample business never sends or posts.
 */
import { useEffect, useState, type ReactElement } from 'react';
import { Megaphone } from 'lucide-react';

import type { SocialNetwork, SocialState } from '../../../shared/social-feeds';
import { makerOf, registerMaker, type MakerViewProps } from '../makers';
import { commsStorage, docsHub, readDocument } from '../newsletter/comms-flow';
import { SendToCustomers } from '../newsletter/SendToCustomers';
import { useBusinessKind, useMadeDocuments } from '../newsletter/use-made-documents';
import { COMING_LATER, networkName, networkStates, postLimit, postNow, POST_NETWORKS, SAMPLE_NOT_POSTED, socialHub, stateWords } from '../campaign/posting';
import { ANNOUNCEMENT_KINDS, kindOf, loadNotice, noticePost, noticeSubject, saveNotice, saveSign, signPrompt, type Notice } from './announcement-flow';
import '../invoice/invoice-maker.css';
import '../newsletter/comms.css';

type View = 'sign' | 'email' | 'post';
type States = Readonly<Record<SocialNetwork, { readonly state: SocialState; readonly message?: string }>>;

function AnnouncementPanel({ ctx }: MakerViewProps): ReactElement {
  const storage = commsStorage();
  const made = useMadeDocuments(ctx.scope, 'announcement');
  const kind = useBusinessKind(ctx.store);
  const [view, setView] = useState<View>('sign');
  const [notice, setNoticeState] = useState<Notice>(() => loadNotice(storage, ctx.scope));
  const [said, setSaid] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const doc = made.docs[0] ?? null;
  const setNotice = (next: Notice) => { setNoticeState(next); saveNotice(storage, ctx.scope, next); };

  const draftIt = () => {
    if (!notice.words.trim()) { setSaid(`Say what it’s about first, like “${kindOf(notice.kind).example}”`); return; }
    ctx.draft(signPrompt({ businessName: ctx.businessName, kind, accent: ctx.brand?.accent ?? null, notice }), 'document');
    setSaid('SkimpCode is drafting the sign on the board. Select it there to change anything.');
  };
  const save = async (format: 'pdf' | 'png') => {
    if (!doc || saving) return;
    setSaving(true);
    setSaid(await saveSign(docsHub(), doc.id, format) || null);
    setSaving(false);
  };

  return (
    <div className="wsmk" data-maker-panel="announcement">
      <header className="wsmk__head">
        <h2 className="wsmk__title">Announcement</h2>
        <div className="wscomms__tabs" role="group" aria-label="Announcement steps">
          <button type="button" aria-pressed={view === 'sign'} data-view="sign" onClick={() => setView('sign')}>Sign</button>
          <button type="button" aria-pressed={view === 'email'} data-view="email" onClick={() => setView('email')}>Email</button>
          <button type="button" aria-pressed={view === 'post'} data-view="post" onClick={() => setView('post')}>Post</button>
        </div>
        {ctx.sample ? <p className="wsmk__note">A sample business with made-up customers: you can draft here, but nothing is sent or posted.</p> : null}
      </header>

      {view === 'sign' ? (
        <>
          <section className="wsmk__section" aria-labelledby="wsann-kind">
            <h3 id="wsann-kind" className="wsmk__label">What’s happening?</h3>
            <div className="wscomms__chips" role="group" aria-label="Kind of announcement">
              {ANNOUNCEMENT_KINDS.map((k) => (
                <button key={k.id} type="button" className="wscomms__chip" aria-pressed={notice.kind === k.id} onClick={() => setNotice({ ...notice, kind: k.id })}>{k.label}</button>
              ))}
            </div>
            <textarea
              className="wsmk__input wsmk__words"
              aria-label="What it says"
              placeholder={kindOf(notice.kind).example}
              value={notice.words}
              maxLength={1_200}
              onChange={(e) => setNotice({ ...notice, words: e.target.value })}
            />
            <p className="wsmk__hint">Say the dates, times and prices exactly. SkimpCode uses only what you write.</p>
          </section>
          <div className="wsmk__steps">
            <button type="button" className="wsmk__button wsmk__button--primary" data-step="draft" disabled={made.writing} onClick={draftIt}>
              {made.writing ? 'SkimpCode is writing it…' : doc ? 'Draft a new sign' : 'Draft the sign'}
            </button>
          </div>
          {doc ? (
            <section className="wsmk__section" aria-labelledby="wsann-doc">
              <h3 id="wsann-doc" className="wsmk__label">Your sign</h3>
              <div className="wscomms__doc" data-doc={doc.id}><strong>{doc.title}</strong></div>
              <p className="wsmk__hint">To change it, select it on the board and tell SkimpCode what to change.</p>
              <div className="wsmk__steps">
                <button type="button" className="wsmk__button" data-step="pdf" disabled={saving} onClick={() => void save('pdf')}>Save PDF…</button>
                <button type="button" className="wsmk__button" data-step="png" disabled={saving} onClick={() => void save('png')}>Save PNG…</button>
              </div>
            </section>
          ) : null}
        </>
      ) : view === 'email' ? (
        <AnnouncementEmail ctx={ctx} notice={notice} doc={doc} />
      ) : (
        <AnnouncementPost ctx={ctx} notice={notice} fallbackTitle={doc?.title ?? kindOf(notice.kind).label} />
      )}
      {said ? <p className="wsmk__said" role="status">{said}</p> : null}
    </div>
  );
}

/** The email: the owner's words (or, with none, the sign's), to the customers through the Newsletter's send. */
function AnnouncementEmail({ ctx, notice, doc }: MakerViewProps & { notice: Notice; doc: { readonly id: string; readonly title: string; readonly updatedAt: string } | null }): ReactElement {
  const own = notice.words.trim();
  const [signWords, setSignWords] = useState<string | null>(own || !doc ? '' : null);
  useEffect(() => {
    if (own || !doc) { setSignWords(''); return undefined; }
    let live = true;
    void readDocument(ctx.canvas, doc.id).then((r) => { if (live) setSignWords(r.ok ? r.words : ''); });
    return () => { live = false; };
  }, [own, doc?.id, doc?.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  if (signWords === null) return <p className="wsmk__hint">Reading your sign…</p>;
  const body = own || signWords;
  return (
    <SendToCustomers
      ctx={ctx}
      what="announcement"
      subject={noticeSubject(body, doc?.title ?? kindOf(notice.kind).label)}
      body={body}
      seedKey={`${body}|${doc?.id ?? ''}`}
      attachable={doc ? { id: doc.id, title: doc.title } : null}
      attachByDefault={false}
    />
  );
}

/** The post: one network at a time, the words shown and editable; main asks once more before it is published. */
function AnnouncementPost({ ctx, notice, fallbackTitle }: MakerViewProps & { notice: Notice; fallbackTitle: string }): ReactElement {
  const [states, setStates] = useState<States | null>(null);
  const [network, setNetwork] = useState<SocialNetwork | null>(null);
  const [text, setText] = useState('');
  const [reddit, setReddit] = useState({ subreddit: '', title: noticeSubject(notice.words, fallbackTitle) });
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    void networkStates(socialHub()).then((s) => {
      if (!live) return;
      setStates(s);
      setNetwork((now) => now ?? POST_NETWORKS.find((n) => s[n].state === 'connected') ?? null);
    });
    return () => { live = false; };
  }, []);
  // The words start from the notice, fitted to the network picked.
  useEffect(() => { if (network) setText(noticePost(network, notice.words).text); }, [network, notice.words]);

  const post = async () => {
    if (!network || busy) return;
    setBusy(true);
    setSaid(null);
    const r = await postNow(socialHub(), noticePost(network, text, reddit), ctx.sample);
    setBusy(false);
    setSaid(r.say);
    if (r.ok) ctx.say(r.say);
  };

  if (ctx.sample) return <p className="wsmk__note">{SAMPLE_NOT_POSTED}</p>;
  return (
    <>
      <section className="wsmk__section" aria-labelledby="wsann-where">
        <h3 id="wsann-where" className="wsmk__label">Where</h3>
        {states === null ? <p className="wsmk__hint">Checking your accounts…</p> : (
          <>
            <div className="wscomms__chips" role="group" aria-label="Where to post">
              {POST_NETWORKS.map((n) => (
                <button key={n} type="button" className="wscomms__chip" data-network={n} aria-pressed={network === n} disabled={states[n].state !== 'connected'} onClick={() => setNetwork(n)}>{networkName(n)}</button>
              ))}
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
      {network ? (
        <section className="wsmk__section" aria-labelledby="wsann-post">
          <h3 id="wsann-post" className="wsmk__label">The post</h3>
          {network === 'reddit' ? (
            <>
              <input className="wsmk__input" aria-label="Subreddit" placeholder="Which subreddit (your town’s, say)" value={reddit.subreddit} maxLength={24} onChange={(e) => setReddit({ ...reddit, subreddit: e.target.value })} />
              <input className="wsmk__input" aria-label="Title" placeholder="Title" value={reddit.title} maxLength={300} onChange={(e) => setReddit({ ...reddit, title: e.target.value })} />
            </>
          ) : null}
          <textarea className="wsmk__input wsmk__words" aria-label="What it says" value={text} maxLength={postLimit(network)} onChange={(e) => setText(e.target.value)} />
          <p className="wsmk__hint">{text.trim().length} of {postLimit(network).toLocaleString()} characters. SkimpCode asks once more, showing these words, before anything is posted.</p>
          <div className="wsmk__steps">
            <button type="button" className="wsmk__button wsmk__button--primary" data-step="post" disabled={busy || !text.trim()} onClick={() => void post()}>
              {busy ? 'Posting…' : `Post to ${networkName(network)}…`}
            </button>
          </div>
        </section>
      ) : states && !POST_NETWORKS.some((n) => states[n].state === 'connected') ? <p className="wsmk__hint">Connect X, LinkedIn or Reddit to post from here.</p> : null}
      {said ? <p className="wsmk__said" role="status">{said}</p> : null}
    </>
  );
}

registerMaker({
  ...makerOf('announcement'),
  icon: Megaphone,
  outputs: ['save', 'png', 'pdf', 'email'],
  Panel: AnnouncementPanel,
});
