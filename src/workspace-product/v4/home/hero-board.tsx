/* Home's Accounts and Usage insights widgets. Data: usage-insights.ts. */
import { usePreview, WidgetPreview } from './WidgetPreview';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type { ConversationThread, PlanLimit } from '../../workspaceClient';
import { accountLabel, islxDesktop, useAccount, type AgentAccount, type AgentAccountView, type KeyProvider } from '../desktop';
import { errText } from '../model';
import { PROVIDER_LOGOS } from '../provider-logos';
import { ago } from '../ui';
import { compactTokens } from '../usage-meter';
import { Kpi } from './charts';
import { accountsFrom, insightsFrom, type AccountUsage } from './usage-insights';
import { useAccountSources } from '../account-sources';
import './hero-board.css';

/** An extra Claude Code or Codex login (its own profile folder); your normal login is the agent's own row. */
export interface ExtraLogin { readonly agent: AgentAccount['id']; readonly name: string; readonly login: AgentAccountView }

const LOGIN_AGENTS: readonly (readonly [AgentAccount['id'], string])[] = [['claude-code', 'Claude Code'], ['codex', 'Codex']];

export type BundleAgentId = 'claude-code' | 'codex' | 'gemini-cli' | 'cursor';

const BUNDLE_PROVIDERS: readonly { readonly id: BundleAgentId; readonly label: string; readonly multiLogin: boolean }[] = [
  { id: 'claude-code', label: 'Claude Code', multiLogin: true },
  { id: 'codex', label: 'Codex', multiLogin: true },
  { id: 'gemini-cli', label: 'Antigravity', multiLogin: false },
  { id: 'cursor', label: 'Cursor', multiLogin: false },
];

export interface EmailProviderSlot {
  readonly id: BundleAgentId;
  readonly label: string;
  readonly multiLogin: boolean;
  readonly installed: boolean;
  readonly state: 'connected' | 'missing' | 'active-elsewhere' | 'not-installed';
  readonly status?: 'ready' | 'out' | 'signed-out';
  readonly detail: string;
  readonly activeEmail?: string | null;
}

export interface EmailBundle {
  readonly email: string;
  readonly saved: boolean;
  readonly connectedCount: number;
  readonly installedCount: number;
  readonly missingConnectable: readonly BundleAgentId[];
  readonly slots: readonly EmailProviderSlot[];
}

