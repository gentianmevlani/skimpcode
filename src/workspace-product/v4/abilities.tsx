/*
 * Abilities: one searchable place for everything the agent can do — verified 0-token skills, multi-stage
 * ExoSkill pipelines and event-driven reflexes. Replaces the Verified Skills, Reflexes and Skill Catalog
 * pages. Opened from the composer's + menu and the command palette.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { ASSURANCE_CLASS_LABELS, capabilitySlashToken } from '../workspaceClient';
import { islxDesktop, type ProviderKeys } from './desktop';
import { IntegerRun, SavedFunctions, type SavedTarget } from './saved-functions';
import { MarketplaceView } from './marketplace';
import { errText, type V4Ctx } from './model';
import { EXO_SKILLS } from './skills';
import { plural } from '../../../shared/vibecheck';
import { Icon, Switch, Tag, ago, short } from './ui';

export const EXOSKILL_STAGES: Readonly<Record<string, readonly string[]>> = {
  'exo.repo_deep_assurance': ['Index AST', 'Route Map', 'Secret Scan', 'VibeCheck', 'Seal Receipt'],
  'exo.meridian_3d_landing_ship': ['Blueprint', 'Scaffold', 'Anti-Slop 98', '60fps Budget', 'B7 Witness', 'Ship Gate'],
  'exo.portfolio_growth_intelligence': ['Crawl Meta', 'Claim Ledger', 'Taint Scan', 'Rank Opportunities'],
  'exo.crystallize_verified_hotpath': ['Extract Pure Fn', 'Dual-SMT Check', 'Wasm Lower', 'Admit Resolver'],
  'exo.drift_recovery_and_resynthesize': ['6-Axis Poll', 'Isolate Stale', 'Re-Verify DAG', 'Restore Receipt'],
  'exo.witnessed_ui_verification': ['Observe DOM', 'Ground Target', 'Volition Check', 'Actuate', 'B7 Pixel Hash', 'Compound'],
  'exo.rea_swarm_crystallize': ['REA Dissect', 'Cleanroom .islx', 'Dual-SMT + Challenger', 'Polyglot Codegen', 'Crystallize Library'],
};

/** Reflexes the workspace can fire on demand. Others fire on their own ledger events. */
const SIMULATE: Readonly<Record<string, { readonly label: string; readonly run: (ctx: V4Ctx) => Promise<unknown> }>> = {
  'reflex.on_release_tag_require_approval': {
    label: 'Publish a test release tag',
    run: (ctx) => ctx.client.triggerReleaseTagReflex(`v0.0.0-sim.${Date.now().toString(36)}`),
  },
  'reflex.on_repo_open_vibecheck': {
    label: 'Run repo-open assurance',
    run: (ctx) => ctx.client.runVibecheckRepoAssurance(),
  },
};

type Kind = 'skill' | 'pipeline' | 'reflex' | 'plugin';
const KIND_LABEL: Record<Kind, string> = { skill: 'Skill', pipeline: 'Pipeline', reflex: 'Reflex', plugin: 'Plugin' };
const KIND_PLURAL: Record<Kind, string> = { skill: 'Skills', pipeline: 'Pipelines', reflex: 'Reflexes', plugin: 'Plugins' };
const KIND_ICON: Record<Kind, string> = { skill: 'box', pipeline: 'spark', reflex: 'bolt', plugin: 'create' };

/** Create's generators. Agents reach them through islx_create; the key lives in Settings › Providers & keys. */
const PLUGINS: readonly { readonly id: 'google' | 'higgsfield' | 'elevenlabs' | 'xai' | 'openrouter'; readonly title: string; readonly summary: string; readonly category: string }[] = [
  { id: 'xai', title: 'Grok', summary: "xAI's Grok Imagine for photos and logos, Grok Imagine Video 1.5 for 1-15 second clips with sound, and Grok Voice for voice-overs (eve, ara, rex, sal, leo). Without an xAI key they run on OpenRouter.", category: 'Create · Image, video & voice' },
  { id: 'openrouter', title: 'OpenRouter studio', summary: 'One key for GPT Image 2.6, FLUX 3.1, Seedream 5.5, Veo 3.1, Runway Gen-4.5, Hailuo 3, Lyria 4 songs, ElevenLabs v4 and Gemini voices, plus Nano Banana, Seedance and Grok.', category: 'Create · Image, video, music & voice' },
  { id: 'google', title: 'Nano Banana', summary: "Google's image models (Nano Banana 2.1 and Pro) for photos, logos, posters and edits of existing images, plus Gemini for résumés, letters and other documents.", category: 'Create · Image & documents' },
  { id: 'higgsfield', title: 'Higgsfield', summary: 'Text-to-video with Kling on Higgsfield: 5 or 10 second clips with sound, in 16:9, 9:16 or 1:1.', category: 'Create · Video' },
  { id: 'elevenlabs', title: 'ElevenLabs Music', summary: 'Songs, beats, jingles and soundtracks from a description, 10 seconds to 5 minutes.', category: 'Create · Music' },
];

