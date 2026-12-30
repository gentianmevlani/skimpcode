/**
 * Talking to Morf about a maker (owner, 2026-11-16: "you should be able to talk to morf about the whole thing and it gets
 * its done"). What the owner says to Morf anywhere (his ask, the floating Morf, the maker's own box) about an invoice or
 * a schedule goes to that maker: the Workspace opens on its tab, and the maker's panel does it with everything it has in
 * hand (the business's records, brand, the invoice or the week). Morf says what he did through the panel's `ctx.say`.
 *
 * The words are handed over here, once each: an ask made before the panel is up waits until it is.
 */
import { useEffect, useRef } from 'react';

import { createStore } from '../widget-runtime/registry';
import { claimsInvoiceTalk } from './invoice/invoice-talk';
import type { MakerId } from './makers';
import { claimsPayrollTalk } from './payroll/payroll-talk';
import { claimsScheduleTalk } from './schedule/schedule-talk';
import { openWorkspace, workspacePanel } from './workspace-state';

/** The maker whose tab the Workspace shows now (Workspace.tsx reports it); null when it is closed or on another tab. */
export const activeMaker = createStore<MakerId | null>(null);

export interface MakerAsk { readonly seq: number; readonly maker: MakerId; readonly words: string }
const asks = createStore<MakerAsk | null>(null);
let made = 0;
let taken = 0;

/**
 * Which maker the words are for, or null. Words that name a maker go to it whichever tab is showing ("save next week's
 * schedule as a pdf" with the invoice up); the Workspace's tab only takes follow-ups that name neither ("make it net 15").
 */
export function makerForWords(words: string, active: MakerId | null = activeMaker.get()): MakerId | null {
  if (/^(?:please\s+)?(?:build|make|create|draft|open|show)\s+(?:(?:me|a|an|my|the|new)\s+)*landing[ -]page\b/i.test(words.trim())) return 'landing';
  if (claimsInvoiceTalk(words, false)) return 'invoice';
  if (claimsScheduleTalk(words, false)) return 'schedule';
  if (claimsPayrollTalk(words, false)) return 'payroll';
  if (active === 'invoice' && claimsInvoiceTalk(words, true)) return 'invoice';
  if (active === 'schedule' && claimsScheduleTalk(words, true)) return 'schedule';
  if (active === 'payroll' && claimsPayrollTalk(words, true)) return 'payroll';
  return null;
}

/** Hands the words to the maker: opens the Workspace on its tab unless it is showing already. */
export function askMaker(maker: MakerId, words: string): void {
  if (!workspacePanel.get().open || activeMaker.get() !== maker) openWorkspace(maker);
  asks.set({ seq: ++made, maker, words });
}

/** The words Morf heard for `maker` that nobody has done yet, each handed to `handle` once. */
export function useMakerAsks(maker: MakerId, handle: (words: string) => void): void {
  const latest = useRef(handle);
  latest.current = handle;
  useEffect(() => {
    const take = () => {
      const a = asks.get();
      if (a && a.maker === maker && a.seq > taken) { taken = a.seq; latest.current(a.words); }
    };
    take();
    return asks.subscribe(take);
  }, [maker]);
}

/** Tests only. */
export function resetMakerTalk(): void {
  asks.set(null);
  activeMaker.set(null);
  taken = made;
}