function cleanBundleEmail(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const clean = raw.trim().replace(/[.,;:]+$/, '').toLowerCase();
  return clean.length > 0 && clean.length < 180 && /^[^\s@'"\\`]+@[^\s@'"\\`]+\.[^\s@'"\\`]+$/.test(clean) ? clean : null;
}

/** Groups detected and saved accounts by email across Claude Code, Codex, Antigravity, and Cursor. */
export function buildEmailBundles(
  agents: readonly AgentAccount[],
  lists: Readonly<Record<string, readonly AgentAccountView[]>>,
  savedEmails: readonly string[] = [],
): EmailBundle[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  const savedSet = new Set<string>();
  const push = (raw: string | null | undefined, fromSaved = false) => {
    const e = cleanBundleEmail(raw);
    if (!e) return;
    if (fromSaved) savedSet.add(e);
    if (!seen.has(e)) {
      seen.add(e);
      ordered.push(e);
    }
  };

  for (const s of savedEmails) push(s, true);
  for (const p of BUNDLE_PROVIDERS) {
    const a = agents.find((g) => g.id === p.id);
    if (a?.signedIn && a.email) push(a.email);
  }
  for (const [agentId] of LOGIN_AGENTS) {
    for (const row of lists[agentId] ?? []) {
      const isSignedIn = row.signedIn ?? (row.dir ? false : Boolean(agents.find((g) => g.id === agentId)?.signedIn));
      if (isSignedIn && row.email) push(row.email);
      else if (row.dir && row.targetEmail) push(row.targetEmail);
      else if (row.dir) push(row.label);
    }
  }

  return ordered.map((email): EmailBundle => {
    const slots = BUNDLE_PROVIDERS.map((p): EmailProviderSlot => {
      const agent = agents.find((g) => g.id === p.id);
      const installed = Boolean(agent?.installed);
      if (p.multiLogin) {
        const rows = lists[p.id] ?? [];
        const matched = rows.find((r) => {
          const ok = r.signedIn ?? (r.dir ? r.status !== 'signed-out' && Boolean(r.email) : Boolean(agent?.signedIn));
          return ok && cleanBundleEmail(r.email) === email;
        }) ?? (rows.length === 0 && agent?.signedIn && cleanBundleEmail(agent.email) === email
          ? { id: 'default', label: 'Your login', status: 'ready' as const, email: agent.email, plan: agent.plan }
          : undefined);
        if (matched) {
          const status = matched.status ?? 'ready';
          const plan = matched.plan ?? (!matched.dir ? agent?.plan ?? agent?.method : null) ?? null;
          const detail = status === 'out' ? 'Out of usage' : plan ? `Connected · ${cap(plan)}` : 'Connected';
          return { id: p.id, label: p.label, multiLogin: true, installed: true, state: 'connected', status, detail };
        }
        if (!installed) {
          return { id: p.id, label: p.label, multiLogin: true, installed: false, state: 'not-installed', detail: 'Not installed' };
        }
        const pending = rows.some(
          (r) => Boolean(r.dir) && !(r.signedIn ?? false) && (cleanBundleEmail(r.targetEmail) === email || cleanBundleEmail(r.label) === email),
        );
        const primaryBusy = Boolean(agent?.signedIn && cleanBundleEmail(agent.email) && cleanBundleEmail(agent.email) !== email);
        return {
          id: p.id,
          label: p.label,
          multiLogin: true,
          installed: true,
          state: 'missing',
          detail: pending ? 'Profile ready · finish login' : primaryBusy ? 'Adds parallel login' : 'Not connected',
        };
      }

      if (!installed) {
        return { id: p.id, label: p.label, multiLogin: false, installed: false, state: 'not-installed', detail: 'Not installed' };
      }
      if (agent?.signedIn && cleanBundleEmail(agent.email) === email) {
        const plan = agent.plan ?? agent.method ?? null;
        return {
          id: p.id,
          label: p.label,
          multiLogin: false,
          installed: true,
          state: 'connected',
          status: 'ready',
          detail: plan ? `Connected · ${cap(plan)}` : 'Connected',
        };
      }
      if (agent?.signedIn) {
        return {
          id: p.id,
          label: p.label,
          multiLogin: false,
          installed: true,
          state: 'active-elsewhere',
          activeEmail: agent.email,
          detail: agent.email ? `Active: ${agent.email}` : 'Active on another login',
        };
      }
      return { id: p.id, label: p.label, multiLogin: false, installed: true, state: 'missing', detail: 'Not connected' };
    });

    return {
      email,
      saved: savedSet.has(email),
      connectedCount: slots.filter((s) => s.state === 'connected').length,
      installedCount: slots.filter((s) => s.state !== 'not-installed').length,
      missingConnectable: slots.filter((s) => s.state === 'missing').map((s) => s.id),
      slots,
    };
  });
}

function extraLoginTitle(agentLabel: string, login: AgentAccountView): string {
  if (login.email && login.label.toLowerCase() !== login.email.toLowerCase()) {
    return `${agentLabel} · ${login.email} (${login.label})`;
  }
  return `${agentLabel} · ${login.email || login.label}`;
}

/** Extra logins from the shared account sources, with the agent's display name. */
const extraLogins = (lists: Readonly<Record<string, readonly AgentAccountView[]>>): ExtraLogin[] =>
  LOGIN_AGENTS.flatMap(([agent, name]) => (lists[agent] ?? []).filter((login) => login.dir).map((login) => ({ agent, name, login })));

function AccountMark({ id, label }: { id: string; label: string }) {
  const logo = PROVIDER_LOGOS[id];
  return (
    <span className="hb-mark" aria-hidden="true">
      {logo ? (
        <svg data-provider={id} viewBox="0 0 24 24" fill={logo.color} fillRule="evenodd">{logo.paths.map((d) => <path key={d.slice(0, 24)} d={d} />)}</svg>
      ) : (
        <b>{label.charAt(0)}</b>
      )}
    </span>
  );
}

const windowLabel = (l: PlanLimit) => (l.windowMinutes >= 10080 ? 'week' : `${Math.round(l.windowMinutes / 60)}h`);
const meterTone = (p: number) => (p >= 95 ? 'down' : p >= 80 ? 'warn' : 'c2');
const cap = (s: string) => s === 'prolite' ? 'Pro Lite' : s.charAt(0).toUpperCase() + s.slice(1);
const gb = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);

function Bar({ id, label, tag, value, ratio, tone, sub, title }: { id: string; label: string; tag?: string | null; value: string; ratio: number; tone: string; sub: string; title: string }) {
  return (
    <li className="hb-bar" title={title}>
      <AccountMark id={id} label={label} />
      <div className="hb-bar__body">
        <div className="hb-bar__head">
          <strong>{label}</strong>
          {tag ? <span className="hb-tag">{tag}</span> : null}
          <span className="hb-bar__value">{value}</span>
        </div>
        <span className="hb-meter__track" data-tone={tone}><i style={{ width: `${ratio > 0 ? Math.max(3, Math.min(100, ratio * 100)) : 0}%` }} /></span>
        <span className="hb-bar__sub">{sub}</span>
      </div>
    </li>
  );
}

/** One account as a bar: its tightest plan limit when the CLI reports one, else its share of all tokens spent. */
function busiestLimit(a: AccountUsage) {
  return a.plan?.limits.reduce<PlanLimit | null>((m, l) => (!m || l.usedPercent > m.usedPercent ? l : m), null) ?? null;
}

function AccountBar({ a, maxTokens }: { a: AccountUsage; maxTokens: number }) {
  const limit = a.signedIn === false ? null : busiestLimit(a);
  const planName = a.signedIn === false ? null : a.authPlan ?? a.plan?.plan;
  const email = a.signedIn === false ? null : a.email;
  const status = a.signedIn === false ? 'Signed out' : a.kind === 'key' ? 'API key' : email ?? (a.signedIn ? 'Account detected' : 'Previously used');
  const sub = a.turns
    ? `${email ? `${email} · ` : ''}${a.turns} ${a.turns === 1 ? 'run' : 'runs'}${a.lastUsed ? ` · ${ago(a.lastUsed)}` : ''}${a.topModel ? ` · ${a.topModel}` : ''}`
    : `${status} · no runs yet`;
  const title = [a.email ? `Signed in as ${a.email}` : null, limit ? `${limit.usedPercent}% of the ${windowLabel(limit)} limit used` : null, a.saved ? `${compactTokens(a.saved)} estimated tokens saved` : null].filter(Boolean).join('\n');
  return limit ? (
    <Bar id={a.id} label={a.label} tag={planName ? cap(planName) : null} value={`${limit.usedPercent}% · ${windowLabel(limit)}`} ratio={limit.usedPercent / 100} tone={meterTone(limit.usedPercent)} sub={sub} title={title} />
  ) : (
    <Bar id={a.id} label={a.label} tag={planName ? cap(planName) : null} value={a.tokens ? compactTokens(a.tokens) : '—'} ratio={a.tokens / maxTokens} tone="c1" sub={sub} title={title || 'Tokens spent, against your busiest account'} />
  );
}

const SIGN_IN_COPY: Record<AgentAccount['id'], string> = {
  'claude-code': 'Your Claude plan, through Claude Code.',
  'gemini-cli': 'Connect your Google account with Antigravity (agy).',
  cursor: 'Check your Cursor login through Cursor Agent.',
  opencode: 'Connect a Go account through OpenCode.',
  codex: 'Your ChatGPT plan, through Codex.',
};

const KEY_ROWS: readonly { readonly id: KeyProvider; readonly label: string; readonly desc: string; readonly hint: string; readonly getUrl?: string }[] = [
  { id: 'groq', label: 'Groq', desc: 'Ultra-fast coding models (Llama 3.3, Kimi K2, Qwen 3, GPT-OSS) and Whisper voice dictation.', hint: 'gsk_…', getUrl: 'https://console.groq.com/keys' },
  { id: 'fireworks', label: 'Fireworks', desc: 'Fast open-weight inference (DeepSeek V3.1, Kimi K2, Qwen 3 Coder 480B, GLM 4.5).', hint: 'fw_…', getUrl: 'https://fireworks.ai/account/api-keys' },
  { id: 'openrouter', label: 'OpenRouter', desc: 'Every model on OpenRouter — threads in the composer and Create: GPT Image, FLUX, Veo, Runway, Lyria 4 songs, ElevenLabs v4 voices, Grok.', hint: 'sk-or-…', getUrl: 'https://openrouter.ai/keys' },
  { id: 'cerebras', label: 'Cerebras', desc: 'Fast open-weight models for routine turns.', hint: 'csk-…', getUrl: 'https://cloud.cerebras.ai/' },
  { id: 'together', label: 'Together AI', desc: 'Hosted open-weight coding models (Qwen 3 Coder, DeepSeek V3.1, Llama 3.3, Kimi K2).', hint: 'tgp_v1_…', getUrl: 'https://api.together.xyz/settings/api-keys' },
  { id: 'deepseek', label: 'DeepSeek', desc: 'Direct DeepSeek Chat (V3) and Reasoner (R1) API.', hint: 'sk-…', getUrl: 'https://platform.deepseek.com/api_keys' },
  { id: 'anthropic', label: 'Anthropic API', desc: 'Claude models with your own API key.', hint: 'sk-ant-…', getUrl: 'https://console.anthropic.com/settings/keys' },
  { id: 'openai', label: 'OpenAI API', desc: 'GPT-5.2, o3 models and cloud voice dictation.', hint: 'sk-proj-…', getUrl: 'https://platform.openai.com/api-keys' },
  { id: 'google', label: 'Google AI (Gemini & Nano Banana)', desc: 'Gemini models and Create (images, logos, photo edits). Key from aistudio.google.com.', hint: 'AIza…', getUrl: 'https://aistudio.google.com/apikey' },
  { id: 'xai', label: 'xAI (Grok)', desc: 'Grok 4.7 threads in the composer and Create: Grok Imagine photos and video, Grok Voice. Without it, Grok runs on your OpenRouter key.', hint: 'xai-…', getUrl: 'https://console.x.ai/' },
  { id: 'higgsfield', label: 'Higgsfield', desc: 'Create: video generation (Kling on Higgsfield). Paste KEY_ID:KEY_SECRET from cloud.higgsfield.ai.', hint: 'key-id:key-secret', getUrl: 'https://cloud.higgsfield.ai/' },
  { id: 'elevenlabs', label: 'ElevenLabs', desc: 'Create: songs and music with ElevenLabs Music.', hint: 'sk_…', getUrl: 'https://elevenlabs.io/app/settings/api-keys' },
  { id: 'github', label: 'GitHub', desc: 'Lists and clones your repositories when opening a workspace. Without a token, SkimpCode uses the GitHub CLI sign-in (gh auth login).', hint: 'github_pat_… or ghp_…', getUrl: 'https://github.com/settings/tokens' },
];

/** Recognizes the provider from common API key prefixes so pasting any key takes one click. */
export function detectKeyProvider(raw: string): KeyProvider | null {
  const k = raw.trim();
  if (!k) return null;
  if (k.startsWith('vck_')) return 'tokenpass';
  if (k.startsWith('gsk_')) return 'groq';
  if (k.startsWith('fw_')) return 'fireworks';
  if (k.startsWith('sk-or-')) return 'openrouter';
  if (k.startsWith('sk-ant-')) return 'anthropic';
  if (k.startsWith('csk-')) return 'cerebras';
  if (k.startsWith('xai-')) return 'xai';
  if (k.startsWith('AIza')) return 'google';
  if (k.startsWith('tgp_v1_')) return 'together';
  if (k.startsWith('ghp_') || k.startsWith('github_pat_')) return 'github';
  if (k.startsWith('sk-proj-')) return 'openai';
  if (k.startsWith('sk_') && !k.startsWith('sk-')) return 'elevenlabs';
  return null;
}

const keySourceLabel = (source: string): string =>
  source === 'stored' || source === 'keychain' ? 'Saved in Keychain' : source === 'env' || source === 'environment' ? 'From environment' : source === 'none' ? 'Not set' : source;

export function AccountConnections({ sources }: { sources: ReturnType<typeof useAccountSources> }) {
  const { agents, keys, local, emails = [], refresh, setKeys, checking, problem } = sources;
  const logins = useMemo(() => extraLogins(sources.lists), [sources.lists]);
  const bundles = useMemo(() => buildEmailBundles(agents, sources.lists, emails), [agents, sources.lists, emails]);
  const [busy, setBusy] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [quickKey, setQuickKey] = useState('');
  const [quickTarget, setQuickTarget] = useState<KeyProvider>('groq');
  const [emailDraft, setEmailDraft] = useState('');
  const [note, setNote] = useState('');
  const detectedProvider = useMemo(() => detectKeyProvider(quickKey), [quickKey]);
  const effectiveQuickTarget = detectedProvider ?? quickTarget;
  const desk = islxDesktop();
  const saveQuickKey = async () => {
    const val = quickKey.trim();
    if (!desk || !val) return;
    setBusy(true);
    try {
      const target = effectiveQuickTarget;
      setKeys(await desk.setProviderKey(target, val));
      setQuickKey('');
      const label = KEY_ROWS.find((k) => k.id === target)?.label ?? target;
      setNote(`Saved ${label} key to macOS Keychain — ready in the agent dropdown & seamless failover.`);
      window.dispatchEvent(new Event('islx:provider-settings-changed'));
      refresh();
    } catch { setNote('Could not save the key. Try again.'); }
    finally { setBusy(false); }
  };
  const connectAllInstalled = async () => {
    const missing = agents.filter((a) => a.installed && !a.signedIn && a.id !== 'cursor');
    if (!desk || !missing.length) return;
    setBusy(true);
    try {
      for (const a of missing) await desk.agentSignIn?.(a.id);
      sources.expectLogin();
      setNote(`Opened sign-in for ${missing.map((a) => a.label).join(', ')}. Return here to auto-detect.`);
    } catch { setNote('Could not start sign-in. Try again.'); }
    finally { setBusy(false); }
  };
  const signIn = async (id: AgentAccount['id'], switchAccount = false) => {
    setBusy(true);
    try {
      const r = await desk?.agentSignIn?.(id, switchAccount ? { switchAccount: true } : undefined);
      if (r?.ok) sources.expectLogin();
      setNote(r?.ok ? 'Finish in Terminal. Return here to check your login.' : 'Could not start sign-in. Check the CLI installation.');
    } catch { setNote('Could not start sign-in. Try again.'); }
    finally { setBusy(false); }
  };
  const connectForEmail = async (
    rawEmail: string,
    opts?: { readonly providers?: readonly BundleAgentId[]; readonly switchSingleSession?: boolean },
  ) => {
    const clean = cleanBundleEmail(rawEmail);
    if (!desk || !clean) {
      setNote('Enter a valid email address first.');
      return;
    }
    setBusy(true);
    try {
      if (desk.connectEmailAccounts) {
        const res = await desk.connectEmailAccounts(clean, opts);
        refresh();
        if (!res.ok) {
          setNote(res.reason || 'Could not open Terminal sign-in.');
          return;
        }
        if (res.started.length > 0) {
          sources.expectLogin();
          setEmailDraft('');
          setNote(`Finish signing in with ${clean} in Terminal (${res.started.length} ${res.started.length === 1 ? 'CLI' : 'CLIs'}). Return here to auto-detect.`);
        } else if (res.skippedActiveElsewhere.length > 0) {
          setEmailDraft('');
          setNote(`${clean} is connected on parallel CLIs. Use "Switch here" on Antigravity or Cursor to switch single-login CLIs.`);
        } else {
          setEmailDraft('');
          setNote(`All installed CLIs are already connected for ${clean}.`);
        }
        return;
      }
      if (opts?.providers?.length === 1) {
        const r = await desk.agentSignIn?.(opts.providers[0]!, { switchAccount: opts.switchSingleSession, email: clean });
        if (r?.ok) sources.expectLogin();
        setNote(r?.ok ? `Finish signing in with ${clean} in Terminal.` : 'Could not start sign-in.');
      }
    } catch (err) {
      setNote(`Could not start sign-in: ${errText(err)}`);
    } finally {
      setBusy(false);
    }
  };
  const addEmailOnly = async (rawEmail: string) => {
    const clean = cleanBundleEmail(rawEmail);
    if (!desk?.addAccountEmail || !clean) {
      setNote('Enter a valid email address.');
      return;
    }
    setBusy(true);
    try {
      await desk.addAccountEmail(clean);
      setEmailDraft('');
      setNote(`Added ${clean}. Click Connect missing or any provider below to sign it in.`);
      refresh();
    } catch (err) {
      setNote(errText(err));
    } finally {
      setBusy(false);
    }
  };
  const removeEmail = async (email: string) => {
    if (!desk?.removeAccountEmail) return;
    await desk.removeAccountEmail(email).catch(() => undefined);
    refresh();
  };
  const saveKey = async (id: KeyProvider, remove = false) => {
    const value = (drafts[id] ?? '').trim();
    if (!desk || (!remove && !value)) return;
    setBusy(true);
    try {
      setKeys(await desk.setProviderKey(id, remove ? null : value));
      setDrafts(d => ({ ...d, [id]: '' }));
      setNote(remove ? 'Saved key removed.' : 'Key saved. Provider access has not been tested.');
      refresh();
    } catch { setNote('Could not update the key. Try again.'); }
    finally { setBusy(false); }
  };
  /** Another login for the same agent: a fresh profile folder, signed in through the agent's own flow in Terminal. */
  const signInLogin = async (agent: AgentAccount['id'], id: string) => {
    try {
      await desk?.signInAgentAccount(agent, id);
      sources.expectLogin();
      setNote('Finish signing in in the Terminal window, then press Check again.');
    } catch (err) {
      setNote(`Could not open sign-in: ${errText(err)}`);
    }
  };
  const addLogin = async (agent: AgentAccount['id']) => {
    if (!desk?.addAgentAccount) return;
    try {
      const { account } = await desk.addAgentAccount(agent, '');
      refresh();
      await signInLogin(agent, account.id);
    } catch (err) {
      setNote(`Login not added: ${errText(err)}`);
    }
  };
  const removeLogin = async (agent: AgentAccount['id'], id: string) => {
    await desk?.removeAgentAccount(agent, id).catch(() => undefined);
    refresh();
  };
  const hasEmailHub = Boolean(desk?.connectEmailAccounts || bundles.length > 0);
  return (
    <div className="account-connections">
      <div className="account-status">
        <span role="status">{checking ? 'Checking this Mac…' : problem || note || 'Sign in to one provider or continue locally.'}</span>
        <button type="button" className="hb-add__btn" disabled={busy || checking || !desk} onClick={() => { setNote(''); refresh(); }}>Check again</button>
      </div>
      <section>
        <div className="hb-sec-head">
          <h3>Coding agents</h3>
          {agents.some((a) => a.installed && !a.signedIn && a.id !== 'cursor') ? (
            <button type="button" className="hb-add__btn hb-add__btn--accent" disabled={busy || checking || !desk} onClick={() => void connectAllInstalled()}>
              Connect all installed
            </button>
          ) : null}
        </div>
        <p className="hb-add__hint">Sign in to multiple accounts or API keys — when one hits a usage limit, the next seamlessly takes over without dropping your chat.</p>
        <ul>
          {agents.map((g) => (
            <Fragment key={g.id}>
              <li className="hb-add__row">
                <AccountMark id={g.id} label={g.label} />
                <div>
                  <strong>{g.label}</strong>
                  <span>{!g.installed ? 'Not installed on this Mac.' : g.signedIn ? `Detected${g.email ? ` as ${g.email}` : ''}${g.plan ? ` · ${cap(g.plan)}` : g.method ? ` · ${g.method}` : ''}` : SIGN_IN_COPY[g.id]}</span>
                </div>
                {g.installed ? <button type="button" className="hb-add__btn" disabled={busy || checking} onClick={() => void signIn(g.id, g.signedIn)}>{g.signedIn ? 'Switch account' : 'Sign in'}</button> : null}
                {g.installed && desk?.addAgentAccount && LOGIN_AGENTS.some(([agent]) => agent === g.id) ? <button type="button" className="hb-add__btn" disabled={busy || checking} title={`Sign in to another ${g.label} account. When one runs out of usage, the next takes the same turn.`} onClick={() => void addLogin(g.id)}>Add login</button> : null}
              </li>
              {logins.filter((l) => l.agent === g.id).map(({ login }) => (
                <li key={login.id} className="hb-add__row hb-add__row--login">
                  <AccountMark id={g.id} label={g.label} />
                  <div>
                    <strong>{extraLoginTitle(g.label, login)}</strong>
                    <span>{accountLabel(login)}{login.plan ? ` · ${cap(login.plan)}` : ''}</span>
                  </div>
                  {login.status === 'signed-out' ? <button type="button" className="hb-add__btn" onClick={() => void signInLogin(g.id, login.id)}>Sign in</button> : null}
                  <button type="button" className="hb-add__btn" aria-label={`Remove ${g.label} · ${login.label}`} onClick={() => void removeLogin(g.id, login.id)}>Remove</button>
                </li>
              ))}
            </Fragment>
          ))}
          {!checking && agents.length === 0 ? <li className="hb-add__row"><span>No agent accounts detected.</span></li> : null}
        </ul>
      </section>
      {hasEmailHub ? (
        <details className="account-more hb-emails">
          <summary>Several email addresses{bundles.length > 1 ? ` · ${bundles.length}` : ''}</summary>
          <p className="hb-add__hint">
            Use the same address with every agent. Claude Code and Codex can keep several signed in at once. Antigravity and Cursor use one at a time.
          </p>
          {desk?.addAccountEmail ? (
            <form
              className="hb-email-form"
              onSubmit={(e) => {
                e.preventDefault();
                void connectForEmail(emailDraft, { switchSingleSession: false });
              }}
            >
              <input
                type="email"
                autoComplete="email"
                placeholder="you@gmail.com"
                aria-label="Account email address"
                value={emailDraft}
                disabled={!desk || busy}
                onChange={(e) => setEmailDraft(e.target.value)}
              />
              <button
                type="button"
                className="hb-add__btn"
                disabled={!desk || busy || !cleanBundleEmail(emailDraft)}
                onClick={() => void addEmailOnly(emailDraft)}
              >
                Add email
              </button>
              <button
                type="submit"
                className="hb-add__btn hb-add__btn--accent"
                disabled={!desk || busy || !cleanBundleEmail(emailDraft)}
              >
                Add &amp; connect
              </button>
            </form>
          ) : null}
          {bundles.length > 0 ? (
            <ul className="hb-email-list">
              {bundles.map((b) => (
                <li key={b.email} className="hb-email-card" data-testid={`email-bundle-${b.email}`}>
                  <div className="hb-email-card__head">
                    <strong>{b.email}</strong>
                    <span className="hb-tag">{b.connectedCount} of {b.installedCount || 4} connected</span>
                    <div className="hb-email-card__actions">
                      {b.missingConnectable.length > 0 && desk?.connectEmailAccounts ? (
                        <button
                          type="button"
                          className="hb-add__btn hb-add__btn--accent"
                          disabled={busy || checking}
                          aria-label={`Connect missing agents for ${b.email}`}
                          onClick={() => void connectForEmail(b.email, { providers: b.missingConnectable, switchSingleSession: false })}
                        >
                          Connect missing ({b.missingConnectable.length})
                        </button>
                      ) : null}
                      {b.saved && desk?.removeAccountEmail ? (
                        <button
                          type="button"
                          className="hb-add__btn"
                          disabled={busy}
                          aria-label={`Remove saved email ${b.email}`}
                          title={b.connectedCount > 0 ? 'Remove saved email pin (active CLI logins stay signed in)' : `Remove ${b.email}`}
                          onClick={() => void removeEmail(b.email)}
                        >
                          ×
                        </button>
                      ) : null}
                    </div>
                  </div>
                  <div className="hb-email-slots">
                    {b.slots.map((s) => (
                      <div key={s.id} className="hb-email-slot" data-state={s.state}>
                        <AccountMark id={s.id} label={s.label} />
                        <div className="hb-email-slot__body">
                          <strong>{s.label}</strong>
                          <span>{s.detail}</span>
                        </div>
                        {s.state === 'missing' && desk ? (
                          <button
                            type="button"
                            className="hb-add__btn"
                            disabled={busy || checking}
                            aria-label={`Connect ${s.label} for ${b.email}`}
                            onClick={() => void connectForEmail(b.email, { providers: [s.id], switchSingleSession: true })}
                          >
                            Connect
                          </button>
                        ) : s.state === 'active-elsewhere' && desk ? (
                          <button
                            type="button"
                            className="hb-add__btn"
                            disabled={busy || checking}
                            aria-label={`Switch ${s.label} to ${b.email}`}
                            title={`${s.label} keeps one active login at a time. Click to sign out ${s.activeEmail || 'the current login'} and sign in ${b.email}.`}
                            onClick={() => void connectForEmail(b.email, { providers: [s.id], switchSingleSession: true })}
                          >
                            Switch here
                          </button>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
        </details>
      ) : null}
      <details className="account-more account-keys" open>
        <summary>API keys &amp; Token Pass{((n) => n ? ` · ${n} saved` : '')(KEY_ROWS.filter(k => keys?.[k.id]?.configured).length)}</summary>
        <p className="hb-add__hint">Paste any key below — SkimpCode auto-detects Vercel Token Pass, Groq, Fireworks, OpenRouter, Cerebras, Together, Anthropic, OpenAI, Google, xAI, and GitHub and stores it encrypted in your Keychain.</p>
        <form
          className="hb-quick-key"
          data-testid="quick-paste-key-form"
          onSubmit={(e) => {
            e.preventDefault();
            void saveQuickKey();
          }}
        >
          <input
            type="password"
            autoComplete="off"
            aria-label="Paste any API key"
            placeholder="Paste any key (vck_…, gsk_…, fw_…, sk-or-…, sk-ant-…, AIza…)"
            value={quickKey}
            disabled={!desk || busy}
            onChange={(e) => setQuickKey(e.target.value)}
          />
          <select
            aria-label="Provider for pasted key"
            value={effectiveQuickTarget}
            disabled={!desk || busy || Boolean(detectedProvider)}
            onChange={(e) => setQuickTarget(e.target.value as KeyProvider)}
          >
            {KEY_ROWS.map((k) => (
              <option key={k.id} value={k.id}>
                {detectedProvider === k.id ? `Detected: ${k.label}` : k.label}
              </option>
            ))}
          </select>
          <button type="submit" className="hb-add__btn hb-add__btn--accent" disabled={!desk || busy || !quickKey.trim()}>
            Quick Save
          </button>
        </form>
        <ul>{KEY_ROWS.map(k => {
          const state = keys?.[k.id];
          return <li key={k.id} className="hb-add__row">
            <div>
              <strong>
                {k.label}
                {k.getUrl ? <> · <a className="hb-key-link" href={k.getUrl} target="_blank" rel="noreferrer">Get key ↗</a></> : null}
              </strong>
              <span>{state ? keySourceLabel(state.source) : 'Status unavailable'}</span>
              <small>{k.desc}</small>
            </div>
            <form className="hb-add__key" onSubmit={e => { e.preventDefault(); void saveKey(k.id); }}>
              <input type="password" autoComplete="off" placeholder={state?.configured ? 'Replace key' : k.hint}
                aria-label={k.label + ' API key'} value={drafts[k.id] ?? ''} disabled={!desk || busy}
                onChange={e => setDrafts(d => ({ ...d, [k.id]: e.target.value }))} />
              <button className="hb-add__btn" disabled={!desk || busy || !drafts[k.id]?.trim()}>Save</button>
              {state && ['stored','keychain'].includes(state.source) &&
                <button type="button" className="hb-add__btn" disabled={busy} aria-label={'Remove ' + k.label + ' key'} onClick={() => void saveKey(k.id, true)}>Remove</button>}
            </form>
          </li>;
        })}</ul>
      </details>
      <details className="account-more">
        <summary>Models on this Mac{local.length ? ` · ${local.reduce((n, r) => n + r.models.length, 0)}` : ''}</summary>
        {local.length ? local.map(r => <div key={r.id} className="account-local">
          <strong>{r.label}</strong>
          <ul>{r.models.map(m => <li key={m.name}>{m.name} · {gb(m.bytes)}</li>)}</ul>
        </div>) : <p className="hb-add__hint">None yet. Install Ollama or LM Studio and download a model. It shows up here.</p>}
      </details>
    </div>
  );
}

function AddAccounts({ sources, onClose }: { sources: ReturnType<typeof useAccountSources>; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} className="hb-add" onClose={onClose} aria-labelledby="hb-add-h">
    <header className="hb-add__head">
      <h2 id="hb-add-h">Models &amp; keys</h2>
      <button type="button" className="hb-add__x" onClick={onClose} aria-label="Close">×</button>
    </header>
    <AccountConnections sources={sources} />
  </dialog>;
}

/** Under the clock: every model account and local runtime as its own small bar, plus the way to add more. */
export function AccountsPanel({ threads }: { threads: readonly ConversationThread[] }) {
  const sources = useAccountSources();
  const { keys, agents, local, cloud, lists, refresh } = sources;
  const logins = useMemo(() => extraLogins(lists), [lists]);
  const [adding, setAdding] = useState(false);
  const who = useAccount();
  const accounts = useMemo(() => accountsFrom(threads, keys, agents), [threads, keys, agents]);
  if (usePreview()) {
    const [first, ...others] = [
      ...accounts.map(a => {
        const limit = busiestLimit(a);
        const value = limit ? `${limit.usedPercent}% · ${windowLabel(limit)}` : a.tokens ? compactTokens(a.tokens) + ' tokens'
          : a.signedIn === false ? 'Signed out' : 'No runs yet';
        return { label: a.label, value };
      }),
      ...logins.map(({ name, login }) => ({ label: `${name} · ${login.label}`, value: accountLabel(login) })),
      ...local.map(r => ({ label: r.label, value: r.models.length + ' models' })),
    ];
    return <WidgetPreview value={first?.label ?? 'Add account'} detail={first?.value} readings={others.slice(0, 5)} text />;
  }
  const maxTokens = Math.max(1, ...accounts.map((a) => a.tokens));
  const maxBytes = Math.max(1, ...local.map((r) => r.models.reduce((s, m) => s + m.bytes, 0)));
  const maxRecent = Math.max(1, ...logins.map((l) => l.login.recentTokens ?? 0));
  return (
    <section className="hb-accounts" aria-label="Accounts">
      <header className="hb-accounts__head">
        <span>Accounts</span>
        <small>{who.signedIn ? 'Signed in to SkimpCode' : 'Local profile'}</small>
        <button type="button" className="hb-add-badge" onClick={() => { refresh(); setAdding(true); }}>+ Add account</button>
      </header>
      {cloud && <p>SkimpCode Cloud · {cap(cloud)}</p>}
      {accounts.length || logins.length || local.length ? (
        <ul className="hb-accounts__bars">
          {accounts.map((a) => <AccountBar key={a.id} a={a} maxTokens={maxTokens} />)}
          {logins.map(({ agent, name, login }) => (
            <Bar key={`${agent}:${login.id}`} id={agent} label={extraLoginTitle(name, login)} tag={login.plan ? cap(login.plan) : null} value={login.status === 'out' ? 'Out' : login.status === 'signed-out' ? 'Signed out' : compactTokens(login.recentTokens ?? 0)}
              ratio={(login.recentTokens ?? 0) / maxRecent} tone={login.status === 'ready' ? 'c2' : 'down'} sub={accountLabel(login)} title={`Extra ${name} login${login.email ? ` (${login.email})` : ''}: when one login runs out of usage, the next takes the same turn.`} />
          ))}
          {local.map((r) => {
            const bytes = r.models.reduce((s, m) => s + m.bytes, 0);
            return (
              <Bar key={r.id} id={r.id} label={r.label} tag="Local" value={`${r.models.length} ${r.models.length === 1 ? 'model' : 'models'}`} ratio={bytes / maxBytes} tone="c3"
                sub={`${gb(bytes)} · ${r.models.slice(0, 3).map((m) => m.name.split('/').pop()).join(', ')}${r.models.length > 3 ? '…' : ''}`} title={r.models.map((m) => `${m.name} · ${gb(m.bytes)}`).join('\n')} />
            );
          })}
        </ul>
      ) : (
        <p className="hb-empty">No model accounts yet. Add one to see its usage here.</p>
      )}
      {adding && <AddAccounts onClose={() => setAdding(false)} sources={sources} />}
    </section>
  );
}

/** What all the runs add up to: the Usage insights widget's row of numbers. */
export function InsightsStrip({ threads }: { threads: readonly ConversationThread[] }) {
  const i = useMemo(() => insightsFrom(threads), [threads]);
  if (usePreview()) return <WidgetPreview value={compactTokens(i.tokensSaved)} detail="Tokens saved" ratio={i.savedShare ?? undefined}
    readings={[
      { label: 'Tokens used', value: compactTokens(i.tokensUsed) },
      { label: 'Runs this week', value: i.turnsThisWeek },
      { label: 'Answered locally', value: i.answeredLocally },
      { label: 'Top model', value: i.topModel?.id ?? '—' },
    ]} />;
  const delta = i.turnsThisWeek - i.turnsLastWeek;
  return (
    <div className="ck-kpis" aria-label="Usage insights">
      <Kpi label="Tokens saved" value={compactTokens(i.tokensSaved)} sub={i.savedShare !== null ? `${Math.round(i.savedShare * 100)}% of the would-be bill` : 'Shows after a saving'} />
      <Kpi label="This week" value={i.weekMultiplier !== null ? `${i.weekMultiplier.toFixed(1)}×` : '—'} sub="work per plan token" />
      <Kpi label="Top model" value={i.topModel ? i.topModel.id : '—'} sub={i.topModel ? `${Math.round(i.topModel.share * 100)}% of agent runs` : 'No agent runs yet'} />
      <Kpi label="Prompt cache" value={i.cacheShare !== null ? `${Math.round(i.cacheShare * 100)}%` : '—'} sub="of input read from cache" />
      <Kpi label="Runs this week" value={String(i.turnsThisWeek)} sub={i.turnsLastWeek || i.turnsThisWeek ? `${delta >= 0 ? '+' : ''}${delta} vs last week` : undefined} />
      <Kpi label="Per run" value={i.avgTokensPerTurn !== null ? compactTokens(i.avgTokensPerTurn) : '—'} sub={`${compactTokens(i.tokensUsed)} used · ${i.answeredLocally} answered locally`} />
    </div>
  );
}
