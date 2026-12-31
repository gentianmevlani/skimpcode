/*
 * First-run walkthrough, after the intro film's Enter, drawn in the film's hand: dark, cyan pencil outlines over
 * construction lines, typewriter type. Morf's flow: the headline said word by word, page dots, the page's controls on a
 * board, pages turning with a view transition.
 * Pages: the agent, its app builder, your AI, your apps, My Business, the rest of Home, ExoSkills.
 */
import { flushSync } from 'react-dom';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { useAccountSources } from './account-sources';
import { islxDesktop } from './desktop';
import { AccountConnections } from './home/hero-board';
import { BrandTile, KeyForm, useFeedCatalog } from './home/service-widgets';
import { EXOSKILL_STAGES } from './abilities';
import { EXO_SKILLS } from './skills';
import { rememberSetup, setupState } from './setup-state';
import type { FeedId } from '../../../shared/feeds/integration-feeds';
import type { V4Ctx } from './model';
import { BusinessBoard, StudioBoard } from './introduction-boards';
import { Sketch } from './sign-in-gate';
import { Icon } from './ui';
import './introduction.css';

/** The apps most teams already live in, in the order they are offered. */
const APPS: readonly FeedId[] = ['github', 'posthog', 'sentry', 'vercel', 'supabase', 'stripe', 'linear', 'slack', 'neon', 'cloudflare', 'resend', 'composio'];
const SHOWN_SKILLS = 4;

const PAGES = [
  { id: 'ai', headline: 'Bring your AI.', lede: 'Sign in with the plans you already pay for, like Claude, ChatGPT or Gemini, or add a key.', next: 'Continue' },
  { id: 'apps', headline: 'Connect your apps.', lede: 'GitHub, PostHog, Sentry and the rest. Keys stay in your Keychain and SkimpCode only reads.', next: 'Continue' },
  { id: 'business', headline: 'Run your business.', lede: 'Bring in QuickBooks and see your customers, jobs and money in one place. My Business is free.', next: 'Continue' },
  { id: 'studio', headline: 'Everything else.', lede: 'Make things, follow the news and keep an eye on your numbers. It is all on Home.', next: 'Continue' },
  { id: 'skills', headline: 'ExoSkills', lede: 'Run repeatable tasks from the command palette. Review each step and its results when the run finishes.', next: 'Start building' },
] as const;

/** Two little crew members perched on the continue button: an orange pixel critter and a blue cloud bot with a prompt for a face. */
function Mascots() {
  return <span className="ow__crew" aria-hidden="true">
    <svg className="ow__critter" viewBox="0 0 11 8" shapeRendering="crispEdges">
      <path fill="#d97757" d="M1 0h9v5H1zM0 2h1v1H0zM10 2h1v1h-1zM2 5h1v2H2zM4 5h1v2H4zM6 5h1v2H6zM8 5h1v2H8z" />
      <path className="ow__eyes" fill="#1a0f0a" d="M3 1h1v1.5H3zM7 1h1v1.5H7z" />
    </svg>
    <svg className="ow__bot" viewBox="0 0 40 46">
      <path fill="#4f8ff7" d="M9 22a7 7 0 0 1 1-13 9 9 0 0 1 17-2 7 7 0 0 1 6 11 6 6 0 0 1-3 11H11a6 6 0 0 1-2-7Z" />
      <path fill="#6fa6ff" opacity="0.6" d="M12 9a9 9 0 0 1 14-3 8 8 0 0 0-14 5Z" />
      <rect x="10" y="12" width="20" height="14" rx="5" fill="#16213d" />
      <path className="ow__prompt" fill="none" stroke="#7fe9ff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" d="M14 16l3 2.5-3 2.5M20 21h5" />
      <rect x="13" y="29" width="14" height="10" rx="4" fill="#3b78e7" />
      <rect x="17" y="32" width="6" height="3" rx="1.5" fill="#9cc2ff" />
      <path fill="#3b78e7" d="M9 31a2 2 0 0 1 4 0v3a2 2 0 0 1-4 0zM27 31a2 2 0 0 1 4 0v3a2 2 0 0 1-4 0z" />
      <rect x="14" y="38" width="5" height="6" rx="2.5" fill="#2f63c9" />
      <rect x="21" y="38" width="5" height="6" rx="2.5" fill="#2f63c9" />
    </svg>
  </span>;
}

