// Shared by the local saved-function readers. Callers first verify the
// signed ledger and select an authorized conversation in this checkout.
export const MAX_TURNS = 256;
const MAX_EVENTS = 4096;

export function recentEvents(runtime, afterSeq = 0) {
  const events = new Map();
  for (const event of runtime.readEvents({ fromSeq: Math.max(1, runtime.seq - MAX_EVENTS + 1, afterSeq + 1) })) {
    if (event.transitionType === 'STATE_ROLLBACK') events.clear();
    else events.set(event.seq, event);
  }
  return events;
}

export function created(host, event, type, id) {
  const delta = Object.values(event?.deltas ?? {}).find(d => d.entityType === type && d.entityId === id);
  if (delta?.action !== 'create') return null;
  const entity = host.runtime.state.getEntity(type, id);
  if (!entity || entity.dirty || entity.version !== 1 || entity.updatedAtSeq !== event.seq ||
      entity.stateHash !== delta.nextStateHash || host._sha256(entity.state) !== entity.stateHash) return null;
  return entity.state;
}
