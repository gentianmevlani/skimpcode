import { palette } from './themes';
import { useAccountSources } from './account-sources';
import { AccountConnections } from './home/hero-board';
/* Settings: account and billing through to every local configuration the v4 workspace honours. */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { PlanTakeoverRows } from './plan-takeover';
import { WORKSPACE_MODEL_OPTIONS } from '../workspaceClient';
import { OpenRouterModelPicker } from './composer-tools';
import {
  useStudioView,
  cloudAccount,
  useAccount,
  useCloudAccount,
  islxDesktop,
  resetPrefs,
  usePrefs,
  writePrefs,
  THEMES,
  type DesktopInfo,
  type V4Prefs,
} from './desktop';
import { V4_PAGES, errText, type SettingsSection, type V4Ctx } from './model';
import { knownProjects, forgetProject } from './projects';
import { McpServersPanel } from './mcp-settings';
import { FONT_SIZE, HOME_FONTS, clearHomeFont, saveFontSize, saveHomeFont } from '../../workspace/morf/apps/desktop/src/lib/home-font';
import { useFontChoice, useFontSize } from './use-theme-font';
import { Btn, Icon, Row, Switch, Tag, downloadText } from './ui';
import { ViewHeader } from './workspace-views';

const SECTIONS: readonly { readonly id: SettingsSection; readonly label: string; readonly icon: string }[] = [
  { id: 'providers', label: 'Models & keys', icon: 'key' },
  { id: 'mcp', label: 'MCP servers', icon: 'server' },
  { id: 'voice', label: 'Voice & dictation', icon: 'mic' },
  { id: 'composer', label: 'Composer & defaults', icon: 'sliders' },
  { id: 'appearance', label: 'Appearance', icon: 'palette' },
  { id: 'shortcuts', label: 'Keyboard shortcuts', icon: 'keyboard' },
  { id: 'data', label: 'Data & privacy', icon: 'database' },
];

const LANGUAGES: readonly (readonly [string, string])[] = [
  ['', 'Detect automatically'],
  ['en', 'English'],
  ['es', 'Spanish'],
  ['fr', 'French'],
  ['de', 'German'],
  ['it', 'Italian'],
  ['pt', 'Portuguese'],
  ['nl', 'Dutch'],
  ['sq', 'Albanian'],
  ['pl', 'Polish'],
  ['tr', 'Turkish'],
  ['ja', 'Japanese'],
  ['ko', 'Korean'],
  ['zh', 'Chinese'],
  ['hi', 'Hindi'],
  ['ar', 'Arabic'],
];

const SHORTCUTS: readonly (readonly [string, string])[] = [
  ['⌘ K', 'Search or run a command'],
  ['⌘ ,', 'Open Settings'],
  ['⌘ O', 'Open a project'],
  ['⌘ W', 'Close the window. SkimpCode keeps running'],
  ['1–9, 0', `Classic layout: ${V4_PAGES.map(([, label]) => label).join(' · ')}`],
  ['⌘ N', 'New conversation'],
  ['⌘ 1, ⌘ 2', 'Modes layout: Home · Command'],
  ['⌃ ⌥ 1, ⌃ ⌥ 2', 'Home and Command, from any app'],
  ['⌃ ⌥ D', 'Switch SkimpCode between your desktop and a window, from any app'],
  ['Enter / ⌘ Enter', 'Send the composer (Settings › Composer)'],
  ['Shift Enter', 'New line in the composer'],
  ['← →', 'Resize a focused pane divider (double-click resets)'],
  ['Esc', 'Close dialogs, menus and cancel dictation'],
];

/** The sections on screen (the one picked, or every one a search finds) and the word searched for. Null outside the Settings page shows them all. */
const Shown = createContext<{ readonly ids: readonly SettingsSection[]; readonly term: string } | null>(null);

