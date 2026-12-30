/**
 * Where the staff page is up, and how a second screen shows it (owner, 2026-11-12: "Second screen").
 *
 * One window at a time can hold the business's records, and that is the first monitor's desktop. So the staff page on
 * another monitor holds nothing: the first desktop reads the page and sends it across, and a tap on the other screen is
 * sent back to be done there, against the records, exactly as a tap on the first screen is. A tap is only done when it is
 * one the page is offering right now (the task's key and its button's label), so nothing else can be written from there.
 *
 * Where it is up is kept on this Mac (`morf.staff-screen.v1`), so a shop's screen is still up after a relaunch.
 */
import { useSyncExternalStore } from 'react';

import type { StaffAction, StaffBoard } from './staff-board';

// ---------------------------------------------------------------------------------------------------------------------
// Where it is up.

/** `here`: over the owner's own desktop. `other`: on the monitors beside the first. null: put away. */
export type StaffScreen = 'here' | 'other' | null;

export const STAFF_SCREEN_KEY = 'morf.staff-screen.v1';
const EVENT = 'morf:staff-screen';

function storage(): Storage | null {
  try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; }
}

export function staffScreen(): StaffScreen {
  try { const v = storage()?.getItem(STAFF_SCREEN_KEY); return v === 'here' || v === 'other' ? v : null; } catch { return null; }
}

export function setStaffScreen(next: StaffScreen): void {
  try {
    if (next) storage()?.setItem(STAFF_SCREEN_KEY, next);
    else storage()?.removeItem(STAFF_SCREEN_KEY);
  } catch { /* no storage: it lasts until reload, on this window only */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(EVENT));
}

function subscribe(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const onStorage = (e: StorageEvent) => { if (e.key === STAFF_SCREEN_KEY) listener(); };
  window.addEventListener(EVENT, listener);
  window.addEventListener('storage', onStorage);
  return () => { window.removeEventListener(EVENT, listener); window.removeEventListener('storage', onStorage); };
}

/** Where the staff page is up, on every monitor's desktop at once (the other windows hear the storage change). */
export function useStaffScreen(): StaffScreen {
  return useSyncExternalStore(subscribe, staffScreen, () => null);
}

// ---------------------------------------------------------------------------------------------------------------------
// Sending it across.

export const STAFF_CHANNEL = 'morf.staff.v1';

/** What the other screen draws: the page as the first desktop read it. */
export interface StaffSnapshot {
  readonly name: string; readonly board: StaffBoard | null; readonly failed: boolean;
  /** The tap just done that can still be taken back: what it was done to, and the button's word. */
  readonly last?: { readonly title: string; readonly label: string } | null;
}

type ToRemote = { readonly type: 'board'; readonly snapshot: StaffSnapshot };
type ToHost = { readonly type: 'hello' } | { readonly type: 'undo' } | { readonly type: 'tap'; readonly key: string; readonly label: string };

/** As much of a BroadcastChannel as the relay uses, so a test can pass a pair of its own. */
export interface StaffChannel {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  removeEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  close?(): void;
}

export function openStaffChannel(): StaffChannel | null {
  try { return typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(STAFF_CHANNEL); } catch { return null; }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** The action the page offers for `key` under `label` right now, or null: the only taps another screen can have done. */
export function offeredAction(board: StaffBoard | null, key: string, label: string): StaffAction | null {
  for (const section of board?.sections ?? []) {
    const task = section.tasks.find((t) => t.key === key);
    if (task) return task.action && task.action.label === label ? task.action : null;
  }
  return null;
}

/**
 * The first desktop's end. `publish` sends the page as it is now (call it whenever it changed); a screen that has just
 * opened asks for it. Returns `publish` and `stop`.
 */
export function hostStaff(channel: StaffChannel, host: { snapshot(): StaffSnapshot; tap(key: string, label: string): void; undo?(): void }): { publish(): void; stop(): void } {
  const publish = () => channel.postMessage({ type: 'board', snapshot: host.snapshot() } satisfies ToRemote);
  const onMessage = (event: { data: unknown }) => {
    const m = event.data as ToHost;
    if (!isObject(m)) return;
    if (m.type === 'hello') publish();
    else if (m.type === 'undo') host.undo?.();
    else if (m.type === 'tap' && typeof m.key === 'string' && typeof m.label === 'string') host.tap(m.key, m.label);
  };
  channel.addEventListener('message', onMessage);
  return { publish, stop: () => channel.removeEventListener('message', onMessage) };
}

/** How often a screen with no page yet asks again: the first desktop may still be opening the records. */
export const STAFF_HELLO_MS = 2000;

/** The other screen's end: asks for the page until it has it, hears every change, and sends its taps back. */
export function watchStaff(channel: StaffChannel, onSnapshot: (snapshot: StaffSnapshot) => void, every = STAFF_HELLO_MS): { tap(key: string, label: string): void; undo(): void; stop(): void } {
  let got = false;
  const onMessage = (event: { data: unknown }) => {
    const m = event.data as ToRemote;
    if (!isObject(m) || m.type !== 'board' || !isObject(m.snapshot)) return;
    got = true;
    onSnapshot(m.snapshot);
  };
  channel.addEventListener('message', onMessage);
  const hello = () => { if (!got) channel.postMessage({ type: 'hello' } satisfies ToHost); };
  hello();
  const timer = setInterval(hello, every);
  return {
    tap: (key, label) => channel.postMessage({ type: 'tap', key, label } satisfies ToHost),
    undo: () => channel.postMessage({ type: 'undo' } satisfies ToHost),
    stop: () => { clearInterval(timer); channel.removeEventListener('message', onMessage); },
  };
}
