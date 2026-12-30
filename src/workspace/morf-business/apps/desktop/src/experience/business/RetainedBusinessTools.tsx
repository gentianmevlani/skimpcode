import { useEffect, useMemo, useRef, useState } from 'react';
import type { InventoryPlanAnswer, InventoryPlanRequest } from '../../../shared/inventory-agent';
import { useLocalStore, useRefreshStore, useStoreRevision } from '../../data/StoreProvider';
import { bridgeAuthorizer } from '../../data/bridge-authorizer';
import { createBusinessRoutines } from '../../data/business-routines';
import { createInventoryTool, type InventoryState } from '../../data/inventory-tool';
import { createAwakeRoutineRunner } from '../../data/awake-business-routines';
import type { WriteAuthorizer } from '../../data/local-writer';
import { BusinessRoutinesView } from './BusinessRoutinesView';
import { InventoryToolView } from './InventoryToolView';
import type { ExtrasRun } from './ExtrasToolView';
import { currentViewsBridge } from './view-bridge';

interface Props {
  name: 'inventory' | 'routines'; authorizer?: WriteAuthorizer; busy: boolean; run: ExtrasRun;
  command?: { id: string; text: string } | null;
  inventoryPlanner?: (ask: InventoryPlanRequest) => Promise<InventoryPlanAnswer>;
}

export function RetainedBusinessTools({ name, authorizer, busy, run, command, inventoryPlanner }: Props) {
  const store = useLocalStore(), revision = useStoreRevision();
  const inventory = useMemo(() => store ? createInventoryTool(store, authorizer ?? bridgeAuthorizer()) : null, [store, authorizer]);
  const routines = useMemo(() => store ? createBusinessRoutines(store, authorizer ?? bridgeAuthorizer()) : null, [store, authorizer]);
  const [snapshot, setSnapshot] = useState<{ engine: NonNullable<typeof inventory>; state?: InventoryState; error?: string } | null>(null);
  useEffect(() => {
    if (name !== 'inventory' || !inventory) return;
    let live = true;
    void inventory.read().then((state) => { if (live) setSnapshot({ engine: inventory, state }); }, (cause) => { if (live) setSnapshot({ engine: inventory, error: cause instanceof Error ? cause.message : String(cause) }); });
    return () => { live = false; };
  }, [name, inventory, revision]);
  if (name === 'routines' && routines) return <BusinessRoutinesView engine={routines} busy={busy} run={run} />;
  const current = snapshot?.engine === inventory ? snapshot : null;
  if (current?.error) return <p className="morf__error" role="alert">{current.error}</p>;
  return current?.state && inventory ? <InventoryToolView state={current.state} tool={inventory} busy={busy} run={run} command={command} planner={inventoryPlanner ?? currentViewsBridge()?.planInventory} />
    : <p className="morf__notice" role="status">Reading {name === 'inventory' ? 'inventory' : 'routine'} records…</p>;
}

/** The standing opt-in survives restart; all authority, evidence and rule checks still run for each batch. */
export function AwakeBusinessRoutines({ authorizer, suspended }: { authorizer?: WriteAuthorizer; suspended: boolean }) {
  const store = useLocalStore(), revision = useStoreRevision(), refresh = useRefreshStore();
  const [error, setError] = useState('');
  const suspendedRef = useRef(suspended);
  suspendedRef.current = suspended;
  const engine = useMemo(() => store ? createBusinessRoutines(store, authorizer ?? bridgeAuthorizer()) : null, [store, authorizer]);
  const runner = useRef<ReturnType<typeof createAwakeRoutineRunner> | null>(null);
  useEffect(() => {
    if (!store || !engine) return;
    const active = createAwakeRoutineRunner({
    check: async () => {
      const [routine] = await store.query<{ enabled: boolean }>("SELECT enabled FROM business_routines WHERE organization_id = $1 AND slug = 'extras-drafts'", [store.tenantId]);
      if (!routine?.enabled) return { status: 'disabled', runId: null, prepared: 0, pending: 0, failed: 0, skipped: 0, changed: false };
      setError(''); return engine.check();
    },
    changed: refresh,
    failed: (cause) => setError(cause instanceof Error ? cause.message : 'The saved routine could not be checked. Review Routines before retrying.'),
    paused: () => suspendedRef.current,
    });
    runner.current = active;
    return () => { active.dispose(); if (runner.current === active) runner.current = null; };
  }, [store, engine, refresh]);
  useEffect(() => { if (!suspended) void runner.current?.wake(); }, [engine, revision, suspended]);
  return error ? <p className="morf__error" role="alert">{error}</p> : null;
}