/** Settings most people never open, one click down. A search opens the one that holds what it found. */
function Fold({ label, desc, note, children }: { readonly label: string; readonly desc: string; readonly note?: string | false; readonly children: ReactNode }) {
  const term = useContext(Shown)?.term ?? '';
  const body = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const holds = Boolean(term) && Array.from(body.current?.querySelectorAll('.v4-set-label') ?? []).some((el) => el.textContent?.toLowerCase().includes(term));
  return (
    <details className="v4-set-fold" open={open || holds} onToggle={(e) => { if (!term) setOpen(e.currentTarget.open); }}>
      <summary>
        <Icon name="chevron" />
        <span className="v4-set-label"><b>{label}</b><small>{desc}</small></span>
        {note ? <Tag tone="amber">{note}</Tag> : null}
      </summary>
      <div ref={body}>{children}</div>
    </details>
  );
}

function Section({ id, title, desc, children }: { readonly id: SettingsSection; readonly title: string; readonly desc: string; readonly children: ReactNode }) {
  const shown = useContext(Shown);
  return (
    <section className="panel v4-set-section" hidden={shown ? !shown.ids.includes(id) : false} id={`settings-${id}`} data-testid={`settings-${id}`} aria-labelledby={`settings-${id}-h`}>
      <div className="v4-set-head">
        <h2 id={`settings-${id}-h`}>{title}</h2>
        <p>{desc}</p>
      </div>
      <div className="v4-set-body">{children}</div>
    </section>
  );
}

function Select<T extends string>({ value, options, onChange, label, testId }: { readonly value: T; readonly options: readonly (readonly [T, string])[]; readonly onChange: (v: T) => void; readonly label: string; readonly testId?: string }) {
  return (
    <label className="v4-select">
      <select aria-label={label} data-testid={testId} value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
      <Icon name="down" />
    </label>
  );
}

/* ---------------- account + billing ---------------- */


function ProvidersSection({ ctx, info }: { readonly ctx: V4Ctx; readonly info: DesktopInfo | null }) {
  const desk = islxDesktop();
  const sources = useAccountSources();
  const { keys, setKeys } = sources;
  const configure = async (patch: Record<string, unknown>) => {
    if (!desk) return;
    try {
      await desk.smartRouterConfigure(patch);
      setKeys(await desk.providerKeys());
      window.dispatchEvent(new Event('islx:provider-settings-changed'));
    } catch (err) {
      ctx.toast(`Could not update provider settings. ${errText(err)}`, 'error');
    }
  };

  return (
    <Section id="providers" title="Models & keys" desc="The agents and models SkimpCode can use. They are separate from your SkimpCode account.">
      <AccountConnections sources={sources} />
      <PlanTakeoverRows ctx={ctx} />
      <Row label="Zero API spend" desc={keys?.subscriptionsOnly ? 'On, because SkimpCode was started in subscriptions-only mode.' : 'Never uses anything billed by the call. Your plans, Token Pass, local models and free OpenRouter models still work.'}>
        <Switch on={Boolean(keys?.zeroApiSpend || keys?.subscriptionsOnly)} label="Zero API spend" disabled={!keys || keys.subscriptionsOnly} onToggle={() => void configure({ zeroApiSpend: !keys?.zeroApiSpend })} />
      </Row>
      <Fold label="Advanced" desc="The OpenRouter default, and keys from your shell.">
        <Row label="Default OpenRouter model" desc="Used when a thread switches to OpenRouter without a pick of its own.">
          {keys ? (
            <OpenRouterModelPicker modelId={keys.openrouterDefaultModel} onPick={(id) => void configure({ openrouterDefaultModel: id })} />
          ) : (
            <span className="dim tiny">Desktop only</span>
          )}
        </Row>
        <Row label="Use keys from environment variables" desc="Lets OPENROUTER_API_KEY, CEREBRAS_API_KEY, OPENAI_API_KEY and GROQ_API_KEY stand in when no key is saved.">
          <Switch on={Boolean(keys?.allowEnvKeyOptIn)} label="Use environment keys" disabled={!keys} onToggle={() => void configure({ allowEnvKeyOptIn: !keys?.allowEnvKeyOptIn })} />
        </Row>
        <Row label="Live agents" desc="Whether this copy of SkimpCode may run agents and call models.">
          <Tag tone={info?.liveProviderExec ? 'green' : ''}>{info ? (info.liveProviderExec ? 'On' : 'Off') : '—'}</Tag>
        </Row>
      </Fold>
    </Section>
  );
}