/** Turn a page with the browser's view transition when it has one. */
function turn(back: boolean, change: () => void) {
  const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
  if (!doc.startViewTransition || window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return change();
  document.documentElement.dataset.turn = back ? 'back' : 'forward';
  doc.startViewTransition(() => flushSync(change));
}

/** The page to come back to when the app restarts halfway. */
const STEP = 'skimpcode.setup.page';
const savedStep = () => { try { return Math.max(0, PAGES.findIndex((p) => p.id === localStorage.getItem(STEP))); } catch { return 0; } };

export function Introduction({ ctx, close }: { ctx: V4Ctx; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState(savedStep);
  const current = PAGES[step];
  const [said, setSaid] = useState(0);
  const words = useMemo(() => [...current.headline.split(' '), ...current.lede.split(' ')], [current]);
  const headlineWords = current.headline.split(' ').length;

  useEffect(() => {
    const el = dialog.current;
    if (el && !el.open) el.showModal();
    return () => { if (el?.open) el.close(); };
  }, []);
  useEffect(() => { try { localStorage.setItem(STEP, PAGES[step].id); } catch { /* Starts at the first page next time. */ } }, [step]);
  // Say the words in, about as fast as they are read; the controls arrive with the headline's last word.
  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) { setSaid(words.length); return; }
    setSaid(0);
    let n = 0;
    const t = window.setInterval(() => { n += 1; setSaid(n); if (n >= words.length) window.clearInterval(t); }, 70);
    return () => window.clearInterval(t);
  }, [words]);
  useEffect(() => { page.current?.querySelector<HTMLElement>('.ow__headline')?.focus(); }, [step]);
  // The light on the glass follows the pointer.
  useEffect(() => {
    let frame = 0;
    const move = (e: PointerEvent) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        page.current?.style.setProperty('--mx', (e.clientX / window.innerWidth - 0.5).toFixed(3));
        page.current?.style.setProperty('--my', (e.clientY / window.innerHeight - 0.5).toFixed(3));
      });
    };
    window.addEventListener('pointermove', move);
    return () => { cancelAnimationFrame(frame); window.removeEventListener('pointermove', move); };
  }, []);

  const done = (value: 'all' | 'skipped') => {
    if ((value === 'all' || !setupState()) && !rememberSetup(value)) ctx.toast('Setup could not be saved on this device.');
    try { localStorage.removeItem(STEP); } catch { /* Nothing was kept. */ }
    close();
    if (value === 'all') ctx.go('home');
  };
  const go = (to: number) => turn(to < step, () => setStep(to));
  const ready = said >= headlineWords || undefined;
  const word = (text: string, i: number) => <span key={i} className="ow__word" data-said={i < said || undefined}>{text}{' '}</span>;

  // Enter moves on, as on the intro, unless it belongs to a field, button or link; arrows step between pages.
  const onKey = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const target = e.target instanceof HTMLElement ? e.target : null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      if (target?.closest('input, textarea, select, [contenteditable], .ow__sheet')) return;
      e.preventDefault();
      if (e.key === 'ArrowRight' && step < PAGES.length - 1) go(step + 1);
      else if (e.key === 'ArrowLeft' && step > 0) go(step - 1);
      return;
    }
    if (e.key !== 'Enter' || target?.closest('input, textarea, select, button, a, form, summary, [contenteditable]')) return;
    e.preventDefault();
    if (step === PAGES.length - 1) done('all'); else go(step + 1);
  };
  return <dialog className="sk-setup" ref={dialog} aria-labelledby="setup-title" onKeyDown={onKey} onCancel={e => { e.preventDefault(); done('skipped'); }}>
    <div className="ow" ref={page} data-page={current.id}>
      <div className="ow__backdrop" aria-hidden="true"><span className="ow__glow" /></div>
      {current.id === 'skills' && <CircuitTraces />}
      <header className="ow__top">
        <ol className="ow__progress" aria-label={`Step ${step + 1} of ${PAGES.length}`}>
          {PAGES.map((p, i) => <li key={p.id} aria-current={i === step ? 'step' : undefined} data-state={i < step ? 'done' : i === step ? 'current' : undefined} />)}
        </ol>
        <button type="button" className="ow__quiet" onClick={() => done('skipped')}><Sketch />Skip</button>
      </header>
      <main className="ow__stage">
        <section className="ow__words">
          <h1 className="ow__headline" id="setup-title" tabIndex={-1} aria-label={current.headline}>{words.slice(0, headlineWords).map(word)}</h1>
          <p className="ow__lede">{words.slice(headlineWords).map((w, i) => word(w, i + headlineWords))}</p>
          <nav className="ow__nav" data-said={ready} data-crew={current.id === 'ai' || undefined} aria-label="Setup">
            {step > 0 && <button type="button" className="ow__back" onClick={() => go(step - 1)}><Sketch />Back</button>}
            <button type="button" className="ow__go" onClick={() => step === PAGES.length - 1 ? done('all') : go(step + 1)}><Sketch />{current.id === 'ai' && <Mascots />}{current.next}<kbd aria-hidden="true">↵</kbd></button>
          </nav>
        </section>
        <div className="ow__board" data-said={ready}>
          <Sketch />
          <div className="ow__board-body">
          {current.id === 'ai' && <AiBoard />}
          {current.id === 'apps' && <AppsBoard />}
          {current.id === 'business' && <BusinessBoard />}
          {current.id === 'studio' && <StudioBoard />}
          {current.id === 'skills' && <SkillsBoard />}
          </div>
        </div>
      </main>
    </div>
  </dialog>;
}