interface Ability {
  readonly id: string;
  readonly kind: Kind;
  readonly title: string;
  readonly summary: string;
  readonly category: string;
  /** Composer token for skills and pipelines. */
  readonly token?: string;
  readonly meta: string;
  readonly on?: boolean;
}

const titleCase = (s: string): string => s.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

export function useAbilities(ctx: V4Ctx): readonly Ability[] {
  const { capabilities, reflexes } = ctx.snap;
  const [keys, setKeys] = useState<ProviderKeys | null>(null);
  useEffect(() => {
    const desk = islxDesktop();
    if (!desk?.providerKeys) return;
    void Promise.resolve(desk.providerKeys()).catch(() => undefined).then((next) => {
      if (next) setKeys(next);
    });
  }, []);
  return useMemo(
    () => [
      ...capabilities.map<Ability>((c) => ({
        id: c.capabilityId,
        kind: 'skill',
        title: c.title || (c.key.split('@')[0] ?? c.key),
        summary: c.summary,
        category: titleCase(c.domainFacets[0] ?? 'General'),
        token: capabilitySlashToken(c),
        meta: `${(c.provenance?.reuseCount ?? 0).toLocaleString()} reuses · 0 tokens`,
      })),
      ...EXO_SKILLS.map<Ability>((s) => ({
        id: s.id,
        kind: 'pipeline',
        title: s.title,
        summary: s.summary,
        category: s.category,
        token: `/${s.id}`,
        meta: `${(EXOSKILL_STAGES[s.id] ?? ['Execute', 'Verify', 'Receipt']).length} verified stages`,
      })),
      ...reflexes.map<Ability>((r) => ({
        id: r.reflexId,
        kind: 'reflex',
        title: r.name,
        summary: r.description,
        category: 'Automation',
        meta: `${plural(r.executionsCount, 'run')}${r.lastExecutedAt ? ` · last ${ago(r.lastExecutedAt)}` : ''}`,
        on: r.enabled,
      })),
      ...PLUGINS.map<Ability>((p) => ({
        id: p.id,
        kind: 'plugin',
        title: p.title,
        summary: p.summary,
        category: p.category,
        meta: keys?.[p.id]?.configured ? 'Connected · agents use it via islx_create' : 'Needs a key',
        on: Boolean(keys?.[p.id]?.configured),
      })),
    ],
    [capabilities, reflexes, keys],
  );
}

const sections = ['abilities', 'saved', 'marketplace'] as const;