function VoiceSection({ ctx, prefs }: { readonly ctx: V4Ctx; readonly prefs: V4Prefs }) {
  const desk = islxDesktop();
  const [mic, setMic] = useState<string | null>(null);
  return (
    <Section id="voice" title="Voice & dictation" desc="The mic in the composer records on this Mac, then transcribes with the engine below. Nothing is sent to the model until you send it.">
      <Row label="Transcription engine" desc="Auto uses free local Whisper / Moonshine on this Mac with no API key required. Choose OpenAI or Groq only if you prefer cloud transcription.">
        <Select
          label="Transcription engine"
          value={prefs.voiceEngine}
          options={[
            ['auto', 'Auto (Local Whisper / Moonshine)'],
            ['local', 'Local only (free, on-device)'],
            ['openai', 'OpenAI'],
            ['groq', 'Groq'],
          ]}
          onChange={(v) => writePrefs({ voiceEngine: v })}
        />
      </Row>
      <Row label="Spoken language" desc="Pinning a language makes short takes more accurate.">
        <Select label="Spoken language" value={prefs.voiceLanguage} options={LANGUAGES} onChange={(v) => writePrefs({ voiceLanguage: v })} />
      </Row>
      <Row label="Send after dictating" desc="Sends the prompt as soon as the transcript lands, instead of leaving it to edit.">
        <Switch on={prefs.voiceAutoSend} label="Send after dictating" onToggle={() => writePrefs({ voiceAutoSend: !prefs.voiceAutoSend })} />
      </Row>
      <Row label="Microphone access" desc="macOS asks once. If it was refused, turn SkimpCode on in System Settings › Privacy & Security › Microphone.">
        <span className="v4-inline-actions">
          {mic ? <Tag tone={mic === 'granted' ? 'green' : ''}>{mic}</Tag> : null}
          <Btn
            cls="small"
            icon="mic"
            disabled={!desk}
            onClick={() =>
              void desk?.voiceMicAccess().then(setMic, (e: unknown) => ctx.toast(errText(e)))
            }
          >
            Check access
          </Btn>
        </span>
      </Row>
    </Section>
  );
}

/* ---------------- local preferences ---------------- */

function DesignCheckRow() {
  const desk = islxDesktop();
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => { void desk?.designCheck?.().then(setOn, () => undefined); }, [desk]);
  if (on === null) return null;
  return (
    <Row label="Design check" desc="Gives every model the same design rules for a page, then checks what it changed and sends problems back to it, at most three times. Each time is another run on your plan or key.">
      <Switch on={on} label="Design check" onToggle={() => void desk?.designCheck?.(!on).then(setOn, () => undefined)} />
    </Row>
  );
}

function ComposerSection({ prefs }: { readonly prefs: V4Prefs }) {
  return (
    <Section id="composer" title="Composer & defaults" desc="How the prompt box behaves, and what new conversations start with.">
      <Row label="Send with" desc="The other combination inserts a new line.">
        <Select
          label="Send with"
          testId="settings-send-with"
          value={prefs.sendWith}
          options={[
            ['enter', 'Enter'],
            ['mod-enter', '⌘ Enter'],
          ]}
          onChange={(v) => writePrefs({ sendWith: v })}
        />
      </Row>
      <Row label="Notifications" desc="A system notification when an agent finishes or needs your approval while SkimpCode is in the background. If none appear, allow them in System Settings › Notifications › SkimpCode.">
        <Switch on={prefs.notify} label="Notifications" onToggle={() => writePrefs({ notify: !prefs.notify })} />
      </Row>
      {prefs.notify ? (
        <Row label="Names and replies in notifications" desc="Off, a notification only says that an agent finished or needs you.">
          <Switch on={prefs.notifyDetails} label="Names and replies in notifications" onToggle={() => writePrefs({ notifyDetails: !prefs.notifyDetails })} />
        </Row>
      ) : null}
      {prefs.notify ? (
        <Row label="Sound" desc="Off, they appear without a sound.">
          <Switch on={prefs.notifySound} label="Notification sound" onToggle={() => writePrefs({ notifySound: !prefs.notifySound })} />
        </Row>
      ) : null}
      <Row label="Provider for new threads" desc="Existing threads keep their own provider.">
        <Select
          label="Provider for new threads"
          value={prefs.defaultProvider}
          options={[['', 'Same as the current thread'] as const, ...WORKSPACE_MODEL_OPTIONS.map((m) => [m.id, m.label] as const)]}
          onChange={(v) => writePrefs({ defaultProvider: v })}
        />
      </Row>
      <Row label="Effort for new threads" desc="Applies to Claude Code, Agent SKIM1.0, Codex, Antigravity, Cerebras and OpenRouter.">
        <Select
          label="Effort for new threads"
          value={prefs.defaultEffort}
          options={[
            ['auto', 'Auto'],
            ['low', 'Low'],
            ['medium', 'Medium'],
            ['high', 'High'],
            ['xhigh', 'Extra high'],
            ['max', 'Max'],
          ]}
          onChange={(v) => writePrefs({ defaultEffort: v })}
        />
      </Row>
      <DesignCheckRow />
    </Section>
  );
}


