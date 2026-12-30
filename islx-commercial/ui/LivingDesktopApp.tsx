/**
 * SkimpCode Unified Desktop Root (`islx-commercial/ui/LivingDesktopApp.tsx`).
 *
 * Unifies both desktop surfaces into one seamless application:
 *   1. `?surface=studio` (or `snapshot.mode === 'studio'`):
 *      Flagship 4-Surface **SkimpCode Workspace** (`Stage`, `Capabilities`, `Timeline`,
 *      `Assurance & Economics`) built over `@islx/workspace-host` / `@islx/sdk`.
 *   2. `?surface=desktop`:
 *      Transparent click-through Living Wallpaper Surface with movable, resizable, Forge-preservable
 *      live widgets + Space dock.
 */
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { PageId } from '../../src/App';
import { GuideProvider } from '../../src/guide';
import {
  IslxWorkspaceShell,
  type WorkspaceSurfaceId,
} from '../../src/workspace-product';
import { Welcome } from './Welcome';
import { ControlledWidgetBody, ProvenanceLine } from './SurfaceWidgets';
import type { IslxDesktopBridge } from '../surfaces/desktop-preload';
import type {
  AssuranceTier,
  DesktopPresentationMode,
  LivingEnvironmentSnapshot,
  StudioDomain,
  SurfaceWidgetSpec,
  WidgetPlacement,
} from '../../islx/shared/types';

declare global {
  interface Window {
    islx?: IslxDesktopBridge;
  }
}

export type UnifiedPageId =
  | PageId
  | 'stage'
  | 'capabilities'
  | 'timeline'
  | 'assurance'
  | 'islx-overview'
  | 'islx-build'
  | 'islx-verify'
  | 'islx-forge'
  | 'islx-projects';

const LEGACY_PAGE_SET = new Set<string>([
  'briefing',
  'questions',
  'inventory',
  'missions',
  'sessions',
  'forge',
  'shadow',
  'agentShadow',
  'care',
  'cleanup',
  'vault',
  'islx-overview',
  'islx-build',
  'islx-verify',
  'islx-forge',
  'islx-projects',
]);

function resolveUnifiedPage(target: string | null | undefined): UnifiedPageId | null {
  if (!target) return null;
  if (
    target === 'workspace' ||
    target === 'stage' ||
    target === 'capabilities' ||
    target === 'timeline' ||
    target === 'assurance' ||
    LEGACY_PAGE_SET.has(target)
  ) {
    return target as UnifiedPageId;
  }
  switch (target) {
    case 'overview':
      return 'islx-overview';
    case 'build':
      return 'islx-build';
    case 'verify':
      return 'islx-verify';
    case 'forge':
      return 'islx-forge';
    case 'projects':
      return 'islx-projects';
    default:
      return null;
  }
}

function mapPageToWorkspace(page: UnifiedPageId): WorkspaceSurfaceId {
  if (page === 'capabilities' || page === 'islx-forge' || page === 'forge') return 'capabilities';
  if (page === 'timeline' || page === 'vault') return 'timeline';
  if (page === 'assurance' || page === 'islx-verify' || page === 'islx-projects') return 'assurance';
  return 'stage';
}

