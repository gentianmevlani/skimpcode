/**
 * The two controls every maker's panel shares (owner, 2026-11-16): the box the owner tells Morf what to do in, and the
 * style picker (a small page drawn in each style, the one in use ticked). Plain, on the desktop's glass, in its tokens.
 */
import { useState, type CSSProperties, type FormEvent, type ReactElement } from 'react';

import './maker-kit.css';
import './paper.css';

export interface TalkBoxProps {
  /** The panel's own name for the box (tests and assistive tech read it). */
  readonly label?: string;
  readonly placeholder: string;
  /** Things to say, as chips that fill the box. */
  readonly examples: readonly string[];
  /** What Morf said last. */
  readonly said: string | null;
  readonly busy: boolean;
  /** Resolves false to keep the words in the box (a change waiting to be kept can be asked again). */
  onTalk(words: string): void | boolean | Promise<void | boolean>;
}

export function TalkBox({ label = 'What to change', placeholder, examples, said, busy, onTalk }: TalkBoxProps): ReactElement {
  const [words, setWords] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const w = words.trim();
    if (!w || busy) return;
    void Promise.resolve(onTalk(w)).then((done) => { if (done !== false) setWords(''); });
  };
  return (
    <section className="wsmk__section wsmk-talk" aria-labelledby="wsmk-talk-title">
      <h3 id="wsmk-talk-title" className="wsmk__label">Tell SkimpCode</h3>
      <form className="wsmk__ask" onSubmit={submit}>
        <input className="wsmk__input" aria-label={label} placeholder={placeholder} value={words} maxLength={2000} onChange={(e) => setWords(e.target.value)} />
        <button type="submit" className="wsmk__button wsmk__button--primary" data-step="ask" disabled={!words.trim() || busy}>{busy ? 'On it…' : 'Do it'}</button>
      </form>
      <div className="wsmk-talk__chips" aria-label="Things to say">
        {examples.map((x) => <button key={x} type="button" className="wsmk-talk__chip" onClick={() => setWords(x)}>{x}</button>)}
      </div>
      {said ? <p className="wsmk__morf" role="status">{said}</p> : null}
    </section>
  );
}

export interface StyleChoice { readonly id: string; readonly name: string; readonly blurb: string }

export interface StylePickerProps {
  readonly title: string;
  readonly kind: 'invoice' | 'schedule';
  readonly styles: readonly StyleChoice[];
  readonly value: string;
  /** The brand's colour toned for white paper, for the little pages; ink when there is none. */
  readonly accent?: string | null;
  onPick(id: string): void;
}

/** Each style as a small page, drawn in CSS (maker-kit.css), so the owner sees the shape before picking. */
export function StylePicker({ title, kind, styles, value, accent, onPick }: StylePickerProps): ReactElement {
  const now = styles.find((s) => s.id === value) ?? styles[0]!;
  return (
    <section className="wsmk__section" aria-label={title}>
      <h3 className="wsmk__label">{title}</h3>
      <div className="wsst" role="radiogroup" aria-label={title} data-kind={kind} style={accent ? ({ '--wsst-accent': accent } as CSSProperties) : undefined}>
        {styles.map((s) => (
          <button key={s.id} type="button" role="radio" aria-checked={s.id === value} className="wsst__pick" data-style-pick={s.id} onClick={() => onPick(s.id)}>
            <span className="wsst__paper" data-kind={kind} data-style={s.id} aria-hidden="true"><i /><i /><i /><i /><i /></span>
            <span className="wsst__name">{s.name}</span>
          </button>
        ))}
      </div>
      <p className="wsmk__hint">{now.blurb}.</p>
    </section>
  );
}