/** One face and one size for everything SkimpCode shows. */
function TypeRows() {
  const choice = useFontChoice();
  const saved = useFontSize();
  // The page itself grows with the size, so it is applied when the slider is let go, not under the pointer.
  const [size, setSize] = useState(saved);
  useEffect(() => setSize(saved), [saved]);
  const apply = () => { if (size !== saved) saveFontSize(size); };
  return <>
    <fieldset className="type-grid" data-testid="settings-font">
      <legend>Font<small>Used everywhere in SkimpCode. Code keeps its fixed-width font.</small></legend>
      <label className="type-card">
        <input type="radio" name="workspace-font" checked={!choice} onChange={clearHomeFont} />
        <span aria-hidden="true">Ag</span>Theme’s own
      </label>
      {HOME_FONTS.map((f) => (
        <label key={f.id} className="type-card" style={{ fontFamily: f.stack || 'Geist, system-ui, sans-serif' }}>
          <input type="radio" name="workspace-font" checked={choice === f.id} onChange={() => saveHomeFont(f.id)} />
          <span aria-hidden="true">Ag</span>{f.label}
        </label>
      ))}
    </fieldset>
    <Row label="Text size" desc="Makes text and controls bigger or smaller together.">
      <span className="type-size">
        <input type="range" aria-label="Text size" aria-valuetext={`${size}%`} data-testid="settings-font-size" min={FONT_SIZE.min} max={FONT_SIZE.max} step={FONT_SIZE.step} value={size}
          onChange={(e) => setSize(Number(e.target.value))} onPointerUp={apply} onKeyUp={apply} onBlur={apply} />
        <output>{size}%</output>
        <Btn cls="small" disabled={saved === FONT_SIZE.default} onClick={() => saveFontSize(FONT_SIZE.default)}>Reset</Btn>
      </span>
    </Row>
  </>;
}