function AiBoard() {
  const accounts = useAccountSources();
  return <AccountConnections sources={accounts} />;
}

function AppsBoard() {
  const canConnect = Boolean(islxDesktop()?.feedsCatalog);
  const [catalog, publish] = useFeedCatalog();
  const [open, setOpen] = useState<FeedId | null>(null);
  const tileRefs = useRef<Partial<Record<FeedId, HTMLButtonElement | null>>>({});
  if (!canConnect) return <p className="ow__note">Apps connect in the desktop app. Add them later from Home → Customize.</p>;
  if (!catalog) return <p className="ow__note">Loading your apps…</p>;
  const apps = APPS.map(id => catalog.find(c => c.id === id)).filter(c => c !== undefined);
  if (!apps.length) return <p className="ow__note">Apps connect in the desktop app. Add them later from Home → Customize.</p>;
  const entry = apps.find(c => c.id === open);
  const closeSheet = () => {
    const id = open;
    setOpen(null);
    if (id) requestAnimationFrame(() => tileRefs.current[id]?.focus());
  };
  return <div onKeyDown={(e) => {
    if (e.key === 'Escape' && open) {
      e.preventDefault();
      e.stopPropagation();
      closeSheet();
    }
  }}>
    <div className="ow__apps">
      {apps.map((app, i) => <button key={app.id} ref={(el) => { tileRefs.current[app.id] = el; }} type="button" className="ow__app" aria-pressed={open === app.id} data-connected={app.connected || undefined}
        style={{ '--power': apps.length - 1 - i } as CSSProperties} onClick={() => setOpen(open === app.id ? null : app.id)}>
        <Sketch />
        <BrandTile id={app.id} size={34} />
        <b>{app.name}</b>
        <small>{app.connected ? 'Connected' : app.category}</small>
        {app.connected && <i aria-hidden="true"><Icon name="check" /></i>}
      </button>)}
      <Outlet />
    </div>
    {entry && <div className="ow__sheet">
      <Sketch />
      <KeyForm key={entry.id} entry={entry} note={null} onCancel={closeSheet} onDone={next => { publish(next); closeSheet(); }} />
    </div>}
  </div>;
}

/** The grid's spare slot: a wall outlet a plug pushes into; on contact the light comes on and power runs out to every app. */
function Outlet() {
  return <div className="ow__outlet" aria-hidden="true">
    <svg viewBox="0 0 160 120">
      <defs>
        <linearGradient id="ow-plate" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#2b3138" /><stop offset="1" stopColor="#12161a" /></linearGradient>
        <linearGradient id="ow-body" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#3a4048" /><stop offset="0.45" stopColor="#1d2228" /><stop offset="1" stopColor="#0d1013" /></linearGradient>
        <linearGradient id="ow-metal" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#f4f6f8" /><stop offset="0.5" stopColor="#9aa3ad" /><stop offset="1" stopColor="#5b636c" /></linearGradient>
        <linearGradient id="ow-cord" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#3b424a" /><stop offset="1" stopColor="#0b0d10" /></linearGradient>
      </defs>
      <g className="ow__plugbody">
        <path className="ow__cord" d="M126 60C146 60 150 82 176 104" />
        <path d="M126 58C146 58 151 79 176 100" stroke="rgba(255,255,255,0.14)" strokeWidth="1.2" fill="none" />
        <rect x="52" y="47" width="24" height="6" rx="1.5" fill="url(#ow-metal)" />
        <rect x="52" y="67" width="24" height="6" rx="1.5" fill="url(#ow-metal)" />
        <path d="M112 49L126 53V67L112 71Z" fill="url(#ow-body)" stroke="rgba(255,255,255,0.08)" />
        <rect x="74" y="34" width="40" height="52" rx="9" fill="url(#ow-body)" stroke="rgba(255,255,255,0.14)" />
        <path d="M80 38h28" stroke="rgba(255,255,255,0.22)" strokeWidth="1.4" strokeLinecap="round" />
        {[94, 99, 104, 109].map(x => <path key={x} d={`M${x} 42v36`} stroke="rgba(0,0,0,0.55)" strokeWidth="1.6" />)}
      </g>
      <g className="ow__socket">
        <rect x="10" y="26" width="38" height="68" rx="7" fill="url(#ow-plate)" stroke="rgba(255,255,255,0.12)" />
        <rect x="44" y="34" width="9" height="52" rx="3" fill="#1a1f24" stroke="rgba(255,255,255,0.1)" />
        <rect x="47" y="45" width="6" height="9" rx="1.5" fill="#030405" />
        <rect x="47" y="66" width="6" height="9" rx="1.5" fill="#030405" />
        <circle cx="29" cy="60" r="3.2" fill="#0a0c0e" stroke="rgba(255,255,255,0.15)" />
        <path d="M27 60h4" stroke="rgba(255,255,255,0.25)" strokeWidth="0.8" />
        <circle className="ow__led" cx="29" cy="38" r="3" />
      </g>
      <g className="ow__zap">
        <path d="M50 60l-9-9M50 60l-9 9M50 60l-12 0M50 60l4-12M50 60l4 12" />
      </g>
    </svg>
  </div>;
}

