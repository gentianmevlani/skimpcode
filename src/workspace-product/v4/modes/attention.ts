import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { attention, type AttentionItem } from '../../../../shared/attention';
import { nightTrouble, type NightView } from '../../../../shared/night-shift';
import type { WorkspaceSnapshot } from '../../workspaceClient';
import { DESK_CARDS, DESK_THREADS, type DeskAct, type DeskHome } from '../../../../shared/desk-layer';
import { askCanvas } from '../create-models';
import { islxDesktop, usePrefs } from '../desktop';
import { errText, type V4Ctx } from '../model';
import { projectOf, threadBusy } from '../projects';
import { focusComposer } from '../focus-composer';
import { newThread, providerLabel } from '../work';

const KEY = 'islx.v4.needs-you.dismissed';

function readDismissed(): ReadonlySet<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return new Set(Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

/** Night Shift's state, live. Null in the browser preview and until it answers. */
export function useNight(active: boolean): readonly [NightView | null, (view: NightView) => void] {
  const [view, setView] = useState<NightView | null>(null);
  useEffect(() => {
    const desk = islxDesktop();
    if (!active || !desk?.nightShift) return undefined;
    void desk.nightShift('state').then(setView, () => undefined);
    return desk.onNightShift?.(setView);
  }, [active]);
  return [view, setView];
}

export interface Attention {
  readonly items: readonly AttentionItem[];
  /** Put an item off: an approval waits under Later, anything else goes away and stays away. */
  readonly dismiss: (id: string) => void;
  readonly restore: (id: string) => void;
}

export function useAttention(snap: WorkspaceSnapshot, night: NightView | null, active: boolean): Attention {
  const [dismissed, setDismissed] = useState(readDismissed);
  const items = useMemo(
    () => active ? attention({ approvals: snap.pendingApprovals, threads: snap.conversations, night: night && { run: night.run, trouble: nightTrouble(night) }, dismissed, now: Date.now(), agent: providerLabel }) : [],
    [active, snap.pendingApprovals, snap.conversations, night, dismissed],
  );
  const change = useCallback((id: string, on: boolean) => setDismissed((prev) => {
    const next = [...prev].filter((x) => x !== id);
    if (on) next.push(id);
    try { localStorage.setItem(KEY, JSON.stringify(next.slice(-300))); } catch { /* Kept for this session. */ }
    return new Set(next);
  }), []);
  return {
    items,
    dismiss: useCallback((id) => change(id, true), [change]),
    restore: useCallback((id) => change(id, false), [change]),
  };
}

/** Opens what an item is about: Night Shift, or its conversation in its own project. */
export async function showItem(ctx: V4Ctx, item: AttentionItem): Promise<void> {
  if (item.target.page) { ctx.go(item.target.page); return; }
  await showThread(ctx, item.target.conversationId);
}

export async function showThread(ctx: V4Ctx, id: string | undefined): Promise<void> {
  ctx.go('work');
  const { conversations, project } = ctx.client.getSnapshot();
  const thread = conversations.find((c) => c.conversationId === id);
  if (!thread) { if (id) ctx.toast('That conversation was deleted. Here is your latest one.'); return; }
  const root = projectOf(thread, project.repoPath);
  if (root !== project.repoPath && !(await ctx.openProject(root))) return;
  await ctx.client.switchConversation(thread.conversationId).catch((error) => ctx.toast(errText(error), 'error'));
}

const VERB = { approval: 'Answer', failed: 'Open', night: 'Decide' } as const;

/** What the desktop pane shows besides decisions: requests today and the latest chats. */
function deskHome({ conversations, project }: WorkspaceSnapshot): DeskHome {
  const midnight = new Date().setHours(0, 0, 0, 0);
  return {
    project: project.name,
    today: conversations.reduce((n, c) => n + c.turns.filter((t) => Date.parse(t.createdAt) >= midnight).length, 0),
    threads: conversations.filter((c) => !c.archivedAt && c.turns.length)
      .sort((a, b) => Number(threadBusy(b)) - Number(threadBusy(a)) || (b.updatedAt > a.updatedAt ? 1 : -1)).slice(0, DESK_THREADS)
      .map((c) => ({ id: c.conversationId, title: c.title.slice(0, 120), where: projectOf(c, project.repoPath).split('/').pop() ?? '', busy: threadBusy(c) })),
  };
}

/**
 * Keeps the desktop's window up to date, and does what is pressed on it. It polls nothing.
 * `desk.on` is SkimpCode as the desktop: the pane is all there is, so it is there whatever the layout. Signing in happens
 * in the main window, so without `home` the desktop process opens that instead. Null means not known yet.
 */
export function useDeskLayer(ctx: V4Ctx, { items, dismiss }: Attention, main: boolean, modes: boolean, desk: { readonly on: boolean; readonly signedIn: boolean | null; readonly setup?: () => void }): void {
  const { theme, deskLayer } = usePrefs();
  const on = main && (desk.on ? desk.signedIn !== null : modes && deskLayer);
  const open = items.filter((i) => !i.later);
  const state = JSON.stringify(on ? {
    theme, need: open.length, running: ctx.snap.conversations.filter((c) => !c.archivedAt && threadBusy(c)).length,
    cards: open.slice(0, DESK_CARDS).map((i) => ({ id: i.id, title: i.title.slice(0, 140), detail: i.detail.slice(0, 140), verb: VERB[i.source], urgent: i.urgent })),
    ...(desk.on && desk.signedIn && { home: deskHome(ctx.snap) }),
  } : null);
  useEffect(() => { if (main) islxDesktop()?.deskState?.(JSON.parse(state)); }, [main, state]);
  const act = useRef<(a: DeskAct) => void>(() => undefined);
  act.current = (a) => {
    if (a.op === 'window') return; // The desktop process does this one itself.
    if (desk.signedIn === false) return; // The menus work at the sign-in page too; nothing behind it may open or start.
    if (a.op === 'page') { if (a.page === 'create' && a.prompt) askCanvas(a.prompt); if (a.page === 'settings') ctx.openSettings(a.section); else ctx.go(a.page); return; }
    if (a.op === 'menu') {
      if (a.item === 'setup') desk.setup?.();
      else if (a.item === 'project') ctx.modal({ kind: 'new-workspace' });
      else if (a.item === 'shortcuts') ctx.openSettings('shortcuts');
      else if (a.item === 'updated') ctx.toast('SkimpCode was updated. Help › What’s New says what changed.');
      else {
        ctx.go('work');
        void newThread(ctx.client).then(focusComposer).catch((error) => ctx.toast(errText(error), 'error'));
      }
      return;
    }
    if (a.op === 'draft') { ctx.draft(a.text); return; }
    if (a.op === 'mode') { ctx.openMode(a.mode); return; }
    if (a.op === 'file') { void ctx.openFileIn(a.root, a.path, a.line); return; }
    if (a.op === 'modal') { ctx.modal(a.modal); return; }
    if (a.op === 'dismiss') { dismiss(a.id); return; }
    if (a.op === 'thread') { void showThread(ctx, a.id); return; }
    if (a.op === 'ask') {
      ctx.go('work');
      // Whatever goes wrong, the words are in the composer and not lost.
      void newThread(ctx.client).then(() => ctx.client.sendMessage({ prompt: a.text })).catch((error) => { ctx.draft(a.text); ctx.toast(errText(error), 'error'); });
      return;
    }
    const item = items.find((i) => i.id === a.id);
    if (item) void showItem(ctx, item); else ctx.go('work');
  };
  useEffect(() => (main ? islxDesktop()?.onDeskAct?.((a) => act.current(a)) : undefined), [main]);
}