function AppearanceSection({ prefs }: { readonly prefs: V4Prefs }) {
  const [view, setView] = useStudioView();
  return (
    <Section id="appearance" title="Appearance" desc="Theme, font, size and motion for this Mac.">
      <div className="theme-grid" role="radiogroup" aria-label="Theme" data-testid="settings-theme">
        {THEMES.map((t) => (
          <label key={t.id} className="theme-card">
            <input type="radio" name="workspace-theme" checked={prefs.theme === t.id} onChange={() => writePrefs({ theme: t.id })} />
            <span className="theme-swatch" aria-hidden="true" data-theme={t.id} style={palette(t) as CSSProperties}>
              <i /><b /><b /><em />
            </span>
            <span className="theme-name">{t.name}{prefs.theme === t.id ? <Icon name="check" /> : null}</span>
            <small>{t.note}</small>
          </label>
        ))}
      </div>
      <TypeRows />
      <Row label="Home and widgets" desc="Your widgets and how you arranged them are kept, even when Home is hidden.">
        <Select label="Home and widgets" testId="settings-home" value={prefs.home} options={[['first', 'Open first'], ['show', 'Show'], ['hide', 'Hide']]} onChange={(home) => writePrefs({ home })} />
      </Row>
      {view ? (
        <Row label="View" desc={view === 'desktop'
          ? 'SkimpCode fills your desktop with your customizable widget board while leaving the right side open for your desktop folders and files. Chats open in a window. ⌃⌥D returns to a window.'
          : 'SkimpCode is a normal window. ⌃⌥D switches to Desktop mode — a full-screen customizable widget board beside your desktop folders.'}>
          <Select label="View" testId="settings-studio-view" value={view} options={[['window', 'Window'], ['desktop', 'On the desktop']]}
            onChange={setView} />
        </Row>
      ) : null}
      {view ? (
        <Row label="Desktop cards" desc="While SkimpCode is a window, a small bar on your desktop shows what is running, with up to three cards for decisions. It stays behind your other apps, out of screen recordings, and away when there is nothing to say.">
          <Switch on={prefs.deskLayer} label="Desktop cards" onToggle={() => writePrefs({ deskLayer: !prefs.deskLayer })} />
        </Row>
      ) : null}
      <Row label="Reduce motion" desc="Turns off entrance animations and transitions.">
        <Switch on={prefs.reduceMotion} label="Reduce motion" onToggle={() => writePrefs({ reduceMotion: !prefs.reduceMotion })} />
      </Row>
      <Row label="Pane sizes" desc="Puts the project rail, conversation and artifact panes back to their default widths.">
        <Btn
          cls="small"
          icon="reset"
          onClick={() => {
            localStorage.removeItem('islx.v4.layout');
            localStorage.removeItem('islx.v4.layout.modes');
            window.dispatchEvent(new Event('islx-v4-layout-reset'));
          }}
        >
          Reset layout
        </Btn>
      </Row>
    </Section>
  );
}

function DataSection({ ctx, info, prefs }: { readonly ctx: V4Ctx; readonly info: DesktopInfo | null; readonly prefs: V4Prefs }) {
  const desk = islxDesktop();
  const [recent, setRecent] = useState(knownProjects);
  return (
    <Section id="data" title="Data & privacy" desc="Everything SkimpCode keeps lives on this Mac. Nothing here is uploaded, except a public profile you publish.">
      <Row label="State folder" desc={<span className="mono">{info?.stateDir ?? 'Desktop only'}</span>}>
        <Btn cls="small" icon="folder" disabled={!desk} onClick={() => void desk?.revealStateDir().then((problem) => {
          if (problem) ctx.toast(String(problem), 'error');
        }, (err) => ctx.toast(errText(err), 'error'))}>
          Show in Finder
        </Btn>
      </Row>
      <Row label="Removing SkimpCode" desc="Quit it, then drag it from Applications to the Trash. Your project folders stay where they are. Conversations, saved routines, sign-in and agents’ changes you have not applied stay in the state folder. Drafts and preferences stay in Library › Application Support › SkimpCode. A new install finds them again. Delete both folders to remove everything." />
      <Row label="Recent projects" desc={`${recent.length} remembered for the Workspaces page.`}>
        <Btn
          cls="small"
          disabled={!recent.some(p => p.repoPath !== ctx.snap.project.repoPath)}
          onClick={() => {
            for (const p of recent) if (p.repoPath !== ctx.snap.project.repoPath) forgetProject(p.repoPath);
            setRecent(knownProjects());
            ctx.toast('Cleared recent projects (the open one stays).');
          }}
        >
          Clear list
        </Btn>
      </Row>
      <Row label="Export settings" desc="Your preferences as JSON. Keys are never included.">
        <Btn cls="small" icon="download" onClick={() => downloadText('SkimpCode settings.json', JSON.stringify({ exportedAt: new Date().toISOString(), preferences: prefs }, null, 2))}>
          Export
        </Btn>
      </Row>
      <Row label="Reset preferences" desc="Composer, voice and appearance go back to defaults. Keys, sign-in and projects stay.">
        <Btn
          cls="small"
          icon="reset"
          onClick={() => {
            resetPrefs();
            ctx.toast('Preferences reset.');
          }}
        >
          Reset
        </Btn>
      </Row>
    </Section>
  );
}