export function AbilitiesPanel({ ctx, saved }: { readonly ctx: V4Ctx; readonly saved?: SavedTarget }) {
  const all = useAbilities(ctx);
  const [top, setTop] = useState<(typeof sections)[number]>(saved ? 'saved' : 'abilities');
  const [kind, setKind] = useState<'all' | Kind>('all');
  const [q, setQ] = useState('');
  const [selId, setSelId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);

  const needle = q.trim().toLowerCase();
  const list = all.filter(
    (a) => (kind === 'all' || a.kind === kind) && `${a.title} ${a.summary} ${a.category} ${a.token ?? ''}`.toLowerCase().includes(needle),
  );
  const sel = list.find((a) => a.id === selId) ?? list[0];
  const count = (k: Kind) => all.filter((a) => a.kind === k).length;

  const act = async (id: string, label: string, fn: () => Promise<unknown>) => {
    setBusy(id);
    try {
      await fn();
      ctx.toast(label);
    } catch (e) {
      ctx.toast(errText(e));
    } finally {
      setBusy(null);
    }
  };

  const use = (a: Ability) => {
    if (!a.token) return;
    ctx.modal(null);
    ctx.go('work');
    ctx.draft(`${a.token} `);
  };

  return (
    <div className="ab" data-testid="abilities">
      <div className="ab-head">
        <div>
          <h2>Abilities</h2>
          <p className="muted">
            {top === 'abilities'
              ? 'Skills, pipelines and reflexes your agent can use. Type / in the prompt to use one.'
              : top === 'saved'
                ? 'Review recent edits and repeated combinations. Save verified functions for reuse in this project.'
                : 'Plugins from the marketplaces Claude Code installed on this machine. Browsing changes nothing. Installs apply to the open project only.'}
          </p>
        </div>
        <button type="button" className="icon-btn" aria-label="Close" onClick={() => ctx.modal(null)}>
          <Icon name="x" />
        </button>
      </div>
      <div
        className="tabs ab-top"
        role="tablist"
        aria-label="Abilities sections"
        onKeyDown={(e) => {
          const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
          if (!step) return;
          e.preventDefault();
          const next = sections[(sections.indexOf(top) + step + sections.length) % sections.length]!;
          setTop(next);
          e.currentTarget.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
        }}
      >
        {sections.map((t) => (
          <button key={t} type="button" role="tab" data-tab={t} aria-selected={top === t} tabIndex={top === t ? 0 : -1} className={`tab ${top === t ? 'active' : ''}`} onClick={() => setTop(t)}>
            {t === 'abilities' ? 'Abilities' : t === 'saved' ? 'Saved' : 'Marketplace'}
          </button>
        ))}
      </div>
      {top === 'marketplace' ? <MarketplaceView key={ctx.snap.project.repoPath} ctx={ctx} /> : top === 'saved' ? <SavedFunctions ctx={ctx} target={saved} /> : (
      <>
      <div className="ab-search">
        <Icon name="search" />
        <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search abilities" aria-label="Search abilities" />
      </div>
      <div className="ab-kinds" role="tablist">
        {(['all', 'skill', 'pipeline', 'reflex', 'plugin'] as const).map((k) => (
          <button key={k} type="button" role="tab" aria-selected={kind === k} className={kind === k ? 'active' : ''} onClick={() => setKind(k)}>
            {k === 'all' ? `All ${all.length}` : `${KIND_PLURAL[k]} ${count(k)}`}
          </button>
        ))}
      </div>
      <div className="ab-body">
        <div className="ab-list" role="listbox" aria-label="Abilities">
          {list.length === 0 ? <div className="empty">Nothing matches “{q}”.</div> : null}
          {list.map((a) => (
            <button
              key={`${a.kind}:${a.id}`}
              type="button"
              role="option"
              aria-selected={a.id === sel?.id}
              className={`ab-row ${a.id === sel?.id ? 'active' : ''}`}
              onClick={() => setSelId(a.id)}
              onDoubleClick={() => use(a)}
            >
              <span className={`ab-ico ${a.kind}`}>
                <Icon name={KIND_ICON[a.kind]} />
              </span>
              <span className="stretch">
                <b>{a.title}</b>
                <small>{a.summary}</small>
              </span>
              {a.kind === 'reflex' || a.kind === 'plugin' ? <span className={`ab-state ${a.on ? 'on' : ''}`}>{a.kind === 'plugin' ? (a.on ? 'Ready' : 'Add key') : a.on ? 'On' : 'Off'}</span> : <span className="ab-kind">{KIND_LABEL[a.kind]}</span>}
            </button>
          ))}
        </div>
        {sel ? <Detail ctx={ctx} a={sel} busy={busy === sel.id} act={act} use={use} /> : null}
      </div>
      </>
      )}
    </div>
  );
}

