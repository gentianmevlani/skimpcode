/**
 * What Morf drafted on a maker's tab (comms makers): the Canvas's finished documents on that tab of this business's
 * Workspace, newest first, kept current as Morf finishes or revises one; and whether Morf is still writing one there.
 */
import { useCallback, useEffect, useState } from 'react';

import type { CanvasArtifact } from '../../../shared/hub-api';
import { readFacts } from '../../data/business-facts';
import type { LocalStore } from '../../data/local-store';
import { commsStorage, docsHub, documentsOn, writingOn, type DocsHub } from './comms-flow';

export interface MadeDocuments {
  /** Finished documents on the tab, newest first. */
  readonly docs: readonly CanvasArtifact[];
  readonly writing: boolean;
  /** Whether Morf can make pictures (the owner's own OpenAI key); null until known. */
  readonly pictures: boolean | null;
  refresh(): void;
}

export function useMadeDocuments(scope: string, tab: string, hub: DocsHub | null = docsHub()): MadeDocuments {
  const [made, setMade] = useState<readonly CanvasArtifact[]>([]);
  const [pictures, setPictures] = useState<boolean | null>(null);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((n) => n + 1), []);
  useEffect(() => {
    if (!hub) return undefined;
    let live = true;
    void hub.canvasList().then((list) => { if (live) setMade(list); }, () => undefined);
    // A card started, finished or failed: read the list again (the tab may have gained one).
    const off = hub.onCanvasEvent((e) => { if (e.type !== 'progress') refresh(); });
    // SkimpCode: the draft is this tab's once its id is kept, which is just after it starts.
    window.addEventListener('my-business:draft-kept', refresh);
    return () => { live = false; off(); window.removeEventListener('my-business:draft-kept', refresh); };
  }, [hub, tick, refresh]);
  useEffect(() => {
    let live = true;
    void hub?.canvasStatus?.().then((s) => { if (live) setPictures(s.imageAvailable === true); }, () => { if (live) setPictures(false); });
    return () => { live = false; };
  }, [hub]);
  const storage = commsStorage();
  return { docs: documentsOn(storage, scope, tab, made), writing: writingOn(storage, scope, tab, made), pictures, refresh };
}

/** What kind of business it is, in the owner's words ("taqueria", "plumbing"), for Morf's drafts; null when not told. */
export function useBusinessKind(store: LocalStore | null): string | null {
  const [kind, setKind] = useState<string | null>(null);
  useEffect(() => {
    if (!store) { setKind(null); return undefined; }
    let live = true;
    readFacts(store).then((f) => { if (live) setKind(f.business_kind?.value.text ?? null); }, () => { if (live) setKind(null); });
    return () => { live = false; };
  }, [store]);
  return kind;
}
