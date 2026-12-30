/**
 * Morf says his summary lines out loud (owner 2026-11-14: "we need to hear Morf every time"). One speaker is registered by
 * the desktop (DesktopCanvas): his pre-rendered clip when a line has one, George on this Mac when it does not (talk/voice.ts,
 * the same pair the interview uses). Any surface that shows a summary line calls `speakMorf` (an event: the owner asked,
 * opened, tapped, approved) or `speakMorfOnce` / `useSpeakOnce` (a card that appeared on its own, so a refresh or a
 * re-render never says it again). A newer line replaces the one still playing (MorfVoice.say stops the old one first).
 * Nothing is said while the interview or the talk has the voice, or while the owner has turned Morf's voice off.
 */
import { useEffect, useSyncExternalStore } from 'react';

import type { HubBridge } from '../../shared/hub-api';
import type { KokoroBridge } from '../lib/kokoro-speech';
import { createClipPlayer } from './play-clip';
import { createMorfVoice, interviewVoice, kokoroVoice } from './voice';

export type Speaker = (line: string) => void;

/** Set to '1' to silence Morf's summary lines. Per Mac, so browser storage is enough; unreadable reads as "not muted". */
export const MUTE_KEY = 'morf.voice.muted.v1';
const MUTE_EVENT = 'morf:voice-muted';

/** The switch in Settings: in step on this window (MUTE_EVENT) and Morf's other windows (the storage event). */
export function useMorfMuted(): boolean {
  return useSyncExternalStore((change) => {
    const onStorage = (e: StorageEvent) => { if (e.key === MUTE_KEY) change(); };
    window.addEventListener(MUTE_EVENT, change);
    window.addEventListener('storage', onStorage);
    return () => { window.removeEventListener(MUTE_EVENT, change); window.removeEventListener('storage', onStorage); };
  }, morfMuted, () => false);
}

export function morfMuted(): boolean {
  try { return window.localStorage.getItem(MUTE_KEY) === '1'; } catch { return false; }
}

export function setMorfMuted(muted: boolean): void {
  try { if (muted) window.localStorage.setItem(MUTE_KEY, '1'); else window.localStorage.removeItem(MUTE_KEY); } catch { /* lasts until reload */ }
  if (muted) stopper?.();
  try { window.dispatchEvent(new Event(MUTE_EVENT)); } catch { /* no window */ }
}

let speaker: Speaker | null = null;
let stopper: (() => void) | null = null;

/** Registers the desktop's speaker; returns the unregister. */
export function setMorfSpeaker(next: Speaker | null, stop: (() => void) | null = null): () => void {
  speaker = next;
  stopper = stop;
  return () => { if (speaker === next) { speaker = null; stopper = null; } };
}

/** The desktop's speaker: a clip when the line has one, George otherwise. */
export function createDeskSpeaker(hub: Partial<Pick<HubBridge, 'zetaLocalSpeak' | 'onZetaLocalVoice'>>): { speak: Speaker; stop(): void } {
  const mouth = createMorfVoice(createClipPlayer(), kokoroVoice(hub.zetaLocalSpeak && hub.onZetaLocalVoice ? (hub as KokoroBridge) : null));
  const voice = interviewVoice(mouth);
  return { speak: (line) => { voice.speak(line).catch(() => undefined); }, stop: mouth.stop };
}

/** Says `line` now. False when nothing was said (blank, muted, or no speaker is up). */
export function speakMorf(line: string | null | undefined): boolean {
  const text = line?.trim();
  if (!text || !speaker || morfMuted()) return false;
  speaker(text);
  return true;
}

/** Stops whatever Morf is saying (an answer closed, the owner started talking). */
export function stopMorf(): void { stopper?.(); }

const spoken = new Set<string>();
const REMEMBER = 200;

/** Says `line` the first time `key` is seen (this run of the app). A line that could not be said (no speaker yet) is not remembered. */
export function speakMorfOnce(key: string, line: string | null | undefined): boolean {
  if (!line?.trim() || spoken.has(key) || !speaker) return false;
  spoken.add(key);
  if (spoken.size > REMEMBER) spoken.delete(spoken.values().next().value as string);
  return speakMorf(line);
}

/** For tests: forget what has been said. */
export function forgetSpoken(): void { spoken.clear(); }

/**
 * Says `line` once for `key`, when the card that holds it appears. With `changes` (the default) a different line under the same
 * key is a new thing to say (a new outcome); without it the key alone decides, so a card that refreshes its own numbers stays quiet.
 * Never on a re-render of the same line.
 */
export function useSpeakOnce(line: string | null | undefined, key: string, changes = true): void {
  useEffect(() => { speakMorfOnce(changes ? `${key}|${line ?? ''}` : key, line); }, [line, key, changes]);
}

/** Props that make a line say itself when the owner taps it (or presses Enter or Space on it). */
export function hearIt(line: string): { role: 'button'; tabIndex: 0; title: string; onClick(): void; onKeyDown(e: { key: string; preventDefault(): void }): void } {
  return {
    role: 'button',
    tabIndex: 0,
    title: 'Hear it',
    onClick: () => { speakMorf(line); },
    onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); speakMorf(line); } },
  };
}