/* ---------------- page ---------------- */

export function SettingsPage({ ctx, focus }: { readonly ctx: V4Ctx; readonly focus: { readonly section: SettingsSection; readonly nonce: number } | null }) {
  const prefs = usePrefs();
  const [info, setInfo] = useState<DesktopInfo | null>(null);
  const [active, setActive] = useState<SettingsSection>(focus?.section ?? 'providers');
  /** The sections a search finds. Null while nothing is typed. */
  const [found, setFound] = useState<typeof SECTIONS | null>(null);
  const [term, setTerm] = useState('');
  const matches = found ?? SECTIONS;
  const filter = useRef<HTMLInputElement>(null);
  const filterSections = (query: string) => {
    const term = query.trim().toLowerCase();
    setTerm(term);
    // Every section stays on the page, hidden, so its words can be searched.
    setFound(term ? SECTIONS.filter(({ label, id }) => label.toLowerCase().includes(term) ||
      Array.from(document.getElementById(`settings-${id}`)?.querySelectorAll('h2, h3, .v4-set-label, .v4-set-head p, .theme-name') ?? [])
        .some((el) => el.textContent?.toLowerCase().includes(term))) : null);
  };
  const open = useCallback((id: SettingsSection) => {
    if (filter.current) filter.current.value = '';
    filterSections('');
    setActive(id);
    document.getElementById('main')?.scrollTo({ top: 0 });
  }, []);

  useEffect(() => {
    void islxDesktop()
      ?.desktopInfo()
      .then(setInfo, () => undefined);
  }, []);

  useEffect(() => { if (focus) open(focus.section); }, [focus, open]);

  return (
    <div className="page v4-settings-page" data-testid="settings-page">
      <ViewHeader title="Settings">Your account, plan, models and preferences.</ViewHeader>
      <div className="v4-settings">
        <nav className="v4-set-nav" aria-label="Settings sections">
          <label className="search-input settings-filter">
            <Icon name="search" />
            <input type="search" aria-label="Find settings" placeholder="Find settings" ref={filter}
              onChange={(event) => filterSections(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && matches.length) open(matches[0]!.id);
                if (event.key === 'Escape' && event.currentTarget.value) {
                  event.preventDefault();
                  event.currentTarget.value = '';
                  filterSections('');
                }
              }} />
          </label>
          {!matches.length && <span role="status" className="settings-no-match">No setting matches “{term}”.</span>}
          {matches.map((s) => (
            <button
              key={s.id}
              type="button"
              className={!found && active === s.id ? 'active' : ''}
              aria-current={!found && active === s.id ? 'true' : undefined}
              onClick={() => open(s.id)}
            >
              <Icon name={s.icon} />
              {s.label}
            </button>
          ))}
        </nav>
        <Shown.Provider value={{ ids: found ? found.map(({ id }) => id) : [active], term }}>
        <div className="v4-set-sections">
          <ProvidersSection ctx={ctx} info={info} />
          <Section id="mcp" title="MCP servers" desc="Extra tools for your agents, which run without asking each time. Servers on this Mac reach every agent. Web servers reach Claude Code and Codex.">
            <McpServersPanel ctx={ctx} />
          </Section>
          <VoiceSection ctx={ctx} prefs={prefs} />
          <ComposerSection prefs={prefs} />
          <AppearanceSection prefs={prefs} />
          <Section id="shortcuts" title="Keyboard shortcuts" desc="Work without leaving the keyboard.">
            <div className="v4-shortcuts">
              {SHORTCUTS.map(([k, d]) => (
                <div key={k}>
                  <kbd>{k}</kbd>
                  <span>{d}</span>
                </div>
              ))}
            </div>
          </Section>
          <DataSection ctx={ctx} info={info} prefs={prefs} />
        </div>
        </Shown.Provider>
      </div>
    </div>
  );
}