export const BUILTIN_MAP: Readonly<Record<string, SurfaceWidgetSpec>> = {
  'builtin:active-agents': {
    id: 'builtin:active-agents',
    title: 'Active Agents',
    subtitle: 'Claude Code · Codex · Worktrees',
    kind: 'active-agents',
    dataPort: 'agents.live',
    refreshSeconds: 10,
    defaultSize: { w: 400, h: 265 },
    readOnly: true,
  },
  'builtin:repo-assurance': {
    id: 'builtin:repo-assurance',
    title: 'Repository Assurance',
    subtitle: 'Confirmed architecture & defect gate',
    kind: 'repo-assurance',
    dataPort: 'repo.onboarding',
    refreshSeconds: 20,
    defaultSize: { w: 420, h: 265 },
    readOnly: true,
  },
  'builtin:verification-matrix': {
    id: 'builtin:verification-matrix',
    title: 'Verification & SMT Guarantees',
    subtitle: 'Graduated Assurance obligations',
    kind: 'verification-matrix',
    dataPort: 'gate.latest',
    refreshSeconds: 15,
    defaultSize: { w: 440, h: 290 },
    readOnly: true,
  },
  'builtin:cortex-briefing': {
    id: 'builtin:cortex-briefing',
    title: 'Cortex Intelligence',
    subtitle: 'Deterministic machine & repo facts',
    kind: 'cortex-briefing',
    dataPort: 'cortex.overview',
    refreshSeconds: 20,
    defaultSize: { w: 400, h: 255 },
    readOnly: true,
  },
  'builtin:forge-library': {
    id: 'builtin:forge-library',
    title: 'Forge Capabilities',
    subtitle: 'Verified 0-token reusable software',
    kind: 'forge-library',
    dataPort: 'forge.catalog',
    refreshSeconds: 30,
    defaultSize: { w: 400, h: 255 },
    readOnly: true,
  },
  'builtin:token-economics': {
    id: 'builtin:token-economics',
    title: 'Engineering Economics',
    subtitle: '0-token reuse & verification speed',
    kind: 'token-economics',
    dataPort: 'economics.ledger',
    refreshSeconds: 30,
    defaultSize: { w: 360, h: 255 },
    readOnly: true,
  },
  'builtin:dev-hygiene': {
    id: 'builtin:dev-hygiene',
    title: 'Environment Health',
    subtitle: 'Volume, worktrees & recoverable caches',
    kind: 'dev-hygiene',
    dataPort: 'hygiene.storage',
    refreshSeconds: 60,
    defaultSize: { w: 380, h: 235 },
    readOnly: true,
  },
  'builtin:spec-decisions': {
    id: 'builtin:spec-decisions',
    title: 'Candidate Specs & Hazards',
    subtitle: 'Inferred vs approved .islx rules',
    kind: 'spec-decisions',
    dataPort: 'repo.onboarding',
    refreshSeconds: 30,
    defaultSize: { w: 430, h: 285 },
    readOnly: true,
  },
  'builtin:lens-diff': {
    id: 'builtin:lens-diff',
    title: 'Behavioral Lens',
    subtitle: 'Semantic contract & state summary',
    kind: 'lens-diff',
    dataPort: 'gate.latest',
    refreshSeconds: 20,
    defaultSize: { w: 440, h: 250 },
    readOnly: true,
  },
  'builtin:markdown-note': {
    id: 'builtin:markdown-note',
    title: 'Engineering Notes',
    subtitle: 'Pinned local scratchpad',
    kind: 'markdown-note',
    dataPort: 'notes.local',
    refreshSeconds: 0,
    defaultSize: { w: 380, h: 235 },
    readOnly: true,
  },
};

const isHitElement = (el: EventTarget | null): boolean =>
  el instanceof Element && el.closest('[data-canvas-hit="true"]') !== null;

