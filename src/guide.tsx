// Beginner guidance: plain-language glossary terms, "how it works" flows and "what happens next" callouts.
// One switch (top bar → Guide) hides all of it for people who already know the workflow.
import { createContext, useContext, useEffect, useId, useState, type ReactNode } from 'react';

const STORE = 'jargonaut.guide';
const read = (k: string, d: boolean) => { try { const v = localStorage.getItem(k); return v === null ? d : v === '1'; } catch { return d; } };
const write = (k: string, v: boolean) => { try { localStorage.setItem(k, v ? '1' : '0'); } catch { /* private mode */ } };

const GuideContext = createContext<{ on: boolean; toggle(): void }>({ on: true, toggle: () => undefined });
export function GuideProvider({ children }: { children: ReactNode }) {
  const [on, setOn] = useState(() => read(STORE, true));
  return <GuideContext.Provider value={{ on, toggle: () => setOn(v => { write(STORE, !v); return !v; }) }}>{children}</GuideContext.Provider>;
}
export const useGuide = () => useContext(GuideContext);

export function GuideToggle() {
  const { on, toggle } = useGuide();
  return <button className="guide-toggle" aria-pressed={on} onClick={toggle} title="Show or hide beginner explanations">
    <span className="guide-toggle__dot" aria-hidden="true" />Guide {on ? 'on' : 'off'}</button>;
}

export const GLOSSARY: Record<string, string> = {
  'Shadow Mode': 'Jargonaut never edits your real files directly. It works on a private copy first, checks the result, and only then asks you to publish.',
  stage: 'A private copy of the change, kept inside Jargonaut. Your real files are untouched while it exists.',
  ShipGate: 'The independent checker. It inspects the staged copy and answers SHIP (safe to publish) or refuses.',
  Volition: 'The approval gate. Each step that changes something needs your explicit yes, tied to that exact change.',
  publish: 'Move the verified result into place with one exclusive rename. Nothing is overwritten.',
  rollback: 'Undo a publication by moving the exact entry back, if nothing changed since.',
  worktree: 'An extra checkout of a Git repository in its own folder, often used by coding agents.',
  quarantine: 'Move a cache (node_modules) into retained recovery instead of deleting it. You can restore it later.',
  hibernate: 'Save a worktree as a portable archive (Git bundle + uncommitted changes) while keeping the folder.',
  scope: 'The folders you allow Jargonaut to read. It never looks outside them.',
  protected: 'Files or folders Jargonaut must never change, even inside the approved scope.',
  journal: 'A durable log written before every step, so an interrupted run can be recovered safely.',
  grant: 'The paths an agent may change in Agent shadow. Changes anywhere else are refused.',
  clone: 'A private copy of your project where an agent can work without touching the original.',
};

/** A word with a plain-English definition on hover or keyboard focus. */
export function Term({ k, children }: { k: keyof typeof GLOSSARY | string; children?: ReactNode }) {
  const { on } = useGuide();
  const id = useId();
  const text = GLOSSARY[k];
  if (!on || !text) return <>{children ?? k}</>;
  return <span className="term" tabIndex={0} aria-describedby={id}>{children ?? k}<span role="tooltip" id={id} className="term__tip">{text}</span></span>;
}

export interface FlowStep { readonly title: string; readonly body: ReactNode; readonly glyph: string }

/** Numbered flow diagram explaining a page's workflow. Collapsible per page. */
export function HowItWorks({ id, title, steps, active }: { id: string; title: string; steps: readonly FlowStep[]; active?: number }) {
  const { on } = useGuide();
  const key = `${STORE}.flow.${id}`;
  const [open, setOpen] = useState(() => read(key, true));
  useEffect(() => write(key, open), [key, open]);
  if (!on) return null;
  return (
    <section className={'flow' + (open ? '' : ' flow--closed')}>
      <button className="flow__head" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <span className="flow__badge">How it works</span><span className="flow__title">{title}</span>
        <span className="flow__chev" aria-hidden="true">{open ? '−' : '+'}</span>
      </button>
      {open ? <ol className="flow__steps">{steps.map((s, i) => (
        <li key={s.title} className="flow__step" data-active={active === i || undefined}>
          <span className="flow__num">{i + 1}</span>
          <span className="flow__glyph" aria-hidden="true">{s.glyph}</span>
          <strong>{s.title}</strong>
          <span className="flow__body">{s.body}</span>
        </li>))}</ol> : null}
    </section>
  );
}

/** Tells a beginner what the next button does and what it will not do. */
export function NextStep({ children, title = 'What happens next' }: { children: ReactNode; title?: string }) {
  const { on } = useGuide();
  if (!on) return null;
  return <div className="next-step" role="note"><span className="next-step__icon" aria-hidden="true">→</span><div><strong>{title}</strong><div>{children}</div></div></div>;
}
