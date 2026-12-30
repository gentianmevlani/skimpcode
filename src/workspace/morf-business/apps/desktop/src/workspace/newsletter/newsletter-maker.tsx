/**
 * The Newsletter maker (owner, 2026-11-15, wave 1): the owner picks a topic, or "what's new", and says what's in it; Morf
 * drafts a branded email newsletter on the board, on the owner's AI plan, as a card they revise in words and can save as
 * a PDF or HTML; the email's own words are theirs to change when they send it. Then it goes to the customers through Mail, one personal email each, after the owner saw the
 * list, the count and the email (SendToCustomers.tsx), or it is copied as an email for another tool. A sample business
 * never sends.
 */
import { useEffect, useState, type ReactElement } from 'react';
import { Newspaper } from 'lucide-react';

import { makerOf, registerMaker, type MakerViewProps } from '../makers';
import { docsHub, exportDocument, readDocument } from './comms-flow';
import { NEWSLETTER_TOPICS, newsletterPicturePrompt, newsletterPrompt } from './newsletter-flow';
import { SendToCustomers } from './SendToCustomers';
import { useBusinessKind, useMadeDocuments } from './use-made-documents';
import '../invoice/invoice-maker.css';
import './comms.css';

type View = 'write' | 'send';

function NewsletterPanel({ ctx }: MakerViewProps): ReactElement {
  const made = useMadeDocuments(ctx.scope, 'newsletter');
  const kind = useBusinessKind(ctx.store);
  const [view, setView] = useState<View>('write');
  const [topic, setTopic] = useState<string>(NEWSLETTER_TOPICS[0]);
  const [facts, setFacts] = useState('');
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const doc = made.docs.find((d) => d.id === pickedId) ?? made.docs[0] ?? null;
  const docKey = doc ? `${doc.id}:${doc.updatedAt}` : 'none';
  const [email, setEmail] = useState<{ readonly key: string; readonly subject: string; readonly body: string } | null>(null);

  // On Send, the newsletter's words become the email, and again whenever Morf revises it.
  useEffect(() => {
    if (view !== 'send' || email?.key === docKey) return undefined;
    if (!doc) { setEmail({ key: docKey, subject: '', body: '' }); return undefined; }
    let live = true;
    void readDocument(ctx.canvas, doc.id).then((r) => {
      if (!live) return;
      if (!r.ok) setSaid(r.say);
      setEmail(r.ok ? { key: docKey, subject: r.title, body: r.words } : { key: docKey, subject: doc.title, body: '' });
    });
    return () => { live = false; };
  }, [view, docKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const ask = { businessName: ctx.businessName, kind, accent: ctx.brand?.accent ?? null, topic, facts };
  const draftIt = () => {
    ctx.draft(newsletterPrompt(ask), 'document');
    setSaid('SkimpCode is drafting it on the board. Select it there and tell SkimpCode what to change.');
  };
  const save = async (format: 'pdf' | 'html') => {
    if (!doc || saving) return;
    setSaving(true);
    setSaid(await exportDocument(docsHub(), doc.id, format) || null);
    setSaving(false);
  };

  return (
    <div className="wsmk" data-maker-panel="newsletter">
      <header className="wsmk__head">
        <h2 className="wsmk__title">Newsletter</h2>
        <div className="wscomms__tabs" role="group" aria-label="Newsletter steps">
          <button type="button" aria-pressed={view === 'write'} data-view="write" onClick={() => setView('write')}>Write it</button>
          <button type="button" aria-pressed={view === 'send'} data-view="send" onClick={() => setView('send')}>Send it</button>
        </div>
        {ctx.sample ? <p className="wsmk__note">A sample business with made-up customers: you can draft newsletters here, but nothing is sent.</p> : null}
      </header>

      {view === 'write' ? (
        <>
          <section className="wsmk__section" aria-labelledby="wsnews-topic">
            <h3 id="wsnews-topic" className="wsmk__label">What’s it about?</h3>
            <div className="wscomms__chips" role="group" aria-label="Topics">
              {NEWSLETTER_TOPICS.map((t) => (
                <button key={t} type="button" className="wscomms__chip" aria-pressed={topic === t} onClick={() => setTopic(t)}>{t}</button>
              ))}
            </div>
            <input className="wsmk__input" aria-label="Topic" placeholder="Or type a topic" value={topic} maxLength={120} onChange={(e) => setTopic(e.target.value)} />
          </section>
          <section className="wsmk__section" aria-labelledby="wsnews-facts">
            <h3 id="wsnews-facts" className="wsmk__label">What should it say?</h3>
            <textarea
              className="wsmk__input wsmk__words"
              aria-label="What should it say"
              placeholder={'New hours from Dec 1: 8 to 6\nGift cards are in for the holidays\nThanks for a great year'}
              value={facts}
              maxLength={1_600}
              onChange={(e) => setFacts(e.target.value)}
            />
            <p className="wsmk__hint">SkimpCode uses only what you write here, so nothing in it is made up.</p>
          </section>
          <div className="wsmk__steps">
            <button type="button" className="wsmk__button wsmk__button--primary" data-step="draft" disabled={made.writing} onClick={draftIt}>
              {made.writing ? 'SkimpCode is writing it…' : doc ? 'Draft a new one' : 'Draft it'}
            </button>
            {made.pictures ? (
              <button type="button" className="wsmk__button" data-step="picture" disabled={made.writing} onClick={() => { ctx.draft(newsletterPicturePrompt(ask), 'image'); setSaid('SkimpCode is making a picture for it on the board.'); }}>
                Make a picture for it
              </button>
            ) : null}
          </div>
          {made.pictures === false ? <p className="wsmk__hint">Pictures need your own OpenAI key. Without one, the newsletter is words and your colours.</p> : null}

          {doc ? (
            <section className="wsmk__section" aria-labelledby="wsnews-doc">
              <h3 id="wsnews-doc" className="wsmk__label">Your newsletter</h3>
              {made.docs.length > 1 ? (
                <select className="wsmk__input" aria-label="Which newsletter" value={doc.id} onChange={(e) => setPickedId(e.target.value)}>
                  {made.docs.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
                </select>
              ) : <div className="wscomms__doc" data-doc={doc.id}><strong>{doc.title}</strong></div>}
              <p className="wsmk__hint">To change it, select it on the board and tell SkimpCode what to change. The email’s words are yours to change when you send it.</p>
              <div className="wsmk__steps">
                <button type="button" className="wsmk__button" data-step="pdf" disabled={saving} onClick={() => void save('pdf')}>Save PDF…</button>
                <button type="button" className="wsmk__button" data-step="html" disabled={saving} onClick={() => void save('html')}>Save HTML…</button>
                <button type="button" className="wsmk__button wsmk__button--primary" data-step="to-send" onClick={() => setView('send')}>Email it to customers</button>
              </div>
            </section>
          ) : null}
        </>
      ) : (
        <>
          {!doc ? <p className="wsmk__hint">No newsletter drafted yet. Write the email here, or draft one first under Write it.</p> : null}
          {email ? (
            <SendToCustomers
              ctx={ctx}
              what="newsletter"
              subject={email.subject}
              body={email.body}
              seedKey={email.key}
              attachable={doc ? { id: doc.id, title: doc.title } : null}
              attachByDefault
            />
          ) : <p className="wsmk__hint">Reading your newsletter…</p>}
        </>
      )}
      {said ? <p className="wsmk__said" role="status">{said}</p> : null}
    </div>
  );
}

registerMaker({
  ...makerOf('newsletter'),
  icon: Newspaper,
  Panel: NewsletterPanel,
});