export function LivingDesktopApp() {
  const params = new URLSearchParams(window.location.search);
  const surfaceParam = params.get('surface') ?? 'studio';
  const previewBackdrop = params.get('backdrop') === '1';
  const initialPage = resolveUnifiedPage(params.get('page')) ?? 'workspace';

  const [page, setPage] = useState<UnifiedPageId>(initialPage);
  const [snapshot, setSnapshot] = useState<LivingEnvironmentSnapshot | null>(null);
  const [welcome, setWelcome] = useState(params.get('welcome') === '1');
  const closeWelcome = useCallback(() => setWelcome(false), []);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{
    kind: 'move' | 'resize';
    instanceId: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    origW: number;
    origH: number;
  } | null>(null);

  const selectDomain = useCallback((domain: StudioDomain) => {
    const mapped = resolveUnifiedPage(domain);
    if (mapped) setPage(mapped);
  }, []);

  useEffect(() => {
    const api = window.islx;
    if (!api) return;
    void api.getSnapshot().then((s) => setSnapshot(s as LivingEnvironmentSnapshot));
    const offEnv = api.onEnvironmentUpdated((s) => setSnapshot(s as LivingEnvironmentSnapshot));
    const offDomain = api.onOpenStudioDomain((d) => {
      const mapped = resolveUnifiedPage(d);
      if (mapped) setPage(mapped);
    });
    return () => {
      offEnv();
      offDomain();
    };
  }, []);

  // Click-through hit-testing ONLY on the transparent Living Wallpaper window (`surface=desktop`)
  useEffect(() => {
    const api = window.islx;
    if (!api || surfaceParam !== 'desktop') return;
    let lastSent: boolean | null = null;
    let pointerHit = false;
    let focusHit = false;
    let pressed = false;

    const sync = () => {
      const want = pointerHit || focusHit || pressed;
      if (want !== lastSent) {
        lastSent = want;
        api.setDesktopInteractive(want);
      }
    };

    const onMove = (e: MouseEvent) => {
      pointerHit = isHitElement(e.target);
      sync();
    };
    const onDown = (e: PointerEvent) => {
      if (isHitElement(e.target)) {
        pressed = true;
        pointerHit = true;
        sync();
      }
    };
    const onUp = () => {
      if (!pressed) return;
      setTimeout(() => {
        pressed = false;
        sync();
      }, 0);
    };
    const onFocusIn = (e: FocusEvent) => {
      focusHit = isHitElement(e.target);
      sync();
    };
    const onFocusOut = (e: FocusEvent) => {
      focusHit = isHitElement(e.relatedTarget);
      sync();
    };
    const offPoll = api.onPointerPoll(({ x, y }) => {
      pointerHit = isHitElement(document.elementFromPoint(x, y));
      sync();
    });

    window.addEventListener('mousemove', onMove);
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('focusin', onFocusIn);
    window.addEventListener('focusout', onFocusOut);
    return () => {
      offPoll();
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('focusout', onFocusOut);
    };
  }, [surfaceParam]);

  const handleSwitchSpace = useCallback((spaceId: string) => {
    void window.islx?.switchSpace(spaceId).then((s) => setSnapshot(s as LivingEnvironmentSnapshot));
  }, []);

  const handleSetMode = useCallback(
    (mode: DesktopPresentationMode, domain?: StudioDomain) => {
      if (domain) selectDomain(domain);
      void window.islx?.setPresentationMode(mode, domain).then((s) => setSnapshot(s as LivingEnvironmentSnapshot));
    },
    [selectDomain],
  );

  const handleOpenWorkspace = useCallback(() => {
    setPage('workspace');
    void window.islx?.openUnifiedPage('workspace').then((s) => setSnapshot(s as LivingEnvironmentSnapshot));
  }, []);

  const handleRunGate = useCallback(async (tier: AssuranceTier, customSpec?: string) => {
    if (!window.islx) return;
    const res = (await window.islx.evaluateGate({
      tier,
      specSource: customSpec ?? undefined,
    })) as {
      snapshot: LivingEnvironmentSnapshot;
    };
    setSnapshot(res.snapshot);
  }, []);

  /* ---------------- 1. Flagship 4-Surface SkimpCode Workspace (`?surface=studio`) ---------------- */
  if (surfaceParam === 'studio' || surfaceParam === 'popout') {
    return (
      <GuideProvider>
        {welcome ? <Welcome onDone={closeWelcome} /> : null}
        <IslxWorkspaceShell
          popout={surfaceParam === 'popout' ? params.get('conversation') : null}
          initialSurface={mapPageToWorkspace(page)}
        />
      </GuideProvider>
    );
  }

  /* ---------------- Loading State for the Wallpaper Surface ---------------- */
  if (!snapshot) {
    return (
      <div className="islx-desktop-stage" data-preview-backdrop={previewBackdrop ? 'true' : undefined}>
        <div className="islx-observing" data-canvas-hit="true">
          <div className="islx-observing__pill">
            <span className="islx-observing__brand">SkimpCode</span>
            <span className="islx-dot islx-dot--pulse" />
            <span style={{ color: '#94a3b8' }}>Observing environment…</span>
          </div>
        </div>
      </div>
    );
  }

  /* ---------------- 3. Living Wallpaper Surface (`?surface=desktop`) ---------------- */
  const activeSpace = snapshot.spaces.find((s) => s.id === snapshot.activeSpaceId) ?? snapshot.spaces[0]!;

  const resolveWidgetSpec = (p: WidgetPlacement): SurfaceWidgetSpec => {
    if (p.forgedSurfaceId) {
      const found = snapshot.forge.forgedSurfaces.find((f) => f.id === p.forgedSurfaceId);
      if (found) return found.widget;
    }
    const forgedById = snapshot.forge.forgedSurfaces.find((f) => f.id === p.widgetId);
    if (forgedById) return forgedById.widget;
    return (
      BUILTIN_MAP[p.widgetId] ?? {
        id: p.widgetId,
        title: p.widgetId,
        kind: 'cortex-briefing',
        dataPort: 'cortex.overview',
        refreshSeconds: 20,
        defaultSize: { w: p.w, h: p.h },
        readOnly: true,
      }
    );
  };

  const commitPlacements = (next: readonly WidgetPlacement[]) => {
    setSnapshot((cur) =>
      cur
        ? {
            ...cur,
            spaces: cur.spaces.map((s) => (s.id === activeSpace.id ? { ...s, placements: next } : s)),
          }
        : cur,
    );
    void window.islx?.updatePlacements(activeSpace.id, [...next]);
  };

  const beginDrag = (e: ReactPointerEvent<HTMLElement>, kind: 'move' | 'resize', p: WidgetPlacement) => {
    if ((e.target as HTMLElement).closest('button, input, textarea')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      kind,
      instanceId: p.instanceId,
      startX: e.clientX,
      startY: e.clientY,
      origX: p.x,
      origY: p.y,
      origW: p.w,
      origH: p.h,
    };
  };

  const moveDrag = (e: ReactPointerEvent<HTMLElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    const next = activeSpace.placements.map((p) => {
      if (p.instanceId !== d.instanceId) return p;
      if (d.kind === 'move') {
        return { ...p, x: Math.max(12, Math.round(d.origX + dx)), y: Math.max(48, Math.round(d.origY + dy)) };
      }
      return { ...p, w: Math.max(280, Math.round(d.origW + dx)), h: Math.max(180, Math.round(d.origH + dy)) };
    });
    setSnapshot((cur) =>
      cur
        ? {
            ...cur,
            spaces: cur.spaces.map((s) => (s.id === activeSpace.id ? { ...s, placements: next } : s)),
          }
        : cur,
    );
  };

  const endDrag = () => {
    if (!dragRef.current) return;
    dragRef.current = null;
    void window.islx?.updatePlacements(activeSpace.id, [...activeSpace.placements]);
  };

  return (
    <div
      ref={stageRef}
      className="islx-desktop-stage"
      data-space-theme={activeSpace.theme}
      data-preview-backdrop={previewBackdrop ? 'true' : undefined}
    >
      {snapshot.mode !== 'passthrough' &&
        activeSpace.placements.map((placement) => {
          const spec = resolveWidgetSpec(placement);
          return (
            <article
              key={placement.instanceId}
              className="islx-widget"
              data-canvas-hit="true"
              data-widget-id={spec.id}
              style={{
                left: placement.x,
                top: placement.y,
                width: placement.w,
                height: placement.h,
              }}
              onPointerMove={moveDrag}
              onPointerUp={endDrag}
            >
              <header className="islx-widget__head" onPointerDown={(e) => beginDrag(e, 'move', placement)}>
                <div>
                  <div className="islx-widget__title">{spec.title}</div>
                  <ProvenanceLine spec={spec} snapshot={snapshot} />
                </div>
                <div className="islx-row" style={{ gap: 4 }}>
                  <button
                    type="button"
                    className="islx-btn islx-btn--xs"
                    title="Preserve permanently in Forge (0-token reopen)"
                    onClick={() =>
                      void window.islx?.preserveSurface(spec, spec.title).then((res) => {
                        const r = res as { snapshot: LivingEnvironmentSnapshot };
                        setSnapshot(r.snapshot);
                      })
                    }
                  >
                    Forge
                  </button>
                  <button
                    type="button"
                    className="islx-btn islx-btn--xs"
                    title="Remove from this Space"
                    onClick={() =>
                      commitPlacements(activeSpace.placements.filter((x) => x.instanceId !== placement.instanceId))
                    }
                  >
                    ×
                  </button>
                </div>
              </header>

              <div className="islx-widget__body">
                <ControlledWidgetBody
                  spec={spec}
                  snapshot={snapshot}
                  onRunGate={(t) => void handleRunGate(t)}
                  onExpandStudio={(d) => handleSetMode('studio', d)}
                  onMountForged={(id) =>
                    void window.islx?.mountForgedSurface(id).then((s) => setSnapshot(s as LivingEnvironmentSnapshot))
                  }
                  onOpenEditor={(p) => void window.islx?.openInEditor(p)}
                />
              </div>

              <div
                className="islx-widget__resize"
                title="Resize surface"
                onPointerDown={(e) => beginDrag(e, 'resize', placement)}
              >
                ◢
              </div>
            </article>
          );
        })}

      <div className="islx-space-dock" data-canvas-hit="true" aria-label="Spaces and Desktop Controls">
        {snapshot.spaces.map((sp) => (
          <button
            key={sp.id}
            type="button"
            className="islx-pill-btn"
            aria-pressed={sp.id === snapshot.activeSpaceId}
            onClick={() => handleSwitchSpace(sp.id)}
          >
            {sp.name}
          </button>
        ))}
        <span style={{ opacity: 0.25 }}>|</span>
        <button
          type="button"
          className="islx-pill-btn"
          aria-pressed={snapshot.mode === 'passthrough'}
          onClick={() => handleSetMode(snapshot.mode === 'passthrough' ? 'living' : 'passthrough')}
        >
          {snapshot.mode === 'passthrough' ? 'Show Widgets' : 'Pure Desktop'}
        </button>
        <button type="button" className="islx-pill-btn" onClick={handleOpenWorkspace}>
          Agent Workspace
        </button>
        <button type="button" className="islx-pill-btn" onClick={() => handleSetMode('studio', 'overview')}>
          SkimpCode Studio
        </button>
      </div>
    </div>
  );
}