function SkillsBoard() {
  return <div className="ow__skills">
    <div className="ow__versus">
      <div><b>Skill</b><small>A prompt the model reads. It may follow it, skip a step, or say it did something it did not.</small></div>
      <div data-exo><b>ExoSkill</b><small>Stages SkimpCode runs and checks one by one. A failed check stops it; a finished run ends in a sealed receipt.</small></div>
    </div>
    <div className="ow__composer" aria-hidden="true">
      <Sketch />
      <span className="ow__plus"><Icon name="plus" /></span>
      <span className="ow__typed">/exo.repo_deep_assurance<i /></span>
    </div>
    <ul>
      {EXO_SKILLS.slice(0, SHOWN_SKILLS).map(s => <SkillRow key={s.id} title={s.title} summary={s.summary} stages={EXOSKILL_STAGES[s.id]} token={`/${s.id}`} />)}
    </ul>
    <p className="ow__note"><Icon name="spark" /> Type / in the prompt box to run one, or type /abilities for every ExoSkill, 0-token skill and reflex.</p>
  </div>;
}

function SkillRow({ title, summary, stages, token }: { title: string; summary: string; stages?: readonly string[]; token: string }): ReactNode {
  return <li className="ow__skill">
    <Sketch />
    <div><b>{title}</b><code>{token}</code></div>
    <small>{summary}</small>
    {stages && <ol>{stages.map(s => <li key={s}>{s}</li>)}</ol>}
  </li>;
}

/** A pencil-drawn paper airplane looping across the page, its trail drawing itself in behind it. */
function PaperPlane() {
  const route = 'M-120 700 C 220 520 380 760 640 560 S 980 160 1180 330 S 1420 620 1620 200';
  return <svg className="ow__flight" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <path className="ow__trail" d={route} pathLength={1}>
      <animate attributeName="stroke-dashoffset" values="1;0;0" keyTimes="0;0.85;1" dur="7s" repeatCount="indefinite" />
    </path>
    <g className="ow__plane">
      <animateMotion dur="7s" repeatCount="indefinite" rotate="auto" path={route} keyPoints="0;1;1" keyTimes="0;0.85;1" calcMode="spline" keySplines="0.45 0 0.35 1;0 0 1 1" />
      <path className="ow__plane-body" d="M30 0 L-26 -20 L-12 0 L-26 22 Z" />
      <path className="ow__plane-fold" d="M30 0 L-12 0 L-4 12 M-12 0 L-26 22" />
      <path className="ow__plane-echo" d="M28 1.5 L-24 -18 L-10 1 L-24 20 Z" />
    </g>
  </svg>;
}

/** Circuit traces that grow up from the bottom edge and branch out across the page. */
const TRACES = [
  'M330 900V700L240 610H60', 'M330 900V700L420 610H620', 'M318 900V560L200 440H-20', 'M342 900V560L460 440H760',
  'M306 900V420L180 300V120L100 40', 'M354 900V420L480 300V120L560 40', 'M294 900V820H120L40 740', 'M366 900V820H540L620 740',
];
/** ExoSkills page: neon circuit traces grow up from the floor and branch out, then settle behind the words. */
function CircuitTraces() {
  return <svg className="ow__exo" viewBox="0 0 1440 900" preserveAspectRatio="xMinYMid slice" aria-hidden="true">
    <g className="ow__exo-traces">
      {TRACES.map((d, i) => <path key={i} d={d} pathLength={1} style={{ '--d': `${i * 0.25}s` } as CSSProperties} />)}
    </g>
  </svg>;
}