function Detail({
  ctx,
  a,
  busy,
  act,
  use,
}: {
  readonly ctx: V4Ctx;
  readonly a: Ability;
  readonly busy: boolean;
  readonly act: (id: string, label: string, fn: () => Promise<unknown>) => Promise<void>;
  readonly use: (a: Ability) => void;
}) {
  const { snap, client } = ctx;
  const cap = a.kind === 'skill' ? snap.capabilities.find((c) => c.capabilityId === a.id) : undefined;
  const integerInputs = cap?.permissionScope === 'pure' && cap.typedInputs?.length &&
    cap.typedInputs.every((field) => field.sort === 'Int' && field.required !== false)
    ? cap.typedInputs.map((field) => field.name) : null;
  const reflex = a.kind === 'reflex' ? snap.reflexes.find((r) => r.reflexId === a.id) : undefined;
  const history = reflex ? snap.reflexHistory.filter((h) => h.reflexId === reflex.reflexId).slice(0, 6) : [];
  const sim = reflex ? SIMULATE[reflex.reflexId] : undefined;
  const stages = a.kind === 'pipeline' ? EXOSKILL_STAGES[a.id] ?? ['Execute', 'Verify', 'Seal Receipt'] : null;

  return (
    <aside className="ab-detail" aria-label={`${a.title} details`}>
      <div className="ab-detail-top">
        <span className={`ab-ico big ${a.kind}`}>
          <Icon name={KIND_ICON[a.kind]} />
        </span>
        <div>
          <Tag>{KIND_LABEL[a.kind]}</Tag> <span className="tiny muted">{a.category}</span>
          <h3>{a.title}</h3>
        </div>
      </div>
      <p className="ab-summary">{a.summary}</p>

      <div className="ab-actions">
        {a.token ? (
          <button type="button" className="btn primary" onClick={() => use(a)}>
            <Icon name="arrowup" /> Use in prompt
          </button>
        ) : null}
        {cap && !integerInputs ? (
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() =>
              void act(a.id, `${a.title} ran`, async () => {
                const r = await client.invokeCapabilityDirect(cap.capabilityId);
                if (!r.ok) throw new Error('No verified execution receipt for this skill.');
                ctx.toast(`${a.title}: ${r.latencyMs} ms · 0 tokens · ${r.receiptId}`);
              })
            }
          >
            <Icon name="play" /> {busy ? 'Running…' : 'Test run'}
          </button>
        ) : null}
        {a.kind === 'plugin' ? (
          <>
            <button type="button" className="btn primary" onClick={() => { ctx.modal(null); ctx.go('create'); }}>
              <Icon name="create" /> Open Canvas
            </button>
            <button type="button" className="btn" onClick={() => { ctx.modal(null); ctx.openSettings('providers'); }}>
              <Icon name="key" /> {a.on ? 'Change key' : 'Add key'}
            </button>
          </>
        ) : null}
        {a.kind === 'pipeline' ? (
          <button type="button" className="btn" disabled={busy} onClick={() => void act(a.id, `${a.title} finished. Results are in the ledger.`, () => client.runExoSkill(a.id))}>
            <Icon name="play" /> {busy ? 'Running…' : 'Run now'}
          </button>
        ) : null}
        {reflex ? (
          <>
            <span className="row gap8 smalltext">
              <Switch on={reflex.enabled} label={`Turn ${reflex.name} ${reflex.enabled ? 'off' : 'on'}`} onToggle={() => void client.toggleReflex(reflex.reflexId)} />
              {reflex.enabled ? 'On' : 'Off'}
            </span>
            {sim ? (
              <button type="button" className="btn" disabled={busy} onClick={() => void act(a.id, `${sim.label}: done`, () => sim.run(ctx))}>
                <Icon name="play" /> {busy ? 'Running…' : sim.label}
              </button>
            ) : null}
          </>
        ) : null}
      </div>

      {cap && integerInputs && (
        <IntegerRun key={cap.key} ctx={ctx} capabilityId={cap.capabilityId} params={integerInputs} disabled={busy}
          action={(_, fn) => act(a.id, `${a.title} ran`, fn)} />
      )}

      <dl className="ab-facts">
        {cap ? (
          <>
            <dt>Token</dt>
            <dd className="mono">{a.token}</dd>
            <dt>Version</dt>
            <dd className="mono">{cap.version}</dd>
            <dt>Assurance</dt>
            <dd>{cap.assuranceClass ? ASSURANCE_CLASS_LABELS[cap.assuranceClass] : cap.assuranceTier}</dd>
            <dt>Runs as</dt>
            <dd>{titleCase(cap.executionMode)}</dd>
            <dt>Reuses</dt>
            <dd>{(cap.provenance?.reuseCount ?? 0).toLocaleString()}</dd>
            {cap.triggerPhrases.length ? (
              <>
                <dt>Triggers on</dt>
                <dd>{cap.triggerPhrases.slice(0, 4).join(' · ')}</dd>
              </>
            ) : null}
            <dt>Artifact</dt>
            <dd className="mono dim">{short(cap.artifactSha256 ?? cap.wasmSha256, 6)}</dd>
          </>
        ) : null}
        {a.kind === 'pipeline' ? (
          <>
            <dt>Token</dt>
            <dd className="mono">{a.token}</dd>
          </>
        ) : null}
        {reflex ? (
          <>
            <dt>Listens for</dt>
            <dd>{reflex.transitionTypes.map(titleCase).join(' · ') || 'Any ledger transition'}</dd>
            {reflex.entityTypes.length ? (
              <>
                <dt>On</dt>
                <dd>{reflex.entityTypes.map(titleCase).join(' · ')}</dd>
              </>
            ) : null}
            <dt>Runs</dt>
            <dd>{reflex.executionsCount}</dd>
            <dt>Last</dt>
            <dd>
              {titleCase(reflex.lastStatus.replace(/^REFLEX_/, '').toLowerCase())}
              {reflex.lastLatencyMs != null ? ` · ${reflex.lastLatencyMs} ms` : ''}
            </dd>
          </>
        ) : null}
      </dl>

      {stages ? (
        <ol className="ab-stages">
          {stages.map((s, i) => (
            <li key={s}>
              <span>{i + 1}</span>
              {s}
            </li>
          ))}
        </ol>
      ) : null}

      {reflex ? (
        <div className="ab-history">
          <div className="tiny muted">Recent runs</div>
          {history.length === 0 ? <div className="tiny muted">No runs yet.</div> : null}
          {history.map((h) => (
            <div key={h.executionId} className={`ab-hist ${h.status === 'REFLEX_BLOCKED' ? 'bad' : h.status === 'REFLEX_APPROVAL_QUEUED' ? 'warn' : ''}`}>
              <span className="dot" />
              <span className="stretch">{h.summary}</span>
              <span className="tiny muted">{ago(h.executedAt)}</span>
            </div>
          ))}
        </div>
      ) : null}
    </aside>
  );
}
